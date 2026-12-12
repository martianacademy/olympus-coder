# Runs INSIDE the MSIX package (started with Invoke-CommandInDesktopPackage, so it has the package identity the way
# an agent started by Olympus has it) and does what agents do on a user's PC: new files under %APPDATA% and
# %LOCALAPPDATA%, an edit to an existing %APPDATA% file, a new file in an existing folder, a file in the profile
# folder, HKCU writes, a user environment variable, `npm install -g`, and child processes (with their own package
# identity recorded, since a child that leaves the package is not virtualized). check.ps1 then looks from OUTSIDE.
# Results go to -Out, under the runner's temp folder (D:\a\_temp), outside AppData.
param(
  [Parameter(Mandatory)] [string] $Out,
  [Parameter(Mandatory)] [string] $Tgz,
  [Parameter(Mandatory)] [string] $Node,
  [Parameter(Mandatory)] [string] $NpmCli
)
$ErrorActionPreference = 'Stop'
$r = [ordered]@{}
function Step([string] $name, [scriptblock] $body) {
  try {
    $v = & $body
    if ($null -eq $v) { $r[$name] = 'ok' } else { $r[$name] = ("$v").Trim() }
  } catch {
    $r[$name] = "ERROR: $($_.Exception.Message)"
  }
}

# Package identity of the calling process: the family name, or "none (<code>)" (15700 = no package).
$idScript = @'
Add-Type -Namespace Oly -Name Pkg -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern int GetCurrentPackageFamilyName(ref uint length, System.Text.StringBuilder name);'
$len = [uint32]0; $sb = $null
$rc = [Oly.Pkg]::GetCurrentPackageFamilyName([ref]$len, $sb)
if ($rc -eq 122) { $sb = New-Object System.Text.StringBuilder ([int]$len); $rc = [Oly.Pkg]::GetCurrentPackageFamilyName([ref]$len, $sb) }
if ($rc -eq 0) { $sb.ToString() } else { "none ($rc)" }
'@
$r['identity'] = (& ([scriptblock]::Create($idScript)))
$idEnc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($idScript))

$roaming = [Environment]::GetFolderPath('ApplicationData')
$local = [Environment]::GetFolderPath('LocalApplicationData')
$profileDir = $env:USERPROFILE
$r['npm_dir_existed_before'] = Test-Path -LiteralPath "$roaming\npm"

# Child processes: the way node's child_process.spawn starts an agent (CreateProcess, the call operator) and the
# way Start-Process does it (ShellExecute).
Step 'child_identity_call' { & powershell.exe -NoProfile -EncodedCommand $idEnc }
Step 'child_identity_start_process' {
  $f = "$Out.child-sp.txt"
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("& {`n$idScript`n} | Set-Content -LiteralPath '$f'"))
  Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile', '-EncodedCommand', $enc -Wait -WindowStyle Hidden
  Get-Content -LiteralPath $f
}

Step 'appdata_new' { New-Item -ItemType Directory -Force "$roaming\oc-virt-test" | Out-Null; Set-Content -LiteralPath "$roaming\oc-virt-test\new.txt" -Value 'inside' }
Step 'localappdata_new' { New-Item -ItemType Directory -Force "$local\oc-virt-test" | Out-Null; Set-Content -LiteralPath "$local\oc-virt-test\new.txt" -Value 'inside' }
Step 'appdata_existing_edit' { Add-Content -LiteralPath "$roaming\oc-virt-existing\cfg.txt" -Value 'inside' }
Step 'appdata_existing_dir_new_file' { Set-Content -LiteralPath "$roaming\oc-virt-existing\new-in-existing.txt" -Value 'inside' }
Step 'profile_new' { New-Item -ItemType Directory -Force "$profileDir\.oc-virt-test" | Out-Null; Set-Content -LiteralPath "$profileDir\.oc-virt-test\new.txt" -Value 'inside' }
Step 'hkcu_software' { New-Item -Path 'HKCU:\Software\OcVirtTest' -Force | Out-Null; Set-ItemProperty -Path 'HKCU:\Software\OcVirtTest' -Name 'Value' -Value 'inside' }
Step 'hkcu_environment' { [Environment]::SetEnvironmentVariable('OC_VIRT_TEST', 'inside', 'User') }
function NpmInstall([string] $prefix) {
  $ErrorActionPreference = 'Continue' # npm prints notices on stderr
  $log = & $Node $NpmCli install -g --prefix $prefix --no-audit --no-fund --loglevel=error $Tgz 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { throw "npm exit $LASTEXITCODE`: $log" }
  'ok'
}
Step 'npm_global_appdata_npm' { NpmInstall "$roaming\npm" }
Step 'npm_global_fresh_prefix' { NpmInstall "$roaming\oc-npm-fresh" }
Step 'grandchild_call' { & cmd.exe /c "echo inside> `"$roaming\oc-virt-test\child-call.txt`""; "exit $LASTEXITCODE" }
Step 'grandchild_start_process' {
  $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "echo inside> `"$roaming\oc-virt-test\child-sp.txt`"" -Wait -PassThru -WindowStyle Hidden
  "exit $($p.ExitCode)"
}

# What the package itself sees afterwards (its own writes, merged view).
$r['inside_sees_appdata_new'] = Test-Path -LiteralPath "$roaming\oc-virt-test\new.txt"
$r['inside_sees_npm_shim'] = Test-Path -LiteralPath "$roaming\npm\oc-virt-hello.cmd"
$r['inside_sees_fresh_npm_shim'] = Test-Path -LiteralPath "$roaming\oc-npm-fresh\oc-virt-hello.cmd"
$r['inside_sees_env'] = [Environment]::GetEnvironmentVariable('OC_VIRT_TEST', 'User')
$r['inside_existing_content'] = (Get-Content -LiteralPath "$roaming\oc-virt-existing\cfg.txt" -ErrorAction SilentlyContinue) -join '|'

$r | ConvertTo-Json | Set-Content -LiteralPath $Out -Encoding UTF8
