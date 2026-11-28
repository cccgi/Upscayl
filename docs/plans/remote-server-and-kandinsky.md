# Plan: PC upscale server, Mac client, and Kandinsky ImageSR 2.0

Status: planning. No code in this document is built yet except where marked **done**.

## 0. Goals

1. **PC as server.** The Upscayl app on the RTX 3090 keeps all its current features and also accepts upscale requests from other machines.
2. **Mac as client.** The Mac app runs without any local model. It sends images to the PC, receives results, and shows them in the same UI it has today.
3. **Kandinsky ImageSR 2.0 as a selectable model.** It runs on the PC, and it is exposed to Mac clients through the same server.

Non-goals for this plan: a public internet service, cloud GPUs, accounts, or multi-user queues.

## 1. What is already done

| Item | State |
|---|---|
| ComfyUI node pack `ComfyUI-JanRT-Upscalers` v0.1.0 in `D:\_Krea2\custom_nodes` | **done**, loads with 6 nodes, no new errors |
| Kandinsky shards, `D:\_Krea2\models\kandinsky_sr\Kandinsky-ImageSR-2.0\transformer\` | **done**, see 1.1 |
| FLUX.1 VAE `D:\_Krea2\models\vae\ae.safetensors` | **done** (copied from `C:\models\vae\ae.safetensors`, 335,304,388 bytes) |
| ComfyUI workflow `janrt_upscalers_kandinsky.json` | **done**, ran end to end, 960×1280 → 3840×5120, clean output |
| Remote engine prototype `remote-engine/server.py` + `electron/utils/remote-engine.ts` | **done**, passes 10 protocol checks against a stub engine; not tested with the real engine |

### 1.1 Shard reconstruction check (done)

- The index lists 757 tensors across 3 shards. Every tensor is in the shard the index names. Nothing is missing and nothing is extra.
- Shard sizes match the index. The total is 10.25 GB, which matches the index's `total_size`.
- SHA-256 of all three shards matches the pinned values in the JanRT pack's `kandinsky_sr/weights.py`, which are the Hugging Face LFS hashes for revision `7d5b5ed`.
- ComfyUI loaded the release and produced a valid image.

**Decision needed (see §9, Q5):** keep the diffusers shard layout (recommended), or also write a single merged `.safetensors`. The shard layout is what the official package and the ComfyUI pack both load, and it is the only layout with an official SHA-256 manifest. A merged file would be a new artifact with no upstream hash, and Upscayl's model scanner would still need a manifest to find it.

## 2. Kandinsky ImageSR 2.0 in Upscayl

### 2.1 Facts that drive the design

- x2 and x4 only. Default creativity `one_step_t`: x2 = 0.15, x4 = 0.244. Level 4 is the default.
- Tiles internally at 1024 px with 25% overlap. The Upscayl tile-size and TTA controls do not apply.
- Needs `torch>=2.6`, `diffusers>=0.41`, `transformers>=5.20,<6`, `accelerate`, `safetensors>=0.8`, and `kandinsky_image_sr` (pip, from GitHub).
- Needs the FLUX.1 VAE (`ae.safetensors`) for encode and decode. The official pipeline loads it from the model repo's `vae/`, which is the diffusers layout. The ComfyUI pack instead uses the original `ae.safetensors`. These must be checked against each other (see Milestone M1).
- Measured on H100 by the author: 1K→4K takes 7.8 s. Expect roughly 3–4× slower on a 3090. This is an estimate, not a measurement.
- License: MIT for weights and code. Provenance flag: the HF upload commit describes a private evaluation bundle. Decision in §9, Q6.

### 2.2 Why the official package and not the JanRT code

The JanRT pack is a re-implementation that depends on ComfyUI's `comfy.*` modules. Upscayl's engine runs as a plain Python process, so it can't use those modules. The official package has no ComfyUI dependency and is the reference the pack was checked against (author reports 54 dB PSNR at x2 and 52 dB at x4).

### 2.3 Environment

- Install `kandinsky_image_sr` and its pins into a **separate venv** (recommended, see §9 Q1). Do not install `transformers>=5.20` into the `krea2` env, because ComfyUI and other packs there depend on the current pins.
- The engine chooses an interpreter per model. Add a config value `UPSCAYL_KANDINSKY_PYTHON`, with the venv path as the default. The spawn code in `electron/utils/spawn-upscayl.ts` uses this interpreter only for the Kandinsky model.

### 2.4 Changes, in order

1. **Model manifest.** Each folder-based model gets an `upscayl-model.json` next to its files:
   ```json
   {"id": "kandinsky-imagesr-2.0", "name": "Kandinsky ImageSR 2.0", "engine": "kandinsky",
    "scales": [2, 4], "files": ["transformer/config.json", "transformer/diffusion_pytorch_model-00001-of-00003.safetensors", "..."],
    "revision": "7d5b5ed7def0b45b98f398c0b295a6b1658863db", "license": "MIT"}
   ```
   `electron/utils/get-models.ts` currently scans single files with image extensions in fixed Windows folders. It must also read manifests, which removes the need to hard-code folder names.
2. **Engine backend.** Add a `kandinsky` branch in `resources/engine/upscayl_engine.py`, before the Spandrel path. It calls `KandinskyImageSRPipeline` with `upscale_factor` from `-s` and `one_step_t` from a fixed table keyed by scale. It ignores `-t` and `-x`, and reports progress through the existing `log_progress` lines.
3. **Routing.** Route by manifest `engine`, not by substring. The current `isPyTorchOrModern` check in `spawn-upscayl.ts` matches on `seed` and `dat` and would not match Kandinsky reliably.
4. **UI.** When the selected model's manifest has `scales: [2, 4]`, disable 3x and hide the tile-size and TTA controls. Add creativity as a later option, not in the first version.
5. **Verification.** See M1.

### 2.5 Milestone M1: Kandinsky CLI (on the PC, no UI)

- Install the venv. Run the official pipeline on `upscalers_portrait.png` at x4.
- Confirm the pipeline loads the **local** shards (`from_pretrained(<local dir>)`). If it only accepts a repo id, fall back to a copy of the model folder with the expected layout, and record that decision.
- Confirm which VAE the official pipeline uses. If it needs the diffusers `vae/` folder, copy that folder into the model folder too. Do not assume `ae.safetensors` is interchangeable.
- Compare the output to the ComfyUI output (same input, x4, creativity 4). Acceptance: PSNR between them ≥ 40 dB, and no visible tile seams.
- Record peak VRAM and time per 1 MP on the 3090.

## 3. Server on the PC

### 3.1 Shape

The server runs **inside the Upscayl Electron app**, not as a separate program. The PC user already has the app open, so this adds no new thing to start. A setting turns it on:

- Off by default.
- On: listens on a chosen interface (default `127.0.0.1`; the user picks the Tailscale or LAN address), a chosen port (default `8765`), and a token that is generated once and shown in Settings.

`remote-engine/server.py` becomes unnecessary once this exists. Keep it only as a headless fallback, or delete it.

### 3.2 Engine backend interface

Both the local UI and remote requests call one scheduler. Introduce an interface in the main process:

```ts
interface EngineBackend {
  capabilities(): Promise<Capabilities>;          // models, scales, gpu, version
  run(job: JobSpec, sink: EventSink): Cancelable;  // progress lines + outputs
}
```

- `LocalBackend` wraps the existing `spawnUpscayl` path (unchanged behavior).
- `RemoteBackend` is the Mac-side client (§4).
- `GpuScheduler` serializes jobs on the PC: one GPU job at a time, local or remote. This is required, because SeedVR2 and Kandinsky together can exceed 24 GB. A remote job waits in a queue while a local batch runs, and the client shows it as "queued".

### 3.3 Typed job spec instead of argv passthrough

The current remote prototype sends the CLI argv from the Mac. That works, but it ties the Mac to CLI flags and leaks file-argument shape into the protocol. For the real server, the request should be typed:

```json
{ "model": "kandinsky-imagesr-2.0", "scale": 4, "format": "png", "compression": 0,
  "customWidth": null, "tileSize": 1024, "tta": false, "gpuId": "0",
  "perFileModel": {"photo1.jpg": "dat2"}, "selectedFiles": ["photo1.jpg"],
  "inputs": ["photo1.jpg", "photo2.jpg"] }
