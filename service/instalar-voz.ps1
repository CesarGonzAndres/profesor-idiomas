# Instala la voz a texto (Whisper, de whisper.cpp) para el Profesor de idiomas.
# Descarga el programa y los modelos en %APPDATA%\profesor-idiomas\whisper y comprueba que transcriben.
# El servicio (server.js) lo detecta y lo arranca solo. Ejecutar desde la carpeta del repositorio:
#   powershell -ExecutionPolicy Bypass -File service\instalar-voz.ps1          (GPU NVIDIA; si falla, pasa a CPU)
#   powershell -ExecutionPolicy Bypass -File service\instalar-voz.ps1 -Cpu     (solo CPU)
param([switch]$Cpu)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$dir = Join-Path $env:APPDATA 'profesor-idiomas\whisper'
$release = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2'
$models = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'

function Get-File($url, $out, $minBytes) {
  if ((Test-Path $out) -and (Get-Item $out).Length -ge $minBytes) { return }
  Write-Host "Descargando $url"
  curl.exe -L --fail --retry 3 -o "$out.part" $url
  if ($LASTEXITCODE -ne 0 -or (Get-Item "$out.part").Length -lt $minBytes) { throw "La descarga de $url no se completó" }
  Move-Item -Force "$out.part" $out
}

function Install-Whisper($zip, $model, $modelBytes) {
  Get-Process whisper-server -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir*" } | Stop-Process -Force
  Start-Sleep -Seconds 1
  if (Test-Path "$dir\bin") { Remove-Item -Recurse -Force "$dir\bin" }
  Get-ChildItem $dir -Filter 'ggml-*.bin' -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne $model -and $_.Name -notlike '*silero*' } | Remove-Item -Force
  New-Item -ItemType Directory -Force $dir | Out-Null
  Get-File "$release/$zip" "$dir\$zip" 4000000
  Expand-Archive -Force "$dir\$zip" "$dir\bin"
  Get-File "$models/$model" "$dir\$model" $modelBytes
  Get-File 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin' "$dir\ggml-silero-v5.1.2.bin" 500000
}

function Test-Whisper($model) {
  $exe = (Get-ChildItem -Recurse "$dir\bin" -Filter whisper-server.exe | Select-Object -First 1).FullName
  if (-not $exe) { throw 'El paquete no trae whisper-server.exe' }
  # Frase de prueba generada con la voz de Windows
  $wav = Join-Path $env:TEMP 'pi-prueba.wav'
  Add-Type -AssemblyName System.Speech
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $s.SetOutputToWaveFile($wav, $fmt); $s.Speak('Hello, this is a short test of the voice service.'); $s.Dispose()
  $p = Start-Process -FilePath $exe -ArgumentList @('-m', "`"$dir\$model`"", '--host', '127.0.0.1', '--port', '8799') -WorkingDirectory (Split-Path $exe) -PassThru -WindowStyle Hidden
  try {
    for ($i = 0; $i -lt 90; $i++) { Start-Sleep -Seconds 1; if ($p.HasExited) { throw 'whisper-server se cerró al arrancar' }; curl.exe -s -o NUL http://127.0.0.1:8799/; if ($LASTEXITCODE -eq 0) { break } }
    $times = @()
    foreach ($n in 1..3) {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $out = curl.exe -s --fail --max-time 120 -F "file=@$wav" -F language=en -F response_format=json http://127.0.0.1:8799/inference
      if ($LASTEXITCODE -ne 0 -or "$out" -notmatch 'test') { throw "No transcribió bien: $out" }
      $times += $sw.ElapsedMilliseconds
    }
    Write-Host "Transcripción correcta. Tiempos (ms): $($times -join ', ')   $out"
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { nvidia-smi --query-gpu=memory.used,memory.total --format=csv }
  } finally { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force } }
}

$gpu = -not $Cpu
if ($gpu) {
  try {
    Install-Whisper 'whisper-cublas-12.4.0-bin-x64.zip' 'ggml-large-v3-turbo-q5_0.bin' 500000000
    Test-Whisper 'ggml-large-v3-turbo-q5_0.bin'
  } catch { Write-Host "La versión para GPU falló ($($_.Exception.Message)). Paso a la versión para CPU."; $gpu = $false }
}
if (-not $gpu) {
  Install-Whisper 'whisper-bin-x64.zip' 'ggml-small-q5_1.bin' 150000000
  Test-Whisper 'ggml-small-q5_1.bin'
}
Write-Host "Listo ($(if ($gpu) { 'GPU' } else { 'CPU' })). El servicio lo arranca solo; actualiza el repositorio y reinicia el servicio."
