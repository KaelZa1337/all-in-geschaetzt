// Oberfläche: zeichnet die Sicht (view), die der Host schickt. Kennt keine Geheimnisse und keine Regeln.
import { parseGerman, formatValue, formatNumber, formatChips } from './numbers.js?v=4';
import { revealPlan, GUESS_STEP, LEAD_IN } from './timing.js?v=4';
import { AVATARS } from './room.js?v=4';
import { play, vibrate, isMuted, setMuted } from './sound.js?v=4';
import { confetti, flyChips } from './fx.js?v=4';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const html = (el, s) => { if (el.dataset.h !== s) { el.dataset.h = s; el.innerHTML = s; } };

let view = null;
let received = 0; // Zeitpunkt der letzten Zeitangabe vom Host
let frozen = false;
let hooks = {}; // send(msg), menu(), ...
let revealStage = 'none'; // none | guesses | answer
let timers = [];

export function init(h) { hooks = h; requestAnimationFrame(loop); }

// ---------- Bildschirme ----------
export function show(id) {
  for (const m of document.querySelectorAll('main')) m.hidden = m.id !== id;
  document.body.classList.toggle('playing', id === 'game');
  if (id !== 'game') { clearTimers(); view = id === 'lobby' || id === 'end' ? view : null; }
}

export function toast(text, bad = false) {
  const d = document.createElement('div');
  d.textContent = text; if (bad) d.className = 'bad';
  $('#toasts').append(d);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => d.remove(), 3600);
}

/** Vollflächige Meldung. buttons: [[Text, Funktion, Klasse]] */
export function veil(title, text = '', { spin = true, buttons = [] } = {}) {
  const v = $('#veil');
  if (!title) { v.hidden = true; return; }
  v.hidden = false;
  $('.spin', v).hidden = !spin;
  $('h2', v).textContent = title; $('p', v).textContent = text;
  const b = $('.stackv', v); b.textContent = '';
  for (const [label, fn, cls = ''] of buttons) {
    const el = document.createElement('button');
    el.className = 'btn ' + cls; el.textContent = label; el.onclick = fn; b.append(el);
  }
}

export function sheet(content, bind) {
  const s = $('#sheet');
  if (!content) { s.hidden = true; return; }
  $('.body', s).innerHTML = content; s.hidden = false;
  bind?.($('.body', s));
}
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet' || e.target.closest('.close')) sheet(null); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') sheet(null); });

export const RULES = `<h2>So geht’s</h2>
<ol><li>Zwei Spieler setzen die Blinds. Dann kommt eine Schätzfrage.</li>
<li>Alle tippen gleichzeitig und geheim eine Zahl. Wer nichts tippt, passt. Läuft die Zeit ab, zählt die eingetippte Zahl.</li>
<li>Jetzt wird reihum gesetzt wie beim Poker: passen, schieben, mitgehen, erhöhen oder All-in.</li>
<li>Beim Aufdecken gewinnt, wer am nächsten an der Lösung liegt. Bei Gleichstand wird geteilt.</li>
<li>Passen alle anderen, gewinnst du sofort, ohne dass deine Schätzung zählt. Bluffen lohnt sich!</li>
<li>Nach jeder Runde liegen alle Schätzungen offen, auch die von Spielern, die gepasst haben.</li></ol>
<h3>Gut zu wissen</h3>
<ul><li>Im Modus „Klassisch“ gibt es drei Setzrunden, dazwischen je einen Hinweis. Die Schätzung bleibt, wie sie ist.</li>
<li>Wer all-in ist, kann nur um den Teil spielen, den er selbst mitgegangen ist. Um den Rest geht es in Side Pots.</li>
<li>Ohne Chips bist du raus. Mit einem Rebuy steigst du mit neuem Startkapital wieder ein. Das geht nur zwischen zwei Runden und nur zu Beginn der Partie, so oft es der Host erlaubt. Wer übrig bleibt, gewinnt.</li>
<li>Seite aus Versehen geschlossen? Einfach den Link noch einmal öffnen, dein Platz bleibt frei.</li>
<li>Ist der Host länger weg, übernimmt automatisch der nächste Spieler. Die laufende Frage wird dann ersetzt, die Einsätze gehen zurück.</li></ul>`;

// ---------- Beitreten ----------
export function joinForm({ title, button, name, avatar, onSubmit, onBack }) {
  show('join');
  $('#joinTitle').textContent = title; $('#joinBtn').textContent = button;
  $('#nameInput').value = name || '';
  let chosen = AVATARS.includes(avatar) ? avatar : AVATARS[Math.floor(Math.random() * AVATARS.length)];
  const box = $('#avatars');
  const draw = () => { box.innerHTML = AVATARS.map((a) => `<button type="button" role="radio" aria-label="Avatar ${a}" aria-checked="${a === chosen}">${a}</button>`).join(''); };
  draw();
  box.onclick = (e) => { const b = e.target.closest('button'); if (b) { chosen = b.textContent; for (const x of box.children) x.setAttribute('aria-checked', x === b); play('tap'); } };
  $('#joinForm').onsubmit = (e) => {
    e.preventDefault();
    const n = $('#nameInput').value.trim();
    if (!n) { toast('Bitte gib deinen Namen ein.', true); return; }
    $('#nameInput').blur();
    onSubmit(n, chosen);
  };
  $('#joinBack').onclick = onBack;
}

