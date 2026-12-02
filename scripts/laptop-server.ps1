# K25 (docs/naukri/TASKS.md#k25, owner 2 Dec): the owner's laptop runs SwipeApply like a server. Run once:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\laptop-server.ps1           (makes the changes)
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\laptop-server.ps1 -Check    (only reports)
# What it changes, on mains power only (on battery the laptop still sleeps, so a flat battery hibernates cleanly):
#   - never sleep, never hibernate, closing the lid does nothing;
#   - Docker Desktop starts at sign-in (its own AutoStart setting), so swipeapply-naukri (restart unless-stopped) is back;
# and it checks, without changing: the apply worker's Startup shortcut, the Workday read task, the cloudflared service.
# Left to the owner (it prints them): Windows signing in by itself after a restart, Windows Update's active hours, and an
# uptime monitor on https://<app>/api/health (503 when the apply worker or the Naukri worker has been down 5 minutes).
param([switch]$Check)

$ok = @(); $changed = @(); $left = @()

function Get-AcValue([string]$sub, [string]$setting) {
  $out = powercfg /query SCHEME_CURRENT $sub $setting 2>$null | Select-String 'Current AC Power Setting Index: (0x[0-9a-f]+)'
  if ($out) { return [Convert]::ToInt32($out.Matches[0].Groups[1].Value, 16) } else { return $null }
}

# Power, on mains: sleep (SUB_SLEEP STANDBYIDLE), hibernate (SUB_SLEEP HIBERNATEIDLE), lid (SUB_BUTTONS LIDACTION, 0 = do nothing).
$power = @(
  @{ Name = 'sleep on mains'; Sub = 'SUB_SLEEP'; Setting = 'STANDBYIDLE'; Want = 0 },
  @{ Name = 'hibernate on mains'; Sub = 'SUB_SLEEP'; Setting = 'HIBERNATEIDLE'; Want = 0 },
  @{ Name = 'lid close on mains'; Sub = 'SUB_BUTTONS'; Setting = 'LIDACTION'; Want = 0 }
)
foreach ($p in $power) {
  $now = Get-AcValue $p.Sub $p.Setting
  if ($now -eq $p.Want) { $ok += "$($p.Name): already never / do nothing" ; continue }
  # A setting Windows hides on this laptop (the lid, on Modern Standby) reads as nothing: set it anyway.
  $shown = if ($null -eq $now) { 'hidden' } else { $now }
  if ($Check) { $left += "$($p.Name): now $shown, wants $($p.Want)"; continue }
  powercfg /setacvalueindex SCHEME_CURRENT $p.Sub $p.Setting $p.Want | Out-Null
  $changed += "$($p.Name): $shown -> $($p.Want)"
}
if (-not $Check -and $changed.Count -gt 0) { powercfg /setactive SCHEME_CURRENT | Out-Null }

# Docker Desktop at sign-in: its own setting (settings-store.json AutoStart). Docker reads it when it starts and may
# write the file back while running, so the change is checked again after Docker's next start.
$store = Join-Path $env:APPDATA 'Docker\settings-store.json'
if (Test-Path $store) {
  $json = Get-Content $store -Raw | ConvertFrom-Json
  if ($json.AutoStart -eq $true) { $ok += 'Docker Desktop starts at sign-in' }
  elseif ($Check) { $left += 'Docker Desktop does not start at sign-in (AutoStart false)' }
  else {
    $json | Add-Member -NotePropertyName AutoStart -NotePropertyValue $true -Force
    $json | ConvertTo-Json -Depth 20 | Set-Content -Path $store -Encoding utf8
    $changed += 'Docker Desktop AutoStart: false -> true (also tick it in Docker Desktop, Settings, General, if it reverts)'
  }
} else { $left += "Docker Desktop settings not found at $store" }

$container = docker inspect swipeapply-naukri --format '{{.HostConfig.RestartPolicy.Name}}' 2>$null
if ($container -eq 'unless-stopped' -or $container -eq 'always') { $ok += "swipeapply-naukri restarts by itself ($container)" }
elseif ($container) { $left += "swipeapply-naukri restart policy is '$container': recreate it with scripts\naukri-container.ps1" }
else { $left += 'swipeapply-naukri not found (Docker not running, or not created yet: scripts\naukri-container.ps1)' }

$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\SwipeApply apply worker.lnk'
if (Test-Path $startup) { $ok += 'the apply worker starts at sign-in (Startup shortcut)' } else { $left += 'no Startup shortcut for the apply worker (docs/DEPLOY.md, "The worker that applies")' }

$wd = Get-ScheduledTask -TaskName 'SwipeApply Workday browser read' -ErrorAction SilentlyContinue
if ($wd) { $ok += "Workday read task: $($wd.State), runs a missed start when the laptop wakes" } else { $left += 'no Workday read task' }

$cf = Get-Service -Name cloudflared -ErrorAction SilentlyContinue
if ($cf -and $cf.Status -eq 'Running') { $ok += 'cloudflared service running (the relay on the domain, K22)' }
elseif ($cf) { $left += "cloudflared service is $($cf.Status)" } else { $left += 'cloudflared service not installed yet (K22: the tunnel for Naukri sign-ins)' }

$left += 'Windows signs in by itself after a restart (Settings > Accounts, or Sysinternals Autologon): your password, your step'
$left += 'Windows Update: set active hours (Settings > Windows Update > Advanced) so it never restarts mid-run'
$left += 'An uptime monitor (e.g. UptimeRobot, free) on https://<your app>/api/health, alerting you on a 503'

Write-Host "`nAlready right:"; $ok | ForEach-Object { Write-Host "  ok   $_" }
if ($changed.Count) { Write-Host "`nChanged:"; $changed | ForEach-Object { Write-Host "  set  $_" } }
Write-Host "`nLeft to you:"; $left | ForEach-Object { Write-Host "  todo $_" }
