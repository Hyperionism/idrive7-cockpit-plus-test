# SPDX-License-Identifier: GPL-3.0-only
# One-click version bump, test & release script for Hyperionism/idrive7-cockpit-plus-test.
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -AppVer 0.9.36 -Message "v0.9.36: ..."
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -AppVer 0.9.36 -CompanionVer 1.2.4 -WocVer 2.9.12
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -SkipTests
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -DryRun

param(
    [string]$AppVer = "",
    [string]$CompanionVer = "",
    [string]$WocVer = "",
    [string]$CrVer = "",
    [string]$Message = "",
    [switch]$SkipTests,
    [switch]$DryRun,
    [string]$Proxy = "http://127.0.0.1:7897"
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

function Write-Utf8Lf([string]$Path, [string]$Text) {
    $lf = $Text -replace "`r`n", "`n"
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $lf, $enc)
}

function Replace-InFiles([string[]]$RelPaths, [string]$OldVal, [string]$NewVal) {
    if (-not $OldVal -or -not $NewVal -or $OldVal -eq $NewVal) { return }
    foreach ($rel in $RelPaths) {
        $p = Join-Path $RepoRoot $rel
        if (-not (Test-Path $p)) { continue }
        $raw = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
        $updated = $raw.Replace($OldVal, $NewVal)
        if ($updated -ne $raw) {
            Write-Utf8Lf $p $updated
            Write-Host "  updated $rel ($OldVal -> $NewVal)" -ForegroundColor DarkCyan
        }
    }
}

# 1. Safety guard: refuse to push anywhere except the test repository
$originUrl = (git remote get-url origin).Trim()
if ($originUrl -notmatch "idrive7-cockpit-plus-test(\.git)?$") {
    Write-Error "SAFETY ABORT: origin '$originUrl' is NOT idrive7-cockpit-plus-test!"
    exit 1
}

# 2. Read current versions & optionally bump in-place
$appJsonPath = Join-Path $RepoRoot "apps\id7_cockpit_plus\app.json"
$compJsonPath = Join-Path $RepoRoot "tools\cockpit-fullview\component.json"
$patchJsPath = Join-Path $RepoRoot "native\fullview-patch.js"

$curAppVer = [string](Get-Content -Raw -Encoding UTF8 $appJsonPath | ConvertFrom-Json).version
$curCompVer = [string](Get-Content -Raw -Encoding UTF8 $compJsonPath | ConvertFrom-Json).version
$patchRaw = [System.IO.File]::ReadAllText($patchJsPath, [System.Text.Encoding]::UTF8)
$curWocVer = if ($patchRaw -match "wazeOnClusterVersion:\s*'([^']+)'") { $Matches[1] } else { "" }
$curCrVer = if ($patchRaw -match "clusterRenderVersion:\s*'([^']+)'") { $Matches[1] } else { "" }

if ($AppVer -and $AppVer -ne $curAppVer) {
    Write-Host "==> Bumping id7_cockpit_plus: $curAppVer -> $AppVer" -ForegroundColor Cyan
    Replace-InFiles @("apps\id7_cockpit_plus\app.json", "package.json", "mgu-repo.json", "README.md") $curAppVer $AppVer
    $curAppVer = $AppVer
}
if ($CompanionVer -and $CompanionVer -ne $curCompVer) {
    Write-Host "==> Bumping cockpit-fullview: $curCompVer -> $CompanionVer" -ForegroundColor Cyan
    Replace-InFiles @("tools\cockpit-fullview\component.json", "apps\id7_cockpit_plus\app.json", "mgu-repo.json", "README.md") $curCompVer $CompanionVer
    $curCompVer = $CompanionVer
}
if ($WocVer -and $WocVer -ne $curWocVer) {
    Write-Host "==> Bumping waze-on-cluster: $curWocVer -> $WocVer" -ForegroundColor Cyan
    Replace-InFiles @("native\fullview-patch.js", "apps\id7_cockpit_plus\app.json", "mgu-repo.json", "README.md") $curWocVer $WocVer
    $curWocVer = $WocVer
}
if ($CrVer -and $CrVer -ne $curCrVer) {
    Write-Host "==> Bumping cluster-render: $curCrVer -> $CrVer" -ForegroundColor Cyan
    Replace-InFiles @("native\fullview-patch.js", "apps\id7_cockpit_plus\app.json", "mgu-repo.json", "README.md") $curCrVer $CrVer
    $curCrVer = $CrVer
}

$tag = "v$curAppVer"
Write-Host "==> Target repo: $originUrl" -ForegroundColor Cyan
Write-Host "==> Target tag : $tag (companion=$curCompVer, woc=$curWocVer, cr=$curCrVer)" -ForegroundColor Cyan

# 3. Run full local verification suites unless -SkipTests
if (-not $SkipTests) {
    Write-Host "==> Running test/run_tests.js ..." -ForegroundColor Yellow
    node test/run_tests.js
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "==> Running test/fullview_companion_test.js ..." -ForegroundColor Yellow
    node test/fullview_companion_test.js
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($DryRun) {
    Write-Host "==> [DryRun] Stopping before commit/tag/push." -ForegroundColor Magenta
    git status --short
    exit 0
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