// ---------- Personen ----------
const who = (id) => view.members.find((m) => m.id === id) || view.gone[id] || { name: 'Gast', avatar: '👤' };
const nm = (id) => (id === view.you ? 'Du' : esc(who(id).name));
const verb = (id, du, er) => (id === view.you ? du : er);

// ---------- Hauptfunktion ----------
export function render(v) {
  const prev = view;
  view = v; received = performance.now();
  if (v.phase === 'lobby') { if ($('#lobby').hidden) show('lobby'); view = v; renderLobby(); return; }
  if (v.phase === 'gameover') { if ($('#end').hidden) { show('end'); view = v; sheet(null); play('final'); confetti({ count: 220, power: 1.4 }); setTimeout(() => confetti({ count: 120 }), 900); } renderEnd(); return; }
  if ($('#game').hidden) { show('game'); $('#toasts').textContent = ''; view = v; ctlKey = ''; revealStage = 'none'; draft = { hand: 0, text: '' }; }
  renderGame(prev?.game && prev.phase !== 'gameover' && prev.phase !== 'lobby' ? prev : null);
}

export function syncTime(remaining) { if (view) { view.remaining = remaining; received = performance.now(); } }
export function setFrozen(on) {
  if (on && !frozen && view) { view.remaining = left(); received = performance.now(); }
  frozen = on;
}

function left() {
  if (!view) return 0;
  const stopped = frozen || view.paused || view.hold;
  return Math.max(0, view.remaining - (stopped ? 0 : performance.now() - received));
}

// ---------- Lobby ----------
function renderLobby() {
  const v = view; const host = v.you === v.hostId;
  $('#lobbyCode').textContent = v.code;
  $('#lobbyCount').textContent = `${v.members.length} von 10`;
  html($('#lobbyPlayers'), v.members.map((m) => `<li class="${m.connected ? '' : 'off'}"><span class="a">${m.avatar}</span><span>${esc(m.name)} <small>${[m.isHost && 'Host', m.id === v.you && 'du', !m.connected && 'offline'].filter(Boolean).join(', ')}</small></span>${host && !m.isHost ? `<button class="icon" data-kick="${m.id}" aria-label="${esc(m.name)} entfernen">✕</button>` : ''}</li>`).join(''));
  const s = v.settings;
  for (const [id, on] of [['#settingsBox', host], ['#hostWarn', host], ['#startBtn', host], ['#summaryBox', !host], ['#waitStart', !host]]) $(id).hidden = !on;
  if (host) {
    const f = $('#settingsForm');
    for (const k of ['startChips', 'smallBlind', 'bigBlind', 'blindEvery', 'thinkSeconds', 'betSeconds', 'rebuys', 'rebuyRounds']) if (document.activeElement !== f[k]) f[k].value = s[k];
    f.mode.value = s.mode;
    $('#customBtn').textContent = v.customCount ? `Eigene Fragen (${v.customCount})` : 'Eigene Fragen hinzufügen';
    const n = v.members.filter((m) => m.connected).length;
    $('#startBtn').disabled = n < 2;
    $('#startBtn').textContent = n < 2 ? 'Warte auf Mitspieler …' : `Spiel starten (${n} Spieler)`;
  } else {
    html($('#summary'), `Modus <b>${s.mode === 'klassisch' ? 'Klassisch' : 'Schnell'}</b>, ${formatChips(s.startChips)} Chips, Blinds ${formatChips(s.smallBlind)}/${formatChips(s.bigBlind)}, ${s.thinkSeconds} Sekunden zum Schätzen, ${s.betSeconds} zum Setzen. ${s.rebuys ? `Rebuys je Spieler: ${s.rebuys}, bis Runde ${s.rebuyRounds}.` : 'Kein Rebuy.'} ${s.blindEvery ? `Die Blinds steigen alle ${s.blindEvery} Runden.` : 'Die Blinds bleiben gleich.'}`);
    $('#waitStart').textContent = 'Du bist dabei! Der Host startet gleich.';
  }
}

// ---------- Spieltisch ----------
function clearTimers() { timers.forEach(clearTimeout); timers = []; }
const later = (ms, fn) => timers.push(setTimeout(fn, Math.max(0, ms)));

const me = () => view.game.players.find((p) => p.id === view.you);
const gain = (id) => { const r = view.game.result; return r && revealStage !== 'answer' ? (r.won[id] || 0) + (r.refunds[id] || 0) : 0; };
const shownChips = (p) => Math.max(0, p.chips - gain(p.id));

