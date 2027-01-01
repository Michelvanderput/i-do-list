'use strict';
{
/* ---------- hulpjes ---------- */
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = (v, d, lo = -1e6, hi = 1e6) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const cmp = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'nl', {numeric: true, sensitivity: 'base'});
const link = u => { u = String(u ?? '').trim(); if (!u) return ''; if (!/^[a-z][a-z\d+.-]*:/i.test(u)) u = 'https://' + u; return /^https?:\/\/[^\s]+\.[^\s]+/i.test(u) ? u : ''; };
const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-'); };
const localDay = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3]) : null; };
const fmtDay = (s, o = {day: 'numeric', month: 'short'}) => { const d = localDay(s); return d ? d.toLocaleDateString('nl-NL', o) : ''; };

const money = v => {                   // '1.250,50' -> 1250.5; leeg -> ''; onleesbaar -> null
  let t = String(v ?? '').replace(/[€\s]/g, '').replace(/,-+$/, ''); if (!t) return '';
  t = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t;
  return /^\d+(\.\d+)?$/.test(t) && +t < 1e8 ? Math.round(t * 100) / 100 : null;
};
const euro = n => '€ ' + n.toLocaleString('nl-NL', {minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2});

/* ---------- opslag ----------
   In een Claude-artifact: gedeelde database. Los geopend: localStorage van deze browser.
   Elke wijziging is een lijst ops [collectie, id, document|null]; de omgekeerde ops vormen 'ongedaan maken'. */
const COLLS = ['guests', 'tables', 'schedule', 'needs', 'todos', 'contacts', 'settings'];
const LS = 'i-do-list';
const base = Object.fromEntries(COLLS.map(c => [c, {}]));
const pending = new Map();            // 'coll/id' -> nog niet bevestigde waarde
const inflight = new Set();
let db = null, ready = false, mode = '';
let data = base;

const view = () => {
  const d = Object.fromEntries(COLLS.map(c => [c, {...base[c]}]));
  for (const [k, v] of pending) { const [c, id] = k.split('/'); if (v) d[c][id] = v; else delete d[c][id]; }
  return d;
};
const list = c => Object.entries(data[c]).map(([id, v]) => ({...v, id}));
const settings = () => data.settings.main || {};

function notice(t) { $('notice').textContent = t; $('notice').hidden = !t; }

function commit(ops, msg) {
  if (!ready) { toast('De gegevens worden nog geladen.'); return false; }
  const inverse = ops.map(([c, id]) => [c, id, data[c][id] || null]);
  for (const [c, id, v] of ops) {
    const val = v && Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== 'id' && x !== undefined));
    if (mode === 'db') pending.set(c + '/' + id, val); else if (val) base[c][id] = val; else delete base[c][id];
  }
  data = view();
  if (mode === 'db') pump();
  else try { localStorage.setItem(LS, JSON.stringify(base)); } catch { notice('Opslaan lukt niet in deze browser. Maak een back-up voordat je de pagina sluit.'); }
  render();
  if (msg) toast(msg, () => commit(inverse)); else $('toast').hidden = true;
  return true;
}
const patch = (c, id, p) => [c, id, {...data[c][id], ...p}];

function pump() {
  for (const [k, v] of pending) {
    if (inflight.size >= 4) return;
    if (inflight.has(k)) continue;
    inflight.add(k);
    send(k, v).then(() => {
      const [c, id] = k.split('/');
      if (v) base[c][id] = v; else delete base[c][id];
      if (pending.get(k) === v) pending.delete(k);
    }, e => {
      if (pending.get(k) === v) pending.delete(k);
      console.error(e);
      notice(e?.code === 'invalid_argument' ? 'Je kunt deze planner bekijken, maar niet aanpassen. Vraag de eigenaar om bewerkrechten.' : 'Een wijziging is niet opgeslagen. Controleer je verbinding en probeer het opnieuw.');
      data = view(); render();
    }).finally(() => { inflight.delete(k); pump(); });
  }
}
async function send(k, v) {
  const go = () => v ? db.doc(k).set(v) : db.doc(k).delete();
  try { await go(); } catch (e) {
    if (!['unavailable', 'resource_exhausted'].includes(e?.code)) throw e;
    await new Promise(r => setTimeout(r, 1500 + Math.random() * 1500)); await go();
  }
}
async function openStore() {
  if (!window.claude?.use) {
    mode = 'local';
    try { const s = JSON.parse(localStorage.getItem(LS) || '{}'); for (const c of COLLS) Object.assign(base[c], s[c]); } catch {}
    data = view(); ready = true; return render();
  }
  mode = 'db';
  const slow = setTimeout(() => notice('De gegevens laden langzaam. Nog even geduld.'), 10000);
  db = await window.claude.use('db');
  if (!db) { clearTimeout(slow); return notice('De gegevens zijn hier niet beschikbaar. Log in bij Claude en open de planner opnieuw.'); }
  const got = new Set();
  for (const c of COLLS) db.collection(c).onSnapshot(s => {
    base[c] = Object.fromEntries(s.docs.map(d => [d.id, d.data()]));
    if (!s.metadata.fromCache) got.add(c);
    if (!ready && got.size === COLLS.length) { ready = true; clearTimeout(slow); notice(''); }
    data = view(); render();
  }, e => { clearTimeout(slow); console.error(e); notice('De verbinding met de gegevens is verbroken. Open de planner opnieuw.'); ready = false; });
}

let toastT;
function toast(msg, undo) {
  clearTimeout(toastT);
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  if (undo) { const b = document.createElement('button'); b.textContent = 'Ongedaan maken'; b.onclick = () => { t.hidden = true; undo(); }; t.append(b); }
  toastT = setTimeout(() => t.hidden = true, undo ? 9000 : 4000);
}

/* ---------- schermstatus ---------- */
const TABS = [['gasten', 'Gasten'], ['tafels', 'Tafels'], ['programma', 'Dagprogramma'], ['benodigdheden', 'Benodigdheden'], ['budget', 'Budget'], ['contacten', 'Contacten'], ['todo', 'To-do']];
const ui = {sel: null, pick: null, zoom: 0, todo: 'vooraf'};
let dlg = null, dragging = false, shown = '', folded = false;
const tab = () => TABS.some(t => t[0] === location.hash.slice(1)) ? location.hash.slice(1) : 'gasten';

// Vervangt inhoud alleen als die echt anders is, en houdt focus en scrollstand vast.
const last = new Map();
function put(id, html) {
  if (last.get(id) === html) return;
  const el = $(id), a = document.activeElement, fid = el.contains(a) ? a.id : '';
  const sc = el.querySelector('.seats,.chips'), top = sc?.scrollTop || 0;
  el.innerHTML = html; last.set(id, html);
  const s2 = el.querySelector('.seats,.chips'); if (s2) s2.scrollTop = top;
  if (fid) $(fid)?.focus({preventScroll: true});
}

/* ---------- afgeleide gegevens ---------- */
const STATUS = ['Nog te regelen', 'Besteld', 'Onderweg', 'Binnen'];
const mins = t => { const m = /^(\d\d):(\d\d)/.exec(t || ''); if (!m) return 1e5; const v = m[1] * 60 + +m[2]; return v < 300 ? v + 1440 : v; }; // tot 05:00 hoort bij de avond
const parts = () => list('schedule').sort((a, b) => mins(a.start) - mins(b.start) || cmp(a.title, b.title));
const tables = () => list('tables').map(t => ({...t, seats: Math.round(num(t.seats, 8, 1, 400)), x: num(t.x, 300), y: num(t.y, 300), rot: num(t.rot, 0)})).sort((a, b) => cmp(a.name, b.name));
const coming = () => list('guests').filter(g => g.rsvp !== 'Nee');
const kindOf = g => g.kind === 'Avondgast' ? 'Avondgast' : 'Daggast';
const dayGuests = () => coming().filter(g => kindOf(g) === 'Daggast'); // alleen zij krijgen een stoel
const sideCls = s => ({Bruid: 'bruid', Bruidegom: 'bruidegom', Beiden: 'beiden'}[s] || 'x');
function seating() {                  // tafel-id -> [gast per stoel], plus wie nog geen plek heeft
  const map = {}, un = [], at = {};
  for (const t of tables()) { map[t.id] = Array(t.seats).fill(null); at[t.id] = t; }
  for (const g of dayGuests().sort((a, b) => cmp(a.name, b.name))) {
    const s = map[g.tableId];
    if (s && g.seat >= 0 && g.seat < s.length && !s[g.seat]) { s[g.seat] = g; g.table = at[g.tableId].name; } else un.push(g);
  }
  return {map, un};
}

