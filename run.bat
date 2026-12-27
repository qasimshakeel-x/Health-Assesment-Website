@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

rem ============================================================
rem  AI Longevity Platform - full local run (DB + ML + BE + FE)
rem  Har Windows device par chalega: Python, venv, packages,
rem  Node modules aur database khud set up ho jate hain.
rem
rem  Usage:  run.bat            (sab services, koi extra window nahi)
rem          run.bat retrain    (ML models dobara train karo)
rem          run.bat stop       (Postgres + Backend + Frontend band karo)
rem          run.bat status     (kaunsi services chal rahi hain)
rem ============================================================

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "PY=%ROOT%\.venv\Scripts\python.exe"
set "VENV_NEW=0"

if not exist "%ROOT%logs" mkdir "%ROOT%logs"

rem ------------------------------------------------------------
rem  1) Python venv (missing ya dusre device ka ho to naya banao)
rem ------------------------------------------------------------
set "VENV_OK=0"
if exist "%PY%" (
    "%PY%" -c "import sys" >nul 2>&1
    if not errorlevel 1 set "VENV_OK=1"
)

if "%VENV_OK%"=="0" (
    if exist "%ROOT%\.venv" (
        echo Purana .venv is device par kaam nahi karta - naya ban raha hai...
        rmdir /s /q "%ROOT%\.venv"
    )
    set "PYBOOT="
    py -3.12 -c "import sys" >nul 2>&1
    if not errorlevel 1 set "PYBOOT=py -3.12"
    if not defined PYBOOT (
        py -3 -c "import sys" >nul 2>&1
        if not errorlevel 1 set "PYBOOT=py -3"
    )
    if not defined PYBOOT (
        python -c "import sys" >nul 2>&1
        if not errorlevel 1 set "PYBOOT=python"
    )
    if not defined PYBOOT (
        echo [ERROR] Python nahi mila.
        echo         https://www.python.org/downloads/ se Python 3.12 install karein
        echo         aur install ke waqt "Add python.exe to PATH" tick karein.
        pause
        exit /b 1
    )
    echo Python venv ban raha hai...
    !PYBOOT! -m venv "%ROOT%\.venv"
    if errorlevel 1 (
        echo [ERROR] venv banane mein fail hua.
        pause
        exit /b 1
    )
    set "VENV_NEW=1"
)

if "%VENV_NEW%"=="1" (
    echo [OK] Python venv naya bana.
) else (
    echo [OK] Python venv pehle se maujood hai.
)

rem ------------------------------------------------------------
rem  2) Python packages (ek dafa install, phir skip)
rem ------------------------------------------------------------
set "NEED_PKGS=0"
if "%VENV_NEW%"=="1" set "NEED_PKGS=1"
"%PY%" -c "import fastapi, uvicorn, sqlalchemy, pgserver" >nul 2>&1
if errorlevel 1 set "NEED_PKGS=1"

if "%NEED_PKGS%"=="1" (
    echo Python packages install ho rahe hain ^(pehli baar 5-10 min^)...
    "%PY%" -m pip install --upgrade pip
    "%PY%" -m pip install -r "%ROOT%\backend\requirements.txt"
    if errorlevel 1 (
        echo [ERROR] pip install fail hua. Internet check karein.
        pause
        exit /b 1
    )
    "%PY%" -m pip install pgserver
    if errorlevel 1 (
        echo [ERROR] pgserver install fail hua.
        pause
        exit /b 1
    )
)

if "%NEED_PKGS%"=="1" (
    echo [OK] Python packages install ho gaye.
) else (
    echo [OK] Python packages pehle se installed hain - skip.
)

rem ------------------------------------------------------------
rem  3) .env (missing ho to example se banao + random JWT secret)
rem ------------------------------------------------------------
if not exist "%ROOT%\.env" (
    if exist "%ROOT%\.env.example" (
        copy /y "%ROOT%\.env.example" "%ROOT%\.env" >nul
        "%PY%" -c "import pathlib,secrets;p=pathlib.Path(r'%ROOT%\.env');t=p.read_text(encoding='utf-8');p.write_text(t.replace('JWT_SECRET=change-me-in-production','JWT_SECRET='+secrets.token_urlsafe(48)),encoding='utf-8')"
        echo .env banaya gaya ^(random JWT secret ke saath^).
        set "ENV_NEW=1"
    )
)
if not defined ENV_NEW echo [OK] .env pehle se maujood hai.

if /i "%~1"=="stop" (
    "%PY%" "db\start_services.py" stop
    exit /b %errorlevel%
)
if /i "%~1"=="status" (
    "%PY%" "db\start_services.py" status
    exit /b %errorlevel%
)

