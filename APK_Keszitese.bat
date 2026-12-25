@echo off
setlocal EnableExtensions
chcp 65001 >nul
title SharedMusic Android APK builder

set "PROJECT_DIR=%~dp0"
set "SDK_DIR=%ANDROID_HOME%"
if not exist "%SDK_DIR%\platforms\android-36\android.jar" set "SDK_DIR=%ANDROID_SDK_ROOT%"
if not exist "%SDK_DIR%\platforms\android-36\android.jar" set "SDK_DIR=%LOCALAPPDATA%\Android\Sdk"
if not exist "%SDK_DIR%\platforms\android-36\android.jar" if exist "D:\SDK\platforms\android-36\android.jar" set "SDK_DIR=D:\SDK"
set "BUILD_ROOT=%LOCALAPPDATA%\SharedMusic"
set "BUILD_TOOLS=%BUILD_ROOT%\BuildTools"
set "JDK_HOME=%BUILD_TOOLS%\jdk-17"
set "GRADLE_VERSION=8.11.1"
set "GRADLE_HOME=%BUILD_TOOLS%\gradle-%GRADLE_VERSION%"
set "GRADLE_USER_HOME=%BUILD_ROOT%\GradleHome"
set "BUILD_TEMP=%BUILD_ROOT%\BuildTemp"
set "ANDROID_USER_HOME=%BUILD_ROOT%\AndroidUserHome"
set "ANDROID_HOME=%SDK_DIR%"
set "ANDROID_SDK_ROOT=%SDK_DIR%"

 echo.
echo ============================================================
echo                 SHAREDMUSIC ANDROID APK
echo ============================================================
echo Project: %PROJECT_DIR%
echo Android SDK: %SDK_DIR%
echo.

if not exist "%PROJECT_DIR%settings.gradle" (
  echo ERROR: settings.gradle not found in the project root.
  goto :fail
)
if not exist "%PROJECT_DIR%mobile_web\app.js" (
  echo ERROR: The bundled mobile web source is missing.
  goto :fail
)
if not exist "%PROJECT_DIR%app\src\main\java\hu\sharedmusic\app\MainActivity.java" (
  echo ERROR: The Android WebView source is missing.
  goto :fail
)
if not exist "%SDK_DIR%\platforms\android-36\android.jar" (
  echo ERROR: Android SDK Platform 36 missing. Set ANDROID_HOME to the SDK folder.
  echo Install Android 16 / API 36 in Android Studio SDK Manager.
  goto :fail
)

if not exist "%BUILD_TOOLS%" mkdir "%BUILD_TOOLS%" >nul 2>nul
if not exist "%BUILD_TOOLS%" (
  echo ERROR: Cannot create "%BUILD_TOOLS%".
  goto :fail
)

REM Gradle 8.11.1 and Android Gradle Plugin 8.10.1 are not compatible with running Java 25.
REM Use a dedicated Eclipse Temurin JDK 17, isolated from the Android Studio JBR and system PATH.
if not exist "%JDK_HOME%\bin\java.exe" (
  echo Downloading Eclipse Temurin JDK 17 for this build...
  powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_DIR%download_jdk17.ps1"
  if errorlevel 1 (
    echo ERROR: Could not download or install JDK 17.
    echo Check your internet connection and write access to "%BUILD_TOOLS%".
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
  echo ERROR: Cannot create "%BUILD_TEMP%".
  goto :fail
)
if not exist "%GRADLE_USER_HOME%" (
  echo ERROR: Cannot create "%GRADLE_USER_HOME%".
  goto :fail
)

set "TEMP=%BUILD_TEMP%"
set "TMP=%BUILD_TEMP%"

 echo.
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
  powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $base=$env:BUILD_TOOLS; $version='%GRADLE_VERSION%'; $archive=Join-Path $base ('gradle-'+$version+'-bin.zip'); $url='https://services.gradle.org/distributions/gradle-'+$version+'-bin.zip'; if (!(Test-Path -LiteralPath $archive)) { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive }; Expand-Archive -LiteralPath $archive -DestinationPath $base -Force; if (!(Test-Path -LiteralPath (Join-Path $base ('gradle-'+$version+'\bin\gradle.bat')))) { throw 'Gradle extraction did not create gradle.bat.' }"
  if errorlevel 1 (
    echo ERROR: Gradle download or extraction failed.
    goto :fail
  )
)

echo Gradle: %GRADLE_VERSION%
echo.
cd /d "%PROJECT_DIR%"
echo [1/2] Building the existing mobile web app inside the Android WebView...
echo Flutter is not used in this project.
if not defined SHAREDMUSIC_KEYSTORE (
  powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_DIR%prepare_release_key.ps1"
  if errorlevel 1 goto :fail
)
call "%GRADLE_HOME%\bin\gradle.bat" "-Dorg.gradle.java.home=%JAVA_HOME%" --no-daemon --stacktrace clean :app:assembleRelease
if errorlevel 1 (
  echo.
  echo ERROR: Android Gradle build failed. See the first error above.
  goto :fail
)

if not exist "%PROJECT_DIR%app\build\outputs\apk\release\app-release.apk" (
  echo ERROR: Gradle finished but the release APK was not created.
  goto :fail
)
if not exist "%PROJECT_DIR%dist" mkdir "%PROJECT_DIR%dist" >nul 2>nul
copy /y "%PROJECT_DIR%app\build\outputs\apk\release\app-release.apk" "%PROJECT_DIR%dist\SharedMusic.apk" >nul
if errorlevel 1 (
  echo ERROR: Could not copy the APK to dist.
  goto :fail
)

for %%F in ("%PROJECT_DIR%dist\SharedMusic.apk") do echo APK size: %%~zF bytes

echo.
echo ============================================================
echo BUILD SUCCESS
echo APK: %PROJECT_DIR%dist\SharedMusic.apk
echo ============================================================
echo.
pause
exit /b 0

:fail
echo.
echo ============================================================
echo BUILD FAILED
echo The source files have not been deleted.
echo ============================================================
echo.
pause
exit /b 1
