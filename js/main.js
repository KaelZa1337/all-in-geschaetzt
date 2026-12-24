// Verbindet Oberfläche, Netzwerk und (beim Host) den Raum mit den Spielregeln.
import { Room } from './room.js?v=4';
import { HostNet, ClientNet, newCode, nextCode, newToken, fingerprint, normalizeCode, supported } from './net.js?v=4';
import * as UI from './ui.js?v=5';
import { unlock, play } from './sound.js?v=4';
import { parseGerman, formatValue } from './numbers.js?v=4';
import qrcode from '../vendor/qrcode.mjs';

const { $, esc } = UI;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* Speicher voll oder gesperrt */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* egal */ } },
};
const HOST = 'aig-host'; const PLAYER = 'aig-player'; const PROFILE = 'aig-profile'; const SEEN = 'aig-seen'; const OWN = 'aig-custom';

// room: Spielstand, wenn dieses Gerät Host ist. hostNet: dessen Verbindungsstelle.
// link: die Verbindung zum Host, wenn man Gast ist. nets: alle Verbindungen, die gerade gesucht oder genutzt werden.
let hostNet = null; let link = null; const nets = new Set();
let backup = null; // letzte Sicherung vom Host, falls dieses Gerät übernehmen muss
let lost = null; // gesetzt, solange der Host nicht erreichbar ist
let tentative = false; // übernimmt gerade, aber es ist noch niemand gefolgt
const base = (code) => String(code || '').slice(0, 4);
let room = null; let loop = null; let ticker = null; let view = null; let wake = null;
const inviteUrl = (code) => `${location.origin}${location.pathname}?${extra()}raum=${code}`;
const extra = () => { const p = new URLSearchParams(location.search); return ['peerport', 'mqttport', 'relay'].filter((k) => p.has(k)).map((k) => `${k}=${p.get(k)}&`).join(''); };
const setUrl = (code) => history.replaceState(null, '', code ? inviteUrl(code) : location.pathname + (extra() ? '?' + extra().slice(0, -1) : ''));

// ---------- Start ----------
function boot() {
  UI.init({ send, next: () => room?.next() });
  UI.drawMute();
  if (!supported()) { UI.veil('Browser zu alt', 'Dieser Browser unterstützt keine Direktverbindungen (WebRTC). Bitte nimm eine aktuelle Version von Chrome, Safari, Firefox oder Edge.', { spin: false }); return; }
  const code = normalizeCode(new URLSearchParams(location.search).get('raum'));
  const h = savedHost();
  if (h && h.room.code === code) { resumeHost(h); return; }
  const p = store.get(PLAYER);
  if (code && base(p?.code) === base(code) && p.joined) { connect(code.length > p.code.length || code > p.code ? code : p.code, p.name, p.avatar, true); return; }
  if (code) askJoin(code); else home();
}

function savedHost() {
  const h = store.get(HOST);
  return h?.room?.v === 2 && Date.now() - h.at < 24 * 3600e3 ? h : null;
}

function home() {
  UI.veil(null); UI.show('home'); setUrl(null);
  const h = savedHost(); const p = store.get(PLAYER); const b = $('#btnResume');
  b.hidden = !(h || (p?.joined && Date.now() - p.at < 6 * 3600e3));
  if (h) { b.textContent = `Raum ${h.room.code} fortsetzen`; b.onclick = () => resumeHost(h); }
  else if (p) { b.textContent = `Zurück in Raum ${p.code}`; b.onclick = () => { setUrl(p.code); connect(p.code, p.name, p.avatar, true); }; }
}

function askJoin(code) {
  const prof = store.get(PROFILE) || {};
  UI.joinForm({ title: `Raum ${code}`, button: 'Mitspielen', ...prof, onBack: home, onSubmit: (name, avatar) => { store.set(PROFILE, { name, avatar }); connect(code, name, avatar); } });
}

