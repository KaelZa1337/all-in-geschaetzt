// Oberfläche: zeichnet die Sicht (view), die der Host schickt. Kennt keine Geheimnisse und keine Regeln.
import { parseGerman, formatValue, formatNumber, formatChips } from './numbers.js?v=6';
import { revealPlan } from './timing.js?v=6';
import { AVATARS } from './room.js?v=6';
import { play, vibrate, isMuted, setMuted } from './sound.js?v=6';
import { confetti, flyChips } from './fx.js?v=6';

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
<ol><li>Alle zahlen den Grundeinsatz. Dann kommt eine Schätzfrage.</li>
<li>Alle tippen gleichzeitig und geheim eine Zahl, 20 Sekunden lang. Wer nichts tippt, passt. Läuft die Zeit ab, zählt die eingetippte Zahl.</li>
<li>Einer ist der Boss und trägt die Krone. Nur er darf erhöhen: um 100, 150, 200 oder 250 Chips, oder gar nicht.</li>
<li>Erhöht er, entscheiden alle anderen gleichzeitig: Mitgehen oder Passen.</li>
<li>Dann wird aufgedeckt. Wer am nächsten an der Lösung liegt, gewinnt den Pot. Bei Gleichstand wird geteilt.</li>
<li>Bei der nächsten Frage ist der nächste Spieler im Uhrzeigersinn Boss.</li></ol>
<h3>Gut zu wissen</h3>
<ul><li>Passen alle anderen, gewinnt der Boss sofort, egal wie gut seine Schätzung war. Bluffen lohnt sich!</li>
<li>Wer passt, verliert nur den Grundeinsatz.</li>
<li>Reichen deine Chips nicht, gehst du mit dem Rest mit. Du kannst dann von jedem nur so viel gewinnen, wie du selbst eingesetzt hast.</li>
<li>Boss wird nur, wer geschätzt hat, online ist und noch Chips hat. Mit weniger als 100 Chips kann er nicht erhöhen, dann wird gleich aufgedeckt.</li>
<li>Nach der letzten Frage gewinnt, wer die meisten Chips hat.</li>
<li>Ohne Chips bist du raus. Mit einem Rebuy steigst du mit neuem Startkapital wieder ein. Das geht nur zwischen zwei Fragen und nur zu Beginn der Partie, so oft es der Host erlaubt.</li>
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
    for (const k of ['startChips', 'rebuys', 'rebuyRounds']) if (document.activeElement !== f[k]) f[k].value = s[k];
    f.ante.value = s.ante; f.questions.value = s.questions; f.doubleAnte.checked = s.doubleAnte;
    $('#longHint').hidden = s.questions > 0 || s.doubleAnte;
    $('#customBtn').textContent = v.customCount ? `Eigene Fragen (${v.customCount})` : 'Eigene Fragen hinzufügen';
    const n = v.members.filter((m) => m.connected).length;
    $('#startBtn').disabled = n < 2;
    $('#startBtn').textContent = n < 2 ? 'Warte auf Mitspieler …' : `Spiel starten (${n} Spieler)`;
  } else {
    html($('#summary'), `${s.questions ? `<b>${s.questions} Fragen</b>, danach gewinnt, wer die meisten Chips hat.` : '<b>Bis einer übrig ist.</b>'} ${formatChips(s.startChips)} Chips für jeden, Grundeinsatz ${s.ante}${s.doubleAnte ? ', er verdoppelt sich alle 5 Fragen' : ''}. ${s.rebuys ? `Rebuys je Spieler: ${s.rebuys}, bis Frage ${s.rebuyRounds}.` : 'Kein Rebuy.'}`);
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

  $('#tRound').textContent = `Frage ${g.round}${g.questions ? `/${g.questions}` : ''}`;
  $('#tAnte').textContent = `Grundeinsatz ${formatChips(g.ante)}${g.doubleIn === 1 ? ', verdoppelt sich gleich' : ''}`;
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
    fit(front, g.phase === 'guess');
  };
  fill();
  if (newHand) {
    card.classList.add('snap', 'back'); void card.offsetWidth; card.classList.remove('snap');
    later(animate ? 450 : 0, () => { card.classList.remove('back'); play('flip'); });
  }
  if (g.phase === 'guess' || g.phase === 'reveal') zoom(false);
  setTimeout(refit, 560);
}
const refit = () => { if (view?.game?.question) fit($('.front'), view.phase === 'guess' || $('#qcard').classList.contains('zoom')); };
function zoom(on) {
  const c = $('#qcard');
  if (c.classList.contains('zoom') === on) return;
  c.classList.toggle('zoom', on); setTimeout(refit, 520);
}
$('#qcard').onclick = () => { if (view?.phase === 'boss' || view?.phase === 'call') zoom(!$('#qcard').classList.contains('zoom')); };

