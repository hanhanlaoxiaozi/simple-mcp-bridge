@echo off
setlocal
node "%~dp0ssh-host-create.mjs" %*
exit /b %ERRORLEVEL%
