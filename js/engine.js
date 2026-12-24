// Reine Spiellogik: kein DOM, kein Netzwerk, keine Uhr, kein Zufall.
// Der Zustand ist ein einfaches JSON-Objekt und lässt sich direkt speichern.

const BLIND_STEPS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128];

export const DEFAULT_SETTINGS = {
  startChips: 1000, smallBlind: 10, bigBlind: 20, blindEvery: 5, thinkSeconds: 45, betSeconds: 10, rebuys: 1, rebuyRounds: 10, mode: 'schnell',
};

export function cleanSettings(raw = {}) {
  const int = (v, min, max, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && v !== '' && v !== null ? Math.min(max, Math.max(min, n)) : def;
  };
  const d = DEFAULT_SETTINGS;
  const startChips = int(raw.startChips, 50, 1000000, d.startChips);
  const smallBlind = int(raw.smallBlind, 1, Math.floor(startChips / 4), Math.min(d.smallBlind, Math.floor(startChips / 4)));
  return {
    startChips,
    smallBlind,
    bigBlind: int(raw.bigBlind, smallBlind, Math.floor(startChips / 2), smallBlind * 2),
    blindEvery: int(raw.blindEvery, 0, 50, d.blindEvery),
    thinkSeconds: int(raw.thinkSeconds, 10, 300, d.thinkSeconds),
    betSeconds: int(raw.betSeconds, 5, 120, d.betSeconds),
    rebuys: int(raw.rebuys, 0, 50, d.rebuys),
    rebuyRounds: int(raw.rebuyRounds, 1, 200, d.rebuyRounds),
    mode: raw.mode === 'klassisch' ? 'klassisch' : 'schnell',
  };
}

export function blindsFor(settings, round) {
  const level = settings.blindEvery > 0 ? Math.floor((round - 1) / settings.blindEvery) : 0;
  const m = level < BLIND_STEPS.length ? BLIND_STEPS[level] : BLIND_STEPS.at(-1) * 2 ** (level - BLIND_STEPS.length + 1);
  return { level, sb: Math.round(settings.smallBlind * m), bb: Math.round(settings.bigBlind * m) };
}

export function createGame({ playerIds, settings, dealerIndex = 0 }) {
  if (playerIds.length < 2 || playerIds.length > 10) throw new Error('2 bis 10 Spieler nötig');
  const s = cleanSettings(settings);
  return {
    settings: s,
    phase: 'idle', // idle | guess | bet | reveal | gameover
    hand: 0, round: 0, turnSeq: 0,
    dealer: -1, firstDealer: dealerIndex % playerIds.length, sbIdx: -1, bbIdx: -1, prevBB: -1,
    sb: s.smallBlind, bb: s.bigBlind,
    street: 0, currentBet: 0, minRaise: 0, turn: -1,
    question: null, result: null, removedChips: 0, outCount: 0, rebuyWait: false,
    players: playerIds.map((id) => ({
      id, chips: s.startChips, out: false, outAt: 0, place: null, removed: false,
      rebuys: 0, rebuyPending: false, declined: false,
      inHand: false, folded: false, guess: null, bet: 0, total: 0, startChips: 0,
      acted: false, actedAt: 0, last: null,
      stats: { hands: 0, won: 0, bluffs: 0, biggestPot: 0, allIns: 0, folds: 0, exact: 0, best: null, peak: s.startChips },
    })),
  };
}

// ---------- Hilfen ----------
const alive = (g) => g.players.filter((p) => !p.out);
const live = (g) => g.players.filter((p) => p.inHand && !p.folded);
const find = (g, id) => g.players.find((p) => p.id === id);
const lastStreet = (g) => (g.settings.mode === 'klassisch' ? 2 : 0);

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
  const inPot = g.phase === 'guess' || g.phase === 'bet' ? potOf(g) : 0;
  return g.players.reduce((sum, p) => sum + p.chips, 0) + inPot + g.removedChips;
}

function put(p, amount) {
  const a = Math.min(amount, p.chips);
  p.chips -= a; p.bet += a; p.total += a;
  return a;
}

