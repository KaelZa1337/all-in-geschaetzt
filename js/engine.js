// Reine Spiellogik: kein DOM, kein Netzwerk, keine Uhr, kein Zufall.
// Der Zustand ist ein einfaches JSON-Objekt und lässt sich direkt speichern.
//
// Ablauf einer Frage: guess (alle schätzen) -> boss (nur der Boss darf erhöhen)
// -> call (alle anderen gleichzeitig: mitgehen oder passen) -> reveal.

export const ANTES = [25, 50, 100];
export const RAISES = [100, 150, 200, 250];
export const LENGTHS = [10, 15, 20, 0]; // 0 = bis einer übrig ist
const DOUBLE_EVERY = 5;

export const DEFAULT_SETTINGS = {
  startChips: 1000, ante: 50, doubleAnte: false, questions: 15, rebuys: 1, rebuyRounds: 10,
};

export function cleanSettings(raw = {}) {
  const int = (v, min, max, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && v !== '' && v !== null ? Math.min(max, Math.max(min, n)) : def;
  };
  const pick = (v, list, def) => (v !== '' && v !== null && list.includes(Number(v)) ? Number(v) : def);
  const d = DEFAULT_SETTINGS;
  return {
    startChips: int(raw.startChips, 100, 1000000, d.startChips),
    ante: pick(raw.ante, ANTES, d.ante),
    doubleAnte: raw.doubleAnte === true,
    questions: pick(raw.questions, LENGTHS, d.questions),
    rebuys: int(raw.rebuys, 0, 50, d.rebuys),
    rebuyRounds: int(raw.rebuyRounds, 1, 200, d.rebuyRounds),
  };
}

export const anteFor = (settings, round) => settings.ante * (settings.doubleAnte ? 2 ** Math.floor((round - 1) / DOUBLE_EVERY) : 1);

export function createGame({ playerIds, settings, bossIndex = 0 }) {
  if (playerIds.length < 2 || playerIds.length > 10) throw new Error('2 bis 10 Spieler nötig');
  const s = cleanSettings(settings);
  return {
    settings: s,
    phase: 'idle', // idle | guess | boss | call | reveal | gameover
    hand: 0, round: 0, turnSeq: 0,
    boss: -1, // Boss dieser Frage, steht erst nach dem Schätzen fest
    lastBoss: (bossIndex % playerIds.length) - 1, // Boss der letzten gewerteten Frage
    ante: s.ante, raise: 0,
    question: null, result: null, removedChips: 0, outCount: 0, rebuyWait: false,
    players: playerIds.map((id) => ({
      id, chips: s.startChips, out: false, outAt: 0, place: null, removed: false, offline: false,
      rebuys: 0, rebuyPending: false, declined: false,
      inHand: false, folded: false, guess: null, choice: null, total: 0, startChips: 0, last: null,
      stats: { hands: 0, won: 0, bluffs: 0, biggestPot: 0, raises: 0, folds: 0, exact: 0, best: null },
    })),
  };
}

// ---------- Hilfen ----------
const alive = (g) => g.players.filter((p) => !p.out);
const live = (g) => g.players.filter((p) => p.inHand && !p.folded);
const find = (g, id) => g.players.find((p) => p.id === id);
/** Läuft gerade eine Frage, sind also Einsätze offen? */
export const isOpen = (g) => g.phase === 'guess' || g.phase === 'boss' || g.phase === 'call';

function nextIdx(g, from, test) {
  const n = g.players.length;
  for (let i = 1; i <= n; i++) {
    const k = (((from + i) % n) + n) % n;
    if (test(g.players[k])) return k;
  }
  return -1;
}

export const potOf = (g) => g.players.reduce((sum, p) => sum + p.total, 0);

/** Alle Chips im Spiel. Bleibt konstant, nur ein Rebuy bringt neue Chips. */
export function chipTotal(g) {
  return g.players.reduce((sum, p) => sum + p.chips, 0) + (isOpen(g) ? potOf(g) : 0) + g.removedChips;
}

/** Setzt höchstens so viel, wie noch da ist. */
function put(p, amount) {
  const a = Math.min(amount, p.chips);
  p.chips -= a; p.total += a;
}

/** Der Raum meldet, wer gerade verbunden ist. Wer offline ist, wird nicht Boss. */
export function setOffline(g, id, offline) { const p = find(g, id); if (p) p.offline = offline; }

