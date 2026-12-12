# Runs OUTSIDE the package (a normal shell, like the user's own terminal) after probe.ps1 ran inside it: is each
# write visible at its real location, or did Windows redirect it into the package's private LocalCache?
# Writes a Markdown table to the job summary and a JSON file next to the probe results. Measurement only: it fails
# only when the probe itself did not run inside the package.
param(
  [Parameter(Mandatory)] [string] $Variant,
  [Parameter(Mandatory)] [string] $Probe,
  [Parameter(Mandatory)] [string] $Pfn,
  [Parameter(Mandatory)] [string] $Out
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Probe)) { throw "probe results not found: $Probe (the probe did not finish inside the package)" }
$p = Get-Content -LiteralPath $Probe -Raw | ConvertFrom-Json
if ("$($p.identity)" -notlike "$Pfn*") { throw "probe ran without the package identity: $($p.identity)" }

$roaming = [Environment]::GetFolderPath('ApplicationData')
$local = [Environment]::GetFolderPath('LocalApplicationData')
$cache = Join-Path $local "Packages\$Pfn\LocalCache"
$rows = New-Object System.Collections.ArrayList
function Row([string] $what, [string] $insideStep, [bool] $visible, [string] $redirected) {
  [void] $rows.Add([ordered]@{ what = $what; inside = $insideStep; visibleOutside = $visible; redirectedCopy = $redirected })
}
function Exists([string] $path) { if (Test-Path -LiteralPath $path) { 'yes' } else { 'no' } }

Row 'new file %APPDATA%\oc-virt-test\new.txt' $p.appdata_new (Test-Path -LiteralPath "$roaming\oc-virt-test\new.txt") (Exists "$cache\Roaming\oc-virt-test\new.txt")
Row 'new file %LOCALAPPDATA%\oc-virt-test\new.txt' $p.localappdata_new (Test-Path -LiteralPath "$local\oc-virt-test\new.txt") (Exists "$cache\Local\oc-virt-test\new.txt")
$existing = (Get-Content -LiteralPath "$roaming\oc-virt-existing\cfg.txt" -ErrorAction SilentlyContinue) -join '|'
Row "edit of an existing %APPDATA% file (outside now reads: $existing)" $p.appdata_existing_edit ($existing -like '*inside*') (Exists "$cache\Roaming\oc-virt-existing\cfg.txt")
Row 'new file %USERPROFILE%\.oc-virt-test\new.txt' $p.profile_new (Test-Path -LiteralPath "$env:USERPROFILE\.oc-virt-test\new.txt") '-'
$hk = $null; try { $hk = (Get-ItemProperty -Path 'HKCU:\Software\OcVirtTest' -Name 'Value' -ErrorAction Stop).Value } catch { }
Row 'HKCU\Software\OcVirtTest' $p.hkcu_software ($hk -eq 'inside') '-'
$envValue = [Environment]::GetEnvironmentVariable('OC_VIRT_TEST', 'User')
Row 'user environment variable OC_VIRT_TEST (HKCU\Environment)' $p.hkcu_environment ($envValue -eq 'inside') '-'
$shim = "$roaming\npm\oc-virt-hello.cmd"
$ran = ''
if (Test-Path -LiteralPath $shim) { $ran = (& cmd.exe /c "`"$shim`"" 2>&1 | Out-String).Trim() }
Row "npm install -g: %APPDATA%\npm\oc-virt-hello.cmd runs from a normal shell (output: $ran)" $p.npm_install_global ($ran -like '*OC_VIRT_HELLO_OK*') (Exists "$cache\Roaming\npm\oc-virt-hello.cmd")
Row 'grandchild process file %APPDATA%\oc-virt-test\child.txt' $p.grandchild_process (Test-Path -LiteralPath "$roaming\oc-virt-test\child.txt") (Exists "$cache\Roaming\oc-virt-test\child.txt")

$md = @("### MSIX virtualization: $Variant", '', "Probe identity: ``$($p.identity)``", '', '| write (done inside the package) | inside result | visible to a normal shell | copy in package LocalCache |', '|---|---|---|---|')
foreach ($row in $rows) { $md += "| $($row.what) | $($row.inside) | $(if ($row.visibleOutside) { 'YES' } else { 'no' }) | $($row.redirectedCopy) |" }
$md += ''
$md += "Inside view: sees own %APPDATA% file = $($p.inside_sees_appdata_new), sees npm shim = $($p.inside_sees_npm_shim), env = $($p.inside_sees_env), existing file = $($p.inside_existing_content)"
$text = $md -join "`n"
Write-Host $text
if ($env:GITHUB_STEP_SUMMARY) { Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $text }
[ordered]@{ variant = $Variant; probe = $p; rows = $rows } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $Out -Encoding UTF8