$('#btnCreate').onclick = () => {
  const prof = store.get(PROFILE) || {};
  const make = () => UI.joinForm({ title: 'Neues Spiel', button: 'Raum eröffnen', ...prof, onBack: home, onSubmit: (name, avatar) => { store.set(PROFILE, { name, avatar }); createRoom(name, avatar); } });
  if (savedHost()?.room.game) confirmSheet('Alten Raum ersetzen?', 'Auf diesem Gerät liegt noch eine angefangene Partie. Sie geht verloren, wenn du ein neues Spiel erstellst.', 'Neues Spiel erstellen', make);
  else make();
};
$('#codeForm').onsubmit = (e) => {
  e.preventDefault();
  const code = normalizeCode($('#codeInput').value);
  if (code.length < 4) { UI.toast('Der Raumcode hat vier Buchstaben.', true); return; }
  setUrl(code);
  const h = savedHost();
  if (h?.room.code === code) resumeHost(h); else askJoin(code);
};
$('#btnRules').onclick = () => UI.sheet(UI.RULES);
document.querySelectorAll('[data-open=rules]').forEach((b) => { b.onclick = () => UI.sheet(UI.RULES); });

// ---------- Host ----------
async function loadQuestions() {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch('questions.json');
      if (r.ok) return (await r.json()).map(({ question, answer, unit, category, hints, explanation }) => ({ text: question, answer, unit, category, hints, explanation }));
    } catch { /* gleich noch einmal */ }
    await new Promise((ok) => setTimeout(ok, 700));
  }
  UI.toast('Die Fragen konnten nicht geladen werden. Bitte lade die Seite neu.', true);
  return [];
}

const seenList = () => { const s = store.get(SEEN); return Array.isArray(s) ? s : []; };

const saveRoom = (me) => () => { if (!tentative) save(me); };

async function createRoom(name, avatar) {
  UI.veil('Raum wird eröffnet …');
  const me = { token: newToken(), name, avatar };
  room = new Room({ code: newCode(), questions: await loadQuestions(), custom: store.get(OWN) || [], seen: seenList(), onSave: saveRoom(me) });
  const taken = () => { hostNet.close(); room.code = newCode(); openHost(me, taken); };
  openHost(me, taken);
}

async function resumeHost(h) {
  setUrl(h.room.code);
  UI.veil('Raum wird fortgesetzt …', 'Deine Mitspieler kommen gleich automatisch zurück.');
  room = Room.restore(h.room, { questions: await loadQuestions(), seen: seenList(), onSave: saveRoom(h) });
  let tries = 0;
  openHost(h, () => {
    if (++tries >= 4) UI.veil('Raum ist noch belegt', 'Läuft das Spiel noch in einem anderen Tab? Dann schließe ihn. Ich versuche es weiter.', { buttons: [['Zur Startseite', leaveNow]] });
  });
  // Hat inzwischen jemand anderes übernommen? Dann als Mitspieler dorthin.
  probe();
}

function openHost(me, onTaken) {
  loop = { isHost: true, close() {}, send(o) { const t = JSON.stringify(o); queueMicrotask(() => { if (room) fromLoop(JSON.parse(t)); }); } };
  const mine = room;
  const slow = setTimeout(() => {
    if (!hostNet?.ready && !tentative && room === mine) UI.veil('Keine Verbindung', 'Der Vermittlungsserver antwortet nicht. Prüfe deine Internetverbindung.', { buttons: [['Erneut versuchen', () => location.reload(), 'gold'], ['Zur Startseite', leaveNow]] });
  }, 15000);
  hostNet = new HostNet({ code: room.code, room,
    onTaken: () => { clearTimeout(slow); onTaken(); },
    onStatus: (on) => { if (hostNet?.ready && !tentative && view?.phase === 'lobby' && !on) UI.toast('Verbindung zum Vermittlungsserver unterbrochen. Neue Spieler können gerade nicht beitreten.', true); },
    onReady: async () => {
      clearTimeout(slow);
      if (!tentative) { UI.veil(null); setUrl(room.code); store.del(PLAYER); }
      const token = await fingerprint(me.token);
      if (room !== mine) return;
      room.lastTick = Date.now();
      room.join(loop, { token, name: me.name || 'Host', avatar: me.avatar, resume: !!room.members.length });
      clearInterval(ticker); lastTk = Date.now(); ticker = setInterval(tick, 250);
      keepAwake();
    } });
}

