@echo off
rem Redistribution test: who gets the gains from growth, and does it matter for happiness? Four versions on real
rem 2015-2023 conditions, three rounds. About 10-15 minutes on a graphics card. Nothing in the live world changes.
rem Results go to the backtest folder.
cd /d "%~dp0"
set PY=horde_env\Scripts\python.exe
if not exist "%PY%" set PY=..\LA-Sim\sim_env\Scripts\python.exe
if not exist "%PY%" set PY=python
"%PY%" redistribution_test.py
pause
