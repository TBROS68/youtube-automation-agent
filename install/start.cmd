@echo off
rem Mo ung dung. Dong cua so nay la tat ung dung.
title Kenh Video
chcp 65001 >nul
set "PATH=%PATH%;%ProgramFiles%\nodejs"
rem --with-worker: worker chay cung cua so, chi bat khi ung dung chua chay
node "%~dp0..\scripts\launch.js" --with-worker %*
if errorlevel 1 pause