```

The PC server builds the engine argv. Progress and output lines keep their existing text formats, so the renderer's parsing does not change.

### 3.4 HTTP API (v1)

All requests carry `Authorization: Bearer <token>`. Paths are versioned under `/v1`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/capabilities` | app version, engine version, models (id, name, scales, engine), GPU name, VRAM total and free, queue length |
| POST | `/v1/jobs` | create a job from a JobSpec, returns `{id}` |
| PUT | `/v1/jobs/{id}/inputs/{name}` | upload one input (raw bytes, size limit per file) |
| POST | `/v1/jobs/{id}/start` | queue the job |
| GET | `/v1/jobs/{id}/events` | Server-Sent Events: `progress`, `image_done`, `error`, `done`, `cancelled` |
| GET | `/v1/jobs/{id}/outputs/{name}` | download one result |
| POST | `/v1/jobs/{id}/cancel` | cancel; kills the engine process tree |
| DELETE | `/v1/jobs/{id}` | delete server-side inputs and outputs |
| POST | `/v1/analyze` | run the image classifier on one uploaded image (moves `analyze-image` to the PC) |

Why SSE over polling: the Mac sees progress in real time without many requests, and a dropped connection can resume with `Last-Event-ID`. The current prototype polls with `since=N`; that works too, and it is the fallback if SSE gives trouble through Tailscale.

