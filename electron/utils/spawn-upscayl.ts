import { spawn, ChildProcess } from "child_process";
import { execPath, engineScriptPath, pythonPath } from "./get-resource-paths";
import { getRemoteEngineConfig, spawnRemoteUpscayl } from "./remote-engine";
import fs from "fs";

export const spawnUpscayl = (
  command: string[],
  logit: (...args: any) => void,
) => {
  const filteredCommand = command.filter((arg) => arg !== "");
  logit("📢 Upscayl Command: ", filteredCommand);

  // A configured remote engine (the GPU PC) runs every job. See remote-engine/server.py.
  const remoteConfig = getRemoteEngineConfig();
  if (remoteConfig) {
    return spawnRemoteUpscayl(
      filteredCommand,
      remoteConfig,
      logit,
    ) as unknown as ChildProcess & {
      process: ChildProcess;
    };
  }

  // Check if model requested is a modern model or legacy ncnn
  const nIndex = filteredCommand.indexOf("-n");
  const modelName = nIndex !== -1 ? filteredCommand[nIndex + 1] : "";
  const isSeedVR =
    modelName.toLowerCase().includes("seedvr") ||
    modelName.toLowerCase().includes("seed");

  const hasModelMapping = filteredCommand.includes("--model_mapping");
  const hasSelectedFiles = filteredCommand.includes("--selected_files");

  const isPyTorchOrModern =
    isSeedVR ||
    modelName.toLowerCase() === "auto" ||
    hasModelMapping ||
    hasSelectedFiles ||
    modelName.endsWith(".pth") ||
    modelName.endsWith(".safetensors") ||
    modelName.endsWith(".pt") ||
    modelName.toLowerCase().includes("dat") ||
    !fs.existsSync(execPath);

  let spawnedProcess: ChildProcess;
  if (isPyTorchOrModern && fs.existsSync(engineScriptPath)) {
    logit(`🚀 Spawning Modern Upscayl Engine with Python: ${pythonPath}`);
    spawnedProcess = spawn(pythonPath, [engineScriptPath, ...filteredCommand], {
      cwd: undefined,
      detached: false,
      env: {
        ...process.env,
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
    });
  } else {
    logit(`⚙️ Spawning Legacy NCNN Binary: ${execPath}`);
    spawnedProcess = spawn(execPath, filteredCommand, {
      cwd: undefined,
      detached: false,
    });
  }

  // Ensure both direct access (proc.stdout) and wrapped access (proc.process.stdout) work seamlessly
  (spawnedProcess as any).process = spawnedProcess;

  return spawnedProcess as ChildProcess & { process: ChildProcess };
};
