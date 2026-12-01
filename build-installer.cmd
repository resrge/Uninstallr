@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Build the Windows installer, push source, and publish its GitHub release.
rem PowerShell's execution policy override is limited to the spawned process.
set "UNINSTALLR_BUILD_EXIT=1"
set "UNINSTALLR_BUILD_PAUSE=1"
set "UNINSTALLR_BUILD_SKIP_DEPS="
set "UNINSTALLR_BUILD_MODE="
set "UNINSTALLR_GITHUB_OWNER=resrge"
set "UNINSTALLR_GITHUB_REPO=Uninstallr"

:parse_arguments
if "%~1"=="" goto arguments_ready
if /I "%~1"=="--no-pause" goto no_pause
if /I "%~1"=="--skip-dependencies" goto skip_dependencies
if /I "%~1"=="--local-only" goto local_only
if /I "%~1"=="--publish-only" goto publish_only
if /I "%~1"=="--help" goto show_help
echo Unknown option. Use build-installer.cmd --help for usage.
goto finish

:no_pause
set "UNINSTALLR_BUILD_PAUSE=0"
shift
goto parse_arguments

:skip_dependencies
set "UNINSTALLR_BUILD_SKIP_DEPS=-SkipDependencyInstall"
shift
goto parse_arguments

:local_only
if defined UNINSTALLR_BUILD_MODE goto mode_conflict
set "UNINSTALLR_BUILD_MODE=-LocalOnly"
shift
goto parse_arguments

:publish_only
if defined UNINSTALLR_BUILD_MODE goto mode_conflict
set "UNINSTALLR_BUILD_MODE=-PublishOnly"
shift
goto parse_arguments

:mode_conflict
echo Choose only one of --local-only and --publish-only.
goto finish

:show_help
echo Usage: build-installer.cmd [--no-pause] [--skip-dependencies] [--local-only]
echo        build-installer.cmd --publish-only [--no-pause]
echo.
echo Default: test and build, create public resrge/Uninstallr if needed,
echo          commit and push source, then publish the installer release.
echo --no-pause          Return immediately after the build for terminal or CI use.
echo --skip-dependencies Skip npm reinstall; still test and build with locked Cargo dependencies.
echo --local-only        Build the installer without GitHub checks or publication.
echo --publish-only      Retry publication of the unchanged successful default build.
echo.
echo Requires Windows x64, Node.js 22.12+, Rust 1.100.1 MSVC x64, and Inno Setup 7.0+.
echo Rust builds also require Microsoft C++ Build Tools and a Windows 10/11 SDK.
echo Build verification also requires Git for Windows.
echo Publishing requires GitHub CLI, authenticated to github.com as resrge.
echo Set UNINSTALLR_ISCC to the full path of ISCC.exe if it is installed elsewhere.
set "UNINSTALLR_BUILD_EXIT=0"
set "UNINSTALLR_BUILD_PAUSE=0"
goto finish

:arguments_ready
set "UNINSTALLR_BUILD_POWERSHELL=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if exist "%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe" set "UNINSTALLR_BUILD_POWERSHELL=%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%UNINSTALLR_BUILD_POWERSHELL%" goto powershell_missing
pushd "%~dp0"
if errorlevel 1 goto folder_failed
"%UNINSTALLR_BUILD_POWERSHELL%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build-and-publish.ps1" -GitHubOwner "%UNINSTALLR_GITHUB_OWNER%" -GitHubRepository "%UNINSTALLR_GITHUB_REPO%" %UNINSTALLR_BUILD_SKIP_DEPS% %UNINSTALLR_BUILD_MODE%
set "UNINSTALLR_BUILD_EXIT=%ERRORLEVEL%"
popd
goto finish

:powershell_missing
echo Windows PowerShell was not found. Run this builder on Windows.
goto finish

:folder_failed
echo The project folder could not be opened.
goto finish

:finish
echo.
if "%UNINSTALLR_BUILD_EXIT%"=="0" goto final_pause
echo Build or publication failed. Read the error above before trying again.

:final_pause
if "%UNINSTALLR_BUILD_PAUSE%"=="1" pause
endlocal & exit /b %UNINSTALLR_BUILD_EXIT%