let beat = 0; let lastTk = 0;
function tick() {
  if (!room) return;
  const now = Date.now(); const gap = now - lastTk; lastTk = now;
  if (gap > 9000 && !tentative) room.suspend();
  room.tick();
  if (++beat % 8 === 0 && room.running()) room.onSave(room);
  // Nach einer Pause oder ganz allein im Raum: Vielleicht läuft die Partie längst bei jemand anderem.
  if (gap > 9000 || (beat % 80 === 0 && room.members.some((m) => !m.connected))) probe();
}
function save(me) {
  store.set(HOST, { at: Date.now(), token: me.token, name: me.name, avatar: me.avatar, room: room.snapshot() });
  store.set(SEEN, room.seen.slice(-400));
}

/** Nachrichten des eigenen Raums an die eigene Oberfläche. */
function fromLoop(msg) {
  if (tentative) {
    if (msg.t !== 'view' || room.claim) return;
    // Der erste Mitspieler ist gefolgt: Ab jetzt ist dieses Gerät der Host.
    tentative = false; clearLost(); closeNets();
    setUrl(room.code); store.del(PLAYER); room.onSave(room);
    UI.toast('Du bist jetzt der Host. Lass diesen Tab bitte offen.');
  }
  onMessage(msg);
}

/** Läuft unter einem Nachfolge-Code schon eine Partie weiter? */
let probing = 0;
function probe() {
  if (probing || !room || tentative) return;
  const h = store.get(HOST); if (!h) return;
  for (const k of [1, 2]) { probing++; client(nextCode(room.code, k), h, { resume: true, onFail: () => { probing--; } }); }
}
function stepDown(c, v) {
  const h = store.get(HOST); const old = hostNet;
  for (const conn of room.conns.keys()) if (!conn.isHost) conn.send({ t: 'moved', code: v.code });
  setTimeout(() => old.close(), 700);
  clearInterval(ticker); room = null; hostNet = null; probing = 0; store.del(HOST);
  store.set(PLAYER, { code: v.code, token: h.token, name: h.name, avatar: h.avatar, joined: true, at: Date.now() });
  setUrl(v.code);
  UI.toast(`${v.members.find((m) => m.id === v.hostId)?.name || 'Jemand'} ist jetzt der Host.`);
}

// ---------- Mitspieler ----------
const FAIL = {
  noroom: ['Raum nicht gefunden', (c) => `Unter dem Code ${c} ist gerade kein Spiel offen. Stimmt der Code, und hat der Host den Tab noch geöffnet?`],
  timeout: ['Verbindung fehlgeschlagen', () => 'Der Host ist nicht erreichbar. Hat der Host das Spiel offen und im Vordergrund? Ladet am besten beide die Seite einmal neu.'],
  signal: ['Kein Kontakt zum Server', () => 'Dein Browser erreicht den Vermittlungsserver nicht. Schalte VPN oder Werbeblocker aus, wechsle kurz zwischen WLAN und mobilen Daten oder nimm Chrome.'],
  network: ['Verbindung fehlgeschlagen', () => 'Bitte prüfe deine Internetverbindung.'],
  closed: ['Verbindung fehlgeschlagen', () => 'Der Host hat die Verbindung geschlossen.'],
  browser: ['Browser zu alt', () => 'Dieser Browser unterstützt keine Direktverbindungen. Bitte nimm einen aktuellen Browser.'],
};

/** Eine Verbindung aufbauen. keep: nach Fehlern immer weiter versuchen. */
function client(code, me, { resume = false, keep = false, onFail = () => {} } = {}) {
  const c = new ClientNet({
    code, established: keep,
    hello: () => ({ t: 'join', token: me.token, name: me.name, avatar: me.avatar, resume: resume || !!view }),
    onMessage: (msg) => { if (nets.has(c)) fromHost(c, msg); },
    onLost: (why, silent) => {
      if (!nets.has(c) || (c !== link && link)) return;
      beginLost(view ? Math.max(1000, 15000 - silent) : 3000);
      // Der Vermittlungsserver kennt den alten Host nicht mehr: Er ist wirklich weg.
      if (why === 'noroom' && c === link && lost) { lost.gone = true; if (tentative) room.hostGone = true; }
    },
    onFail: (why) => { if (nets.delete(c)) onFail(why); },
  });
  nets.add(c);
  return c;
}
function closeNets(except) { for (const c of [...nets]) if (c !== except) { nets.delete(c); c.close(); } if (link !== except) link = null; }

