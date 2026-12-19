@echo off
rem Double-click ONCE on the server that runs the Unit History sync (the one that reaches APP02).
rem Adds Carswell-OEI (CARGR) to the hourly sync and sends their history now.
title Add Carswell to Unit History
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Carswell-UnitHistory.ps1"
if %ERRORLEVEL% EQU 0 (echo. & echo  DONE - Carswell serial history is set up.) else (echo. & echo  FAILED - see the message above.)
echo.
pause
