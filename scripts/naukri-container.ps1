# K21 (docs/naukri/TASKS.md#k21, owner 2 Dec): the Naukri worker on the owner's laptop, from main. It builds the screen
# image (Dockerfile.worker --target screen) from a clean checkout of main and runs `wingman-naukri`: --only=sources
# (Naukri, Hirist and Foundit sign-ins, the shared readers, applies on the user's own account: apply-site, and
# apply-direct for Foundit with ENABLE_FOUNDIT=1 and ENABLE_FOUNDIT_APPLY=1), Xvfb, the relay on 8787.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\naukri-container.ps1            (build and replace)
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\naukri-container.ps1 -NoBuild   (replace, same image)
# Its env file lives outside the repo (secrets): C:\Users\USER\swipeapply-tasks\naukri.env. It must carry
# LLM_PROVIDER=vertex (OpenAI has no credits) and VERTEX_SA_FILE=/secrets/vertex-sa.json; the key is mounted read-only
# from -KeyFile. For phones (K22): SOURCE_STREAM_PUBLIC_URL=https://connect.<domain> and APP_URL=<the production app>,
# with the app's other addresses in SOURCE_STREAM_ORIGINS (its own domain, with and without www): the relay refuses the rest.
# Sessions are sealed in Postgres (lib/storage.ts), not in the container, so replacing it signs nobody out.
# It refuses while a Naukri or Hirist apply or a sign-in is running: replacing the container would kill it.
param(
  [string]$Source = 'C:\Users\USER\Desktop\projects\autoapply-worker',
  [string]$EnvFile = 'C:\Users\USER\swipeapply-tasks\naukri.env',
  [string]$KeyFile = 'C:\Users\USER\Desktop\projects\autoapply-main\.secrets\vertex-sa.json',
  [string]$Name = 'wingman-naukri',
  [switch]$NoBuild
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path $EnvFile)) { throw "No env file at $EnvFile" }
if (-not (Test-Path $KeyFile)) { throw "No Vertex key at $KeyFile" }
$envText = Get-Content $EnvFile -Raw
foreach ($need in 'LLM_PROVIDER=vertex', 'VERTEX_SA_FILE=/secrets/vertex-sa.json', 'SOURCE_STREAM_SECRET=', 'SIGNED_IN_PROXY_URL=') {
  if ($envText -notmatch [regex]::Escape($need)) { throw "$EnvFile has no $need" }
}

# A run in the container now: an application on a signed-in site in progress, or a sign-in being made.
$ErrorActionPreference = 'Continue'  # native commands below write progress to stderr; each checks $LASTEXITCODE
Push-Location (Split-Path -Parent $PSScriptRoot)
$busy = (npx tsx scripts/naukri-busy.ts 2>$null | Select-String '^BUSY (\d+)').Matches
Pop-Location
if (-not $busy) { throw 'Could not check for live Naukri runs (scripts/naukri-busy.ts)' }
if ([int]$busy[0].Groups[1].Value -gt 0) { throw "A Naukri/Hirist run or sign-in is in progress; try again in a few minutes." }

$sha = (git -C $Source rev-parse --short HEAD).Trim()
$image = "wingman-screen:main-$sha"
if (-not $NoBuild) {
  if (git -C $Source status --porcelain --untracked-files=no) { throw "$Source has uncommitted changes; build from a clean main" }
  Write-Host "Building $image from $Source"
  docker build -f (Join-Path $Source 'Dockerfile.worker') --target screen -t $image $Source
  if ($LASTEXITCODE -ne 0) { throw 'docker build failed' }
} else {
  $image = docker inspect $Name --format '{{.Config.Image}}'
}

# The container was swipeapply-naukri before the rename (6 Dec): remove it too, so two readers never run side by side.
foreach ($old in $Name, 'swipeapply-naukri') { docker rm -f $old 2>$null | Out-Null }
docker run -d --init --name $Name --restart unless-stopped `
  --security-opt seccomp=unconfined --shm-size=1g -p 8787:8787 `
  --env-file $EnvFile -v "${KeyFile}:/secrets/vertex-sa.json:ro" `
  $image node --import tsx src/worker/index.ts --only=sources
if ($LASTEXITCODE -ne 0) { throw 'docker run failed' }
Write-Host "Started $Name on $image. Its first lines:"
Start-Sleep -Seconds 20
docker logs $Name 2>&1 | Select-String -Pattern 'screen:|relay:|reader:|worker' | Select-Object -First 8
