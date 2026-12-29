@echo off
rem Mo ung dung. Dong cua so nay la tat ung dung.
title Kenh Video
chcp 65001 >nul
set "PATH=%PATH%;%ProgramFiles%\nodejs"
node "%~dp0..\scripts\launch.js" %*
if errorlevel 1 pause
