<#
.SYNOPSIS
  Runs or builds the LATEST Upscayl code in this folder, clearing stale caches first.

.DESCRIPTION
  -Mode dev   (default)
    1. Closes older Upscayl/Electron instances started from this folder and frees port 8000.
    2. Deletes stale build output (renderer\.next, renderer\out, export\electron, export\common).
    3. Clears Electron's Chromium cache in %APPDATA%\Upscayl (keeps Local Storage and Preferences).
    4. Compiles the Electron main process (tsc).
    5. Starts the Next.js dev server on http://localhost:8000 in its own window. It serves the
       renderer source live, so the UI can never come from an old static export.
    6. Launches Electron from this folder with ELECTRON_IS_DEV=1 (loads http://localhost:8000).
    7. When Electron closes, stops the dev server.

  -Mode pack
    Runs `npm run pack-app` (tsc + schema validation + production renderer build + electron-builder --dir)
    and reports the output folder dist\win-unpacked. Note: that package does not bundle
    resources\engine, so the Python engine only works in -Mode dev.

.PARAMETER Mode
  dev (default) or pack.

.PARAMETER KeepElectronCache
  Do not clear %APPDATA%\Upscayl cache folders.

.PARAMETER SkipInstall
  Do not run npm install when node_modules is missing.

.EXAMPLE
  .\run-latest.ps1
.EXAMPLE
  .\run-latest.ps1 -Mode pack
#>
param(
  [ValidateSet('dev', 'pack')][string]$Mode = 'dev',
  [switch]$KeepElectronCache,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location -LiteralPath $root

function Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

function Invoke-Cmd([string]$cmd) {
  Write-Host "    > $cmd" -ForegroundColor DarkGray
  cmd /c $cmd
  if ($LASTEXITCODE -ne 0) { throw "Command failed (exit code $LASTEXITCODE): $cmd" }
}

# ---- 0. Prerequisites -------------------------------------------------------
foreach ($tool in 'node', 'npm', 'npx') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "'$tool' was not found on PATH. Install Node.js LTS from https://nodejs.org and reopen the terminal."
  }
}

# ---- 1. Close older instances -----------------------------------------------
Step "Closing older Upscayl/Electron processes started from this folder"
Get-Process -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $_.Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) } |
  ForEach-Object { Write-Host "    stopping $($_.ProcessName) (PID $($_.Id))"; Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }

try {
  $listeners = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction Stop
  foreach ($l in $listeners) {
    Write-Host "    freeing port 8000 (PID $($l.OwningProcess))"
    Stop-Process -Id $l.OwningProcess -Force -ErrorAction SilentlyContinue
  }
} catch { }

# ---- 2. Stale build output (all gitignored, safe to delete) ------------------
Step "Removing stale build output"
$stale = @('renderer\.next', 'renderer\out', 'export\electron', 'export\common')
if ($Mode -eq 'pack') { $stale += 'dist' }
foreach ($p in $stale) {
  $full = Join-Path $root $p
  if (Test-Path -LiteralPath $full) {
    Remove-Item -LiteralPath $full -Recurse -Force
    Write-Host "    removed $p"
  }
}

# ---- 3. Electron's Chromium cache (settings in Local Storage are kept) ---------
if (-not $KeepElectronCache) {
  Step "Clearing Electron cache in %APPDATA%\Upscayl"
  $userData = Join-Path $env:APPDATA 'Upscayl'
  foreach ($c in 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache') {
    $full = Join-Path $userData $c
    if (Test-Path -LiteralPath $full) {
      Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction SilentlyContinue
      Write-Host "    cleared $c"
    }
  }
}

# ---- 4. Dependencies ---------------------------------------------------------
if (-not $SkipInstall -and -not (Test-Path -LiteralPath (Join-Path $root 'node_modules\electron'))) {
  Step "Installing npm dependencies (first run)"
  Invoke-Cmd 'npm install --legacy-peer-deps'
}

Step "Python used by the engine (first match on PATH)"
cmd /c "python --version 2>&1"

# ---- 5/6/7. Run or pack --------------------------------------------------------
if ($Mode -eq 'pack') {
  Step "Building production renderer and packaging into dist\win-unpacked"
  Invoke-Cmd 'npm run pack-app'
  $exe = Join-Path $root 'dist\win-unpacked\Upscayl.exe'
  Step "Done"
  Write-Host "    $exe"
  Write-Host "    Warning: the packaged build does not include resources\engine, so the AI engine will not run from it. Use -Mode dev to test engine changes." -ForegroundColor Yellow
  exit 0
}

Step "Compiling the Electron main process (tsc)"
Invoke-Cmd 'npx tsc'

Step "Starting the Next.js dev server on http://localhost:8000"
$dev = Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', 'title Upscayl renderer dev server && npx next dev renderer -p 8000' -WorkingDirectory $root -PassThru

try {
  $ready = $false
  $deadline = (Get-Date).AddSeconds(240)
  Write-Host "    waiting for the first render (can take a minute)..."
  while ((Get-Date) -lt $deadline) {
    try {
      Invoke-WebRequest -Uri 'http://localhost:8000' -UseBasicParsing -TimeoutSec 120 | Out-Null
      $ready = $true
      break
    } catch {
      Start-Sleep -Seconds 2
    }
  }
  if (-not $ready) { throw "The dev server did not answer on http://localhost:8000. Check the 'Upscayl renderer dev server' window for errors." }

  Step "Launching Upscayl from this folder (dev mode, UI from http://localhost:8000)"
  $env:ELECTRON_IS_DEV = '1'
  Invoke-Cmd 'npx electron .'
}
finally {
  Step "Stopping the dev server"
  if ($dev -and -not $dev.HasExited) { cmd /c "taskkill /PID $($dev.Id) /T /F >nul 2>&1" }
  $l = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
  foreach ($x in $l) { Stop-Process -Id $x.OwningProcess -Force -ErrorAction SilentlyContinue }
}
