# Instala el detector de fin de turno (Smart Turn v3.2, 8,7 MB) en %APPDATA%\profesor-idiomas\turn.
# Usa el entorno de Python de la voz natural (instalar-voz-natural.ps1 primero). Corre en el procesador.
#   powershell -ExecutionPolicy Bypass -File service\instalar-turno.ps1
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:APPDATA 'profesor-idiomas'
$py = "$base\tts\venv\Scripts\python.exe"
if (-not (Test-Path $py)) { throw 'Primero ejecuta service\instalar-voz-natural.ps1' }
& $py -m pip install --quiet onnxruntime
if ($LASTEXITCODE -ne 0) { throw 'Falló la instalación de onnxruntime' }
New-Item -ItemType Directory -Force "$base\turn" | Out-Null
$model = "$base\turn\smart-turn.onnx"
if (-not (Test-Path $model) -or (Get-Item $model).Length -lt 8000000) {
  curl.exe -L --fail --retry 3 -o "$model.part" https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx
  if ($LASTEXITCODE -ne 0 -or (Get-Item "$model.part").Length -lt 8000000) { throw 'La descarga del modelo no se completó' }
  Move-Item -Force "$model.part" $model
}
$p = Start-Process -FilePath $py -ArgumentList "`"$PSScriptRoot\turn.py`" `"$model`" 8797" -PassThru -WindowStyle Hidden
try {
  $ok = $false
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Seconds 1; if ($p.HasExited) { throw 'El detector se cerró al arrancar' }; curl.exe -s -o NUL http://127.0.0.1:8797/; if ($LASTEXITCODE -eq 0) { $ok = $true; break } }
  if (-not $ok) { throw 'No arrancó' }
  Write-Host 'Listo. Reinicia el servicio.'
} finally { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force } }
