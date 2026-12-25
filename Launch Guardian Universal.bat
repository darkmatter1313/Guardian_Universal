@echo off
setlocal EnableExtensions
pushd "%~dp0" || exit /b 1

if not exist "serve.py" (
  echo [Guardian Universal] ERROR: serve.py was not found in "%CD%".
  echo Keep the entire Guardian-Universal folder together and run this launcher from inside it.
  pause
  popd
  exit /b 1
)

py -3 --version >nul 2>nul
if not errorlevel 1 (
  start "Guardian Universal Server" /min cmd /c "py -3 serve.py || pause"
  goto :open_browser
)

python --version >nul 2>nul
if not errorlevel 1 (
  start "Guardian Universal Server" /min cmd /c "python serve.py || pause"
  goto :open_browser
)

for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*" "%ProgramFiles%\Python3*") do (
  if exist "%%~fD\python.exe" (
    "%%~fD\python.exe" --version >nul 2>nul
    if not errorlevel 1 (
      start "Guardian Universal Server" /min cmd /c ""%%~fD\python.exe" serve.py || pause"
      goto :open_browser
    )
  )
)

echo [Guardian Universal] Python 3 was not found on PATH or in standard install folders.
echo Install Python 3 from https://www.python.org/downloads/
echo Be sure to check "Add python.exe to PATH" during installation.
echo.
pause
popd
exit /b 1

:open_browser
timeout /t 2 /nobreak >nul
start "" "http://localhost:8765"
popd
endlocal
