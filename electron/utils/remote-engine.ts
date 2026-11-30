import { EventEmitter } from "events";
import { PassThrough } from "stream";
import fs from "fs";
import path from "path";

/**
 * Remote engine client. When a remote engine is configured, image jobs run on another
 * machine (the GPU PC) running remote-engine/server.py. Inputs are uploaded, the job runs
 * there, and outputs are downloaded to the local output folder.
 *
 * The returned object looks like a ChildProcess to the existing callers: it has
 * stdout/stderr streams, emits "close" with an exit code, and has kill().
 *
 * Config (first match wins):
 *   1. env UPSCAYL_REMOTE_ENGINE (URL) and UPSCAYL_REMOTE_TOKEN
 *   2. <userData>/remote-engine.json  -> { "url": "http://100.x.y.z:8765", "token": "..." }
 */

export type RemoteEngineConfig = { url: string; token?: string };

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".tif",
  ".tiff",
  ".bmp",
]);
const META_FLAGS = new Set(["--model_mapping", "--selected_files"]);
const POLL_INTERVAL_MS = 500;
const CONTROL_TIMEOUT_MS = 30_000;

export const getRemoteEngineConfig = (): RemoteEngineConfig | null => {
  if (process.env.UPSCAYL_REMOTE_ENGINE) {
    return {
      url: process.env.UPSCAYL_REMOTE_ENGINE,
      token: process.env.UPSCAYL_REMOTE_TOKEN,
    };
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require("electron");
    const file = path.join(app.getPath("userData"), "remote-engine.json");
    if (fs.existsSync(file)) {
      const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
      if (typeof cfg.url === "string" && cfg.url) {
        return { url: cfg.url, token: cfg.token };
      }
    }
  } catch {
    // no config or unreadable: run locally
  }
  return null;
};

type Child = EventEmitter & {
  stdout: PassThrough;
  stderr: PassThrough;
  process: any;
  pid?: number;
  kill: (signal?: any) => boolean;
};

const encodeRel = (rel: string) =>
  rel
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const collectImages = (
  dir: string,
  prefix: string,
  out: { rel: string; localPath: string }[],
) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectImages(full, rel, out);
    } else if (IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push({ rel, localPath: full });
    }
  }
};

