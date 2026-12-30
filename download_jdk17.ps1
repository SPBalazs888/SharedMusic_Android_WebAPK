param([ValidateSet('JDK','Gradle')][string]$Package='JDK')
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
$base=$env:BUILD_TOOLS
if (!$base) { throw 'Start APK_Keszitese.bat first.' }
if ($Package -eq 'JDK') {
    $target=Join-Path $base 'jdk-17'
    $meta=Invoke-RestMethod -Uri 'https://api.adoptium.net/v3/assets/latest/17/hotspot?architecture=x64&image_type=jdk&os=windows&vendor=eclipse'
    $url=$meta[0].binary.package.link
    $checksum=$meta[0].binary.package.checksum
    $required='bin\javac.exe'
} else {
    $version=$env:GRADLE_VERSION
    $target=Join-Path $base "gradle-$version"
    $url="https://services.gradle.org/distributions/gradle-$version-bin.zip"
    $checksum=(Invoke-RestMethod -Uri "$url.sha256").Trim()
    $required='bin\gradle.bat'
}
if (Test-Path -LiteralPath $target) { throw "Incomplete installation. Check $target before retrying." }
if ($checksum -notmatch '^[a-fA-F0-9]{64}$' -or $url -notmatch '^https://') { throw 'Invalid package metadata.' }
$stage=Join-Path $base ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $stage | Out-Null
$archive=Join-Path $stage 'package.zip'
Write-Host "Downloading and verifying $Package..."
Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $checksum) { throw 'SHA-256 mismatch.' }
Expand-Archive -LiteralPath $archive -DestinationPath $stage
$candidate=Get-ChildItem -LiteralPath $stage -Directory | Where-Object {Test-Path -LiteralPath (Join-Path $_.FullName $required)} | Select-Object -First 1
if (!$candidate) {throw "Missing $required"}
if ($Package -eq 'JDK' -and !(Test-Path -LiteralPath (Join-Path $candidate.FullName 'bin\java.exe'))) {throw 'Missing java.exe'}
Move-Item -LiteralPath $candidate.FullName -Destination $target
Remove-Item -LiteralPath $archive
if (!(Get-ChildItem -LiteralPath $stage -Force)) {Remove-Item -LiteralPath $stage}
Write-Host "Installed $Package in $target"
