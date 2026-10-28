"use client";

import React, { useEffect, useState, useMemo } from "react";
import UpscaylSVGLogo from "@/components/icons/upscayl-logo-svg";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { translationAtom } from "@/atoms/translations-atom";
import {
  progressAtom,
  progressInfoAtom,
  selectedModelIdAtom,
  batchCurrentProcessingAtom,
  batchRunStatusAtom,
  batchViewModeAtom,
  batchCompareAtom,
} from "@/atoms/user-settings-atom";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import useLogger from "../hooks/use-logger";
import {
  Sparkles,
  Cpu,
  Layers,
  Timer,
  X,
  CheckCircle2,
  Activity,
  ArrowRight,
  FolderSync,
  AlertTriangle,
  Pause,
  Play,
  MemoryStick,
  LayoutGrid,
  Image as ImageIcon,
} from "lucide-react";

interface ProgressBarProps {
  progress: string;
  doubleUpscaylCounter: number;
  batchMode: boolean;
  resetImagePaths: () => void;
}

const PHASES = [
  { index: 1, label: "Encode", short: "Latent Prep" },
  { index: 2, label: "Super-Resolution", short: "AI Upscale" },
  { index: 3, label: "Decode", short: "Pixel Synth" },
  { index: 4, label: "Harmonize", short: "Export" },
];