// ---------- Runde starten ----------
/** redo = true: gleiche Runde mit neuer Frage wiederholen (Button bleibt). */
export function startHand(g, question, { redo = false } = {}) {
  for (const p of g.players) {
    if (!p.rebuyPending) continue;
    Object.assign(p, { rebuyPending: false, declined: false, out: false, place: null, chips: g.settings.startChips });
    p.rebuys++;
  }
  g.rebuyWait = false;
  if (alive(g).length < 2) throw new Error('Zu wenige Spieler');
  g.hand++;
  const keep = redo && g.dealer >= 0 && !g.players[g.dealer].out;
  if (!redo) { g.round++; g.prevBB = g.bbIdx; }
  if (!keep) {
    const from = g.dealer < 0 ? g.firstDealer - 1 : g.dealer;
    g.dealer = nextIdx(g, from, (p) => !p.out);
  }
  const headsUp = alive(g).length === 2;
  if (headsUp) {
    // Heads-up: Dealer ist Small Blind. Niemand zahlt zweimal hintereinander den Big Blind.
    const other = nextIdx(g, g.dealer, (p) => !p.out);
    if (other === g.prevBB) g.dealer = other;
    g.sbIdx = g.dealer;
  } else {
    g.sbIdx = nextIdx(g, g.dealer, (p) => !p.out);
  }
  g.bbIdx = nextIdx(g, g.sbIdx, (p) => !p.out);

  const b = blindsFor(g.settings, g.round);
  g.sb = b.sb; g.bb = b.bb;
  for (const p of g.players) {
    Object.assign(p, { inHand: !p.out, folded: false, guess: null, bet: 0, total: 0, startChips: p.chips, acted: false, actedAt: 0, last: null });
    if (p.inHand && !redo) p.stats.hands++;
  }
  put(g.players[g.sbIdx], g.sb); g.players[g.sbIdx].last = 'sb';
  put(g.players[g.bbIdx], g.bb); g.players[g.bbIdx].last = 'bb';
  g.currentBet = g.bb; g.minRaise = g.bb;
  g.street = 0; g.turn = -1; g.turnSeq++;
  g.question = question; g.result = null;
  g.phase = 'guess';
}

// ---------- Schätzen ----------
export function submitGuess(g, id, value) {
  const p = find(g, id);
  if (g.phase !== 'guess') return fail('Gerade wird nicht geschätzt.');
  if (!p || !p.inHand || p.folded) return fail('Du bist in dieser Runde nicht dabei.');
  if (p.guess !== null) return fail('Deine Schätzung steht schon.');
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e18) return fail('Das ist keine gültige Zahl.');
  p.guess = value;
  if (live(g).every((q) => q.guess !== null)) closeGuessing(g);
  return ok();
}

/** Zeit abgelaufen oder alle fertig: Wer nichts getippt hat, passt. */
export function closeGuessing(g) {
  if (g.phase !== 'guess') return;
  for (const p of live(g)) if (p.guess === null) fold(p, 'timeout');
  if (live(g).length === 0) return settleVoid(g);
  if (live(g).length === 1) return settleFoldWin(g);
  g.phase = 'bet';
  // Vor dem ersten Hinweis beginnt der Spieler links vom Big Blind (heads-up: der Dealer).
  advance(g, g.bbIdx);
}

function fold(p, why = 'fold') {
  p.folded = true; p.last = why; p.stats.folds++;
}

// ---------- Setzen ----------
/** Bis zu welchem Betrag muss p mitgehen? */
function callTarget(g, p) {
  const others = live(g).filter((q) => q !== p);
  // Kann niemand sonst mehr setzen, zählt nur, was tatsächlich im Pot liegt (z. B. Big Blind mit zu wenig Chips).
  return others.some((q) => q.chips > 0) ? g.currentBet : Math.max(0, ...others.map((q) => q.bet));
}

function needsAction(g, p) {
  if (!p.inHand || p.folded || p.chips === 0) return false;
  if (p.bet < callTarget(g, p)) return true;
  return !p.acted && live(g).some((q) => q !== p && q.chips > 0);
}

export function legalActions(g, id) {
  const p = find(g, id);
  if (g.phase !== 'bet' || !p || g.players[g.turn] !== p) return null;
  const target = callTarget(g, p);
  const toCall = Math.max(0, Math.min(target - p.bet, p.chips));
  const max = p.bet + p.chips;
  // Ein unvollständiges All-in eröffnet das Erhöhen nicht neu.
  const reopened = !p.acted || g.currentBet - p.actedAt >= g.minRaise;
  const canRaise = reopened && max > g.currentBet && live(g).some((q) => q !== p && q.chips > 0);
  return {
    toCall, canCheck: toCall === 0, callIsAllIn: toCall > 0 && toCall === p.chips,
    canRaise, minTo: Math.min(g.currentBet + g.minRaise, max), maxTo: max,
  };
}

