@echo off
title Sync EQL Reference Data
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\sync-reference-data.ps1"
if errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\sync-reference-data.ps1"
)
pause
