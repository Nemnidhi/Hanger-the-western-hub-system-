# Fills the Vercel demo's Atlas database with sample pieces under a prospect's name. It WIPES that
# database first (only one whose name contains "demo"). Reads deploy/vercel/.env.vercel.
param([string]$Name = "Demo Boutique", [string]$City = "Indore", [string]$Line = "Western wear", [string]$Colour = "")
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$file = Join-Path $PSScriptRoot ".env.vercel"
$work = Join-Path $root ".data\vercel-seed"
New-Item -ItemType Directory -Force $work | Out-Null
$set = @()
foreach ($entry in Get-Content $file) {
  if ($entry -match '^\s*([A-Z0-9_]+)=(.*)$') { Set-Item "Env:$($Matches[1])" $Matches[2]; $set += $Matches[1] }
}
if ($env:MONGODB_URI -match "USER:PASSWORD|PASSWORD_HERE") { throw "Put the Atlas address in $file first." }
$env:UPLOAD_DIR = Join-Path $work "uploads"; $set += "UPLOAD_DIR"
try {
  $seed = @("--name=$Name", "--city=$City", "--line=$Line")
  if ($Colour) { $seed += "--colour=$($Colour.TrimStart('#'))" }
  # Run from an empty folder, so the development shop's .env is not read.
  Push-Location $work
  try { & node (Join-Path $root "server\src\scripts\seedDemo.js") @seed } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw "The sample data did not load." }
} finally {
  foreach ($key in $set) { Remove-Item "Env:$key" -ErrorAction SilentlyContinue }
}
