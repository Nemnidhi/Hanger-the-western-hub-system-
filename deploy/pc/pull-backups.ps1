# Copies the shop server's nightly backups to this PC (run by the "Hanger backups" scheduled task, or
# by hand). Uses the download-only key made for it (~\.ssh\hanger_backup, see deploy/vps/install-backups.sh):
# that key can list and fetch archives and nothing else. Each archive is checked against the server's
# SHA-256 before it is kept. Archives older than KeepDays are removed here; the server keeps 14 days.
#   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\pc\pull-backups.ps1
param(
  [string]$Server = "200.97.176.210",
  [string]$Dest = "C:\Backups\hanger",
  [int]$KeepDays = 60,
  [string]$Key = "$env:USERPROFILE\.ssh\hanger_backup"
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$log = Join-Path $Dest "pull.log"
function Write-Log([string]$message) { "$(Get-Date -Format s)  $message" | Add-Content -Encoding utf8 -Path $log }

$ssh = (Get-Command ssh.exe).Source
$base = @("-n", "-i", $Key, "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "hangerbak@$Server")

function Get-Archive([string]$name, [string]$path) {
  # Read the archive as raw bytes: PowerShell's own redirection would re-encode it as text.
  $info = New-Object System.Diagnostics.ProcessStartInfo $ssh
  $info.Arguments = "-n -i `"$Key`" -o BatchMode=yes -o ConnectTimeout=20 hangerbak@$Server `"get $name`""
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $process = [System.Diagnostics.Process]::Start($info)
  $errors = $process.StandardError.ReadToEndAsync()
  $file = [System.IO.File]::Create($path)
  try { $process.StandardOutput.BaseStream.CopyTo($file) } finally { $file.Close() }
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) { throw "get $name failed: $($errors.Result)" }
}

try {
  $lines = & $ssh @base list
  if ($LASTEXITCODE -ne 0) { throw "list failed (exit $LASTEXITCODE)" }
  $fetched = 0
  $newest = $null
  foreach ($line in $lines) {
    $sum, $name = ($line.Trim() -split '\s+', 2)
    if ($name -notmatch '^[A-Za-z0-9._-]+\.tar$' -or $sum -notmatch '^[0-9a-f]{64}$') { continue }
    if ($null -eq $newest -or $name -gt $newest) { $newest = $name }
    $target = Join-Path $Dest $name
    if (Test-Path $target) { continue }
    $part = "$target.part"
    Get-Archive $name $part
    $got = (Get-FileHash -Algorithm SHA256 -Path $part).Hash.ToLower()
    if ($got -ne $sum) { Remove-Item $part; throw "$name arrived damaged (checksum differs); will retry next run" }
    Move-Item $part $target
    $fetched++
    Write-Log "fetched $name ($([math]::Round((Get-Item $target).Length / 1KB)) KB)"
  }
  # The server makes one a night: an archive older than two days means its backups have stopped.
  if ($newest -match '-(\d{8})-\d{6}\.tar$') {
    $made = [datetime]::ParseExact($Matches[1], "yyyyMMdd", $null)
    if ((Get-Date) - $made -gt (New-TimeSpan -Days 2)) { Write-Log "WARNING: newest backup on the server is from $($made.ToString('d MMM yyyy'))" }
  } else { Write-Log "WARNING: no backups on the server" }
  Get-ChildItem -Path $Dest -Filter *.tar | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item
  if ($fetched -eq 0) { Write-Log "up to date" }
} catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  exit 1
}
