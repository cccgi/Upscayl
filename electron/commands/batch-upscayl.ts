import fs from "fs";
import path from "path";
import { app } from "electron";
import { getMainWindow } from "../main-window";
import { savedCustomModelsPath } from "../utils/config-variables";
import logit from "../utils/logit";
import { spawnUpscayl } from "../utils/spawn-upscayl";
import { getBatchArguments } from "../utils/get-arguments";
import slash from "../utils/slash";
import { modelsPath } from "../utils/get-resource-paths";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { BatchUpscaylPayload } from "../../common/types/types";
import showNotification from "../utils/show-notification";
import { MODELS } from "../../common/models-list";
import { copyMetadata } from "../utils/copy-metadata";
import { killProcessTree } from "./stop";
import { setProcessTreeSuspended } from "../utils/suspend-process";

// "unloading": the user asked to free VRAM while paused, so the current image is being finished
// first; the queue itself stays paused and the engine is killed as soon as that image is saved.
export type BatchRunState =
  | "idle"
  | "running"
  | "paused"
  | "unloading"
  | "unloaded";

const VALID_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp"]);

interface BatchSession {
  payload: BatchUpscaylPayload;
  inputDir: string;
  outputFolderPath: string;
  modelMappingPath: string;
  selectedFilesPath: string;
  files: string[];
  total: number;
  proc: any;
  state: BatchRunState;
  /** Set when we kill the engine ourselves (unload / stop) so its exit isn't treated as done or failed */
  intentionalKill: boolean;
  /** Kill the engine right after the image currently in progress is saved */
  unloadAfterImage: boolean;
  failed: boolean;
  encounteredError: boolean;
}

// The batch runs independently of single-image upscales so it can be paused while another task runs.
let session: BatchSession | null = null;

const outputFileFor = (s: BatchSession, filename: string) =>
  path.join(
    s.outputFolderPath,
    `${path.parse(filename).name}_upscayled.${s.payload.saveImageAs}`,
  );

const countDone = (s: BatchSession) =>
  s.files.filter((f) => fs.existsSync(outputFileFor(s, f))).length;

export const getBatchStatus = () => ({
  state: session?.state ?? ("idle" as BatchRunState),
  // Lets a reloaded window re-attach to a batch that kept running
  folderPath: session?.inputDir,
  outputFolderPath: session?.outputFolderPath,
  done: session ? countDone(session) : 0,
  total: session?.total ?? 0,
});

const sendState = () => {
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(ELECTRON_COMMANDS.BATCH_STATE, getBatchStatus());
};

// The running batch is mirrored to disk so it can be picked up again after the app is closed,
// crashes, or is restarted. It is removed once the batch finishes or the user stops it.
const sessionFilePath = () =>
  path.join(app.getPath("userData"), "batch-session.json");

