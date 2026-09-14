param([switch]$Offline)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$isolated = Join-Path $repoRoot '.runtime\chan-rust'
$previousPath = $env:PATH
$previousCargo = $env:CARGO_HOME
$previousRustup = $env:RUSTUP_HOME
try {
    if (Test-Path -LiteralPath (Join-Path $isolated 'cargo\bin\cargo.exe')) {
        $env:CARGO_HOME = Join-Path $isolated 'cargo'
        $env:RUSTUP_HOME = Join-Path $isolated 'rustup'
        $env:PATH = (Join-Path $isolated 'cargo\bin') + ';' + $env:PATH
    }
    $cargo = (Get-Command cargo -ErrorAction Stop).Source
    $manifest = Join-Path $repoRoot 'integrations\chanlun-engine\Cargo.toml'
    $arguments = @('build', '--release', '--locked', '--manifest-path', $manifest)
    if ($Offline) { $arguments += '--offline' }
    & $cargo @arguments
    if ($LASTEXITCODE -ne 0) { throw 'Chan engine build failed.' }
    $binary = Join-Path $repoRoot 'integrations\chanlun-engine\target\release\deeppulse-chan-engine.exe'
    $outputDirectory = Join-Path $repoRoot 'bin'
    New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
    Copy-Item -LiteralPath $binary -Destination (Join-Path $outputDirectory 'deeppulse-chan-engine.exe') -Force
    Get-FileHash -LiteralPath (Join-Path $outputDirectory 'deeppulse-chan-engine.exe') -Algorithm SHA256
}
finally {
    $env:PATH = $previousPath
    $env:CARGO_HOME = $previousCargo
    $env:RUSTUP_HOME = $previousRustup
}