function renderGame(prev) {
  const g = view.game; const pg = prev?.game;
  const newHand = pg?.hand !== g.hand;
  if (newHand || (g.phase !== 'reveal' && revealStage !== 'none')) { clearTimers(); revealStage = 'none'; }
  const stage = $('#stage');
  stage.className = g.phase === 'guess' ? 'guess' : g.phase === 'reveal' ? 'show' : '';
  $('#game').classList.toggle('guessing', g.phase === 'guess');
  $('#qcard').classList.toggle('big', g.phase === 'guess');
  $('#reveal').hidden = g.phase !== 'reveal';
  if (newHand) $('#splash').textContent = '';

  $('#tRound').textContent = `Runde ${g.round}`;
  $('#tBlinds').textContent = `Blinds ${formatChips(g.sb)}/${formatChips(g.bb)}${g.nextBlindIn === 1 ? ', steigen gleich' : g.nextBlindIn ? `, steigen in ${g.nextBlindIn} Runden` : ''}`;
  renderCard(newHand, !!pg || view.total - view.remaining < 1500);
  renderSeats();
  html($('#guessers'), g.phase === 'guess' ? g.players.filter((p) => p.inHand && !p.removed).map((p) => `<span class="${p.guessed ? 'ok' : ''}" title="${esc(who(p.id).name)}">${who(p.id).avatar}</span>`).join('') : '');
  if (g.phase === 'reveal' && revealStage === 'none') startReveal();
  renderMoney();
  renderControls();
  effects(pg, newHand);
}

function renderMoney() {
  const g = view.game; const p = me();
  $('#potVal').textContent = formatChips(g.pot);
  $('#sPot').textContent = formatChips(g.pot);
  $('#sChips').textContent = p ? formatChips(shownChips(p)) : 'Zuschauer';
  const mine = g.myGuess === null || !g.question ? '–' : formatValue(g.myGuess, g.question.unit);
  $('#sGuess').textContent = mine.length > 13 ? formatNumber(g.myGuess, g.question.unit) : mine;
}

function renderCard(newHand, animate) {
  const g = view.game; const q = g.question; const card = $('#qcard'); const front = $('.front', card);
  if (!q) return;
  const fill = () => {
    $('.cat', front).textContent = q.category; $('.q', front).textContent = q.text;
    $('.unit', front).textContent = q.unit === 'Jahr' ? 'Gesucht: eine Jahreszahl' : `Antwort in ${q.unit}`;
    html($('.hints', front), q.hints.map((h, i) => `<li><b>Hinweis ${i + 1}:</b> ${esc(h)}</li>`).join(''));
    fit(front, g.phase === 'guess');
  };
  fill();
  if (newHand) {
    card.classList.add('snap', 'back'); void card.offsetWidth; card.classList.remove('snap');
    later(animate ? 450 : 0, () => { card.classList.remove('back'); play('flip'); });
  }
  if (g.phase !== 'bet') zoom(false);
  // Ein neuer Hinweis zeigt sich kurz groß, danach reicht Antippen.
  else if (!newHand && q.hints.length > hintsSeen) { zoom(true); later(4500, () => zoom(false)); }
  hintsSeen = q.hints.length;
  setTimeout(refit, 560);
}
let hintsSeen = 0;
const refit = () => { if (view?.game?.question) fit($('.front'), view.phase === 'guess' || $('#qcard').classList.contains('zoom')); };
function zoom(on) {
  const c = $('#qcard');
  if (c.classList.contains('zoom') === on) return;
  c.classList.toggle('zoom', on); setTimeout(refit, 520);
}
$('#qcard').onclick = () => { if (view?.phase === 'bet') zoom(!$('#qcard').classList.contains('zoom')); };

/** Schriftgröße so groß wie möglich, ohne dass etwas überläuft. */
function fit(front, big) {
  const q = $('.q', front); const h = $('.hints', front); const card = $('#qcard');
  // Wird es zu eng, fallen erst Hinweise und Kategorie weg (compact), dann die Einheit (tiny).
  for (const [cls, min] of big ? [['', 11]] : [['', 13], ['compact', 13], ['compact tiny', 10]]) {
    card.classList.remove('compact', 'tiny'); if (cls) card.classList.add(...cls.split(' '));
    for (let s = big ? 30 : 20; s >= min; s -= 1) {
      q.style.fontSize = s + 'px'; h.style.fontSize = Math.max(12, Math.min(big ? 17 : 14, s * 0.86)) + 'px';
      if (front.scrollHeight <= front.clientHeight + 1 && q.scrollWidth <= q.clientWidth + 1) return;
    }
  }
}

const TAGS = { sb: 'SB', bb: 'BB', check: 'Schiebt', call: 'Geht mit', raise: 'Erhöht', allin: 'All-in', fold: 'Passt', timeout: 'Passt' };

/** Verteilt n Plätze gleichmäßig auf einem abgerundeten Oval, Platz 0 unten in der Mitte. */
function seatSpots(n, w, h) {
  const wide = w >= 700; const px = wide ? 56 : 37; const a = w / 2 - px; const b = h / 2 - (wide ? 52 : 42); const e = wide ? 2.4 : 3.4;
  const pts = []; let len = 0;
  for (let i = 0; i <= 720; i++) {
    const t = Math.PI / 2 + (i / 720) * Math.PI * 2; const c = Math.cos(t); const s = Math.sin(t);
    const x = a * Math.sign(c) * Math.abs(c) ** (2 / e); const y = b * Math.sign(s) * Math.abs(s) ** (2 / e);
    if (i) len += Math.hypot(x - pts[i - 1].x, y - pts[i - 1].y);
    pts.push({ x, y, len });
  }
  return Array.from({ length: n }, (_, k) => { const p = pts.find((q) => q.len >= (k / n) * len - 1e-6); return { x: w / 2 + p.x, y: h / 2 + p.y - 2 }; });
}

