# Starts a demo shop on this PC under a prospect's own name, with public links, and leaves it running.
#   .\deploy\pc\start-demo.ps1 -Name "Aara Studio" -City "Pune" -Line "Ethnic wear" -Colour 0F6B5C
# Stop it with .\deploy\pc\stop-demo.ps1. It uses its own database, ports (4215 and 4315) and keys,
# so it does not touch the development shop. -LocalOnly gives addresses that work on this PC only.
param(
  [string]$Name = "Demo Boutique",
  [string]$City = "Indore",
  [string]$Line = "Western wear",
  [string]$Colour = "",
  [switch]$LocalOnly
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$work = Join-Path $root ".data\demo"
$state = Join-Path $work "running.json"
$apiPort = 4215
$storePort = 4315
$node = (Get-Command node).Source
$next = Join-Path $root "node_modules\next\dist\bin\next"
$cloudflared = "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe"
$mongod = "C:\Program Files\MongoDB\Server\6.0\bin\mongod.exe"

$Colour = $Colour.TrimStart("#")
if ($Colour -and $Colour -notmatch "^[0-9A-Fa-f]{6}$") { throw "-Colour: six hex digits, for example 0F6B5C" }
if (Test-Path $state) { throw "A demo is already running. Stop it first: $(Join-Path $PSScriptRoot 'stop-demo.ps1')" }
foreach ($port in $apiPort, $storePort) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "Port $port is in use." }
}
if (-not $LocalOnly -and -not (Test-Path $cloudflared)) { throw "cloudflared is not installed; use -LocalOnly." }
New-Item -ItemType Directory -Force $work, (Join-Path $work "uploads") | Out-Null

if (-not (Get-NetTCPConnection -LocalPort 27027 -State Listen -ErrorAction SilentlyContinue)) {
  Write-Host "Starting the database..."
  $data = Join-Path $root ".data\db"
  Start-Process $mongod -WindowStyle Hidden -ArgumentList "--replSet rs0 --port 27027 --bind_ip 127.0.0.1 --dbpath `"$data`" --logpath `"$(Join-Path $root '.data\mongod.log')`" --logappend"
  Start-Sleep -Seconds 8
}

$processes = @()
function Start-Part($label, $file, $arguments, $folder) {
  $process = Start-Process $file -ArgumentList $arguments -WorkingDirectory $folder -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $work "$label.log") -RedirectStandardError (Join-Path $work "$label.err.log")
  $script:processes += @{ label = $label; id = $process.Id; started = $process.StartTime.Ticks }
  # Written after every start, so stop-demo.ps1 can clean up even if a later step fails.
  ConvertTo-Json @($script:processes) | Set-Content -Path $state -Encoding ascii
}

function Wait-For($url, $label) {
  for ($i = 0; $i -lt 60; $i++) {
    try { Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5 | Out-Null; return } catch { Start-Sleep -Seconds 2 }
  }
  throw "$label did not start. See the logs in $work"
}

function Open-Tunnel($label, $port) {
  Start-Part $label $cloudflared "tunnel --no-autoupdate --url http://127.0.0.1:$port" $work
  for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 2
    $found = Select-String -Path (Join-Path $work "$label.err.log") -Pattern "https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.Matches[0].Value }
  }
  throw "No public address for $label. Check the internet connection, or use -LocalOnly."
}

$random = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
function New-Key($bytes) {
  $buffer = New-Object byte[] $bytes
  $random.GetBytes($buffer)
  -join ($buffer | ForEach-Object { $_.ToString("x2") })
}

$set = @()
function Set-Setting($key, $value) {
  Set-Item -Path "Env:$key" -Value $value
  $script:set += $key
}

