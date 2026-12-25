$ErrorActionPreference = 'Stop'

$base = Join-Path $env:LOCALAPPDATA 'SharedMusic\BuildTools'
$archive = Join-Path $base 'temurin-17-windows-x64.zip'
$extract = Join-Path $base 'temurin-17-extract'
$target = Join-Path $base 'jdk-17'
$url = 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse'

try {
    New-Item -ItemType Directory -Path $base -Force | Out-Null

    Write-Host 'Downloading the official Eclipse Temurin JDK 17 package...'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive

    if (Test-Path -LiteralPath $extract) {
        Remove-Item -LiteralPath $extract -Recurse -Force
    }

    Expand-Archive -LiteralPath $archive -DestinationPath $extract -Force

    $candidate = Get-ChildItem -LiteralPath $extract -Directory |
        Where-Object {
            $java = Join-Path $_.FullName 'bin\java.exe'
            $javac = Join-Path $_.FullName 'bin\javac.exe'
            (Test-Path -LiteralPath $java) -and (Test-Path -LiteralPath $javac)
        } |
        Select-Object -First 1

    if ($null -eq $candidate) {
        throw 'The downloaded archive does not contain a complete JDK.'
    }

    if (Test-Path -LiteralPath $target) {
        Remove-Item -LiteralPath $target -Recurse -Force
    }

    New-Item -ItemType Directory -Path $target -Force | Out-Null
    Copy-Item -Path (Join-Path $candidate.FullName '*') -Destination $target -Recurse -Force

    $javaExe = Join-Path $target 'bin\java.exe'
    $javacExe = Join-Path $target 'bin\javac.exe'

    if (!(Test-Path -LiteralPath $javaExe) -or !(Test-Path -LiteralPath $javacExe)) {
        throw 'JDK installation verification failed.'
    }

    $versionText = Get-Content -LiteralPath (Join-Path $target 'release') -Raw
    if ($versionText -notmatch 'JAVA_VERSION="17[\.]') {
        throw "The installed Java is not version 17. Output: $versionText"
    }

    Remove-Item -LiteralPath $extract -Recurse -Force
    Remove-Item -LiteralPath $archive -Force

    Write-Host 'JDK 17 installed and verified successfully.'
    exit 0
}
catch {
    Write-Host ''
    Write-Host ('JDK installation error: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
