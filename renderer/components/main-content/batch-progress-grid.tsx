"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import {
  batchCompareAtom,
  batchCurrentProcessingAtom,
  batchReportAtom,
  batchRunStatusAtom,
  batchSelectedFilesAtom,
  savedOutputPathAtom,
} from "../../atoms/user-settings-atom";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { sanitizePath } from "@common/sanitize-path";
import { Check, Pause } from "lucide-react";

const fileNameOf = (p: string) => p.replace(/\\/g, "/").split("/").pop() ?? "";

type Status = "done" | "current" | "queued" | "skipped";

/** Whole-folder thumbnail view of a running batch: done / current / queued at a glance. */
export default function BatchProgressGrid() {
  const report = useAtomValue(batchReportAtom);
  const current = useAtomValue(batchCurrentProcessingAtom);
  const selectedFiles = useAtomValue(batchSelectedFilesAtom);
  const runStatus = useAtomValue(batchRunStatusAtom);
  const outputPath = useAtomValue(savedOutputPathAtom);

  const [doneFiles, setDoneFiles] = useState<Set<string>>(new Set());
  const [follow, setFollow] = useState(true);
  const currentRef = useRef<HTMLDivElement | null>(null);
  const setCompare = useSetAtom(batchCompareAtom);

  // Double-click a finished image to open its before/after comparison
  const openCompare = async (filename: string, original: string) => {
    if (!report?.folderPath) return;
    const upscaled: string | null = await window.electron.invoke(
      ELECTRON_COMMANDS.FIND_UPSCALED_OUTPUT,
      {
        folderPath: report.folderPath,
        filename,
        outputPath: outputPath || undefined,
        extraDirs: runStatus.outputFolderPath
          ? [runStatus.outputFolderPath]
          : [],
      },
    );
    if (upscaled) setCompare({ filename, original, upscaled });
  };

  const currentName = current?.currentImagePath
    ? fileNameOf(current.currentImagePath)
    : "";
  const paused = runStatus.state !== "running" && runStatus.state !== "idle";

  // Re-check which images have an upscaled output whenever the engine moves to a new image
  useEffect(() => {
    if (!report?.folderPath) return;
    let cancelled = false;
    window.electron
      .invoke(ELECTRON_COMMANDS.FIND_UPSCALED_FILES, {
        folderPath: report.folderPath,
        outputPath: outputPath || undefined,
        // The running batch's own output folder, which the saved output setting may not point to
        extraDirs: runStatus.outputFolderPath
          ? [runStatus.outputFolderPath]
          : [],
      })
      .then((files: string[]) => {
        if (!cancelled && Array.isArray(files)) setDoneFiles(new Set(files));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    report?.folderPath,
    outputPath,
    currentName,
    runStatus.state,
    runStatus.done,
    runStatus.outputFolderPath,
  ]);

  const selectedSet = useMemo(() => new Set(selectedFiles), [selectedFiles]);

  const items = useMemo(() => {
    return (report?.items ?? []).map((item) => {
      let status: Status;
      if (item.filename === currentName) status = "current";
      else if (doneFiles.has(item.filename)) status = "done";
      // A restored batch has no remembered selection, so everything not done is queued
      else if (selectedSet.size > 0 && !selectedSet.has(item.filename)) {
        status = "skipped";
      } else status = "queued";
      return { item, status };
    });
  }, [report, currentName, doneFiles, selectedSet]);

  const counts = useMemo(() => {
    const c = { done: 0, queued: 0, skipped: 0 };
    for (const { status } of items) {
      if (status === "done") c.done++;
      else if (status === "queued") c.queued++;
      else if (status === "skipped") c.skipped++;
    }
    return c;
  }, [items]);

  // Keep the image being processed in view
  useEffect(() => {
    if (follow && currentRef.current) {
      currentRef.current.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    }
  }, [currentName, follow, items.length]);

  if (!report || report.items.length === 0) {
    return (
      <div className="absolute inset-0 z-30 flex items-center justify-center text-sm text-base-content/60">
        Loading folder thumbnails...
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-30 flex select-none flex-col bg-base-300/60 pb-56">
      {/* SUMMARY BAR */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-base-content/10 bg-base-100/80 px-5 py-2.5 text-xs backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2 font-medium">
          <span className="badge badge-success badge-sm gap-1">
            <Check className="h-3 w-3" />
            {counts.done} done
          </span>
          {current && (
            <span
              className={`badge badge-sm ${paused ? "badge-warning" : "badge-primary"}`}
            >
              {paused ? "paused at" : "now"} #{current.currentIndex}
            </span>
          )}
          <span className="badge badge-ghost badge-sm">
            {counts.queued} queued
          </span>
          {counts.skipped > 0 && (
            <span className="badge badge-ghost badge-sm opacity-60">
              {counts.skipped} skipped
            </span>
          )}
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-base-content/70">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={follow}
            onChange={(e) => setFollow(e.target.checked)}
          />
          Follow current image
        </label>
      </div>

      {/* THUMBNAILS */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
          {items.map(({ item, status }) => (
            <div
              key={item.filename}
              ref={status === "current" ? currentRef : undefined}
              onDoubleClick={
                status === "done"
                  ? () => openCompare(item.filename, item.path)
                  : undefined
              }
              title={
                status === "done"
                  ? "Double-click to compare before / after"
                  : undefined
              }
              className={`relative overflow-hidden rounded-xl border-2 transition-all duration-300 ${
                status === "current"
                  ? paused
                    ? "border-warning shadow-lg shadow-warning/30 ring-4 ring-warning/40"
                    : "animate-pulse border-primary shadow-lg shadow-primary/40 ring-4 ring-primary/50"
                  : status === "done"
                    ? "cursor-pointer border-success shadow-lg shadow-success/40 ring-2 ring-success/50"
                    : "border-base-content/10"
              }`}
            >
              <div
                className={`relative aspect-square w-full bg-base-300 ${
                  // The sweep only runs over images that still have to be processed
                  status === "queued" || (status === "current" && !paused)
                    ? "queued-sweep"
                    : ""
                }`}
              >
                <img
                  src={"file:///" + sanitizePath(item.path)}
                  alt={item.filename}
                  loading="lazy"
                  draggable="false"
                  className={`h-full w-full object-cover transition-all duration-300 ${
                    status === "done"
                      ? "saturate-125 brightness-110"
                      : status === "queued"
                        ? "opacity-50 grayscale-[0.5]"
                        : status === "skipped"
                          ? "opacity-25 grayscale"
                          : ""
                  }`}
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = "none";
                  }}
                />

                {status === "done" && (
                  <div className="absolute right-1.5 top-1.5 rounded-full bg-success p-1 text-success-content shadow">
                    <Check className="h-3 w-3" />
                  </div>
                )}

                {status === "current" && (
                  <>
                    <div className="absolute inset-0 bg-gradient-to-t from-primary/50 via-transparent to-primary/20" />
                    <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {paused ? (
                        <Pause className="h-3 w-3 text-warning" />
                      ) : (
                        <span className="loading loading-spinner h-3 w-3"></span>
                      )}
                      {paused ? "Paused" : "Upscaling"}
                    </div>
                  </>
                )}
              </div>
              <div className="truncate bg-base-100/95 px-2 py-1 text-[10px] font-medium text-base-content/80">
                {item.filename}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
