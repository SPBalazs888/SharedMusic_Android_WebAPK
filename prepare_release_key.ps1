$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:USERPROFILE '.sharedmusic\signing'
$store = Join-Path $directory 'release.p12'
$password = Join-Path $directory 'release.pass'
if (Test-Path -LiteralPath $store) {
    if (!(Test-Path -LiteralPath $password)) { throw 'Restore release.pass from the signing backup.' }
    exit 0
}
if (Test-Path -LiteralPath $password) { throw 'Missing release.p12. Restore the signing backup before rebuilding.' }

$keytool = Join-Path $env:JAVA_HOME 'bin\keytool.exe'
if (!(Test-Path -LiteralPath $keytool)) { throw 'JDK keytool is missing.' }
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$acl = Get-Acl -LiteralPath $directory
$acl.SetAccessRuleProtection($true, $false)
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
$rule = [Security.AccessControl.FileSystemAccessRule]::new($owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.SetAccessRule($rule)
Set-Acl -LiteralPath $directory -AclObject $acl

$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$env:SHAREDMUSIC_NEW_PASSWORD = [Convert]::ToBase64String($bytes)
try {
    & $keytool -genkeypair -storetype PKCS12 -keystore $store -alias sharedmusic -keyalg RSA -keysize 3072 -validity 12000 -dname 'CN=SharedMusic' -storepass:env SHAREDMUSIC_NEW_PASSWORD -keypass:env SHAREDMUSIC_NEW_PASSWORD -noprompt
    if ($LASTEXITCODE -ne 0) { throw 'Release key creation failed.' }
    [IO.File]::WriteAllText($password, $env:SHAREDMUSIC_NEW_PASSWORD, [Text.Encoding]::ASCII)
    Write-Host "Back up both signing files securely before distributing the APK: $directory"
} finally {
    Remove-Item Env:SHAREDMUSIC_NEW_PASSWORD
}
