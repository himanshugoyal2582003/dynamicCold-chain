$ErrorActionPreference = 'Stop'
$desktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:TEMP = Join-Path $desktopDir '.tmp'
$env:TMP = $env:TEMP
$env:ELECTRON_CACHE = Join-Path $desktopDir '.electron-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $desktopDir '.electron-builder-cache'
$npmCache = Join-Path $desktopDir '.npm-cache'

@($env:TEMP, $env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE, $npmCache) | ForEach-Object {
  New-Item -ItemType Directory -Path $_ -Force | Out-Null
}

Push-Location $desktopDir
try {
  npm.cmd install --cache $npmCache --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}
