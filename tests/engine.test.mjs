import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';
import { parseGerman, formatValue } from '../js/numbers.js';

const Q = { text: 'Test?', answer: 100, unit: 'm', category: 'X', hints: ['h1', 'h2'], explanation: 'e' };
const ids = (n) => Array.from({ length: n }, (_, i) => 'p' + (i + 1));

function game(n, { chips, settings, guesses, dealer = 0 } = {}) {
  const g = E.createGame({ playerIds: ids(n), settings: settings || {}, dealerIndex: dealer });
  if (chips) chips.forEach((c, i) => { g.players[i].chips = c; });
  g.expect = E.chipTotal(g);
  E.startHand(g, Q);
  if (guesses) guesses.forEach((v, i) => { if (v !== null) assert.ok(E.submitGuess(g, 'p' + (i + 1), v).ok); });
  return g;
}
const turn = (g) => g.players[g.turn]?.id;
const chips = (g) => g.players.map((p) => p.chips);
function go(g, id, type, amount) {
  assert.equal(turn(g), id, 'falscher Spieler am Zug');
  const r = E.act(g, id, { type, amount });
  assert.ok(r.ok, r.error);
  assert.equal(E.chipTotal(g), g.expect, 'Chipsumme');
}

test('Setzreihenfolge mit 4 Spielern und BB-Option', () => {
  const g = game(4, { guesses: [1, 2, 3, 4] });
  assert.deepEqual([g.dealer, g.sbIdx, g.bbIdx], [0, 1, 2]);
  go(g, 'p4', 'call'); go(g, 'p1', 'call'); go(g, 'p2', 'call');
  assert.equal(E.legalActions(g, 'p3').canCheck, true);
  go(g, 'p3', 'raise', 60);
  go(g, 'p4', 'call'); go(g, 'p1', 'fold'); go(g, 'p2', 'call');
  assert.equal(g.phase, 'reveal');
  assert.equal(g.result.pot, 200);
  assert.deepEqual(chips(g), [980, 940, 940, 1140]);
});

test('Heads-up: Dealer ist Small Blind und beginnt, nach dem Hinweis der andere', () => {
  const g = game(2, { settings: { mode: 'klassisch' }, guesses: [90, 80] });
  assert.equal(g.sbIdx, g.dealer);
  go(g, 'p1', 'call'); go(g, 'p2', 'check');
  assert.equal(g.street, 1);
  assert.equal(E.viewFor(g, 'p1').question.hints.length, 1);
  go(g, 'p2', 'check'); go(g, 'p1', 'raise', 20); go(g, 'p2', 'call');
  assert.equal(g.street, 2);
  assert.equal(E.viewFor(g, 'p1').question.hints.length, 2);
  go(g, 'p2', 'check'); go(g, 'p1', 'check');
  assert.deepEqual(chips(g), [1040, 960]);
});

test('Dealer-Button wandert, beim Wechsel auf heads-up zahlt niemand zweimal BB', () => {
  const g = game(3, { guesses: [1, 2, 3] });
  assert.equal(g.bbIdx, 2);
  go(g, 'p1', 'fold'); go(g, 'p2', 'fold');
  E.removePlayer(g, 'p1');
  assert.ok(E.proceed(g));
  E.startHand(g, Q);
  assert.equal(g.bbIdx, 1);
  assert.equal(g.dealer, 2);
  E.voidHand(g); E.startHand(g, Q, { redo: true });
  assert.deepEqual([g.dealer, g.bbIdx, g.round], [2, 1, 2]);
});

test('Mindesterhöhung wird erzwungen', () => {
  const g = game(3, { guesses: [1, 2, 3] });
  assert.equal(E.legalActions(g, 'p1').minTo, 40);
  assert.equal(E.act(g, 'p1', { type: 'raise', amount: 39 }).ok, false);
  assert.equal(E.act(g, 'p1', { type: 'raise', amount: 40.5 }).ok, false);
  assert.equal(E.act(g, 'p1', { type: 'raise', amount: 1001 }).ok, false);
  assert.equal(E.act(g, 'p1', { type: 'raise', amount: NaN }).ok, false);
  assert.equal(E.act(g, 'p1', { type: 'check' }).ok, false);
  assert.equal(E.act(g, 'p2', { type: 'fold' }).ok, false);
  go(g, 'p1', 'raise', 100);
  assert.equal(E.legalActions(g, 'p2').minTo, 180);
});

test('Zu kleines All-in eröffnet das Erhöhen nicht neu', () => {
  const g = game(3, { chips: [1000, 150, 1000], guesses: [1, 2, 3] });
  go(g, 'p1', 'raise', 100);
  go(g, 'p2', 'allin'); // 150, nur +50
  assert.equal(E.legalActions(g, 'p3').minTo, 230);
  go(g, 'p3', 'call');
  const la = E.legalActions(g, 'p1');
  assert.equal(la.canRaise, false); assert.equal(la.toCall, 50);
  go(g, 'p1', 'allin'); // wird zum Mitgehen
  assert.equal(g.phase, 'reveal');
  assert.deepEqual(chips(g), [850, 0, 1300]);
});

