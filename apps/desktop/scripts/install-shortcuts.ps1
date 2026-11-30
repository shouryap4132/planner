# Creates "Planner" shortcuts on the Desktop and in the Start menu that launch the built desktop app
# (apps/desktop/out) with its icon. Re-run after moving the project folder.
# Usage: powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/install-shortcuts.ps1
$ErrorActionPreference = "Stop"
$appDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$electron = Join-Path $appDir "node_modules\electron\dist\electron.exe"
$icon = Join-Path $appDir "assets\icon.ico"
if (-not (Test-Path $electron)) { throw "Electron not found at $electron. Run 'pnpm install' first." }
if (-not (Test-Path (Join-Path $appDir "out\main\index.cjs"))) { throw "App not built. Run 'pnpm --filter @pc/desktop build' first." }

$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath("Desktop"), [Environment]::GetFolderPath("Programs"))) {
  $path = Join-Path $folder "Planner.lnk"
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = $electron
  $lnk.Arguments = "`"$appDir`""
  $lnk.WorkingDirectory = $appDir
  $lnk.IconLocation = "$icon,0"
  $lnk.Description = "Planner: calendar and academic assistant"
  $lnk.WindowStyle = 1
  $lnk.Save()
  Write-Output "Created $path"
}
