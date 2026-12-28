// Resumen de las llamadas guardadas en este PC. Uso: node service/resumen.js [días=14] [--muestras] [--semana] [--persona=Nombre]
// --semana = informe semanal (últimos 7 días) pensado para leerse de corrido.
// Lee %APPDATA%\profesor-idiomas\logs (nada sale de aquí) y escribe un informe en texto.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const DIR = process.env.PI_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'profesor-idiomas');
const semana = process.argv.includes('--semana'), days = semana ? 7 : (Number(process.argv.find(a => /^\d+$/.test(a))) || 14), muestras = process.argv.includes('--muestras');
const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
let ev = [];
try { for (const f of fs.readdirSync(path.join(DIR, 'logs')).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) >= since).sort()) for (const l of fs.readFileSync(path.join(DIR, 'logs', f), 'utf8').split('\n')) { try { ev.push(JSON.parse(l)); } catch {} } } catch {}
if (!ev.length) { console.log(`No hay llamadas guardadas en los últimos ${days} días.`); process.exit(0); }
const by = (a, k) => a.reduce((m, e) => (m[e[k]] = (m[e[k]] || 0) + 1, m), {});
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const pct = (n, d) => d ? Math.round(100 * n / d) + '%' : '-';
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const starts = ev.filter(e => e.type === 'call_start'), ends = ev.filter(e => e.type === 'call_end'), turns = ev.filter(e => e.type === 'turn' && !e.quick);
const lv = ev.filter(e => e.type === 'level'), chips = ev.filter(e => e.type === 'chip'), orbs = ev.filter(e => e.type === 'orb'), errs = ev.filter(e => e.type === 'error'), items = ev.filter(e => e.type === 'lesson_item');
const out = [];
const P = s => out.push(s);
P(`${semana ? 'INFORME SEMANAL' : 'RESUMEN DE LLAMADAS'} · últimos ${days} días (${ev[0].ts.slice(0, 10)} a ${ev[ev.length - 1].ts.slice(0, 10)})`);
P(`Llamadas: ${starts.length} · dispositivos distintos: ${new Set(ev.map(e => e.dev)).size} · turnos del alumno: ${turns.length} · minutos por llamada (mediana): ${med(ends.map(e => e.minutes)).toFixed(1)} · móvil: ${pct(starts.filter(s => s.mobile).length, starts.length)}`);
P(`Idiomas: ${JSON.stringify(by(starts, 'lang'))} · nivel elegido: ${JSON.stringify(by(starts, 'lvl_chosen'))} · modo: ${JSON.stringify(by(starts, 'mode'))}`);
const short = ends.filter(e => e.turns <= 1).length;
P(`Llamadas muy cortas (0-1 turnos): ${short} de ${ends.length}${short / Math.max(1, ends.length) > 0.3 ? '  ← muchas: algo falla al empezar (voz, permiso, espera)' : ''}`);
P('\nNIVEL');
P(`Cambios de nivel: ${lv.length} (${lv.filter(l => l.to > l.from).length} suben, ${lv.filter(l => l.to < l.from).length} bajan)`);
for (const l of lv.slice(-8)) P(`  ${l.from} → ${l.to}: ${l.why || ''}`);
P('\nMODELOS Y RAPIDEZ');
for (const m of Object.keys(by(turns.filter(t => t.model), 'model'))) { const a = turns.filter(t => t.model === m); P(`  ${m}: ${a.length} respuestas · espera media ${(avg(a.map(t => t.think)) / 1000).toFixed(1)} s · lentas (>6 s): ${pct(a.filter(t => t.think > 6000).length, a.length)}`); }
P(`  Errores mostrados al alumno: ${errs.length}${errs.length ? ' · ' + JSON.stringify(by(errs, 'msg')) : ''}`);
P('\nFIN DE TURNO (cuándo decide que terminaste)');
const timer = turns.filter(t => t.by === 'timer');
P(`  Envío por: ${JSON.stringify(by(turns, 'by'))}`);
P(`  Espera media antes de enviar: ${(avg(timer.map(t => t.wait)) / 1000).toFixed(1)} s · el alumno tocó el círculo para no esperar en ${pct(orbs.length, turns.length)} de los turnos${orbs.length / Math.max(1, turns.length) > 0.25 ? '  ← la espera suele ser larga' : ''}`);
const voice = turns.filter(t => t.by === 'timer' || t.by === 'orb'), quick = voice.filter(t => t.gap > 0 && t.gap < 1500);
P(`  Respuestas hablando casi pegadas al profesor (<1,5 s): ${pct(quick.length, voice.filter(t => t.gap > 0).length)}${quick.length / Math.max(1, turns.length) > 0.25 ? '  ← posible que lo corte' : ''}`);
const shortTurns = turns.filter(t => t.words <= 2 && t.by === 'timer');
P(`  Turnos de 1-2 palabras enviados por tiempo: ${pct(shortTurns.length, turns.length)} (si son muchos, puede estar cortando frases a medias)`);
P('\nAYUDAS DEL ALUMNO');
P(`  Botones: ${JSON.stringify(by(chips, 'btn'))}`);
const noUnd = turns.filter(t => t.explain).length;
P(`  "No entiendo" dicho o pulsado: ${noUnd + chips.filter(c => /entend/i.test(c.btn || '')).length} · ${pct(noUnd, turns.length)} de los turnos`);
if (items.length) { const bad = items.filter(i => i.res === 'fail'); P(`\nLECCIONES GUIADAS: ${items.length} frases practicadas · fallos ${pct(bad.length, items.length)} · más difíciles: ${Object.entries(by(bad, 't')).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t, n]) => `${t} (${n})`).join(', ') || '-'}`); }
P('\nSEÑALES AUTOMÁTICAS');
const sig = [];
if (orbs.length / Math.max(1, turns.length) > 0.25) sig.push('Toca el círculo seguido: reducir la espera base.');
if (quick.length / Math.max(1, voice.length) > 0.25 || shortTurns.length / Math.max(1, turns.length) > 0.3) sig.push('Parece que corta frases: aumentar la espera tras muletillas o frases incompletas.');
if (noUnd / Math.max(1, turns.length) > 0.15) sig.push('Mucho "no entiendo": las respuestas están por encima del nivel; bajar el nivel de partida o simplificar más.');
if (avg(turns.map(t => t.think)) > 5000) sig.push('Las respuestas tardan más de 5 s en promedio: revisar el modelo o el PC.');
if (lv.filter(l => l.to > l.from).length > 2 * lv.filter(l => l.to < l.from).length + 2) sig.push('Sube de nivel mucho más de lo que baja: puede que el criterio sea generoso.');
if (!sig.length) sig.push('Nada llamativo con estos datos.');
sig.forEach(x => P('  - ' + x));
if (muestras) {
  P('\nMUESTRAS (turnos donde el alumno no entendió o la respuesta tardó mucho)');
  for (const t of turns.filter(t => t.explain || t.think > 8000).slice(-8)) P(`  [${t.lang} ${t.lvl}] alumno: "${t.u}" → profesor: "${(t.fr || '').slice(0, 120)}" (${(t.think / 1000).toFixed(1)} s)`);
  P('\nÚLTIMA CONVERSACIÓN');
  const last = starts[starts.length - 1];
  if (last) for (const t of turns.filter(t => t.call === last.call)) P(`  alumno: ${t.u}\n  profesor (${t.lvl}): ${t.fr}`);
}