/* ---------- tafelvormen (in cm) ---------- */
const SHAPES = {rond: 'Ronde tafel', recht: 'Rechte tafel', vierkant: 'Vierkante tafel', ovaal: 'Ovale tafel', hoofd: 'Hoofdtafel (één zijde)', u: 'U-vorm'};
const S = 62, GAP = 36;
const spread = (n, a, b) => Array.from({length: n}, (_, i) => a + (b - a) * (i + .5) / n);
function geom(shape, n) {
  let w, h, seats = [], body;
  const rect = r => `<rect class="tb" x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="${r}"/>`;
  if (shape === 'rond' || shape === 'ovaal') {
    h = shape === 'rond' ? Math.max(120, n * S / Math.PI) : 120;
    w = shape === 'rond' ? h : Math.max(190, h + (n * S - Math.PI * h) / 2);
    const R = h / 2 + GAP, L = w - h, P = 2 * L + 2 * Math.PI * R;
    for (let i = 0; i < n; i++) {
      let d = P * i / n + L / 2;
      if (d >= P) d -= P;
      if (d < L) seats.push([d - L / 2, -R]);
      else if (d < L + Math.PI * R) { const a = (d - L) / R; seats.push([L / 2 + R * Math.sin(a), -R * Math.cos(a)]); }
      else if (d < 2 * L + Math.PI * R) seats.push([L / 2 - (d - L - Math.PI * R), R]);
      else { const a = (d - 2 * L - Math.PI * R) / R; seats.push([-L / 2 - R * Math.sin(a), R * Math.cos(a)]); }
    }
    body = rect(h / 2);
  } else if (shape === 'vierkant') {
    w = h = Math.max(90, Math.ceil(n / 4) * S + 10);
    const c = [0, 1, 2, 3].map(i => Math.floor((n + 3 - i) / 4)), e = w / 2 + GAP;
    seats = [...spread(c[0], -w / 2, w / 2).map(x => [x, -e]), ...spread(c[2], -w / 2, w / 2).map(y => [e, y]), ...spread(c[1], w / 2, -w / 2).map(x => [x, e]), ...spread(c[3], w / 2, -w / 2).map(y => [-e, y])];
    body = rect(6);
  } else if (shape === 'u') {
    const top = Math.max(1, Math.round(n / 6)), rest = n - top, q = [0, 1, 2, 3].map(i => Math.floor((rest + 3 - i) / 4)), A = 80;
    w = Math.max(360, top * S); h = A + 70 + Math.max(1, q[0]) * S;
    const out = w / 2 + GAP, inn = w / 2 - A - GAP, y0 = -h / 2 + A + 60, y1 = h / 2;
    seats = [...spread(q[0], y1, y0).map(y => [-out, y]), ...spread(top, -w / 2, w / 2).map(x => [x, -h / 2 - GAP]), ...spread(q[1], y0, y1).map(y => [out, y]), ...spread(q[2], y0, y1).map(y => [-inn, y]), ...spread(q[3], y0, y1).map(y => [inn, y])];
    const X = w / 2, Y = h / 2;
    body = `<path class="tb" d="M${-X} ${Y}V${-Y}H${X}V${Y}H${X - A}V${-Y + A}H${-X + A}V${Y}Z"/>`;
  } else {
    const k = shape === 'hoofd' ? n : Math.ceil(n / 2);
    w = Math.max(120, k * S); h = 84;
    seats = spread(k, -w / 2, w / 2).map(x => [x, -h / 2 - GAP]);
    if (shape !== 'hoofd') seats.push(...spread(n - k, -w / 2, w / 2).map(x => [x, h / 2 + GAP]));
    body = rect(6);
  }
  return {w, h, seats, body};
}
const turn = ([x, y], deg) => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; };
function box(shape, n, rot) {         // ruimte inclusief stoelen
  const {w, h} = geom(shape, n), a = rot * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a)), W = w + 124, H = h + 124;
  return [W * c + H * s, W * s + H * c];
}

/* ---------- opstellingen vergelijken ---------- */
const OPTIONS = [
  {k: 'rond', name: 'Ronde tafels', shape: 'rond', hint: 'Iedereen aan tafel kan elkaar zien.'},
  {k: 'recht', name: 'Rechte tafels', shape: 'recht', hint: 'Losse tafels in nette rijen.'},
  {k: 'visgraat', name: 'Visgraat', shape: 'recht', rot: 30, hint: 'Rechte tafels schuin, met goed zicht op sprekers.'},
  {k: 'vierkant', name: 'Vierkante tafels', shape: 'vierkant', hint: 'Aan elke kant evenveel mensen.'},
  {k: 'ovaal', name: 'Ovale tafels', shape: 'ovaal', hint: 'Zachter dan recht, smaller dan rond.'},
  {k: 'lang', name: 'Lange banketten', shape: 'recht', hint: 'Eén of meer lange tafels over de zaal.'},
  {k: 'u', name: 'U-vorm', shape: 'u', hint: 'Eén geheel, met ruimte voor speeches in het midden.'},
];
const plan = () => { const s = settings(); return {
  persons: Math.round(num(s.persons, dayGuests().length || 60, 1, 600)), per: Math.round(num(s.per, 8, 2, 40)),
  head: Math.round(num(s.head, 0, 0, 30)), W: num(s.roomW, 20, 4, 80) * 100, H: num(s.roomH, 12, 4, 80) * 100}; };
function arrange(o, p) {
  const out = [], head = Math.min(p.head, p.persons), rest = p.persons - head;
  if (head) out.push({name: 'Hoofdtafel', shape: 'hoofd', seats: head, rot: 0, x: p.W / 2, y: 140});
  const y0 = head ? 250 : 40, AW = p.W - 80, AH = p.H - y0 - 40;
  let fits = !head || box('hoofd', head, 0)[0] <= AW;
  if (!rest) return {tables: out, fits, free: 0};
  let per = p.per, count, rots = [0];
  if (o.k === 'lang') { const cap = 2 * Math.max(2, Math.floor((AW - 124) / S)); count = Math.ceil(rest / cap); per = 2 * Math.ceil(rest / count / 2); }
  else if (o.k === 'u') { count = 1; per = rest; rots = [0, 90]; }
  else { count = Math.ceil(rest / per); rots = o.rot ? [o.rot] : o.shape === 'recht' || o.shape === 'ovaal' ? [0, 90] : [0]; }
  let best;
  for (const rot of rots) {
    const [bw, bh] = box(o.shape, per, rot).map(v => v + 20), max = Math.max(1, Math.floor(AW / bw));
    for (let c = 1; c <= Math.min(max, count); c++) {
      const r = Math.ceil(count / c), over = Math.max(0, r * bh - AH) + Math.max(0, bw - AW);
      const score = over * 1000 + Math.abs(c * bw / AW - r * bh / AH) * 100 + (c * r - count) * 10;
      if (!best || score < best.score) best = {score, over, c, r, rot, bw, bh};
    }
  }
  fits = fits && best.over < 1;
  const sx = Math.max(best.bw, AW / best.c), sy = Math.max(best.bh, AH / best.r);
  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / best.c), inRow = Math.min(best.c, count - r * best.c);
    out.push({name: count === 1 && o.k === 'u' ? 'U-tafel' : `Tafel ${i + 1}`, shape: o.shape, seats: per, x: Math.round(Math.max(p.W, best.bw + 80) / 2 + (i % best.c - (inRow - 1) / 2) * sx), y: Math.round(y0 + (r + .5) * sy), rot: o.rot && i % best.c % 2 ? -best.rot : best.rot});
  }
  return {tables: out, fits, free: count * per - rest};
}
const extent = (ts, p) => { let X = p.W, Y = p.H, x = 0, y = 0; for (const t of ts) { const [w, h] = box(t.shape, t.seats, t.rot); X = Math.max(X, t.x + w / 2); Y = Math.max(Y, t.y + h / 2); x = Math.min(x, t.x - w / 2); y = Math.min(y, t.y - h / 2); } return [x - 20, y - 20, X - x + 40, Y - y + 40]; };
const roomSvg = p => `<rect class="room" width="${p.W}" height="${p.H}"/>`;

function renderOptions() {
  const p = plan();
  for (const [id, v] of [['x-persons', p.persons], ['x-per', p.per], ['x-head', p.head], ['x-w', p.W / 100], ['x-h', p.H / 100]]) if (document.activeElement !== $(id)) $(id).value = v;
  put('options', OPTIONS.map(o => {
    const a = arrange(o, p), n = a.tables.length;
    const svg = a.tables.map(t => { const g = geom(t.shape, t.seats); return `<g transform="translate(${t.x} ${t.y}) rotate(${t.rot})">${g.body}${g.seats.map(([x, y]) => `<circle cx="${x.toFixed()}" cy="${y.toFixed()}" r="20" fill="#5a0f20"/>`).join('')}</g>`; }).join('');
    return `<div class="opt"><svg viewBox="${extent(a.tables, p).join(' ')}" role="img" aria-label="Voorbeeld ${o.name}">${roomSvg(p)}${svg}</svg><h3>${o.name}</h3>
      <p><b>${pl(n, 'tafel', 'tafels')}</b>, ${a.free ? pl(a.free, 'stoel', 'stoelen') + ' over' : 'precies genoeg stoelen'}<br><span class="${a.fits ? 'ok' : 'bad'}">${a.fits ? 'Past in de zaal' : 'Te krap voor deze zaal'}</span></p><p>${o.hint}</p>
      <button class="sec" id="use-${o.k}" data-act="use" data-k="${o.k}">Gebruik deze</button></div>`;
  }).join('') + `<p class="note">${settings().persons && dayGuests().length && settings().persons !== dayGuests().length ? `Je rekent nu met ${p.persons} personen, op de gastenlijst staan ${pl(dayGuests().length, 'daggast', 'daggasten')}. Maak het veld leeg om de lijst te volgen. ` : ''}Op schaal getekend met ongeveer 60 cm per stoel. Vraag de locatie om de echte tafelmaten. Bij lange tafels en de U-vorm telt ‘personen per tafel’ niet mee.</p>`);
}

