// Servicio del Profesor de idiomas (corre en el PC de Cesar).
// - Responde con Ollama (gratis) y usa OpenCode solo si Ollama falla.
// - Convierte la voz en texto con Whisper (whisper.cpp) en este PC, para que la llamada funcione igual en cualquier navegador. El audio no se guarda.
// - Solo acepta a quien entre con Google y sea el correo permitido.
// - Se publica con un túnel HTTPS gratuito (cloudflared) y anuncia su dirección firmada.
// - Las claves y el correo permitido viven en %APPDATA%\profesor-idiomas, nunca en el repositorio.
// Sin dependencias: Node 18+.
'use strict';
const http = require('http'), https = require('https'), fs = require('fs'), os = require('os'), path = require('path');
const crypto = require('crypto'), { spawn } = require('child_process');

const DIR = process.env.PI_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'profesor-idiomas');
fs.mkdirSync(DIR, { recursive: true });
const log = (...a) => console.log(new Date().toISOString(), ...a);
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return d; } };
const writeJSON = (f, v) => fs.writeFileSync(path.join(DIR, f), JSON.stringify(v, null, 2));

// ---------- Configuración ----------
const cfgPath = path.join(DIR, 'config.json');
if (!fs.existsSync(cfgPath)) writeJSON('config.json', { requireLogin: false });
// El tema de anuncio sale de la configuración pública de la app (config.js), así no hay nada que copiar a mano
function appTopic() { try { return /ntfyTopic:\s*'([^']+)'/.exec(fs.readFileSync(path.join(__dirname, '..', 'config.js'), 'utf8'))[1]; } catch { return ''; } }
const cfg = Object.assign({
  port: 8787, allowedOrigin: 'https://cesargonzandres.github.io',
  ollamaUrl: 'http://127.0.0.1:11434/v1/chat/completions', ollamaModel: 'gemma3:12b',
  opencodeUrl: 'https://opencode.ai/inference/openai/v1/chat/completions', opencodeModel: 'claude-haiku-5-5',
  opencodeDailyCap: 120, dailyCap: 1500, requireLogin: false, perIpPerMinute: 20, maxConcurrent: 3, sessionDays: 30, tunnel: true, logConversations: true, devDailyCap: 250, devOpencodeCap: 60, logKeepDays: 90, logMaxMB: 200,
  certsUrl: 'https://www.googleapis.com/oauth2/v3/certs',
  // Voz natural: Pocket TTS (Kyutai), corre en el procesador (service/instalar-voz-natural.ps1). ttsUrl apunta a uno ya en marcha.
  ttsDir: path.join(DIR, 'tts'), ttsPort: 8789, ttsUrls: {}, ttsModels: { fr: 'french', es: 'spanish' }, ttsVoice: 'estelle', ttsPerIpPerMinute: 90, ttsDailyChars: 400000, devTtsChars: 100000,
  // Whisper: programa y modelo en la carpeta de datos (service/instalar-voz.ps1). whisperUrl apunta a uno ya en marcha.
  whisperDir: path.join(DIR, 'whisper'), whisperPort: 8788, whisperUrl: '', whisperArgs: [], sttDailyCap: 12000, devSttCap: 3000, sttPerIpPerMinute: 90,
  // Fin de turno (service/turn.py): modelo en la carpeta de datos, Python el de la voz natural
  turnModel: path.join(DIR, 'turn', 'smart-turn.onnx'), turnPort: 8791, turnUrl: ''
}, readJSON('config.json', {}));
const allowedEmail = String(cfg.allowedEmail || '').toLowerCase();
if (!cfg.ntfyTopic) cfg.ntfyTopic = appTopic();

const secretPath = path.join(DIR, 'secret.key');
if (!fs.existsSync(secretPath)) fs.writeFileSync(secretPath, crypto.randomBytes(32).toString('hex'));
const SECRET = fs.readFileSync(secretPath, 'utf8').trim();

