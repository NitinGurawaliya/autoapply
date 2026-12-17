# Puts origin/main live on this laptop, all of it, in one safe order (CLAUDE.md "Branches and worktrees"; docs/DEPLOY.md 3c):
#   the website (wingman-cloudflare), the apply worker (autoapply-worker) and the Naukri container (wingman-naukri).
#   npm run deploy                       everything
#   npm run deploy -- -SkipContainer     the website and the worker only
# It refuses, before stopping anything, when a live folder holds uncommitted changes, when an env file lacks a setting
# its part needs (scripts/env-check.ts), or when an application is mid-run for 15 minutes. It never builds beside the
# running site (18 Dec: a build under a live `next start` wiped .next): both are stopped first, then started again from
# their Startup shortcuts. The website is down for the build, a few minutes. A changed package-lock or Prisma schema is
# installed and generated while both are stopped; new migrations go in with `prisma migrate deploy` only.
param([switch]$SkipContainer)
$ErrorActionPreference = 'Stop'

$projects = 'C:\Users\USER\Desktop\projects'
$live = Join-Path $projects 'wingman-cloudflare'
$worker = Join-Path $projects 'autoapply-worker'
$startup = [Environment]::GetFolderPath('Startup')
$siteLink = Join-Path $startup 'Wingman website.lnk'
$workerLink = Join-Path $startup 'SwipeApply apply worker.lnk'
$tools = Split-Path -Parent $PSScriptRoot   # the checkout this script runs from, for env-check.ts

function Say($text) { Write-Host ("{0}  {1}" -f (Get-Date -Format 'HH:mm:ss'), $text) }
function Git-In($dir) { $out = & git -C $dir @args 2>$null; if ($LASTEXITCODE -ne 0) { throw "git $args failed in $dir" }; $out }

function Stop-Tree([int]$id) {
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$id" | ForEach-Object { Stop-Tree $_.ProcessId }
  Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
}
function Stop-Wrapper($script) {
  $found = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*$script*" -and $_.Name -like 'powershell*' }
  foreach ($p in $found) { Stop-Tree $p.ProcessId }
  return @($found).Count
}
function Busy {
  Push-Location $live
  $line = (npx tsx --env-file=.env scripts/naukri-busy.ts --all 2>$null | Select-String '^BUSY (\d+)').Matches
  Pop-Location
  if (-not $line) { throw 'Could not check for running applications (scripts/naukri-busy.ts)' }
  return [int]$line[0].Groups[1].Value
}

# 1. Checks, before anything stops.
foreach ($need in $live, $worker, $siteLink, $workerLink) { if (-not (Test-Path $need)) { throw "Missing: $need" } }
Git-In $live fetch -q origin | Out-Null
$main = (Git-In $live rev-parse origin/main).Trim()
foreach ($dir in $live, $worker) {
  if (Git-In $dir status --porcelain --untracked-files=no) { throw "$dir has uncommitted changes. Work never happens in a live folder: land it on main first." }
}
Push-Location $tools
foreach ($pair in @(@("$live\.env", 'web'), @("$worker\.env", 'worker'))) {
  $res = npx tsx scripts/env-check.ts $pair[0] $pair[1] 2>&1
  if ($LASTEXITCODE -ne 0) { Pop-Location; throw "$($pair[0]): $res" }
  Say $res
}
Pop-Location

$oldSite = (Git-In $live rev-parse HEAD).Trim()
$oldWorker = (Git-In $worker rev-parse HEAD).Trim()
$sitePending = $oldSite -ne $main
$workerPending = $oldWorker -ne $main
if (-not $sitePending -and -not $workerPending) { Say "Website and worker already run $($main.Substring(0,7))." }

if ($sitePending -or $workerPending) {
  for ($i = 0; ($n = Busy) -gt 0; $i++) {
    if ($i -ge 30) { throw "$n application(s) still running after 15 minutes; try again later." }
    Say "$n application(s) running; waiting for them to finish"
    Start-Sleep -Seconds 30
  }

  # 2. Both folders to main, then stop both (the shortcuts' scripts would restart a killed process on old files).
  Git-In $live checkout -q --detach $main | Out-Null
  Git-In $worker checkout -q --detach $main | Out-Null
  Say ("stopped the website ({0}) and the worker ({1})" -f (Stop-Wrapper 'start-website.ps1'), (Stop-Wrapper 'start-apply-worker.ps1'))
  Get-NetTCPConnection -LocalPort 8799 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Tree $_.OwningProcess }
  Start-Sleep -Seconds 2

  # 3. Packages, Prisma client and migrations, only when they changed (both are stopped, so nothing holds the files).
  $changed = Git-In $live diff --name-only $oldSite $main
  Push-Location $live
  $ErrorActionPreference = 'Continue'
  if ($changed -contains 'package-lock.json') { Say 'package-lock changed: npm ci'; npm ci; if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' } }
  if ($changed -contains 'prisma/schema.prisma') { Say 'schema changed: prisma generate'; npx prisma generate; if ($LASTEXITCODE -ne 0) { throw 'prisma generate failed' } }
  if ($changed | Where-Object { $_ -like 'prisma/migrations/*' }) { Say 'new migrations: prisma migrate deploy'; npx prisma migrate deploy; if ($LASTEXITCODE -ne 0) { throw 'migrate deploy failed' } }

  # 4. The worker first (it needs no build), then the website's build and start.
  Start-Process explorer.exe "`"$workerLink`""
  Say 'worker started again'
  if (Test-Path .next) { Remove-Item -Recurse -Force .next }
  Say 'building the website'
  npx next build
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path .next\BUILD_ID)) { Pop-Location; throw 'next build failed: the website is DOWN. Fix the build, then run npm run deploy again.' }
  $ErrorActionPreference = 'Stop'
  Pop-Location
  Start-Process explorer.exe "`"$siteLink`""

  # 5. Checks.
  $ok = $false
  for ($i = 0; $i -lt 24 -and -not $ok; $i++) {
    Start-Sleep -Seconds 5
    try { $ok = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 'http://127.0.0.1:8799/').StatusCode -eq 200 } catch {}
  }
  if (-not $ok) { throw 'The website did not answer on 8799 within 2 minutes; see C:\Users\USER\swipeapply-tasks\logs\website.err.log' }
  Say 'website answers on 8799'
}

# 6. The Naukri container: rebuilt from the worker's folder (now main) unless it already runs main.
if (-not $SkipContainer) {
  $image = (docker inspect wingman-naukri --format '{{.Config.Image}}' 2>$null)
  if ($image -eq "wingman-screen:main-$($main.Substring(0,7))") { Say "container already runs $image" }
  else {
    Say "container runs $image; rebuilding (about 15 minutes)"
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $worker 'scripts\naukri-container.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'The container rebuild failed; the old container keeps running unless the log says otherwise.' }
  }
}

Say "live: website and worker on $($main.Substring(0,7)). npm run branches shows all three."
