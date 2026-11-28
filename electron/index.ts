import prepareNext from "electron-next";
import net from "net";
import { autoUpdater } from "electron-updater";
import log from "electron-log";
import { app, ipcMain, protocol } from "electron";
import { ELECTRON_COMMANDS } from "../common/electron-commands";
import logit from "./utils/logit";
import openFolder from "./commands/open-folder";
import stop from "./commands/stop";
import selectFolder from "./commands/select-folder";
import selectFile from "./commands/select-file";
import listDirectory from "./commands/list-directory";
import getModelsList from "./commands/get-models-list";
import customModelsSelect from "./commands/custom-models-select";
import imageUpscayl from "./commands/image-upscayl";
import { createMainWindow } from "./main-window";
import electronIsDev from "electron-is-dev";
import { execPath, modelsPath } from "./utils/get-resource-paths";
import batchUpscayl, {
  pauseBatch,
  resumeBatch,
  unloadBatch,
  stopBatch,
  getBatchStatus,
  restoreBatchSession,
} from "./commands/batch-upscayl";
import doubleUpscayl from "./commands/double-upscayl";
import autoUpdate from "./commands/auto-update";
import { FEATURE_FLAGS } from "../common/feature-flags";
import settings from "electron-settings";
import pasteImage from "./commands/paste-image";
import {
  analyzeImageFile,
  analyzeBatchFolder,
  cancelBatchAnalysis,
  findUpscaledFiles,
  findUpscaledOutput,
} from "./commands/analyze-image";
import path from "path";

// INITIALIZATION
log.initialize({ preload: true });

// True when something already answers on the renderer dev port (run-latest.bat starts one).
const isPortInUse = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

app.on("ready", async () => {
  // In dev, electron-next starts its own Next dev server on port 8000. If one is already
  // running, a second one would share renderer/.next and crash with EPERM / ENOENT.
  try {
    if (electronIsDev && (await isPortInUse(8000))) {
      logit("🔁 Using the renderer dev server already running on port 8000");
    } else {
      await prepareNext("./renderer");
    }
  } catch (error) {
    logit("❌ Renderer setup failed: ", error);
    log.error("Renderer setup failed:", error);
  }

  app.whenReady().then(() => {
    protocol.registerFileProtocol("file", (request, callback) => {
      const pathname = decodeURI(request.url.replace("file:///", ""));
      callback(pathname);
    });
    protocol.registerFileProtocol("public", (request, callback) => {
      const filePath = decodeURI(request.url.replace("public:///", ""));
      const asarPath = path.join(
        app.getAppPath(),
        "renderer",
        process.env.NODE_ENV === "development" ? "public" : "out",
        filePath,
      );
      callback(asarPath);
    });
    logit("🚃 App Path: ", app.getAppPath());
  });

  createMainWindow();

  log.info(
    "🆙 Upscayl version:",
    app.getVersion(),
    FEATURE_FLAGS.APP_STORE_BUILD ? "MAC-APP-STORE" : "FOSS",
  );
  log.info("🚀 UPSCAYL EXEC PATH: ", execPath);
  log.info("🚀 MODELS PATH: ", modelsPath);

  let closeAccess;
  const folderBookmarks = await settings.get("folder-bookmarks");
  if (FEATURE_FLAGS.APP_STORE_BUILD && folderBookmarks) {
    logit("🚨 Folder Bookmarks: ", folderBookmarks);
    try {
      closeAccess = app.startAccessingSecurityScopedResource(
        folderBookmarks as string,
      );
    } catch (error) {
      logit("📁 Folder Bookmarks Error: ", error);
    }
  }
});

// Clean up any running upscaling processes and classifier daemons on exit
const cleanupProcesses = async () => {
  try {
    const { stopClassifierDaemon } = require("./commands/analyze-image");
    stopClassifierDaemon();
  } catch (_) {}
  try {
    await stop();
  } catch (_) {}
  try {
    // Closing the app is an interruption, not a stop: keep the batch resumable on next launch
    await stopBatch({ keepForResume: true });
  } catch (_) {}
};

app.on("window-all-closed", async () => {
  await cleanupProcesses();
  app.quit();
});