export const spawnRemoteUpscayl = (
  command: string[],
  cfg: RemoteEngineConfig,
  logit: (...args: any) => void,
): Child => {
  const child = new EventEmitter() as Child;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let cancelRequested = false;
  let finished = false;
  let jobId: string | null = null;

  const baseUrl = cfg.url.replace(/\/+$/, "");
  const authHeaders: Record<string, string> = cfg.token
    ? { Authorization: `Bearer ${cfg.token}` }
    : {};

  const request = async (
    method: string,
    apiPath: string,
    options: { json?: unknown; body?: Buffer; timeoutMs?: number } = {},
  ) => {
    const fetchFn: any = (globalThis as any).fetch;
    const controller = new AbortController();
    const timer = options.timeoutMs
      ? setTimeout(() => controller.abort(), options.timeoutMs)
      : null;
    try {
      const headers: Record<string, string> = { ...authHeaders };
      let body: any;
      if (options.json !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(options.json);
      } else if (options.body) {
        headers["Content-Type"] = "application/octet-stream";
        body = options.body;
      }
      const res = await fetchFn(`${baseUrl}${apiPath}`, {
        method,
        headers,
        body,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(
          `${method} ${apiPath} failed: HTTP ${res.status} ${text}`,
        );
      }
      return res;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const cancelRemote = async () => {
    if (!jobId) return;
    try {
      await request("POST", `/jobs/${jobId}/cancel`, {
        timeoutMs: CONTROL_TIMEOUT_MS,
      });
    } catch {
      // the job may already be finished
    }
  };

  const write = (line: string) => stdout.write(line + "\n");

  const finish = (code: number | null) => {
    if (finished) return;
    finished = true;
    stdout.end();
    stderr.end();
    child.emit("close", code);
  };

  child.stdout = stdout;
  child.stderr = stderr;
  child.process = child;
  child.kill = () => {
    cancelRequested = true;
    void cancelRemote();
    return true;
  };

  const run = async () => {
    // ---- parse the local command -----------------------------------------
    const flagValue = (name: string) => {
      const i = command.indexOf(name);
      return i !== -1 ? command[i + 1] : undefined;
    };
    const inputPath = flagValue("-i");
    const outputPath = flagValue("-o");
    if (!inputPath || !outputPath) {
      throw new Error(
        "Remote engine: the command is missing an input or output path.",
      );
    }
    const isDir = fs.statSync(inputPath).isDirectory();
    const mode = isDir ? "dir" : "file";
    const inputDirLocal = isDir ? inputPath : path.dirname(inputPath);
    const outputDirLocal = isDir ? outputPath : path.dirname(outputPath);

    // Input and output paths are replaced by the server's job folders.
    // Per-file JSON files (model mapping, selected files) are uploaded.
    const args: string[] = [];
    const metaFiles: { name: string; localPath: string }[] = [];
    for (let i = 0; i < command.length; i++) {
      const token = command[i];
      if (token === "-i" || token === "-o" || token === "-m") {
        i++;
        continue;
      }
      if (META_FLAGS.has(token) && i + 1 < command.length) {
        const localPath = command[i + 1];
        const name = path.basename(localPath);
        metaFiles.push({ name, localPath });
        args.push(token, name);
        i++;
        continue;
      }
      args.push(token);
    }

    const uploads: { rel: string; localPath: string }[] = [];
    if (isDir) {
      collectImages(inputPath, "", uploads);
    } else {
      uploads.push({ rel: path.basename(inputPath), localPath: inputPath });
    }

    // Map the PC's folder tokens in engine output back to local folders.
    const rewrite = (line: string) =>
      line
        .replace(/@@OUT@@/g, outputDirLocal)
        .replace(/@@IN@@/g, inputDirLocal);

    // ---- create job, upload, start -----------------------------------------
    write(`🌐 Remote engine: ${baseUrl}`);
    logit(
      "🌐 Remote engine:",
      baseUrl,
      "mode:",
      mode,
      "files:",
      uploads.length,
    );

    const created = await (
      await request("POST", "/jobs", {
        json: {
          mode,
          input_name: isDir ? "" : path.basename(inputPath),
          output_name: isDir ? "" : path.basename(outputPath),
          args,
        },
        timeoutMs: CONTROL_TIMEOUT_MS,
      })
    ).json();
    jobId = created.id as string;

    if (cancelRequested) throw new Error("Cancelled before upload");

    write(`⬆️ Uploading ${uploads.length} image(s) to the remote engine...`);
    for (const file of uploads) {
      const data = fs.readFileSync(file.localPath);
      await request("PUT", `/jobs/${jobId}/in/${encodeRel(file.rel)}`, {
        body: data,
      });
    }
    for (const meta of metaFiles) {
      const data = fs.readFileSync(meta.localPath);
      await request("PUT", `/jobs/${jobId}/meta/${encodeRel(meta.name)}`, {
        body: data,
      });
    }

    await request("POST", `/jobs/${jobId}/start`, {
      timeoutMs: CONTROL_TIMEOUT_MS,
    });

    // ---- follow progress --------------------------------------------------
    let since = 0;
    let status = "queued";
    let exitCode: number | null = null;
    while (true) {
      if (cancelRequested) {
        await cancelRemote();
        finish(null);
        return;
      }
      const page = await (
        await request("GET", `/jobs/${jobId}/status?since=${since}`, {
          timeoutMs: CONTROL_TIMEOUT_MS,
        })
      ).json();
      for (const line of page.lines as string[]) {
        write(rewrite(line));
      }
      since = page.next;
      if (
        page.status === "done" ||
        page.status === "failed" ||
        page.status === "cancelled"
      ) {
        status = page.status;
        exitCode = page.exit_code;
        break;
      }
      await sleep(POLL_INTERVAL_MS);
    }

    if (status === "cancelled") {
      finish(null);
      return;
    }
    if (status === "failed") {
      // The engine's own error lines were already forwarded. Always add one so the caller fails.
      write(`Error: remote engine exited with code ${exitCode}`);
      finish(exitCode ?? 1);
      return;
    }

    // ---- download outputs -------------------------------------------------
    const outputs = (
      await (
        await request("GET", `/jobs/${jobId}/outputs`, {
          timeoutMs: CONTROL_TIMEOUT_MS,
        })
      ).json()
    ).files as string[];
    write(`⬇️ Downloading ${outputs.length} result(s)...`);
    for (const rel of outputs) {
      const res = await request("GET", `/jobs/${jobId}/out/${encodeRel(rel)}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      const dest = isDir
        ? path.join(outputPath, ...rel.split("/"))
        : outputPath;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bytes);
    }
    finish(0);
  };

  run()
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      logit("❌ Remote engine error:", message);
      write(`Error: ${message}`);
      finish(1);
    })
    .finally(async () => {
      if (jobId) {
        try {
          await request("DELETE", `/jobs/${jobId}`, {
            timeoutMs: CONTROL_TIMEOUT_MS,
          });
        } catch {
          // ignore cleanup failures
        }
      }
    });

  return child;
};
