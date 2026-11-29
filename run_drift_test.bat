@echo off
rem Drift test: does the world stay close to reality over ten years, or do countries spiral? Runs three versions of
rem the world engine for ten simulated years each, in a temporary folder, on this PC's graphics card. About 20-40
rem minutes. Nothing in the live world changes. Results go to the backtest folder.
cd /d "%~dp0"
set PY=horde_env\Scripts\python.exe
if not exist "%PY%" set PY=..\LA-Sim\sim_env\Scripts\python.exe
if not exist "%PY%" set PY=python
"%PY%" drift_test.py
pause
