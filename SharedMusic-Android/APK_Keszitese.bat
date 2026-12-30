@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title SharedMusic Android APK builder

set "PROJECT_DIR=%~dp0"
set "ROOT=%LOCALAPPDATA%\SharedMusic"
if exist "D:\" set "ROOT=D:"
set "SDK_DIR=D:\SDK"
if not exist "%SDK_DIR%\platforms\android-36\android.jar" if defined ANDROID_HOME set "SDK_DIR=%ANDROID_HOME%"
if not exist "%SDK_DIR%\platforms\android-36\android.jar" if defined ANDROID_SDK_ROOT set "SDK_DIR=%ANDROID_SDK_ROOT%"
if not exist "%SDK_DIR%\platforms\android-36\android.jar" if exist "%LOCALAPPDATA%\Android\Sdk\platforms\android-36\android.jar" set "SDK_DIR=%LOCALAPPDATA%\Android\Sdk"
set "BUILD_TOOLS=%ROOT%\SharedMusicBuildTools"
set "JDK_HOME=%BUILD_TOOLS%\jdk-17"
set "GRADLE_VERSION=8.11.1"
set "GRADLE_HOME=%BUILD_TOOLS%\gradle-%GRADLE_VERSION%"
set "GRADLE_USER_HOME=%ROOT%\SharedMusicGradleHome"
set "BUILD_TEMP=%ROOT%\SharedMusicBuildTemp"
set "ANDROID_USER_HOME=%ROOT%\SharedMusicAndroidUserHome"
set "ANDROID_HOME=%SDK_DIR%"
set "ANDROID_SDK_ROOT=%SDK_DIR%"

 echo.
echo ============================================================
echo                 SHAREDMUSIC ANDROID APK
echo ============================================================
echo Project: "%PROJECT_DIR%"
echo Android SDK: "%SDK_DIR%"
echo.

if not exist "%PROJECT_DIR%settings.gradle" (
  echo ERROR: settings.gradle not found in the project root.
  goto :fail
)
if not exist "%PROJECT_DIR%app\src\main\assets\app.js" (
  echo ERROR: The bundled mobile web source is missing.
  goto :fail
)
if not exist "%PROJECT_DIR%app\src\main\java\hu\sharedmusic\mobile\MainActivity.java" (
  echo ERROR: The Android WebView source is missing.
  goto :fail
)
if not exist "%SDK_DIR%\platforms\android-36\android.jar" (
  echo ERROR: Android SDK Platform 36 was not found in "%SDK_DIR%".
  echo Install Android 16 / API 36 in Android Studio SDK Manager.
  goto :fail
)

if /i "%~1"=="--check" (
  echo Project and SDK Platform 36 found.
  exit /b 0
)
if not exist "%BUILD_TOOLS%" mkdir "%BUILD_TOOLS%" >nul 2>nul
if not exist "%BUILD_TOOLS%" (
  echo ERROR: Cannot create %ROOT%\SharedMusicBuildTools.
  goto :fail
)

REM Gradle 8.11.1 and Android Gradle Plugin 8.10.1 are not compatible with running Java 25.
REM Use a dedicated Eclipse Temurin JDK 17, isolated from the Android Studio JBR and system PATH.
if not exist "%JDK_HOME%\bin\java.exe" (
  echo Downloading Eclipse Temurin JDK 17 for this build...
  powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_DIR%download_jdk17.ps1"
  if errorlevel 1 (
    echo ERROR: Could not download or install JDK 17.
    echo Check your internet connection and write access to %ROOT%\SharedMusicBuildTools.
    goto :fail
  )
)

if not exist "%JDK_HOME%\bin\java.exe" (
  echo ERROR: The JDK 17 java.exe file is missing.
  goto :fail
)
if not exist "%JDK_HOME%\bin\javac.exe" (
  echo ERROR: The JDK 17 javac.exe file is missing.
  goto :fail
)
findstr /b /c:"JAVA_VERSION=" "%JDK_HOME%\release" | findstr /l /c:"17." >nul
if errorlevel 1 (
  echo ERROR: The selected JDK is not Java 17. The build will not use an incompatible JVM.
  goto :fail
)
set "JAVA_HOME=%JDK_HOME%"
set "PATH=%JAVA_HOME%\bin;%SDK_DIR%\platform-tools;%PATH%"
set "JAVA_TOOL_OPTIONS=-Dfile.encoding=UTF-8"

if not exist "%BUILD_TEMP%" mkdir "%BUILD_TEMP%" >nul 2>nul
if not exist "%GRADLE_USER_HOME%" mkdir "%GRADLE_USER_HOME%" >nul 2>nul
if not exist "%ANDROID_USER_HOME%" mkdir "%ANDROID_USER_HOME%" >nul 2>nul
if not exist "%BUILD_TEMP%" (
  echo ERROR: Cannot create %ROOT%\SharedMusicBuildTemp.
  goto :fail
)
if not exist "%GRADLE_USER_HOME%" (
  echo ERROR: Cannot create %ROOT%\SharedMusicGradleHome.
  goto :fail
)

set "TEMP=%BUILD_TEMP%"
set "TMP=%BUILD_TEMP%"
echo Java runtime (pinned to JDK 17):
"%JAVA_HOME%\bin\java.exe" -version
if errorlevel 1 (
  echo ERROR: JDK 17 could not be started.
  goto :fail
)

