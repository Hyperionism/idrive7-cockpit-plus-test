# SPDX-License-Identifier: GPL-3.0-only
# One-click test release script for Hyperionism/idrive7-cockpit-plus-test.
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -Message "v0.9.36: ..."
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -SkipTests
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -DryRun

param(
    [string]$Message = "",
    [switch]$SkipTests,
    [switch]$DryRun,
    [string]$Proxy = "http://127.0.0.1:7897"
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

# 1. Safety guard: refuse to push anywhere except the test repository
$originUrl = (git remote get-url origin).Trim()
if ($originUrl -notmatch "idrive7-cockpit-plus-test(\.git)?$") {
    Write-Error "SAFETY ABORT: origin '$originUrl' is NOT idrive7-cockpit-plus-test!"
    exit 1
}

# 2. Read version from apps/id7_cockpit_plus/app.json
$appJsonPath = Join-Path $RepoRoot "apps\id7_cockpit_plus\app.json"
$appJson = Get-Content -Raw -Encoding UTF8 $appJsonPath | ConvertFrom-Json
$ver = [string]$appJson.version
if (-not $ver) {
    Write-Error "Could not read version from $appJsonPath"
    exit 1
}
$tag = "v$ver"
Write-Host "==> Target repo: $originUrl" -ForegroundColor Cyan
Write-Host "==> Target tag : $tag" -ForegroundColor Cyan

# 3. Run full local verification suites unless -SkipTests
if (-not $SkipTests) {
    Write-Host "==> Running test/run_tests.js ..." -ForegroundColor Yellow
    node test/run_tests.js
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "==> Running test/fullview_companion_test.js ..." -ForegroundColor Yellow
    node test/fullview_companion_test.js
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# 4. Stage & commit if working tree has pending changes
$dirty = git status --porcelain
if ($dirty) {
    $commitMsg = if ($Message) { $Message } else { "Release $tag" }
    Write-Host "==> Committing pending changes: $commitMsg" -ForegroundColor Yellow
    git add -A
    git commit -m $commitMsg
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host "==> Working tree clean (HEAD = $(git rev-parse --short HEAD))" -ForegroundColor Green
}

# 5. Create or update annotated tag v<version>
Write-Host "==> Tagging $tag at $(git rev-parse --short HEAD)" -ForegroundColor Yellow
git tag -fa $tag -m $tag
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($DryRun) {
    Write-Host "==> [DryRun] Would push 'main' and tag '$tag' to origin." -ForegroundColor Magenta
    exit 0
}

# 6. Configure proxy for git & gh and push main + tag
if ($Proxy) {
    $env:HTTP_PROXY = $Proxy
    $env:HTTPS_PROXY = $Proxy
}

Write-Host "==> Pushing main to origin ..." -ForegroundColor Yellow
git push origin main
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Pushing tag $tag to origin ..." -ForegroundColor Yellow
git push -f origin $tag
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 7. Show triggered GitHub Actions run (best-effort)
if (Get-Command gh -ErrorAction SilentlyContinue) {
    Start-Sleep -Seconds 3
    Write-Host "==> Recent GitHub Actions runs:" -ForegroundColor Cyan
    gh run list -R Hyperionism/idrive7-cockpit-plus-test --limit 2
}

Write-Host "==> Done! Pushed $tag to Hyperionism/idrive7-cockpit-plus-test." -ForegroundColor Green