test('Side Pots mit drei verschiedenen Stacks', () => {
  // p1 kürzester Stack, beste Schätzung; p2 zweitbeste; p3 schlechteste
  const g = game(3, { chips: [100, 300, 1000], guesses: [100, 90, 50] });
  go(g, 'p1', 'allin'); go(g, 'p2', 'allin'); go(g, 'p3', 'allin');
  assert.deepEqual(g.result.pots.map((p) => p.amount), [300, 400]);
  assert.deepEqual(g.result.refunds, {}); // p3 kann nur mitgehen, nicht sinnlos überbieten
  assert.deepEqual(chips(g), [300, 400, 700]);
});

test('Side Pot: gepasste Einsätze bleiben im Pot', () => {
  const { pots, refunds } = E.buildPots([
    { id: 'a', total: 50, folded: false }, { id: 'b', total: 200, folded: true },
    { id: 'c', total: 200, folded: false }, { id: 'd', total: 500, folded: false },
  ]);
  assert.deepEqual(pots, [{ amount: 200, eligible: ['a', 'c', 'd'] }, { amount: 450, eligible: ['c', 'd'] }]);
  assert.deepEqual(refunds, { d: 300 });
});

test('Gleichstand teilt den Pot, Rest-Chip an den Ersten links vom Dealer', () => {
  const g = game(3, { chips: [1000, 1000, 1000], settings: { smallBlind: 5, bigBlind: 15 }, guesses: [90, 110, 5] });
  go(g, 'p1', 'raise', 35); go(g, 'p2', 'call'); go(g, 'p3', 'call');
  assert.equal(g.result.pot, 105);
  assert.deepEqual(g.result.pots[0].winners, ['p2', 'p1']);
  assert.deepEqual(chips(g), [1017, 1018, 965]);
});

test('Gleichstand auch bei Kommazahlen', () => {
  const g = E.createGame({ playerIds: ids(2), settings: {} });
  E.startHand(g, { ...Q, answer: 3.2 });
  E.submitGuess(g, 'p1', 3.1); E.submitGuess(g, 'p2', 3.3);
  E.act(g, 'p1', { type: 'call' }); E.act(g, 'p2', { type: 'check' });
  assert.equal(g.result.pots[0].winners.length, 2);
});

test('Alle passen: Sieger sofort, danach liegen alle Schätzungen offen', () => {
  const g = game(3, { guesses: [777, 888, 999] });
  go(g, 'p1', 'fold');
  const s = JSON.stringify(E.viewFor(g, 'p2'));
  assert.ok(!s.includes('777') && !s.includes('999'), 'vor dem Rundenende geheim');
  go(g, 'p2', 'fold');
  assert.equal(g.result.kind, 'fold');
  assert.deepEqual(chips(g), [1000, 990, 1010]);
  assert.deepEqual(E.viewFor(g, 'p1').result.all, { p1: 777, p2: 888, p3: 999 });
  assert.equal(E.viewFor(g, 'p1').result.allDev.p1, 677);
});

test('Keine Geheimnisse in der Sicht vor dem Aufdecken', () => {
  const g = E.createGame({ playerIds: ids(3), settings: {} });
  E.startHand(g, { ...Q, answer: 424242, hints: ['geheim1', 'geheim2'], explanation: 'verraten' });
  E.submitGuess(g, 'p1', 31337); E.submitGuess(g, 'p2', 5551);
  const check = () => {
    const s = JSON.stringify(E.viewFor(g, 'p2'));
    for (const x of ['424242', '31337', 'geheim', 'verraten']) assert.ok(!s.includes(x), x);
    assert.ok(s.includes('5551'));
  };
  check(); E.submitGuess(g, 'p3', 1); check();
});

test('Wer nicht tippt, passt; niemand tippt: Einsätze zurück', () => {
  let g = game(3, { guesses: [50, null, 60] });
  E.closeGuessing(g);
  assert.equal(g.players[1].folded, true); assert.equal(turn(g), 'p1');
  g = game(3, { guesses: [null, 5, null] });
  E.closeGuessing(g);
  assert.deepEqual(chips(g), [1000, 1020, 980]);
  g = game(3, {});
  E.closeGuessing(g);
  assert.equal(g.result.kind, 'void'); assert.deepEqual(chips(g), [1000, 1000, 1000]);
});

test('Zeitablauf: schieben wenn möglich, sonst passen', () => {
  const g = game(3, { guesses: [1, 2, 3] });
  E.timeoutAct(g); assert.equal(g.players[0].folded, true);
  go(g, 'p2', 'call'); E.timeoutAct(g);
  assert.equal(g.players[2].last, 'check'); assert.equal(g.phase, 'reveal');
});