/* ---------- plattegrond ---------- */
const initials = n => { const w = String(n || '?').trim().split(/\s+/); return ((w[0]?.[0] || '') + (w.length > 1 ? w.at(-1)[0] : '')).toUpperCase(); };
function renderPlan() {
  const p = plan(), ts = tables(), {map, un} = seating(), ex = extent(ts, p);
  if (!data.tables[ui.sel]) ui.sel = null;
  if (ui.pick && !dayGuests().some(g => g.id === ui.pick)) ui.pick = null;
  const total = ts.reduce((s, t) => s + t.seats, 0), scale = Math.max(.4, Math.min(1.1, ($('plan').clientWidth - 4) / ex[2])) * 1.25 ** ui.zoom;
  const picked = ui.pick && data.guests[ui.pick];
  $('plan-hint').textContent = picked ? `Kies een stoel voor ${picked.name}.` : ts.length ? `${pl(total, 'stoel', 'stoelen')}, ${dayGuests().length - un.length} bezet. Sleep tafels om ze te verplaatsen.` : 'Kies hierboven een opstelling of voeg een tafel toe.';
  const svg = ts.map(t => {
    const g = geom(t.shape, t.seats);
    return `<g class="t${ui.sel === t.id ? ' on' : ''}" id="t-${esc(t.id)}" data-t="${esc(t.id)}" transform="translate(${t.x} ${t.y})" tabindex="0" role="button" aria-label="${esc(t.name)}, ${map[t.id].filter(Boolean).length} van ${t.seats} bezet"><g transform="rotate(${t.rot})">${g.body}</g>` +
      g.seats.map((c, i) => { const [x, y] = turn(c, t.rot), q = map[t.id][i]; return `<g class="seat ${q ? sideCls(q.side) : ''}${q && q.id === ui.pick ? ' on' : ''}" data-s="${i}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><title>${esc(q ? q.name + (q.diet ? ' (' + q.diet + ')' : '') : 'Stoel ' + (i + 1) + ', vrij')}</title><circle r="27"/>${q ? `<text y="7">${esc(initials(q.name))}</text>` : ''}</g>`; }).join('') +
      (() => { const [x, y] = t.shape === 'u' ? turn([0, -g.h / 2 + 40], t.rot) : [0, 0]; return `<text x="${x}" y="${y - 2}">${esc(t.name)}</text><text x="${x}" y="${y + 24}" style="font-weight:400;font-size:20px">${map[t.id].filter(Boolean).length}/${t.seats}</text>`; })() + '</g>';
  }).join('');
  put('plan', `<svg viewBox="${ex.join(' ')}" width="${(ex[2] * scale).toFixed()}" height="${(ex[3] * scale).toFixed()}">${roomSvg(p)}${svg}</svg>`);

  const t = ts.find(t => t.id === ui.sel);
  put('panel', !t ? '<h3>Geen tafel gekozen</h3><p>Tik op een tafel om gasten op een stoel te zetten, de tafel te draaien of aan te passen.</p>' :
    `<h3>${esc(t.name)}</h3><div class="row"><button class="sec" id="p-edit" data-act="edit" data-c="tables" data-id="${esc(t.id)}">Bewerken</button><button class="sec" id="p-rot" data-act="rotate">Draai 15°</button><button class="sec" id="p-dup" data-act="dup">Kopie</button></div>
    <ol class="seats">${map[t.id].map((q, i) => `<li><span>${i + 1}</span><select id="seat-${i}" data-seat="${i}" aria-label="Stoel ${i + 1}"><option value="">Vrij</option>${q ? `<option value="${esc(q.id)}" selected>${esc(q.name)}</option>` : ''}${un.map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}</select>${q?.diet ? `<small class="diet">${esc(q.diet)}</small>` : ''}</li>`).join('')}</ol>`);
  put('unseated', `<h3>${un.length ? `Nog ${un.length} zonder plek` : dayGuests().length ? 'Alle daggasten hebben een plek' : 'Nog geen daggasten'}</h3>${picked ? `<div class="row"><button class="sec" id="pick-off" data-act="unpick">${picked.tableId ? 'Van stoel halen' : 'Selectie opheffen'}</button></div>` : un.length ? '<p class="note" style="margin:0 0 10px">Tik op een naam en daarna op een stoel.</p>' : ''}<div class="chips">${un.map(g => `<button id="g-${esc(g.id)}" data-act="pick" data-id="${esc(g.id)}" class="${g.id === ui.pick ? 'on' : ''}">${esc(g.name)}</button>`).join('')}</div>`);
}
function seatTap(tid, i) {
  const {map} = seating(), q = map[tid][i], g = ui.pick && data.guests[ui.pick];
  ui.sel = tid;
  if (!g) { ui.pick = q?.id || null; return render(); }
  if (q?.id === ui.pick) { ui.pick = null; return render(); }
  const ops = [patch('guests', ui.pick, {tableId: tid, seat: i})];
  if (q) ops.push(patch('guests', q.id, map[g.tableId]?.[g.seat]?.id === ui.pick ? {tableId: g.tableId, seat: g.seat} : {tableId: null, seat: null})); // wisselen
  const name = g.name; ui.pick = null;
  commit(ops, q ? (ops[1][2].tableId ? `${name} en ${q.name} zijn gewisseld.` : `${name} zit nu op de plek van ${q.name}.`) : `${name} zit aan ${data.tables[tid].name}.`);
}
function freeSpot(shape, seats) {
  const p = plan(), [w, h] = box(shape, seats, 0), ts = tables().map(t => [t, box(t.shape, t.seats, t.rot)]);
  for (let y = h / 2 + 30; y + h / 2 <= p.H; y += 50) for (let x = w / 2 + 30; x + w / 2 <= p.W; x += 50)
    if (ts.every(([t, b]) => Math.abs(t.x - x) >= (w + b[0]) / 2 || Math.abs(t.y - y) >= (h + b[1]) / 2)) return {x, y};
  return {x: p.W / 2, y: p.H / 2};
}
{ // slepen met muis of vinger
  let d = null;
  const at = e => { const s = $('plan').firstElementChild, m = s.getScreenCTM(); return [(e.clientX - m.e) / m.a, (e.clientY - m.f) / m.d]; };
  $('plan').addEventListener('pointerdown', e => {
    const g = e.target.closest('.t'); if (!g || e.button) return;
    const t = tables().find(t => t.id === g.dataset.t); if (!t) return;
    d = {g, t, p: at(e), seat: e.target.closest('.seat')?.dataset.s, cx: e.clientX, cy: e.clientY, moved: false};
    dragging = true; g.setPointerCapture(e.pointerId);
  });
  $('plan').addEventListener('pointermove', e => {
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < 6) return;
    d.moved = true; const [x, y] = at(e);
    d.x = Math.round((d.t.x + x - d.p[0]) / 10) * 10; d.y = Math.round((d.t.y + y - d.p[1]) / 10) * 10;
    const p = plan(); d.x = Math.min(p.W, Math.max(0, d.x)); d.y = Math.min(p.H, Math.max(0, d.y));
    d.g.setAttribute('transform', `translate(${d.x} ${d.y})`);
  });
  const end = ok => () => {
    if (!d) return; const q = d; d = null; dragging = false; last.delete('plan');
    if (!ok || !data.tables[q.t.id]) return render();
    if (q.moved) { ui.sel = q.t.id; commit([patch('tables', q.t.id, {x: q.x, y: q.y})]); }
    else if (q.seat !== undefined) seatTap(q.t.id, +q.seat); else { ui.sel = q.t.id; render(); }
  };
  $('plan').addEventListener('pointerup', end(true)); $('plan').addEventListener('pointercancel', end(false));
  $('plan').addEventListener('keydown', e => {
    const id = e.target.closest?.('.t')?.dataset.t, t = id && tables().find(t => t.id === id); if (!t) return;
    const m = {ArrowLeft: [-25, 0], ArrowRight: [25, 0], ArrowUp: [0, -25], ArrowDown: [0, 25]}[e.key];
    if (m) { e.preventDefault(); ui.sel = id; commit([patch('tables', id, {x: t.x + m[0], y: t.y + m[1]})]); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ui.sel = id; render(); }
  });
}

/* ---------- gasten ---------- */
const empty = (h, p, b) => `<div class="empty"><h3>${h}</h3><p>${p}</p><div class="row">${b}</div></div>`;
function renderGuests() {
  const all = list('guests'), yes = all.filter(g => g.rsvp === 'Ja').length, no = all.filter(g => g.rsvp === 'Nee').length;
  const named = Object.fromEntries(Object.values(seating().map).flat().filter(Boolean).map(g => [g.id, g.table]));
  put('guest-sum', all.length ? [[all.filter(g => kindOf(g) === 'Daggast').length, 'daggasten'], [all.filter(g => kindOf(g) === 'Avondgast').length, 'avondgasten'], [yes, 'komt'], [all.length - yes - no, 'nog onbekend'], [no, 'komt niet'], [all.filter(g => g.diet && g.rsvp !== 'Nee').length, 'met allergie'], [all.filter(g => g.child && g.rsvp !== 'Nee').length, 'kinderen']].filter(([n, l]) => n || l !== 'kinderen').map(([n, l]) => `<span><b>${n}</b>${l}</span>`).join('') : '');
  document.querySelector('#tab-gasten .filters').hidden = !all.length;
  if (!all.length) return put('guest-list', empty('Wie komen er vieren?', 'Voeg de eerste gast toe, of plak in één keer een lijst uit Excel of je notities.', '<button data-act="add" data-c="guests" id="e-g">Eerste gast toevoegen</button><button data-act="bulk" id="e-b">Lijst plakken</button>'));
  const q = $('f-q').value.trim().toLowerCase(), side = $('f-side').value, kd = $('f-kind').value, rs = $('f-rsvp').value, so = $('f-sort').value;
  const rows = all.map(g => ({...g, table: named[g.id] || ''})).filter(g => (!q || [g.name, g.phone, g.relation, g.diet, g.table].join(' ').toLowerCase().includes(q)) && (!side || g.side === side) && (!kd || kindOf(g) === kd) && (!rs || (g.rsvp || 'Nog onbekend') === rs) && (!$('f-diet').checked || g.diet))
    .sort((a, b) => (!a[so] - !b[so]) || cmp(a[so], b[so]) || cmp(a.name, b.name));
  put('guest-list', rows.length ? `<table class="stack"><thead><tr><th>Naam<th>Dag of avond<th>Telefoon<th>Man of vrouw<th>Hoort bij<th>Relatie<th>Allergieën<th>Komt<th>Tafel</tr></thead><tbody>${rows.map(g => `<tr>
    <td class="nm"><button class="link" id="ge-${esc(g.id)}" data-act="edit" data-c="guests" data-id="${esc(g.id)}">${esc(g.name)}</button>${g.child || g.speech ? `<small>${[g.child && 'Kind', g.speech && speechLabel(g.id)].filter(Boolean).join(', ')}</small>` : ''}</td>
    <td data-l="Dag of avond"><select id="kd-${esc(g.id)}" data-kind="${esc(g.id)}" aria-label="${esc(g.name)}: dag- of avondgast">${['Daggast', 'Avondgast'].map(o => `<option${o === kindOf(g) ? ' selected' : ''}>${o}</option>`).join('')}</select></td><td data-l="Telefoon">${g.phone ? `<a href="tel:${esc(String(g.phone).replace(/[^\d+]/g, ''))}">${esc(g.phone)}</a>` : ''}</td><td data-l="Man of vrouw">${esc(g.gender)}</td>
    <td data-l="Hoort bij">${g.side ? `<span><span class="pill ${sideCls(g.side)}">${esc(g.side)}</span></span>` : ''}</td><td data-l="Relatie">${esc(g.relation)}</td><td data-l="Allergieën" class="diet">${esc(g.diet)}</td>
    <td data-l="Komt"><select id="rs-${esc(g.id)}" data-rsvp="${esc(g.id)}" aria-label="Komt ${esc(g.name)}?" >${['Nog onbekend', 'Ja', 'Nee'].map(o => `<option${o === (g.rsvp || 'Nog onbekend') ? ' selected' : ''}>${o}</option>`).join('')}</select></td><td data-l="Tafel">${esc(g.table)}</td></tr>`).join('')}</tbody></table>` : '<p>Geen gasten gevonden met deze filters.</p>');
}