function connect(code, name, avatar, resume = false) {
  const old = store.get(PLAYER); const known = base(old?.code) === base(code);
  const me = { token: known ? old.token : newToken(), name, avatar };
  store.set(PLAYER, { code, ...me, joined: known && !!old.joined, at: Date.now() });
  setUrl(code);
  UI.veil(resume ? 'Zurück an den Tisch …' : 'Verbinde …', `Raum ${code}`);
  clearLost(); closeNets();
  const fail = (why) => {
    const [t, x] = FAIL[why] || FAIL.network;
    UI.veil(t, x(code), { spin: false, buttons: [['Erneut versuchen', () => connect(code, name, avatar), 'gold'], ['Anderer Code', leaveNow]] });
  };
  client(code, me, { resume, keep: resume, onFail: (why) => {
    if (why !== 'noroom') { fail(why); return; }
    // Hat der Host gewechselt, trägt der Raum eine neue Nummer.
    UI.veil('Raum wird gesucht …', `Raum ${code}`);
    let open = 3;
    for (const k of [1, 2, 3]) client(nextCode(code, k), me, { onFail: () => { if (--open === 0) fail('noroom'); } });
  } });
}

function fromHost(c, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'view') {
    if (room && !tentative) stepDown(c, msg.v);
    if (tentative) dropTentative();
    if (link !== c) { link = c; closeNets(c); }
    clearLost();
    const p = store.get(PLAYER);
    if (p && (p.code !== msg.v.code || !p.joined)) { store.set(PLAYER, { ...p, code: msg.v.code, joined: true, at: Date.now() }); setUrl(msg.v.code); }
    if (!view) keepAwake();
    onMessage(msg);
    return;
  }
  if (room) return; // Antworten beim Nachsehen (probe) sind hier uninteressant.
  if (msg.t === 'backup') { backup = msg; return; }
  if (msg.t === 'handover') { backup = msg; closeNets(); beginLost(0); if (lost) lost.gone = true; return; }
  if (msg.t === 'moved') { closeNets(); client(normalizeCode(msg.code), store.get(PLAYER), { resume: true, keep: true }); return; }
  onMessage(msg);
}

// ---------- Host verschwunden: Nachfolge ----------
function clearLost() { if (lost) { lost.forEach(clearTimeout); lost = null; } }
function beginLost(grace) {
  if (lost || (room && !tentative)) return;
  lost = [];
  UI.setFrozen(true);
  UI.veil('Warte auf Host', grace ? 'Die Verbindung ist unterbrochen. Kommt der Host nicht zurück, übernimmt gleich der nächste Spieler.' : 'Der Host ist gegangen. Der nächste Spieler übernimmt.', { buttons: [['Erneut versuchen', () => location.reload()], ['Raum verlassen', leaveNow, 'link']] });
  const me = store.get(PLAYER); if (!me) return;
  const code = view?.code || me.code;
  const heirs = view && backup ? backup.b.members.filter((m) => m.connected && !m.isHost).map((m) => m.id) : [];
  const rank = backup ? heirs.indexOf(backup.you) : -1;
  lost.push(setTimeout(() => { for (const k of rank === 0 ? [2, 3] : [1, 2, 3]) client(nextCode(code, k), me, { resume: true, keep: true }); }, grace));
  if (rank >= 0) lost.push(setTimeout(() => takeOver(nextCode(code), me), grace + rank * 14000));
}

