@echo off
title ColdChain Platform Launcher
echo ========================================================
echo  Starting ColdChain Refrigerated Fleet Platform Services
echo ========================================================

echo [1/4] Starting AI/ML Service on port 8000...
start "ColdChain AI/ML Service (:8000)" cmd /k "cd /d "%~dp0ai-ml" && python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload"

echo [2/4] Starting Backend NestJS on port 4000...
start "ColdChain Backend API (:4000)" cmd /k "cd /d "%~dp0backend" && npm run start:dev"

echo [3/4] Starting IoT Hardware Simulator on port 3001...
start "ColdChain IoT Simulator (:3001)" cmd /k "cd /d "%~dp0iot" && npm run dev"

echo [4/4] Starting Driver and Fleet Frontend on port 3000...
start "ColdChain Frontend (:3000)" cmd /k "cd /d "%~dp0frontend" && npm run dev"

echo.
echo ========================================================
echo  All 4 services launched in separate windows!
echo   - Driver & Fleet Portal : http://localhost:3000
echo   - IoT Hardware Simulator: http://localhost:3001
echo   - NestJS Backend API    : http://localhost:4000
echo   - AI/ML FastAPI & Docs  : http://localhost:8000/docs
echo ========================================================
echo Press any key to close this launcher window (services keep running)...
pause >nul
