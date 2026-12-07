# Windows PowerShell Script for Horizon Local Environment Startup

Write-Host "=== Starting Horizon Local Environment ===" -ForegroundColor Cyan

# 1. Start postgres database
Write-Host "Starting PostgreSQL container..." -ForegroundColor Yellow
Push-Location "$PSScriptRoot/server"
docker compose up -d
Pop-Location

# Local S3 defaults (match server/compose.yaml); values already set win
if (-not $env:AWS_ACCESS_KEY_ID) { $env:AWS_ACCESS_KEY_ID = 'horizon-local-access' }
if (-not $env:AWS_SECRET_ACCESS_KEY) { $env:AWS_SECRET_ACCESS_KEY = 'horizon-local-secret-only' }
if (-not $env:HORIZON_S3_ENDPOINT) { $env:HORIZON_S3_ENDPOINT = 'http://127.0.0.1:8333' }
if (-not $env:HORIZON_S3_PATH_STYLE_ACCESS) { $env:HORIZON_S3_PATH_STYLE_ACCESS = 'true' }
if (-not $env:HORIZON_S3_BUCKET) { $env:HORIZON_S3_BUCKET = 'horizon-files' }

# 2. Start Backend API
Write-Host "Starting backend Spring Boot application in a new window (http://localhost:8081)..." -ForegroundColor Yellow
Start-Process powershell -ArgumentList "-NoExit", "-Command", ".\mvnw.cmd spring-boot:run" -WorkingDirectory "$PSScriptRoot/server"

# 3. Start Frontend Client
Write-Host "Starting frontend React Vite application in a new window (http://localhost:5173)..." -ForegroundColor Yellow
Start-Process powershell -ArgumentList "-NoExit", "-Command", "npm run dev" -WorkingDirectory "$PSScriptRoot/client"

Write-Host "`nHorizon application is starting up!" -ForegroundColor Green
Write-Host "- Backend API: http://localhost:8081" -ForegroundColor Gray
Write-Host "- Frontend Dev Server: http://localhost:5173" -ForegroundColor Gray
Write-Host "Please check the newly opened PowerShell windows for service logs." -ForegroundColor Green
