@echo off
cd /d "%~dp0"
set "EXE=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%EXE%" set "EXE=D:\AndroidProjects\GlomartApp\GlomartPC\.runtime\45.8.2\electron.exe"
if not exist "%EXE%" (echo Install Electron first & pause & exit /b 1)
start "Glomart Dispatch" "%EXE%" "%CD%"
