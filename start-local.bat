@echo off
title EQL Inventory Cleaner
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local.ps1"
if errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local.ps1"
)
pause