if not exist "%SDK_DIR%\build-tools\35.0.0\aapt2.exe" (
  echo Android Build Tools 35.0.0 were not found.
  if exist "%SDK_DIR%\cmdline-tools\latest\bin\sdkmanager.bat" (
    echo Installing Android Build Tools 35.0.0...
    call "%SDK_DIR%\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="%SDK_DIR%" "build-tools;35.0.0"
    if errorlevel 1 (
      echo ERROR: Could not install Android Build Tools 35.0.0.
      goto :fail
    )
  ) else (
    echo ERROR: Install Android SDK Build-Tools 35.0.0 in Android Studio SDK Manager.
    goto :fail
  )
)
set "SHAREDMUSIC_BUILD_TOOLS_VERSION=35.0.0"
echo Android Build Tools: %SHAREDMUSIC_BUILD_TOOLS_VERSION%

if not exist "%GRADLE_HOME%\bin\gradle.bat" (
  echo Downloading Gradle %GRADLE_VERSION%...
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_DIR%download_jdk17.ps1" -Package Gradle
  if errorlevel 1 (
    echo ERROR: Gradle download or extraction failed.
    goto :fail
  )
)

echo Gradle: %GRADLE_VERSION%
echo.
cd /d "%PROJECT_DIR%" || goto :fail
set "SM_BUILDER=%~f0"
powershell.exe -NoLogo -NoProfile -Command "$ErrorActionPreference='Stop'; $code=[IO.File]::ReadAllText($env:SM_BUILDER); & ([scriptblock]::Create($code.Substring($code.LastIndexOf('#SM_BUILD_START')+15)))"
if errorlevel 1 goto :fail

for %%F in ("%PROJECT_DIR%dist\SharedMusic.apk") do echo APK size: %%~zF bytes

echo.
echo ============================================================
echo BUILD SUCCESS
echo APK: "%PROJECT_DIR%dist\SharedMusic.apk"
echo ============================================================
echo.
if "%~1"=="" pause
exit /b 0

:fail
echo.
echo ============================================================
echo BUILD FAILED
echo The source files have not been deleted.
echo ============================================================
echo.
if "%~1"=="" pause
exit /b 1


#SM_BUILD_START
$ErrorActionPreference='Stop'
$src=(Get-Location).Path
$work=$src
$stage=$null
$extra=@()
if ($src -match '[^\x00-\x7F]') {
    $id='SharedMusic-'+[guid]::NewGuid().ToString('N')
    $roots=@($env:BUILD_TEMP,($env:SystemDrive+'\'),[IO.Path]::GetPathRoot($src))
    foreach ($root in $roots) {
        if (!$root -or $root -match '[^\x00-\x7F]') {continue}
        try {
            $candidate=Join-Path $root $id
            $stage=(New-Item -ItemType Directory -Path $candidate -ErrorAction Stop).FullName
            break
        } catch {continue}
    }
    if ($stage) {
        $work=$stage
        Write-Host "ASCII build directory: $work"
    } else {
        Write-Host 'No writable ASCII staging directory. Using the Gradle path override for this build.'
        $extra=@('-Pandroid.overridePathCheck=true')
    }
}
try {
    if ($stage) {
        $app=New-Item -ItemType Directory -Path (Join-Path $stage 'app')
        Copy-Item -LiteralPath 'settings.gradle','gradle.properties' -Destination $stage
        Copy-Item -LiteralPath 'app\build.gradle','app\src' -Destination $app.FullName -Recurse
        if (Test-Path -LiteralPath 'build.gradle') {Copy-Item -LiteralPath 'build.gradle' -Destination $stage}
    }
    Push-Location -LiteralPath $work
    try {
        Write-Host '[1/2] Building SharedMusic...'
        $gradle=Join-Path $env:GRADLE_HOME 'bin\gradle.bat'
        & $gradle "-Dorg.gradle.java.home=$env:JAVA_HOME" '--no-daemon' '--no-parallel' '--max-workers=1' '--console=plain' @extra 'clean' ':app:assembleRelease'
        if ($LASTEXITCODE -ne 0) {throw 'Gradle failed. See What went wrong above.'}
        $apk=Join-Path $work 'app\build\outputs\apk\release\app-release.apk'
        if (!(Test-Path -LiteralPath $apk -PathType Leaf)) {throw 'Missing release APK.'}
        Write-Host '[2/2] Verifying APK signature...'
        & (Join-Path $env:SDK_DIR 'build-tools\35.0.0\apksigner.bat') 'verify' $apk
        if ($LASTEXITCODE -ne 0) {throw 'APK verification failed.'}
        $out=Join-Path $src 'dist'
        [void][IO.Directory]::CreateDirectory($out)
        $dest=Join-Path $out 'SharedMusic.apk'
        Copy-Item -LiteralPath $apk -Destination $dest -Force
        if ((Get-Item -LiteralPath $dest).Length -ne (Get-Item -LiteralPath $apk).Length) {throw 'APK copy failed.'}
    } finally {Pop-Location}
} finally {
    if ($stage -and (Test-Path -LiteralPath $stage)) {
        $dir=Get-Item -LiteralPath $stage
        if ($dir.Name -eq $id -and $dir.FullName -eq $candidate -and !$dir.LinkType -and $dir.FullName -ne $src) {
            Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

