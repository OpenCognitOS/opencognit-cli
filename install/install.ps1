# OpenCognit CLI installer for Windows (PowerShell):
#   irm https://opencognit.com/install.ps1 | iex
# Needs Node.js 22 or newer. Installs the npm package "opencognit" for the current user.
$ErrorActionPreference = 'Stop'
Write-Host 'OpenCognit CLI' -ForegroundColor DarkYellow

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js 22 or newer is needed: https://nodejs.org (or: winget install OpenJS.NodeJS.LTS)' -ForegroundColor Red
  exit 1
}
$major = [int](node -p 'process.versions.node.split(".")[0]')
if ($major -lt 22) {
  Write-Host "Node.js $major found, 22 or newer is needed: https://nodejs.org" -ForegroundColor Red
  exit 1
}

npm install -g opencognit
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$version = opencognit --version
Write-Host "Installed $version. Start it in a project folder: opencognit" -ForegroundColor DarkYellow