// Clave de firma para anunciar la dirección del túnel (la parte pública va en la app)
let signing = readJSON('signing.json', null);
if (!signing) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  signing = { private: privateKey.export({ format: 'jwk' }), public: publicKey.export({ format: 'jwk' }) };
  writeJSON('signing.json', signing);
}
writeJSON('public-key.json', { kty: 'EC', crv: 'P-256', x: signing.public.x, y: signing.public.y });
const signKey = crypto.createPrivateKey({ key: signing.private, format: 'jwk' });
const sign = data => crypto.sign('sha256', Buffer.from(data), { key: signKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');

const opencodeKey = () => (process.env.OPENCODE_API_KEY || (() => { try { return fs.readFileSync(path.join(DIR, 'opencode.key'), 'utf8'); } catch { return ''; } })()).trim();

// ---------- Uso diario ----------
let usage = readJSON('usage.json', { date: '', total: 0, opencode: 0 });
function bumpUsage(kind) {
  const d = new Date().toISOString().slice(0, 10);
  if (usage.date !== d) usage = { date: d, total: 0, opencode: 0, devs: {} };
  if (kind) { usage.total++; if (kind === 'opencode') usage.opencode++; writeJSON('usage.json', usage); }
  return usage;
}

// ---------- Utilidades ----------
const b64uJSON = s => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
function request(urlStr, { method = 'GET', headers = {}, body, timeout = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr), lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(u, { method, headers: { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) }, timeout }, r => {
      const chunks = []; r.on('data', c => chunks.push(c)); r.on('end', () => resolve({ status: r.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
    if (body) req.write(body); req.end();
  });
}
function readBody(req, limit, raw) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(raw ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8'))); req.on('error', reject);
  });
}
const hits = new Map();
function limited(key, max) {
  const now = Date.now(), arr = (hits.get(key) || []).filter(t => now - t < 60000);
  if (arr.length >= max) { hits.set(key, arr); return true; }
  arr.push(now); hits.set(key, arr); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 60000)) hits.delete(k); }, 60000).unref();

// ---------- Google ----------
let certs = { at: 0, keys: [] };
async function googleKeys() {
  if (certs.keys.length && Date.now() - certs.at < 3600e3) return certs.keys;
  const r = await request(cfg.certsUrl, { timeout: 10000 });
  certs = { at: Date.now(), keys: JSON.parse(r.text).keys || [] };
  return certs.keys;
}
async function verifyGoogle(idToken) {
  const [h, p, s] = String(idToken).split('.');
  if (!h || !p || !s) throw new Error('formato');
  const header = b64uJSON(h), payload = b64uJSON(p);
  const jwk = (await googleKeys()).find(k => k.kid === header.kid);
  if (header.alg !== 'RS256' || !jwk) throw new Error('clave');
  if (!crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'))) throw new Error('firma');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss)) throw new Error('iss');
  if (payload.aud !== cfg.googleClientId) throw new Error('aud');
  if (payload.exp * 1000 < Date.now()) throw new Error('expirado');
  if (payload.email_verified !== true && payload.email_verified !== 'true') throw new Error('correo sin verificar');
  if (String(payload.email).toLowerCase() !== allowedEmail) throw new Error('correo no permitido');
  return payload.email;
}
function makeSession(email) {
  const body = Buffer.from(JSON.stringify({ e: email, x: Date.now() + cfg.sessionDays * 864e5 })).toString('base64url');
  return 'v1.' + body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
}
function checkSession(tok) {
  const [v, body, mac] = String(tok || '').split('.');
  if (v !== 'v1' || !body || !mac) return false;
  const good = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return false;
  const p = b64uJSON(body);
  return p.x > Date.now() && !!allowedEmail && String(p.e).toLowerCase() === allowedEmail;
}

// ---------- Conversación ----------
let inflight = 0, warmAt = 0;
function cleanBody(raw) {
  const b = JSON.parse(raw);
  if (!Array.isArray(b.messages) || !b.messages.length || b.messages.length > 40) throw new Error('mensajes');
  const messages = b.messages.map(m => {
    if (!['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || m.content.length > 8000) throw new Error('mensaje');
    return { role: m.role, content: m.content };
  });
  return { messages, max_tokens: Math.min(Number(b.max_tokens) || 400, 500), stream: false };
}
// preferOpencode: la app lo pide en B1/B2 (Haiku). Sigue limitado por opencodeDailyCap; al agotarse o fallar, responde Gemma
async function chat(clean, preferOpencode) {
  const post = (url, model, headers) => request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ ...clean, model, ...(/claude/.test(model) ? { max_tokens: clean.max_tokens + 1000 } : {}) }), timeout: 90000 });
  if (preferOpencode && opencodeKey() && bumpUsage().opencode < cfg.opencodeDailyCap) {
    bumpUsage('opencode');   // se reserva antes de llamar, para que las peticiones simultáneas no pasen el tope
    try { const r = await post(cfg.opencodeUrl, cfg.opencodeModel, { authorization: 'Bearer ' + opencodeKey() }); if (r.status === 200) return { ...r, engine: 'opencode' }; log('OpenCode (preferido) respondió', r.status); } catch (e) { log('OpenCode (preferido) falló:', e.message); }
  }
  try {
    const r = await post(cfg.ollamaUrl, cfg.ollamaModel, {});
    if (r.status < 500 && r.status !== 404 && r.status !== 429) { bumpUsage('ollama'); return { ...r, engine: 'ollama' }; }
    log('Ollama respondió', r.status);
  } catch (e) { log('Ollama falló:', e.message); }
  const key = opencodeKey(), u = bumpUsage();
  if (key && u.opencode < cfg.opencodeDailyCap) {
    try { const r = await post(cfg.opencodeUrl, cfg.opencodeModel, { authorization: 'Bearer ' + key }); bumpUsage('opencode'); return { ...r, engine: 'opencode' }; }
    catch (e) { log('OpenCode falló:', e.message); }
  }
  return { status: 503, text: JSON.stringify({ error: { message: 'El profesor no está disponible ahora mismo (el modelo del PC no responde).' } }), engine: 'none' };
}