try {
  if ($LocalOnly) {
    $staffUrl = "http://localhost:$apiPort"
    $shopUrl = "http://localhost:$storePort"
  } else {
    Write-Host "Opening public links..."
    $staffUrl = Open-Tunnel "tunnel-staff" $apiPort
    $shopUrl = Open-Tunnel "tunnel-shop" $storePort
  }

  Set-Setting NODE_ENV "production"
  Set-Setting PORT "$apiPort"
  Set-Setting MONGODB_URI "mongodb://127.0.0.1:27027/prospect_demo?replicaSet=rs0"
  Set-Setting TENANT_ID "prospect"
  Set-Setting DATA_ENCRYPTION_KEY (New-Key 32)
  Set-Setting WEB_DIST_DIR (Join-Path $root "web\dist")
  Set-Setting UPLOAD_DIR (Join-Path $work "uploads")
  Set-Setting PUBLIC_BASE_URL $staffUrl
  Set-Setting PUBLIC_STORE_URL $shopUrl
  Set-Setting WHATSAPP_APP_SECRET (New-Key 16)
  Set-Setting WHATSAPP_VERIFY_TOKEN (New-Key 16)
  Set-Setting WHATSAPP_ACCESS_TOKEN "not-connected"
  Set-Setting WHATSAPP_PHONE_NUMBER_ID "0"
  Set-Setting DEMO_MODE "true"
  Set-Setting SHOP_CODE_STAND_IN "true"
  Set-Setting STUDIO_STAND_IN "true"
  Set-Setting STYLIST_STAND_IN "true"

  if (-not (Test-Path (Join-Path $root "web\dist\index.html"))) {
    Write-Host "Building the staff app..."
    Push-Location $root
    try { & npm.cmd run build | Out-Null } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw "The staff app did not build." }
  }

  Write-Host "Filling the shop with sample pieces..."
  # Run from the demo folder, so the development shop's .env is not read.
  Push-Location $work
  try {
    $seed = @("--name=$Name", "--city=$City", "--line=$Line")
    if ($Colour) { $seed += "--colour=$Colour" }
    $logins = & $node (Join-Path $root "server\src\scripts\seedDemo.js") @seed
  } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw "The sample data did not load." }

  Start-Part "api" $node "`"$(Join-Path $root 'server\src\index.js')`"" $work
  Start-Part "worker" $node "`"$(Join-Path $root 'server\src\worker.js')`"" $work
  Wait-For "http://127.0.0.1:$apiPort/health" "The server"

  Write-Host "Building the website (a minute or two)..."
  Set-Setting NEXT_DIST_DIR ".next-demo"
  Set-Setting HANGER_API_URL "http://localhost:$apiPort"
  Set-Setting SITE_URL $shopUrl
  $store = Join-Path $root "store"
  # Next notes its build folder in these two files; put them back as they were.
  $kept = @{}
  foreach ($file in "tsconfig.json", "next-env.d.ts") {
    $path = Join-Path $store $file
    if (Test-Path $path) { $kept[$path] = [IO.File]::ReadAllBytes($path) }
  }
  Push-Location $store
  try {
    & $node $next build | Set-Content -Path (Join-Path $work "build.log") -Encoding utf8
    $built = $LASTEXITCODE
  } finally {
    Pop-Location
    foreach ($path in $kept.Keys) { [IO.File]::WriteAllBytes($path, $kept[$path]) }
  }
  if ($built -ne 0) { throw "The website did not build. See $(Join-Path $work 'build.log')" }
  Start-Part "shop" $node "`"$next`" start -p $storePort" $store
  Wait-For "http://127.0.0.1:$storePort/" "The website"

  Write-Host ""
  Write-Host "Demo ready for $Name" -ForegroundColor Green
  Write-Host "  Website:   $shopUrl"
  Write-Host "  Staff app: $staffUrl"
  Write-Host ""
  $logins | ForEach-Object { Write-Host "  $_" }
  Write-Host ""
  Write-Host "Website customers: any 10-digit number; the code appears on the screen."
  Write-Host "Stop it with: $(Join-Path $PSScriptRoot 'stop-demo.ps1')"
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  & (Join-Path $PSScriptRoot "stop-demo.ps1")
  exit 1
} finally {
  foreach ($key in $set) { Remove-Item -Path "Env:$key" -ErrorAction SilentlyContinue }
}
