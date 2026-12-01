$ErrorActionPreference = 'Stop'
$desktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:TEMP = Join-Path $desktopDir '.tmp'
$env:TMP = $env:TEMP
$env:ELECTRON_CACHE = Join-Path $desktopDir '.electron-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $desktopDir '.electron-builder-cache'
if ([string]::IsNullOrWhiteSpace($env:NEXT_PUBLIC_API_URL)) { $env:NEXT_PUBLIC_API_URL = 'http://localhost:4000' }
if ([string]::IsNullOrWhiteSpace($env:BACKEND_API_URL)) { $env:BACKEND_API_URL = $env:NEXT_PUBLIC_API_URL }

Push-Location $desktopDir
try {
  npm.cmd run build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $nextRuntimePackage = Join-Path $desktopDir 'release\win-unpacked\resources\frontend\node_modules\next\package.json'
  if (-not (Test-Path -LiteralPath $nextRuntimePackage)) {
    throw "The packaged Next.js runtime is missing: $nextRuntimePackage"
  }
} finally {
  Pop-Location
}