// ---------- Frage starten ----------
/** redo = true: gleiche Nummer mit neuer Frage wiederholen, die Boss-Reihenfolge bleibt. */
export function startHand(g, question, { redo = false } = {}) {
  for (const p of g.players) {
    if (!p.rebuyPending) continue;
    Object.assign(p, { rebuyPending: false, declined: false, out: false, place: null, chips: g.settings.startChips });
    p.rebuys++;
  }
  g.rebuyWait = false;
  if (alive(g).length < 2) throw new Error('Zu wenige Spieler');
  g.hand++;
  if (!redo) g.round++;
  g.boss = -1; g.raise = 0;
  g.ante = anteFor(g.settings, g.round);
  for (const p of g.players) {
    Object.assign(p, { inHand: !p.out, folded: false, guess: null, choice: null, total: 0, startChips: p.chips, last: null });
    if (!p.inHand) continue;
    if (!redo) p.stats.hands++;
    put(p, g.ante);
  }
  g.turnSeq++;
  g.question = question; g.result = null;
  g.phase = 'guess';
}

// ---------- Schätzen ----------
export function submitGuess(g, id, value) {
  const p = find(g, id);
  if (g.phase !== 'guess') return fail('Gerade wird nicht geschätzt.');
  if (!p || !p.inHand || p.folded) return fail('Du bist bei dieser Frage nicht dabei.');
  if (p.guess !== null) return fail('Deine Schätzung steht schon.');
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e18) return fail('Das ist keine gültige Zahl.');
  p.guess = value;
  if (live(g).every((q) => q.guess !== null)) closeGuessing(g);
  return ok();
}

/** Zeit abgelaufen oder alle fertig: Wer nichts getippt hat, passt. Dann ist der Boss dran. */
export function closeGuessing(g) {
  if (g.phase !== 'guess') return;
  for (const p of live(g)) if (p.guess === null) fold(p, 'timeout');
  if (live(g).length === 0) return settleVoid(g);
  if (live(g).length === 1) return settleFoldWin(g);
  g.boss = nextIdx(g, g.lastBoss, (p) => p.inHand && !p.folded && !p.offline && p.chips > 0);
  if (!bossCanRaise(g)) return settleShowdown(g);
  g.phase = 'boss'; g.turnSeq++;
}

function fold(p, why = 'fold') {
  p.folded = true; p.last = why; p.stats.folds++;
}

// ---------- Setzen ----------
/** Wer muss auf eine Erhöhung antworten? Wer schon alle Chips gesetzt hat, ist ohnehin dabei. */
const callers = (g) => live(g).filter((p) => p !== g.players[g.boss] && p.chips > 0);
const bossCanRaise = (g) => g.boss >= 0 && g.players[g.boss].chips >= RAISES[0] && callers(g).length > 0;

export function legalActions(g, id) {
  const p = find(g, id);
  if (!p || !p.inHand || p.folded) return null;
  if (g.phase === 'boss' && g.players[g.boss] === p) return { kind: 'boss', raises: RAISES.map((amount) => ({ amount, ok: amount <= p.chips })) };
  if (g.phase === 'call' && callers(g).includes(p) && p.choice === null) return { kind: 'call', toCall: Math.min(g.raise, p.chips) };
  return null;
}

/** action: Boss {type: 'check'} oder {type: 'raise', amount}, alle anderen {type: 'call' | 'fold'} */
export function act(g, id, action) {
  const la = legalActions(g, id);
  if (!la) return fail('Du bist nicht dran.');
  const p = find(g, id);
  const { type, amount } = action || {};
  if (la.kind === 'boss') {
    if (type === 'check') { p.last = 'check'; settleShowdown(g); return ok(); }
    if (type !== 'raise') return fail('Das darf der Boss nicht.');
    if (!RAISES.includes(amount)) return fail('Ungültiger Betrag.');
    if (amount > p.chips) return fail('So viele Chips hast du nicht.');
    put(p, amount);
    p.last = 'raise'; p.stats.raises++;
    g.raise = amount; g.phase = 'call'; g.turnSeq++;
    return ok();
  }
  if (type !== 'call' && type !== 'fold') return fail('Nur Mitgehen oder Passen ist möglich.');
  // Erst wenn alle entschieden haben, wird gezeigt, wer mitgeht.
  p.choice = type;
  if (callers(g).every((q) => q.choice !== null)) closeCalls(g);
  return ok();
}