function renderSeats() {
  const g = view.game; const box = $('#seats');
  const list = g.players.filter((p) => !p.removed);
  const mine = Math.max(0, list.findIndex((p) => p.id === view.you));
  const order = [...list.slice(mine), ...list.slice(0, mine)];
  const w = box.clientWidth; const spots = seatSpots(order.length, w, box.clientHeight);
  for (const el of [...box.children]) if (!order.some((p) => p.id === el.dataset.id)) el.remove();
  // Bei gerader Anzahl sitzt jemand oben in der Mitte: Die Karte rückt darunter.
  $('#stage').classList.toggle('topseat', order.length % 2 === 0);
  order.forEach((p, i) => {
    const centered = Math.abs(spots[i].x - w / 2) < 60 || spots[i].y > box.clientHeight * 0.8;
    let el = box.querySelector(`[data-id="${p.id}"]`);
    if (!el) { el = document.createElement('div'); el.dataset.id = p.id; box.append(el); }
    const m = who(p.id);
    // Einsatz und Button zeigen zur Tischmitte.
    const side = spots[i].x > w / 2 + 8 ? 'l' : 'r'; const other = side === 'l' ? 'r' : 'l';
    el.className = ['seat', p.id === g.turnId && 'turn', p.id === view.you && 'me', p.folded && 'folded', p.out && 'out', p.allIn && 'allin', !m.connected && 'offline'].filter(Boolean).join(' ');
    el.style.left = spots[i].x + 'px'; el.style.top = spots[i].y + 'px';
    const n = p.chips ? Math.min(7, 1 + Math.round(Math.log2(1 + (3 * p.chips) / view.settings.startChips) * 1.6)) : 0;
    const tag = p.out ? '' : p.allIn ? 'allin' : p.last;
    html(el, `<div class="ring"><div class="ava">${m.avatar}</div></div>
      <div class="plate"><div class="nm">${p.id === view.you ? 'Du' : esc(m.name)}</div><div class="ch">${p.rebuyPending ? 'Rebuy' : p.out ? 'raus' : formatChips(shownChips(p))}</div></div>
      ${tag ? `<div class="tag ${tag === 'timeout' ? 'fold' : tag}">${TAGS[tag]}</div>` : ''}
      ${p.id === g.dealerId ? `<div class="d ${side}" title="Dealer">D</div>` : ''}
      ${p.bet > 0 && g.phase === 'bet' ? `<div class="bet ${centered ? side : 'u'}"><span class="chipdot"></span>${formatChips(p.bet)}</div>` : ''}
      <div class="stack ${other}">${'<i></i>'.repeat(n)}</div>`);
  });
}

function effects(pg, newHand) {
  const g = view.game;
  if (pg && !newHand) {
    for (const p of g.players) {
      const o = pg.players.find((x) => x.id === p.id);
      if (!o) continue;
      if (p.total > o.total) { flyChips($(`#seats [data-id="${p.id}"] .ring`), $('#pot'), { count: Math.min(12, 4 + Math.round((p.total - o.total) / g.bb)), color: p.last === 'allin' ? '#ff6b57' : '#e9b949' }); if (p.last !== 'allin') play('chip'); }
      if (p.last === 'allin' && o.last !== 'allin' && g.phase !== 'guess') { play('allin'); splash('ALL-IN!', nm(p.id)); }
      if (p.folded && !o.folded) play('fold');
    }
    if (pg.turnId && g.turnSeq !== pg.turnSeq && g.pot === pg.pot && !g.players.some((p) => p.folded && !pg.players.find((x) => x.id === p.id)?.folded)) play('check');
    if (g.street > pg.street && g.phase === 'bet') play('flip');
  }
  if (g.phase === 'bet' && g.turnId === view.you && (!pg || pg.turnId !== view.you)) { later(250, () => play('turn')); vibrate([60, 40, 60]); }
}

function splash(text, small) { $('#splash').innerHTML = `<div>${text}<small>${small}</small></div>`; }

// ---------- Bedienfeld ----------
let ctlKey = '';
function renderControls() {
  const g = view.game; const p = me(); const box = $('#controls');
  let key; let build;
  if (g.phase === 'reveal') { key = `r${g.hand}${revealStage}${view.you === view.hostId}${p?.out}${p?.rebuyPending}${p?.declined}${g.rebuyWait}${g.undecided}`; build = buildResult; }
  else if (g.legal) { key = `b${g.hand}.${g.turnSeq}`; build = buildBet; }
  else if (g.phase === 'guess' && p?.inHand && !p.folded && !p.guessed) { key = `g${g.hand}`; build = buildGuess; }
  else {
    ctlKey = '';
    const lead = !p || p.out ? (p ? `Du bist ausgeschieden und schaust zu.${p.rebuys < view.settings.rebuys && g.round <= view.settings.rebuyRounds ? ' Nach dieser Runde kannst du noch einen Rebuy nehmen.' : ''}` : 'Du schaust zu und bist in der nächsten Partie dabei.')
      : p.folded ? 'Du hast gepasst.' : p.allIn && g.phase === 'bet' ? 'Du bist all-in. Daumen drücken!' : g.phase === 'guess' ? `Deine Schätzung steht: <b>${esc(formatValue(g.myGuess, g.question.unit))}</b>` : '';
    const open = g.players.filter((x) => x.inHand && !x.folded && !x.guessed).map((x) => esc(who(x.id).name));
    const sub = g.phase === 'guess' ? `Es überlegen noch: ${open.join(', ')}` : g.turnId ? `<b>${esc(who(g.turnId).name)}</b> ist am Zug` : '';
    html(box, `<div class="idle">${lead ? `<p>${lead}</p>` : ''}<p>${sub}</p></div>`);
    return;
  }
  if (key === ctlKey) return;
  ctlKey = key; delete box.dataset.h;
  build(box, g);
}

