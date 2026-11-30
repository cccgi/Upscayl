"use client";
import { useState, useEffect, useRef } from "react";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { useAtomValue, useSetAtom } from "jotai";
import { customModelIdsAtom } from "../atoms/models-list-atom";
import {
  batchModeAtom,
  savedOutputPathAtom,
  singleProgressAtom,
  batchProgressAtom,
  singleProgressInfoAtom,
  batchProgressInfoAtom,
  batchRunStatusAtom,
  initialProgressInfo,
  rememberOutputFolderAtom,
  userStatsAtom,
  batchCurrentProcessingAtom,
  batchPreselectedFilesAtom,
} from "../atoms/user-settings-atom";
import useLogger from "../components/hooks/use-logger";
import { useToast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";
import UpscaylSVGLogo from "@/components/icons/upscayl-logo-svg";
import { translationAtom } from "@/atoms/translations-atom";
import Sidebar from "@/components/sidebar";
import MainContent from "@/components/main-content";
import getDirectoryFromPath from "@common/get-directory-from-path";
import { FEATURE_FLAGS } from "@common/feature-flags";
import { ImageFormat, VALID_IMAGE_FORMATS } from "@/lib/valid-formats";
import { initCustomModels } from "@/components/hooks/use-custom-models";
import { OnboardingDialog } from "@/components/main-content/onboarding-dialog";
import FolderBrowserDialog from "@/components/main-content/folder-browser-dialog";
import useSystemInfo from "@/components/hooks/use-system-info";

const Home = () => {
  const t = useAtomValue(translationAtom);
  const logit = useLogger();
  const { toast } = useToast();
  const { systemInfo } = useSystemInfo();

  initCustomModels();

  const [isLoading, setIsLoading] = useState(true);
  const [imagePath, setImagePath] = useState("");
  const [upscaledImagePath, setUpscaledImagePath] = useState("");
  const [dimensions, setDimensions] = useState({
    width: null,
    height: null,
  });
  const setOutputPath = useSetAtom(savedOutputPathAtom);
  const rememberOutputFolder = useAtomValue(rememberOutputFolderAtom);
  const batchMode = useAtomValue(batchModeAtom);
  const setBatchMode = useSetAtom(batchModeAtom);
  const batchModeRef = useRef(batchMode);
  batchModeRef.current = batchMode;
  const [batchFolderPath, setBatchFolderPath] = useState("");
  const [upscaledBatchFolderPath, setUpscaledBatchFolderPath] = useState("");
  const setSingleProgress = useSetAtom(singleProgressAtom);
  const setBatchProgress = useSetAtom(batchProgressAtom);
  const setSingleProgressInfo = useSetAtom(singleProgressInfoAtom);
  const setBatchProgressInfo = useSetAtom(batchProgressInfoAtom);
  const setBatchRunStatus = useSetAtom(batchRunStatusAtom);
  const setBatchCurrentProcessing = useSetAtom(batchCurrentProcessingAtom);
  const setBatchPreselectedFiles = useSetAtom(batchPreselectedFilesAtom);
  const [doubleUpscaylCounter, setDoubleUpscaylCounter] = useState(0);
  const setModelIds = useSetAtom(customModelIdsAtom);
  const setUserStats = useSetAtom(userStatsAtom);

  const selectImageHandler = async () => {
    resetImagePaths();
    const path = await window.electron.invoke(ELECTRON_COMMANDS.SELECT_FILE);
    if (path === null) return;
    logit("🖼 Selected Image Path: ", path);
    setImagePath(path);
    const dirname = getDirectoryFromPath(path);
    logit("📁 Selected Image Directory: ", dirname);
    if (!FEATURE_FLAGS.APP_STORE_BUILD) {
      if (!rememberOutputFolder) {
        setOutputPath(dirname);
      }
    }
    validateImagePath(path);
  };

  // In-app browser (thumbnails + an Open button for the folder itself)
  const [folderBrowserOpen, setFolderBrowserOpen] = useState(false);
  const selectFolderHandler = async () => setFolderBrowserOpen(true);

  const confirmBatchFolder = (folderPath: string, selectedFiles: string[]) => {
    logit("🖼 Selected Folder Path: ", folderPath);
    setFolderBrowserOpen(false);
    setBatchPreselectedFiles(selectedFiles);
    setBatchFolderPath(folderPath);
    if (!rememberOutputFolder) {
      setOutputPath(folderPath);
    }
  };

  const validateImagePath = (path: string) => {
    if (path.length > 0) {
      logit("🖼 imagePath: ", path);
      const extension = path.split(".").pop().toLowerCase() as ImageFormat;
      logit("🔤 Extension: ", extension);
      if (!VALID_IMAGE_FORMATS.includes(extension)) {
        toast({
          title: t("ERRORS.INVALID_IMAGE_ERROR.TITLE"),
          description: t("ERRORS.INVALID_IMAGE_ERROR.DESCRIPTION"),
        });
        resetImagePaths();
      }
    } else {
      resetImagePaths();
    }
  };

  // Helper to parse detailed engine progress
  const processProgressData = (
    data: string,
    target: "single" | "batch" = "single",
  ) => {
    if (!data) return;
    const setProgress =
      target === "batch" ? setBatchProgress : setSingleProgress;
    const setProgressInfo =
      target === "batch" ? setBatchProgressInfo : setSingleProgressInfo;
    const trimmed = data.trim();

    setProgressInfo((prev) => {
      const next = { ...prev };
      if (!next.startTime) {
        next.startTime = Date.now();
      }

      // Percentage extraction (e.g. "25.00%", "50%")
      const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)%/);
      if (pctMatch) {
        const val = parseFloat(pctMatch[1]);
        next.percent = Math.min(100, Math.max(0, val));
        setProgress(`${val.toFixed(1)}%`);
      }

      // Thrashing detection
      if (
        trimmed.includes("THRASHING_WARNING") ||
        trimmed.toLowerCase().includes("thrashing") ||
        trimmed.toLowerCase().includes("paging active")
      ) {
        next.isThrashing = true;
        next.thrashingMessage =
          "VRAM memory thrashing detected (PCIe paging active). Upscaling is significantly slower than normal.";
      }

      // Phase identification
      if (
        trimmed.includes("Phase 1:") ||
        trimmed.toLowerCase().includes("vae encode") ||
        trimmed.toLowerCase().includes("encoding")
      ) {
        next.phaseIndex = 1;
        next.phaseName = "Phase 1/4: Latent Encoding";
        next.phaseDesc = "Mapping image pixels into deep latent tensor space";
        next.detailMessage = trimmed;
      } else if (
        trimmed.includes("Phase 2:") ||
        trimmed.toLowerCase().includes("dit") ||
        trimmed.toLowerCase().includes("diffusion")
      ) {
        next.phaseIndex = 2;
        next.phaseName = "Phase 2/4: DiT Diffusion Super-Resolution";
        next.phaseDesc =
          "Synthesizing fine facial features, micro-pores & textures";
        next.detailMessage = trimmed;
      } else if (
        trimmed.includes("Phase 3:") ||
        trimmed.toLowerCase().includes("vae decode") ||
        trimmed.toLowerCase().includes("decoding")
      ) {
        next.phaseIndex = 3;
        next.phaseName = "Phase 3/4: High-Fidelity Decoding";
        next.phaseDesc =
          "Decoding latent tokens into full-resolution RGB image";
        next.detailMessage = trimmed;
      } else if (
        trimmed.includes("Phase 4:") ||
        trimmed.toLowerCase().includes("color correction") ||
        trimmed.toLowerCase().includes("blending")
      ) {
        next.phaseIndex = 4;
        next.phaseName = "Phase 4/4: Color Harmonization";
        next.phaseDesc =
          "Matching perceptual LAB color balance & post-processing";
        next.detailMessage = trimmed;
      } else if (
        trimmed.toLowerCase().includes("tiled inference") ||
        trimmed.toLowerCase().includes("tile")
      ) {
        next.phaseIndex = 2;
        next.phaseName = "Tiled Transformer Inference";
        next.phaseDesc =
          "Processing high-res patches with Hann-cosine feathering";
        next.detailMessage = trimmed;
      } else if (
        trimmed.toLowerCase().includes("loading model") ||
        trimmed.toLowerCase().includes("spandrel")
      ) {
        next.phaseIndex = 1;
        next.phaseName = "Loading Neural Model";
        next.phaseDesc = "Initializing PyTorch CUDA weights & tensor pipeline";
        next.detailMessage = trimmed;
      } else if (
        trimmed.toLowerCase().includes("resizing") ||
        trimmed.toLowerCase().includes("converting") ||
        trimmed.toLowerCase().includes("scaling")
      ) {
        next.phaseIndex = 4;
        next.phaseName = "Final Scaling & Output";
        next.phaseDesc = "Lanczos anti-aliased resampling & format export";
        next.detailMessage = trimmed;
      } else if (trimmed.length > 5 && !pctMatch) {
        next.detailMessage = trimmed;
      }

      return next;
    });

    if (trimmed.length > 0 && trimmed.length < 10) {
      setProgress(trimmed);
    } else if (trimmed.includes("converting")) {
      setProgress(t("APP.PROGRESS.SCALING_CONVERTING_TITLE"));
    } else if (trimmed.includes("Successful")) {
      setProgress(t("APP.PROGRESS.SUCCESS_TITLE"));
    }
  };

  type BatchStatusPayload = {
    state: "idle" | "running" | "paused" | "unloading" | "unloaded";
    done: number;
    total: number;
    folderPath?: string;
    outputFolderPath?: string;
  };

  const applyBatchStatus = (status: BatchStatusPayload, restoring: boolean) => {
    setBatchRunStatus(status);
    if (status.state === "idle") return;
    // A reloaded window re-attaches to a batch that kept running (or was restored after a restart)
    if (status.folderPath) {
      setBatchFolderPath((prev) => prev || status.folderPath!);
    }
    if (restoring) {
      setBatchMode(true);
      // Show the batch card (paused) so it can be resumed with one click
      setBatchProgress((prev) => prev || "Paused");
      setBatchCurrentProcessing(
        (prev) =>
          prev ?? {
            currentImagePath: "",
            currentIndex: Math.min(status.done + 1, status.total),
            totalImages: status.total,
          },
      );
    }
  };

  // ELECTRON EVENT LISTENERS
  useEffect(() => {
    const handleErrors = (
      data: string,
      target: "single" | "batch" = "single",
    ) => {
      // Batch logs are verbose (e.g. SeedVR2 prints "tile size" lines during normal work), so text
      // matching must never reset a running batch. Real batch failures arrive as UPSCAYL_ERROR.
      if (target === "batch") return;
      if (data.includes("Invalid GPU")) {
        toast({
          title: t("ERRORS.GPU_ERROR.TITLE"),
          description: t("ERRORS.GPU_ERROR.DESCRIPTION", { data }),
          action: (
            <div className="flex flex-col gap-2">
              <ToastAction
                altText={t("ERRORS.COPY_ERROR.TITLE")}
                onClick={() => {
                  navigator.clipboard.writeText(data);
                }}
              >
                {t("ERRORS.COPY_ERROR.TITLE")}
              </ToastAction>
              <a href="https://docs.upscayl.org/" target="_blank">
                <ToastAction altText={t("ERRORS.OPEN_DOCS_TITLE")}>
                  {t("ERRORS.OPEN_DOCS_BUTTON_TITLE")}
                </ToastAction>
              </a>
            </div>
          ),
        });
        resetFor(target);
      } else if (data.includes("write") || data.includes("read")) {
        if (target === "batch") return;
        toast({
          title: t("ERRORS.READ_WRITE_ERROR.TITLE"),
          description: t("ERRORS.READ_WRITE_ERROR.DESCRIPTION", { data }),
          action: (
            <div className="flex flex-col gap-2">
              <ToastAction
                altText="Copy Error"
                onClick={() => {
                  navigator.clipboard.writeText(data);
                }}
              >
                {t("ERRORS.COPY_ERROR.TITLE")}
              </ToastAction>
              <a href="https://docs.upscayl.org/" target="_blank">
                <ToastAction altText={t("ERRORS.OPEN_DOCS_TITLE")}>
                  {t("ERRORS.OPEN_DOCS_BUTTON_TITLE")}
                </ToastAction>
              </a>
            </div>
          ),
        });
        resetFor(target);
      } else if (data.includes("tile size")) {
        toast({
          title: t("ERRORS.TILE_SIZE_ERROR.TITLE"),
          description: t("ERRORS.TILE_SIZE_ERROR.DESCRIPTION", { data }),
        });
        resetFor(target);
      } else if (data.includes("uncaughtException")) {
        toast({
          title: t("ERRORS.EXCEPTION_ERROR.TITLE"),
          description: t("ERRORS.EXCEPTION_ERROR.DESCRIPTION"),
        });
        resetFor(target);
      }
    };

    // LOG
    window.electron.on(ELECTRON_COMMANDS.LOG, (_, data: string) => {
      logit(`🎒 BACKEND REPORTED: `, data);
    });

    // SCALING AND CONVERTING
    window.electron.on(
      ELECTRON_COMMANDS.SCALING_AND_CONVERTING,
      (_, data: string) => {
        // Only touch a run that is actually in progress
        const processing = t("APP.PROGRESS.PROCESSING_TITLE");
        setSingleProgress((prev) => (prev ? processing : prev));
        setBatchProgress((prev) => (prev ? processing : prev));
      },
    );

    // UPSCAYL WARNING
    window.electron.on(ELECTRON_COMMANDS.UPSCAYL_WARNING, (_, data: string) => {
      toast({
        title: t("WARNING.GENERIC_WARNING.TITLE"),
        description: data,
      });
    });

    // METADATA ERROR
    window.electron.on(ELECTRON_COMMANDS.METADATA_ERROR, (_, data: string) => {
      toast({
        title: t("ERRORS.METADATA_ERROR.TITLE"),
        description: data,
      });
    });

    // UPSCAYL ERROR
    window.electron.on(ELECTRON_COMMANDS.UPSCAYL_ERROR, (_, data: string) => {
      toast({
        title: t("ERRORS.GENERIC_ERROR.TITLE"),
        description: data,
      });
      resetFor(data.startsWith("Error upscaling images!") ? "batch" : "single");
    });

    // UPSCAYL PROGRESS
    window.electron.on(
      ELECTRON_COMMANDS.UPSCAYL_PROGRESS,
      (_, data: string) => {
        processProgressData(data, "single");
        handleErrors(data, "single");
        logit(`🚧 UPSCAYL_PROGRESS: `, data);
      },
    );

    // FOLDER UPSCAYL PROGRESS
    window.electron.on(
      ELECTRON_COMMANDS.FOLDER_UPSCAYL_PROGRESS,
      (_, data: string) => {
        processProgressData(data, "batch");
        handleErrors(data, "batch");
        logit(`🚧 FOLDER_UPSCAYL_PROGRESS: `, data);
      },
    );

    // DOUBLE UPSCAYL PROGRESS
    window.electron.on(
      ELECTRON_COMMANDS.DOUBLE_UPSCAYL_PROGRESS,
      (_, data: string) => {
        if (data.includes("0.00%")) {
          setDoubleUpscaylCounter((prev) => prev + 1);
        }
        processProgressData(data, "single");
        handleErrors(data, "single");
        logit(`🚧 DOUBLE_UPSCAYL_PROGRESS: `, data);
      },
    );

    // UPSCAYL DONE
    window.electron.on(ELECTRON_COMMANDS.UPSCAYL_DONE, (_, data: string) => {
      setSingleProgress("");
      setSingleProgressInfo(initialProgressInfo);
      setUpscaledImagePath(data);
      setUserStats((prev) => ({
        ...prev,
        lastUpscaylDuration: new Date().getTime() - prev.lastUsedAt,
        averageUpscaylTime:
          (prev.averageUpscaylTime * prev.totalUpscayls +
            (new Date().getTime() - prev.lastUsedAt)) /
          (prev.totalUpscayls + 1),
      }));
      logit("upscaledImagePath: ", data);
      logit(`💯 UPSCAYL_DONE: `, data);
    });

    // BATCH CURRENT IMAGE
    window.electron.on(
      ELECTRON_COMMANDS.BATCH_CURRENT_IMAGE,
      (
        _,
        payload: {
          currentImagePath: string;
          currentIndex: number;
          totalImages: number;
        },
      ) => {
        setBatchCurrentProcessing(payload);
        if (payload?.currentImagePath) {
          const filename = payload.currentImagePath
            .replace(/\\/g, "/")
            .split("/")
            .pop();
          setBatchProgressInfo((prev) => ({
            ...prev,
            detailMessage: `[${payload.currentIndex}/${payload.totalImages}] Processing ${filename}`,
          }));
        }
      },
    );

    // FOLDER UPSCAYL DONE
    window.electron.on(
      ELECTRON_COMMANDS.FOLDER_UPSCAYL_DONE,
      (_, data: string) => {
        setBatchProgress("");
        setBatchProgressInfo(initialProgressInfo);
        setBatchCurrentProcessing(null);
        setUpscaledBatchFolderPath(data);
        logit(`💯 FOLDER_UPSCAYL_DONE: `, data);
        setUserStats((prev) => ({
          ...prev,
          lastUpscaylDuration: new Date().getTime() - prev.lastUsedAt,
          averageUpscaylTime:
            (prev.averageUpscaylTime * prev.totalUpscayls +
              (new Date().getTime() - prev.lastUsedAt)) /
            (prev.totalUpscayls + 1),
        }));
      },
    );

    // DOUBLE UPSCAYL DONE
    window.electron.on(
      ELECTRON_COMMANDS.DOUBLE_UPSCAYL_DONE,
      (_, data: string) => {
        setSingleProgress("");
        setSingleProgressInfo(initialProgressInfo);
        setTimeout(() => setUpscaledImagePath(data), 500);
        setDoubleUpscaylCounter(0);
        logit(`💯 DOUBLE_UPSCAYL_DONE: `, data);
        setUserStats((prev) => ({
          ...prev,
          lastUpscaylDuration: new Date().getTime() - prev.lastUsedAt,
          averageUpscaylTime:
            (prev.averageUpscaylTime * prev.totalUpscayls +
              (new Date().getTime() - prev.lastUsedAt)) /
            (prev.totalUpscayls + 1),
        }));
      },
    );

    // BATCH RUN STATE (running / paused / VRAM unloaded)
    window.electron.on(
      ELECTRON_COMMANDS.BATCH_STATE,
      (_, status: BatchStatusPayload) => applyBatchStatus(status, false),
    );

    // On launch / reload, ask whether a batch is running or was restored from an interruption
    window.electron
      .invoke(ELECTRON_COMMANDS.GET_BATCH_STATUS, undefined)
      .then((status: BatchStatusPayload) => {
        if (status) applyBatchStatus(status, true);
      })
      .catch(() => {});

    // BATCH STOPPED FROM THE MAIN PROCESS
    window.electron.on(ELECTRON_COMMANDS.BATCH_STOPPED, () => {
      resetBatch();
    });

    // CUSTOM FOLDER LISTENER
    window.electron.on(
      ELECTRON_COMMANDS.CUSTOM_MODEL_FILES_LIST,
      (_, data: string[]) => {
        logit(`📜 CUSTOM_MODEL_FILES_LIST: `, data);
        console.log("🚀 => data:", data);
        setModelIds(data);
      },
    );
  }, []);

  // LOADING STATE
  useEffect(() => {
    setIsLoading(false);
  }, []);

  // SYSTEM INFO
  useEffect(() => {
    if (systemInfo) logit("💻 System Info:", JSON.stringify(systemInfo));
  }, [systemInfo]);

  // HANDLERS
  const resetSingle = () => {
    logit("🔄 Resetting single image state");
    setDimensions({
      width: null,
      height: null,
    });
    setSingleProgress("");
    setSingleProgressInfo(initialProgressInfo);
    setImagePath("");
    setUpscaledImagePath("");
  };

  const resetBatch = () => {
    logit("🔄 Resetting batch state");
    setBatchProgress("");
    setBatchProgressInfo(initialProgressInfo);
    setBatchCurrentProcessing(null);
    setBatchRunStatus({ state: "idle", done: 0, total: 0 });
    setBatchFolderPath("");
    setUpscaledBatchFolderPath("");
  };

  const resetFor = (target: "single" | "batch") =>
    target === "batch" ? resetBatch() : resetSingle();

  // Resets only the tab that is currently showing; the other tab's run is left alone
  const resetImagePaths = () =>
    resetFor(batchModeRef.current ? "batch" : "single");

  if (isLoading) {
    return (
      <UpscaylSVGLogo className="absolute left-1/2 top-1/2 w-36 -translate-x-1/2 -translate-y-1/2 animate-pulse" />
    );
  }

  return (
    <div
      className="flex h-screen w-screen flex-row overflow-hidden bg-base-300"
      onPaste={(e) => console.log(e)}
    >
      <Sidebar
        imagePath={imagePath}
        dimensions={dimensions}
        setUpscaledImagePath={setUpscaledImagePath}
        batchFolderPath={batchFolderPath}
        setUpscaledBatchFolderPath={setUpscaledBatchFolderPath}
        selectImageHandler={selectImageHandler}
        selectFolderHandler={selectFolderHandler}
      />
      <MainContent
        imagePath={imagePath}
        resetImagePaths={resetImagePaths}
        upscaledBatchFolderPath={upscaledBatchFolderPath}
        setImagePath={setImagePath}
        validateImagePath={validateImagePath}
        selectFolderHandler={selectFolderHandler}
        selectImageHandler={selectImageHandler}
        batchFolderPath={batchFolderPath}
        upscaledImagePath={upscaledImagePath}
        doubleUpscaylCounter={doubleUpscaylCounter}
        setDimensions={setDimensions}
      />
      <OnboardingDialog />
      <FolderBrowserDialog
        open={folderBrowserOpen}
        onClose={() => setFolderBrowserOpen(false)}
        onConfirm={confirmBatchFolder}
      />
    </div>
  );
};

export default Home;