// ---------- Voz a texto (Whisper local) ----------
let vadOn = false, sttWorked = false, silent500 = 0, whisperChild = null, sttReady = false, sttQueue = 0, sttChain = Promise.resolve();
const whisperBase = cfg.whisperUrl || 'http://127.0.0.1:' + cfg.whisperPort;
function findFile(dir, test, depth = 3) {
  let found = [];
  try { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, f.name); if (f.isDirectory()) { if (depth) found = found.concat(findFile(full, test, depth - 1)); } else if (test(f.name)) found.push(full); } } catch {}
  return found;
}
async function startWhisper() {
  if (cfg.whisperUrl) return;
  // Si quedó uno de un arranque anterior, se usa ese
  try { await request(whisperBase + '/', { timeout: 2000 }); setTimeout(startWhisper, 60000).unref(); return; } catch {}
  const exe = findFile(cfg.whisperDir, n => /^whisper-server(\.exe)?$/i.test(n))[0];
  // Si hay varios modelos, el más grande
  const model = findFile(cfg.whisperDir, n => /^ggml-.*\.bin$/i.test(n) && !/silero/i.test(n)).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
  if (!exe || !model) { setTimeout(startWhisper, 60000).unref(); return; }   // aún no está instalado
  const vad = findFile(cfg.whisperDir, n => /^ggml-.*silero.*\.bin$/i.test(n)).find(f => fs.statSync(f).size > 500000);   // detector de voz: descarta el ruido antes de transcribir
  let done = false;
  const again = why => { if (done) return; done = true; sttReady = false; log('Whisper se cerró (' + why + '); reintento en 30 s'); setTimeout(startWhisper, 30000).unref(); };
  let c; vadOn = !!vad; sttWorked = false; silent500 = 0;
  try { c = spawn(exe, ['-m', model, '--host', '127.0.0.1', '--port', String(cfg.whisperPort), ...(vad ? ['--vad', '--vad-model', vad] : []), ...cfg.whisperArgs], { windowsHide: true, stdio: 'ignore', cwd: path.dirname(exe) }); }
  catch (e) { return again(e.message); }
  log('Whisper iniciado:', path.basename(model));
  c.on('error', e => again(e.message)); c.on('exit', code => again('código ' + code));
  whisperChild = c;
}
async function probeWhisper() {
  try { const r = await request(whisperBase + '/', { timeout: 3000 }); const ok = r.status < 500; if (ok !== sttReady) log(ok ? 'Voz a texto lista' : 'Voz a texto no disponible'); sttReady = ok; }
  catch { if (sttReady) log('Voz a texto no responde'); sttReady = false; }
}
// Sin pista de contexto salvo en chino (para que escriba en caracteres simplificados):
// la pista con muletillas hacía que en el PC cambiara o se comiera palabras.
const HINTS = { zh: '以下是普通话的句子。' };
// Frases que Whisper inventa cuando solo hay ruido
const GHOST = /^\s*[\[(♪*].*[\])♪*]\s*$|sous-titr|amara\.org|subt[ií]tulos|untertitel|sottotitoli|legendas|thank(s| you) for watching|merci d'avoir regardé|字幕|ご視聴|普通话的句子|日本語の会話/i;
// Con ruido, Whisper a veces repite lo mismo sin parar
const looped = t => /([\p{L}\p{N}]+)(?:[\s,.!?…-]+\1){6,}/iu.test(t) || /(.{2,30}?)\1{6,}/u.test(t);
// Si el alumno puede preguntar en su idioma (alt), primero se deja que Whisper detecte cuál es.
// Solo se acepta otro idioma si está bastante seguro: un alumno con mal acento no debe cambiar de idioma.
async function transcribeAny(wav, lang, alts) {
  if (!alts.length) return { ...await transcribe(wav, lang), lang };
  const auto = await transcribe(wav, 'auto'), p = auto.probs || {};
  const best = alts.reduce((a, b) => (p[b] || 0) > (p[a] || 0) ? b : a);
  if (auto.text && (p[best] || 0) >= 0.7 && (p[best] || 0) > (p[lang] || 0)) return { ...auto, lang: best };
  if (auto.text && (p[lang] || 0) >= 0.7 && !HINTS[lang]) return { ...auto, lang };   // ya está bien transcrito
  return { ...await transcribe(wav, lang), lang };
}
async function transcribe(wav, lang) {
  const b = 'pi' + crypto.randomBytes(12).toString('hex');
  const field = (n, v) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`);
  const body = Buffer.concat([field('language', lang), field('response_format', 'verbose_json'), field('temperature', '0.0'), field('temperature_inc', '0.0'), field('suppress_nst', 'true'), field('beam_size', '5'), ...(HINTS[lang] ? [field('prompt', HINTS[lang])] : []),
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n`), wav, Buffer.from(`\r\n--${b}--\r\n`)]);
  const r = await request(whisperBase + '/inference', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=' + b }, body, timeout: 30000 });
  // Con el detector de voz, whisper-server responde 500 a un audio sin voz mientras no haya transcrito nada todavía
  if (r.status === 500 && vadOn && !sttWorked && ++silent500 <= 5) return { text: '', confidence: 0 };
  if (r.status !== 200) throw new Error('whisper ' + r.status);
  sttWorked = true;
  const j = JSON.parse(r.text);
  const segs = Array.isArray(j.segments) ? j.segments : null;
  // Solo se descarta lo que casi seguro no es voz: un alumno que pronuncia mal tiene baja confianza y no debe perder palabras
  const good = segs ? segs.filter(s => !((s.no_speech_prob > 0.6 && s.avg_logprob < -0.5) || (s.no_speech_prob > 0.2 && s.avg_logprob < -1.3) || GHOST.test(s.text || '') || looped(s.text || ''))) : null;
  if (segs && good.length < segs.length) log('Whisper: descarté', segs.length - good.length, 'de', segs.length, 'trozos', JSON.stringify(segs.filter(s => !good.includes(s)).map(s => [Math.round(s.avg_logprob * 100) / 100, Math.round(s.no_speech_prob * 100) / 100])));
  let text = (good ? good.map(s => s.text).join('') : String(j.text || '')).replace(/\s+/g, ' ').trim();
  if (GHOST.test(text) || looped(text) || text === HINTS[lang] || !/[\p{L}\p{N}]/u.test(text)) text = '';
  const probs = good ? good.map(s => s.avg_logprob).filter(Number.isFinite) : [];
  const confidence = text && probs.length ? Math.max(0.01, Math.min(1, Math.exp(probs.reduce((a, x) => a + x, 0) / probs.length))) : 0;
  return { text, confidence: Math.round(confidence * 100) / 100, ...(lang === 'auto' ? { probs: j.language_probabilities } : {}) };
}