rem ------------------------------------------------------------
rem  4) Node.js + frontend dependencies
rem ------------------------------------------------------------
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js nahi mila. https://nodejs.org/ se LTS version install karein.
    pause
    exit /b 1
)
where npm >nul 2>&1
if errorlevel 1 (
    echo [ERROR] npm nahi mila. Node.js dobara install karein.
    pause
    exit /b 1
)

if exist "%ROOT%\frontend\node_modules" (
    echo [OK] Node modules pehle se installed hain - skip.
) else (
    echo Frontend dependencies install ho rahi hain...
    pushd "%ROOT%\frontend"
    call npm install
    if errorlevel 1 (
        popd
        echo [ERROR] npm install fail hua. Internet check karein.
        pause
        exit /b 1
    )
    popd
)

rem ------------------------------------------------------------
rem  5) Environment (local Postgres via pgserver, Docker ki zarurat nahi)
rem ------------------------------------------------------------
set "DATABASE_URL=postgresql://postgres@127.0.0.1:5432/longevity_platform"
set "REDIS_HOST=127.0.0.1"
set "REDIS_PORT=6379"
set "FRONTEND_URL=http://localhost:3000"

rem ------------------------------------------------------------
rem  6) PostgreSQL
rem ------------------------------------------------------------
set "PGBIN="
"%PY%" -c "from pgserver._commands import POSTGRES_BIN_PATH; print(POSTGRES_BIN_PATH)" > "%TEMP%\pgbin_path.txt" 2>nul
if errorlevel 1 (
    echo [ERROR] pgserver ka Postgres nahi mila.
    echo         Chalao: .venv\Scripts\pip install pgserver
    pause
    exit /b 1
)
set /p PGBIN=<"%TEMP%\pgbin_path.txt"
del "%TEMP%\pgbin_path.txt" >nul 2>&1

if not exist "%ROOT%\.pgdata\PG_VERSION" (
    echo Postgres data dir init ho raha hai...
    "%PGBIN%\initdb.exe" -D "%ROOT%\.pgdata" -U postgres -A trust -E UTF8 >nul
    if errorlevel 1 (
        echo [ERROR] initdb fail hua.
        pause
        exit /b 1
    )
)

rem  Postgres ko launcher console se ALAG (detached) start karo, warna cmd band
rem  hone ya Ctrl+C pe DB band ho jata hai. Python helper DETACHED_PROCESS use karta hai.
"%PY%" "db\start_postgres.py" "%PGBIN%" "%ROOT%\.pgdata" "%ROOT%logs\postgres.log"
if errorlevel 1 (
    echo [ERROR] Postgres start nahi hua. Details: logs\postgres.log
    pause
    exit /b 1
)

"%PGBIN%\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='longevity_platform'" > "%TEMP%\dbcheck.txt" 2>nul
findstr /x "1" "%TEMP%\dbcheck.txt" >nul 2>&1
if errorlevel 1 (
    echo Database ban raha hai: longevity_platform
    "%PGBIN%\createdb.exe" -h 127.0.0.1 -p 5432 -U postgres longevity_platform
)
del "%TEMP%\dbcheck.txt" >nul 2>&1

echo Tables aur admin/manager accounts seed ho rahe hain...
"%PY%" "db\seed.py"
if errorlevel 1 (
    echo [ERROR] DB seed fail hua.
    pause
    exit /b 1
)

rem ------------------------------------------------------------
rem  7) ML models (train sirf tab jab missing hon ya "retrain" diya ho)
rem ------------------------------------------------------------
set "TRAIN="
if /i "%~1"=="retrain" set "TRAIN=1"
dir /b "%ROOT%\ml\models\*.joblib" >nul 2>&1
if errorlevel 1 set "TRAIN=1"
if defined TRAIN (
    echo ML models train ho rahe hain ^(thoda time lagega^)...
    "%PY%" -m ml.train --all
    if errorlevel 1 (
        echo [ERROR] ML training fail hui.
        pause
        exit /b 1
    )
) else (
    echo ML models mojood hain ^(train skip^). Retrain ke liye: run.bat retrain
)

rem ------------------------------------------------------------
rem  8) Backend + Frontend: bina kisi extra cmd window ke, hidden console mein.
rem  Sab output logs\*.log mein jata hai; pehle se chal rahe hon to skip.
rem ------------------------------------------------------------
echo Backend  -^> http://localhost:8000  ^(docs: /docs^)
echo Frontend -^> http://localhost:3000

"%PY%" "db\start_services.py" start
if errorlevel 1 (
    echo [ERROR] Services start nahi huin. Details: logs\backend.log, logs\frontend.log, logs\postgres.log
    pause
    exit /b 1
)

start "" "http://localhost:3000"

echo.
echo Sab services ready hain - koi extra cmd window nahi khula.
echo Logs: logs\backend.log  ^|  logs\frontend.log  ^|  logs\postgres.log
echo Sab band karne ke liye chalao: run.bat stop
endlocal
