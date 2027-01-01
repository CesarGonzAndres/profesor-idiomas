# Instala la voz natural (Pocket TTS, de Kyutai) en %APPDATA%\profesor-idiomas\tts y comprueba que hable.
# Corre en el procesador: no usa la tarjeta de video. Necesita Python 3.10 o superior.
# El servicio (server.js) la detecta y la arranca solo. Ejecutar desde la carpeta del repositorio:
#   powershell -ExecutionPolicy Bypass -File service\instalar-voz-natural.ps1
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:APPDATA 'profesor-idiomas\tts'
New-Item -ItemType Directory -Force $dir | Out-Null
$py = if (Get-Command py -ErrorAction SilentlyContinue) { 'py' } elseif (Get-Command python -ErrorAction SilentlyContinue) { 'python' } else { throw 'No hay Python. Instálalo (3.10 o superior) y vuelve a ejecutar.' }
if (-not (Test-Path "$dir\venv\Scripts\python.exe")) { & $py -m venv "$dir\venv"; if ($LASTEXITCODE -ne 0) { throw 'No pude crear el entorno de Python' } }
# Versiones probadas juntas (con tokenizers 1.x la voz no arranca)
& "$dir\venv\Scripts\python.exe" -m pip install --quiet pocket-tts==4.0.1 tokenizers==0.22.2
if ($LASTEXITCODE -ne 0) { throw 'Falló la instalación de Pocket TTS' }

$env:PYTHONUTF8 = '1'
$tests = @(
  @{ lang = 'french'; text = 'Bonjour ! Comment vas-tu aujourd''hui ? On commence la classe ?' },
  @{ lang = 'spanish'; text = 'Muy bien. Ahora repite conmigo.' }
)
foreach ($v in $tests) {
  $p = Start-Process -FilePath "$dir\venv\Scripts\pocket-tts.exe" -ArgumentList "serve --host 127.0.0.1 --port 8798 --language $($v.lang) --default-voice estelle" -WorkingDirectory $dir -PassThru -WindowStyle Hidden -RedirectStandardError "$dir\prueba.log"
  try {
    Write-Host "Arrancando $($v.lang) (la primera vez descarga el modelo)..."
    $ok = $false
    for ($i = 0; $i -lt 600; $i++) { Start-Sleep -Seconds 1; if ($p.HasExited) { throw "Se cerró al arrancar; mira $dir\prueba.log" }; curl.exe -s -o NUL http://127.0.0.1:8798/; if ($LASTEXITCODE -eq 0) { $ok = $true; break } }
    if (-not $ok) { throw 'No arrancó en 10 minutos' }
    $wav = Join-Path $dir "prueba-$($v.lang).wav"
    $t = curl.exe -s --fail --max-time 120 -o $wav -w '%{time_starttransfer} %{time_total}' --form-string "text=$($v.text)" http://127.0.0.1:8798/tts
    if ($LASTEXITCODE -ne 0 -or (Get-Item $wav).Length -lt 20000) { throw 'No generó audio' }
    Write-Host "Prueba $($v.lang) (primer audio, total en segundos): $t"
  } finally { if (-not $p.HasExited) { taskkill /pid $p.Id /T /F | Out-Null; $p.WaitForExit() } }
}
Write-Host 'Listo. Actualiza el repositorio y reinicia el servicio.'