let draft = { hand: 0, text: '' };
function buildGuess(box, g) {
  if (draft.hand !== `${view.code}${g.hand}`) draft = { hand: `${view.code}${g.hand}`, text: '' };
  const unit = g.question.unit;
  box.innerHTML = `<form class="gin"><input id="guessInput" inputmode="none" autocomplete="off" maxlength="22" aria-label="Deine Schätzung" placeholder="Deine Schätzung"><button class="btn gold">Abgeben</button></form>
    <p class="seen"></p><div class="keys">${['7', '8', '9', '⌫', '4', '5', '6', '000', '1', '2', '3', '±', ',', '0', '.', 'C'].map((k) => `<button type="button" class="${/^\d$/.test(k) ? '' : 'fn'}" data-k="${k}" ${{ '⌫': 'aria-label="Löschen"', '±': 'aria-label="Vorzeichen"', C: 'aria-label="Alles löschen"' }[k] || ''}>${k}</button>`).join('')}</div>`;
  const inp = $('#guessInput'); const seen = $('.seen', box); const btn = $('.gin .btn', box);
  const upd = () => {
    draft.text = inp.value;
    const n = parseGerman(inp.value);
    btn.disabled = n === null;
    seen.className = 'seen' + (inp.value && n === null ? ' bad' : '');
    seen.textContent = !inp.value ? '' : n === null ? 'Das ist keine gültige Zahl' : `Erkannt: ${formatValue(n, unit)}`;
  };
  inp.value = draft.text; upd();
  inp.oninput = upd;
  // Am Computer direkt lostippen, am Handy bleibt die Systemtastatur zu.
  if (matchMedia('(pointer: fine)').matches) inp.focus();
  $('.keys', box).onclick = (e) => {
    const k = e.target.closest('button')?.dataset.k; if (!k) return;
    let t = inp.value;
    if (k === '⌫') t = t.slice(0, -1); else if (k === 'C') t = ''; else if (k === '±') t = t.startsWith('-') ? t.slice(1) : '-' + t; else if (t.length + k.length <= 22) t += k;
    inp.value = t; upd(); play('tap');
  };
  $('.gin', box).onsubmit = (e) => { e.preventDefault(); sendGuess(); };
}
function sendGuess() {
  const n = parseGerman(draft.text);
  if (n === null || !view || view.phase !== 'guess') return false;
  return hooks.send({ t: 'guess', hand: view.game.hand, value: n });
}

function buildBet(box, g) {
  const la = g.legal; const p = me();
  const act = (type, amount) => { hooks.send({ t: 'act', turnSeq: g.turnSeq, type, amount }); };
  const call = la.canCheck ? 'Schieben' : `${la.callIsAllIn ? 'All-in mitgehen' : 'Mitgehen'}<small>${formatChips(la.toCall)}</small>`;
  const base = `<button class="btn" data-a="fold">Passen</button><button class="btn ${la.callIsAllIn ? 'coral' : 'green'}" data-a="${la.canCheck ? 'check' : 'call'}">${call}</button>`;
  if (!la.canRaise) {
    box.innerHTML = `<div class="acts two">${base}</div>`;
  } else {
    let val = la.minTo;
    const potTo = (f) => g.currentBet + Math.round(f * (g.pot + la.toCall));
    const clamp = (n) => Math.min(la.maxTo, Math.max(la.minTo, Math.round(n)));
    const quick = [['Min', la.minTo], ['½ Pot', clamp(potTo(0.5))], ['Pot', clamp(potTo(1))], ['All-in', la.maxTo]];
    box.innerHTML = `<div class="quick">${quick.map(([t, n], i) => `<button class="btn ${i === 3 ? 'ai' : ''}" data-q="${n}">${t}</button>`).join('')}</div>
      <div class="slide"><button class="btn" data-s="-1" aria-label="Weniger">−</button><input type="range" min="${la.minTo}" max="${la.maxTo}" step="1" aria-label="Einsatz"><button class="btn" data-s="1" aria-label="Mehr">+</button></div>
      <div class="acts">${base}<button class="btn gold" data-a="raise"></button></div>`;
    const range = $('input', box); const go = $('[data-a=raise]', box);
    range.disabled = la.minTo === la.maxTo;
    const set = (n) => {
      val = clamp(n); range.value = val;
      const all = val === la.maxTo;
      go.className = 'btn ' + (all ? 'coral' : 'gold');
      go.innerHTML = `${all ? 'ALL-IN' : g.currentBet ? 'Erhöhen auf' : 'Setzen'}<small>${formatChips(all ? p.chips : val)}</small>`;
      for (const b of box.querySelectorAll('[data-q]')) b.setAttribute('aria-pressed', Number(b.dataset.q) === val);
    };
    const step = Math.max(1, g.sb);
    range.oninput = () => { const n = Number(range.value); set(n >= la.maxTo - step / 2 ? la.maxTo : n <= la.minTo + step / 2 ? la.minTo : Math.round(n / step) * step); };
    box.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => { set(Number(b.dataset.q)); play('tap'); }; });
    box.querySelectorAll('[data-s]').forEach((b) => { b.onclick = () => { set(val + Number(b.dataset.s) * g.bb); play('tap'); }; });
    go.onclick = () => act('raise', val);
    set(la.minTo);
  }
  box.querySelectorAll('[data-a=fold],[data-a=check],[data-a=call]').forEach((b) => { b.onclick = () => act(b.dataset.a); });
}

