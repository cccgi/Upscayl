"use client";

import React, { useState, useMemo } from "react";
import { useAtom, useAtomValue } from "jotai";
import {
  batchModelMappingAtom,
  batchReportAtom,
  batchSelectedFilesAtom,
  batchScanningAtom,
  batchAnalysisSkippedAtom,
  batchUpscaledFilesAtom,
  useAdaptiveBatchAtom,
} from "../../atoms/user-settings-atom";
import { cancelBatchAnalysis } from "@/lib/image-analyzer";
import { sanitizePath } from "@common/sanitize-path";
import {
  CheckSquare,
  Square,
  Sparkles,
  Layers,
  Folder,
  User,
  Palette,
  Image as ImageIcon,
  FileCode,
  Filter,
  Check,
} from "lucide-react";

export default function BatchGalleryView() {
  const report = useAtomValue(batchReportAtom);
  const [selectedFiles, setSelectedFiles] = useAtom(batchSelectedFilesAtom);
  const modelMapping = useAtomValue(batchModelMappingAtom);
  const useAdaptiveBatch = useAtomValue(useAdaptiveBatchAtom);
  const scanning = useAtomValue(batchScanningAtom);
  const upscaledFiles = useAtomValue(batchUpscaledFilesAtom);
  const upscaledSet = useMemo(() => new Set(upscaledFiles), [upscaledFiles]);
  const [analysisSkipped, setAnalysisSkipped] = useAtom(
    batchAnalysisSkippedAtom,
  );

  const handleSkipAnalysis = () => {
    setAnalysisSkipped(true);
    cancelBatchAnalysis();
  };

  const [activeCategoryFilter, setActiveCategoryFilter] =
    useState<string>("all");
  const [naturalDimensions, setNaturalDimensions] = useState<
    Record<string, string>
  >({});

  const totalCount = report?.items.length || 0;
  const selectedCount = selectedFiles.length;
  const allSelected = totalCount > 0 && selectedCount === totalCount;

  // Toggle single file selection
  const toggleFile = (filename: string, e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
    }
    setSelectedFiles((prev) => {
      if (prev.includes(filename)) {
        return prev.filter((f) => f !== filename);
      } else {
        return [...prev, filename];
      }
    });
  };

  // Select all or deselect all
  const handleToggleSelectAll = () => {
    if (!report) return;
    if (allSelected) {
      setSelectedFiles([]);
    } else {
      setSelectedFiles(report.items.map((item) => item.filename));
    }
  };

  // Select only files of currently active category
  const handleSelectCurrentCategory = (category: string) => {
    if (!report) return;
    const catFiles = report.items
      .filter((item) => category === "all" || item.category === category)
      .map((item) => item.filename);

    setSelectedFiles((prev) => {
      const set = new Set(prev);
      const allCatSelected = catFiles.every((f) => set.has(f));
      if (allCatSelected) {
        // Unselect these
        return prev.filter((f) => !catFiles.includes(f));
      } else {
        // Add all
        catFiles.forEach((f) => set.add(f));
        return Array.from(set);
      }
    });
  };

  // Filtered items based on category pill
  const filteredItems = useMemo(() => {
    if (!report) return [];
    if (activeCategoryFilter === "all") return report.items;
    return report.items.filter(
      (item) => item.category === activeCategoryFilter,
    );
  }, [report, activeCategoryFilter]);

  if (!report || report.items.length === 0) {
    return (
      <div className="z-20 flex w-full max-w-lg flex-col items-center justify-center p-8">
        <div className="animate-step-in flex w-full flex-col items-center gap-4 rounded-2xl border border-base-300 bg-base-100/90 p-6 text-center shadow-2xl backdrop-blur-md">
          <div className="rounded-2xl bg-primary/10 p-4 text-primary">
            <Folder className="h-10 w-10 animate-pulse" />
          </div>
          <div className="max-w-full space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-base-content/60">
              Selected Batch Folder
            </h3>
            <p className="break-all rounded-lg border border-base-300 bg-base-200/80 px-3 py-1.5 font-mono text-xs font-medium text-base-content">
              {report?.folderPath || "Scanning folder contents..."}
            </p>
          </div>
          <div className="flex animate-pulse items-center gap-2.5 rounded-full border border-primary/20 bg-primary/10 px-4 py-2 text-xs font-medium text-primary">
            <span className="loading loading-spinner loading-xs"></span>
            <span>Scanning images with Vision AI...</span>
          </div>
        </div>
      </div>
    );
  }

  const folderName = report.folderPath
    ? report.folderPath.split(/[\\/]/).filter(Boolean).pop() ||
      report.folderPath
    : "Batch Folder";

  const getCategoryIcon = (category: string) => {
    switch (category) {
      case "portrait":
        return <User className="h-3 w-3 text-blue-400" />;
      case "anime":
        return <Palette className="h-3 w-3 text-purple-400" />;
      case "photo":
        return <ImageIcon className="h-3 w-3 text-emerald-400" />;
      case "graphic":
        return <FileCode className="h-3 w-3 text-amber-400" />;
      default:
        return <Layers className="h-3 w-3 text-slate-400" />;
    }
  };

  return (
    <div className="animate-step-in z-10 flex h-full w-full select-none flex-col overflow-hidden bg-base-300/40">
      {/* TOP HEADER CONTROLS TOOLBAR */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-base-content/10 bg-base-100/80 px-5 py-3 backdrop-blur-md">
        {/* LEFT: FOLDER & SELECTION STATUS */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 rounded-lg border border-base-content/10 bg-base-200/90 px-3 py-1.5">
            <Folder className="h-4 w-4 shrink-0 text-primary" />
            <span
              className="max-w-[200px] truncate text-xs font-semibold text-base-content"
              title={report.folderPath}
            >
              {folderName}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`badge badge-sm px-2.5 py-2 text-xs font-semibold transition-colors ${
                selectedCount > 0
                  ? "badge-primary text-primary-content"
                  : "badge-error text-error-content"
              }`}
            >
              {selectedCount} / {totalCount} Selected
            </span>

            {report.isMixed ? (
              <span className="badge badge-warning badge-sm hidden gap-1 text-[11px] font-medium sm:inline-flex">
                <Sparkles className="h-3 w-3" />
                Mixed Content
              </span>
            ) : (
              <span className="badge badge-success badge-sm hidden gap-1 text-[11px] font-medium sm:inline-flex">
                <Check className="h-3 w-3" />
                Uniform {report.dominantCategory}
              </span>
            )}
          </div>
        </div>

        {/* RIGHT: SELECT ALL & CATEGORY FILTER PILLS */}
        <div className="flex items-center gap-2">
          {/* CATEGORY FILTER PILLS */}
          <div className="join rounded-lg border border-base-content/10 bg-base-200/70 p-0.5">
            <button
              onClick={() => setActiveCategoryFilter("all")}
              className={`btn join-item btn-xs border-0 text-[11px] font-medium ${
                activeCategoryFilter === "all"
                  ? "btn-primary"
                  : "btn-ghost text-base-content/70 hover:text-base-content"
              }`}
            >
              All ({totalCount})
            </button>

            {Object.entries(report.categoryCounts).map(([cat, count]) => (
              <button
                key={cat}
                onClick={() => setActiveCategoryFilter(cat)}
                className={`btn join-item btn-xs border-0 text-[11px] font-medium capitalize ${
                  activeCategoryFilter === cat
                    ? "btn-primary"
                    : "btn-ghost text-base-content/70 hover:text-base-content"
                }`}
              >
                {cat === "portrait" && "👤 "}
                {cat === "anime" && "🎨 "}
                {cat === "photo" && "📷 "}
                {cat === "graphic" && "💻 "}
                {cat} ({count})
              </button>
            ))}
          </div>

          {/* BULK SELECTION TOGGLE */}
          <button
            onClick={handleToggleSelectAll}
            className="btn btn-outline btn-xs ml-1 gap-1.5 text-xs font-semibold"
          >
            {allSelected ? (
              <>
                <Square className="h-3.5 w-3.5 text-base-content/60" />
                Deselect All
              </>
            ) : (
              <>
                <CheckSquare className="h-3.5 w-3.5 text-primary" />
                Select All ({totalCount})
              </>
            )}
          </button>
        </div>
      </div>

      {/* LIVE SCAN BANNER: thumbnails are already usable while Vision AI keeps analyzing */}
      {scanning && !analysisSkipped && (
        <div className="flex items-center justify-between gap-3 border-b border-primary/20 bg-primary/5 px-5 py-2 text-xs">
          <div className="flex items-center gap-2.5 font-medium text-primary">
            <span className="loading loading-spinner loading-xs"></span>
            <span>
              Analyzing with Vision AI ({report.scannedCount ?? 0}/{totalCount})
            </span>
          </div>
          <button
            className="btn btn-outline btn-xs text-[11px]"
            onClick={handleSkipAnalysis}
            title="Skip automatic detection and choose the upscale model yourself"
          >
            Skip
          </button>
        </div>
      )}

      {upscaledFiles.length > 0 && (
        <div className="flex items-center justify-between gap-3 border-b border-success/20 bg-success/5 px-5 py-2 text-xs">
          <span className="font-medium text-success">
            {upscaledFiles.length} image{upscaledFiles.length === 1 ? "" : "s"}{" "}
            already upscaled in a previous run and unchecked automatically.
          </span>
          <button
            className="btn btn-ghost btn-xs text-[11px]"
            onClick={() =>
              setSelectedFiles(
                (report?.items ?? [])
                  .map((i) => i.filename)
                  .filter((f) => !upscaledSet.has(f)),
              )
            }
          >
            Select only remaining
          </button>
        </div>
      )}

      {/* THUMBNAIL GALLERY GRID */}
      <div className="flex-1 overflow-y-auto p-4">
        {filteredItems.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center text-center text-base-content/50">
            <Filter className="mb-2 h-8 w-8 opacity-40" />
            <p className="text-sm font-medium">
              No images match category "{activeCategoryFilter}"
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 pb-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {filteredItems.map((item) => {
              const isSelected = selectedFiles.includes(item.filename);
              const assignedModel =
                modelMapping[item.filename] || item.suggestedModel;

              return (
                <div
                  key={item.filename}
                  onClick={() => toggleFile(item.filename)}
                  className={`group relative flex cursor-pointer select-none flex-col overflow-hidden rounded-xl border-2 transition-all duration-200 ${
                    isSelected
                      ? "border-primary/70 bg-base-100 shadow-md hover:border-primary hover:shadow-lg"
                      : "border-base-content/10 bg-base-200/50 opacity-40 grayscale-[0.6] hover:opacity-75 hover:grayscale-0"
                  }`}
                >
                  {/* THUMBNAIL IMAGE CONTAINER */}
                  <div className="relative aspect-square w-full overflow-hidden bg-base-300">
                    <img
                      src={"file:///" + sanitizePath(item.path)}
                      alt={item.filename}
                      loading="lazy"
                      draggable="false"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (
                          img.naturalWidth &&
                          img.naturalHeight &&
                          !item.resolution
                        ) {
                          const res = `${img.naturalWidth} x ${img.naturalHeight}`;
                          setNaturalDimensions((prev) =>
                            prev[item.filename] === res
                              ? prev
                              : { ...prev, [item.filename]: res },
                          );
                        }
                      }}
                      onError={(e) => {
                        (e.target as HTMLElement).style.display = "none";
                      }}
                    />

                    {upscaledSet.has(item.filename) && (
                      <div className="pointer-events-none absolute bottom-1.5 left-1.5 z-10 flex items-center gap-1 rounded bg-success/90 px-1.5 py-0.5 text-[10px] font-semibold text-success-content shadow-sm">
                        <Check className="h-3 w-3" />
                        Upscaled
                      </div>
                    )}

                    {/* TOP-LEFT: CHECKBOX BUTTON */}
                    <div
                      onClick={(e) => toggleFile(item.filename, e)}
                      className="absolute left-2 top-2 z-10 rounded-md bg-black/60 p-1 backdrop-blur-md transition-transform active:scale-95"
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}} // Controlled by parent div
                        className="checkbox-primary checkbox checkbox-xs pointer-events-none"
                      />
                    </div>

                    {/* TOP-RIGHT: CATEGORY TAG BADGE */}
                    {item.pending ? (
                      <div className="absolute right-2 top-2 z-10 flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white/70 backdrop-blur-md">
                        {scanning && !analysisSkipped && (
                          <span className="loading loading-spinner loading-xs h-2.5 w-2.5"></span>
                        )}
                        <span>
                          {analysisSkipped || !scanning
                            ? "Not analyzed"
                            : "Analyzing…"}
                        </span>
                      </div>
                    ) : (
                      <div className="absolute right-2 top-2 z-10 flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white/90 backdrop-blur-md">
                        {getCategoryIcon(item.category)}
                        <span className="capitalize">
                          {item.tag || item.category}
                        </span>
                      </div>
                    )}

                    {/* BOTTOM-RIGHT: RESOLUTION SIZE BADGE */}
                    {(item.resolution || naturalDimensions[item.filename]) && (
                      <div className="pointer-events-none absolute bottom-1.5 right-1.5 z-10 flex items-center gap-1 rounded border border-white/10 bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/90 shadow-sm backdrop-blur-md">
                        <span>
                          {item.resolution || naturalDimensions[item.filename]}
                        </span>
                      </div>
                    )}

                    {/* SELECTION OVERLAY GLOW WHEN HOVERING UNCHECKED */}
                    {!isSelected && (
                      <div className="absolute inset-0 flex items-center justify-center bg-base-content/10 opacity-0 transition-opacity group-hover:opacity-100">
                        <span className="badge badge-neutral text-xs font-medium">
                          Click to include
                        </span>
                      </div>
                    )}
                  </div>

                  {/* BOTTOM INFO BAR */}
                  <div className="flex flex-col gap-0.5 border-t border-base-content/5 bg-base-100/95 p-2">
                    <p
                      className="truncate text-xs font-medium text-base-content"
                      title={item.filename}
                    >
                      {item.filename}
                    </p>

                    <div className="flex items-center justify-between gap-1 text-[10px] text-base-content/70">
                      <span
                        className="truncate font-mono font-semibold text-primary"
                        title={
                          useAdaptiveBatch
                            ? `Model: ${assignedModel}`
                            : "Using Global Model from Step 2"
                        }
                      >
                        {useAdaptiveBatch && !item.pending
                          ? assignedModel
                          : "Step 2 Model"}
                      </span>
                      <span className="shrink-0 font-mono text-[9px] font-medium text-base-content/60">
                        {item.resolution ||
                          naturalDimensions[item.filename] ||
                          `${Math.round(item.confidence * 100)}%`}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* FOOTER BAR: SUMMARY & HINT */}
      <div className="flex items-center justify-between border-t border-base-content/10 bg-base-100/80 px-5 py-2 text-xs text-base-content/70 backdrop-blur-md">
        <span>
          💡 Click any thumbnail or checkbox to exclude/include images from
          batch upscaling.
        </span>
        <span className="font-semibold text-base-content">
          {selectedCount} of {totalCount} images ready
        </span>
      </div>
    </div>
  );
}