async function takeOver(code, me) {
  const waiting = lost;
  if (room || !waiting) return;
  const again = () => { if (lost === waiting) lost.push(setTimeout(() => takeOver(code, me), 8000)); };
  const questions = await loadQuestions();
  if (room || lost !== waiting) return;
  if (!questions.length) { again(); return; }
  for (const c of [...nets]) if (c.code === code) { nets.delete(c); c.close(); }
  tentative = true;
  room = Room.takeOver(backup.b, backup.you, { code, questions, seen: seenList(), hostGone: !!lost.gone, onSave: saveRoom(me) });
  UI.veil('Du übernimmst als Host', 'Die anderen verbinden sich gleich mit dir.', { buttons: [['Raum verlassen', leaveNow, 'link']] });
  openHost(me, () => { dropTentative(); if (lost) client(code, me, { resume: true, keep: true }); again(); });
}
function dropTentative() {
  if (!tentative) return;
  tentative = false; clearInterval(ticker);
  hostNet?.close(); hostNet = null; room = null;
}

const DENIED = {
  full: ['Der Raum ist voll', 'An diesem Tisch sitzen schon 10 Spieler.'],
  kicked: ['Du wurdest entfernt', 'Der Host hat dich aus dem Raum genommen.'],
  left: ['Raum verlassen', 'Bis zum nächsten Mal!'],
  replaced: ['In einem anderen Tab geöffnet', 'Du spielst jetzt in dem anderen Tab oder Fenster weiter.'],
};

function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'ping') { if (!room && !lost) UI.syncTime(msg.r); return; }
  if (msg.t === 'toast') { UI.toast(String(msg.text), msg.bad); return; }
  if (msg.t === 'denied') {
    clearLost(); closeNets();
    if (msg.reason !== 'replaced') store.del(PLAYER);
    const code = room?.code || new URLSearchParams(location.search).get('raum');
    const [t, x] = DENIED[msg.reason] || DENIED.kicked;
    const again = { full: ['Erneut versuchen', () => askAgain(code), 'gold'], replaced: ['Hier weiterspielen', () => location.reload(), 'gold'] }[msg.reason];
    UI.veil(t, x, { spin: false, buttons: [...(again ? [again] : []), ['Zur Startseite', () => { view = null; home(); }]] });
    return;
  }
  if (msg.t !== 'view') return;
  view = msg.v;
  UI.setFrozen(false);
  if (view.paused) UI.veil('Pause', room ? 'Alle warten auf dich.' : 'Der Host hat die Partie angehalten.', { spin: false, buttons: room ? [['Weiterspielen', () => room.setPaused(false), 'gold']] : [] });
  else if (view.hold) UI.veil('Gleich geht es weiter', 'Die Mitspieler verbinden sich wieder.');
  else UI.veil(null);
  UI.render(view);
  if (view.phase === 'lobby') drawInvite();
}
const askAgain = (code) => { UI.veil(null); view = null; askJoin(code); };

function send(msg) { if (room) { room.receive(loop, msg); return true; } return link?.send(msg); }

function leaveNow() {
  clearInterval(ticker);
  clearLost(); closeNets();
  hostNet?.close(); hostNet = null;
  if (room && !tentative) store.del(HOST); else store.del(PLAYER);
  room = null; view = null; backup = null; tentative = false; probing = 0;
  UI.sheet(null); home();
}
function leave() {
  const heir = room?.members.some((m) => m.connected && !m.isHost);
  const text = !room ? 'Deine Chips sind dann weg, und du kannst nicht mehr auf deinen Platz zurück.' : heir ? 'Du bist der Host. Der nächste Spieler übernimmt, und die Partie geht ohne dich weiter.' : 'Du bist der Host und allein im Raum. Der Raum wird geschlossen.';
  confirmSheet('Raum wirklich verlassen?', text, 'Verlassen', () => {
    if (room) {
      clearInterval(ticker);
      const b = room.resign();
      for (const [conn, id] of room.conns) if (!conn.isHost) conn.send({ t: 'handover', b, you: id });
    } else link?.send({ t: 'leave' });
    setTimeout(leaveNow, 700);
  });
}

