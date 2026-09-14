param(
    [string]$HarnessRoot,
    [string]$HarnessHome,
    [string]$InstalledRoot,
    [string]$DesktopOutput,
    [switch]$VerifyOnly,
    [switch]$SkipHarnessBuild,
    [switch]$SkipDesktopBuild
)

$ErrorActionPreference = 'Stop'

$repoRoot = [IO.Path]::GetFullPath((Split-Path $PSScriptRoot -Parent))
$workspaceRoot = [IO.Path]::GetFullPath((Join-Path $repoRoot '..\..'))
if ([string]::IsNullOrWhiteSpace($HarnessRoot)) {
    $HarnessRoot = Join-Path $workspaceRoot 'deepseek-harness'
}
if ([string]::IsNullOrWhiteSpace($InstalledRoot)) {
    $installedFolderName = 'deepseek' + [char]0x8EAB + [char]0x4F53
    $InstalledRoot = Join-Path ([Environment]::GetFolderPath('Desktop')) $installedFolderName
}
if ([string]::IsNullOrWhiteSpace($DesktopOutput)) {
    $DesktopOutput = Join-Path $workspaceRoot 'outputs\DeepSeekHarnessDesktop'
}
$HarnessRoot = [IO.Path]::GetFullPath($HarnessRoot)
$InstalledRoot = [IO.Path]::GetFullPath($InstalledRoot)
$DesktopOutput = [IO.Path]::GetFullPath($DesktopOutput)
if ([string]::IsNullOrWhiteSpace($HarnessHome)) {
    $HarnessHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path ([Environment]::GetFolderPath('UserProfile')) '.dsh' }
}
$HarnessHome = [IO.Path]::GetFullPath($HarnessHome)

$manifest = Get-Content -LiteralPath (Join-Path $repoRoot 'deeppulse.manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Invalid version in deeppulse.manifest.json: $version"
}
if (-not (Test-Path -LiteralPath (Join-Path $HarnessRoot 'apps\web\package.json'))) {
    throw "Invalid DeepSeek Harness path: $HarnessRoot"
}

$methodologyFile = -join @([char]0x60C5, [char]0x7EEA, [char]0x5468, [char]0x671F, [char]0x65B9, [char]0x6CD5, [char]0x8BBA) + '.md'
$runtimeFiles = @(
    'server.py',
    'emotion.py',
    'event_impact.py',
    'attention_triage.py',
    'observation_rules.py',
    'research_hypothesis.py',
    'research_memory.py',
    'research_workflow.py',
    'technical_indicators.py',
    'research_watch.py',
    'ai_research_duty.py',
    'ai_provider.py',
    'ai_service_management.py',
    'research_suggestions.py',
    'akshare_research.py',
    'hypothesis_evidence.py',
    'tdx_local.py',
    'qmt_signal.py',
    'chan_engine.py',
    'chan_author_markers.py',
    'chan_explanation.py',
    'chan_chain_evidence.py',
    'bin\deeppulse-chan-engine.exe',
    'scripts\build-chan-engine.ps1',
    'scripts\verify-chan-explain-live.mjs',
    'integrations\chanlun-engine\Cargo.toml',
    'integrations\chanlun-engine\Cargo.lock',
    'integrations\chanlun-engine\src\main.rs',
    'vendor\chanlun-engine\LICENSE',
    'vendor\chanlun-engine\README.md',
    'vendor\chanlun-engine\UPSTREAM.md',
    'vendor\chanlun-engine\log-licenses\LICENSE-MIT',
    'vendor\chanlun-engine\log-licenses\LICENSE-APACHE',
    'vendor\chanlun-engine\chanlun\Cargo.toml',
    'vendor\chanlun-engine\chanlun\Cargo.lock',
    'vendor\chanlun-engine\chanlun\src\lib.rs',
    'vendor\chanlun-engine\chanlun\src\guidao.rs',
    'vendor\chanlun-engine\chanlun\src\zhongshu.rs',
    'vendor\chanlun-engine\chanlun\tests\compare_output.rs',
    'deeppulse.manifest.json',
    'README.md',
    'README-zh.txt',
    'PRODUCT_ROADMAP.md',
    'PRODUCT_REBUILD_STATUS.md',
    'docs\CHAN_SYSTEM.md',
    'docs\CHAN_AI_2.5.7.md',
    'docs\CHAN_HARNESS_2.5.8.md',
    'docs\CHAN_CENTERS_2.5.9.md',
    'docs\CHAN_TRADE_2.5.10.md',
    'docs\CHAN_SKILL_2.5.11.md',
    'docs\CHAN_DATA_2.5.12.md',
    'docs\CHAN_DAY_2.5.13.md',
    'docs\CHAN_DAY_2.5.14.md',
    'docs\CHAN_RECURSION_REVIEW.md',
    'docs\TDX_LOCAL_RECOVERY_2026-09-14.md',
    'docs\CHAN_CENTER_RULES.md',
    'docs\CHAN_SEGMENT_RULES.md',
    'docs\CHAN_READING_AUDIT.md',
    'docs\CHAN_ENGINE_ADAPTER.md',
    $methodologyFile,
    'LICENSE',
    'SECURITY.md',
    'CONTRIBUTING.md',
    'start-deeppulse.bat'
)
$harnessOverlaySource = Join-Path $repoRoot 'integrations\deepseek-harness\app\DeepPulseOverlay.tsx'
$harnessOverlayTarget = Join-Path $HarnessRoot 'packages\client\web\src\DeepPulseOverlay.tsx'
$harnessTestSource = Join-Path $repoRoot 'integrations\deepseek-harness\app\tests\deeppulse-overlay.client.spec.tsx'
$harnessTestTarget = Join-Path $HarnessRoot 'packages\client\web\tests\deeppulse-overlay.client.spec.tsx'
$harnessWebTarget = Join-Path $HarnessRoot 'apps\web\public\deeppulse'
$installedWebTarget = Join-Path $InstalledRoot 'web'
$portableRuntime = Join-Path $DesktopOutput 'DeepPulse'
$chanIntegrationRoot = Join-Path $repoRoot 'integrations\deepseek-harness'
$chanMapping = Get-Content -LiteralPath (Join-Path $chanIntegrationRoot 'chan-harness-files.json') -Raw -Encoding UTF8 | ConvertFrom-Json

