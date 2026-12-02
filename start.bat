@echo off
REM Start simple-mcp-bridge on Windows.
REM All arguments are forwarded to `npm start -- <args>`, e.g. start.bat --test
setlocal

pushd "%~dp0" || exit /b 1

call npm start -- %*
set "EXIT_CODE=%ERRORLEVEL%"

popd
exit /b %EXIT_CODE%
