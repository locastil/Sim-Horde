@echo off
rem Fair hours test: working hours in three forms, under the new rule that no region may get worse; and the same
rem regional check for isolation and hardship. About 15-25 minutes on a graphics card. Nothing in the live world
rem changes. Results go to the backtest folder.
cd /d "%~dp0"
set PY=horde_env\Scripts\python.exe
if not exist "%PY%" set PY=..\LA-Sim\sim_env\Scripts\python.exe
if not exist "%PY%" set PY=python
"%PY%" hours_test.py
pause
