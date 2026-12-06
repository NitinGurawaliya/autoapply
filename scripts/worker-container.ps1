# The single apply worker (owner, 2 Dec: "all the ATS boards and the Naukri adapter in a single image ... easy to manage
# a single apply worker"). The same screen image as the Naukri container (Dockerfile.worker --target screen: every
# adapter, the stealthy Chrome, Xvfb), run WITHOUT --only=sources, so one container takes every board's applies, Naukri
# and Hirist sign-ins and applies, the shared readers and the reaper. It replaces both the laptop's `npm run worker:prod`
# and `wingman-naukri`; never run either beside it (they would split the queue and fight over port 8787).
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\worker-container.ps1            (build and replace)
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\worker-container.ps1 -NoBuild   (replace, same image)
# Its env file lives outside the repo (secrets): C:\Users\USER\swipeapply-tasks\allinone.env = the Naukri container's
# env plus ACCOUNTS_KEY (employer accounts) and the ingest switches off (GitHub Actions ingests). Browser profiles go to
# the named volume swipeapply-data (/data), so they survive a replace. The same command runs on a VPS.
# It refuses while any apply or sign-in is running: replacing the container would kill it.
param(
  [string]$Source = 'C:\Users\USER\Desktop\projects\autoapply-worker',
  [string]$EnvFile = 'C:\Users\USER\swipeapply-tasks\allinone.env',
  [string]$KeyFile = 'C:\Users\USER\Desktop\projects\autoapply-main\.secrets\vertex-sa.json',
  [string]$Name = 'wingman-apply',
  [string]$Replaces = 'wingman-naukri',
  [switch]$NoBuild
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path $EnvFile)) { throw "No env file at $EnvFile" }
if (-not (Test-Path $KeyFile)) { throw "No Vertex key at $KeyFile" }
$envText = Get-Content $EnvFile -Raw
foreach ($need in 'LLM_PROVIDER=vertex', 'VERTEX_SA_FILE=/secrets/vertex-sa.json', 'SOURCE_STREAM_SECRET=', 'SIGNED_IN_PROXY_URL=', 'BROWSER_STATE_KEY=', 'ACCOUNTS_KEY=', 'INGEST_MODE=off') {
  if ($envText -notmatch [regex]::Escape($need)) { throw "$EnvFile has no $need" }
}

# Any run now, on any board, or a sign-in being made.
$ErrorActionPreference = 'Continue'  # native commands below write progress to stderr; each checks $LASTEXITCODE
Push-Location (Split-Path -Parent $PSScriptRoot)
$busy = (npx tsx scripts/naukri-busy.ts --all 2>$null | Select-String '^BUSY (\d+)').Matches
Pop-Location
if (-not $busy) { throw 'Could not check for live runs (scripts/naukri-busy.ts --all)' }
if ([int]$busy[0].Groups[1].Value -gt 0) { throw "An apply or a sign-in is in progress; try again in a few minutes." }

$sha = (git -C $Source rev-parse --short HEAD).Trim()
$image = "wingman-screen:main-$sha"
if (-not $NoBuild) {
  if (git -C $Source status --porcelain --untracked-files=no) { throw "$Source has uncommitted changes; build from a clean main" }
  Write-Host "Building $image from $Source"
  docker build -f (Join-Path $Source 'Dockerfile.worker') --target screen -t $image $Source
  if ($LASTEXITCODE -ne 0) { throw 'docker build failed' }
} else {
  $image = docker inspect $Name --format '{{.Config.Image}}' 2>$null
  if (-not $image) { $image = docker inspect $Replaces --format '{{.Config.Image}}' }
}

# The old names (before the rename to Wingman, 6 Dec) go too, so nothing else holds the queue or port 8787.
foreach ($old in $Name, $Replaces, 'swipeapply-apply', 'swipeapply-naukri') { docker rm -f $old 2>$null | Out-Null }
# 2 GB of shared memory: up to three application windows plus a Naukri window and the shared reader at once.
docker run -d --init --name $Name --restart unless-stopped `
  --security-opt seccomp=unconfined --shm-size=2g -p 8787:8787 `
  --env-file $EnvFile -v "${KeyFile}:/secrets/vertex-sa.json:ro" -v swipeapply-data:/data `
  $image
if ($LASTEXITCODE -ne 0) { throw 'docker run failed' }
Write-Host "Started $Name on $image. Its first lines:"
Start-Sleep -Seconds 25
docker logs $Name 2>&1 | Select-String -Pattern 'screen:|relay:|reader:|worker' | Select-Object -First 8