function confirmSheet(title, text, yes, fn) {
  UI.sheet(`<h2>${title}</h2><p>${text}</p><button class="btn coral">${yes}</button><button class="btn">Abbrechen</button>`, (b) => {
    const [a, c] = b.querySelectorAll('button');
    a.onclick = () => { UI.sheet(null); fn(); }; c.onclick = () => UI.sheet(null);
  });
}

// ---------- Lobby ----------
const shareText = () => `Komm an den Tisch bei ALL-IN GESCHÄTZT! Raumcode: ${view.code}`;
let qrFor = '';
const qrSvg = (code) => { const q = qrcode(0, 'M'); q.addData(inviteUrl(code)); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); };
function drawInvite() {
  if (qrFor === view.code) return;
  qrFor = view.code;
  $('#qr').innerHTML = qrSvg(view.code);
  $('#waBtn').href = 'https://wa.me/?text=' + encodeURIComponent(`${shareText()}\n${inviteUrl(view.code)}`);
}
async function share() {
  const url = inviteUrl(view.code);
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: 'ALL-IN GESCHÄTZT', text: shareText(), url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); UI.toast('Link kopiert.'); } catch {
    UI.sheet('<h2>Einladungslink</h2><input readonly>', (b) => { const i = $('input', b); i.value = url; i.select(); });
  }
}
$('#shareBtn').onclick = share;
$('#lobbyLeave').onclick = leave; $('#endLeave').onclick = leave;
$('#startBtn').onclick = () => { const r = room.start(); if (!r.ok) UI.toast(r.error, true); };
$('#againBtn').onclick = () => room.backToLobby();
$('#settingsForm').onchange = () => {
  const f = $('#settingsForm');
  room.setSettings({ mode: f.mode.value, ...Object.fromEntries(['startChips', 'smallBlind', 'bigBlind', 'blindEvery', 'thinkSeconds', 'betSeconds', 'rebuys', 'rebuyRounds'].map((k) => [k, f[k].value])) });
  setTimeout(() => { for (const k in room.settings) if (k !== 'mode') f[k].value = room.settings[k]; });
};
$('#settingsForm').onsubmit = (e) => e.preventDefault();
$('#lobbyPlayers').onclick = (e) => { const id = e.target.closest('[data-kick]')?.dataset.kick; if (id) askKick(id); };
function askKick(id) {
  const m = room.members.find((x) => x.id === id); if (!m) return;
  confirmSheet(`${esc(m.name)} entfernen?`, 'Der Platz wird frei. Das lässt sich in diesem Raum nicht rückgängig machen.', 'Entfernen', () => room.remove(id));
}

$('#customBtn').onclick = customSheet;
function customSheet() {
  const keep = () => store.set(OWN, room.custom);
  UI.sheet(`<h2>Eigene Fragen</h2><p>Sie kommen bevorzugt dran. Fair ist es, wenn jemand sie schreibt, der nicht mitspielt, denn du kennst die Lösung.</p>
    <form class="stackv"><label class="field">Frage<input name="q" maxlength="160" required></label>
    <div class="grid2" style="margin:0"><label class="field">Lösung (Zahl)<input name="a" inputmode="decimal" required></label><label class="field">Einheit<input name="u" maxlength="16" placeholder="z. B. m, Jahr"></label></div><p class="seen"></p>
    <label class="field">Hinweis 1 (freiwillig)<input name="h1" maxlength="120"></label><label class="field">Hinweis 2 (freiwillig)<input name="h2" maxlength="120"></label>
    <button class="btn gold">Frage hinzufügen</button></form><ul class="plist"></ul>`, (b) => {
    const f = $('form', b);
    const list = () => { $('.plist', b).innerHTML = room.custom.map((q, i) => `<li><span>${esc(q.text)} (${esc(formatValue(q.answer, q.unit))})</span><button type="button" class="btn" data-i="${i}">Löschen</button></li>`).join(''); };
    list();
    f.a.oninput = f.u.oninput = () => { const n = parseGerman(f.a.value); $('.seen', b).textContent = !f.a.value ? '' : n === null ? 'Das ist keine gültige Zahl' : `Erkannt: ${formatValue(n, f.u.value.trim())}`; };
    f.onsubmit = (e) => {
      e.preventDefault();
      const answer = parseGerman(f.a.value); const text = f.q.value.trim();
      if (answer === null) { UI.toast('Die Lösung muss eine Zahl sein.', true); return; }
      if (room.custom.some((q) => q.text === text)) { UI.toast('Diese Frage gibt es schon.', true); return; }
      room.addQuestion({ text, answer, unit: f.u.value.trim() || 'Punkte', category: 'Eigene Frage', hints: [f.h1.value.trim() || 'Zu dieser Frage gibt es keinen Hinweis.', f.h2.value.trim() || 'Zu dieser Frage gibt es keinen weiteren Hinweis.'], explanation: '' });
      keep(); f.reset(); $('.seen', b).textContent = ''; list(); f.q.focus();
    };
    $('.plist', b).onclick = (e) => { const i = e.target.dataset.i; if (i !== undefined) { room.removeQuestion(Number(i)); keep(); list(); } };
  });
}