function Resolve-Child([string]$Root, [string]$Relative) {
    $resolved = [IO.Path]::GetFullPath((Join-Path $Root $Relative))
    if ([IO.Path]::IsPathRooted($Relative) -or -not $resolved.StartsWith($Root.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Synchronization target escapes its root: $Relative"
    }
    return $resolved
}
$chanCopies = @($chanMapping.harnessFiles | ForEach-Object {
    [pscustomobject]@{ Source = (Resolve-Child $chanIntegrationRoot $_.source); Target = (Resolve-Child $HarnessRoot $_.target) }
})
$chanPresetSource = Resolve-Child $chanIntegrationRoot $chanMapping.preset.sourceDirectory
$chanPresetTarget = Resolve-Child $HarnessHome $chanMapping.preset.targetRelativeToDshHome

function Copy-One([string]$Source, [string]$Destination) {
    # Identical content needs no write, including a running desktop executable.
    # Different content still fails on a locked target; never kill user sessions.
    if (Test-Path -LiteralPath $Destination -PathType Leaf) {
        $sourceHash = (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
        $destinationHash = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash
        if ($sourceHash -eq $destinationHash) { return }
    }
    $parent = Split-Path $Destination -Parent
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
    Copy-Item -LiteralPath $Source -Destination $Destination -Force
}

function Copy-Tree([string]$SourceRoot, [string]$DestinationRoot) {
    foreach ($file in Get-ChildItem -LiteralPath $SourceRoot -Recurse -File) {
        $relative = $file.FullName.Substring($SourceRoot.Length).TrimStart('\')
        Copy-One $file.FullName (Join-Path $DestinationRoot $relative)
    }
}

function Assert-Same([string]$Source, [string]$Destination) {
    if (-not (Test-Path -LiteralPath $Destination)) {
        throw "Missing synchronized file: $Destination"
    }
    $sourceHash = (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
    $destinationHash = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash
    if ($sourceHash -ne $destinationHash) {
        throw "Synchronized file mismatch: $Destination"
    }
}

function Assert-Tree([string]$SourceRoot, [string]$DestinationRoot) {
    foreach ($file in Get-ChildItem -LiteralPath $SourceRoot -Recurse -File) {
        $relative = $file.FullName.Substring($SourceRoot.Length).TrimStart('\')
        Assert-Same $file.FullName (Join-Path $DestinationRoot $relative)
    }
}

function Assert-DesktopStopped([string]$OutputRoot) {
    $target = [IO.Path]::GetFullPath((Join-Path $OutputRoot 'DeepSeekHarnessDesktop.exe'))
    # CIM's executable path identifies the target even when name-based Get-Process omits it.
    $candidates = @(Get-CimInstance Win32_Process -Filter "Name = 'DeepSeekHarnessDesktop.exe'" -ErrorAction Stop)
    foreach ($candidate in $candidates) {
        if ([string]::IsNullOrWhiteSpace([string]$candidate.ExecutablePath)) {
            throw "Cannot verify desktop process $($candidate.ProcessId); synchronization has not been authorized to replace a running App."
        }
        if ([string]::Equals([IO.Path]::GetFullPath($candidate.ExecutablePath), $target, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Close DeepPulse desktop App first (PID $($candidate.ProcessId)). No process will be stopped automatically."
        }
    }
}

if (-not $VerifyOnly) {
    if (-not $SkipDesktopBuild) { Assert-DesktopStopped $DesktopOutput }
    # Compile from pinned source, never distribute the upstream terminal DLLs.
    & (Join-Path $repoRoot 'scripts\build-chan-engine.ps1') | Out-Host
    New-Item -ItemType Directory -Path $InstalledRoot -Force | Out-Null
    New-Item -ItemType Directory -Path $DesktopOutput -Force | Out-Null

    foreach ($relative in $runtimeFiles) {
        $source = Join-Path $repoRoot $relative
        Copy-One $source (Join-Path $InstalledRoot $relative)
        Copy-One $source (Join-Path $portableRuntime $relative)
    }
    Copy-Tree (Join-Path $repoRoot 'web') $installedWebTarget
    Copy-Tree (Join-Path $repoRoot 'web') (Join-Path $portableRuntime 'web')
    Copy-Tree (Join-Path $repoRoot 'web') $harnessWebTarget
    Copy-Tree (Join-Path $repoRoot 'hardware') (Join-Path $InstalledRoot 'hardware')
    Copy-Tree (Join-Path $repoRoot 'hardware') (Join-Path $portableRuntime 'hardware')
    Copy-Tree (Join-Path $repoRoot 'integrations\qmt') (Join-Path $InstalledRoot 'integrations\qmt')
    Copy-Tree (Join-Path $repoRoot 'integrations\qmt') (Join-Path $portableRuntime 'integrations\qmt')
    Copy-One $harnessOverlaySource $harnessOverlayTarget
    Copy-One $harnessTestSource $harnessTestTarget
    foreach ($copy in $chanCopies) { Copy-One $copy.Source $copy.Target }
    Copy-Tree $chanPresetSource $chanPresetTarget
    Copy-Tree $chanIntegrationRoot (Join-Path $InstalledRoot 'integrations\deepseek-harness')
    Copy-Tree $chanIntegrationRoot (Join-Path $portableRuntime 'integrations\deepseek-harness')

    if (-not $SkipHarnessBuild) {
        $pnpm = Get-ChildItem -LiteralPath (Join-Path $workspaceRoot 'work\runtime') -Recurse -Filter 'pnpm.cmd' -File |
            Where-Object { $_.FullName -match 'node-v[^\\]+-win-x64\\pnpm\.cmd$' } |
            Sort-Object FullName -Descending |
            Select-Object -First 1 -ExpandProperty FullName
        if (-not $pnpm) {
            throw 'Portable pnpm.cmd was not found.'
        }
        $runtimeBin = Split-Path $pnpm -Parent
        $corepack = Join-Path $runtimeBin 'corepack.cmd'
        $packageManager = [string](Get-Content -LiteralPath (Join-Path $HarnessRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).packageManager
        if (-not (Test-Path -LiteralPath $corepack) -or $packageManager -notmatch '^pnpm@\d+\.\d+\.\d+$') {
            throw 'Compatible Corepack or packageManager metadata was not found.'
        }
        $previousPath = $env:PATH
        try {
            $env:PATH = "$runtimeBin$([IO.Path]::PathSeparator)$previousPath"
            & $corepack $packageManager --dir $HarnessRoot run build:lib:client
            if ($LASTEXITCODE -ne 0) { throw 'Harness client build failed.' }
            & $corepack $packageManager --dir $HarnessRoot run build:web
            if ($LASTEXITCODE -ne 0) { throw 'Harness web build failed.' }
        }
        finally {
            $env:PATH = $previousPath
        }
    }

    if (-not $SkipDesktopBuild) {
        $publishDirectory = Join-Path $repoRoot 'out\desktop-publish'
        dotnet publish (Join-Path $repoRoot 'desktop\DeepSeekHarnessDesktop.csproj') `
            -c Release -r win-x64 --self-contained true `
            -p:PublishSingleFile=true -o $publishDirectory
        if ($LASTEXITCODE -ne 0) { throw 'Desktop app build failed.' }
        Assert-DesktopStopped $DesktopOutput
        Copy-One (Join-Path $publishDirectory 'DeepSeekHarnessDesktop.exe') `
            (Join-Path $DesktopOutput 'DeepSeekHarnessDesktop.exe')
    }
    Copy-One (Join-Path $repoRoot 'desktop\README-zh.txt') (Join-Path $DesktopOutput 'README-zh.txt')
}

foreach ($relative in $runtimeFiles) {
    $source = Join-Path $repoRoot $relative
    Assert-Same $source (Join-Path $InstalledRoot $relative)
    Assert-Same $source (Join-Path $portableRuntime $relative)
}
Assert-Tree (Join-Path $repoRoot 'web') $installedWebTarget
Assert-Tree (Join-Path $repoRoot 'web') (Join-Path $portableRuntime 'web')
Assert-Tree (Join-Path $repoRoot 'web') $harnessWebTarget
Assert-Tree (Join-Path $repoRoot 'hardware') (Join-Path $InstalledRoot 'hardware')
Assert-Tree (Join-Path $repoRoot 'hardware') (Join-Path $portableRuntime 'hardware')
Assert-Tree (Join-Path $repoRoot 'integrations\qmt') (Join-Path $InstalledRoot 'integrations\qmt')
Assert-Tree (Join-Path $repoRoot 'integrations\qmt') (Join-Path $portableRuntime 'integrations\qmt')
Assert-Same $harnessOverlaySource $harnessOverlayTarget
Assert-Same $harnessTestSource $harnessTestTarget
foreach ($copy in $chanCopies) { Assert-Same $copy.Source $copy.Target }
Assert-Tree $chanPresetSource $chanPresetTarget
Assert-Tree $chanIntegrationRoot (Join-Path $InstalledRoot 'integrations\deepseek-harness')
Assert-Tree $chanIntegrationRoot (Join-Path $portableRuntime 'integrations\deepseek-harness')

if (-not $SkipHarnessBuild) {
    Assert-Tree (Join-Path $repoRoot 'web') (Join-Path $HarnessRoot 'apps\web\dist\deeppulse')
}
if (-not $SkipDesktopBuild -and -not (Test-Path -LiteralPath (Join-Path $DesktopOutput 'DeepSeekHarnessDesktop.exe'))) {
    throw 'Desktop app artifact is missing.'
}
if (-not $SkipDesktopBuild) {
    $desktopExecutable = Join-Path $DesktopOutput 'DeepSeekHarnessDesktop.exe'
    $artifactVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($desktopExecutable).ProductVersion
    if ($artifactVersion -notmatch ('^' + [regex]::Escape($version) + '(\+|$)')) {
        throw "Desktop app version mismatch: expected $version, found $artifactVersion"
    }
    $publishedExecutable = Join-Path $repoRoot 'out\desktop-publish\DeepSeekHarnessDesktop.exe'
    if (Test-Path -LiteralPath $publishedExecutable) { Assert-Same $publishedExecutable $desktopExecutable }
}

$report = [ordered]@{
    ok = $true
    version = $version
    syncedAt = [DateTimeOffset]::Now.ToString('o')
    source = $repoRoot
    harness = $HarnessRoot
    installed = $InstalledRoot
    desktopOutput = $DesktopOutput
    harnessHome = $HarnessHome
    harnessBuildChecked = -not [bool]$SkipHarnessBuild
    desktopBuildChecked = -not [bool]$SkipDesktopBuild
    surfaces = @('standalone', 'installed-runtime', 'harness-embedded', 'desktop-app')
}
if (-not $VerifyOnly) {
    $report | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $DesktopOutput 'sync-report.json') -Encoding UTF8
}
$report | ConvertTo-Json -Depth 4
