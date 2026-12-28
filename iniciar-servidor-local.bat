@echo off
chcp 65001 >nul
setlocal
set "JAVA_EXE=C:\Program Files\Android\Android Studio\jbr\bin\java.exe"
if not exist "%JAVA_EXE%" (
    echo [ERRO] Java do Android Studio nao encontrado em: %JAVA_EXE%
    pause
    exit /b 1
)
echo Configurando tunel USB (adb reverse tcp:8080 tcp:8080)...
adb reverse tcp:8080 tcp:8080
echo Iniciando servidor local do Soldador IA...
"%JAVA_EXE%" "%~dp0local\SoldadorServer.java" "%~dp0.env"
pause