app.on("before-quit", async () => {
  await cleanupProcesses();
});

app.on("will-quit", async () => {
  await cleanupProcesses();
  process.exit(0);
});

// ! ENABLE THIS FOR MACOS APP STORE BUILD
if (FEATURE_FLAGS.APP_STORE_BUILD) {
  logit("🚀 APP STORE BUILD ENABLED");
  app.commandLine.appendSwitch("in-process-gpu");
}

ipcMain.on(ELECTRON_COMMANDS.STOP, stop);

ipcMain.on(ELECTRON_COMMANDS.OPEN_FOLDER, openFolder);

ipcMain.handle(ELECTRON_COMMANDS.SELECT_FOLDER, selectFolder);

ipcMain.handle(ELECTRON_COMMANDS.LIST_DIRECTORY, listDirectory);

ipcMain.handle(ELECTRON_COMMANDS.SELECT_FILE, selectFile);

ipcMain.on(ELECTRON_COMMANDS.GET_MODELS_LIST, getModelsList);

ipcMain.handle(
  ELECTRON_COMMANDS.SELECT_CUSTOM_MODEL_FOLDER,
  customModelsSelect,
);

ipcMain.on(ELECTRON_COMMANDS.UPSCAYL, imageUpscayl);

ipcMain.on(ELECTRON_COMMANDS.FOLDER_UPSCAYL, batchUpscayl);

ipcMain.on(ELECTRON_COMMANDS.DOUBLE_UPSCAYL, doubleUpscayl);

ipcMain.on(ELECTRON_COMMANDS.PASTE_IMAGE, pasteImage);

ipcMain.handle("analyze-image", async (_event, imagePath: string) => {
  return await analyzeImageFile(imagePath);
});

ipcMain.handle("analyze-batch-folder", async (event, folderPath: string) => {
  // Stream partial reports so the renderer can show thumbnails as they are analyzed
  return await analyzeBatchFolder(folderPath, (partial) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send("analyze-batch-progress", partial);
    }
  });
});

ipcMain.handle(
  ELECTRON_COMMANDS.FIND_UPSCALED_FILES,
  (
    _event,
    payload: { folderPath: string; outputPath?: string; extraDirs?: string[] },
  ) =>
    findUpscaledFiles(
      payload?.folderPath,
      payload?.outputPath,
      payload?.extraDirs,
    ),
);

ipcMain.handle(
  ELECTRON_COMMANDS.FIND_UPSCALED_OUTPUT,
  (
    _event,
    payload: {
      folderPath: string;
      filename: string;
      outputPath?: string;
      extraDirs?: string[];
    },
  ) =>
    findUpscaledOutput(
      payload?.folderPath,
      payload?.filename,
      payload?.outputPath,
      payload?.extraDirs,
    ),
);

ipcMain.on(ELECTRON_COMMANDS.BATCH_PAUSE, () => pauseBatch());
ipcMain.on(ELECTRON_COMMANDS.BATCH_RESUME, () => resumeBatch());
ipcMain.on(ELECTRON_COMMANDS.BATCH_UNLOAD, () => unloadBatch());
ipcMain.on(ELECTRON_COMMANDS.STOP_BATCH, () => stopBatch());
ipcMain.handle(ELECTRON_COMMANDS.GET_BATCH_STATUS, () => getBatchStatus());

// Pick up a batch that was interrupted by a restart or crash (paused until the user resumes)
restoreBatchSession();

ipcMain.on("cancel-batch-analysis", () => {
  cancelBatchAnalysis();
});

ipcMain.handle("get-gpu-info", async () => {
  try {
    return await app.getGPUInfo("complete");
  } catch (error) {
    console.error("Failed to get GPU info:", error);
    return null;
  }
});

ipcMain.handle("get-app-version", () => {
  return `${app.getVersion()} ${
    FEATURE_FLAGS.APP_STORE_BUILD ? "MAC-APP-STORE" : "FOSS"
  }`;
});

if (!FEATURE_FLAGS.APP_STORE_BUILD) {
  autoUpdater.on("update-downloaded", autoUpdate);
}