const rebuyBtn = (p) => `<button class="btn gold" data-r="rebuy">Rebuy: ${formatChips(view.settings.startChips)} Chips<small>${p.rebuysLeft === 1 ? 'letzter Rebuy' : `noch ${p.rebuysLeft} möglich`}</small></button>`;
function bindRebuy(box) { box.querySelectorAll('[data-r]').forEach((b) => { b.onclick = () => { play(b.dataset.r === 'rebuy' ? 'chip' : 'tap'); hooks.send({ t: b.dataset.r }); }; }); }
function buildResult(box, g) {
  const r = g.result; const q = g.question;
  if (revealStage !== 'answer') { box.innerHTML = `<div class="idle"><p>${r.kind === 'showdown' ? 'Wer liegt am nächsten dran?' : ''}</p></div>`; return; }
  const list = (ids) => ids.map(nm).join(' und ');
  let head; let pots = '';
  if (r.kind === 'void') head = 'Niemand hat geschätzt. Alle Einsätze gehen zurück.';
  else if (r.kind === 'fold') { const id = r.pots[0].winners[0]; head = `${nm(id)} ${verb(id, 'gewinnst', 'gewinnt')} ${formatChips(r.pots[0].amount)} Chips`; pots = 'Alle anderen haben gepasst.'; }
  else {
    const ids = Object.keys(r.won).sort((a, b) => r.won[b] - r.won[a]);
    const even = ids.every((id) => Math.abs(r.won[id] - r.won[ids[0]]) <= 1);
    if (r.pots.length === 1 && ids.length > 1 && even) head = `Gleichstand! ${list(ids)} teilen sich ${formatChips(r.pots[0].amount)} Chips`;
    else head = ids.map((id) => `${nm(id)} ${verb(id, 'gewinnst', 'gewinnt')} ${formatChips(r.won[id])}`).join(', ') + ' Chips';
    if (r.pots.length > 1) pots = r.pots.map((x, i) => `${i ? `Side Pot ${r.pots.length > 2 ? i : ''}` : 'Hauptpot'} ${formatChips(x.amount)}: ${x.winners.map((id) => (id === view.you ? 'du' : esc(who(id).name))).join(', ')}`).join('<br>');
  }
  const back = Object.entries(r.refunds).filter(([, n]) => n > 0);
  if (r.kind !== 'void' && back.length) pots += `${pots ? '<br>' : ''}Nicht gedeckt, zurück an ${back.map(([id, n]) => `${id === view.you ? 'dich' : esc(who(id).name)}: ${formatChips(n)}`).join(', ')}`;
  const out = r.eliminated.length ? `<br>${r.eliminated.map((id) => `${nm(id)} ${verb(id, 'bist', 'ist')} raus`).join(', ')}` : '';
  const p = me(); const host = view.you === view.hostId;
  if (g.rebuyWait) { head = p?.rebuysLeft && !p.declined ? 'Willst du weiterspielen?' : 'Kommt noch ein Rebuy?'; pots = g.undecided.filter((id) => id !== view.you).map((id) => esc(who(id).name)).join(', '); if (pots) pots += ' überlegt noch.'; }
  if (p?.rebuyPending) pots += `${pots ? '<br>' : ''}Du bist ab der nächsten Runde wieder dabei!`;
  const ask = p?.rebuysLeft && !p.declined;
  const buttons = ask ? `<div class="acts two">${`<button class="btn" data-r="norebuy">Zuschauen</button>${rebuyBtn(p)}`}</div>${host && !g.rebuyWait ? '<button class="btn small" style="margin:0" data-next>Weiter</button>' : ''}`
    : host ? `<button class="btn" data-next>${g.rebuyWait ? 'Nicht länger warten' : 'Weiter'}</button>` : '';
  box.innerHTML = `<div class="res"><h3>${head}</h3>${pots || out ? `<p class="pots">${pots}${out}</p>` : ''}${g.rebuyWait || ask ? '' : `<p class="ex">${esc(q.explanation || '')}</p>`}</div>${buttons}`;
  bindRebuy(box);
  const b = $('[data-next]', box); if (b) b.onclick = () => hooks.next();
}

