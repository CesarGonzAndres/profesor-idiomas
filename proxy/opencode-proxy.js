// Proxy local para usar OpenCode Zen desde la web (que no permite CORS).
// - Escucha SOLO en 127.0.0.1.
// - Acepta SOLO peticiones cuyo Origin sea la web de la app.
// - Lee la clave de un archivo local fuera del repositorio (nunca viaja a la web).
// Sin dependencias: requiere Node 18+.
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.PORT || 8787);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || 'https://cesargonzandres.github.io';
const UPSTREAM = new URL(process.env.UPSTREAM || 'https://opencode.ai/inference/openai/v1/chat/completions');
const KEY_FILE = process.env.KEY_FILE || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'profesor-idiomas', 'opencode.key');

function readKey() {
  if (process.env.OPENCODE_API_KEY) return process.env.OPENCODE_API_KEY.trim();
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { return ''; }
}

const cors = origin => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, authorization',
  'Access-Control-Allow-Private-Network': 'true',
  'Vary': 'Origin'
});

http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin !== ALLOWED_ORIGIN) { res.writeHead(403); return res.end('Origin no permitido'); }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors(origin)); return res.end(); }
  if (req.method !== 'POST' || req.url.split('?')[0] !== '/v1/chat/completions') { res.writeHead(404, cors(origin)); return res.end(); }
  const key = readKey();
  if (!key) {
    res.writeHead(500, { ...cors(origin), 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: `Falta la clave de OpenCode. Guárdala en ${KEY_FILE}` } }));
  }
  const chunks = [];
  req.on('data', c => { chunks.push(c); if (Buffer.concat(chunks).length > 1e6) req.destroy(); });
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const lib = UPSTREAM.protocol === 'http:' ? http : https;
    const up = lib.request({
      hostname: UPSTREAM.hostname, port: UPSTREAM.port || undefined, path: UPSTREAM.pathname, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': body.length, authorization: 'Bearer ' + key }
    }, r => {
      res.writeHead(r.statusCode, { ...cors(origin), 'content-type': r.headers['content-type'] || 'application/json' });
      r.pipe(res);
    });
    up.on('error', e => { res.writeHead(502, { ...cors(origin), 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'No pude contactar a OpenCode: ' + e.message } })); });
    up.end(body);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Proxy listo en http://127.0.0.1:${PORT}/v1 (origen permitido: ${ALLOWED_ORIGIN})\nClave leída de: ${process.env.OPENCODE_API_KEY ? 'variable OPENCODE_API_KEY' : KEY_FILE}`));