/* ---------- speeches: gast en programma-onderdeel horen bij elkaar via guestId ---------- */
const speechOf = gid => list('schedule').find(p => p.guestId === gid);
const speechLabel = gid => { const p = speechOf(gid); return p?.start ? `Speech om ${esc(p.start)}` : 'Wil speechen'; };
function speechOps(gid, g) {           // g = nieuwe gast, of null bij verwijderen
  const p = speechOf(gid), old = data.guests[gid]?.name;
  if (!g?.speech) return p ? [['schedule', p.id, null]] : [];
  if (p) return p.who === g.name ? [] : [patch('schedule', p.id, {who: g.name, title: p.title === `Speech van ${old}` ? `Speech van ${g.name}` : p.title})];
  const same = list('schedule').find(x => x.type === 'Speech' && !x.guestId && x.who && !cmp(x.who, g.name));
  return [same ? patch('schedule', same.id, {guestId: gid}) : ['schedule', uid(), {title: `Speech van ${g.name}`, type: 'Speech', who: g.name, guestId: gid, start: '', end: '', prepared: false}]];
}
function linkPart(part, old) {         // programma bewerkt: houdt het vinkje 'wil speechen' bij de juiste gast
  const g0 = old?.guestId && data.guests[old.guestId];
  if (g0 && part?.type === 'Speech' && !cmp(part.who, g0.name)) return [];
  const ops = g0 ? [patch('guests', old.guestId, {speech: false})] : [];
  if (part) {
    const g = part.type === 'Speech' && part.who && list('guests').find(g => !cmp(g.name, part.who) && !speechOf(g.id));
    part.guestId = g ? g.id : null;
    if (g) ops.push(patch('guests', g.id, {speech: true}));
  }
  return ops;
}

/* ---------- programma ---------- */
const needsOf = id => list('needs').filter(n => n.partId === id).sort((a, b) => cmp(a.name, b.name));
const meter = (a, b) => `<div class="meter"><i style="width:${b ? 100 * a / b : 0}%"></i></div>`;
function renderSchedule() {
  const ps = parts(), done = ps.filter(p => p.prepared).length;
  if (!ps.length) return put('schedule', empty('Van de eerste krul tot het laatste lied', 'Bouw het programma zelf op, of begin met een voorbeeld voor een kerstbruiloft en pas tijden, sprekers en benodigdheden daarna aan.', '<button data-act="add" data-c="schedule" id="e-s">Eerste onderdeel toevoegen</button><button data-act="template" id="e-t">Begin met voorbeeld</button>'));
  put('schedule', `<p><b>${done} van ${ps.length}</b> onderdelen voorbereid</p>${meter(done, ps.length)}${ps.some(p => !p.start) ? `<p class="lead">Onderaan ${ps.filter(p => !p.start).length === 1 ? 'staat 1 onderdeel' : `staan ${ps.filter(p => !p.start).length} onderdelen`} zonder tijd. Kies een tijd, dan schuift het naar de juiste plek.</p>` : ''}` + ps.map(p => {
    const ns = needsOf(p.id), id = esc(p.id);
    return `<article class="part ${p.type === 'Speech' ? 'Speech' : ''}"><time>${p.start ? esc(p.start) : `<button class="sec" id="pt-${id}" data-act="edit" data-c="schedule" data-id="${id}">Kies tijd</button>`}${p.end ? `<small>tot ${esc(p.end)}</small>` : ''}</time>
      <div><h3><button class="link" id="pe-${id}" data-act="edit" data-c="schedule" data-id="${id}">${esc(p.title)}</button></h3>
      <div class="meta">${p.type ? `<span class="pill">${esc(p.type)}</span>` : ''}${p.who ? `<span>${p.type === 'Speech' ? 'Door' : 'Wie:'} <b>${esc(p.who)}</b></span>` : ''}${p.place ? `<span>${esc(p.place)}</span>` : ''}
      <button class="link" id="pn-${id}" data-act="${ns.length ? 'go-needs' : 'add'}" data-c="needs" data-part="${id}">${ns.length ? `${ns.filter(n => n.status === 'Binnen').length} van ${ns.length} benodigdheden binnen` : 'Benodigdheid toevoegen'}</button></div>
      ${p.notes ? `<p class="n">${esc(p.notes)}</p>` : ''}</div>
      <label class="chk"><input type="checkbox" id="pp-${id}" data-prep="${id}"${p.prepared ? ' checked' : ''}>Voorbereid</label></article>`;
  }).join(''));
}

/* ---------- benodigdheden ---------- */
function renderNeeds() {
  const all = list('needs'), ps = parts();
  if (!all.length && !ps.length) return put('needs', empty('Eerst het programma, dan de spullen', 'Benodigdheden staan per onderdeel van de dag. Maak eerst een dagprogramma, of voeg vast iets algemeens toe.', '<button data-act="go" data-tab="programma" id="e-p">Naar dagprogramma</button><button data-act="add" data-c="needs" id="e-n">Benodigdheid toevoegen</button>'));
  const q = $('n-q').value.trim().toLowerCase(), st = $('n-status').value;
  const ok = n => (!q || [n.name, n.supplier, n.update].join(' ').toLowerCase().includes(q)) && (!st || (st === 'open' ? n.status !== 'Binnen' : n.status === st));
  const ids = new Set(ps.map(p => p.id)), groups = [...ps.map(p => ({id: p.id, p, ns: needsOf(p.id)})), {id: '', p: {title: 'Algemeen'}, ns: all.filter(n => !ids.has(n.partId))}];
  const html = groups.map(({id, p, ns}) => {
    const show = ns.filter(ok); if (!show.length && (q || st || !id)) return '';
    return `<section class="grp" id="need-${esc(id || 'x')}"><div class="bar"><h3>${p.start ? `<span>${esc(p.start)}</span>` : ''}${esc(p.title)}</h3><div class="row"><p>${ns.length ? `${ns.filter(n => n.status === 'Binnen').length} van ${ns.length} binnen` : 'Nog niets genoteerd'}</p><button class="sec" id="na-${esc(id || 'x')}" data-act="add" data-c="needs" data-part="${esc(id)}">Toevoegen</button></div></div>
    ${show.length ? `<table class="stack"><thead><tr><th style="width:24%">Wat<th style="width:9%">Aantal<th style="width:21%">Leverancier<th style="width:10%">Nodig op<th style="width:16%">Status<th>Laatste update</tr></thead><tbody>${show.map(n => { const u = link(n.url), nid = esc(n.id); return `<tr><td class="nm"><button class="link" id="ne-${nid}" data-act="edit" data-c="needs" data-id="${nid}">${esc(n.name)}</button></td><td data-l="Aantal">${esc(n.qty)}</td>
      <td data-l="Leverancier">${n.supplier || u ? `<span>${esc(n.supplier)}${u ? ` <a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${n.supplier ? 'website' : 'Open link'}</a>` : ''}</span>` : ''}</td><td data-l="Nodig op">${esc(fmtDay(n.due))}</td>
      <td data-l="Status"><select id="ns-${nid}" data-status="${nid}" class="${esc((n.status || '').split(' ')[0])}" aria-label="Status van ${esc(n.name)}">${STATUS.map(s => `<option${s === (n.status || STATUS[0]) ? ' selected' : ''}>${s}</option>`).join('')}</select></td>
      <td data-l="Update">${n.update || n.updated ? `<span>${esc(n.update)}${n.updated ? `${n.update ? ' ' : ''}<small>(${esc(fmtDay(n.updated))})</small>` : ''}</span>` : ''}</td></tr>`; }).join('')}</tbody></table>` : ''}</section>`;
  }).join('');
  put('needs', html || '<p>Niets gevonden met deze filters.</p>');
}
const setStatus = (id, s) => { const n = data.needs[id]; return patch('needs', id, {status: s, prev: s === 'Binnen' && n.status !== 'Binnen' ? n.status || STATUS[0] : n.prev, updated: today()}); };