const stopWhisper = () => { try { whisperChild && whisperChild.kill(); } catch {} };
process.on('exit', stopWhisper);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stopWhisper(); process.exit(0); });   // la voz natural se cierra en 'exit'

// ---------- Texto a voz natural (Pocket TTS, en el procesador: no ocupa la tarjeta de video) ----------
// Un proceso por idioma, con la misma voz: así la profesora también dice las explicaciones en español
const ttsVoices = Object.entries(cfg.ttsModels).map(([lang, model], i) => ({ lang, model, port: cfg.ttsPort + i, base: cfg.ttsUrls[lang] || 'http://127.0.0.1:' + (cfg.ttsPort + i), ready: false, child: null }));
let ttsActive = 0;
const ttsLangs = () => ttsVoices.filter(v => v.ready).map(v => v.lang);
async function startTTS(v) {
  if (cfg.ttsUrls[v.lang]) return;
  const later = () => setTimeout(() => startTTS(v), 60000).unref();
  try { await request(v.base + '/', { timeout: 2000 }); return later(); } catch {}
  const exe = [path.join(cfg.ttsDir, 'venv', 'Scripts', 'pocket-tts.exe'), path.join(cfg.ttsDir, 'venv', 'bin', 'pocket-tts')].find(f => fs.existsSync(f));
  if (!exe) return later();   // aún no está instalada
  let done = false;
  const again = why => { if (done) return; done = true; v.ready = false; log('La voz natural', v.lang, 'se cerró (' + why + '); reintento en 60 s'); later(); };
  let c;
  try { c = spawn(exe, ['serve', '--host', '127.0.0.1', '--port', String(v.port), '--language', v.model, '--default-voice', cfg.ttsVoice], { windowsHide: true, stdio: 'ignore', cwd: cfg.ttsDir, env: { ...process.env, PYTHONUTF8: '1' } }); }
  catch (e) { return again(e.message); }
  c.on('error', e => again(e.message)); c.on('exit', code => again('código ' + code));
  v.child = c;
}
async function probeTTS() {
  for (const v of ttsVoices) {
    try { const r = await request(v.base + '/', { timeout: 3000 }); const ok = r.status < 500; if (ok !== v.ready) log('Voz natural', v.lang, ok ? 'lista' : 'no disponible'); v.ready = ok; }
    catch { if (v.ready && !ttsActive) { log('La voz natural', v.lang, 'no responde'); v.ready = false; } }
  }
}
// El audio pasa al navegador a medida que se genera
function synthesize(base, text, res, headers) {
  return new Promise((resolve, reject) => {
    const b = 'pi' + crypto.randomBytes(12).toString('hex');
    const body = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="text"\r\n\r\n${text}\r\n--${b}--\r\n`);
    const u = new URL(base + '/tts');
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=' + b, 'content-length': body.length }, timeout: 20000 }, r => {
      if (r.statusCode !== 200) { r.resume(); return reject(new Error('voz ' + r.statusCode)); }
      res.writeHead(200, { ...headers, 'content-type': 'audio/wav', 'cache-control': 'no-store' });
      r.pipe(res); r.on('end', resolve); r.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
    res.on('close', () => { if (!res.writableFinished) req.destroy(); resolve(); });   // el alumno cortó
    req.end(body);
  });
}
const stopTTS = () => { for (const { child } of ttsVoices) try { if (child && process.platform === 'win32') require('child_process').execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else child && child.kill(); } catch {} };
process.on('exit', stopTTS);

// ---------- Fin de turno: por cómo suena, ¿terminó de hablar? ----------
let turnReady = false, turnChild = null;
const turnBase = cfg.turnUrl || 'http://127.0.0.1:' + cfg.turnPort;
async function startTurn() {
  if (cfg.turnUrl) return;
  const later = () => setTimeout(startTurn, 60000).unref();
  try { await request(turnBase + '/', { timeout: 2000 }); return later(); } catch {}
  const py = [path.join(cfg.ttsDir, 'venv', 'Scripts', 'python.exe'), path.join(cfg.ttsDir, 'venv', 'bin', 'python')].find(f => fs.existsSync(f));
  if (!py || !fs.existsSync(cfg.turnModel)) return later();   // aún no está instalado
  let done = false;
  const again = why => { if (done) return; done = true; turnReady = false; log('El detector de turno se cerró (' + why + '); reintento en 60 s'); later(); };
  let c;
  try { c = spawn(py, [path.join(__dirname, 'turn.py'), cfg.turnModel, String(cfg.turnPort)], { windowsHide: true, stdio: 'ignore' }); }
  catch (e) { return again(e.message); }
  c.on('error', e => again(e.message)); c.on('exit', code => again('código ' + code));
  turnChild = c;
}
async function probeTurn() {
  try { const ok = (await request(turnBase + '/', { timeout: 3000 })).status === 200; if (ok !== turnReady) log('Detector de turno', ok ? 'listo' : 'no disponible'); turnReady = ok; }
  catch { turnReady = false; }
}
async function turnScore(wav) {
  try { const p = JSON.parse((await request(turnBase + '/', { method: 'POST', body: wav, timeout: 1500 })).text).p; return Number.isFinite(p) ? Math.round(p * 100) / 100 : undefined; }
  catch { return undefined; }
}
process.on('exit', () => { try { turnChild && turnChild.kill(); } catch {} });

// ---------- Registro de llamadas (solo en este PC; no hay ninguna ruta que lo devuelva) ----------
const LOGDIR = path.join(DIR, 'logs');
const cut = v => typeof v === 'string' ? v.slice(0, 1500) : (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : (typeof v === 'boolean' ? v : undefined));
function writeLog(b, ip) {
  if (!cfg.logConversations || !b || !Array.isArray(b.events)) return;
  const id = v => /^[a-z0-9]{6,32}$/.test(String(v)) ? String(v) : 'x';
  const name = String(b.name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40);
  const dev = id(b.dev), call = id(b.call), ipH = crypto.createHash('sha256').update(ip + '|' + dev).digest('hex').slice(0, 8);
  const day = new Date().toISOString().slice(0, 10), file = path.join(LOGDIR, day + '.jsonl');
  try { fs.mkdirSync(LOGDIR, { recursive: true }); if (fs.existsSync(file) && fs.statSync(file).size > 20 * 1024 * 1024) return; } catch { return; }
  const lines = b.events.slice(0, 40).map(e => {
    const o = { ts: new Date().toISOString(), dev, call, ipH, ...(name ? { name } : {}) };
    for (const [k, v] of Object.entries(e || {})) { if (/^[a-z_]{1,30}$/.test(k) && !['ts', 'dev', 'call', 'ipH', 'name'].includes(k)) { const c = cut(v); if (c !== undefined) o[k] = c; } }
    return JSON.stringify(o);
  });
  try { fs.appendFileSync(file, lines.join('\n') + '\n'); } catch (e) { log('No pude guardar el registro:', e.message); }
}
function pruneLogs() {
  try {
    const files = fs.readdirSync(LOGDIR).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
    const old = new Date(Date.now() - cfg.logKeepDays * 864e5).toISOString().slice(0, 10);
    for (const f of files) if (f.slice(0, 10) < old) fs.unlinkSync(path.join(LOGDIR, f));
    let left = fs.readdirSync(LOGDIR).filter(f => f.endsWith('.jsonl')).sort(), total = left.reduce((a, f) => a + fs.statSync(path.join(LOGDIR, f)).size, 0);
    while (left.length > 1 && total > cfg.logMaxMB * 1024 * 1024) { const f = left.shift(); total -= fs.statSync(path.join(LOGDIR, f)).size; fs.unlinkSync(path.join(LOGDIR, f)); }
  } catch {}
}
pruneLogs(); setInterval(pruneLogs, 6 * 3600 * 1000).unref();

// ---------- Servidor HTTP ----------
const PORT = Number(process.env.PORT || cfg.port);
const cors = origin => ({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type, authorization, x-prefer-engine, x-dev', 'Access-Control-Max-Age': '600', 'Access-Control-Allow-Private-Network': 'true', 'Vary': 'Origin' });

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  const send = (status, obj, extra = {}) => { res.writeHead(status, { ...cors(origin), 'content-type': 'application/json', ...extra }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
  try {
    if (origin !== cfg.allowedOrigin) { res.writeHead(403); return res.end(); }
    if (req.method === 'OPTIONS') { res.writeHead(204, cors(origin)); return res.end(); }
    const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
    const url = req.url.split('?')[0];

    if (req.method === 'GET' && url === '/health') return send(200, { ok: true, stt: sttReady, tts: ttsLangs(), turn: turnReady });

    if (req.method === 'POST' && url === '/auth/google') {
      if (!cfg.requireLogin) return send(404, { error: { message: 'Inicio de sesión desactivado' } });
      if (limited('auth:' + ip, 10)) return send(429, { error: { message: 'Demasiados intentos' } });
      try {
        const email = await verifyGoogle(JSON.parse(await readBody(req, 8000)).credential);
        return send(200, { session: makeSession(email), email });
      } catch (e) { log('Login rechazado:', e.message); return send(401, { error: { message: 'Cuenta no autorizada' } }); }
    }

    if (req.method === 'POST' && url === '/v1/chat/completions') {
      if (cfg.requireLogin && !checkSession((req.headers.authorization || '').replace(/^Bearer /, ''))) return send(401, { error: { message: 'Inicia sesión con Google' } });
      if (limited('chat:' + ip, cfg.perIpPerMinute)) return send(429, { error: { message: 'Vas muy rápido, espera un momento' } });
      if (bumpUsage().total >= cfg.dailyCap) return send(429, { error: { message: 'Se alcanzó el tope diario de uso' } });
      if (inflight >= cfg.maxConcurrent) return send(429, { error: { message: 'El profesor está ocupado, intenta de nuevo' } });
      let clean; try { clean = cleanBody(await readBody(req, 100000)); } catch (e) { return send(400, { error: { message: 'Petición no válida' } }); }
      // Tope por persona (dispositivo): nadie agota el uso de todos
      const hd = String(req.headers['x-dev'] || ''), dkey = /^[a-z0-9]{6,32}$/.test(hd) ? hd : 'x';
      usage.devs = usage.devs || {};
      const dv = usage.devs[dkey] || (Object.keys(usage.devs).length < 1000 ? (usage.devs[dkey] = { n: 0, oc: 0 }) : (usage.devs.x = usage.devs.x || { n: 0, oc: 0 }));
      if (dv.n >= cfg.devDailyCap) return send(429, { error: { message: 'Llegaste al tope de práctica de hoy. ¡Vuelve mañana!' } });
      dv.n++;
      inflight++;
      try { const local = req.headers['x-prefer-engine'] === 'opencode' && dv.oc < cfg.devOpencodeCap;
        const r = await chat(clean, local); if (r.engine === 'opencode') dv.oc++; writeJSON('usage.json', usage); return send(r.status, r.text, { 'x-engine': r.engine }); }
      finally { inflight--; }
    }
    if (req.method === 'POST' && url === '/stt') {   // audio WAV de una frase; se transcribe y se descarta
      if (cfg.requireLogin && !checkSession((req.headers.authorization || '').replace(/^Bearer /, ''))) return send(401, { error: { message: 'Inicia sesión con Google' } });
      if (!sttReady) return send(503, { error: { message: 'Voz no disponible' } });
      if (limited('stt:' + ip, cfg.sttPerIpPerMinute)) return send(429, { error: { message: 'Vas muy rápido, espera un momento' } });
      if (sttQueue >= 6) return send(429, { error: { message: 'El profesor está ocupado, intenta de nuevo' } });
      const u = bumpUsage(); u.devs = u.devs || {};
      const hd = String(req.headers['x-dev'] || ''), dkey = /^[a-z0-9]{6,32}$/.test(hd) ? hd : 'x';
      const dv = u.devs[dkey] || (Object.keys(u.devs).length < 1000 ? (u.devs[dkey] = { n: 0, oc: 0 }) : (u.devs.x = u.devs.x || { n: 0, oc: 0 }));
      if ((u.stt || 0) >= cfg.sttDailyCap || (dv.st || 0) >= cfg.devSttCap) return send(429, { error: { message: 'Llegaste al tope de práctica de hoy. ¡Vuelve mañana!' } });
      sttQueue++;
      try {
        let wav; try { wav = await readBody(req, 1500000, true); } catch { return send(413, { error: { message: 'Audio demasiado largo' } }); }
        if (wav.length < 1000 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') return send(400, { error: { message: 'Audio no válido' } });
        const q = new URL(req.url, 'http://x').searchParams.get('lang') || '', lang = /^[a-z]{2}$/.test(q) ? q : 'fr';
        u.stt = (u.stt || 0) + 1; dv.st = (dv.st || 0) + 1; writeJSON('usage.json', u);
        const alts = String(new URL(req.url, 'http://x').searchParams.get('alt') || '').split(',').filter(a => /^[a-z]{2}$/.test(a) && a !== lang).slice(0, 3);
        const t0 = Date.now(), job = sttChain.then(() => transcribeAny(wav, lang, alts)); sttChain = job.catch(() => {});   // de una en una: comparte la GPU con el modelo
        try { const score = turnReady && new URL(req.url, 'http://x').searchParams.get('turn') ? turnScore(wav) : undefined;
          const { probs, ...out } = await job; out.turn = await score; return send(200, { ...out, ms: Date.now() - t0 }); }
        catch (e) { log('Whisper falló:', e.message); probeWhisper(); return send(502, { error: { message: 'No pude entender el audio' } }); }
      } finally { sttQueue--; }
    }
    if (req.method === 'POST' && url === '/tts') {
      if (cfg.requireLogin && !checkSession((req.headers.authorization || '').replace(/^Bearer /, ''))) return send(401, { error: { message: 'Inicia sesión con Google' } });
      const voice = ttsVoices.find(v => v.ready && v.lang === new URL(req.url, 'http://x').searchParams.get('lang'));
      if (!voice) return send(503, { error: { message: 'Voz no disponible' } });
      if (limited('tts:' + ip, cfg.ttsPerIpPerMinute)) return send(429, { error: { message: 'Vas muy rápido, espera un momento' } });
      if (ttsActive >= 3) return send(429, { error: { message: 'El profesor está ocupado, intenta de nuevo' } });
      let text; try { text = JSON.parse(await readBody(req, 4000)).text; } catch {}
      text = typeof text === 'string' ? text.replace(/[\u0000-\u001f]/g, ' ').trim() : '';
      if (!text || text.length > 400) return send(400, { error: { message: 'Petición no válida' } });
      const u = bumpUsage(); u.devs = u.devs || {};
      const hd = String(req.headers['x-dev'] || ''), dkey = /^[a-z0-9]{6,32}$/.test(hd) ? hd : 'x';
      const dv = u.devs[dkey] || (Object.keys(u.devs).length < 1000 ? (u.devs[dkey] = { n: 0, oc: 0 }) : (u.devs.x = u.devs.x || { n: 0, oc: 0 }));
      if ((u.tts || 0) >= cfg.ttsDailyChars || (dv.tc || 0) >= cfg.devTtsChars) return send(429, { error: { message: 'Llegaste al tope de práctica de hoy. ¡Vuelve mañana!' } });
      u.tts = (u.tts || 0) + text.length; dv.tc = (dv.tc || 0) + text.length; writeJSON('usage.json', u);
      ttsActive++;
      try { await synthesize(voice.base, text, res, cors(origin)); }
      catch (e) { log('Voz natural falló:', e.message); if (!res.headersSent) send(502, { error: { message: 'No pude generar la voz' } }); else res.destroy(); }
      finally { ttsActive--; }
      return;
    }
    if (req.method === 'POST' && url === '/warm') {   // carga el modelo en la GPU antes de la primera respuesta
      if (limited('warm:' + ip, 6)) return send(429, { error: { message: 'Demasiado rápido' } });
      if (Date.now() - warmAt > 60000) { warmAt = Date.now(); request(new URL(cfg.ollamaUrl).origin + '/api/generate', { method: 'POST', body: JSON.stringify({ model: cfg.ollamaModel, keep_alive: '20m' }), timeout: 90000 }).catch(() => {}); }
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && url === '/feedback') {   // comentarios de los alumnos: solo se guardan en este PC
      if (cfg.requireLogin && !checkSession((req.headers.authorization || '').replace(/^Bearer /, ''))) return send(401, { error: { message: 'Inicia sesión con Google' } });
      if (limited('fb:' + ip, 5)) return send(429, { error: { message: 'Demasiados comentarios seguidos, espera un momento' } });
      let b; try { b = JSON.parse(await readBody(req, 6000)); } catch { return send(400, { error: { message: 'Petición no válida' } }); }
      const clean = (v, n) => String(v || '').replace(/[\u0000-\u0008\u000b-\u001f<>]/g, '').trim().slice(0, n);
      const text = clean(b.text, 1000); if (!text) return send(400, { error: { message: 'Escribe algo primero' } });
      const file = path.join(LOGDIR, 'comentarios.jsonl');
      try { fs.mkdirSync(LOGDIR, { recursive: true }); if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) return send(503, { error: { message: 'Buzón lleno' } });
        fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), name: clean(b.name, 40), dev: /^[a-z0-9]{6,32}$/.test(String(b.dev)) ? b.dev : 'x', lang: clean(b.lang, 5), lvl: clean(b.lvl, 3), text }) + '\n'); } catch (e) { log('No pude guardar el comentario:', e.message); return send(500, { error: { message: 'No se pudo guardar' } }); }
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && url === '/log') {
      if (cfg.requireLogin && !checkSession((req.headers.authorization || '').replace(/^Bearer /, ''))) return send(401, { error: { message: 'Inicia sesión con Google' } });
      if (limited('log:' + ip, 90)) return send(429, { error: { message: 'Demasiado rápido' } });
      let b; try { b = JSON.parse(await readBody(req, 30000)); } catch { return send(400, { error: { message: 'Petición no válida' } }); }
      writeLog(b, ip);
      return send(200, { ok: true });
    }
    send(404, { error: { message: 'No existe' } });
  } catch (e) { log('Error:', e.message); if (!res.headersSent) send(500, { error: { message: 'Error interno' } }); }
});
server.listen(PORT, '127.0.0.1', () => {
  log(`Servicio listo en http://127.0.0.1:${PORT} · acceso: ${cfg.requireLogin ? 'solo ' + allowedEmail + ' (Google)' : 'abierto a quien tenga la URL'} · datos en ${DIR}`);
  log('Clave pública de firma (va en la app):', JSON.stringify(JSON.parse(fs.readFileSync(path.join(DIR, 'public-key.json'), 'utf8'))));
  startWhisper(); probeWhisper(); setInterval(probeWhisper, 4000).unref();
  ttsVoices.forEach(startTTS); probeTTS();
  startTurn(); probeTurn(); setInterval(probeTurn, 5000).unref(); setInterval(probeTTS, 4000).unref();
  if (cfg.tunnel) startTunnel();
});

// ---------- Túnel y anuncio de la dirección ----------
let tunnelUrl = '';
async function announce() {
  if (!tunnelUrl || !cfg.ntfyTopic) return;
  const ts = Date.now();
  try { await request('https://ntfy.sh/' + encodeURIComponent(cfg.ntfyTopic), { method: 'POST', body: JSON.stringify({ url: tunnelUrl, ts, sig: sign(tunnelUrl + '|' + ts) }), timeout: 15000 }); }
  catch (e) { log('No pude anunciar la dirección:', e.message); }
}
function startTunnel() {
  let c;
  const retry = ms => { tunnelUrl = ''; setTimeout(startTunnel, ms); };
  try { c = spawn(cfg.cloudflaredPath || 'cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { windowsHide: true }); }
  catch (e) { log('No pude iniciar cloudflared:', e.message); return retry(60000); }
  const onData = d => { const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(d.toString()); if (m && m[0] !== tunnelUrl) { tunnelUrl = m[0]; log('Túnel:', tunnelUrl); announce(); } };
  c.stdout.on('data', onData); c.stderr.on('data', onData);
  let done = false;
  c.on('error', e => { if (done) return; done = true; log('cloudflared:', e.message); retry(60000); });
  c.on('exit', () => { if (done) return; done = true; log('cloudflared se cerró; reintento'); retry(5000); });
}
setInterval(announce, 4 * 60 * 1000).unref();
