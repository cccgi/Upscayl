"""
Upscayl Modern Python Engine: Unified PyTorch / CUDA, Spandrel, and SeedVR2 Backend.
Supports:
  - ByteDance SeedVR2 (3B, 7B, 7B-sharp, FP16, FP8, GGUF) via diffusion DiT + VAE
  - Universal SOTA Transformers (DAT, DAT-2, FaceUpDAT, HAT, OmniSR, SwinIR) via Spandrel
  - SOTA CNNs (Real-ESRGAN, UltraSharp, Remacri, NMKD, AnimeSharp, SPAN, Compact) via Spandrel
  - Smooth Hann-cosine feathered tiled inference for large images
  - Compatible CLI arguments and progress protocol for Upscayl Electron frontend
  - Adaptive smart batch upscaling with per-image model mapping and GPU weight caching
"""

import sys
import os
import argparse
import glob
from pathlib import Path
import math
import time
import json
from typing import Optional, Any, Tuple
import signal

# Ensure UTF-8 output on Windows
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

# Windows Job Object: automatically terminates any child subprocesses if this process is terminated
if sys.platform == "win32":
    try:
        import win32api, win32job
        hJob = win32job.CreateJobObject(None, "")
        extended_info = win32job.QueryInformationJobObject(hJob, win32job.JobObjectExtendedLimitInformation)
        extended_info['BasicLimitInformation']['LimitFlags'] = win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        win32job.SetInformationJobObject(hJob, win32job.JobObjectExtendedLimitInformation, extended_info)
        win32job.AssignProcessToJobObject(hJob, win32api.GetCurrentProcess())
    except Exception:
        pass

_active_subproc = None

def _cleanup_handler(sig, frame):
    global _active_subproc
    if _active_subproc is not None:
        try:
            _active_subproc.terminate()
            _active_subproc.kill()
        except Exception:
            pass
    sys.exit(0)

try:
    signal.signal(signal.SIGINT, _cleanup_handler)
    signal.signal(signal.SIGTERM, _cleanup_handler)
except Exception:
    pass

def log_progress(pct: float):
    """Format expected by Upscayl: e.g. 25.50%"""
    clamped = max(0.0, min(100.0, pct))
    msg = f"{clamped:.2f}%"
    print(msg, file=sys.stderr, flush=True)
    print(msg, file=sys.stdout, flush=True)

def find_model_file(model_name: str, search_dirs: list[str]) -> Optional[str]:
    """Finds a model file by name or path across known model directories."""
    # Check if exact path provided
    if os.path.isfile(model_name):
        return model_name
    
    # Extensions to test
    valid_exts = [".pth", ".safetensors", ".pt", ".bin", ".onnx"]
    clean_name = model_name
    for ext in valid_exts:
        if clean_name.lower().endswith(ext):
            clean_name = clean_name[:-len(ext)]
            break

    for d in search_dirs:
        if not d or not os.path.exists(d):
            continue
        # Direct check
        for ext in ["", ".pth", ".safetensors", ".pt", ".onnx", ".bin"]:
            candidate = os.path.join(d, model_name + ext)
            if os.path.isfile(candidate):
                return candidate
            candidate = os.path.join(d, clean_name + ext)
            if os.path.isfile(candidate):
                return candidate
        
        # Recursive check inside subdirectories (like upscale_models, SEEDVR2)
        for root, _, files in os.walk(d):
            for f in files:
                f_lower = f.lower()
                clean_lower = clean_name.lower()
                if f_lower == clean_lower or f_lower.startswith(clean_lower):
                    for ext in valid_exts:
                        if f_lower.endswith(ext):
                            return os.path.join(root, f)
    return None

