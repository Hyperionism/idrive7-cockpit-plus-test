# SPDX-License-Identifier: GPL-3.0-only
# One-click version sync, WSL2 stub build, test & release script for Hyperionism/idrive7-cockpit-plus-test.
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -AppVer 0.9.39 -Message "v0.9.39: ..."
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -AppVer 0.9.39 -CompanionVer 1.2.6 -WocVer 2.9.12
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -SkipBuild -SkipTests
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -PushOnly
#   powershell -ExecutionPolicy Bypass -File scripts/publish-test.ps1 -DryRun

param(
    [string]$AppVer = "",
    [string]$CompanionVer = "",
    [string]$WocVer = "",
    [string]$CrVer = "",
    [string]$Message = "",
    [switch]$SkipBuild,
    [switch]$SkipTests,
    [switch]$PushOnly,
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

function Convert-ToWslPath([string]$WinPath) {
    if ($WinPath -match '^([A-Za-z]):\\(.*)$') {
        return "/mnt/" + $Matches[1].ToLower() + "/" + ($Matches[2] -replace '\\', '/')
    }
    throw "Cannot convert Windows path to WSL path: $WinPath"
}

function Replace-RegexInFile([string]$RelPath, [string]$Pattern, [string]$Replacement, [string]$Label) {
    $p = Join-Path $RepoRoot $RelPath
    if (-not (Test-Path $p)) { return $false }
    $raw = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
    $updated = [regex]::Replace($raw, $Pattern, $Replacement)
    if ($updated -ne $raw) {
        Write-Utf8Lf $p $updated
        Write-Host "  synced $RelPath ($Label)" -ForegroundColor DarkCyan
        return $true
    }
    return $false
}

# 1. Safety guard: refuse to push anywhere except the test repository
$originUrl = (git remote get-url origin).Trim()
if ($originUrl -notmatch "idrive7-cockpit-plus-test(\.git)?$") {
    Write-Error "SAFETY ABORT: origin '$originUrl' is NOT idrive7-cockpit-plus-test!"
    exit 1
}

# 2. Read source-of-truth versions & optionally bump, then always align downstream files
$appJsonPath = Join-Path $RepoRoot "apps\id7_cockpit_plus\app.json"
$compJsonPath = Join-Path $RepoRoot "tools\cockpit-fullview\component.json"
$patchJsPath = Join-Path $RepoRoot "native\fullview-patch.js"

$curAppVer = [string](Get-Content -Raw -Encoding UTF8 $appJsonPath | ConvertFrom-Json).version
$curCompVer = [string](Get-Content -Raw -Encoding UTF8 $compJsonPath | ConvertFrom-Json).version
$patchRaw = [System.IO.File]::ReadAllText($patchJsPath, [System.Text.Encoding]::UTF8)
$curWocVer = if ($patchRaw -match "wazeOnClusterVersion:\s*'([^']+)'") { $Matches[1] } else { "" }
$curCrVer = if ($patchRaw -match "clusterRenderVersion:\s*'([^']+)'") { $Matches[1] } else { "" }

if (-not $PushOnly) {
    if ($AppVer -and $AppVer -ne $curAppVer) {
        $oldAppVer = $curAppVer
        Write-Host "==> Bumping id7_cockpit_plus: $oldAppVer -> $AppVer" -ForegroundColor Cyan
        $null = Replace-RegexInFile "apps\id7_cockpit_plus\app.json" '(?s)\A(\{\s*"id"\s*:\s*"id7_cockpit_plus".*?"version"\s*:\s*")[^"]+(")' ('${1}' + $AppVer + '${2}') "app version -> $AppVer"
        $null = Replace-RegexInFile "README.md" ('(?<=^|[^0-9A-Za-z])v' + [regex]::Escape($oldAppVer) + '(?![0-9])') ('v' + $AppVer) "prose v$oldAppVer -> v$AppVer"
        $curAppVer = $AppVer
    }
    if ($CompanionVer -and $CompanionVer -ne $curCompVer) {
        Write-Host "==> Bumping cockpit-fullview: $curCompVer -> $CompanionVer" -ForegroundColor Cyan
        $null = Replace-RegexInFile "tools\cockpit-fullview\component.json" '(?s)\A(\{.*?"version"\s*:\s*")[^"]+(")' ('${1}' + $CompanionVer + '${2}') "component version -> $CompanionVer"
        $curCompVer = $CompanionVer
    }
    if ($WocVer -and $WocVer -ne $curWocVer) {
        Write-Host "==> Bumping waze-on-cluster: $curWocVer -> $WocVer" -ForegroundColor Cyan
        $null = Replace-RegexInFile "native\fullview-patch.js" '(wazeOnClusterVersion:\s*'')[^'']+('')' ('${1}' + $WocVer + '${2}') "wazeOnClusterVersion -> $WocVer"
        $curWocVer = $WocVer
    }
    if ($CrVer -and $CrVer -ne $curCrVer) {
        Write-Host "==> Bumping cluster-render: $curCrVer -> $CrVer" -ForegroundColor Cyan
        $null = Replace-RegexInFile "native\fullview-patch.js" '(clusterRenderVersion:\s*'')[^'']+('')' ('${1}' + $CrVer + '${2}') "clusterRenderVersion -> $CrVer"
        $curCrVer = $CrVer
    }

    # Always align downstream manifests & README tables with source-of-truth versions
    $null = Replace-RegexInFile "package.json" '(?m)^(\s*"version"\s*:\s*")[^"]+(")' ('${1}' + $curAppVer + '${2}') "version -> $curAppVer"
    $null = Replace-RegexInFile "apps\id7_cockpit_plus\app.json" '("cockpit-fullview"\s*:\s*")[^"]+(")' ('${1}' + $curCompVer + '${2}') "requires.cockpit-fullview -> $curCompVer"
    if ($curWocVer) {
        $null = Replace-RegexInFile "apps\id7_cockpit_plus\app.json" '("waze-on-cluster"\s*:\s*")[^"]+(")' ('${1}' + $curWocVer + '${2}') "requires.waze-on-cluster -> $curWocVer"
    }
    if ($curCrVer) {
        $null = Replace-RegexInFile "apps\id7_cockpit_plus\app.json" '("cluster-render"\s*:\s*")[^"]+(")' ('${1}' + $curCrVer + '${2}') "requires.cluster-render -> $curCrVer"
    }

    $null = Replace-RegexInFile "mgu-repo.json" '(?s)("id"\s*:\s*"cockpit-fullview".*?"version"\s*:\s*")[^"]+(")' ('${1}' + $curCompVer + '${2}') "cockpit-fullview.version -> $curCompVer"
    $null = Replace-RegexInFile "mgu-repo.json" '(?s)("id"\s*:\s*"id7_cockpit_plus".*?"version"\s*:\s*")[^"]+(")' ('${1}' + $curAppVer + '${2}') "id7_cockpit_plus.version -> $curAppVer"
    $null = Replace-RegexInFile "mgu-repo.json" '("cockpit-fullview"\s*:\s*")[^"]+(")' ('${1}' + $curCompVer + '${2}') "requires.cockpit-fullview -> $curCompVer"
    if ($curWocVer) {
        $null = Replace-RegexInFile "mgu-repo.json" '("waze-on-cluster"\s*:\s*")[^"]+(")' ('${1}' + $curWocVer + '${2}') "requires.waze-on-cluster -> $curWocVer"
    }
    if ($curCrVer) {
        $null = Replace-RegexInFile "mgu-repo.json" '("cluster-render"\s*:\s*")[^"]+(")' ('${1}' + $curCrVer + '${2}') "requires.cluster-render -> $curCrVer"
    }

    $readmeTableSync = @(
        @{ id = "id7_cockpit_plus"; ver = $curAppVer },
        @{ id = "cockpit-fullview"; ver = $curCompVer },
        @{ id = "waze-on-cluster"; ver = $curWocVer },
        @{ id = "cluster-render"; ver = $curCrVer }
    )
    foreach ($entry in $readmeTableSync) {
        if (-not $entry.ver) { continue }
        $pat = '(\|\s*\*\*`' + [regex]::Escape($entry.id) + '`\*\*\s*\|\s*[^|]+\|\s*`)[^`]+(`\s*\|)'
        $null = Replace-RegexInFile "README.md" $pat ('${1}' + $entry.ver + '${2}') "$($entry.id) table -> $($entry.ver)"
    }
    if ($curCrVer) {
        $null = Replace-RegexInFile "README.md" '(cluster-render\s+)\d+\.\d+\.\d+' ('${1}' + $curCrVer) "cluster-render prose -> $curCrVer"
    }
    if ($curWocVer) {
        $null = Replace-RegexInFile "README.md" '(waze-on-cluster\s+)\d+\.\d+\.\d+' ('${1}' + $curWocVer) "waze-on-cluster prose -> $curWocVer"
    }
}

$tag = "v$curAppVer"
Write-Host "==> Target repo: $originUrl" -ForegroundColor Cyan
Write-Host "==> Target tag : $tag (companion=$curCompVer, woc=$curWocVer, cr=$curCrVer)" -ForegroundColor Cyan

# Check if HEAD is already clean, tagged with $tag, and verified by a previous full test run
$headSha = (git rev-parse HEAD).Trim()
$dirty = git status --porcelain
$tagSha = ""
$tagVerify = git rev-parse -q --verify "refs/tags/$tag^{commit}" 2>$null
if ($LASTEXITCODE -eq 0 -and $tagVerify) { $tagSha = $tagVerify.Trim() }
$stampFile = Join-Path $RepoRoot ".git\.last-tested-head"
$alreadyTestedHead = (-not $dirty) -and ($tagSha -eq $headSha) -and (Test-Path $stampFile) -and (((Get-Content -Raw $stampFile).Trim()) -eq $headSha)

if ($PushOnly) {
    Write-Host "==> [PushOnly] Skipping build, tests, and commit." -ForegroundColor Magenta
} elseif ($alreadyTestedHead -and (-not $DryRun)) {
    Write-Host "==> HEAD $($headSha.Substring(0, 7)) is clean, tagged $tag, and already verified; skipping build & tests." -ForegroundColor Green
} else {
    # 3. Rebuild stub package via WSL2 (+ C++ vision tests if native/cockpit-cid-vision changed)
    if (-not $SkipBuild) {
        $wslRoot = Convert-ToWslPath $RepoRoot
        $wslCmd = "cd '$wslRoot' && python3 vendor/cauliflowermossgrape-idrive7-apps/kit/tools/build.py --app-root . --stub-sdk id7_cockpit_plus"
        $visionDirty = git status --porcelain native/cockpit-cid-vision
        if ($visionDirty) {
            Write-Host "==> Rebuilding stub package & running C++ vision tests via WSL2 ..." -ForegroundColor Yellow
            $wslCmd += " && make -C native/cockpit-cid-vision test"
        } else {
            Write-Host "==> Rebuilding stub package via WSL2 ..." -ForegroundColor Yellow
        }
        wsl -e bash -lc $wslCmd
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }

    # 4. Run full local verification suites unless -SkipTests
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

    # 5. Stage & commit if working tree has pending changes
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

    # 6. Create or update annotated tag v<version> & record verified HEAD stamp
    $newHeadSha = (git rev-parse HEAD).Trim()
    Write-Host "==> Tagging $tag at $($newHeadSha.Substring(0, 7))" -ForegroundColor Yellow
    git tag -fa $tag -m $tag
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    if (-not $SkipTests) {
        Write-Utf8Lf $stampFile "$newHeadSha`n"
    }
}

if ($DryRun) {
    Write-Host "==> [DryRun] Stopping before push." -ForegroundColor Magenta
    git status --short
    exit 0
}

# 7. Configure proxy for git & gh and push main + tag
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

# 8. Show triggered GitHub Actions run (best-effort)
if (Get-Command gh -ErrorAction SilentlyContinue) {
    Start-Sleep -Seconds 3
    Write-Host "==> Recent GitHub Actions runs:" -ForegroundColor Cyan
    gh run list -R Hyperionism/idrive7-cockpit-plus-test --limit 2
}

Write-Host "==> Done! Pushed $tag to Hyperionism/idrive7-cockpit-plus-test." -ForegroundColor Green
