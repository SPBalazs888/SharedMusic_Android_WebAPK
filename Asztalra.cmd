@echo off
setlocal
cd /d "%~dp0"
if not exist "app\src\main\AndroidManifest.xml" (
 echo Elobb csomagold ki a teljes projektet.
 pause
 exit /b 1
)
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $dest=Join-Path ([Environment]::GetFolderPath('Desktop')) 'SharedMusic-Android'; if(Test-Path -LiteralPath $dest){throw 'A celmappa mar letezik. Nem irom felul.'}; New-Item -ItemType Directory -Path $dest | Out-Null; New-Item -ItemType Directory -Path (Join-Path $dest 'app') | Out-Null; Copy-Item -LiteralPath 'app\src','app\build.gradle' -Destination (Join-Path $dest 'app') -Recurse; Copy-Item -LiteralPath 'tests','settings.gradle','gradle.properties','Asztalra.cmd','APK_Keszitese.cmd','APK_Keszitese.bat','download_jdk17.ps1','OLVASS_EL.md' -Destination $dest -Recurse; Invoke-Item -LiteralPath $dest"
if errorlevel 1 pause

