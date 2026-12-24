// Verbindet Oberfläche, Netzwerk und (beim Host) den Raum mit den Spielregeln.
import { Room } from './room.js';
import { HostNet, ClientNet, newCode, newToken, normalizeCode, supported } from './net.js?v=2';
import * as UI from './ui.js';
import { unlock, play } from './sound.js';
import { parseGerman, formatValue } from './numbers.js';
import qrcode from '../vendor/qrcode.mjs';

const { $, esc } = UI;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* Speicher voll oder gesperrt */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* egal */ } },
};
const HOST = 'aig-host'; const PLAYER = 'aig-player'; const PROFILE = 'aig-profile'; const SEEN = 'aig-seen'; const OWN = 'aig-custom';

let room = null; let net = null; let loop = null; let ticker = null; let view = null; let wake = null;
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
  if (code && p?.code === code && p.joined) { connect(code, p.name, p.avatar, true); return; }
  if (code) askJoin(code); else home();
}

function savedHost() {
  const h = store.get(HOST);
  return h?.room?.v === 1 && Date.now() - h.at < 24 * 3600e3 ? h : null;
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
  if (code.length !== 4) { UI.toast('Der Raumcode hat vier Buchstaben.', true); return; }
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

async function createRoom(name, avatar) {
  UI.veil('Raum wird eröffnet …');
  const questions = await loadQuestions();
  const token = newToken();
  room = new Room({ code: newCode(), questions, custom: store.get(OWN) || [], seen: seenList(), onSave: () => save(token) });
  openHost(token, () => { room.code = newCode(); reopen(); }, () => {
    room.join(loop, { token, name, avatar });
  });
  function reopen() { net.close(); net = null; openNet(() => { room.code = newCode(); reopen(); }, () => room.join(loop, { token, name, avatar })); }
}

async function resumeHost(h) {
  setUrl(h.room.code);
  UI.veil('Raum wird fortgesetzt …', 'Deine Mitspieler kommen gleich automatisch zurück.');
  const questions = await loadQuestions();
  room = Room.restore(h.room, { questions, seen: seenList(), onSave: () => save(h.token) });
  let tries = 0;
  openHost(h.token, () => {
    if (++tries >= 4) UI.veil('Raum ist noch belegt', 'Läuft das Spiel noch in einem anderen Tab? Dann schließe ihn. Ich versuche es weiter.', { buttons: [['Zur Startseite', leaveNow]] });
  }, () => room.join(loop, { token: h.token, resume: true, name: 'Host' }));
}

function openHost(token, onTaken, onReady) {
  loop = { isHost: true, close() {}, send(o) { const s = JSON.stringify(o); queueMicrotask(() => onMessage(JSON.parse(s))); } };
  openNet(onTaken, onReady);
}
function openNet(onTaken, onReady) {
  const slow = setTimeout(() => { if (!net?.ready) UI.veil('Keine Verbindung', 'Der Vermittlungsserver antwortet nicht. Prüfe deine Internetverbindung.', { buttons: [['Erneut versuchen', () => location.reload(), 'gold'], ['Zur Startseite', leaveNow]] }); }, 15000);
  net = new HostNet({ code: room.code, room, onTaken: () => { clearTimeout(slow); onTaken(); },
    onStatus: (on) => { if (net?.ready && view?.phase === 'lobby' && !on) UI.toast('Verbindung zum Vermittlungsserver unterbrochen. Neue Spieler können gerade nicht beitreten.', true); },
    onReady: () => {
      clearTimeout(slow);
      UI.veil(null); setUrl(room.code); store.del(PLAYER);
      room.lastTick = Date.now();
      onReady();
      clearInterval(ticker); ticker = setInterval(() => { room.tick(); if (++beat % 8 === 0 && room.running()) room.onSave(room); }, 250);
      keepAwake();
    } });
}
let beat = 0;
function save(token) {
  store.set(HOST, { at: Date.now(), token, room: room.snapshot() });
  store.set(SEEN, room.seen.slice(-400));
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

function connect(code, name, avatar, resume = false) {
  const old = store.get(PLAYER);
  const token = old?.code === code ? old.token : newToken();
  store.set(PLAYER, { code, token, name, avatar, joined: !!old?.joined && old.code === code, at: Date.now() });
  setUrl(code);
  UI.veil(resume ? 'Zurück an den Tisch …' : 'Verbinde …', `Raum ${code}`);
  net?.close();
  net = new ClientNet({
    code, established: resume,
    hello: () => ({ t: 'join', token, name, avatar, resume: resume || !!view }),
    onMessage,
    onLost: () => {
      UI.setFrozen(true);
      UI.veil('Warte auf Host', 'Die Verbindung zum Host ist unterbrochen. Die Uhr steht, dein Platz bleibt frei.', { buttons: [['Erneut versuchen', () => location.reload()], ['Raum verlassen', leaveNow, 'link']] });
    },
    onFail: (why) => {
      const [t, x] = FAIL[why] || FAIL.network;
      UI.veil(t, x(code), { spin: false, buttons: [['Erneut versuchen', () => connect(code, name, avatar), 'gold'], ['Anderer Code', () => { leaveNow(); }]] });
    },
  });
}

const DENIED = {
  full: ['Der Raum ist voll', 'An diesem Tisch sitzen schon 10 Spieler.'],
  kicked: ['Du wurdest entfernt', 'Der Host hat dich aus dem Raum genommen.'],
  left: ['Raum verlassen', 'Bis zum nächsten Mal!'],
  replaced: ['In einem anderen Tab geöffnet', 'Du spielst jetzt in dem anderen Tab oder Fenster weiter.'],
};

function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'ping') { if (!room) UI.syncTime(msg.r); return; }
  if (msg.t === 'toast') { UI.toast(String(msg.text), msg.bad); return; }
  if (msg.t === 'denied') {
    net.close();
    if (msg.reason !== 'replaced') store.del(PLAYER);
    const code = room?.code || new URLSearchParams(location.search).get('raum');
    const [t, x] = DENIED[msg.reason] || DENIED.kicked;
    const again = { full: ['Erneut versuchen', () => askAgain(code), 'gold'], replaced: ['Hier weiterspielen', () => location.reload(), 'gold'] }[msg.reason];
    UI.veil(t, x, { spin: false, buttons: [...(again ? [again] : []), ['Zur Startseite', () => { view = null; home(); }]] });
    return;
  }
  if (msg.t !== 'view') return;
  const first = !view;
  view = msg.v;
  if (!room) {
    const p = store.get(PLAYER);
    if (p && (first || !p.joined)) store.set(PLAYER, { ...p, joined: true, at: Date.now() });
    keepAwake();
  }
  UI.setFrozen(false);
  if (view.paused) UI.veil('Pause', room ? 'Alle warten auf dich.' : 'Der Host hat die Partie angehalten.', { spin: false, buttons: room ? [['Weiterspielen', () => room.setPaused(false), 'gold']] : [] });
  else if (view.hold) UI.veil('Gleich geht es weiter', 'Die Mitspieler verbinden sich wieder.');
  else UI.veil(null);
  UI.render(view);
  if (view.phase === 'lobby') drawInvite();
}
const askAgain = (code) => { UI.veil(null); view = null; askJoin(code); };