def run_spandrel_upscale(
    input_path: str,
    output_path: str,
    model_path: str,
    target_scale: Optional[float] = None,
    custom_width: Optional[int] = None,
    tile_size: int = 1024,
    tile_overlap: int = 48,
    device: str = "cuda",
    cached_model_tuple: Optional[Tuple[Any, Any, Any]] = None
) -> Tuple[Any, Any, Any]:
    import torch
    import torchvision.transforms.functional as TF
    from PIL import Image
    import spandrel

    device_obj = torch.device(device if torch.cuda.is_available() else "cpu")

    if torch.cuda.is_available() and device_obj.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True

    if cached_model_tuple is not None:
        model, model_desc, dtype = cached_model_tuple
    else:
        print(f"Loading model via Spandrel: {model_path}", file=sys.stderr, flush=True)
        print(f"Loading neural model: {os.path.basename(model_path)}", file=sys.stdout, flush=True)
        loader = spandrel.ModelLoader(device=device)
        model_desc = loader.load_from_file(model_path)
        
        # Determine supported dtype
        model = model_desc.model.to(device_obj).eval()
        use_half = False
        try:
            if hasattr(model_desc, "supports_half") and model_desc.supports_half:
                model = model.half()
                use_half = True
        except Exception:
            use_half = False

        dtype = torch.float16 if use_half else torch.float32

    img = Image.open(input_path).convert("RGB")
    w, h = img.size
    native_scale = getattr(model_desc, "scale", 4)
    print(f"Input: {w}x{h}, Model Native Scale: {native_scale}x, Target Scale: {target_scale}x", file=sys.stderr, flush=True)

    log_progress(10.0)

    # Detect if model is a Vision Transformer (DAT, HAT, SwinIR, Restormer, etc.)
    arch_id = str(getattr(getattr(model_desc, "architecture", None), "id", "")).lower()
    arch_name = str(getattr(getattr(model_desc, "architecture", None), "name", "")).lower()
    model_cls = type(model_desc.model).__name__.lower()
    path_lower = model_path.lower()
    is_transformer = any(
        k in arch_id or k in arch_name or k in model_cls or k in path_lower
        for k in ["dat", "hat", "swin", "transformer", "attention", "vit", "restormer"]
    )

    # Tiling logic:
    # Transformers have O(N^2) quadratic self-attention memory complexity.
    # On a 1024x1024 tile, DAT in FP32 requires ~23 GB VRAM, exhausting physical GPU memory and triggering PCIe host paging.
    # Clamping tile size to 512 for transformers reduces peak VRAM to ~3.3 GB and processes each tile in ~4 seconds.
    effective_tile_size = tile_size
    if is_transformer:
        if effective_tile_size <= 0 or effective_tile_size > 512:
            effective_tile_size = 512
        needs_tiling = (w > effective_tile_size or h > effective_tile_size)
    else:
        needs_tiling = (effective_tile_size > 0) and (w > effective_tile_size or h > effective_tile_size)

    effective_tile_overlap = min(tile_overlap, effective_tile_size // 4)

    # Setup autocast for Tensor Core acceleration and lower peak memory
    use_autocast = torch.cuda.is_available() and device_obj.type == "cuda"
    autocast_dtype = torch.bfloat16 if (use_autocast and torch.cuda.is_bf16_supported()) else torch.float16

    if not needs_tiling:
        tensor = TF.to_tensor(img).unsqueeze(0).to(device_obj, dtype=dtype)
        with torch.inference_mode():
            if use_autocast:
                with torch.autocast(device_type="cuda", dtype=autocast_dtype):
                    out_tensor = model(tensor)
            else:
                out_tensor = model(tensor)
        out_tensor = out_tensor.squeeze(0).clamp(0, 1).float().cpu()
        out_img = TF.to_pil_image(out_tensor)
        log_progress(80.0)
    else:
        # Perform tiled processing with Hann-cosine feathered blending to eliminate tile borders
        print(f"Performing tiled inference (tile_size={effective_tile_size}, overlap={effective_tile_overlap})", file=sys.stderr, flush=True)
        out_w = w * native_scale
        out_h = h * native_scale
        out_canvas = torch.zeros((3, out_h, out_w), dtype=torch.float32)
        weight_canvas = torch.zeros((1, out_h, out_w), dtype=torch.float32)

        stride = effective_tile_size - effective_tile_overlap
        x_steps = math.ceil((w - effective_tile_size) / stride) + 1 if w > effective_tile_size else 1
        y_steps = math.ceil((h - effective_tile_size) / stride) + 1 if h > effective_tile_size else 1
        total_tiles = x_steps * y_steps
        current_tile = 0

        for yi in range(y_steps):
            y1 = min(yi * stride, max(0, h - effective_tile_size))
            y2 = min(y1 + effective_tile_size, h)
            for xi in range(x_steps):
                x1 = min(xi * stride, max(0, w - effective_tile_size))
                x2 = min(x1 + effective_tile_size, w)

                t_tile_start = time.time()
                tile = img.crop((x1, y1, x2, y2))
                tile_tensor = TF.to_tensor(tile).unsqueeze(0).to(device_obj, dtype=dtype)
                with torch.inference_mode():
                    if use_autocast:
                        with torch.autocast(device_type="cuda", dtype=autocast_dtype):
                            out_tile = model(tile_tensor).squeeze(0).float().cpu()
                    else:
                        out_tile = model(tile_tensor).squeeze(0).float().cpu()
                tile_elapsed = time.time() - t_tile_start

                # VRAM Thrashing Detection:
                # If a single tile takes over 14s, or free VRAM is depleted,
                # the WDDM driver is thrashing GPU allocations across the PCIe bus.
                if tile_elapsed > 14.0:
                    print(f"THRASHING_WARNING: VRAM memory thrashing detected (tile {current_tile + 1} took {tile_elapsed:.1f}s via PCIe host paging). Upscaling is significantly slower than normal.", file=sys.stdout, flush=True)
                    print(f"THRASHING_WARNING: VRAM memory thrashing detected (tile {current_tile + 1} took {tile_elapsed:.1f}s via PCIe host paging). Upscaling is significantly slower than normal.", file=sys.stderr, flush=True)
                elif torch.cuda.is_available() and device_obj.type == "cuda":
                    try:
                        free_b, total_b = torch.cuda.mem_get_info(device_obj)
                        if free_b < 256 * 1024 * 1024:
                            print(f"THRASHING_WARNING: Critical VRAM pressure ({free_b / (1024 * 1024):.0f}MB free). GPU memory paging active.", file=sys.stdout, flush=True)
                    except Exception:
                        pass

                # Destination coordinates
                dx1, dy1 = x1 * native_scale, y1 * native_scale
                dx2, dy2 = x2 * native_scale, y2 * native_scale

                # Cosine-feathered blending mask
                th, tw = out_tile.shape[1], out_tile.shape[2]
                mask = torch.ones((1, th, tw), dtype=torch.float32)
                feather = min(effective_tile_overlap * native_scale, tw // 2, th // 2)
                if feather > 0:
                    # Hann window ramp: 0.5 * (1 - cos(pi * t))
                    ramp = 0.5 - 0.5 * torch.cos(torch.linspace(0, math.pi, feather))
                    if xi > 0:
                        mask[:, :, :feather] *= ramp
                    if xi < x_steps - 1:
                        mask[:, :, -feather:] *= ramp.flip(0)
                    if yi > 0:
                        mask[:, :feather, :] *= ramp.unsqueeze(1)
                    if yi < y_steps - 1:
                        mask[:, -feather:, :] *= ramp.flip(0).unsqueeze(1)

                out_canvas[:, dy1:dy2, dx1:dx2] += out_tile * mask
                weight_canvas[:, dy1:dy2, dx1:dx2] += mask

                current_tile += 1
                pct = 10.0 + (current_tile / total_tiles) * 70.0
                print(f"Tiled inference: processing tile {current_tile}/{total_tiles}", file=sys.stdout, flush=True)
                log_progress(pct)

        out_canvas = out_canvas / weight_canvas.clamp(min=1e-5)
        out_img = TF.to_pil_image(out_canvas.clamp(0, 1))
        del out_canvas, weight_canvas
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    # Handle resizing if target scale or custom width differ
    if custom_width and custom_width > 0:
        if out_img.width != custom_width:
            print("Resizing to custom width...", flush=True)
            new_h = int(round(out_img.height * (custom_width / out_img.width)))
            out_img = out_img.resize((custom_width, new_h), Image.Resampling.LANCZOS)
    elif target_scale and abs(target_scale - native_scale) > 0.01:
        print(f"Resizing to target scale {target_scale}x...", flush=True)
        target_w = int(round(w * target_scale))
        target_h = int(round(h * target_scale))
        out_img = out_img.resize((target_w, target_h), Image.Resampling.LANCZOS)

    log_progress(95.0)
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    out_img.save(output_path)
    log_progress(100.0)
    print(f"Upscale complete! Saved to {output_path}", file=sys.stderr, flush=True)

    return (model, model_desc, dtype)

def seedvr2_target_res(input_path: str, target_scale: float, resolution: Optional[int] = None) -> int:
    """Short-edge resolution SeedVR2 should synthesize at for this image."""
    from PIL import Image

    if resolution is not None and resolution > 0:
        return resolution

    # Read input dimensions to prevent catastrophic downscaling
    with Image.open(input_path) as in_im:
        in_short = min(in_im.size)

    # High-resolution DiT synthesis up to 2160p (4K short edge) provides pristine micro-details.
    # For target_res > 1080, BlockSwap (16 blocks) and VAE tiling keep VRAM strictly within 18GB without thrashing.
    if in_short >= 2160:
        return 2160
    desired_res = int(round(in_short * target_scale))
    return min(2160, max(in_short, desired_res))


def _resolve_seedvr2_dit_name(dit_model: str) -> str:
    dit_name = os.path.basename(dit_model)
    if dit_name.endswith(".safetensors") or dit_name.endswith(".gguf"):
        return dit_name
    # Match against known names
    candidates = [
        "seedvr2_ema_7b_fp16.safetensors",
        "seedvr2_ema_3b_fp16.safetensors",
        "seedvr2_ema_7b_sharp_fp16.safetensors",
        "seedvr2_ema_3b_fp8_e4m3fn.safetensors",
    ]
    for c in candidates:
        if dit_name.lower() in c.lower():
            return c
    return "seedvr2_ema_7b_fp16.safetensors"


def _seedvr2_postprocess(
    input_path: str,
    output_path: str,
    target_scale: float,
    custom_width: Optional[int],
):
    """Ensure final output matches requested custom_width or target_scale."""
    from PIL import Image

    if not os.path.exists(output_path):
        return
    with Image.open(input_path) as in_im:
        in_w, in_h = in_im.size
    with Image.open(output_path) as out_im:
        out_im.load()
        curr_w, curr_h = out_im.size
        final_w, final_h = curr_w, curr_h
        if custom_width and custom_width > 0:
            final_w = custom_width
            final_h = int(round(in_h * (custom_width / in_w)))
        elif target_scale and target_scale > 1.0:
            final_w = int(round(in_w * target_scale))
            final_h = int(round(in_h * target_scale))
            # Safety cap: prevent accidental gigapixel memory exhaustion
            max_edge = 16384
            if final_w > max_edge or final_h > max_edge:
                scale_down = min(max_edge / final_w, max_edge / final_h)
                final_w = int(round(final_w * scale_down))
                final_h = int(round(final_h * scale_down))
        if (curr_w, curr_h) != (final_w, final_h):
            print(f"Post-resizing SeedVR2 output ({curr_w}x{curr_h}) to target ({final_w}x{final_h})...", file=sys.stderr, flush=True)
            resized = out_im.resize((final_w, final_h), Image.Resampling.LANCZOS)
        else:
            resized = None
    if resized is not None:
        resized.save(output_path)


def run_seedvr2_group(
    pairs: list,
    dit_model: str,
    target_res: int,
    target_scale: float = 4.0,
    custom_width: Optional[int] = None,
    color_correction: str = "lab",
    vae_tiled: Optional[bool] = None,
    on_start=None,
    on_done=None,
):
    """
    Upscale many images with ONE SeedVR2 process so the DiT/VAE weights are loaded once
    and stay cached between images (instead of reloading per image).
    `pairs` is a list of (input_path, output_path). on_start(in, out) fires before an
    image begins and on_done(in, out) the moment its output is finalized.
    """
    global _active_subproc
    import re
    import shutil
    import subprocess
    import tempfile

    seedvr_cli = r"D:\_krea2\custom_nodes\seedvr2_videoupscaler\inference_cli.py"
    python_exe = sys.executable
    single = len(pairs) == 1

    dit_name = _resolve_seedvr2_dit_name(dit_model)
    print(f"[SeedVR2 Engine] {len(pairs)} image(s) with {dit_name} -> DiT resolution: {target_res}px", file=sys.stderr, flush=True)

    # Search for directory that actually holds this model file
    model_dirs = [
        r"C:\models\SEEDVR2",
        r"D:\_krea2\models\SEEDVR2",
        r"E:\models\SEEDVR2",
        r"D:\models\SEEDVR2"
    ]
    model_dir = None
    for md in model_dirs:
        if os.path.exists(os.path.join(md, dit_name)):
            model_dir = md
            break
    if not model_dir:
        for md in model_dirs:
            if os.path.exists(md):
                model_dir = md
                break

    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"

    remaining = list(pairs)  # pairs not yet finalized, in processing order
    by_stem = {Path(i).stem: (i, o) for i, o in pairs}

    def finalize(in_path: str, produced: str, out_path: str):
        if not os.path.exists(produced):
            return False
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        if os.path.abspath(produced) != os.path.abspath(out_path):
            shutil.move(produced, out_path)
        _seedvr2_postprocess(in_path, out_path, target_scale, custom_width)
        remaining[:] = [p for p in remaining if p[0] != in_path]
        if on_done:
            on_done(in_path, out_path)
        if remaining and on_start:
            on_start(*remaining[0])
        return True

    def run_once(batch_pairs: list, use_cache: bool):
        global _active_subproc
        work_in = work_out = None
        if single:
            in_arg, out_arg = batch_pairs[0]
        else:
            # The CLI loads weights once per process when given a folder, so stage the group in one.
            work_in = tempfile.mkdtemp(prefix="seedvr_in_")
            work_out = tempfile.mkdtemp(prefix="seedvr_out_")
            for in_path, _ in batch_pairs:
                dst = os.path.join(work_in, os.path.basename(in_path))
                try:
                    os.link(in_path, dst)
                except Exception:
                    shutil.copy2(in_path, dst)
            in_arg, out_arg = work_in, work_out

        cmd = [
            python_exe,
            seedvr_cli,
            in_arg,
            "--output", out_arg,
            "--dit_model", dit_name,
            "--resolution", str(target_res),
            "--batch_size", "1",  # Crucial: 1-frame batch eliminates 3D temporal convolutions and duplicates
            "--color_correction", color_correction,
            "--output_format", "png"
        ]
        if model_dir:
            cmd.extend(["--model_dir", model_dir])

        if target_res > 1080:
            cmd.extend(["--blocks_to_swap", "16"])
        if target_res > 1080 or use_cache:
            cmd.extend(["--dit_offload_device", "cpu"])
        if use_cache:
            cmd.extend(["--vae_offload_device", "cpu", "--cache_dit", "--cache_vae"])
        if target_res > 1080 or vae_tiled:
            cmd.extend([
                "--vae_encode_tiled",
                "--vae_decode_tiled",
                "--vae_encode_tile_size", "1024",
                "--vae_encode_tile_overlap", "128",
                "--vae_decode_tile_size", "1024",
                "--vae_decode_tile_overlap", "128",
            ])

        print(f"Launching SeedVR2: {' '.join(cmd)}", file=sys.stderr, flush=True)
        if single:
            log_progress(10.0)

        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env
        )
        _active_subproc = proc

        try:
            for line in proc.stdout:
                print(line, end="", file=sys.stderr, flush=True)
                print(line, end="", file=sys.stdout, flush=True)
                if single:
                    if "Phase 1:" in line:
                        log_progress(25.0)
                    elif "Phase 2:" in line:
                        log_progress(50.0)
                    elif "Phase 3:" in line:
                        log_progress(75.0)
                    elif "Phase 4:" in line:
                        log_progress(90.0)
                    continue
                m = re.search(r"Output saved to:\s*(.+?)\s*$", line)
                if m:
                    produced = m.group(1).strip()
                    hit = by_stem.get(Path(produced).stem)
                    if hit and hit in remaining:
                        finalize(hit[0], produced, hit[1])
            proc.wait()
        finally:
            _active_subproc = None
            returncode = proc.returncode

        if work_out:
            # Pick up anything the log parser missed
            for in_path, out_path in list(batch_pairs):
                if (in_path, out_path) in remaining:
                    finalize(in_path, os.path.join(work_out, Path(in_path).stem + ".png"), out_path)
            shutil.rmtree(work_in, ignore_errors=True)
            shutil.rmtree(work_out, ignore_errors=True)
        return returncode

    if single:
        in_path, out_path = pairs[0]
        if on_start:
            on_start(in_path, out_path)
        rc = run_once(pairs, use_cache=False)
        if rc != 0:
            raise RuntimeError(f"SeedVR2 exited with code {rc}")
        if not os.path.exists(out_path):
            # CLI may have saved to an auto-generated path next to the output
            out_dir = os.path.dirname(os.path.abspath(out_path))
            candidates = glob.glob(os.path.join(out_dir, f"{Path(in_path).stem}*"))
            if candidates:
                newest = max(candidates, key=os.path.getmtime)
                if newest != out_path:
                    shutil.move(newest, out_path)
        remaining.clear()
        _seedvr2_postprocess(in_path, out_path, target_scale, custom_width)
        if on_done:
            on_done(in_path, out_path)
        log_progress(100.0)
        return

    if on_start:
        on_start(*remaining[0])
    rc = run_once(list(remaining), use_cache=True)
    if rc != 0 and remaining:
        # Weight caching may be unsupported with this config; retry the unfinished images uncached.
        print("SeedVR2 weight-cached run did not complete; retrying remaining images without caching...", file=sys.stderr, flush=True)
        if on_start:
            on_start(*remaining[0])
        rc = run_once(list(remaining), use_cache=False)
    if rc != 0 or remaining:
        raise RuntimeError(f"SeedVR2 exited with code {rc} ({len(remaining)} image(s) unfinished)")


def main():
    parser = argparse.ArgumentParser(description="Upscayl Modern Python Engine")
    parser.add_argument("-i", "--input", required=True, help="Input file or folder")
    parser.add_argument("-o", "--output", required=True, help="Output file or folder")
    parser.add_argument("-m", "--models_path", default="", help="Models search path")
    parser.add_argument("-n", "--model_name", required=True, help="Model name or file")
    parser.add_argument("-s", "--scale", default="4", help="Scale factor")
    parser.add_argument("-w", "--custom_width", default="", help="Custom width in px")
    parser.add_argument("-f", "--format", default="png", help="Output format (png, jpg, webp)")
    parser.add_argument("-c", "--compression", default="0", help="Compression level")
    parser.add_argument("-t", "--tile_size", default="1024", help="Tile size (0 to disable)")
    parser.add_argument("-g", "--gpu_id", default="0", help="GPU device ID")
    parser.add_argument("-x", "--tta", action="store_true", help="TTA mode")
    parser.add_argument("--resolution", default=None, help="Target resolution for SeedVR2 (default: auto)")
    parser.add_argument("--color_correction", default="wavelet_adaptive", help="Color correction for SeedVR2 (default: wavelet_adaptive)")
    parser.add_argument("--model_mapping", default=None, help="JSON file mapping filenames to specific models")
    parser.add_argument("--selected_files", default=None, help="JSON file containing array of selected filenames to include in batch")
    parser.add_argument("--progress_offset", type=int, default=0, help="Images already finished before this run (resumed batch)")
    parser.add_argument("--progress_total", type=int, default=0, help="Total images in the whole batch (resumed batch)")

    args = parser.parse_args()

    # Search paths for models
    search_dirs = [
        args.models_path,
        r"C:\models\upscale_models",
        r"C:\models\SEEDVR2",
        r"D:\_krea2\models\SEEDVR2",
        r"D:\models\upscale_models",
        r"E:\models\upscale_models",
        r"E:\models\SEEDVR2",
        r"C:\models",
        r"D:\models",
        r"E:\models"
    ]

    target_scale = float(args.scale) if args.scale else 4.0
    custom_w = int(args.custom_width) if args.custom_width and args.custom_width.isdigit() else None
    tile_sz = int(args.tile_size) if args.tile_size and args.tile_size.isdigit() else 1024

    # Load model mapping if provided
    model_mapping = {}
    if args.model_mapping and os.path.isfile(args.model_mapping):
        try:
            with open(args.model_mapping, "r", encoding="utf-8") as f:
                model_mapping = json.load(f)
            print(f"Loaded model mapping with {len(model_mapping)} per-file rules.", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"Warning: Failed to parse model_mapping file: {e}", file=sys.stderr, flush=True)

    # Load selected files list if provided
    selected_files_set = None
    if args.selected_files and os.path.isfile(args.selected_files):
        try:
            with open(args.selected_files, "r", encoding="utf-8") as f:
                raw_selected = json.load(f)
                selected_files_set = set(raw_selected)
            print(f"Filtering batch to {len(selected_files_set)} selected images.", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"Warning: Failed to parse selected_files file: {e}", file=sys.stderr, flush=True)

    # Determine if input is a single file or a folder
    if os.path.isfile(args.input):
        inputs = [(args.input, args.output)]
    elif os.path.isdir(args.input):
        os.makedirs(args.output, exist_ok=True)
        valid_exts = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
        files = [f for f in os.listdir(args.input) if Path(f).suffix.lower() in valid_exts]
        if selected_files_set is not None:
            files = [
                f for f in files
                if f in selected_files_set
                or os.path.join(args.input, f) in selected_files_set
                or Path(f).name in selected_files_set
            ]
        inputs = [
            (
                os.path.join(args.input, f),
                os.path.join(args.output, f"{Path(f).stem}_upscayled.{args.format}")
            )
            for f in files
        ]
    else:
        raise FileNotFoundError(f"Input path does not exist: {args.input}")

    total_images = len(inputs)
    if total_images == 0:
        print("No images selected or found to process.", file=sys.stderr, flush=True)
        log_progress(100.0)
        return
    spandrel_model_cache = {}  # Cache loaded models on GPU to avoid reloading weights repeatedly

    # Resolve the model for every image up front so images sharing a model can be processed
    # together: each model's weights are loaded once, kept resident for its whole group, and
    # released only when the batch moves on to a different model.
    assignments = []  # (in_file, out_file, model)
    for in_file, out_file in inputs:
        in_stem = Path(in_file).name
        assigned_model = (
            model_mapping.get(in_stem)
            or model_mapping.get(in_file)
            or args.model_name
        )

        if assigned_model.lower() == "auto":
            try:
                from classifier_service import classify_image
                clf = classify_image(in_file)
                assigned_model = clf.get("suggestedModel", "4xRealWebPhoto_v4_dat2")
            except Exception:
                assigned_model = "4xRealWebPhoto_v4_dat2"
        assignments.append((in_file, out_file, assigned_model))

    groups = {}  # model -> [(in_file, out_file)], insertion-ordered by first appearance
    for in_file, out_file, model in assignments:
        groups.setdefault(model, []).append((in_file, out_file))
    if len(groups) > 1:
        summary = ", ".join(f"{m} x{len(v)}" for m, v in groups.items())
        print(f"Batch grouped by model: {summary}", file=sys.stderr, flush=True)

    # A resumed batch reports progress against the original total, not just what is left
    completed = max(0, args.progress_offset)
    total_images = max(total_images + completed, args.progress_total)
    current_model = {"name": None}

    def on_start(in_file, out_file):
        n = completed + 1
        in_stem = Path(in_file).name
        # Emit structured protocol line for Electron frontend
        print(f"BATCH_CURRENT_IMAGE:{in_file}|{n}|{total_images}", file=sys.stdout, flush=True)
        print(f"BATCH_CURRENT_IMAGE:{in_file}|{n}|{total_images}", file=sys.stderr, flush=True)
        print(f"[{n}/{total_images}] Processing {in_stem} with model '{current_model['name']}'", file=sys.stdout, flush=True)
        print(f"[{n}/{total_images}] Processing {in_file} -> {out_file}", file=sys.stderr, flush=True)

    def on_done(in_file, out_file):
        nonlocal completed
        completed += 1
        print(f"BATCH_IMAGE_DONE:{out_file}|{completed}|{total_images}", file=sys.stdout, flush=True)
        print("Successful", file=sys.stdout, flush=True)
        log_progress((completed / total_images) * 100.0)

    def release_gpu():
        spandrel_model_cache.clear()
        try:
            import gc
            gc.collect()
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass

    for assigned_model, group in groups.items():
        current_model["name"] = assigned_model
        is_seedvr = "seedvr" in assigned_model.lower() or "seed" in assigned_model.lower()

        if is_seedvr:
            release_gpu()  # SeedVR2 runs in its own process; free any resident Spandrel weights first
            fixed_res = int(args.resolution) if args.resolution and args.resolution.isdigit() else None
            # One SeedVR2 process per (model, resolution) bucket keeps the weights loaded across images.
            buckets = {}
            for in_file, out_file in group:
                res = seedvr2_target_res(in_file, target_scale, fixed_res)
                buckets.setdefault(res, []).append((in_file, out_file))
            for res, pairs in buckets.items():
                run_seedvr2_group(
                    pairs,
                    dit_model=assigned_model,
                    target_res=res,
                    target_scale=target_scale,
                    custom_width=custom_w,
                    color_correction=args.color_correction,
                    on_start=on_start,
                    on_done=on_done,
                )
        else:
            model_file = find_model_file(assigned_model, search_dirs)
            if not model_file:
                raise FileNotFoundError(f"Could not locate model '{assigned_model}' in search paths.")

            # Free the previous group's weights before loading the next model
            if model_file not in spandrel_model_cache:
                release_gpu()

            for in_file, out_file in group:
                on_start(in_file, out_file)
                loaded_tuple = run_spandrel_upscale(
                    input_path=in_file,
                    output_path=out_file,
                    model_path=model_file,
                    target_scale=target_scale,
                    custom_width=custom_w,
                    tile_size=tile_sz,
                    cached_model_tuple=spandrel_model_cache.get(model_file)
                )
                spandrel_model_cache[model_file] = loaded_tuple
                on_done(in_file, out_file)

                # Clear PyTorch caching allocator between images to prevent VRAM fragmentation
                # (does not unload the resident model weights)
                try:
                    import torch
                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                except Exception:
                    pass

    log_progress(100.0)

if __name__ == "__main__":
    main()
