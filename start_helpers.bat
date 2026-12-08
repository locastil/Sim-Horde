@echo off
rem Several Sim Horde helpers on one graphics card, each in its own small window and each with its own worker key
rem (so each shows on the volunteers list as its own device). Run start_sim_horde.bat once first, to set things up.
rem To stop them all, close their windows.
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title Sim Horde - several helpers
set PY=horde_env\Scripts\python.exe
rem the worker runs from where the model files are: here in an installed app, public\ in the project folder
set W=worker.py
if not exist sim_kernel.py if exist public\sim_kernel.py set W=public\worker.py
if not exist horde_env\Lib\site-packages\torch if exist ..\LA-Sim\sim_env\Scripts\python.exe set PY=..\LA-Sim\sim_env\Scripts\python.exe
if not exist "%PY%" (
  echo Run start_sim_horde.bat once first: it sets up Python and PyTorch.
  pause
  exit /b 1
)

echo.
echo Graphics cards on this PC:
"%PY%" -c "import torch; [print(f'  {i+1}) {torch.cuda.get_device_name(i)} ({torch.cuda.get_device_properties(i).total_memory/2**30:.0f} GB)') for i in range(torch.cuda.device_count())] if torch.cuda.is_available() else print('  (none found: helpers will use the processor)')"
echo.
set CARD=
set /p CARD=Which card (its number, or press Enter for the one with the most memory)? 
set DEV=
if not defined CARD (
  "%PY%" -c "import torch; print(max(range(torch.cuda.device_count()), key=lambda i: torch.cuda.get_device_properties(i).total_memory) + 1 if torch.cuda.is_available() else 0)" > "%TEMP%\simhorde_card.txt"
  set /p CARD=<"%TEMP%\simhorde_card.txt"
)
if "!CARD!"=="0" (set DEV=--device cpu) else (set /a IDX=CARD-1 2>nul & set DEV=--device cuda:!IDX!)

:howmany
set N=
set /p N=How many helpers on it (1-10)? 
set /a N=N 2>nul
if !N! LSS 1 goto howmany
if !N! GTR 10 goto howmany

set NAME=
set /p NAME=Name for the volunteers list (Enter for anonymous): 
if not defined NAME set NAME=Anonymous desktop

for /l %%i in (1,1,!N!) do (
  if %%i==1 (set HN=!NAME!) else (set HN=!NAME! %%i)
  start "Sim Horde helper %%i" /min cmd /c ""%PY%" !W! --helper %%i !DEV! --name "!HN!" || pause"
  timeout /t 3 >nul
)
echo.
echo !N! helper(s) started, minimized on the taskbar. Close their windows to stop them.
pause