### 3.5 Security

- Bind only to the address the user chose. Never `0.0.0.0` unless the user selects it, and warn when they do.
- Token: 32 random bytes, stored in the PC's Electron `safeStorage`. Compared in constant time.
- Upload limits: per-file size cap (default 200 MB), total per job cap, and a maximum number of inputs per job. Requests over the cap are rejected before the body is read.
- No client-supplied filesystem paths. Inputs and outputs live in server-owned job folders named by UUID. File names from the client are sanitized and must not contain `/`, `\`, or `..`.
- Rate limit failed authentications.
- Transport: Tailscale or LAN is the documented setup. Optional app-level TLS with a pinned self-signed certificate is a later step (Q7).

### 3.6 Milestone M2: server works with the existing stub engine

- Implement the endpoints above in `electron/server/` as separate modules.
- Test with `curl` and with the existing `test_remote.js` harness adapted to v1.
- Acceptance: all ten prototype checks pass, plus: auth rejects a wrong token, an oversized upload is refused, a second job waits while the first runs, cancel kills the engine process, and no path outside the job folder can be read.

## 4. Mac client

### 4.1 Shape

The Mac build runs in **remote-only mode**. It has no local engine, so it does not need the NCNN binary, Python, or CUDA. Its UI stays the same. Its engine calls go to `RemoteBackend`.

### 4.2 Connection

- **Settings → Upscale server:** name, address (for example `100.x.y.z:8765`), and token.
- **Test connection** calls `/v1/capabilities` and shows the GPU, the free VRAM, and the models.
- Token is stored in the macOS Keychain (Electron `safeStorage`).
- When the server is unreachable, the app shows an offline state and disables upscale actions. It does not retry silently for more than a short window.

### 4.3 Models

- The model list comes from `/v1/capabilities`, not from local folders.
- The local model scan and the Windows-only folder list in `get-models.ts` are skipped in remote-only mode.
- Each model shows its scales. Kandinsky shows 2x and 4x only.

### 4.4 Jobs

- Single image: upload, start, stream progress, download the result to the chosen output folder, then reuse the existing "done" and compare-view flow.
- Folder batch: upload the selected images as one job. The client keeps the existing progress and resume state. If the connection drops, the job keeps running on the PC; reconnecting resumes event streaming from `Last-Event-ID`, and the results are downloaded when the job finishes.
- Cancel calls `/cancel`.
- Results are written to the Mac's output folder, and metadata copy is done on the Mac, as today.

### 4.5 Milestone M4: Mac client against the M2 server

- Test on a Mac, which I cannot run from this Windows machine. Acceptance: upscale one image with each model, run a 20-image folder batch, cancel mid-batch, disconnect Wi-Fi mid-batch and reconnect, and confirm results are complete and no duplicate files appear.

## 5. Mac build overhaul

| Area | Current state | Change |
|---|---|---|
| Engine | Expects `resources/mac/bin`, which does not exist; Python classifier runs locally | Remote-only build: no engine resources, no classifier process |
| Config | Windows-only paths in `get-models.ts`, `get-resource-paths.ts` | Platform check; remote-only skips local paths entirely |
| Signing | `notarize.js` skips when Apple credentials are absent | Needs a Developer ID certificate for Gatekeeper-clean installs and for `electron-updater` on macOS (Q3) |
| Targets | `dist:mac` builds universal DMG and ZIP | Apple Silicon only is enough for the Mac (Q4) |
| Updates | `autoUpdate` wired for all platforms | Requires a signed build; test the update path before enabling it on Mac |
| Titlebar | `hiddenInset` on Mac, drag region present | Verify in remote-only UI |
| App Store | `FEATURE_FLAGS.APP_STORE_BUILD` code paths exist | Out of scope; do not build an App Store variant from this plan |

Build order: remote-only build flag → Mac build config → Developer ID signing → DMG → test install on a clean Mac.

## 6. Shared work between PC and Mac

- **Protocol types** in `common/`, so the server and client share one definition of `Capabilities`, `JobSpec`, and events.
- **Version field** in `/v1/capabilities`. The client refuses a server with a different major version and shows which version to install.
- **Error model:** errors use stable codes (`AUTH_FAILED`, `QUEUE_FULL`, `MODEL_NOT_FOUND`, `OOM`, `ENGINE_ERROR`, `CANCELLED`) so the client can show a clear message.
- **Logs:** both sides write to `electron-log` with a job ID on every line.

## 7. Milestones and order

| # | Milestone | Where it runs | Done when |
|---|---|---|---|
| M1 | Kandinsky CLI through the official package | PC | parity with ComfyUI output, VRAM and time recorded |
| M2 | Server API v1 in the Electron app, scheduler, auth, limits | PC | §3.6 acceptance passes with the stub engine and with the real engine |
| M3 | Kandinsky wired into the engine, manifest, routing, UI rules | PC | Kandinsky appears in the model list and upscales a folder |
| M4 | Mac remote-only client | Mac | §4.5 acceptance passes |
| M5 | Mac build: remote-only, signed, DMG | Mac | clean install on a second Mac, update path tested |
| M6 | Hardening | both | load test with 200-image batch, forced disconnects, token rotation, security review of §3.5 |

M1 and M2 can run in parallel, because M2 is tested with the stub engine.

## 8. Risks

- **Dependency conflicts.** `transformers>=5.20` may break other Upscayl engines. Mitigation: the separate venv (§2.3), and an engine test matrix run after each change.
- **VRAM contention.** Kandinsky plus SeedVR2 on 24 GB. Mitigation: `GpuScheduler` (§3.2), and unload idle models after a timeout.
- **Model load time.** Loading 10 GB per job is slow. Mitigation: keep the last-used model loaded, with an idle timeout. Measure in M1 first.
- **SHA-256 check time.** The first-load check hashes 10 GB. Mitigation: cache the verified state (the ComfyUI pack does this), same approach here.
- **Network throughput for batches.** Uploading large PNGs over Tailscale. Mitigation: measure in M4; offer JPEG/WebP upload for inputs as an option later.
- **Mac testing.** I cannot run the Mac build here. Mitigation: M4 and M5 acceptance on real hardware, with a checklist.
- **Upstream divergence.** The fork is far from upstream. Mitigation: put server and client code in new modules (`electron/server/`, `electron/remote/`) and keep edits to shared files small.
- **Security exposure.** Remote compute on a home PC. Mitigation: off by default, token, size limits, no client paths, Tailscale-only documentation.

## 9. Decisions needed from you

1. **Kandinsky Python environment:** a separate venv (recommended), or the shared `krea2` env?
2. **Server lifecycle:** runs inside the Upscayl GUI (recommended, simplest), or a headless service that starts with Windows?
3. **Mac signing:** do you have an Apple Developer ID? Without it, the Mac build needs a right-click Open on first launch, and auto-update will not work.
4. **Mac architecture:** Apple Silicon only (recommended, simpler), or universal?
5. **Kandinsky weights:** keep the shard layout (recommended), or also write a merged single `.safetensors`?
6. **Kandinsky provenance:** the HF commit describes a private evaluation bundle. Are you comfortable using these weights, given the MIT license on the card? If you want certainty, we can look for the release notes or contact the authors before shipping the model to anyone else.
7. **Transport security:** Tailscale or LAN only, documented (recommended for v1), or app-level TLS now?
8. **Protocol:** typed JobSpec API (recommended) instead of the argv passthrough in the current prototype?

## 10. Immediate next steps (once you answer §9)

1. M1: install the venv and run the official pipeline against the local shards.
2. M2 scaffolding: the `common/` protocol types and the `electron/server/` module skeleton.
3. Keep `remote-engine/server.py` and the current `remote-engine.ts` untouched until M2 replaces them.