function send(msg) { if (room) { room.receive(loop, msg); return true; } return net?.send(msg); }

function leaveNow() {
  clearInterval(ticker);
  net?.close(); net = null;
  if (room) store.del(HOST); else store.del(PLAYER);
  room = null; view = null;
  UI.sheet(null); home();
}
function leave() {
  confirmSheet('Raum wirklich verlassen?', room ? 'Du bist der Host. Wenn du gehst, ist das Spiel für alle zu Ende.' : 'Deine Chips sind dann weg, und du kannst nicht mehr auf deinen Platz zurück.', 'Verlassen', () => {
    if (room) { for (const m of [...room.members]) if (!m.isHost) room.remove(m.id, 'left'); } else net?.send({ t: 'leave' });
    setTimeout(leaveNow, 250);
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
  room.setSettings({ mode: f.mode.value, ...Object.fromEntries(['startChips', 'smallBlind', 'bigBlind', 'blindEvery', 'thinkSeconds'].map((k) => [k, f[k].value])) });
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
  if (room?.running() && Date.now() - hiddenAt > 4000) UI.toast('Dein Tab war im Hintergrund. Bitte lass ihn offen, sonst steht das Spiel für alle.', true);
});
let hiddenAt = 0;
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { unlock(); if (view) keepAwake(); }, { passive: true });
addEventListener('beforeunload', (e) => { if (room?.running()) e.preventDefault(); });
// Beim Schließen sauber abmelden, damit der Raumcode sofort wieder frei ist.
addEventListener('pagehide', () => { if (room && net?.ready) room.onSave(room); net?.close(); });
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

boot();
