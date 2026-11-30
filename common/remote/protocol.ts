/**
 * Typed job API shared by the Upscayl server (PC) and the remote client (Mac).
 * Major version changes break compatibility; the client refuses a different major version.
 */

export const PROTOCOL_VERSION = { major: 1, minor: 0 } as const;

export type ErrorCode =
  | "AUTH_FAILED"
  | "QUEUE_FULL"
  | "MODEL_NOT_FOUND"
  | "BAD_REQUEST"
  | "TOO_LARGE"
  | "OOM"
  | "ENGINE_ERROR"
  | "CANCELLED"
  | "NOT_FOUND";

export type ModelEngine = "spandrel" | "seedvr" | "kandinsky" | "ncnn";

export interface ModelInfo {
  id: string;
  name: string;
  engine: ModelEngine;
  scales: number[];
}

export interface Capabilities {
  protocol: typeof PROTOCOL_VERSION;
  appVersion: string;
  gpu: { name: string; vramTotalMb: number; vramFreeMb: number } | null;
  models: ModelInfo[];
  queue: { running: number; queued: number };
  limits: { maxFileBytes: number; maxJobBytes: number; maxInputs: number };
}

export type ImageFormat = "png" | "jpg" | "webp";

export interface JobSpec {
  model: string;
  scale: number;
  format: ImageFormat;
  compression: number;
  customWidth: number | null;
  tileSize: number;
  tta: boolean;
  gpuId: string;
  /** Per-file model overrides, keyed by input name. Used for auto mode. */
  perFileModel: Record<string, string>;
  /** Input names to process. Empty means all inputs. */
  selectedFiles: string[];
  /** Input names uploaded to this job. Each must be sent with PUT .../inputs/{name}. */
  inputs: string[];
}

export interface CreateJobResponse {
  id: string;
}

export type JobEvent =
  | { type: "progress"; percent: number; line: string }
  | {
      type: "image_done";
      input: string;
      output: string;
      index: number;
      total: number;
    }
  | { type: "error"; code: ErrorCode; message: string }
  | { type: "done"; outputs: string[] }
  | { type: "cancelled" };

export interface ApiError {
  code: ErrorCode;
  message: string;
}

/** Paths relative to the server base URL, which includes /v1. */
export const API = {
  capabilities: () => "/v1/capabilities",
  jobs: () => "/v1/jobs",
  job: (id: string) => `/v1/jobs/${id}`,
  input: (id: string, name: string) =>
    `/v1/jobs/${id}/inputs/${encodeURIComponent(name)}`,
  start: (id: string) => `/v1/jobs/${id}/start`,
  events: (id: string) => `/v1/jobs/${id}/events`,
  output: (id: string, name: string) =>
    `/v1/jobs/${id}/outputs/${encodeURIComponent(name)}`,
  cancel: (id: string) => `/v1/jobs/${id}/cancel`,
  analyze: () => "/v1/analyze",
} as const;

/** True when a client with `client` can talk to a server reporting `server`. */
export const isCompatible = (
  client: { major: number },
  server: { major: number },
): boolean => client.major === server.major;
