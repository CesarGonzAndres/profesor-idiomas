# Instala el servicio del Profesor de idiomas para que arranque solo al iniciar sesión en Windows.
# Ejecutar en PowerShell desde la carpeta del repositorio:  powershell -ExecutionPolicy Bypass -File service\instalar.ps1
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:APPDATA 'profesor-idiomas'
New-Item -ItemType Directory -Force $dir | Out-Null

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Falta Node.js 18+: winget install OpenJS.NodeJS.LTS'; exit 1 }
if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
  Write-Host 'Instalando cloudflared (túnel gratuito, sin cuenta)...'
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  Write-Host 'Cierra y abre PowerShell si no encuentra cloudflared, y vuelve a ejecutar este script.'
}
if (-not (Test-Path (Join-Path $dir 'config.json'))) {
  node (Join-Path $PSScriptRoot 'server.js')   # crea config.json de ejemplo y sale
  Write-Host "Edita $dir\config.json (correo permitido, googleClientId y ntfyTopic) y vuelve a ejecutar este script."
  exit 1
}

$server = Join-Path $PSScriptRoot 'server.js'
$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\profesor-idiomas.vbs'
$cmd = 'cmd /c node ""' + $server + '"" >> ""' + $dir + '\service.log"" 2>&1'
Set-Content -Path $startup -Encoding ASCII -Value ('CreateObject("Wscript.Shell").Run "' + $cmd + '", 0, False')
Write-Host "Arranque automático creado: $startup"
Start-Process wscript.exe -ArgumentList ('"' + $startup + '"')
Write-Host "Servicio iniciado. Registro: $dir\service.log   Clave pública de firma: $dir\public-key.json"