/** Schriftgröße so groß wie möglich, ohne dass etwas überläuft. */
function fit(front, big) {
  const q = $('.q', front); const card = $('#qcard');
  // Wird es zu eng, fällt erst die Kategorie weg (compact), dann die Einheit (tiny).
  for (const [cls, min] of big ? [['', 11]] : [['', 13], ['compact', 13], ['compact tiny', 10]]) {
    card.classList.remove('compact', 'tiny'); if (cls) card.classList.add(...cls.split(' '));
    for (let s = big ? 30 : 20; s >= min; s -= 1) {
      q.style.fontSize = s + 'px';
      if (front.scrollHeight <= front.clientHeight + 1 && q.scrollWidth <= q.clientWidth + 1) return;
    }
  }
}

const CROWN = '<svg class="crown" viewBox="0 0 32 24" role="img" aria-label="Boss"><path d="M3 20 1 5l8 6 7-10 7 10 8-6-2 15z" fill="#ffd45e" stroke="#7a520a" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 20.5h24" stroke="#7a520a" stroke-width="3"/><circle cx="16" cy="14" r="2.2" fill="#ff6b57"/></svg>';
const isBoss = (id) => `${id === view.you ? 'DU bist' : `${esc(who(id).name)} ist`} Boss`;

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
    el.className = ['seat', g.waiting.includes(p.id) && 'turn', p.id === view.you && 'me', p.folded && 'folded', p.out && 'out', p.allIn && 'allin', !m.connected && 'offline'].filter(Boolean).join(' ');
    el.style.left = spots[i].x + 'px'; el.style.top = spots[i].y + 'px';
    const n = p.chips ? Math.min(7, 1 + Math.round(Math.log2(1 + (3 * p.chips) / view.settings.startChips) * 1.6)) : 0;
    const boss = p.id === g.bossId;
    const tag = !p.inHand || g.phase === 'guess' || boss ? '' : p.folded ? ['fold', 'Passt'] : p.decided ? ['done', 'Entschieden'] : p.allIn ? ['allin', 'Alles drin'] : '';
    html(el, `<div class="ring"><div class="ava">${m.avatar}</div></div>
      <div class="plate"><div class="nm">${p.id === view.you ? 'Du' : esc(m.name)}</div><div class="ch">${p.rebuyPending ? 'Rebuy' : p.out ? 'raus' : formatChips(shownChips(p))}</div></div>
      ${tag ? `<div class="tag ${tag[0]}">${tag[1]}</div>` : ''}${boss ? CROWN : ''}
      ${boss && g.raise && g.phase === 'call' ? `<div class="bet ${centered ? side : 'u'}"><span class="chipdot"></span>+${g.raise}</div>` : ''}
      <div class="stack ${other}">${'<i></i>'.repeat(n)}</div>`);
  });
}

function effects(pg, newHand) {
  const g = view.game;
  if (newHand && pg) play('chip');
  if (pg && !newHand) {
    for (const p of g.players) {
      const o = pg.players.find((x) => x.id === p.id);
      if (!o) continue;
      if (p.total > o.total) { flyChips($(`#seats [data-id="${p.id}"] .ring`), $('#pot'), { count: Math.min(12, 4 + Math.round((p.total - o.total) / 40)) }); play('chip'); }
      if (p.folded && !o.folded) play('fold');
      if (p.decided && !o.decided && p.id !== view.you) play('tap');
    }
    if (g.phase === 'boss' && pg.phase !== 'boss') splash(`${CROWN}${isBoss(g.bossId)}`);
    if (g.phase === 'reveal' && pg.phase === 'boss') play('check');
  }
  if (g.legal && !pg?.legal) { later(250, () => play('turn')); vibrate([60, 40, 60]); }
}

function splash(content) { $('#splash').innerHTML = `<div>${content}</div>`; }

