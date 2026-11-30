import { spawn, ChildProcess } from "child_process";
import { killProcessTree } from "./stop";
import { pythonPath, classifierScriptPath } from "../utils/get-resource-paths";
import logit from "../utils/logit";
import fs from "fs";
import path from "path";

export interface AnalysisResult {
  category: "portrait" | "photo" | "anime" | "compressed" | "graphic";
  tag: string;
  label: string;
  reason: string;
  suggestedModel: string;
  modelDisplayName: string;
  confidence: number;
  width?: number;
  height?: number;
  resolution?: string;
}

export interface BatchAnalysisItem {
  path: string;
  filename: string;
  category: "portrait" | "photo" | "anime" | "compressed" | "graphic";
  label: string;
  tag: string;
  suggestedModel: string;
  modelDisplayName: string;
  confidence: number;
  reason: string;
  width?: number;
  height?: number;
  resolution?: string;
  /** True until the classifier has produced a real result for this image */
  pending?: boolean;
}

export function getImageDimensionsFast(
  filePath: string,
): { width: number; height: number } | null {
  try {
    const fd = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(4096);
    fs.readSync(fd, buffer, 0, 4096, 0);
    fs.closeSync(fd);

    if (buffer.length >= 24 && buffer.toString("ascii", 12, 16) === "IHDR") {
      return {
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
      };
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset < buffer.length - 8) {
        if (buffer[offset] !== 0xff) {
          offset++;
          continue;
        }
        const marker = buffer[offset + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return {
            height: buffer.readUInt16BE(offset + 5),
            width: buffer.readUInt16BE(offset + 7),
          };
        }
        offset += 2 + buffer.readUInt16BE(offset + 2);
      }
    }
    if (
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
      if (buffer.toString("ascii", 12, 16) === "VP8X" && buffer.length >= 30) {
        return {
          width: 1 + buffer.readUIntLE(24, 3),
          height: 1 + buffer.readUIntLE(27, 3),
        };
      }
      if (buffer.toString("ascii", 12, 16) === "VP8 " && buffer.length >= 30) {
        return {
          width: buffer.readUInt16LE(26) & 0x3fff,
          height: buffer.readUInt16LE(28) & 0x3fff,
        };
      }
      if (buffer.toString("ascii", 12, 16) === "VP8L" && buffer.length >= 25) {
        const b1 = buffer[21],
          b2 = buffer[22],
          b3 = buffer[23],
          b4 = buffer[24];
        return {
          width: 1 + (((b2 & 0x3f) << 8) | b1),
          height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
        };
      }
    }
    if (buffer.toString("ascii", 0, 2) === "BM" && buffer.length >= 26) {
      return {
        width: Math.abs(buffer.readInt32LE(18)),
        height: Math.abs(buffer.readInt32LE(22)),
      };
    }
  } catch (_) {}
  return null;
}

export interface BatchAnalysisReport {
  folderPath: string;
  totalImages: number;
  isMixed: boolean;
  dominantModel: string;
  dominantCategory: string;
  dominantCount: number;
  summaryMessage: string;
  items: BatchAnalysisItem[];
  modelCounts: Record<string, number>;
  categoryCounts: Record<string, number>;
  /** True while a streamed partial report is still being filled in */
  scanning?: boolean;
  scannedCount?: number;
}

const defaultResult: AnalysisResult = {
  category: "photo",
  tag: "General Photo",
  label: "Photography / Real-World",
  reason:
    "DAT-2 transformer provides peak structural fidelity and crystal clear textures.",
  suggestedModel: "4xRealWebPhoto_v4_dat2",
  modelDisplayName: "DAT-2 (RealWebPhoto v4)",
  confidence: 0.85,
};

let daemonProcess: ChildProcess | null = null;
let reqCounter = 0;
const pendingRequests = new Map<number, (res: AnalysisResult) => void>();
let daemonStdoutBuffer = "";

