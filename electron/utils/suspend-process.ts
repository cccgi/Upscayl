import { spawn } from "child_process";
import logit from "./logit";

// Windows has no SIGSTOP: suspend every process in the tree via ntdll's NtSuspendProcess.
const buildWindowsScript = (pid: number, suspend: boolean) => `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h); [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int access, bool inherit, int pid); [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);' -Name N -Namespace W
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
function Get-Tree($p) { $p; $all | Where-Object { $_.ParentProcessId -eq $p } | ForEach-Object { Get-Tree $_.ProcessId } }
foreach ($id in (Get-Tree ${pid})) {
  $h = [W.N]::OpenProcess(0x0800, $false, $id)
  if ($h -ne [IntPtr]::Zero) {
    [void][W.N]::${suspend ? "NtSuspendProcess" : "NtResumeProcess"}($h)
    [void][W.N]::CloseHandle($h)
  }
}
`;

/** Freezes (or thaws) a process and all of its children. VRAM stays allocated while frozen. */
export const setProcessTreeSuspended = (
  pid: number,
  suspend: boolean,
): Promise<void> =>
  new Promise((resolve) => {
    if (!pid) return resolve();

    if (process.platform !== "win32") {
      try {
        process.kill(pid, suspend ? "SIGSTOP" : "SIGCONT");
      } catch (e) {
        logit("⚠️ Failed to signal process:", e);
      }
      return resolve();
    }

    const ps = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        // Encoded so the multi-line script survives Windows argument quoting intact
        "-EncodedCommand",
        Buffer.from(buildWindowsScript(pid, suspend), "utf16le").toString(
          "base64",
        ),
      ],
      { windowsHide: true },
    );
    ps.on("error", (e) => {
      logit("⚠️ Failed to run suspend helper:", e);
      resolve();
    });
    ps.on("close", () => resolve());
  });