// ---------- Aufdecken ----------
function startReveal() {
  const g = view.game; const r = g.result; const q = g.question; const plan = revealPlan(r);
  const el = g.rebuyWait ? Infinity : view.total - left(); // schon vergangene Zeit, z. B. nach Neuladen
  revealStage = 'guesses';
  $('.rq').textContent = q.text;
  const sol = $('.sol'); sol.className = 'sol'; $('#solVal').textContent = '?';
  const line = $('#line');
  const at = (ms, fn, sound) => (ms <= el ? fn() : later(ms - el, () => { fn(); sound?.(); }));
  const all = r.all || r.guesses;
  if (!Object.keys(all).length) {
    const id = r.pots[0]?.winners[0];
    line.innerHTML = '';
    line.style.display = 'flex';
    line.innerHTML = `<div class="silent"><div class="av">${id ? who(id).avatar : '🤷'}</div>${id ? `${nm(id)} ${verb(id, 'gewinnst', 'gewinnt')} kampflos.` : 'Keine einzige Schätzung.'}</div>`;
  } else {
    line.style.display = '';
    drawLine(line, all, q);
  }
  if (r.kind === 'showdown') {
    r.order.forEach((id, i) => at(LEAD_IN + i * GUESS_STEP, () => { line.querySelectorAll(`[data-g="${id}"]`).forEach((x) => x.classList.add('on')); }, () => play('pop', i)));
    at(plan.drumAt, () => { if (el < plan.answerAt) sol.classList.add('drum'); }, () => play('drum', plan.answerAt - plan.drumAt));
    for (let t = plan.drumAt; t < plan.answerAt; t += 70) {
      if (t > el) later(t - el, () => { $('#solVal').textContent = String(Math.floor(Math.random() * 9e4 + 1e4)).slice(0, 2 + Math.floor(Math.random() * 4)); });
    }
  }
  at(plan.answerAt, () => showAnswer(el < plan.answerAt));
}

function showAnswer(live) {
  if (view?.phase !== 'reveal') return;
  const g = view.game; const r = g.result; const q = g.question;
  revealStage = 'answer';
  $('.sol').className = 'sol done'; $('#solVal').textContent = formatValue(q.answer, q.unit);
  for (const x of document.querySelectorAll('#line .ans')) x.classList.add('on');
  // Wer gepasst hat, erscheint erst zusammen mit der Lösung.
  for (const x of document.querySelectorAll('#line .g, #line .dot')) x.classList.add('on');
  for (const x of document.querySelectorAll('#line .g')) {
    const id = x.dataset.g; const d = (r.allDev || r.dev)[id];
    const out = g.players.find((p) => p.id === id)?.folded;
    x.classList.add(r.won[id] ? 'win' : 'lose');
    if (out) $('.tx span', x).append(', gepasst');
    $('b', x).insertAdjacentHTML('beforeend', ` <small>${d === 0 ? 'Volltreffer!' : `± ${formatChipsFree(d)}`}</small>`);
  }
  renderMoney(); renderControls();
  if (!live) return;
  play('answer');
  const mine = r.won[view.you]; const p = me();
  const target = document.querySelector('#line .g.win .av, #line .silent .av');
  if (target) { later(350, () => { flyChips($('#sPot'), target, { count: 10 }); play('chip'); }); }
  if (mine) later(500, () => { play('win'); confetti({ count: 80 }); vibrate(120); });
  else if (p?.inHand && r.kind === 'showdown' && r.dev[view.you] !== undefined) later(500, () => play('lose'));
}

function drawLine(box, guesses, q) {
  const ids = Object.keys(guesses);
  const H = box.clientHeight; const W = box.clientWidth;
  const vals = [...Object.values(guesses), q.answer];
  const min = Math.min(...vals); const max = Math.max(...vals);
  // Liegen die Schätzungen weit auseinander, hilft eine logarithmische Skala.
  const f = min >= 0 && max > 30 * Math.max(1, median(vals) / 4) && max > 20 * Math.max(min, 0.5) ? (x) => Math.log1p(x) : (x) => x;
  const span = f(max) - f(min) || 1; const pad = 24;
  const y = (x) => (max === min ? H / 2 : H - pad - ((f(x) - f(min)) / span) * (H - 2 * pad));
  const sides = { L: [], R: [] };
  ids.sort((a, b) => guesses[b] - guesses[a]).forEach((id, i) => sides[i % 2 ? 'R' : 'L'].push({ id, y: y(guesses[id]) }));
  let out = '<div class="axis"></div><svg>'; let labels = '';
  for (const [s, list] of Object.entries(sides)) {
    const gap = Math.min(42, (H - 36) / Math.max(1, list.length - 0.999));
    list.forEach((it, i) => { it.ly = Math.max(it.y, 18, i ? list[i - 1].ly + gap : 0); });
    for (let i = list.length - 1; i >= 0; i--) list[i].ly = Math.min(list[i].ly, i === list.length - 1 ? H - 18 : list[i + 1].ly - gap);
    for (const it of list) {
      out += `<line class="dotline" data-g="${it.id}" x1="${W / 2}" y1="${it.y}" x2="${W / 2 + (s === 'L' ? -24 : 24)}" y2="${it.ly}"/>`;
      labels += `<i class="dot" data-g="${it.id}" style="top:${it.y}px"></i><div class="g ${s}" data-g="${it.id}" style="top:${it.ly}px"><span class="av" style="display:inline">${who(it.id).avatar}</span><div class="tx"><span>${nm(it.id)}</span><b>${esc(formatNumber(guesses[it.id], q.unit))}</b></div></div>`;
    }
  }
  box.innerHTML = `${out}</svg>${labels}<i class="ans" style="top:${y(q.answer)}px"></i>`;
}
const formatChipsFree = (d) => formatValue(d, '');
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

