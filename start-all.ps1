Write-Host "========================================================" -ForegroundColor Cyan
Write-Host " Starting ColdChain Refrigerated Fleet Platform Services" -ForegroundColor Cyan
Write-Host "========================================================" -ForegroundColor Cyan

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "[1/4] Starting AI/ML Service on port 8000..." -ForegroundColor Yellow
Start-Process cmd -ArgumentList "/k cd /d `"$scriptDir\ai-ml`" && python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload"

Write-Host "[2/4] Starting Backend NestJS on port 4000..." -ForegroundColor Yellow
Start-Process cmd -ArgumentList "/k cd /d `"$scriptDir\backend`" && npm run start:dev"

Write-Host "[3/4] Starting IoT Hardware Simulator on port 3001..." -ForegroundColor Yellow
Start-Process cmd -ArgumentList "/k cd /d `"$scriptDir\iot`" && npm run dev"

Write-Host "[4/4] Starting Driver and Fleet Frontend on port 3000..." -ForegroundColor Yellow
Start-Process cmd -ArgumentList "/k cd /d `"$scriptDir\frontend`" && npm run dev"

Write-Host "`nAll 4 services successfully launched in dedicated terminals!" -ForegroundColor Green
Write-Host " - Driver & Fleet Portal : http://localhost:3000" -ForegroundColor White
Write-Host " - IoT Hardware Simulator: http://localhost:3001" -ForegroundColor White
Write-Host " - NestJS Backend API    : http://localhost:4000" -ForegroundColor White
Write-Host " - AI/ML FastAPI & Docs  : http://localhost:8000/docs" -ForegroundColor White