function closeCalls(g) {
  for (const p of callers(g)) {
    if (p.choice === 'call') { put(p, g.raise); p.last = 'call'; } else fold(p, p.choice === 'fold' ? 'fold' : 'timeout');
  }
  if (live(g).length === 1) return settleFoldWin(g);
  settleShowdown(g);
}

/** Zeit abgelaufen: Der Boss erhöht nicht, alle anderen passen. */
export function timeoutAct(g) {
  if (g.phase === 'boss') act(g, g.players[g.boss].id, { type: 'check' });
  else if (g.phase === 'call') closeCalls(g);
}

/** Auf wen wartet die Partie gerade? */
export function waitingFor(g) {
  if (g.phase === 'guess') return live(g).filter((p) => p.guess === null).map((p) => p.id);
  if (g.phase === 'boss') return [g.players[g.boss].id];
  if (g.phase === 'call') return callers(g).filter((p) => p.choice === null).map((p) => p.id);
  return [];
}

// ---------- Auszahlen ----------
/**
 * Zerlegt Einsätze in Haupt- und Side Pots.
 * entries: [{id, total, folded}] -> {pots: [{amount, eligible}], refunds: {id: betrag}}
 */
export function buildPots(entries) {
  const refunds = {};
  const pots = [];
  const levels = [...new Set(entries.filter((e) => !e.folded && e.total > 0).map((e) => e.total))].sort((a, b) => a - b);
  let prev = 0;
  for (const lvl of levels) {
    const payers = entries.filter((e) => e.total > prev);
    const amount = payers.reduce((sum, e) => sum + Math.min(e.total, lvl) - prev, 0);
    const eligible = entries.filter((e) => !e.folded && e.total >= lvl).map((e) => e.id);
    if (payers.length === 1) refunds[payers[0].id] = (refunds[payers[0].id] || 0) + amount;
    else pots.push({ amount, eligible });
    prev = lvl;
  }
  for (const e of entries) if (e.total > prev) refunds[e.id] = (refunds[e.id] || 0) + e.total - prev;
  return { pots, refunds };
}

export function deviation(guess, answer) {
  return Number(Math.abs(guess - answer).toPrecision(12));
}

const same = (a, b, scale) => Math.abs(a - b) <= 1e-9 * Math.max(1e-6, Math.min(scale, Math.max(a, b)));

function settleShowdown(g) {
  const answer = g.question.answer;
  const inPlay = live(g);
  const dev = Object.fromEntries(inPlay.map((p) => [p.id, deviation(p.guess, answer)]));
  // Reihenfolge ab links vom Boss: für das Aufdecken und für unteilbare Rest-Chips.
  const n = g.players.length;
  const order = [];
  for (let i = 1; i <= n; i++) {
    const p = g.players[((g.boss >= 0 ? g.boss : g.lastBoss) + i + n) % n];
    if (inPlay.includes(p)) order.push(p.id);
  }
  const { pots, refunds } = buildPots(g.players.filter((p) => p.total > 0).map((p) => ({ id: p.id, total: p.total, folded: p.folded })));
  const won = {};
  for (const pot of pots) {
    const best = Math.min(...pot.eligible.map((id) => dev[id]));
    pot.winners = order.filter((id) => pot.eligible.includes(id) && same(dev[id], best, Math.max(1, Math.abs(answer))));
    const share = Math.floor(pot.amount / pot.winners.length);
    let rest = pot.amount - share * pot.winners.length;
    for (const id of pot.winners) won[id] = (won[id] || 0) + share + (rest-- > 0 ? 1 : 0);
  }
  for (const p of inPlay) {
    const rel = dev[p.id] / Math.max(1e-9, Math.abs(answer));
    if (dev[p.id] === 0) p.stats.exact++;
    if (!p.stats.best || rel < p.stats.best.rel) p.stats.best = { rel, guess: p.guess, answer, unit: g.question.unit };
  }
  finish(g, {
    kind: 'showdown', order, pots, refunds, won, dev,
    guesses: Object.fromEntries(inPlay.map((p) => [p.id, p.guess])),
  });
}