/* ---------- to-do: volledig afgeleid uit de andere tabbladen, plus eigen taken ---------- */
const dietSig = () => coming().filter(g => g.diet).map(g => g.name + ':' + g.diet).sort().join('|');
function todoGroups(m) {
  const ps = parts(), ids = new Set(ps.map(p => p.id)), pre = m === 'vooraf', own = list('todos').filter(t => (t.when || 'vooraf') === m);
  const mine = f => own.filter(f).sort((a, b) => cmp(a.due || '9', b.due || '9') || cmp(a.title, b.title)).map(t => ({key: 'o-' + t.id, label: t.title, sub: [t.who, t.due && 'vóór ' + fmtDay(t.due)].filter(Boolean).join(', '), done: !!t.done, op: v => patch('todos', t.id, {done: v}), c: 'todos', id: t.id}));
  const need = n => pre ? {key: 'n-' + n.id, label: n.name + (n.qty ? ` (${n.qty})` : ''), sub: [n.status || STATUS[0], n.supplier, n.due && 'nodig op ' + fmtDay(n.due)].filter(Boolean).join(', '), done: n.status === 'Binnen', op: v => setStatus(n.id, v ? 'Binnen' : n.prev || STATUS[0]), c: 'needs', id: n.id}
    : {key: 'k-' + n.id, label: `Klaarzetten: ${n.name}${n.qty ? ` (${n.qty})` : ''}`, sub: n.status === 'Binnen' ? '' : `Let op: ${(n.status || STATUS[0]).toLowerCase()}`, done: !!n.ready, op: v => patch('needs', n.id, {ready: v}), c: 'needs', id: n.id};
  const groups = [], gen = mine(t => !ids.has(t.partId)), loose = list('needs').filter(n => !ids.has(n.partId)).map(need);
  if (pre) {
    const gs = list('guests'), c = coming(), dag = dayGuests(), un = seating().un.length, chairs = tables().reduce((s, t) => s + t.seats, 0), info = [];
    const wait = gs.filter(g => !['Ja', 'Nee'].includes(g.rsvp)).length, tel = c.filter(g => !g.phone).length, diet = c.filter(g => g.diet), sig = dietSig();
    if (wait) info.push({label: `Aanwezigheid navragen bij ${pl(wait, 'gast', 'gasten')}`, tab: 'gasten'});
    const inv = gs.filter(g => !g.invited && !['Ja', 'Nee'].includes(g.rsvp)).length, late = ps.filter(p => !p.start).length, debt = list('needs').reduce((s, n) => s + owed(n), 0);
    if (inv) info.unshift({label: `Uitnodiging versturen aan ${pl(inv, 'gast', 'gasten')}`, tab: 'gasten'});
    if (late) info.push({label: `Tijd kiezen voor ${pl(late, 'programmaonderdeel', 'programmaonderdelen')}`, tab: 'programma'});
    for (const g of gs) if (g.rsvp === 'Nee' && g.speech) info.push({label: `${g.name} komt niet, maar staat wel met een speech in het programma`, tab: 'programma'});
    if (debt) info.push({label: `Nog ${euro(debt)} te betalen`, tab: 'budget'});
    if (tel) info.push({label: `Telefoonnummer aanvullen bij ${pl(tel, 'gast', 'gasten')}`, tab: 'gasten'});
    if (dag.length && chairs < dag.length) info.push({label: chairs ? `Nog ${pl(dag.length - chairs, 'stoel', 'stoelen')} tekort in de tafelindeling` : 'Een tafelopstelling kiezen', tab: 'tafels'});
    if (un && chairs) info.push({label: `${pl(un, 'daggast', 'daggasten')} een plek aan tafel geven`, tab: 'tafels'});
    if (diet.length) info.push({key: 'diet', label: 'Allergieën doorgeven aan de cateraar', sub: diet.map(g => `${g.name}: ${g.diet}`).join('; '), done: settings().dietSig === sig, op: v => patch('settings', 'main', {dietSig: v ? sig : ''}), tab: 'gasten'});
    groups.push({title: 'Gasten en algemeen', items: [...info, ...loose, ...gen]});
  } else groups.push({title: 'Algemeen', items: [...loose, ...gen]});
  for (const p of ps) groups.push({title: p.title, time: p.start, items: [
    ...(pre ? [{key: 'p-' + p.id, label: p.type === 'Speech' ? `Speech voorbereiden${p.who ? ' met ' + p.who : ''}` : 'Onderdeel voorbereiden', sub: p.type === 'Speech' ? '' : p.who, done: !!p.prepared, op: v => patch('schedule', p.id, {prepared: v}), c: 'schedule', id: p.id}] : []),
    ...needsOf(p.id).map(need), ...mine(t => t.partId === p.id),
    ...(pre ? [] : [{key: 'h-' + p.id, label: `${p.title} is geweest`, sub: [p.who, p.place].filter(Boolean).join(', '), done: !!p.happened, op: v => patch('schedule', p.id, {happened: v}), c: 'schedule', id: p.id}])]});
  return groups.filter(g => g.items.length);
}
/* ---------- budget: de bedragen staan bij de benodigdheden ---------- */
const owed = n => Math.max(0, num(n.cost, 0, 0) - num(n.paid, 0, 0));
function renderBudget() {
  const s = settings(), all = list('needs'), sum = (a, f) => a.reduce((t, n) => t + f(n), 0), cost = n => num(n.cost, 0, 0), paid = n => num(n.paid, 0, 0);
  if (document.activeElement !== $('b-total')) $('b-total').value = s.budget ? s.budget.toLocaleString('nl-NL') : '';
  const has = all.filter(n => cost(n) || paid(n)), total = sum(all, cost), p = sum(all, paid), room = num(s.budget, 0, 0) - total, none = all.length - has.length;
  if (!has.length) return put('budget', empty('Nog geen bedragen', 'Vul bij een benodigdheid in wat die kost en wat al betaald is, of voeg hier een losse post toe, zoals de zaalhuur.', '<button data-act="add" data-c="needs" id="e-c">Eerste kostenpost</button>'));
  const ps = parts(), ids = new Set(ps.map(x => x.id)), groups = [{title: 'Algemeen', ns: has.filter(n => !ids.has(n.partId))}, ...ps.map(x => ({title: x.title, ns: has.filter(n => n.partId === x.id)}))].filter(g => g.ns.length);
  const big = [[euro(total), 'verwachte kosten'], [euro(p), 'betaald'], [euro(sum(all, owed)), 'nog te betalen'], ...(s.budget ? [[euro(Math.abs(room)), room < 0 ? 'boven budget' : 'nog vrij', room < 0]] : [])];
  put('budget', `<div class="sum">${big.map(([n, l, bad]) => `<span class="${bad ? 'bad' : ''}"><b>${n}</b>${l}</span>`).join('')}</div>${s.budget ? meter(Math.min(total, s.budget), s.budget) : ''}
    ${none ? `<p class="lead">Bij ${pl(none, 'benodigdheid', 'benodigdheden')} staat nog geen bedrag. <button class="link" data-act="go" data-tab="benodigdheden">Bekijk benodigdheden</button></p>` : ''}` +
    groups.map(g => `<section class="grp"><div class="bar"><h3>${esc(g.title)}</h3><p>${euro(sum(g.ns, cost))}</p></div><table class="stack"><thead><tr><th style="width:36%">Post<th style="width:25%">Leverancier<th class="r">Kosten<th class="r">Betaald<th class="r">Nog te betalen</tr></thead><tbody>${g.ns.sort((a, b) => cost(b) - cost(a)).map(n => `<tr><td class="nm"><button class="link" id="bu-${esc(n.id)}" data-act="edit" data-c="needs" data-id="${esc(n.id)}">${esc(n.name)}</button></td><td data-l="Leverancier">${esc(n.supplier)}</td><td class="r" data-l="Kosten">${euro(cost(n))}</td><td class="r" data-l="Betaald">${euro(paid(n))}</td><td class="r" data-l="Te betalen">${owed(n) ? `<b>${euro(owed(n))}</b>` : 'Voldaan'}</td></tr>`).join('')}</tbody></table></section>`).join(''));
}

/* ---------- contacten ---------- */
function renderContacts() {
  const cs = list('contacts').sort((a, b) => mins(a.arrive) - mins(b.arrive) || cmp(a.role, b.role));
  put('contacts', cs.length ? `<table class="stack"><thead><tr><th>Naam<th>Rol<th>Telefoon<th>Aanwezig vanaf<th>Notities</tr></thead><tbody>${cs.map(c => `<tr><td class="nm"><button class="link" id="ce-${esc(c.id)}" data-act="edit" data-c="contacts" data-id="${esc(c.id)}">${esc(c.name)}</button></td><td data-l="Rol">${esc(c.role)}</td><td data-l="Telefoon">${c.phone ? `<a href="tel:${esc(String(c.phone).replace(/[^\d+]/g, ''))}">${esc(c.phone)}</a>` : ''}</td><td data-l="Vanaf">${esc(c.arrive)}</td><td data-l="Notities">${esc(c.notes)}</td></tr>`).join('')}</tbody></table>` :
    empty('Wie bel je op de dag zelf?', 'Zet hier de ceremoniemeester, fotograaf, cateraar, DJ en locatie bij elkaar, met telefoonnummer en aankomsttijd.', '<button data-act="add" data-c="contacts" id="e-k">Eerste contact toevoegen</button>'));
}