// ---------- Menü im Spiel ----------
$('#menuBtn').onclick = () => {
  if (!view) return;
  const others = view.members.filter((m) => !m.isHost);
  UI.sheet(`<h2>Raum ${view.code}</h2>
    ${room ? `<button class="btn gold" data-m="pause">Partie pausieren</button><button class="btn" data-m="skip">Frage überspringen (Einsätze zurück)</button>` : ''}
    <button class="btn" data-m="invite">Einladung zeigen</button><button class="btn" data-m="rules">So geht’s</button>
    ${room && others.length ? `<h3>Mitspieler</h3><ul class="plist">${others.map((m) => `<li><span>${m.avatar} ${esc(m.name)}${m.connected ? '' : ' (offline)'}</span><button class="btn" data-k="${m.id}">Entfernen</button></li>`).join('')}</ul>` : ''}
    ${room ? '<button class="btn" data-m="stop">Partie beenden und werten</button>' : ''}<button class="btn link" data-m="leave">Raum verlassen</button>`, (b) => {
    b.onclick = (e) => {
      const { m, k } = e.target.closest('button')?.dataset || {};
      if (k) askKick(k);
      if (m === 'pause') { UI.sheet(null); room.setPaused(true); }
      if (m === 'skip') { UI.sheet(null); if (!room.skipQuestion()) UI.toast('Die Lösung ist schon aufgedeckt.', true); }
      if (m === 'rules') { b.onclick = null; UI.sheet(UI.RULES); }
      if (m === 'invite') { b.onclick = null; UI.sheet(`<h2>Raum ${view.code}</h2><div id="qr2" style="width:220px;max-width:60vw;margin:auto;background:#fff;padding:12px;border-radius:12px">${qrSvg(view.code)}</div><p class="fine">Wer später dazukommt, schaut bis zur nächsten Partie zu.</p><button class="btn gold">Link teilen</button>`, (c) => { $('.btn', c).onclick = share; }); }
      if (m === 'stop') confirmSheet('Partie beenden?', 'Offene Einsätze gehen zurück. Es gewinnt, wer die meisten Chips hat.', 'Beenden und werten', () => room.endGame());
      if (m === 'leave') leave();
    };
  });
};

// ---------- Gerät ----------
async function keepAwake() {
  if (wake || !navigator.wakeLock || document.hidden) return;
  try { wake = 'pending'; wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } catch { wake = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (view) keepAwake();
  if (room?.running() && Date.now() - hiddenAt > 4000) UI.toast('Dein Tab war im Hintergrund. Bist du zu lange weg, übernimmt jemand anderes.', true);
});
let hiddenAt = 0;
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { unlock(); if (view) keepAwake(); }, { passive: true });
addEventListener('beforeunload', (e) => { if (room?.running()) e.preventDefault(); });
// Beim Schließen sauber abmelden, damit der Raumcode sofort wieder frei ist.
addEventListener('pagehide', () => { if (room && hostNet?.ready) room.onSave(room); hostNet?.close(); for (const c of nets) c.close(); });
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

boot();
