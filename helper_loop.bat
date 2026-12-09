@echo off
rem One extra helper that starts itself again if it stops (started by start_helpers.bat): %1 = helper number, %2 = Python,
rem %3 = worker.py, %4 = device option, %5 = name. What it prints goes to logs\helper_N.log too, so a stop can be explained.
rem It keeps going through restarts of the background; stop_background.bat (run by you) closes it for good.
setlocal
set PYTHONUNBUFFERED=1
cd /d "%~dp0"
if not exist logs mkdir logs
title Sim Horde helper %1
:again
echo %date% %time% starting>> logs\helper_%1.log
%2 %3 --helper %1 %~4 --name %5 >> logs\helper_%1.log 2>&1
echo %date% %time% stopped (exit code %errorlevel%); starting again in 30 seconds>> logs\helper_%1.log
timeout /t 30 >nul
goto again