// ---------- Bedienfeld ----------
let ctlKey = '';
function renderControls() {
  const g = view.game; const p = me(); const box = $('#controls');
  let key; let build;
  if (g.phase === 'reveal') { key = `r${g.hand}${revealStage}${view.you === view.hostId}${p?.out}${p?.rebuyPending}${p?.declined}${g.rebuyWait}${g.undecided}`; build = buildResult; }
  else if (g.legal) { key = `b${g.hand}.${g.turnSeq}`; build = g.legal.kind === 'boss' ? buildBoss : buildCall; }
  else if (g.phase === 'guess' && p?.inHand && !p.folded && !p.guessed) { key = `g${g.hand}`; build = buildGuess; }
  else {
    ctlKey = '';
    const soon = p?.out && p.rebuys < view.settings.rebuys && g.round <= view.settings.rebuyRounds && !(g.questions && g.round >= g.questions);
    const lead = !p ? 'Du schaust zu und bist in der nächsten Partie dabei.' : p.out ? `Du bist ausgeschieden und schaust zu.${soon ? ' Nach dieser Frage kannst du noch einen Rebuy nehmen.' : ''}`
      : p.folded ? 'Du hast nicht geschätzt und damit gepasst.' : g.phase === 'guess' ? `Deine Schätzung steht: <b>${esc(formatValue(g.myGuess, g.question.unit))}</b>`
        : g.myChoice ? (g.myChoice === 'call' ? 'Du gehst mit.' : 'Du passt.') : p.allIn ? 'Du hast schon alle Chips gesetzt und bist auf jeden Fall dabei.' : '';
    const open = g.waiting.filter((id) => id !== view.you).map((id) => esc(who(id).name)).join(', ');
    const head = g.phase === 'boss' ? `<h3>${CROWN}${isBoss(g.bossId)}</h3>` : g.phase === 'call' ? `<h3>${CROWN}${raised(g)}</h3>` : '';
    const sub = g.phase === 'boss' ? 'Erhöhen oder nicht?' : open ? `Es überlegen noch: ${open}` : '';
    html(box, `<div class="idle">${head}${lead ? `<p>${lead}</p>` : ''}<p>${sub}</p></div>`);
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

const raised = (g) => `${nm(g.bossId)} ${verb(g.bossId, 'erhöhst', 'erhöht')} um ${g.raise}`;
function bindActs(box, g) {
  box.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => { play('tap'); hooks.send({ t: 'act', turnSeq: g.turnSeq, type: b.dataset.a, amount: Number(b.dataset.n) || undefined }); }; });
}
/** Nur der Boss: feste Beträge, unbezahlbare sind gesperrt. */
function buildBoss(box, g) {
  box.innerHTML = `<h3 class="big">${CROWN}DU bist Boss</h3>
    <div class="raises">${g.legal.raises.map((r) => `<button class="btn gold" data-a="raise" data-n="${r.amount}" ${r.ok ? '' : 'disabled'}>+${r.amount}</button>`).join('')}</div>
    <button class="btn" data-a="check">Nicht erhöhen</button>`;
  bindActs(box, g);
}
function buildCall(box, g) {
  box.innerHTML = `<h3 class="big">${CROWN}${raised(g)}</h3>
    <div class="acts two"><button class="btn" data-a="fold">Passen</button><button class="btn green" data-a="call">Mitgehen mit ${formatChips(g.legal.toCall)}</button></div>
    <p class="fine">${g.legal.toCall < g.raise ? 'Das sind deine letzten Chips.' : 'Wenn du passt, verlierst du nur den Grundeinsatz.'}</p>`;
  bindActs(box, g);
}