let todoOps = {};
function renderTodo() {
  $('add-tips').hidden = list('todos').some(t => t.tip);
  for (const m of ['vooraf', 'dag']) $('m-' + m).setAttribute('aria-pressed', ui.todo === m);
  const gs = todoGroups(ui.todo), items = gs.flatMap(g => g.items), done = items.filter(i => i.done).length, hide = $('t-hide').checked;
  todoOps = Object.fromEntries(items.filter(i => i.op).map(i => [i.key, i.op]));
  if (!items.length) return put('todo', empty('Nog niets te doen', 'Deze lijst vult zichzelf zodra je gasten, programma-onderdelen en benodigdheden invoert.', '<button data-act="go" data-tab="programma" id="e-d">Begin met het dagprogramma</button><button data-act="add" data-c="todos" id="e-o">Eigen taak toevoegen</button>'));
  put('todo', `<p><b>${done} van ${items.length}</b> klaar</p>${meter(done, items.length)}` + gs.map(g => { const show = g.items.filter(i => !hide || !i.done); return show.length ? `<section class="grp"><h3>${g.time ? `<span>${esc(g.time)}</span>` : ''}${esc(g.title)}</h3><ul class="todo">${show.map(i => {
    const txt = `<span>${esc(i.label)}${i.sub ? `<small>${esc(i.sub)}</small>` : ''}</span>`;
    return `<li class="${i.done ? 'done' : ''}">${i.op ? `<label><input type="checkbox" id="td-${esc(i.key)}" data-todo="${esc(i.key)}"${i.done ? ' checked' : ''}>${txt}</label>` : `<span class="info">${esc(i.label)}</span>`}${i.tab ? `<button class="link" data-act="go" data-tab="${i.tab}">Bekijk</button>` : `<button class="link" id="te-${esc(i.key)}" data-act="edit" data-c="${i.c}" data-id="${esc(i.id)}" aria-label="Bewerk ${esc(i.label)}">Bewerk</button>`}</li>`; }).join('')}</ul></section>` : ''; }).join('') + (hide && done === items.length ? '<p>Alles is klaar.</p>' : ''));
}

/* ---------- alles tekenen ---------- */
function render() {
  if (dragging) return;
  const s = settings(), cur = tab(), names = [s.bride, s.groom].filter(Boolean).join(' & '), d = localDay(s.date);
  $('title').textContent = names || 'Onze kerstbruiloft';
  let sub = 'Vul de namen en de datum in om te beginnen met aftellen.';
  if (d) { const n = Math.round((d - localDay(today())) / 864e5); sub = `${d.toLocaleDateString('nl-NL', {weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'})}${s.venue ? ', ' + s.venue : ''}. ${n > 0 ? `Nog ${pl(n, 'dag', 'dagen')}.` : n ? '' : 'Vandaag is het zover!'}`; }
  $('subtitle').textContent = ready ? sub : 'Gegevens laden…';
  const open = ready ? todoGroups('vooraf').flatMap(g => g.items).filter(i => !i.done).length : 0;
  const count = {gasten: list('guests').length, tafels: list('tables').length, programma: list('schedule').length, benodigdheden: list('needs').length, contacten: list('contacts').length, todo: open};
  put('tabs', TABS.map(([k, l]) => `<a href="#${k}" id="a-${k}"${k === cur ? ' aria-current="page"' : ''}>${l}${count[k] ? `<small>${count[k]}</small>` : ''}</a>`).join(''));
  if (cur !== shown) { shown = cur; const a = $('a-' + cur), n = $('tabs'); n.scrollLeft = a.offsetLeft - n.offsetLeft - (n.clientWidth - a.offsetWidth) / 2; }
  for (const [k] of TABS) $('tab-' + k).hidden = !ready || k !== cur;
  if (!ready) return;
  ({gasten: renderGuests, tafels: () => { if (!folded) { folded = true; $('explore').open = !list('tables').length; } renderOptions(); renderPlan(); }, programma: renderSchedule, benodigdheden: renderNeeds, budget: renderBudget, contacten: renderContacts, todo: renderTodo})[cur]();
}

/* ---------- formulieren ---------- */
const opt = a => a.map(x => Array.isArray(x) ? x : [x, x || '–']);
const partOpts = () => [['', 'Algemeen'], ...parts().map(p => [p.id, [p.start, p.title].filter(Boolean).join(' ')])];
const FORMS = {
  guests: {add: 'Gast toevoegen', edit: 'Gast bewerken', more: 1, what: 'Gast', fields: () => [
    ['name', 'Naam', 'text', {req: 1, full: 1}], ['kind', 'Dag of avond', 'select', {o: opt(['Daggast', 'Avondgast'])}], ['phone', 'Telefoonnummer', 'tel'], ['gender', 'Man of vrouw', 'select', {o: opt(['', 'Vrouw', 'Man', 'Anders'])}],
    ['side', 'Hoort bij', 'select', {o: opt(['', 'Bruid', 'Bruidegom', 'Beiden'])}], ['relation', 'Relatie', 'text', {ph: 'Zus, collega, studievriend', dl: [...new Set(list('guests').map(g => g.relation).filter(Boolean))]}],
    ['diet', 'Allergieën of dieetwensen', 'text', {full: 1, ph: 'Noten, glutenvrij, vegetarisch'}], ['rsvp', 'Komt deze gast?', 'select', {o: opt(['Nog onbekend', 'Ja', 'Nee']), full: 1}],
    ['speech', 'Wil speechen (komt in het dagprogramma)', 'checkbox', {full: 1}], ['child', 'Is een kind', 'checkbox'], ['invited', 'Uitnodiging verstuurd', 'checkbox']]},
  tables: {add: 'Tafel toevoegen', edit: 'Tafel bewerken', what: 'Tafel', fields: () => [['name', 'Naam', 'text', {req: 1, full: 1}], ['shape', 'Vorm', 'select', {o: Object.entries(SHAPES)}], ['seats', 'Aantal stoelen', 'number', {min: 1, max: 400}]]},
  schedule: {add: 'Onderdeel toevoegen', edit: 'Onderdeel bewerken', more: 1, what: 'Onderdeel', fields: () => [
    ['title', 'Wat gebeurt er?', 'text', {req: 1, full: 1, ph: 'Speech van de getuige'}], ['start', 'Begint om', 'time'], ['end', 'Eindigt om', 'time'],
    ['type', 'Soort', 'select', {o: opt(['', 'Voorbereiding', 'Ceremonie', 'Speech', 'Eten en drinken', 'Muziek en dans', 'Foto', 'Verrassing', 'Vervoer', 'Anders'])}], ['who', 'Wie', 'text', {ph: 'Spreker of verantwoordelijke', dl: list('guests').map(g => g.name)}],
    ['place', 'Waar', 'text', {full: 1}], ['notes', 'Notities', 'textarea', {full: 1}], ['prepared', 'Alles is voorbereid', 'checkbox', {full: 1}]]},
  needs: {add: 'Benodigdheid toevoegen', edit: 'Benodigdheid bewerken', more: 1, what: 'Benodigdheid', fields: () => [
    ['name', 'Wat is er nodig?', 'text', {req: 1, full: 1}], ['partId', 'Voor welk onderdeel', 'select', {o: partOpts(), full: 1}], ['qty', 'Aantal', 'text'], ['due', 'Nodig op', 'date'],
    ['supplier', 'Leverancier', 'text', {dl: [...new Set(list('needs').map(n => n.supplier).filter(Boolean))]}], ['url', 'Link', 'url', {ph: 'www.leverancier.nl'}], ['status', 'Status', 'select', {o: opt(STATUS)}], ['update', 'Statusupdate', 'text', {ph: 'Wordt dinsdag bezorgd'}], ['cost', 'Kosten (€)', 'money', {ph: '1.250,00'}], ['paid', 'Al betaald (€)', 'money']]},
  contacts: {add: 'Contact toevoegen', edit: 'Contact bewerken', more: 1, what: 'Contact', fields: () => [['name', 'Naam', 'text', {req: 1, full: 1}], ['role', 'Rol', 'text', {ph: 'Ceremoniemeester, fotograaf, DJ'}], ['phone', 'Telefoonnummer', 'tel'], ['arrive', 'Aanwezig vanaf', 'time'], ['notes', 'Notities', 'textarea', {full: 1}]]},
  todos: {add: 'Eigen taak toevoegen', edit: 'Taak bewerken', more: 1, what: 'Taak', fields: () => [
    ['title', 'Wat moet er gebeuren?', 'text', {req: 1, full: 1}], ['when', 'Wanneer', 'select', {o: [['vooraf', 'Vooraf regelen'], ['dag', 'Op de dag zelf']]}], ['partId', 'Bij onderdeel', 'select', {o: partOpts()}], ['who', 'Wie', 'text'], ['due', 'Vóór', 'date']]},
  settings: {edit: 'Bruidspaar en datum', what: 'Gegevens', fields: () => [['bride', 'Bruid', 'text'], ['groom', 'Bruidegom', 'text'], ['date', 'Trouwdatum', 'date'], ['venue', 'Locatie', 'text']]},
  bulk: {add: 'Lijst plakken', fields: () => [['kind', 'Deze gasten zijn', 'select', {o: [['Daggast', 'Daggasten'], ['Avondgast', 'Avondgasten']], full: 1}], ['text', 'Eén gast per regel, of plak kolommen uit Excel', 'textarea', {full: 1, req: 1, rows: 9, ph: 'Naam; telefoon; man of vrouw; bruid of bruidegom; relatie; allergieën'}]], intro: 'Alleen de naam is genoeg. De volgorde is: naam, telefoon, man of vrouw, bruid of bruidegom, relatie, allergieën. Staat er op een regel ‘dag’ of ‘avond’, dan gaat dat voor.'},
};
function openForm(c, id, preset = {}) {
  if (!ready) return;
  const F = FORMS[c], doc = {...(id ? data[c][id] : {}), ...preset}, isEdit = !!id;
  dlg = {c, id, preset};
  $('form').innerHTML = `<h2>${isEdit ? F.edit : F.add}</h2>${F.intro ? `<p style="margin-bottom:14px">${F.intro}</p>` : ''}<div class="fields">${F.fields().map(([k, l, t, o = {}]) => {
    const v = t === 'money' && typeof doc[k] === 'number' ? String(doc[k]).replace('.', ',') : doc[k] ?? '', a = `id="q-${k}" name="${k}"`, cl = o.full ? 'full' : '';
    if (t === 'checkbox') return `<label class="chk ${cl}"><input type="checkbox" ${a}${v ? ' checked' : ''}>${l}</label>`;
    return `<label class="${cl}">${l}${t === 'select' ? `<select ${a}>${o.o.map(([x, y]) => `<option value="${esc(x)}"${String(v) === x ? ' selected' : ''}>${esc(y)}</option>`).join('')}</select>` : t === 'textarea' ? `<textarea ${a} rows="${o.rows || 3}" placeholder="${esc(o.ph)}">${esc(v)}</textarea>` :
      `<input type="${t === 'url' || t === 'money' ? 'text' : t}" ${t === 'url' ? 'inputmode="url"' : t === 'money' ? 'inputmode="decimal"' : ''} ${a} value="${esc(v)}" autocomplete="off" placeholder="${esc(o.ph)}"${o.min ? ` min="${o.min}" max="${o.max}"` : ''}${o.dl ? ` list="dl-${k}"` : ''}>${o.dl ? `<datalist id="dl-${k}">${o.dl.map(x => `<option value="${esc(x)}">`).join('')}</datalist>` : ''}`}</label>`;
  }).join('')}</div><p id="err" role="alert"></p><div class="acts"><button type="submit" value="save">Opslaan</button>${F.more && !isEdit ? '<button type="submit" class="sec" value="more">Opslaan en volgende</button>' : ''}<button type="button" class="sec" data-act="close">Annuleren</button>${isEdit && c !== 'settings' ? '<button type="button" class="sec del" data-act="delete">Verwijderen</button>' : ''}</div>`;
  if (!$('dlg').open) $('dlg').showModal();
  $('form').querySelector('input,textarea,select')?.focus();
}
const formVals = () => Object.fromEntries([...$('form').querySelectorAll('[name]')].map(e => [e.name, e.type === 'checkbox' ? e.checked : e.value.trim()]));
$('dlg').addEventListener('close', () => dlg = null);
$('form').addEventListener('submit', e => {
  e.preventDefault(); if (!dlg) return;
  const {c, id, preset} = dlg, F = FORMS[c], v = formVals(), miss = F.fields().find(f => f[3]?.req && !v[f[0]]);
  if (miss) { $('err').textContent = `Vul in: ${miss[1].replace(/\?$/, '').toLowerCase()}.`; return $('q-' + miss[0]).focus(); }
  if (c === 'bulk') return importLines(v.text, v.kind);
  for (const [k, l, t] of F.fields()) if (t === 'money') { const raw = v[k]; v[k] = money(raw); if (v[k] === null) { $('err').textContent = `${l.replace(' (€)', '')}: vul een bedrag in, bijvoorbeeld 1.250,00.`; return $('q-' + k).focus(); } }
  if (c === 'needs' && v.url && !link(v.url)) { $('err').textContent = 'Deze link klopt niet. Gebruik bijvoorbeeld www.leverancier.nl.'; return $('q-url').focus(); }
  const old = id && data[c][id];
  if (c === 'tables') { v.seats = Math.round(num(v.seats, 8, 1, 400)); if (!old) Object.assign(v, freeSpot(v.shape, v.seats), {rot: 0}); }
  if (c === 'needs') { if (!old || old.status !== v.status || (old.update || '') !== v.update) v.updated = today(); if (v.status === 'Binnen' && old?.status !== 'Binnen') v.prev = old?.status || STATUS[0]; }
  const nid = id || (c === 'settings' ? 'main' : uid());
  const doc = {...old, ...v}, extra = c === 'guests' ? speechOps(nid, doc) : c === 'schedule' ? linkPart(doc, old) : [];
  const made = c === 'guests' && v.speech && !old?.speech;
  if (!commit([[c, nid, doc], ...extra], made ? `${v.name} opgeslagen. De speech staat in het dagprogramma${extra[0]?.[2]?.start || speechOf(nid)?.start ? '' : '; kies daar nog een tijd'}.` : `${F.what} opgeslagen.`)) return;
  if (c === 'tables') { ui.sel = nid; render(); }
  if (e.submitter?.value === 'more') openForm(c, null, c === 'guests' ? {side: v.side, relation: v.relation, kind: v.kind, invited: v.invited} : c === 'needs' || c === 'todos' ? {partId: v.partId, when: v.when} : c === 'schedule' ? {start: v.end} : preset);
  else $('dlg').close();
});
function importLines(text, kind) {
  const g = s => /^(v|vrouw|f)$/i.test(s) ? 'Vrouw' : /^(m|man)$/i.test(s) ? 'Man' : s ? 'Anders' : '', si = s => /^bruidegom$/i.test(s) ? 'Bruidegom' : /^bruid$/i.test(s) ? 'Bruid' : /^beide[n]?$/i.test(s) ? 'Beiden' : '';
  const ops = text.split(/\r?\n/).map(l => l.split(/[;\t]/).map(x => x.trim())).filter(r => r[0] && !/^naam$/i.test(r[0]))
    .map(r => { const w = r.slice(1).find(x => /^(dag|avond)(gast)?$/i.test(x)); return [r.filter((x, i) => !i || x !== w), w ? (/^a/i.test(w) ? 'Avondgast' : 'Daggast') : kind]; })
    .map(([r, kd]) => ['guests', uid(), {kind: kd, name: r[0], phone: r[1] || '', gender: g(r[2] || ''), side: si(r[3] || ''), relation: r[4] || '', diet: r.slice(5).filter(Boolean).join(', '), rsvp: 'Nog onbekend'}]);
  if (!ops.length) { $('err').textContent = 'Er staat nog geen naam in de lijst.'; return; }
  if (commit(ops, `${pl(ops.length, 'gast', 'gasten')} toegevoegd.`)) $('dlg').close();
}

