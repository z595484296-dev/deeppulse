$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\scripts\sync-all.ps1'
$tokens = $null
$parseErrors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'Sync script parse error' }
$definition = $tree.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Assert-DesktopStopped' }, $true)
if (-not $definition) { throw 'Desktop preflight missing' }
. ([scriptblock]::Create($definition.Extent.Text))
$script:testRows = @()
$script:testFailure = $false
function Get-CimInstance {
    param($ClassName, $Filter, $ErrorAction)
    if ($ClassName -ne 'Win32_Process' -or $Filter -ne "Name = 'DeepSeekHarnessDesktop.exe'" -or $ErrorAction -ne 'Stop') { throw 'Unexpected discovery' }
    if ($script:testFailure) { throw 'Synthetic discovery failure' }
    $script:testRows
}
function Expect-Refusal([string]$Message) {
    $failure = $null
    try { Assert-DesktopStopped 'C:\acceptance\desktop' } catch { $failure = $_.Exception.Message }
    if (-not $failure -or $failure -notlike "*$Message*") { throw "Expected refusal: $Message; got $failure" }
}
Assert-DesktopStopped 'C:\acceptance\desktop'
$script:testRows = @([pscustomobject]@{ProcessId=123;ExecutablePath='C:\another-app\DeepSeekHarnessDesktop.exe'})
Assert-DesktopStopped 'C:\acceptance\desktop'
$script:testRows = @([pscustomobject]@{ProcessId=456;ExecutablePath='c:\ACCEPTANCE\desktop\DeepSeekHarnessDesktop.exe'})
Expect-Refusal 'PID 456'
$script:testRows = @([pscustomobject]@{ProcessId=789;ExecutablePath=$null})
Expect-Refusal 'Cannot verify'
$script:testRows = @()
$script:testFailure = $true
Expect-Refusal 'Synthetic discovery failure'
$text = [IO.File]::ReadAllText($source)
$entry = $text.IndexOf('if (-not $VerifyOnly) {')
$preflight = $text.IndexOf('Assert-DesktopStopped $DesktopOutput', $entry)
$firstCopy = $text.IndexOf('Copy-One $source', $entry)
$firstBuild = $text.IndexOf("scripts\build-chan-engine.ps1", $entry)
if ($preflight -lt $entry -or $preflight -gt $firstCopy -or $preflight -gt $firstBuild) { throw 'Preflight must precede mutation and build' }
if ([regex]::Matches($text, [regex]::Escape('Assert-DesktopStopped $DesktopOutput')).Count -ne 2) { throw 'Final replacement recheck missing' }
Write-Output 'PASS: no process, unrelated target, exact target, unknown path, discovery failure, pre-copy ordering.'