const rebuyBtn = (p) => `<button class="btn gold" data-r="rebuy">Rebuy: ${formatChips(view.settings.startChips)} Chips<small>${p.rebuysLeft === 1 ? 'letzter Rebuy' : `noch ${p.rebuysLeft} möglich`}</small></button>`;
function bindRebuy(box) { box.querySelectorAll('[data-r]').forEach((b) => { b.onclick = () => { play(b.dataset.r === 'rebuy' ? 'chip' : 'tap'); hooks.send({ t: b.dataset.r }); }; }); }
function buildResult(box, g) {
  const r = g.result; const q = g.question;
  if (revealStage !== 'answer') { box.innerHTML = `<div class="idle"><p>${r.kind === 'showdown' ? 'Wer liegt am nächsten dran?' : ''}</p></div>`; return; }
  const list = (ids) => ids.map(nm).join(' und ');
  let head; let pots = ''; const mayAnswer = g.bossId && g.raise > 0;
  if (r.kind === 'void') head = 'Niemand hat geschätzt. Alle Einsätze gehen zurück.';
  else if (r.kind === 'fold') { const id = r.pots[0].winners[0]; head = `${nm(id)} ${verb(id, 'gewinnst', 'gewinnt')} ${formatChips(r.pots[0].amount)} Chips`; pots = mayAnswer ? 'Alle anderen haben gepasst.' : 'Sonst hat niemand geschätzt.'; }
  else {
    const ids = Object.keys(r.won).sort((a, b) => r.won[b] - r.won[a]);
    const even = ids.every((id) => Math.abs(r.won[id] - r.won[ids[0]]) <= 1);
    if (r.pots.length === 1 && ids.length > 1 && even) head = `Gleichstand! ${list(ids)} teilen sich ${formatChips(r.pots[0].amount)} Chips`;
    else head = ids.map((id) => `${nm(id)} ${verb(id, 'gewinnst', 'gewinnt')} ${formatChips(r.won[id])}`).join(', ') + ' Chips';
    if (r.pots.length > 1) pots = r.pots.map((x, i) => `${i ? `Side Pot ${r.pots.length > 2 ? i : ''}` : 'Hauptpot'} ${formatChips(x.amount)}: ${x.winners.map((id) => (id === view.you ? 'du' : esc(who(id).name))).join(', ')}`).join('<br>');
  }
  if (r.kind === 'showdown') pots = `${mayAnswer ? raised(g) : g.bossId ? `${nm(g.bossId)} ${verb(g.bossId, 'warst', 'war')} Boss, keine Erhöhung` : 'Niemand konnte Boss sein'}.${pots ? `<br>${pots}` : ''}`;
  const back = Object.entries(r.refunds).filter(([, n]) => n > 0);
  if (r.kind !== 'void' && back.length) pots += `${pots ? '<br>' : ''}Nicht gedeckt, zurück an ${back.map(([id, n]) => `${id === view.you ? 'dich' : esc(who(id).name)}: ${formatChips(n)}`).join(', ')}`;
  const out = r.eliminated.length ? `<br>${r.eliminated.map((id) => `${nm(id)} ${verb(id, 'bist', 'ist')} raus`).join(', ')}` : '';
  const p = me(); const host = view.you === view.hostId;
  if (g.rebuyWait) { head = p?.rebuysLeft && !p.declined ? 'Willst du weiterspielen?' : 'Kommt noch ein Rebuy?'; pots = g.undecided.filter((id) => id !== view.you).map((id) => esc(who(id).name)).join(', '); if (pots) pots += ' überlegt noch.'; }
  if (p?.rebuyPending) pots += `${pots ? '<br>' : ''}Du bist ab der nächsten Frage wieder dabei!`;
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
    r.order.forEach((id, i) => at(plan.lead + i * plan.step, () => { line.querySelectorAll(`[data-g="${id}"]`).forEach((x) => x.classList.add('on')); }, () => play('pop', i)));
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
  if (target && Object.keys(r.won).length) { later(350, () => { flyChips($('#sPot'), target, { count: 10 }); play('chip'); }); }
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
      labels += `<i class="dot" data-g="${it.id}" style="top:${it.y}px"></i><div class="g ${s}" data-g="${it.id}" style="top:${it.ly}px"><span class="av" style="display:inline">${who(it.id).avatar}</span><div class="tx"><span>${it.id === view.game.bossId ? CROWN : ''}${nm(it.id)}</span><b>${esc(formatNumber(guesses[it.id], q.unit))}</b></div></div>`;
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
  $('.endtitle').textContent = g.players.filter((p) => p.place === 1).length > 1 ? 'Geteilter Sieg' : 'Und der Sieg geht an';
  $('#againBtn').hidden = !host; $('#againWait').hidden = host;
  const list = [...g.players].sort((a, b) => a.place - b.place);
  const pod = [list[1], list[0], list[2]].filter(Boolean);
  html($('#podium'), pod.map((p) => `<div class="p${Math.min(3, p.place)}"><span class="av">${who(p.id).avatar}</span><span class="nm">${esc(who(p.id).name)}</span><span class="pc">${formatChips(p.chips)}</span><span class="step">${p.place}</span></div>`).join(''));
  const top = (f) => list.reduce((a, b) => (f(b) > f(a) ? b : a));
  const aw = [];
  const seer = list.filter((p) => p.stats.best).sort((a, b) => a.stats.best.rel - b.stats.best.rel)[0];
  if (seer) { const b = seer.stats.best; aw.push(['Hellseher', `${esc(who(seer.id).name)}: ${esc(formatValue(b.guess, b.unit))} geschätzt, ${esc(formatValue(b.answer, b.unit))} waren richtig`]); }
  const bl = top((p) => p.stats.bluffs); if (bl.stats.bluffs) aw.push(['Pokerface', `${esc(who(bl.id).name)} hat als Boss ${times(bl.stats.bluffs)} alle zum Passen gebracht`]);
  const al = top((p) => p.stats.raises); if (al.stats.raises) aw.push(['Zocker', `${esc(who(al.id).name)} hat ${times(al.stats.raises)} erhöht`]);
  const bp = top((p) => p.stats.biggestPot); if (bp.stats.biggestPot) aw.push(['Dickster Pot', `${esc(who(bp.id).name)} hat ${formatChips(bp.stats.biggestPot)} Chips auf einmal abgeräumt`]);
  html($('#awards'), aw.map(([t, x]) => `<p><b>${t}</b>${x}</p>`).join(''));
  html($('#stats'), `<tr><th></th><th>Spieler</th><th>Chips</th><th>Fragen gewonnen</th><th>Voll-<br>treffer</th><th>Gepasst</th><th>Re-<br>buys</th></tr>${list.map((p) => `<tr><td>${p.place}.</td><td>${who(p.id).avatar} ${esc(who(p.id).name)}</td><td>${formatChips(p.chips)}</td><td>${p.stats.won} / ${p.stats.hands}</td><td>${p.stats.exact}</td><td>${p.stats.folds}</td><td>${p.rebuys}</td></tr>`).join('')}`);
}

