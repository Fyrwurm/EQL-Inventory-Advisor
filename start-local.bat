@echo off
title EQ Legends Inventory Advisor
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local.ps1"
if errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local.ps1"
)
pause