/** action: {type: 'fold'|'check'|'call'|'raise'|'allin', amount?: Gesamteinsatz dieser Setzrunde} */
export function act(g, id, action) {
  const la = legalActions(g, id);
  if (!la) return fail('Du bist nicht dran.');
  const p = find(g, id);
  const idx = g.turn;
  let { type, amount } = action || {};
  if (type === 'allin') {
    if (la.canRaise) { type = 'raise'; amount = la.maxTo; } else type = la.canCheck ? 'check' : 'call';
  }
  if (type === 'fold') {
    fold(p);
  } else if (type === 'check') {
    if (!la.canCheck) return fail('Schieben geht nicht, es liegt ein Einsatz vor.');
    p.last = 'check';
  } else if (type === 'call') {
    if (la.canCheck) return fail('Es gibt nichts mitzugehen.');
    put(p, la.toCall);
    p.last = p.chips === 0 ? 'allin' : 'call';
  } else if (type === 'raise') {
    if (!la.canRaise) return fail('Erhöhen ist gerade nicht möglich.');
    if (!Number.isInteger(amount)) return fail('Ungültiger Betrag.');
    if (amount > la.maxTo) return fail('So viele Chips hast du nicht.');
    if (amount < la.minTo) return fail(`Mindestens auf ${la.minTo} erhöhen.`);
    const by = amount - g.currentBet;
    put(p, amount - p.bet);
    if (by >= g.minRaise) g.minRaise = by;
    g.currentBet = amount;
    p.last = p.chips === 0 ? 'allin' : 'raise';
  } else return fail('Unbekannte Aktion.');
  if (p.last === 'allin') p.stats.allIns++;
  p.acted = true; p.actedAt = g.currentBet;
  afterAction(g, idx);
  return ok();
}

/** Bedenkzeit abgelaufen: schieben, wenn möglich, sonst passen. */
export function timeoutAct(g) {
  if (g.phase !== 'bet') return;
  const p = g.players[g.turn];
  act(g, p.id, { type: legalActions(g, p.id).canCheck ? 'check' : 'fold' });
}

function afterAction(g, idx) {
  if (live(g).length === 1) return settleFoldWin(g);
  advance(g, idx);
}

function advance(g, from) {
  const k = nextIdx(g, from, (p) => needsAction(g, p));
  g.turnSeq++;
  if (k >= 0) { g.turn = k; return; }
  endStreet(g);
}