function startDaemon() {
  if (daemonProcess && !daemonProcess.killed) return;
  if (!fs.existsSync(classifierScriptPath)) {
    logit("⚠️ Classifier script not found at:", classifierScriptPath);
    return;
  }

  try {
    logit("🧠 Starting Upscayl Vision AI Classifier Daemon...");
    daemonProcess = spawn(pythonPath, [classifierScriptPath, "--daemon"], {
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    daemonProcess.stdout?.setEncoding("utf-8");
    daemonProcess.stdout?.on("data", (chunk: string) => {
      daemonStdoutBuffer += chunk;
      const lines = daemonStdoutBuffer.split("\n");
      daemonStdoutBuffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "[DAEMON_READY]") continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed.id === "number") {
            const cb = pendingRequests.get(parsed.id);
            if (cb) {
              pendingRequests.delete(parsed.id);
              cb(parsed);
            }
          }
        } catch (e) {
          // ignore non-json log lines
        }
      }
    });

    daemonProcess.stderr?.setEncoding("utf-8");
    daemonProcess.stderr?.on("data", (chunk: string) => {
      // debug logging if needed
    });

    daemonProcess.on("exit", (code) => {
      logit(`🧠 Classifier daemon exited with code ${code}`);
      daemonProcess = null;
    });
  } catch (err) {
    logit("🚨 Failed to spawn classifier daemon:", err);
    daemonProcess = null;
  }
}

export function stopClassifierDaemon() {
  if (daemonProcess) {
    try {
      const pid = daemonProcess.pid;
      if (pid) {
        killProcessTree(pid);
      }
      daemonProcess.kill("SIGKILL");
    } catch (_) {}
    daemonProcess = null;
  }
}

// Start daemon lazily on first call or module load
setTimeout(() => {
  startDaemon();
}, 1000);

export async function analyzeImageFile(
  imagePath: string,
): Promise<AnalysisResult> {
  if (!imagePath || !fs.existsSync(imagePath)) {
    return defaultResult;
  }

  // Try daemon if alive
  if (daemonProcess && !daemonProcess.killed && daemonProcess.stdin?.writable) {
    const id = ++reqCounter;
    return new Promise<AnalysisResult>((resolve) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        // Fallback to one-shot if daemon timed out
        runSingleShot(imagePath).then(resolve);
      }, 5000);

      pendingRequests.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });

      try {
        daemonProcess!.stdin!.write(
          JSON.stringify({ id, path: imagePath }) + "\n",
        );
      } catch (err) {
        clearTimeout(timer);
        pendingRequests.delete(id);
        runSingleShot(imagePath).then(resolve);
      }
    });
  }

  return await runSingleShot(imagePath);
}

function runSingleShot(imagePath: string): Promise<AnalysisResult> {
  return new Promise((resolve) => {
    if (!fs.existsSync(classifierScriptPath)) {
      return resolve(defaultResult);
    }

    try {
      const child = spawn(
        pythonPath,
        [classifierScriptPath, "--image", imagePath],
        {
          env: {
            ...process.env,
            PYTHONIOENCODING: "utf-8",
            PYTHONUTF8: "1",
          },
        },
      );

      let stdout = "";
      child.stdout?.setEncoding("utf-8");
      child.stdout?.on("data", (data) => {
        stdout += data;
      });

      child.on("close", (code) => {
        if (code === 0 && stdout) {
          try {
            // Find JSON portion
            const firstBrace = stdout.indexOf("{");
            const lastBrace = stdout.lastIndexOf("}");
            if (firstBrace !== -1 && lastBrace !== -1) {
              const parsed = JSON.parse(
                stdout.slice(firstBrace, lastBrace + 1),
              );
              return resolve(parsed);
            }
          } catch (e) {
            logit("🚨 Classifier parse error:", e);
          }
        }
        resolve(defaultResult);
      });

      child.on("error", (err) => {
        logit("🚨 Classifier process error:", err);
        resolve(defaultResult);
      });
    } catch (err) {
      resolve(defaultResult);
    }
  });
}

let batchScanToken = 0;

/** Stops the in-flight batch folder scan; unclassified images keep default placeholders. */
export function cancelBatchAnalysis() {
  batchScanToken++;
}

const PENDING_ITEM_DEFAULTS = {
  category: "photo" as const,
  label: "Photography / Real-World",
  tag: "Analyzing…",
  suggestedModel: "4xRealWebPhoto_v4_dat2",
  modelDisplayName: "DAT-2 (RealWebPhoto v4)",
  confidence: 0.85,
  reason: "Not analyzed yet",
};