// ---------- Ende ----------
const times = (n) => (n === 1 ? 'einmal' : `${n}-mal`);
function renderEnd() {
  const g = view.game; const host = view.you === view.hostId;
  $('#againBtn').hidden = !host; $('#againWait').hidden = host;
  const list = [...g.players].sort((a, b) => a.place - b.place);
  const pod = [list[1], list[0], list[2]].filter(Boolean);
  html($('#podium'), pod.map((p) => `<div class="p${list.indexOf(p) + 1}"><span class="av">${who(p.id).avatar}</span><span class="nm">${esc(who(p.id).name)}</span><span class="step">${p.place}</span></div>`).join(''));
  const top = (f) => list.reduce((a, b) => (f(b) > f(a) ? b : a));
  const aw = [];
  const seer = list.filter((p) => p.stats.best).sort((a, b) => a.stats.best.rel - b.stats.best.rel)[0];
  if (seer) { const b = seer.stats.best; aw.push(['Hellseher', `${esc(who(seer.id).name)}: ${esc(formatValue(b.guess, b.unit))} geschätzt, ${esc(formatValue(b.answer, b.unit))} waren richtig`]); }
  const bl = top((p) => p.stats.bluffs); if (bl.stats.bluffs) aw.push(['Pokerface', `${esc(who(bl.id).name)} hat ${times(bl.stats.bluffs)} ohne Aufdecken gewonnen`]);
  const al = top((p) => p.stats.allIns); if (al.stats.allIns) aw.push(['Zocker', `${esc(who(al.id).name)} war ${times(al.stats.allIns)} all-in`]);
  const bp = top((p) => p.stats.biggestPot); if (bp.stats.biggestPot) aw.push(['Dickster Pot', `${esc(who(bp.id).name)} hat ${formatChips(bp.stats.biggestPot)} Chips auf einmal abgeräumt`]);
  html($('#awards'), aw.map(([t, x]) => `<p><b>${t}</b>${x}</p>`).join(''));
  html($('#stats'), `<tr><th></th><th>Spieler</th><th>Runden gewonnen</th><th>Größter Pot</th><th>Voll-<br>treffer</th><th>Gepasst</th><th>All-ins</th><th>Re-<br>buys</th></tr>${list.map((p) => `<tr><td>${p.place}.</td><td>${who(p.id).avatar} ${esc(who(p.id).name)}</td><td>${p.stats.won} / ${p.stats.hands}</td><td>${formatChips(p.stats.biggestPot)}</td><td>${p.stats.exact}</td><td>${p.stats.folds}</td><td>${p.stats.allIns}</td><td>${p.rebuys}</td></tr>`).join('')}`);
}

// ---------- Laufende Anzeige ----------
let lastSec = -1;
function loop() {
  requestAnimationFrame(loop);
  if (!view || $('#game').hidden) return;
  const l = left(); const k = view.total ? Math.min(1, l / view.total) : 0;
  $('#tbar i').style.transform = `scaleX(${k})`;
  $('#tbar').classList.toggle('low', l < Math.min(8000, view.total * 0.35) && view.phase !== 'reveal');
  const t = $('.seat.turn'); if (t) t.style.setProperty('--p', k);
  const g = view.game; const mineOpen = g.legal || $('#guessInput');
  const sec = Math.ceil(l / 1000);
  if (sec !== lastSec) { lastSec = sec; if (mineOpen && sec > 0 && sec <= (g.legal ? 3 : 5) && !frozen && !view.paused) play(g.legal ? 'alarm' : 'tick'); }
  $('#game').classList.toggle('urgent', !!g.legal && l > 0 && l <= 3000 && !frozen && !view.paused && !view.hold);
  // Kurz vor Ablauf die eingetippte Zahl übernehmen, statt sie verfallen zu lassen.
  if ($('#guessInput') && l < 900 && l > 0 && !frozen && !view.paused && !view.hold && draft.sent !== draft.hand) { draft.sent = draft.hand; sendGuess(); }
}

let resizeT;
addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => {
  if (!view?.game || $('#game').hidden) return;
  renderSeats(); refit();
}, 120); });

export function drawMute() { const b = $('#muteBtn'); b.textContent = isMuted() ? '🔇' : '🔊'; b.setAttribute('aria-label', isMuted() ? 'Ton einschalten' : 'Ton ausschalten'); }
$('#muteBtn').onclick = () => { setMuted(!isMuted()); drawMute(); play('tap'); };
export { $, esc };
