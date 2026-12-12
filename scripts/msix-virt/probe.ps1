# Runs INSIDE the MSIX package (started with Invoke-CommandInDesktopPackage, so it has the package identity the way
# an agent started by Olympus has it) and does what agents do on a user's PC: new files under %APPDATA% and
# %LOCALAPPDATA%, an edit to an existing %APPDATA% file, a file in the profile folder, HKCU writes, a user
# environment variable, `npm install -g`, and a grandchild process. check.ps1 then looks from OUTSIDE the package.
# Results go to -Out, which is under the runner's temp folder (D:\a\_temp), outside AppData.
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
    if ($null -eq $v) { $r[$name] = 'ok' } else { $r[$name] = "$v" }
  } catch {
    $r[$name] = "ERROR: $($_.Exception.Message)"
  }
}

Add-Type -Namespace Oly -Name Pkg -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern int GetCurrentPackageFamilyName(ref uint length, System.Text.StringBuilder name);'
$len = [uint32]0; $sb = $null
$rc = [Oly.Pkg]::GetCurrentPackageFamilyName([ref]$len, $sb)
if ($rc -eq 122) { $sb = New-Object System.Text.StringBuilder ([int]$len); $rc = [Oly.Pkg]::GetCurrentPackageFamilyName([ref]$len, $sb) }
if ($rc -eq 0) { $r['identity'] = $sb.ToString() } else { $r['identity'] = "none ($rc)" }

$roaming = [Environment]::GetFolderPath('ApplicationData')
$local = [Environment]::GetFolderPath('LocalApplicationData')
$profileDir = $env:USERPROFILE

Step 'appdata_new' { New-Item -ItemType Directory -Force "$roaming\oc-virt-test" | Out-Null; Set-Content -LiteralPath "$roaming\oc-virt-test\new.txt" -Value 'inside' }
Step 'localappdata_new' { New-Item -ItemType Directory -Force "$local\oc-virt-test" | Out-Null; Set-Content -LiteralPath "$local\oc-virt-test\new.txt" -Value 'inside' }
Step 'appdata_existing_edit' { Add-Content -LiteralPath "$roaming\oc-virt-existing\cfg.txt" -Value 'inside' }
Step 'profile_new' { New-Item -ItemType Directory -Force "$profileDir\.oc-virt-test" | Out-Null; Set-Content -LiteralPath "$profileDir\.oc-virt-test\new.txt" -Value 'inside' }
Step 'hkcu_software' { New-Item -Path 'HKCU:\Software\OcVirtTest' -Force | Out-Null; Set-ItemProperty -Path 'HKCU:\Software\OcVirtTest' -Name 'Value' -Value 'inside' }
Step 'hkcu_environment' { [Environment]::SetEnvironmentVariable('OC_VIRT_TEST', 'inside', 'User') }
Step 'npm_install_global' {
  $log = & $Node $NpmCli install -g --prefix "$roaming\npm" --no-audit --no-fund $Tgz 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { throw "npm exit $LASTEXITCODE`: $log" }
  'ok'
}
Step 'grandchild_process' {
  $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "echo inside> `"$roaming\oc-virt-test\child.txt`"" -Wait -PassThru -WindowStyle Hidden
  "exit $($p.ExitCode)"
}

# What the package itself sees afterwards (its own writes, merged view).
$r['inside_sees_appdata_new'] = Test-Path -LiteralPath "$roaming\oc-virt-test\new.txt"
$r['inside_sees_npm_shim'] = Test-Path -LiteralPath "$roaming\npm\oc-virt-hello.cmd"
$r['inside_sees_env'] = [Environment]::GetEnvironmentVariable('OC_VIRT_TEST', 'User')
$r['inside_existing_content'] = (Get-Content -LiteralPath "$roaming\oc-virt-existing\cfg.txt" -ErrorAction SilentlyContinue) -join '|'

$r | ConvertTo-Json | Set-Content -LiteralPath $Out -Encoding UTF8