test('Big Blind mit zu wenig Chips', () => {
  // heads-up: p2 (BB) hat nur 5 Chips, p1 hat 10 gesetzt -> kein Setzen mehr nötig
  let g = game(2, { chips: [1995, 5], guesses: [1, 100] });
  assert.equal(g.phase, 'reveal'); assert.deepEqual(chips(g), [1990, 10]);
  // 3 Spieler: trotzdem gilt der volle Big Blind
  g = game(3, { chips: [1000, 1000, 5], guesses: [1, 2, 3] });
  assert.equal(E.legalActions(g, 'p1').toCall, 20);
});

test('Ausscheiden, Platzierung und Sieger', () => {
  const g = game(3, { chips: [100, 300, 1000], guesses: [1, 2, 100] });
  go(g, 'p1', 'allin'); go(g, 'p2', 'allin'); go(g, 'p3', 'call');
  assert.deepEqual(g.result.eliminated, ['p1', 'p2']);
  assert.equal(E.proceed(g), false);
  assert.deepEqual(g.players.map((p) => p.place), [3, 2, 1]);
  assert.equal(g.phase, 'gameover');
});

test('Überspringen gibt alle Einsätze zurück', () => {
  const g = game(3, { guesses: [1, 2, 3] });
  go(g, 'p1', 'raise', 500); go(g, 'p2', 'allin');
  E.voidHand(g);
  assert.deepEqual(chips(g), [1000, 1000, 1000]);
});

test('Spieler entfernen in jeder Phase', () => {
  let g = game(3, { guesses: [1, 2, 3] });
  E.removePlayer(g, 'p1'); assert.equal(turn(g), 'p2');
  E.removePlayer(g, 'p2'); assert.equal(g.phase, 'reveal');
  assert.equal(E.chipTotal(g), 3000); assert.equal(E.proceed(g), false); assert.equal(g.players[2].place, 1);
  g = game(3, { guesses: [1, null, 3] });
  E.removePlayer(g, 'p2'); assert.equal(g.phase, 'bet'); assert.equal(E.chipTotal(g), 3000);
});

test('Blinds steigen', () => {
  const s = E.cleanSettings({});
  assert.deepEqual([1, 5, 6, 11].map((r) => E.blindsFor(s, r).bb), [20, 20, 30, 40]);
  assert.equal(E.blindsFor({ ...s, blindEvery: 0 }, 99).bb, 20);
});

test('Deutsche Zahleneingabe', () => {
  const cases = { '1.000': 1000, '3,5': 3.5, '1.234.567,89': 1234567.89, '3.5': 3.5, '0.125': 0.125, '1000': 1000, '1.00': 1, '-12': -12,
    '1 000': 1000, '2,5 Mio': 2500000, '7,': 7, ',5': 0.5, '1,000': 1, '10.000,5': 10000.5 };
  for (const [k, v] of Object.entries(cases)) assert.equal(parseGerman(k), v, k);
  for (const k of ['', 'abc', '1,2,3', '1.00.000', '1.0000.0', '-', ',', '1e5', '--3']) assert.equal(parseGerman(k), null, k);
  assert.equal(formatValue(1969, 'Jahr'), '1969'); assert.equal(formatValue(2962, 'm'), '2.962\u00a0m');
});

test('Rebuy: neues Startkapital, Chipsumme, Limit, Platzierung', () => {
  const g = game(3, { chips: [100, 100, 1000], settings: { rebuys: 1 }, guesses: [1, 2, 100] });
  go(g, 'p1', 'allin'); go(g, 'p2', 'allin'); go(g, 'p3', 'call');
  assert.deepEqual(E.undecided(g), ['p1', 'p2']);
  assert.equal(E.rebuy(g, 'p3').ok, false);
  assert.ok(E.rebuy(g, 'p1').ok); assert.equal(E.rebuy(g, 'p1').ok, false);
  assert.equal(E.proceed(g), true);
  const before = E.chipTotal(g);
  E.startHand(g, Q);
  assert.equal(E.chipTotal(g), before + 1000); assert.equal(g.players[0].inHand, true); assert.equal(g.players[1].inHand, false);
  assert.equal(E.rebuy(g, 'p2').ok, false, 'nicht während der Runde');
  E.submitGuess(g, 'p1', 1); E.submitGuess(g, 'p3', 100);
  E.act(g, turn(g), { type: 'allin' }); E.act(g, turn(g), { type: 'call' });
  assert.equal(E.rebuy(g, 'p1').ok, false); E.declineRebuy(g, 'p2');
  assert.deepEqual(E.undecided(g), []); assert.equal(E.proceed(g), false);
  assert.deepEqual(g.players.map((p) => p.place), [2, 3, 1]);
});

