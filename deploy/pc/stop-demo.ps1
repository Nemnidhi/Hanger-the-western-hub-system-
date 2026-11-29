# Stops the demo that start-demo.ps1 left running, and nothing else.
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$state = Join-Path $root ".data\demo\running.json"
if (-not (Test-Path $state)) { Write-Host "No demo is running."; return }
foreach ($part in (Get-Content $state -Raw | ConvertFrom-Json)) {
  $process = Get-Process -Id $part.id -ErrorAction SilentlyContinue
  # The same number can be reused by another program later: only stop the one we started.
  if ($process -and $process.StartTime.Ticks -eq $part.started) {
    Stop-Process -Id $part.id -Force -Confirm:$false
    Write-Host "Stopped $($part.label)"
  }
}
Remove-Item $state -Force
Write-Host "Demo stopped; its public links no longer work."
