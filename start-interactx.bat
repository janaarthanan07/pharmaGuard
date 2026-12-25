@echo off
title INTERACTX Server
echo Starting INTERACTX Backend and Frontend on http://localhost:3000 ...
start "" http://localhost:3000
python "%~dp0back end\server.py"
pause
