@echo off
setlocal
cd /d "%~dp0"
echo Starting SmartXWeb GenAI (AI Service + Node Gateway + Vite Frontend)...

if exist "ai-service\venv\Scripts\python.exe" (
    "ai-service\venv\Scripts\python.exe" start_app.py
) else if exist "backend\venv\Scripts\python.exe" (
    "backend\venv\Scripts\python.exe" start_app.py
) else (
    python start_app.py
)

pause
endlocal
