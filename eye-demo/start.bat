@echo off
rem Starts the Dr Darwin Eye demo on http://localhost:5050 (works offline)
cd /d "%~dp0"
"..\dr-darwin\eye\.venv\Scripts\python.exe" server.py