const persistSession = (s: BatchSession) => {
  try {
    fs.writeFileSync(
      sessionFilePath(),
      JSON.stringify(
        {
          payload: s.payload,
          inputDir: s.inputDir,
          outputFolderPath: s.outputFolderPath,
          modelMappingPath: s.modelMappingPath,
          files: s.files,
          total: s.total,
          savedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf-8",
    );
  } catch (e) {
    logit("⚠️ Could not save batch session for resuming:", e);
  }
};

const clearPersistedSession = () => {
  try {
    fs.rmSync(sessionFilePath(), { force: true });
  } catch (_) {}
};

/**
 * Called at startup: if a batch was interrupted, bring it back as a paused batch with VRAM
 * unloaded. Nothing runs until the user presses Resume, which continues with the images that
 * don't have an output yet.
 */
export const restoreBatchSession = () => {
  try {
    if (session || !fs.existsSync(sessionFilePath())) return;
    const saved = JSON.parse(fs.readFileSync(sessionFilePath(), "utf-8"));
    if (
      !saved?.payload ||
      !fs.existsSync(saved.inputDir) ||
      !fs.existsSync(saved.outputFolderPath)
    ) {
      clearPersistedSession();
      return;
    }
    const restored: BatchSession = {
      payload: saved.payload,
      inputDir: saved.inputDir,
      outputFolderPath: saved.outputFolderPath,
      modelMappingPath: fs.existsSync(saved.modelMappingPath || "")
        ? saved.modelMappingPath
        : "",
      selectedFilesPath: "",
      files: saved.files ?? [],
      total: saved.total ?? (saved.files ?? []).length,
      proc: null,
      state: "unloaded",
      intentionalKill: false,
      unloadAfterImage: false,
      failed: false,
      encounteredError: false,
    };
    if (
      restored.files.every((f) => fs.existsSync(outputFileFor(restored, f)))
    ) {
      clearPersistedSession(); // nothing left to do
      return;
    }
    session = restored;
    logit(
      `♻️ Restored interrupted batch: ${countDone(restored)}/${restored.total} done in ${restored.outputFolderPath}`,
    );
  } catch (e) {
    logit("⚠️ Could not restore batch session:", e);
  }
};

export const getBatchState = (): BatchRunState => session?.state ?? "idle";

const writeJson = (filePath: string, data: unknown, label: string) => {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    logit(`✨ ${label} written to:`, filePath);
    return true;
  } catch (e) {
    logit(`⚠️ Failed to write ${label}:`, e);
    return false;
  }
};

const launch = (s: BatchSession, resuming: boolean) => {
  const mainWindow = getMainWindow();
  if (!mainWindow) return;
  const payload = s.payload;

  // A resumed batch only does what is still missing from the output folder
  const remaining = resuming
    ? s.files.filter((f) => !fs.existsSync(outputFileFor(s, f)))
    : s.files;

  if (remaining.length === 0) {
    finish(s);
    return;
  }

  s.selectedFilesPath = path.join(s.outputFolderPath, ".selected_files.json");
  if (!writeJson(s.selectedFilesPath, remaining, "Batch file list")) {
    s.selectedFilesPath = "";
  }

  const model = payload.model;
  const isDefaultModel = model in MODELS;
  const customWidth = payload.useCustomWidth ? payload.customWidth : "";

  const upscayl = spawnUpscayl(
    getBatchArguments({
      inputDir: s.inputDir,
      outputDir: s.outputFolderPath,
      modelsPath: isDefaultModel
        ? modelsPath
        : (savedCustomModelsPath ?? modelsPath),
      model,
      modelMappingPath: s.modelMappingPath,
      selectedFilesPath: s.selectedFilesPath,
      gpuId: payload.gpuId,
      saveImageAs: payload.saveImageAs,
      scale: payload.scale,
      customWidth,
      compression: payload.compression,
      tileSize: payload.tileSize,
      ttaMode: payload.ttaMode,
      progressOffset: s.total - remaining.length,
      progressTotal: s.total,
    }),
    logit,
  );

  s.proc = upscayl;
  s.state = "running";
  s.intentionalKill = false;
  s.failed = false;
  sendState();

  const proc = (upscayl as any).process || upscayl;
  const isCurrent = () => session === s && s.proc === upscayl;

  const onData = (data: any) => {
    if (!isCurrent() || mainWindow.isDestroyed()) return;
    const dataStr = data.toString();

    // Check for structured batch current image protocol
    for (const line of dataStr.split("\n")) {
      const trimmedLine = line.trim();
      if (trimmedLine.includes("BATCH_CURRENT_IMAGE:")) {
        const parts = trimmedLine
          .split("BATCH_CURRENT_IMAGE:")[1]
          ?.trim()
          .split("|");
        if (parts && parts.length >= 3) {
          mainWindow.webContents.send(ELECTRON_COMMANDS.BATCH_CURRENT_IMAGE, {
            currentImagePath: parts[0],
            currentIndex: parseInt(parts[1], 10),
            totalImages: parseInt(parts[2], 10),
          });
        }
      } else if (trimmedLine.includes("BATCH_IMAGE_DONE:")) {
        sendState();
        if (s.unloadAfterImage) {
          // The image in progress is saved: free VRAM now and keep the rest of the queue paused.
          // Ignore the rest of this chunk so the next image isn't announced.
          s.unloadAfterImage = false;
          void killSessionProcess(s).then(() => {
            if (session === s) {
              s.state = "unloaded";
              sendState();
            }
          });
          break;
        }
      }
    }

    mainWindow.webContents.send(
      ELECTRON_COMMANDS.FOLDER_UPSCAYL_PROGRESS,
      dataStr,
    );
    if (dataStr.includes("Error") || dataStr.includes("failed")) {
      logit("❌ ", dataStr);
      s.encounteredError = true;
      onError(dataStr);
    } else if (dataStr.includes("Resizing")) {
      mainWindow.webContents.send(ELECTRON_COMMANDS.SCALING_AND_CONVERTING);
    }
  };

  const onError = (data: any) => {
    if (!isCurrent() || mainWindow.isDestroyed()) return;
    mainWindow.setProgressBar(-1);
    s.failed = true;
    upscayl.kill();
    mainWindow.webContents.send(
      ELECTRON_COMMANDS.UPSCAYL_ERROR,
      `Error upscaling images! ${data}`,
    );
    session = null;
    clearPersistedSession();
    sendState();
  };

  const onClose = async () => {
    if (!isCurrent() || s.intentionalKill || s.failed) return;
    upscayl.kill();
    await finish(s);
  };

  proc.stderr?.on("data", onData);
  proc.stdout?.on("data", onData);
  proc.on("error", onError);
  proc.on("close", onClose);
};

const finish = async (s: BatchSession) => {
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  logit("💯 Done upscaling");
  if (s.payload.copyMetadata) {
    logit("🏷️ Copying metadata...");
    try {
      const files = fs.readdirSync(s.outputFolderPath);
      for (const file of files) {
        const outFile = s.outputFolderPath + slash + file;
        const originalFile = s.inputDir + slash + file;
        if (fs.existsSync(outFile) && fs.existsSync(originalFile)) {
          try {
            await copyMetadata(s.inputDir, outFile);
            logit("✅ Metadata copied to: ", outFile);
          } catch (error) {
            logit("❌ Error copying metadata: ", error);
            mainWindow.webContents.send(
              ELECTRON_COMMANDS.METADATA_ERROR,
              error,
            );
          }
        }
      }
    } catch (err) {
      logit("❌ Error in batch metadata copy: ", err);
    }
  }
  mainWindow.webContents.send(
    ELECTRON_COMMANDS.FOLDER_UPSCAYL_DONE,
    s.outputFolderPath,
  );
  if (!s.encounteredError) {
    showNotification("Upscayled", "Images upscayled successfully!");
  } else {
    showNotification(
      "Upscayled",
      "Images were upscayled but encountered some errors!",
    );
  }
  if (session === s) {
    session = null;
    clearPersistedSession();
  }
  sendState();
};

const batchUpscayl = async (event, payload: BatchUpscaylPayload) => {
  const mainWindow = getMainWindow();
  if (!mainWindow) return;
  if (session && session.state !== "idle") {
    logit("⚠️ A batch is already in progress; ignoring new batch request.");
    return;
  }

  const useCustomWidth = payload.useCustomWidth;
  const customWidth = useCustomWidth ? payload.customWidth : "";
  const model = payload.model;
  // GET THE IMAGE DIRECTORY
  const inputDir = decodeURIComponent(payload.batchFolderPath);
  // GET THE OUTPUT DIRECTORY
  let outputFolderPath = decodeURIComponent(payload.outputPath);

  const isAdaptive =
    model === "auto" ||
    (payload.modelMapping && Object.keys(payload.modelMapping).length > 0);
  const folderModelTag = isAdaptive ? "adaptive" : model;

  const outputFolderName = `upscayl_${payload.saveImageAs}_${folderModelTag}_${
    useCustomWidth ? `${customWidth}px` : `${payload.scale}x`
  }`;
  outputFolderPath += slash + outputFolderName;
  // CREATE THE OUTPUT DIRECTORY
  if (!fs.existsSync(outputFolderPath)) {
    fs.mkdirSync(outputFolderPath, { recursive: true });
  }

  // Handle per-image model mapping for adaptive batch upscaling
  let modelMappingPath = "";
  if (payload.modelMapping && Object.keys(payload.modelMapping).length > 0) {
    modelMappingPath = path.join(outputFolderPath, ".model_mapping.json");
    if (!writeJson(modelMappingPath, payload.modelMapping, "Model mapping")) {
      modelMappingPath = "";
    }
  }

  // The images this batch is responsible for (used to resume after an unload)
  const files =
    payload.selectedFiles && payload.selectedFiles.length > 0
      ? payload.selectedFiles
      : fs
          .readdirSync(inputDir)
          .filter((f) => VALID_EXTS.has(path.extname(f).toLowerCase()));

  session = {
    payload,
    inputDir,
    outputFolderPath,
    modelMappingPath,
    selectedFilesPath: "",
    files,
    total: files.length,
    proc: null,
    state: "running",
    intentionalKill: false,
    unloadAfterImage: false,
    failed: false,
    encounteredError: false,
  };

  persistSession(session);
  launch(session, false);
};

const killSessionProcess = async (s: BatchSession) => {
  s.intentionalKill = true;
  const proc = (s.proc as any)?.process || s.proc;
  const pid = proc?.pid;
  if (pid) {
    logit(`🛑 Terminating batch process tree PID: ${pid}`);
    await killProcessTree(pid);
  }
  try {
    proc?.kill?.("SIGKILL");
  } catch (_) {}
};

/** Freezes the batch in place (VRAM stays allocated). */
export const pauseBatch = async () => {
  if (!session || session.state !== "running") return;
  const proc = (session.proc as any)?.process || session.proc;
  await setProcessTreeSuspended(proc?.pid, true);
  session.state = "paused";
  sendState();
};

/** Thaws a paused batch, or relaunches an unloaded one for the images still missing. */
export const resumeBatch = async () => {
  if (!session) return;
  if (session.state === "paused") {
    const proc = (session.proc as any)?.process || session.proc;
    await setProcessTreeSuspended(proc?.pid, false);
    session.state = "running";
    sendState();
  } else if (session.state === "unloading") {
    // Changed their mind while the current image was finishing: keep the model loaded and carry on
    session.unloadAfterImage = false;
    session.state = "running";
    sendState();
  } else if (session.state === "unloaded") {
    launch(session, true);
  }
};

/**
 * Frees all of the engine's VRAM without losing the image in progress: the paused engine is
 * thawed just long enough to finish and save the current image, then killed. The remaining
 * queue stays paused until Resume, which reloads the model for the images still missing.
 */
export const unloadBatch = async () => {
  // Only a paused batch can be unloaded
  if (!session || session.state !== "paused") return;
  const s = session;
  s.unloadAfterImage = true;
  s.state = "unloading";
  sendState();
  const proc = (s.proc as any)?.process || s.proc;
  await setProcessTreeSuspended(proc?.pid, false);
};

/**
 * Ends the batch (the images already written are kept). With `keepForResume` (app shutdown) the
 * saved session is left on disk so the batch can be resumed on the next launch.
 */
export const stopBatch = async ({ keepForResume = false } = {}) => {
  const s = session;
  if (!s) return;
  session = null;
  await killSessionProcess(s);
  if (keepForResume) return;
  clearPersistedSession();
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setProgressBar(-1);
    mainWindow.webContents.send(ELECTRON_COMMANDS.BATCH_STOPPED);
    mainWindow.webContents.send(ELECTRON_COMMANDS.BATCH_STATE, {
      state: "idle",
      done: 0,
      total: 0,
    });
  }
};

export default batchUpscayl;