function buildBatchReport(
  folderPath: string,
  items: BatchAnalysisItem[],
  scanning: boolean,
): BatchAnalysisReport {
  const modelCounts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};
  for (const item of items) {
    if (item.pending) continue;
    modelCounts[item.suggestedModel] =
      (modelCounts[item.suggestedModel] || 0) + 1;
    categoryCounts[item.category] = (categoryCounts[item.category] || 0) + 1;
  }

  const sortedModels = Object.entries(modelCounts).sort((a, b) => b[1] - a[1]);
  const dominantModel = sortedModels[0]?.[0] || "4xRealWebPhoto_v4_dat2";
  const dominantCount = sortedModels[0]?.[1] || 0;

  const sortedCats = Object.entries(categoryCounts).sort((a, b) => b[1] - a[1]);
  const dominantCategory = sortedCats[0]?.[0] || "photo";

  // Mixed if more than 1 distinct model is recommended across images
  const isMixed = items.length > 1 && sortedModels.length > 1;
  const pendingCount = items.filter((i) => i.pending).length;

  let summaryMessage = "";
  if (scanning || pendingCount > 0) {
    summaryMessage = `Analyzed ${items.length - pendingCount} of ${items.length} images…`;
  } else if (!isMixed) {
    summaryMessage = `✨ Uniform Content: All ${items.length} images detected as ${items[0]?.tag || dominantCategory}. Recommended model: ${dominantModel}.`;
  } else {
    const parts = sortedCats.map(([cat, count]) => {
      const catName =
        cat === "portrait"
          ? "Portraits"
          : cat === "anime"
            ? "Anime Art"
            : cat === "graphic"
              ? "UI/Diagrams"
              : "Photos";
      return `${count} ${catName}`;
    });
    summaryMessage = `⚡ Mixed Content Detected (${items.length} files: ${parts.join(", ")}). Adaptive per-image models available.`;
  }

  return {
    folderPath,
    totalImages: items.length,
    isMixed,
    dominantModel,
    dominantCategory,
    dominantCount,
    summaryMessage,
    items,
    modelCounts,
    categoryCounts,
    scanning,
    scannedCount: items.length - pendingCount,
  };
}

/**
 * Lists the folder immediately (so thumbnails can render at once), then classifies images
 * in the background, calling onProgress with a partial report as results arrive.
 * Resolves with the final report; if cancelled, unclassified images stay `pending`.
 */
export async function analyzeBatchFolder(
  folderPath: string,
  onProgress?: (report: BatchAnalysisReport) => void,
): Promise<BatchAnalysisReport> {
  const emptyReport: BatchAnalysisReport = {
    folderPath,
    totalImages: 0,
    isMixed: false,
    dominantModel: "4xRealWebPhoto_v4_dat2",
    dominantCategory: "photo",
    dominantCount: 0,
    summaryMessage: "No valid images detected in folder.",
    items: [],
    modelCounts: {},
    categoryCounts: {},
  };

  if (!folderPath || !fs.existsSync(folderPath)) {
    return emptyReport;
  }

  const token = ++batchScanToken;
  const cancelled = () => token !== batchScanToken;

  try {
    const stat = fs.statSync(folderPath);
    if (!stat.isDirectory()) {
      return emptyReport;
    }

    const VALID_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp"]);
    const files = fs
      .readdirSync(folderPath)
      .filter((f) => VALID_EXTS.has(path.extname(f).toLowerCase()))
      .sort();

    if (files.length === 0) {
      return emptyReport;
    }

    const items: BatchAnalysisItem[] = files.map((f) => {
      const fullPath = path.join(folderPath, f);
      const dims = getImageDimensionsFast(fullPath);
      return {
        ...PENDING_ITEM_DEFAULTS,
        path: fullPath,
        filename: f,
        width: dims?.width,
        height: dims?.height,
        resolution: dims ? `${dims.width} x ${dims.height}` : undefined,
        pending: true,
      };
    });

    // Throttled so a fast classifier doesn't flood the renderer
    let lastEmit = 0;
    const emit = (force = false) => {
      if (!onProgress || cancelled()) return;
      const now = Date.now();
      if (!force && now - lastEmit < 150) return;
      lastEmit = now;
      onProgress(buildBatchReport(folderPath, items, true));
    };
    emit(true);

    // Bounded worker pool: lets a cancel stop promptly instead of draining a deep daemon queue
    let next = 0;
    const worker = async () => {
      while (!cancelled()) {
        const idx = next++;
        if (idx >= items.length) return;
        const item = items[idx];
        try {
          const res = await analyzeImageFile(item.path);
          if (cancelled()) return;
          items[idx] = {
            ...item,
            category: res.category,
            label: res.label,
            tag: res.tag,
            suggestedModel: res.suggestedModel,
            modelDisplayName: res.modelDisplayName,
            confidence: res.confidence,
            reason: res.reason,
            width: item.width || res.width,
            height: item.height || res.height,
            resolution: item.resolution || res.resolution,
            pending: false,
          };
        } catch (err) {
          logit(`⚠️ Error analyzing batch file ${item.filename}:`, err);
          items[idx] = {
            ...item,
            tag: "General Photo",
            reason: "Default recommendation",
            pending: false,
          };
        }
        emit();
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, items.length) }, worker),
    );

    // A cancelled scan returns whatever was classified so far; the rest keep placeholders.
    return buildBatchReport(folderPath, items, false);
  } catch (err) {
    logit("🚨 Batch folder analysis error:", err);
    return emptyReport;
  }
}