function settleFoldWin(g) {
  const w = live(g)[0];
  const refunds = {};
  let amount = 0;
  const othersMax = Math.max(0, ...g.players.filter((p) => p !== w).map((p) => p.total));
  for (const p of g.players) {
    // War der Sieger all-in, gewinnt er von jedem höchstens so viel, wie er selbst gesetzt hat.
    const cap = p === w ? othersMax : w.chips === 0 ? w.total : Infinity;
    const part = Math.min(p.total, cap);
    if (p.total > part) refunds[p.id] = p.total - part;
    amount += part;
  }
  if (g.raise) w.stats.bluffs++;
  finish(g, { kind: 'fold', order: [], pots: [{ amount, eligible: [w.id], winners: [w.id] }], refunds, won: { [w.id]: amount }, dev: {}, guesses: {} });
}

/** Niemand hat geschätzt: alle Einsätze zurück. */
function settleVoid(g) {
  finish(g, {
    kind: 'void', order: [], pots: [], won: {}, dev: {}, guesses: {},
    refunds: Object.fromEntries(g.players.filter((p) => p.total > 0).map((p) => [p.id, p.total])),
  });
}

function finish(g, result) {
  result.pot = potOf(g);
  // Nach der Frage liegen alle Schätzungen offen, auch die der Spieler, die gepasst haben.
  const shown = g.players.filter((p) => p.inHand && p.guess !== null);
  result.all = Object.fromEntries(shown.map((p) => [p.id, p.guess]));
  result.allDev = Object.fromEntries(shown.map((p) => [p.id, deviation(p.guess, g.question.answer)]));
  for (const p of g.players) {
    p.chips += (result.won[p.id] || 0) + (result.refunds[p.id] || 0);
    if (result.won[p.id]) {
      p.stats.won++;
      p.stats.biggestPot = Math.max(p.stats.biggestPot, result.won[p.id]);
    }
  }
  if (g.boss >= 0) g.lastBoss = g.boss;
  g.turnSeq++;
  g.phase = 'reveal';
  g.result = result;
  for (const p of g.players) if (p.removed && !p.out) cashOutRemoved(g, p);
  result.eliminated = eliminate(g);
}

function cashOutRemoved(g, p) { g.removedChips += p.chips; p.chips = 0; }

function eliminate(g) {
  const gone = g.players.filter((p) => !p.out && p.chips === 0).sort((a, b) => a.startChips - b.startChips);
  for (const p of gone) { p.out = true; p.outAt = ++g.outCount; }
  return gone.map((p) => p.id);
}

/** War das die letzte Frage der Partie? */
const isLast = (g) => g.settings.questions > 0 && g.round >= g.settings.questions;

/** Nach dem Aufdecken: true, wenn die Partie weitergeht. */
export function proceed(g) {
  if (g.phase !== 'reveal') return g.phase !== 'gameover';
  if (!isLast(g) && playersNext(g) > 1) return true;
  rank(g);
  g.phase = 'gameover';
  return false;
}

/** Nach Chips. Ausgeschiedene dahinter: Wer länger dabei war, steht weiter vorn. */
function rank(g) {
  const rest = alive(g).sort((a, b) => b.chips - a.chips);
  rest.forEach((p, i) => { p.place = i > 0 && rest[i - 1].chips === p.chips ? rest[i - 1].place : i + 1; });
  g.players.filter((p) => p.out).sort((a, b) => b.outAt - a.outAt).forEach((p, i) => { p.place = rest.length + i + 1; });
}

// ---------- Rebuy ----------
/** Reichen die Spieler für eine weitere Frage? */
export const enoughPlayers = (g) => playersNext(g) > 1;
const playersNext = (g) => g.players.filter((p) => !p.out || p.rebuyPending).length;
/** Nur zwischen zwei Fragen, nur ohne Chips, nur bei den ersten Fragen und nur begrenzt oft. */
export const canRebuy = (g, p) => g.phase === 'reveal' && p.out && p.chips === 0 && !p.removed && !p.rebuyPending
  && p.rebuys < g.settings.rebuys && g.round <= g.settings.rebuyRounds && !isLast(g);

