@echo off
rem Uruchamia GRAFIT lokalnie i otwiera przegladarke. Nic nie instaluje.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\serve.ps1" -Open
pause
