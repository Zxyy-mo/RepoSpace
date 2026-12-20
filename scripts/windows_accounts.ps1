# Account provisioning is exclusively for disposable GitHub-hosted VMs.
param([ValidateSet('builtin', 'standard', 'admin', 'unicode')][string]$Account, [switch]$Published)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Requires a disposable GitHub-hosted Windows runner'
}
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$fixture = Join-Path $env:SystemDrive "repospace-$([guid]::NewGuid())"
New-Item $fixture -ItemType Directory | Out-Null
Copy-Item scripts/smoke_windows.mjs $fixture
$password = ConvertTo-SecureString ("Test!" + [guid]::NewGuid().ToString('N') + "9z") -AsPlainText -Force
if ($Account -eq 'builtin') {
    $user = Get-LocalUser | Where-Object { $_.SID.Value -match '-500$' }
    if ($user.SID -eq [Security.Principal.WindowsIdentity]::GetCurrent().User) {
        $params = @("scripts/smoke_windows.mjs", $version, $user.SID.Value, "")
        if (!$Published) { $params += (Resolve-Path "repospace-$version.tgz").Path }
        node @params
        if ($LASTEXITCODE -ne 0) { throw "Built-in Administrator smoke failed" }
        return
    }
    $wasEnabled = $user.Enabled
    Set-LocalUser -InputObject $user -Password $password
    if (!$wasEnabled) { Enable-LocalUser -InputObject $user }
} else {
    $name = @{ standard = 'rsuser'; admin = 'admin'; unicode = '测试用户' }[$Account]
    $user = New-LocalUser -Name $name -Password $password
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user
}
try {
    $arguments = @('smoke_windows.mjs', $version, $user.SID.Value)
    if ($Account -ne 'builtin' -and !$Published) {
        # A private fixture owned by the runner, accessed by a different real user.
        $foreign = node --input-type=module -e "import { windowsDirectory } from './dist/utils/windowsFiles.js'; import { join } from 'node:path'; import { homedir } from 'node:os'; import { writeFileSync } from 'node:fs'; const d = join(homedir(), 'rs-private'); windowsDirectory(d, true, true); const f = join(d, 'bridge-state.json'); writeFileSync(f, '{}'); console.log(f);"
        if ($LASTEXITCODE -ne 0) { throw 'Cannot create private fixture' }
        $arguments += '"'+$foreign+'"'
    } else {
        $arguments += '""'
    }
    if (!$Published) {
        Copy-Item "repospace-$version.tgz" "$fixture\package.tgz"
        $arguments += "$fixture\package.tgz"
    }
    $credential = [pscredential]::new("$env:COMPUTERNAME\$($user.Name)", $password)
    $proc = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList $arguments -Credential $credential `
        -LoadUserProfile -WorkingDirectory $fixture -PassThru -RedirectStandardOutput "$fixture\out" -RedirectStandardError "$fixture\err"
    $proc.WaitForExit()
    Get-Content "$fixture\out"
    Get-Content "$fixture\err"
    if ($proc.ExitCode -ne 0) { throw "Windows smoke failed for $Account ($($proc.ExitCode))" }
} finally {
    if ($Account -ne 'builtin') { Remove-LocalUser -InputObject $user }
    elseif (!$wasEnabled) { Disable-LocalUser -InputObject $user }
}