test('Rebuy nur in den ersten Runden', () => {
  for (const [round, okay] of [[10, true], [11, false]]) {
    const g = game(2, { chips: [100, 1000], guesses: [1, 100] }); g.round = round;
    while (g.phase === 'bet') E.act(g, turn(g), { type: 'allin' });
    assert.equal(E.rebuy(g, 'p1').ok, okay);
  }
});

test('1000 Bot-Partien mit Rebuys: Chips entstehen nur durch Rebuys', () => {
  let bought = 0;
  for (let seed = 1; seed <= 1000; seed++) {
    const r = rng(seed * 31); const n = 2 + (seed % 9);
    const g = E.createGame({ playerIds: ids(n), settings: { rebuys: 1 + (seed % 2) } });
    const check = () => assert.equal(E.chipTotal(g), n * 1000 + 1000 * g.players.reduce((a, p) => a + p.rebuys, 0));
    for (let h = 0; ; h++) {
      assert.ok(h < 5000);
      E.startHand(g, Q); check();
      if (r() < 0.05) { E.voidHand(g); check(); E.startHand(g, Q, { redo: true }); check(); }
      for (const p of g.players) if (p.inHand && g.phase === 'guess') E.submitGuess(g, p.id, Math.floor(r() * 200));
      E.closeGuessing(g);
      while (g.phase === 'bet') { const x = r(); const la = E.legalActions(g, turn(g)); E.act(g, turn(g), { type: x < 0.2 ? 'allin' : la.canCheck ? 'check' : x < 0.4 ? 'fold' : 'call' }); check(); }
      for (const p of g.players) if (r() < 0.7) E.rebuy(g, p.id);
      check();
      if (!E.proceed(g)) break;
    }
    for (const p of g.players) assert.ok(p.rebuys <= g.settings.rebuys);
    bought += g.players.reduce((a, p) => a + p.rebuys, 0);
    assert.deepEqual(g.players.map((p) => p.place).sort((a, b) => a - b), ids(n).map((_, i) => i + 1));
  }
  assert.ok(bought > 500);
});

// ---------- Bot-Partien ----------
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
function playOut(n, seed, mode, removals = false) {
  const r = rng(seed);
  const g = E.createGame({ playerIds: ids(n), settings: { mode }, dealerIndex: Math.floor(r() * n) });
  const total = n * 1000;
  const check = () => {
    assert.equal(E.chipTotal(g), total);
    for (const p of g.players) assert.ok(p.chips >= 0 && Number.isInteger(p.chips));
  };
  let hands = 0;
  while (true) {
    assert.ok(++hands < 5000, 'Partie endet nicht');
    E.startHand(g, { ...Q, answer: 1 + Math.floor(r() * 500) }); check();
    for (const p of g.players) if (p.inHand && g.phase === 'guess' && r() > 0.03) E.submitGuess(g, p.id, Math.floor(r() * 500));
    E.closeGuessing(g); check();
    let steps = 0;
    while (g.phase === 'bet') {
      assert.ok(++steps < 2000, 'Setzrunde endet nicht');
      const id = turn(g);
      const la = E.legalActions(g, id);
      assert.ok(la, 'Spieler am Zug hat Aktionen');
      if (removals && r() < 0.003) { E.removePlayer(g, ids(n)[Math.floor(r() * n)]); check(); continue; }
      const x = r();
      let res;
      if (x < 0.05) res = E.act(g, id, { type: 'allin' });
      else if (x < 0.25 && la.canRaise) res = E.act(g, id, { type: 'raise', amount: la.minTo + Math.floor(r() ** 3 * (la.maxTo - la.minTo + 1)) });
      else if (x < 0.4 && !la.canCheck) res = E.act(g, id, { type: 'fold' });
      else res = E.act(g, id, { type: la.canCheck ? 'check' : 'call' });
      assert.ok(res.ok, res.error); check();
    }
    const paid = Object.values(g.result.won).concat(Object.values(g.result.refunds)).reduce((a, b) => a + b, 0);
    assert.equal(paid, g.result.pot);
    if (!E.proceed(g)) break;
  }
  const places = g.players.map((p) => p.place).sort((a, b) => a - b);
  assert.deepEqual(places, places.map((_, i) => i + 1));
  if (!removals) assert.equal(g.players.find((p) => p.place === 1).chips, total);
}
for (const n of [2, 3, 10]) for (const mode of ['schnell', 'klassisch']) {
  test(`300 Bot-Partien, ${n} Spieler, ${mode}: Chipsumme konstant`, () => {
    for (let s = 1; s <= 300; s++) playOut(n, s * 7919, mode, false);
    if (n > 2) for (let s = 1; s <= 100; s++) playOut(n, s * 104729, mode, true);
  });
}
