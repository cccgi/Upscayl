import { ImageFormat } from "@/lib/valid-formats";
import { ModelId } from "@common/models-list";
import { BatchAnalysisReport } from "@common/types/types";
import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

export const customModelsPathAtom = atomWithStorage<string | null>(
  "customModelsPath",
  null,
);

export const selectedModelIdAtom = atomWithStorage<ModelId | string>(
  "selectedModelId",
  "seedvr2_ema_7b_fp16",
);

export const autoSelectModelAtom = atomWithStorage<boolean>(
  "autoSelectModel",
  true,
);

export const doubleUpscaylAtom = atomWithStorage("doubleUpscayl", false);
export const gpuIdAtom = atomWithStorage("gpuId", "");
export const saveImageAsAtom = atomWithStorage<ImageFormat>(
  "saveImageAs",
  "png",
);

export const scaleAtom = atomWithStorage<string>("scale", "4");

export const batchModeAtom = atom<boolean>(false);
export const batchReportAtom = atom(null as BatchAnalysisReport | null);
export const batchScanningAtom = atom<boolean>(false);
// True when the user skipped Vision AI analysis to pick the upscale model manually
export const batchAnalysisSkippedAtom = atom<boolean>(false);
export const useAdaptiveBatchAtom = atomWithStorage<boolean>(
  "useAdaptiveBatch",
  true,
);
export const batchModelMappingAtom = atom({} as Record<string, string>);
export const batchSelectedFilesAtom = atom<string[]>([]);
// Filenames the user multi-selected in the image picker; applied once when the folder scan starts
export const batchPreselectedFilesAtom = atom<string[]>([]);

export interface BatchCurrentProcessing {
  currentImagePath: string;
  currentIndex: number;
  totalImages: number;
}
export const batchCurrentProcessingAtom = atom(
  null as BatchCurrentProcessing | null,
);

/**
 * The path to the last folder the user saved an image to.
 * Reset to "" if rememberOutputFolder is false.
 */
export const savedOutputPathAtom = atomWithStorage<string | null>(
  "savedOutputPath",
  null,
);

// Single-image and batch runs keep separate progress so one can continue (or sit paused)
// while the other tab is used. `progressAtom` / `progressInfoAtom` follow the active tab.
export const singleProgressAtom = atom<string>("");
export const batchProgressAtom = atom<string>("");

export const progressAtom = atom(
  (get) =>
    get(batchModeAtom) ? get(batchProgressAtom) : get(singleProgressAtom),
  (get, set, value: string) => {
    set(get(batchModeAtom) ? batchProgressAtom : singleProgressAtom, value);
  },
);

export interface ProgressInfo {
  percent: number;
  phaseName: string;
  phaseDesc: string;
  phaseIndex: number;
  totalPhases: number;
  detailMessage: string;
  startTime: number;
  isThrashing?: boolean;
  thrashingMessage?: string;
}

export const initialProgressInfo: ProgressInfo = {
  percent: 0,
  phaseName: "Initializing Engine",
  phaseDesc: "Preparing neural network & tensor buffers",
  phaseIndex: 1,
  totalPhases: 4,
  detailMessage: "Starting super-resolution engine...",
  startTime: 0,
  isThrashing: false,
  thrashingMessage: "",
};

export const singleProgressInfoAtom = atom<ProgressInfo>(initialProgressInfo);
export const batchProgressInfoAtom = atom<ProgressInfo>(initialProgressInfo);

export const progressInfoAtom = atom(
  (get) =>
    get(batchModeAtom)
      ? get(batchProgressInfoAtom)
      : get(singleProgressInfoAtom),
  (get, set, value: ProgressInfo | ((prev: ProgressInfo) => ProgressInfo)) => {
    set(
      get(batchModeAtom) ? batchProgressInfoAtom : singleProgressInfoAtom,
      value,
    );
  },
);

export type BatchRunState =
  | "idle"
  | "running"
  | "paused"
  | "unloading"
  | "unloaded";
export interface BatchRunStatus {
  state: BatchRunState;
  done: number;
  total: number;
  folderPath?: string;
  /** Where the running batch writes its outputs */
  outputFolderPath?: string;
}
// Pushed from the main process; drives the Pause / Resume / Unload VRAM controls
export const batchRunStatusAtom = atom<BatchRunStatus>({
  state: "idle",
  done: 0,
  total: 0,
});
// Filenames in the chosen batch folder that already have an upscaled output
export const batchUpscaledFilesAtom = atom<string[]>([]);
// While a batch runs: the current image full-size, or the whole folder as thumbnails
export const batchViewModeAtom = atom<"image" | "folder">("image");
// Folder view: a finished image opened as a before/after comparison (null = thumbnail grid)
export const batchCompareAtom = atom<{
  filename: string;
  original: string;
  upscaled: string;
} | null>(null);

export const rememberOutputFolderAtom = atomWithStorage<boolean>(
  "rememberOutputFolder",
  false,
);

export const dontShowCloudModalAtom = atomWithStorage<boolean>(
  "dontShowCloudModal",
  false,
);

export const noImageProcessingAtom = atomWithStorage<boolean>(
  "noImageProcessing",
  false,
);

export const compressionAtom = atomWithStorage<number>("compression", 0);

export const overwriteAtom = atomWithStorage("overwrite", false);

export const turnOffNotificationsAtom = atomWithStorage(
  "turnOffNotifications",
  false,
);

export const ttaModeAtom = atomWithStorage("ttaMode", false);

export const viewTypeAtom = atomWithStorage<"slider" | "lens">(
  "viewType",
  "slider",
);

export const lensSizeAtom = atomWithStorage<number>("lensSize", 100);

export const customWidthAtom = atomWithStorage<number>("customWidth", 0);

export const useCustomWidthAtom = atomWithStorage<boolean>(
  "useCustomWidth",
  false,
);

export const tileSizeAtom = atomWithStorage<number | null>("tileSize", null);

// CLIENT SIDE ONLY
export const showSidebarAtom = atomWithStorage("showSidebar", true);

export const autoUpdateAtom = atomWithStorage("autoUpdate", true);

export const enableContributionAtom = atomWithStorage(
  "enableContribution",
  true,
);

export const userStatsAtom = atomWithStorage("userStats", {
  totalUpscayls: 0,
  doubleUpscayls: 0,
  batchUpscayls: 0,
  imageUpscayls: 0,
  averageUpscaylTime: 0,
  lastUpscaylDuration: 0,
  lastUsedAt: 0,
});

export const copyMetadataAtom = atomWithStorage<boolean>("copyMetadata", false);
