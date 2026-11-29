@echo off
rem Loneliness test: should hardship wear away people's connections? Two rounds: US counties in states it never
rem saw, then a check that nothing that already works gets worse. About 10-20 minutes on a graphics card.
rem Nothing in the live world changes. Results go to the backtest folder.
cd /d "%~dp0"
set PY=horde_env\Scripts\python.exe
if not exist "%PY%" set PY=..\LA-Sim\sim_env\Scripts\python.exe
if not exist "%PY%" set PY=python
"%PY%" loneliness_test.py
pause
