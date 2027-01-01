# Profesor de idiomas por llamada

Web app estática (un solo `index.html`) para practicar speaking con un profesor de IA (francés por defecto; también chino, inglés, alemán, italiano, portugués y japonés: se añade uno nuevo en la tabla `LANGS` de `index.html`). Funciona en Chrome/Edge de Android y de escritorio (el reconocimiento de voz no existe en Firefox: allí se puede escribir).

## Motores
- **Claude Haiku 5.5** (por defecto, de pago por uso, ~1-2 centavos por sesión de 30 min).
- **Gemini** (capa gratuita; Google puede usar los datos).
- **Local** (Ollama / LM Studio en tu PC, gratis).

La clave de API se escribe en la app y se guarda solo en el `localStorage` del navegador. No hay claves en el código.

## Usar un LLM local en el mismo PC
1. Instala Ollama y descarga el modelo recomendado para una RTX 5070 Ti (16 GB de VRAM): `ollama pull gemma3:12b` (multilingüe, ocupa ~8 GB y deja espacio para la conversación). Alternativa más pesada: `gemma3:27b`, que no cabe entera en 16 GB y será más lenta. Con menos VRAM, usa `gemma3:4b`.
2. Permite el origen de la web (CORS). Con la web en `https://cesargonzandres.github.io`:
   - Windows: variable de usuario `OLLAMA_ORIGINS=https://cesargonzandres.github.io`, cierra Ollama desde la bandeja y ábrelo de nuevo.
   - macOS: `launchctl setenv OLLAMA_ORIGINS "https://cesargonzandres.github.io"` y reinicia Ollama.
   - Linux: `sudo systemctl edit ollama.service` -> `Environment="OLLAMA_ORIGINS=https://cesargonzandres.github.io"`, luego `daemon-reload` y `restart`.
   - LM Studio: activa "Enable CORS" en el servidor local.
3. En la app: motor "Local", URL `http://localhost:11434/v1`, modelo `gemma3:12b` (ya viene por defecto), clave vacía.
4. Si Chrome pide permiso de "acceso a la red local", acepta. Safari bloquea http desde una página https.

## OpenCode como respaldo (proxy local, Windows)
La API de OpenCode no admite llamadas directas desde una web (no responde al preflight CORS), así que se usa un proxy en tu PC.
1. Requiere Node 18+ (`node -v`).
2. Guarda tu clave de OpenCode en `%APPDATA%\profesor-idiomas\opencode.key` (un archivo de texto con solo la clave; fuera del repositorio). Alternativa: variable de entorno `OPENCODE_API_KEY`.
3. Ejecuta `proxy\iniciar-proxy.cmd` (o `node proxy\opencode-proxy.js`) y déjalo abierto.
4. En la app elige el motor **OpenCode (vía proxy local)**. URL `http://127.0.0.1:8787/v1`, modelo `claude-haiku-5-5` (cámbialo por cualquier id de https://opencode.ai/inference/v1/models; los modelos "free" de OpenCode solo funcionan dentro de OpenCode).

El proxy escucha solo en 127.0.0.1, rechaza cualquier petición cuyo origen no sea `https://cesargonzandres.github.io` y nunca expone la clave a la web.

## Servicio en el PC (acceso desde el celular)
`service/server.js` corre en el PC, responde con Ollama y usa OpenCode solo si Ollama falla. Publica una dirección HTTPS gratuita (cloudflared, sin cuenta) y la anuncia firmada en ntfy.sh; la app la descubre sola. Por ahora el acceso es abierto a quien tenga la URL; el inicio de sesión con Google está implementado pero apagado (`requireLogin` en `config.js` y en `%APPDATA%\profesor-idiomas\config.json`, más `allowedEmail` y `googleClientId`).
Secretos fuera del repositorio, en `%APPDATA%\profesor-idiomas`: `opencode.key` (solo la clave de OpenCode), `signing.json`, `secret.key`, `config.json`.
Límites: 20 mensajes/min por IP, 3 en paralelo, 1500 mensajes/día y 60 de OpenCode/día, cuerpo ≤ 100 KB, `max_tokens` ≤ 500, modelo fijado por el servicio.
Instalación (arranca solo con Windows): `powershell -ExecutionPolicy Bypass -File service\instalar.ps1`. Tras el primer arranque, `public-key.json` contiene la clave pública que va en `config.js` (`announceKey`).

## Voz natural (francés)

El PC del profesor genera la voz con [Pocket TTS](https://github.com/kyutai-labs/pocket-tts) (Kyutai), en el procesador. Se instala con `service\instalar-voz-natural.ps1`; el servicio la arranca solo. La velocidad sigue el nivel detectado. Si no está disponible, habla la voz del teléfono.
