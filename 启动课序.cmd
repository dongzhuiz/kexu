@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Missing Python environment. See README.md for setup.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -X utf8 launch.py
if errorlevel 1 pause
