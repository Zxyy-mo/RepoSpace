# Account provisioning is exclusively for disposable GitHub-hosted VMs.
param([ValidateSet('builtin', 'standard', 'admin', 'unicode')][string]$Account, [switch]$Published)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Requires a disposable GitHub-hosted Windows runner'
}
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$runnerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($Account -eq 'builtin') {
    # Hosted Windows runners use a renamed built-in Administrator.
    if ($runnerSid -notmatch '-500$') { throw 'Expected the built-in Administrator SID' }
    $params = @("scripts/smoke_windows.mjs", $version, $runnerSid, "")
    if (!$Published) { $params += (Resolve-Path "repospace-$version.tgz").Path }
    node @params
    if ($LASTEXITCODE -ne 0) { throw "Built-in Administrator smoke failed" }
    return
}

$fixture = Join-Path $env:SystemDrive "repospace-$([guid]::NewGuid())"
New-Item $fixture -ItemType Directory | Out-Null
Copy-Item scripts/smoke_windows.mjs $fixture
$password = ConvertTo-SecureString ("Test!" + [guid]::NewGuid().ToString('N') + "9z") -AsPlainText -Force
$name = @{ standard = 'rsuser'; admin = 'admin'; unicode = '测试用户' }[$Account]
$user = New-LocalUser -Name $name -Password $password
try {
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user
    $arguments = @('smoke_windows.mjs', $version, $user.SID.Value)
    if (!$Published) {
        # Keep the parent traversable, so the private state ACL itself must
        # prevent the second account from reading or replacing the file.
        $foreign = node --input-type=module -e "
            import { windowsDirectory } from './dist/utils/windowsFiles.js';
            import { join } from 'node:path';
            import { writeFileSync } from 'node:fs';
            const dir = join(process.env.SystemDrive + '/', 'rs-private');
            windowsDirectory(dir, true, true);
            const file = join(dir, 'bridge-state.json');
            writeFileSync(file, '{}');
            console.log(file);"
        if ($LASTEXITCODE -ne 0) { throw 'Cannot create private fixture' }
        Copy-Item "repospace-$version.tgz" "$fixture\package.tgz"
        $arguments += @($foreign, "$fixture\package.tgz")
    }
    $credential = [pscredential]::new("$env:COMPUTERNAME\$($user.Name)", $password)
    $proc = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList $arguments -Credential $credential `
        -LoadUserProfile -WorkingDirectory $fixture -PassThru -RedirectStandardOutput "$fixture\out" -RedirectStandardError "$fixture\err"
    $proc.WaitForExit()
    Get-Content "$fixture\out"
    Get-Content "$fixture\err"
    if ($proc.ExitCode -ne 0) { throw "Windows smoke failed for $Account ($($proc.ExitCode))" }
} finally {
    Remove-LocalUser -InputObject $user
}