// ---- Por persona y comentarios ----
const who = e => e.name || 'sin nombre';
const people = {};
for (const e of ev) { (people[who(e)] = people[who(e)] || []).push(e); }
const onlyP = (process.argv.find(a => a.startsWith('--persona=')) || '').slice(10).toLowerCase();
P('\nPOR PERSONA');
for (const [n, es] of Object.entries(people).sort((a, b) => b[1].length - a[1].length)) {
  if (onlyP && !n.toLowerCase().includes(onlyP)) continue;
  const st = es.filter(e => e.type === 'call_start'), en = es.filter(e => e.type === 'call_end'), tu = es.filter(e => e.type === 'turn' && !e.quick), ac = es.filter(e => e.type === 'activity' && !e.skipped), lvs = es.filter(e => e.type === 'level');
  const first = st[0], lastLv = [...es].reverse().find(e => e.lvl)?.lvl || '-';
  const rt = es.filter(e => e.type === 'rating'), sm = es.filter(e => e.type === 'summary');
  const errs = {}; for (const e of sm) { try { for (const x of JSON.parse(e.errs || '[]')) { const k = `«${x.dijo}» → «${x.mejor}»`; errs[k] = (errs[k] || 0) + 1; } } catch {} }
  const topErr = Object.entries(errs).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, c]) => `${k}${c > 1 ? ' x' + c : ''}`);
  P(`  ${n} (${new Set(es.map(e => e.dev)).size} dispositivo${new Set(es.map(e => e.dev)).size > 1 ? 's' : ''}): ${st.length} llamadas · ${Math.round(en.reduce((a, e) => a + (e.minutes || 0), 0))} min · ${tu.length} turnos · idiomas ${Object.keys(by(st, 'lang')).join(',') || '-'} · nivel ${first ? first.lvl_chosen : '-'} → ${lastLv} (${lvs.length} cambios) · "no entiendo" ${pct(tu.filter(t => t.explain).length, tu.length)} · juegos acertados ${ac.length ? pct(ac.filter(a => a.ok).length, ac.length) : '-'} · valoración ${rt.length ? (rt.reduce((a, r) => a + r.v, 0) / rt.length).toFixed(1) + '/3 (' + rt.length + ')' : '-'} · objetivo ${(st.find(c => c.goal) || {}).goal || '-'} · último uso ${es[es.length - 1].ts.slice(0, 10)}`);
  if (topErr.length) P(`      errores frecuentes: ${topErr.join(' | ')}`);
}
try {
  const fb = fs.readFileSync(path.join(DIR, 'logs', 'comentarios.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(c => c.ts.slice(0, 10) >= since && (!onlyP || (c.name || '').toLowerCase().includes(onlyP)));
  P(`\nCOMENTARIOS (${fb.length})`);
  for (const c of fb) P(`  [${c.ts.slice(0, 10)}] ${c.name || 'sin nombre'} (${c.lang || '-'} ${c.lvl || '-'}): ${c.text}`);
} catch { P('\nCOMENTARIOS (0)'); }
console.log(out.join('\n'));