/** Neues Startkapital ab der nächsten Frage. */
export function rebuy(g, id) {
  const p = find(g, id);
  if (!p || !canRebuy(g, p)) return fail('Ein Rebuy ist gerade nicht möglich.');
  p.rebuyPending = true; p.declined = false;
  return ok();
}
export function declineRebuy(g, id) { const p = find(g, id); if (p?.out) p.declined = true; return ok(); }

/** Wer darf noch über einen Rebuy nachdenken? */
export function undecided(g) {
  return g.players.filter((p) => canRebuy(g, p) && !p.declined).map((p) => p.id);
}

/** Vorzeitiges Ende: Rangfolge nach Chips. Offene Einsätze gehen vorher zurück. */
export function endByChips(g) {
  if (isOpen(g)) voidHand(g);
  rank(g);
  g.phase = 'gameover';
}

/** Frage überspringen: alle Einsätze zurück. Danach startHand(..., {redo: true}). */
export function voidHand(g) {
  if (!isOpen(g)) return false;
  for (const p of g.players) { p.chips += p.total; p.total = 0; p.guess = null; p.choice = null; }
  for (const p of g.players) if (p.removed && !p.out) cashOutRemoved(g, p);
  eliminate(g);
  g.boss = -1; g.raise = 0; g.turnSeq++; g.phase = 'idle';
  return true;
}

export function removePlayer(g, id) {
  const p = find(g, id);
  if (!p || p.removed) return;
  p.removed = true; p.rebuyPending = false;
  if (p.out || g.phase === 'gameover') return;
  if (!isOpen(g)) {
    cashOutRemoved(g, p);
    p.startChips = 0;
    eliminate(g);
    return;
  }
  const wasBoss = g.players[g.boss] === p;
  // Geht der Boss, verfällt seine Erhöhung und niemand muss mehr antworten.
  if (wasBoss && g.phase === 'call') { p.chips += g.raise; p.total -= g.raise; g.raise = 0; }
  if (!p.folded) fold(p);
  if (live(g).length === 1) return settleFoldWin(g);
  if (g.phase === 'guess') {
    if (live(g).length && live(g).every((q) => q.guess !== null)) closeGuessing(g);
  } else if (wasBoss || (g.phase === 'boss' && !bossCanRaise(g))) {
    settleShowdown(g);
  } else if (g.phase === 'call' && !waitingFor(g).length) {
    closeCalls(g);
  }
}

// ---------- Sicht eines Spielers ----------
/**
 * Enthält nur, was dieser Spieler wissen darf. Schätzungen und Lösung erst beim Aufdecken,
 * und wer mitgeht oder passt, erst wenn alle entschieden haben.
 */
export function viewFor(g, id) {
  const me = find(g, id);
  const open = g.phase === 'reveal';
  const q = g.question;
  return {
    phase: g.phase, hand: g.hand, round: g.round, questions: g.settings.questions, turnSeq: g.turnSeq,
    ante: g.ante, raise: g.raise,
    doubleIn: g.settings.doubleAnte ? DOUBLE_EVERY - ((g.round - 1) % DOUBLE_EVERY) : null,
    rebuyWait: g.rebuyWait, undecided: undecided(g),
    pot: open ? g.result.pot : potOf(g),
    bossId: g.players[g.boss]?.id ?? null,
    waiting: waitingFor(g),
    players: g.players.map((p) => ({
      id: p.id, chips: p.chips, total: p.total, inHand: p.inHand, folded: p.folded,
      out: p.out, place: p.place, removed: p.removed, last: p.last,
      rebuys: p.rebuys, rebuyPending: p.rebuyPending, declined: p.declined, rebuysLeft: canRebuy(g, p) ? g.settings.rebuys - p.rebuys : 0,
      guessed: p.guess !== null, decided: p.choice !== null, allIn: p.inHand && !p.folded && p.chips === 0 && !open,
      ...(g.phase === 'gameover' ? { stats: p.stats } : {}),
    })),
    question: q && g.phase !== 'gameover' ? {
      text: q.text, unit: q.unit, category: q.category,
      ...(open ? { answer: q.answer, explanation: q.explanation } : {}),
    } : null,
    myGuess: me ? me.guess : null, myChoice: me ? me.choice : null,
    legal: me ? legalActions(g, id) : null,
    result: open ? g.result : null,
  };
}

const ok = () => ({ ok: true });
const fail = (error) => ({ ok: false, error });