/**
 * Finds images in `folderPath` that already have an upscaled output, so a batch resumed
 * later (or in a new session) doesn't redo them. Looks in `upscayl_*` output subfolders of
 * the input folder and of the chosen output folder, plus `*_upscayled` files beside the originals.
 */
/** Folders that may hold upscaled outputs for `folderPath`, most specific (known) ones first. */
function collectOutputDirs(
  folderPath: string,
  outputPath?: string,
  extraDirs: string[] = [],
): Set<string> {
  const dirs = new Set<string>();
  // Output folders known to be in use (e.g. the running batch's), wherever they live
  for (const dir of extraDirs) {
    if (dir && fs.existsSync(dir)) dirs.add(dir);
  }
  const addOutputDirs = (base?: string) => {
    if (!base || !fs.existsSync(base)) return;
    dirs.add(base);
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && /^upscayl_/i.test(entry.name)) {
        dirs.add(path.join(base, entry.name));
      }
    }
  };
  addOutputDirs(outputPath);
  addOutputDirs(folderPath);
  return dirs;
}

/** Full path of the upscaled output for one original image, or null if there isn't one. */
export function findUpscaledOutput(
  folderPath: string,
  filename: string,
  outputPath?: string,
  extraDirs: string[] = [],
): string | null {
  try {
    const stem = path.parse(filename).name.toLowerCase();
    for (const dir of collectOutputDirs(folderPath, outputPath, extraDirs)) {
      for (const f of fs.readdirSync(dir)) {
        const m = /^(.*)_upscayl(?:ed)?\.[a-z0-9]+$/i.exec(f);
        if (m && m[1].toLowerCase() === stem) return path.join(dir, f);
      }
    }
  } catch (err) {
    logit("⚠️ Failed to locate upscaled output:", err);
  }
  return null;
}

export function findUpscaledFiles(
  folderPath: string,
  outputPath?: string,
  extraDirs: string[] = [],
): string[] {
  try {
    if (!folderPath || !fs.existsSync(folderPath)) return [];

    const dirs = collectOutputDirs(folderPath, outputPath, extraDirs);

    const doneStems = new Set<string>();
    for (const dir of dirs) {
      for (const f of fs.readdirSync(dir)) {
        const m = /^(.*)_upscayl(?:ed)?\.[a-z0-9]+$/i.exec(f);
        if (m) doneStems.add(m[1].toLowerCase());
      }
    }

    const VALID_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp"]);
    return fs
      .readdirSync(folderPath)
      .filter((f) => VALID_EXTS.has(path.extname(f).toLowerCase()))
      .filter((f) => doneStems.has(path.parse(f).name.toLowerCase()));
  } catch (err) {
    logit("⚠️ Failed to look for previously upscaled files:", err);
    return [];
  }
}
