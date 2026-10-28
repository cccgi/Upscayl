"use client";

import React, { useMemo, useState } from "react";
import { useAtom, useSetAtom } from "jotai";
import {
  batchCompareAtom,
  batchViewModeAtom,
} from "../../atoms/user-settings-atom";
import { sanitizePath } from "@common/sanitize-path";
import SliderView from "./slider-view";
import { ArrowLeft, LayoutGrid, Image as ImageIcon } from "lucide-react";

/**
 * Before/after comparison of one finished image from the running batch. It is the same
 * slider as the single-image result (left-drag moves the divider, right-drag pans, wheel zooms).
 */
export default function BatchCompareView() {
  const [compare, setCompare] = useAtom(batchCompareAtom);
  const setViewMode = useSetAtom(batchViewModeAtom);
  const [zoomAmount, setZoomAmount] = useState("100");

  const original = useMemo(
    () => (compare ? sanitizePath(compare.original) : ""),
    [compare],
  );
  const upscaled = useMemo(
    () => (compare ? sanitizePath(compare.upscaled) : ""),
    [compare],
  );

  if (!compare) return null;

  return (
    <div className="absolute inset-0 z-[35] bg-base-300">
      <SliderView
        sanitizedImagePath={original}
        sanitizedUpscaledImagePath={upscaled}
        zoomAmount={zoomAmount}
        setZoomAmount={setZoomAmount}
      />

      {/* WAY BACK: thumbnails of the folder, or the image being processed right now */}
      <div className="absolute left-4 top-4 z-50 flex items-center gap-2 rounded-xl border border-base-content/15 bg-base-200/90 px-2 py-1.5 shadow-xl backdrop-blur-md">
        <button
          type="button"
          className="btn btn-ghost btn-xs h-7 gap-1 rounded-lg"
          onClick={() => setCompare(null)}
          title="Back to the folder thumbnails"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <LayoutGrid className="h-3.5 w-3.5" />
          Folder view
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-xs h-7 gap-1 rounded-lg"
          onClick={() => {
            setCompare(null);
            setViewMode("image");
          }}
          title="Go to the image being upscaled right now"
        >
          <ImageIcon className="h-3.5 w-3.5" />
          Current image
        </button>
        <span
          className="max-w-[220px] truncate px-1 text-xs font-medium text-base-content/70"
          title={compare.filename}
        >
          {compare.filename}
        </span>
      </div>
    </div>
  );
}