function endStreet(g) {
  g.turn = -1;
  const canStillBet = live(g).filter((p) => p.chips > 0).length >= 2;
  if (g.street >= lastStreet(g) || !canStillBet) return settleShowdown(g);
  g.street++;
  g.currentBet = 0; g.minRaise = g.bb;
  for (const p of g.players) {
    p.bet = 0; p.acted = false; p.actedAt = 0;
    if (p.inHand && !p.folded && p.chips > 0) p.last = null;
  }
  // Ab dem ersten Hinweis beginnt der erste aktive Spieler links vom Dealer.
  advance(g, g.dealer);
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
  // Reihenfolge ab links vom Dealer: für das Aufdecken und für unteilbare Rest-Chips.
  const n = g.players.length;
  const order = [];
  for (let i = 1; i <= n; i++) {
    const p = g.players[(g.dealer + i) % n];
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
  w.stats.bluffs++;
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
  // Nach der Runde liegen alle Schätzungen offen, auch die der Spieler, die gepasst haben.
  const shown = g.players.filter((p) => p.inHand && p.guess !== null);
  result.all = Object.fromEntries(shown.map((p) => [p.id, p.guess]));
  result.allDev = Object.fromEntries(shown.map((p) => [p.id, deviation(p.guess, g.question.answer)]));
  for (const p of g.players) {
    p.chips += (result.won[p.id] || 0) + (result.refunds[p.id] || 0);
    if (result.won[p.id]) {
      p.stats.won++;
      p.stats.biggestPot = Math.max(p.stats.biggestPot, result.won[p.id]);
    }
    p.stats.peak = Math.max(p.stats.peak, p.chips);
  }
  g.turn = -1; g.turnSeq++;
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

/** Nach dem Aufdecken: true, wenn die Partie weitergeht. */
export function proceed(g) {
  if (g.phase !== 'reveal') return g.phase !== 'gameover';
  if (playersNext(g) > 1) return true;
  rank(g);
  g.phase = 'gameover';
  return false;
}

/** Wer als Letzter ausgeschieden ist, steht am weitesten vorn. */
function rank(g) {
  const rest = alive(g).sort((a, b) => b.chips - a.chips);
  rest.forEach((p, i) => { p.place = i > 0 && rest[i - 1].chips === p.chips ? rest[i - 1].place : i + 1; });
  g.players.filter((p) => p.out).sort((a, b) => b.outAt - a.outAt).forEach((p, i) => { p.place = rest.length + i + 1; });
}

// ---------- Rebuy ----------
const playersNext = (g) => g.players.filter((p) => !p.out || p.rebuyPending).length;
/** Nur zwischen zwei Runden, nur ohne Chips, nur in den ersten Runden und nur begrenzt oft. */
export const canRebuy = (g, p) => g.phase === 'reveal' && p.out && p.chips === 0 && !p.removed && !p.rebuyPending
  && p.rebuys < g.settings.rebuys && g.round <= g.settings.rebuyRounds;

/** Neues Startkapital ab der nächsten Runde. */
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
  if (g.phase === 'guess' || g.phase === 'bet') voidHand(g);
  rank(g);
  g.phase = 'gameover';
}

/** Frage überspringen: alle Einsätze zurück. Danach startHand(..., {redo: true}). */
export function voidHand(g) {
  if (g.phase !== 'guess' && g.phase !== 'bet') return false;
  for (const p of g.players) { p.chips += p.total; p.total = 0; p.bet = 0; }
  for (const p of g.players) if (p.removed && !p.out) cashOutRemoved(g, p);
  eliminate(g);
  g.turn = -1; g.turnSeq++; g.phase = 'idle';
  return true;
}

export function removePlayer(g, id) {
  const p = find(g, id);
  if (!p || p.removed) return;
  p.removed = true; p.rebuyPending = false;
  if (p.out || g.phase === 'gameover') return;
  if (g.phase !== 'guess' && g.phase !== 'bet') {
    cashOutRemoved(g, p);
    p.startChips = 0;
    eliminate(g);
    return;
  }
  if (!p.folded) fold(p);
  if (live(g).length === 1) return settleFoldWin(g);
  if (g.phase === 'guess') {
    if (live(g).length && live(g).every((q) => q.guess !== null)) closeGuessing(g);
  } else if (!needsAction(g, g.players[g.turn])) {
    advance(g, g.turn);
  }
}

// ---------- Sicht eines Spielers ----------
/** Enthält nur, was dieser Spieler wissen darf. Schätzungen und Lösung erst beim Aufdecken. */
export function viewFor(g, id) {
  const me = find(g, id);
  const open = g.phase === 'reveal';
  const q = g.question;
  return {
    phase: g.phase, hand: g.hand, round: g.round, turnSeq: g.turnSeq,
    sb: g.sb, bb: g.bb,
    nextBlindIn: g.settings.blindEvery > 0 ? g.settings.blindEvery - ((g.round - 1) % g.settings.blindEvery) : null,
    rebuyWait: g.rebuyWait, undecided: undecided(g),
    street: g.street, streets: lastStreet(g) + 1,
    pot: open ? g.result.pot : potOf(g), currentBet: g.currentBet,
    dealerId: g.players[g.dealer]?.id ?? null,
    turnId: g.phase === 'bet' ? g.players[g.turn]?.id ?? null : null,
    players: g.players.map((p) => ({
      id: p.id, chips: p.chips, bet: p.bet, total: p.total, inHand: p.inHand, folded: p.folded,
      out: p.out, place: p.place, removed: p.removed, last: p.last,
      rebuys: p.rebuys, rebuyPending: p.rebuyPending, declined: p.declined, rebuysLeft: canRebuy(g, p) ? g.settings.rebuys - p.rebuys : 0,
      guessed: p.guess !== null, allIn: p.inHand && !p.folded && p.chips === 0 && !open,
      ...(g.phase === 'gameover' ? { stats: p.stats } : {}),
    })),
    question: q && g.phase !== 'gameover' ? {
      text: q.text, unit: q.unit, category: q.category,
      hints: (q.hints || []).slice(0, open && lastStreet(g) ? 2 : g.street),
      ...(open ? { answer: q.answer, explanation: q.explanation } : {}),
    } : null,
    myGuess: me ? me.guess : null,
    legal: me ? legalActions(g, id) : null,
    result: open ? g.result : null,
  };
}

const ok = () => ({ ok: true });
const fail = (error) => ({ ok: false, error });
