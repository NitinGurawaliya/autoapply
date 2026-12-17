# Runs the website on this computer: `next start` on 127.0.0.1:8799 and the Cloudflare Tunnel that brings the domain to it,
# each started again whenever it stops (docs/DEPLOY.md 3c). Build first: npx next build. One copy at a time (a named mutex).
#   powershell -NoProfile -File scripts\start-website.ps1          (runs until the window is closed)
#   powershell -NoProfile -File scripts\start-website.ps1 -Check   (checks the pieces, starts nothing)
# After a new build, end the node process on port 8799: it comes back with the new build in a few seconds.
param([switch]$Check)

$root = Split-Path -Parent $PSScriptRoot
$private = Join-Path $env:USERPROFILE "swipeapply-tasks"
$token = Join-Path $private "website-tunnel.token"
$logs = Join-Path $private "logs"
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
$cloudflared = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
$next = Join-Path $root "node_modules\next\dist\bin\next"

foreach ($need in @($node, $cloudflared, $next, $token, (Join-Path $root ".next\BUILD_ID"))) {
  if (-not $need -or -not (Test-Path $need)) { Write-Host "Missing: $need"; exit 1 }
}
if ($Check) { Write-Host "ok: would run the website and its tunnel from $root"; exit 0 }

$mutex = New-Object System.Threading.Mutex($false, "Global\wingman-website")
try { $mine = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $mine = $true }
if (-not $mine) { Write-Host "The website is already running from this script."; exit 0 }

New-Item -ItemType Directory -Force $logs | Out-Null
$parts = @(
  @{ name = "website"; file = $node; args = "`"$next`" start -p 8799 -H 127.0.0.1" },
  @{ name = "tunnel"; file = $cloudflared; args = "tunnel --no-autoupdate run --token-file `"$token`"" }
)
$running = @{}
try {
  while ($true) {
    foreach ($part in $parts) {
      $old = $running[$part.name]
      if ($old -and -not $old.HasExited) { continue }
      Write-Host ("{0} starting the {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $part.name)
      $log = Join-Path $logs $part.name
      foreach ($kind in @("out", "err")) { if (Test-Path "$log.$kind.log") { Move-Item -Force "$log.$kind.log" "$log.$kind.previous.log" } }
      $running[$part.name] = Start-Process -FilePath $part.file -ArgumentList $part.args -WorkingDirectory $root -NoNewWindow -PassThru -RedirectStandardOutput "$log.out.log" -RedirectStandardError "$log.err.log"
    }
    Start-Sleep -Seconds 5
  }
} finally {
  foreach ($process in $running.Values) { if ($process -and -not $process.HasExited) { Stop-Process -Id $process.Id -Force } }
  $mutex.ReleaseMutex()
}
