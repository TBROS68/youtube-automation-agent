@echo off
rem Mo ung dung. Dong cua so nay la tat ung dung.
title Kenh Video
chcp 65001 >nul
set "PATH=%PATH%;%ProgramFiles%\nodejs"
rem Worker chay nen trong cung cua so, dong cua so la tat ca hai
start "" /b node "%~dp0..\scripts\worker.js"
node "%~dp0..\scripts\launch.js" %*
if errorlevel 1 pause