// ---------- Laufende Anzeige ----------
let lastSec = -1;
function loop() {
  requestAnimationFrame(loop);
  if (!view || $('#game').hidden) return;
  const l = left(); const k = view.total ? Math.min(1, l / view.total) : 0;
  $('#tbar i').style.transform = `scaleX(${k})`;
  $('#tbar').classList.toggle('low', l < Math.min(5000, view.total * 0.4) && view.phase !== 'reveal');
  for (const t of document.querySelectorAll('.seat.turn')) t.style.setProperty('--p', k);
  const clock = $('#clock'); const txt = String(Math.ceil(l / 1000)); if (clock.textContent !== txt) clock.textContent = txt;
  const g = view.game; const mineOpen = g.legal || $('#guessInput');
  const sec = Math.ceil(l / 1000);
  if (sec !== lastSec) { lastSec = sec; if (mineOpen && sec > 0 && sec <= (g.legal ? 3 : 5) && !frozen && !view.paused) play(g.legal ? 'alarm' : 'tick'); }
  $('#game').classList.toggle('urgent', !!g.legal && l > 0 && l <= 3000 && !frozen && !view.paused && !view.hold);
  // Kurz vor Ablauf die eingetippte Zahl übernehmen, statt sie verfallen zu lassen.
  if ($('#guessInput') && l < 900 && l > 0 && !frozen && !view.paused && !view.hold && draft.sent !== draft.hand) { draft.sent = draft.hand; sendGuess(); }
}

// Ändert sich der Platz für den Tisch (Drehen, Neuladen, anderes Bedienfeld), rücken alle Plätze nach.
let stageSize = '';
new ResizeObserver(([e]) => {
  const size = `${Math.round(e.contentRect.width)}x${Math.round(e.contentRect.height)}`;
  if (size === stageSize || !view?.game || $('#game').hidden) return;
  stageSize = size;
  requestAnimationFrame(() => { if (view?.game) { renderSeats(); refit(); } });
}).observe($('#stage'));

export function drawMute() { const b = $('#muteBtn'); b.textContent = isMuted() ? '🔇' : '🔊'; b.setAttribute('aria-label', isMuted() ? 'Ton einschalten' : 'Ton ausschalten'); }
$('#muteBtn').onclick = () => { setMuted(!isMuted()); drawMute(); play('tap'); };
export { $, esc };
