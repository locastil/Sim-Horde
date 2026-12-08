@echo off
rem Renames the extra helpers on the volunteers list (start_helpers.bat): "Anonymous desktop 2", 3... become "NAME 2", 3...
rem All their pieces and hours stay with them. Safe while everything runs.
cd /d "%~dp0"
set PY=python
if exist ..\LA-Sim\sim_env\Scripts\python.exe set PY=..\LA-Sim\sim_env\Scripts\python.exe
if exist horde_env\Lib\site-packages\torch set PY=horde_env\Scripts\python.exe
set OLD=Anonymous desktop
set /p OLD=Their name now (Enter for "Anonymous desktop"): 
set NEW=
set /p NEW=New name: 
if not defined NEW exit /b
for /l %%i in (2,1,10) do "%PY%" rename_volunteer.py "%OLD% %%i" "%NEW% %%i"
pause