/* ---------- voorbeeldprogramma (alleen op verzoek) ---------- */
const TEMPLATE = [
  ['09:00', '12:00', 'Haar, make-up en aankleden', 'Voorbereiding', ['Trouwjurk', 'Trouwpak', 'Bruidsboeket en corsages']],
  ['13:00', '13:30', 'Ontvangst met warme chocolademelk', 'Eten en drinken', ['Warme chocolademelk en glühwein', 'Gastenboek met pennen']],
  ['13:30', '14:15', 'Ceremonie', 'Ceremonie', ['Trouwringen', 'Muziek voor binnenkomst', 'Kaarsen en dennengroen']],
  ['14:15', '15:00', 'Toost en taart aansnijden', 'Eten en drinken', ['Bruidstaart', 'Champagne en alcoholvrije bubbels']],
  ['15:00', '16:15', 'Fotoshoot tussen de kerstbomen', 'Foto', ['Warme omslagdoeken', 'Lijst met groepsfoto’s']],
  ['17:00', '17:15', 'Welkomstspeech', 'Speech', ['Microfoon en geluidsinstallatie']],
  ['17:15', '19:30', 'Kerstdiner', 'Eten en drinken', ['Menukaarten', 'Naamkaartjes', 'Tafelstukken met hulst en kaarsen']],
  ['18:15', '18:25', 'Speech van de getuigen', 'Speech', []],
  ['20:00', '20:15', 'Openingsdans', 'Muziek en dans', ['Nummer voor de openingsdans']],
  ['20:15', '00:30', 'Feest', 'Muziek en dans', ['DJ of band', 'Late snack']],
  ['00:30', '01:00', 'Afscheid met sterretjes', 'Verrassing', ['Sterretjes en aanstekers', 'Bedankjes', 'Taxi’s']],
];
function template() {
  const ops = [];
  for (const [start, end, title, type, needs] of TEMPLATE) {
    const id = uid(); ops.push(['schedule', id, {start, end, title, type, prepared: false}]);
    for (const name of needs) ops.push(['needs', uid(), {name, partId: id, status: STATUS[0]}]);
  }
  commit(ops, 'Voorbeeldprogramma toegevoegd, met benodigdheden.');
}
const TIPS = [                        // [dagen vooraf, taak]; 0 = op de dag zelf
  [240, 'Ceremoniemeester kiezen'], [180, 'Voorgenomen huwelijk melden bij de gemeente (uiterlijk 2 weken vooraf)'], [150, 'Overnachting regelen voor gasten van ver'], [120, 'Getuigen vragen en doorgeven aan de gemeente (2 tot 4)'],
  [60, 'Trouwringen passen en laten graveren'], [30, 'Plan maken voor sneeuw, gladheid en regen'], [30, 'Vervoer en parkeren regelen, ook voor de terugreis'], [21, 'Trouwkleding voor het laatst passen'], [21, 'Lengte en onderwerp afstemmen met de sprekers'],
  [14, 'Definitief aantal daggasten, avondgasten en allergieën doorgeven aan de cateraar'], [14, 'Lijst met groepsfoto’s naar de fotograaf sturen'], [7, 'Dagprogramma sturen naar ceremoniemeester en leveranciers'], [1, 'Identiteitsbewijzen en ringen klaarleggen'],
  [0, 'Noodtasje meenemen: naaigarnituur, pleisters, paracetamol'], [0, 'Cadeaus en enveloppen veilig laten opbergen'], [0, 'Decoratie en gehuurde spullen laten ophalen of inpakken']];