function ProgressBar({
  progress,
  doubleUpscaylCounter,
  batchMode,
  resetImagePaths,
}: ProgressBarProps) {
  const [batchProgress, setBatchProgress] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const t = useAtomValue(translationAtom);
  const logit = useLogger();
  const progressInfo = useAtomValue(progressInfoAtom);
  const selectedModelId = useAtomValue(selectedModelIdAtom);
  const batchCurrentProcessing = useAtomValue(batchCurrentProcessingAtom);

  const setProgress = useSetAtom(progressAtom);
  const batchRunStatus = useAtomValue(batchRunStatusAtom);
  const [batchViewMode, setBatchViewMode] = useAtom(batchViewModeAtom);
  const setBatchCompare = useSetAtom(batchCompareAtom);
  const batchPaused =
    batchMode &&
    (batchRunStatus.state === "paused" ||
      batchRunStatus.state === "unloading" ||
      batchRunStatus.state === "unloaded");
  const isUnloading = batchMode && batchRunStatus.state === "unloading";
  const isUnloaded = batchMode && batchRunStatus.state === "unloaded";

  // Live stopwatch timer (frozen while the batch is paused or unloaded)
  useEffect(() => {
    if (batchPaused) return;
    const interval = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [batchPaused]);

  const formattedTime = useMemo(() => {
    const mins = Math.floor(elapsedSeconds / 60);
    const secs = elapsedSeconds % 60;
    return `${mins < 10 ? "0" : ""}${mins}:${secs < 10 ? "0" : ""}${secs}s`;
  }, [elapsedSeconds]);

  // Batch progress counting
  useEffect(() => {
    const progressString = progress.trim().replace(/\n/g, "");
    if (progressString.includes("Successful")) {
      setBatchProgress((prev) => prev + 1);
    }
  }, [progress]);

  // Listen for backend process termination
  useEffect(() => {
    // The batch has its own stop event (handled by the page); this one is for single images
    const onStopped = () => {
      if (batchMode) return;
      setProgress("");
      resetImagePaths();
    };
    if (typeof window !== "undefined" && (window as any).electron?.on) {
      (window as any).electron.on("upscayl-stopped", onStopped);
      return () => {
        (window as any).electron.off?.("upscayl-stopped", onStopped);
      };
    }
  }, [setProgress, resetImagePaths]);

  const stopHandler = () => {
    // Stopping one tab's run never touches the other tab's
    window.electron.send(
      batchMode ? ELECTRON_COMMANDS.STOP_BATCH : ELECTRON_COMMANDS.STOP,
      undefined,
    );
    setProgress("");
    resetImagePaths();
    logit("🛑 Stopping Upscayl");
  };

  // Pausing freezes the engine via a helper process (~1s); show that something is happening
  const [pauseBusy, setPauseBusy] = useState(false);
  useEffect(() => {
    setPauseBusy(false);
  }, [batchRunStatus.state]);

  const togglePauseHandler = () => {
    if (pauseBusy) return;
    setPauseBusy(true);
    // Safety net in case the state update never arrives
    setTimeout(() => setPauseBusy(false), 8000);
    window.electron.send(
      !batchPaused
        ? ELECTRON_COMMANDS.BATCH_PAUSE
        : ELECTRON_COMMANDS.BATCH_RESUME,
      undefined,
    );
  };

  const unloadHandler = () => {
    window.electron.send(ELECTRON_COMMANDS.BATCH_UNLOAD, undefined);
  };

  // Stall detection: If a step or tile takes >25s without progress, PCIe thrashing is active
  const [stallSeconds, setStallSeconds] = useState(0);

  useEffect(() => {
    setStallSeconds(0);
  }, [progress, progressInfo.percent]);

  useEffect(() => {
    if (batchPaused) {
      setStallSeconds(0);
      return;
    }
    const timer = setInterval(() => {
      setStallSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [batchPaused]);

  // Determine current display percentage
  const currentPct = useMemo(() => {
    if (progressInfo.percent > 0) return progressInfo.percent;
    const match = progress.match(/(\d+(?:\.\d+)?)%/);
    if (match) return parseFloat(match[1]);
    return 0;
  }, [progressInfo.percent, progress]);

  const isThrashingActive = useMemo(() => {
    return (
      Boolean(progressInfo.isThrashing) ||
      (stallSeconds >= 25 && currentPct > 0 && currentPct < 98)
    );
  }, [progressInfo.isThrashing, stallSeconds, currentPct]);

  // Overall batch progress (0% - 100%)
  const batchOverallPct = useMemo(() => {
    if (
      !batchMode ||
      !batchCurrentProcessing ||
      batchCurrentProcessing.totalImages <= 0
    ) {
      return null;
    }
    const { currentIndex, totalImages } = batchCurrentProcessing;
    const completed = Math.max(0, currentIndex - 1);
    const subPct = Math.min(100, Math.max(0, currentPct));
    const overall = ((completed + subPct / 100) / totalImages) * 100;
    return Math.min(100, Math.max(0, overall));
  }, [batchMode, batchCurrentProcessing, currentPct]);

  const effectivePct = batchOverallPct !== null ? batchOverallPct : currentPct;

  const activePhase = progressInfo.phaseIndex || 1;

  const modelDisplay = useMemo(() => {
    if (!selectedModelId) return "AI Upscaler";
    const clean = selectedModelId.replace(/\.(pth|safetensors|bin|onnx)$/i, "");
    if (clean.includes("FaceUpDAT")) return "FaceUpDAT (Face & Skin SOTA)";
    if (clean.includes("seedvr2_ema_7b_fp16"))
      return "SeedVR2 7B (Official SOTA)";
    if (clean.includes("seedvr2_ema_7b_sharp")) return "SeedVR2 7B Sharp (DiT)";
    if (clean.includes("seedvr2_ema_3b")) return "SeedVR2 3B DiT";
    if (clean.includes("RealWebPhoto") || clean.includes("dat2"))
      return "DAT-2 Transformer";
    if (clean.includes("UltraSharp")) return "UltraSharp Super-Res";
    return clean.replace(/_/g, " ");
  }, [selectedModelId]);

  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex select-none flex-col justify-between overflow-hidden">
      {/* SCANNING LASER SWEEP LINE OVER CANVAS */}
      {/* (folder view has its own per-thumbnail sweep that skips finished images) */}
      {!(batchMode && batchViewMode === "folder") && (
        <div className="ai-scan-line" />
      )}

      {/* TOP SUBTLE AMBIENT GRADIENT */}
      <div className="pointer-events-none h-20 w-full bg-gradient-to-b from-base-300/60 to-transparent" />

      {/* BOTTOM AMBIENT GRADIENT & FLOATING HUD PROGRESS CARD */}
      <div className="pointer-events-none flex w-full flex-col items-center justify-end bg-gradient-to-t from-base-300/90 via-base-300/40 to-transparent pb-7 pt-12">
        <div className="pointer-events-auto flex w-[94%] max-w-2xl flex-col gap-3 rounded-2xl border border-base-content/15 bg-base-200/90 p-4 shadow-2xl backdrop-blur-xl transition-all sm:p-5">
          {/* HEADER ROW */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-base-content/10 pb-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="relative flex h-8 w-8 items-center justify-center rounded-xl bg-primary/20 text-primary">
                <Sparkles className="h-4 w-4 animate-pulse" />
              </div>
              <div className="flex flex-col">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-base-content">
                    {batchMode ? "Batch Processing" : "Neural Super-Resolution"}
                  </span>
                  {doubleUpscaylCounter > 0 && (
                    <span className="badge badge-primary badge-xs font-semibold">
                      Pass {doubleUpscaylCounter}
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-medium text-base-content/70">
                  {batchMode
                    ? isUnloaded
                      ? "Paused · VRAM unloaded"
                      : isUnloading
                        ? "Paused · finishing current image, then unloading VRAM"
                        : batchPaused
                          ? "Paused"
                          : `Folder Queue`
                    : modelDisplay}
                </span>
              </div>
            </div>

            {/* Controls wrap onto a second line instead of overflowing the card */}
            <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
              {/* LIVE TIMER PILL */}
              <div className="flex items-center gap-1.5 rounded-full border border-base-content/10 bg-base-300/80 px-2.5 py-1 text-xs font-semibold tabular-nums text-base-content">
                <Timer className="h-3.5 w-3.5 text-primary" />
                <span>{formattedTime}</span>
              </div>

              {/* BATCH-ONLY: VIEW SWITCH, PAUSE / RESUME AND UNLOAD VRAM */}
              {batchMode && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      // Leaving folder view also closes any open before/after comparison
                      setBatchCompare(null);
                      setBatchViewMode((m) =>
                        m === "image" ? "folder" : "image",
                      );
                    }}
                    className="btn btn-ghost btn-xs h-7 rounded-lg border border-base-content/25 text-base-content hover:border-base-content/50"
                    title={
                      batchViewMode === "image"
                        ? "Show the whole folder as thumbnails with live progress"
                        : "Show the image being processed full size"
                    }
                  >
                    {batchViewMode === "image" ? (
                      <LayoutGrid className="mr-1 h-3.5 w-3.5" />
                    ) : (
                      <ImageIcon className="mr-1 h-3.5 w-3.5" />
                    )}
                    {batchViewMode === "image" ? "Folder view" : "Image view"}
                  </button>
                  <button
                    type="button"
                    onClick={togglePauseHandler}
                    disabled={pauseBusy}
                    className="btn btn-ghost btn-xs h-7 rounded-lg border border-info/50 text-info hover:border-info hover:bg-info/20"
                    title={
                      !batchPaused
                        ? "Freeze the batch. VRAM stays allocated; use Unload VRAM to free it."
                        : isUnloaded
                          ? "Reload the model and continue with the remaining images"
                          : "Continue the batch"
                    }
                  >
                    {!batchPaused ? (
                      <Pause className="mr-1 h-3.5 w-3.5" />
                    ) : (
                      <Play className="mr-1 h-3.5 w-3.5" />
                    )}
                    {pauseBusy
                      ? !batchPaused
                        ? "Pausing…"
                        : "Resuming…"
                      : !batchPaused
                        ? "Pause"
                        : "Resume"}
                  </button>
                  <button
                    type="button"
                    onClick={unloadHandler}
                    disabled={batchRunStatus.state !== "paused"}
                    className="btn btn-ghost btn-xs h-7 rounded-lg border border-warning/30 text-warning hover:border-warning hover:bg-warning/20 disabled:opacity-40"
                    title={
                      batchRunStatus.state === "paused"
                        ? "Finish the image in progress, then free all VRAM (for ComfyUI etc.). The rest of the queue stays paused until Resume."
                        : isUnloading
                          ? "Finishing the current image before unloading..."
                          : "Pause the batch first, then unload VRAM."
                    }
                  >
                    <MemoryStick className="mr-1 h-3.5 w-3.5" />
                    {isUnloading ? "Unloading…" : "Unload VRAM"}
                  </button>
                </>
              )}

              {/* STOP BUTTON */}
              <button
                type="button"
                onClick={stopHandler}
                className="btn btn-ghost btn-xs h-7 rounded-lg border border-error/30 text-error hover:border-error hover:bg-error/20"
                title={t("APP.PROGRESS_BAR.STOP_BUTTON_TITLE")}
              >
                <X className="mr-1 h-3.5 w-3.5" />
                Stop
              </button>
            </div>
          </div>

          {/* LIVE VRAM THRASHING WARNING BADGE */}
          {isThrashingActive && (
            <div className="flex animate-pulse items-center gap-2.5 rounded-xl border border-warning/50 bg-warning/15 px-3.5 py-2.5 text-warning shadow-lg transition-all">
              <AlertTriangle className="h-5 w-5 shrink-0 text-warning" />
              <div className="flex flex-col leading-tight">
                <span className="text-xs font-bold uppercase tracking-wider text-warning">
                  ⚠️ GPU VRAM Thrashing Active
                </span>
                <span className="text-[11px] font-medium text-warning/90">
                  GPU driver is paging VRAM across the PCIe bus. Upscaling is
                  running significantly slower than normal.
                </span>
              </div>
            </div>
          )}

          {/* MAIN PERCENTAGE & STAGE DESCRIPTION */}
          <div className="flex items-end justify-between pt-1">
            <div className="flex max-w-[70%] flex-col">
              <span className="truncate text-sm font-bold text-base-content">
                {batchMode && batchCurrentProcessing
                  ? `[${batchCurrentProcessing.currentIndex}/${batchCurrentProcessing.totalImages}] ${batchCurrentProcessing.currentImagePath.replace(/\\/g, "/").split("/").pop()}`
                  : batchMode
                    ? `${t("APP.PROGRESS_BAR.BATCH_UPSCAYL_IN_PROGRESS_TITLE")} ${batchProgress} files`
                    : progressInfo.phaseName || "Upscaling in Progress"}
              </span>
              <span
                className={`truncate text-xs ${isThrashingActive ? "font-semibold text-warning" : "text-base-content/70"}`}
              >
                {isThrashingActive
                  ? "⚠️ Memory thrashing active: PCIe paging transfers slowing down inference..."
                  : batchMode && batchCurrentProcessing
                    ? progressInfo.detailMessage ||
                      `Processing image with ${modelDisplay}`
                    : progressInfo.phaseDesc ||
                      "Computing deep transformer & diffusion super-resolution..."}
              </span>
            </div>

            <div className="flex flex-col items-end">
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-black tabular-nums tracking-tight text-primary sm:text-3xl">
                  {effectivePct.toFixed(1)}
                </span>
                <span className="text-sm font-semibold text-primary/80">%</span>
              </div>
              {batchOverallPct !== null && (
                <span className="text-[10px] font-semibold tabular-nums text-base-content/60">
                  Image: {currentPct.toFixed(0)}%
                </span>
              )}
            </div>
          </div>

          {/* SLEEK PROGRESS BAR WITH SHIMMER */}
          <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-base-300">
            <div
              className="h-full rounded-full bg-gradient-to-r from-primary via-accent to-secondary transition-all duration-300 ease-out"
              style={{ width: `${Math.max(3, effectivePct)}%` }}
            />
            {effectivePct < 99 && (
              <div className="pointer-events-none absolute inset-0 animate-pulse bg-gradient-to-r from-transparent via-white/20 to-transparent" />
            )}
          </div>

          {/* 4-PHASE STEP PIPELINE */}
          {!batchMode && (
            <div className="grid grid-cols-4 gap-1.5 pt-1">
              {PHASES.map((p) => {
                const isDone = activePhase > p.index;
                const isCurrent = activePhase === p.index;
                return (
                  <div
                    key={p.index}
                    className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] transition-all ${
                      isDone
                        ? "border-primary/30 bg-primary/10 font-semibold text-primary"
                        : isCurrent
                          ? "border-accent bg-accent/15 font-bold text-base-content shadow-sm"
                          : "border-base-content/10 bg-base-300/40 text-base-content/40"
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-primary" />
                    ) : isCurrent ? (
                      <div className="h-2 w-2 shrink-0 animate-ping rounded-full bg-accent" />
                    ) : (
                      <span className="shrink-0 font-mono text-[10px] opacity-60">
                        {p.index}
                      </span>
                    )}
                    <span className="truncate">{p.label}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* LIVE TERMINAL DETAIL LOG PILL */}
          {/* (batch mode already shows this line under the image title) */}
          {progressInfo.detailMessage && !batchMode && (
            <div className="flex items-center gap-2 rounded-lg border border-base-content/10 bg-base-300/50 px-2.5 py-1 font-mono text-[11px] text-base-content/75">
              <Activity className="h-3 w-3 shrink-0 animate-pulse text-accent" />
              <span className="truncate">{progressInfo.detailMessage}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default ProgressBar;