function tips() {
  const d = localDay(settings().date);
  commit(TIPS.map(([n, title]) => {
    let due = ''; if (d && n) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - n); due = [x.getFullYear(), x.getMonth() + 1, x.getDate()].map(v => String(v).padStart(2, '0')).join('-'); if (due < today()) due = ''; }
    return ['todos', uid(), {title, when: n ? 'vooraf' : 'dag', due, tip: true}];
  }), `${TIPS.length} taken toegevoegd${d ? '' : '. Vul de trouwdatum in voordat je ze toevoegt om ook streefdata te krijgen'}.`);
}
function autoseat() {
  const {map, un} = seating(), free = tables().filter(t => t.shape !== 'hoofd').flatMap(t => map[t.id].map((q, i) => q ? null : [t.id, i]).filter(Boolean));
  if (!un.length) return toast('Alle daggasten hebben al een plek.');
  if (!free.length) return toast('Er zijn geen vrije stoelen. Voeg eerst tafels toe.');
  un.sort((a, b) => cmp(a.side || 'z', b.side || 'z') || cmp(a.relation || 'z', b.relation || 'z') || cmp(a.name, b.name));
  const ops = un.slice(0, free.length).map((g, i) => patch('guests', g.id, {tableId: free[i][0], seat: free[i][1]}));
  ui.pick = null; commit(ops, `${pl(ops.length, 'gast', 'gasten')} geplaatst, per kant en relatie bij elkaar.${un.length > ops.length ? ` Voor ${pl(un.length - ops.length, 'gast', 'gasten')} is geen stoel meer vrij; de hoofdtafel deel je zelf in.` : ''}`);
}
async function copyDiet() {
  const {map} = seating(), at = Object.fromEntries(Object.values(map).flat().filter(Boolean).map(g => [g.id, g.table])), gs = coming().filter(g => g.diet).sort((a, b) => cmp(at[a.id] || 'zz', at[b.id] || 'zz') || cmp(a.name, b.name));
  if (!gs.length) return toast('Er zijn nog geen allergieën ingevuld.');
  try { await navigator.clipboard.writeText('Allergieën en dieetwensen\n' + gs.map(g => `${at[g.id] || 'Nog geen tafel'}: ${g.name}, ${g.diet}`).join('\n')); toast('Gekopieerd. Plak de lijst in een bericht aan de cateraar.'); } catch { toast('Kopiëren is hier niet gelukt.'); }
}

/* ---------- back-up ---------- */
function openBackup() {
  if (!ready) return;
  dlg = null;
  $('form').innerHTML = `<h2>Back-up</h2><p>${mode === 'db' ? 'Je gegevens worden bewaard bij deze pagina en zijn op al je apparaten hetzelfde.' : 'Je gegevens staan alleen in deze browser, op dit apparaat. Bewaar regelmatig een back-up.'} Met een bestand zet je alles over naar een andere planner.</p>
    <div class="acts"><button type="button" data-act="export">Back-up bewaren</button><button type="button" class="sec" data-act="pick-file">Back-up terugzetten</button><button type="button" class="sec" data-act="close">Sluiten</button></div><input type="file" id="file" accept=".json,application/json" hidden><p class="note">Terugzetten vervangt alles wat er nu in staat.</p><p id="err" role="alert"></p>`;
  $('dlg').showModal();
  $('file').onchange = async e => {
    try {
      const j = JSON.parse(await e.target.files[0].text()); if (j.app !== LS || !j.data) throw 0;
      const ops = COLLS.flatMap(c => Object.keys(data[c]).map(id => [c, id, null]));
      for (const c of COLLS) for (const [id, v] of Object.entries(j.data[c] || {})) if (/^[\w-]{1,60}$/.test(id) && v && typeof v === 'object') ops.push([c, id, Object.fromEntries(Object.entries(v).filter(([, x]) => x === null || ['string', 'number', 'boolean'].includes(typeof x)))]);
      const m = new Map(ops.map(o => [o[0] + '/' + o[1], o]));
      if (commit([...m.values()], 'Back-up teruggezet.')) $('dlg').close();
    } catch { $('err').textContent = 'Dit is geen geldig back-upbestand van deze planner.'; }
  };
}
async function exportAll() {
  const text = JSON.stringify({app: LS, data}, null, 1), filename = `bruiloft-back-up-${today()}.json`;
  if (mode === 'local') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type: 'application/json'})); a.download = filename; a.click(); return setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  try { const d = await window.claude.use('downloads'); if (!d) throw 0; await d.save({filename, data: text}); } catch { $('err').textContent = 'Het bestand is niet bewaard.'; }
}

/* ---------- klikken en wijzigen ---------- */
const ACT = {
  settings: () => openForm('settings', 'main'), backup: openBackup, tips, bulk: () => openForm('bulk'), 'copy-diet': copyDiet, template, autoseat, export: exportAll,
  'pick-file': () => $('file').click(), close: () => $('dlg').close(),
  add: b => openForm(b.dataset.c, null, b.dataset.c === 'tables' ? {name: `Tafel ${1 + Math.max(0, ...tables().map(t => +(/^Tafel (\d+)$/.exec(t.name)?.[1] || 0)))}`, shape: 'rond', seats: plan().per} : b.dataset.c === 'todos' ? {when: ui.todo} : {partId: b.dataset.part || ''}),
  edit: b => data[b.dataset.c][b.dataset.id] && openForm(b.dataset.c, b.dataset.id),
  delete: () => { const {c, id} = dlg, d = data[c][id]; $('dlg').close(); if (d) commit([[c, id, null], ...(c === 'guests' ? speechOps(id, null) : c === 'schedule' ? linkPart(null, d) : [])], `${d.name || d.title} verwijderd.`); },
  go: b => location.hash = b.dataset.tab,
  'go-needs': b => { const id = 'need-' + b.dataset.part; $('n-q').value = $('n-status').value = ''; location.hash = 'benodigdheden'; setTimeout(() => $(id)?.scrollIntoView({block: 'center'}), 80); },
  mode: b => { ui.todo = b.dataset.m; render(); },
  zoom: b => { ui.zoom = Math.max(-3, Math.min(5, ui.zoom + +b.dataset.d)); render(); },
  use: b => { const a = arrange(OPTIONS.find(o => o.k === b.dataset.k), plan()); ui.sel = null; if (commit([...Object.keys(data.tables).map(id => ['tables', id, null]), ...a.tables.map(t => ['tables', uid(), t])], 'Opstelling geplaatst.')) $('plan').scrollIntoView({block: 'center'}); },
  rotate: () => { const t = data.tables[ui.sel]; if (t) commit([patch('tables', ui.sel, {rot: (num(t.rot, 0) + 15) % 360})]); },
  dup: () => { const t = data.tables[ui.sel], id = uid(); if (t && commit([['tables', id, {...t, name: t.name + ' (kopie)', ...freeSpot(t.shape, num(t.seats, 8))}]], 'Tafel gekopieerd.')) { ui.sel = id; render(); } },
  pick: b => { ui.pick = ui.pick === b.dataset.id ? null : b.dataset.id; render(); },
  unpick: () => { const id = ui.pick, g = data.guests[id]; ui.pick = null; g?.tableId ? commit([patch('guests', id, {tableId: null, seat: null})], `${g.name} heeft geen stoel meer.`) : render(); },
  'unseat-all': () => { const o = list('guests').filter(g => g.tableId).map(g => patch('guests', g.id, {tableId: null, seat: null})); o.length ? commit(o, 'Alle stoelen zijn leeg.') : toast('Er zit nog niemand aan tafel.'); },
};
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) ACT[b.dataset.act]?.(b); });
document.addEventListener('change', e => {
  const t = e.target, d = t.dataset;
  if (d.kind) commit([patch('guests', d.kind, {kind: t.value})], t.value === 'Avondgast' && data.guests[d.kind].tableId ? `${data.guests[d.kind].name} is nu avondgast en heeft geen stoel meer.` : '');
  else if (t.id === 'b-total') { const v = money(t.value); if (v === null) toast('Vul een bedrag in, bijvoorbeeld 15.000.'); else commit([patch('settings', 'main', {budget: v})]); }
  else if (d.rsvp) commit([patch('guests', d.rsvp, {rsvp: t.value})]);
  else if (d.status) commit([setStatus(d.status, t.value)]);
  else if (d.prep) commit([patch('schedule', d.prep, {prepared: t.checked})]);
  else if (d.todo) todoOps[d.todo] && commit([todoOps[d.todo](t.checked)]);
  else if (d.seat !== undefined) {
    const i = +d.seat, q = seating().map[ui.sel]?.[i], ops = [];
    if (q) ops.push(patch('guests', q.id, {tableId: null, seat: null}));
    if (t.value && data.guests[t.value]) ops.push(patch('guests', t.value, {tableId: ui.sel, seat: i}));
    commit(ops);
  }
  else if (/^x-/.test(t.id)) {
    const k = {'x-persons': ['persons', 1, 600], 'x-per': ['per', 2, 40], 'x-head': ['head', 0, 30], 'x-w': ['roomW', 4, 80], 'x-h': ['roomH', 4, 80]}[t.id];
    const v = num(t.value, null, k[1], k[2]); commit([patch('settings', 'main', {[k[0]]: v})]);
    const p = plan(); t.value = {persons: p.persons, per: p.per, head: p.head, roomW: p.W / 100, roomH: p.H / 100}[k[0]];
  }
  else if (/^[fnt]-/.test(t.id)) render();
});
for (const id of ['f-q', 'n-q']) $(id).addEventListener('input', render);
addEventListener('hashchange', () => { ui.pick = null; render(); });
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(render, 150); });

/* ---------- start; bewaart een open formulier als de pagina een nieuwe versie krijgt ---------- */
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ui: {...ui}, dlg: dlg && {...dlg, vals: formVals()}}));
const start = async (d = {}) => {
  Object.assign(ui, d.ui); render(); await openStore();
  if (d.dlg) { const w = setInterval(() => { if (!ready) return; clearInterval(w); const {c, id, vals} = d.dlg; if (!id || data[c]?.[id] || c === 'settings') openForm(c, id, vals); }, 200); setTimeout(() => clearInterval(w), 30000); }
};
hot?.ready ? hot.ready(start) : start(hot?.data);
}
