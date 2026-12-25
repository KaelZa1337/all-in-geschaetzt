import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';
import { parseGerman, formatValue } from '../js/numbers.js';
import { revealPlan } from '../js/timing.js';

const Q = { text: 'Test?', answer: 100, unit: 'm', category: 'X', hints: ['h1', 'h2'], explanation: 'e' };
const ids = (n) => Array.from({ length: n }, (_, i) => 'p' + (i + 1));
const chips = (g) => g.players.map((p) => p.chips);
const boss = (g) => g.players[g.boss]?.id;

/** boss = Index des ersten Bosses. guesses: null = nicht geschätzt. */
function game(n, { chips: c, settings, guesses, boss: b = 0 } = {}) {
  const g = E.createGame({ playerIds: ids(n), settings: settings || {}, bossIndex: b });
  if (c) c.forEach((x, i) => { g.players[i].chips = x; });
  g.expect = E.chipTotal(g);
  E.startHand(g, Q);
  if (guesses) { guess(g, guesses); }
  return g;
}
function guess(g, list) { list.forEach((v, i) => { if (v !== null && g.phase === 'guess') assert.ok(E.submitGuess(g, 'p' + (i + 1), v).ok); }); E.closeGuessing(g); }
function go(g, id, type, amount) {
  const r = E.act(g, id, { type, amount });
  assert.ok(r.ok, r.error); if (g.expect) assert.equal(E.chipTotal(g), g.expect, 'Chipsumme');
}
const no = (g, id, type, amount) => assert.equal(E.act(g, id, { type, amount }).ok, false, `${id} ${type} ${amount}`);

test('Grundeinsatz zahlen alle, Boss erhöht, alle anderen antworten gleichzeitig', () => {
  const g = game(4, { guesses: [90, 80, 100, 10] });
  assert.equal(g.phase, 'boss'); assert.equal(boss(g), 'p1'); assert.equal(E.potOf(g), 200);
  assert.deepEqual(E.legalActions(g, 'p1').raises.map((r) => r.amount), [100, 150, 200, 250]);
  assert.equal(E.legalActions(g, 'p2'), null);
  go(g, 'p1', 'raise', 150);
  assert.equal(g.phase, 'call'); assert.deepEqual(E.waitingFor(g), ['p2', 'p3', 'p4']);
  go(g, 'p4', 'fold'); go(g, 'p2', 'call'); // beliebige Reihenfolge
  assert.equal(g.phase, 'call');
  go(g, 'p3', 'call');
  assert.equal(g.phase, 'reveal'); assert.equal(g.result.pot, 650);
  assert.deepEqual(chips(g), [800, 800, 1450, 950]);
});

test('Nur feste Beträge, kein All-in, niemand außer dem Boss erhöht', () => {
  const g = game(3, { guesses: [1, 2, 3] });
  for (const a of [0, 1, 50, 99, 100.5, 125, 251, 300, 950, -100, NaN, '100', undefined]) no(g, 'p1', 'raise', a);
  for (const t of ['allin', 'call', 'fold', '__proto__', undefined]) no(g, 'p1', t);
  no(g, 'p2', 'raise', 100); no(g, 'p2', 'call');
  go(g, 'p1', 'raise', 100);
  no(g, 'p2', 'raise', 100); no(g, 'p2', 'allin'); no(g, 'p2', 'check'); no(g, 'p1', 'raise', 100); no(g, 'p1', 'call');
  go(g, 'p2', 'call'); no(g, 'p2', 'fold'); // eine Entscheidung steht
});

test('Boss erhöht nicht oder Zeit läuft ab: direkt zur Auflösung', () => {
  let g = game(3, { guesses: [1, 100, 3] }); go(g, 'p1', 'check');
  assert.equal(g.result.kind, 'showdown'); assert.deepEqual(chips(g), [950, 1100, 950]);
  g = game(3, { guesses: [1, 100, 3] }); E.timeoutAct(g);
  assert.equal(g.phase, 'reveal'); assert.deepEqual(chips(g), [950, 1100, 950]);
});

test('Antwortzeit läuft ab: Wer nichts sagt, passt', () => {
  const g = game(3, { guesses: [90, 100, 100] }); go(g, 'p1', 'raise', 100); go(g, 'p2', 'call'); E.timeoutAct(g);
  assert.equal(g.players[2].folded, true); assert.deepEqual(chips(g), [850, 1200, 950]);
});

test('Alle anderen passen: Boss gewinnt sofort, danach liegen alle Schätzungen offen', () => {
  const g = game(3, { guesses: [777, 100, 101] });
  go(g, 'p1', 'raise', 250); go(g, 'p2', 'fold'); go(g, 'p3', 'fold');
  assert.equal(g.result.kind, 'fold'); assert.deepEqual(chips(g), [1100, 950, 950]);
  assert.deepEqual(g.result.refunds, { p1: 250 }); assert.equal(g.result.pots[0].amount, 150);
  assert.deepEqual(E.viewFor(g, 'p2').result.all, { p1: 777, p2: 100, p3: 101 });
});

test('Alle passen, aber einer ist schon mit dem Grundeinsatz ganz drin: normale Auflösung', () => {
  const g = game(3, { chips: [1000, 50, 1000], guesses: [1, 100, 90] });
  go(g, 'p1', 'raise', 200); assert.deepEqual(E.waitingFor(g), ['p3']); go(g, 'p3', 'fold');
  assert.equal(g.result.kind, 'showdown'); assert.deepEqual(chips(g), [950, 150, 950]);
});

test('Boss wandert im Uhrzeigersinn und überspringt, wer nicht kann', () => {
  const g = game(5, { boss: 3, guesses: [1, 2, 3, 4, 5] });
  const next = (list = [1, 2, 3, 4, 5]) => { if (g.phase === 'boss') E.timeoutAct(g); assert.ok(E.proceed(g)); E.startHand(g, Q); if (list) guess(g, list); return boss(g); };
  assert.equal(boss(g), 'p4'); assert.equal(next(), 'p5'); assert.equal(next(), 'p1');
  assert.equal(next([1, null, 3, 4, 5]), 'p3', 'nicht geschätzt');
  E.setOffline(g, 'p4', true); assert.equal(next(), 'p5', 'offline');
  E.setOffline(g, 'p4', false); g.players[0].chips = 0; E.timeoutAct(g); g.players[0].chips = 50;
  E.proceed(g); g.players[0].out = false; E.startHand(g, Q); guess(g, [1, 2, 3, 4, 5]);
  assert.equal(boss(g), 'p2', 'keine Chips nach dem Grundeinsatz');
  E.voidHand(g); E.startHand(g, Q, { redo: true }); guess(g, [1, 2, 3, 4, 5]);
  assert.equal(boss(g), 'p2', 'übersprungene Frage kostet niemanden die Boss-Rolle');
});

test('Kein möglicher Boss, zu armer Boss oder niemand zum Antworten: direkt zur Auflösung', () => {
  let g = game(3, { chips: [50, 40, 30], guesses: [1, 2, 3] });
  assert.equal(g.phase, 'reveal'); assert.equal(g.boss, -1); assert.equal(E.chipTotal(g), 120);
  g = game(3, { chips: [149, 1000, 1000], guesses: [1, 2, 3] });
  assert.equal(g.phase, 'reveal'); assert.equal(boss(g), 'p1');
  g = game(2, { chips: [1000, 50], guesses: [1, 2] }); assert.equal(g.phase, 'reveal');
  g = game(2, { guesses: [1, 2] }); for (const p of g.players) p.offline = true;
  E.voidHand(g); E.startHand(g, Q, { redo: true }); guess(g, [1, 2]); assert.equal(g.boss, -1); assert.equal(g.phase, 'reveal');
});

test('Unbezahlbare Beträge sind gesperrt', () => {
  const g = game(2, { chips: [230, 1000], guesses: [1, 2] }); // 180 nach dem Grundeinsatz
  assert.deepEqual(E.legalActions(g, 'p1').raises.map((r) => r.ok), [true, true, false, false]);
  no(g, 'p1', 'raise', 200); go(g, 'p1', 'raise', 150);
});

test('Side Pot: Mitgehen mit dem Rest', () => {
  // p2 hat nach dem Grundeinsatz noch 70 und schätzt am besten, p3 am zweitbesten
  const g = game(3, { chips: [1000, 120, 1000], guesses: [10, 100, 90] });
  go(g, 'p1', 'raise', 200);
  assert.equal(E.legalActions(g, 'p2').toCall, 70); assert.equal(E.legalActions(g, 'p3').toCall, 200);
  go(g, 'p2', 'call'); go(g, 'p3', 'call');
  assert.deepEqual(g.result.pots.map((p) => [p.amount, p.winners]), [[360, ['p2']], [260, ['p3']]]);
  assert.deepEqual(chips(g), [750, 360, 1010]);
});

test('Mehrere Side Pots, auch wenn es nicht für den Grundeinsatz reicht', () => {
  // Einsätze: p1 250, p2 20 (statt 50), p3 100, p4 250
  const g = game(4, { chips: [1000, 20, 100, 1000], guesses: [50, 100, 95, 60] });
  go(g, 'p1', 'raise', 200); go(g, 'p3', 'call'); go(g, 'p4', 'call');
  assert.deepEqual(g.result.pots.map((p) => [p.amount, p.winners]), [[80, ['p2']], [240, ['p3']], [300, ['p4']]]);
  assert.deepEqual(chips(g), [750, 80, 240, 1050]);
});

test('Nicht gedeckte Erhöhung geht zurück', () => {
  const g = game(2, { chips: [1000, 120], guesses: [1, 100] }); go(g, 'p1', 'raise', 250); go(g, 'p2', 'call');
  assert.deepEqual(g.result.refunds, { p1: 180 }); assert.deepEqual(chips(g), [880, 240]);
});

test('Side Pot: gepasste Einsätze bleiben im Pot', () => {
  const { pots, refunds } = E.buildPots([
    { id: 'a', total: 50, folded: false }, { id: 'b', total: 200, folded: true },
    { id: 'c', total: 200, folded: false }, { id: 'd', total: 500, folded: false },
  ]);
  assert.deepEqual(pots, [{ amount: 200, eligible: ['a', 'c', 'd'] }, { amount: 450, eligible: ['c', 'd'] }]);
  assert.deepEqual(refunds, { d: 300 });
});

test('Gleichstand teilt den Pot, Rest-Chip an den Ersten links vom Boss', () => {
  let g = game(3, { settings: { ante: 25 }, guesses: [90, 110, 5] }); go(g, 'p1', 'check');
  assert.deepEqual(g.result.pots[0].winners, ['p2', 'p1']); assert.deepEqual(chips(g), [1012, 1013, 975]);
  g = E.createGame({ playerIds: ids(2) }); E.startHand(g, { ...Q, answer: 3.2 }); E.submitGuess(g, 'p1', 3.1); E.submitGuess(g, 'p2', 3.3); E.timeoutAct(g);
  assert.equal(g.result.pots[0].winners.length, 2, 'auch bei Kommazahlen');
});

test('Ohne Schätzung gepasst; niemand schätzt: Einsätze zurück', () => {
  let g = game(3, { guesses: [50, null, 60] });
  assert.equal(g.players[1].folded, true); assert.equal(g.phase, 'boss');
  g = game(3, { guesses: [null, 5, null] });
  assert.equal(g.result.kind, 'fold'); assert.deepEqual(chips(g), [950, 1100, 950]);
  g = game(3, { chips: [1000, 20, 1000], guesses: [null, 5, null] });
  assert.deepEqual(chips(g), [980, 60, 980], 'gewinnt von jedem nur so viel wie selbst gesetzt');
  g = game(3, { guesses: [null, null, null] });
  assert.equal(g.result.kind, 'void'); assert.deepEqual(chips(g), [1000, 1000, 1000]);
});

test('Keine Geheimnisse in der Sicht vor dem Aufdecken', () => {
  const g = E.createGame({ playerIds: ids(4) });
  E.startHand(g, { ...Q, answer: 424242, hints: ['geheim1', 'geheim2'], explanation: 'verraten' });
  const check = () => {
    const s = JSON.stringify(E.viewFor(g, 'p2'));
    for (const x of ['424242', '31337', 'geheim', 'verraten']) assert.ok(!s.includes(x), x);
    assert.ok(s.includes('5551'));
  };
  E.submitGuess(g, 'p1', 31337); E.submitGuess(g, 'p2', 5551); check();
  E.submitGuess(g, 'p3', 1); E.submitGuess(g, 'p4', 2); check(); go(g, 'p1', 'raise', 100); check();
  const before = E.viewFor(g, 'p2').players[2];
  E.act(g, 'p3', { type: 'fold' }); check();
  assert.deepEqual(E.viewFor(g, 'p2').players[2], { ...before, decided: true }, 'nur dass, nicht wie entschieden wurde');
  assert.equal(E.viewFor(g, 'p3').myChoice, 'fold');
});

test('Grundeinsatz und Einstellungen', () => {
  const s = E.cleanSettings({});
  assert.deepEqual(s, { startChips: 1000, ante: 50, doubleAnte: false, questions: 15, rebuys: 1, rebuyRounds: 10 });
  assert.deepEqual([1, 5, 6, 11].map((r) => E.anteFor(s, r)), [50, 50, 50, 50]);
  assert.deepEqual([1, 5, 6, 11].map((r) => E.anteFor({ ...s, doubleAnte: true }, r)), [50, 50, 100, 200]);
  assert.equal(E.cleanSettings({ ante: 60 }).ante, 50); assert.equal(E.cleanSettings({ ante: '100' }).ante, 100);
  assert.equal(E.cleanSettings({ questions: '0' }).questions, 0); assert.equal(E.cleanSettings({ questions: 7 }).questions, 15);
});

test('Nach der letzten Frage gewinnt, wer die meisten Chips hat', () => {
  const g = game(3, { settings: { questions: 10 }, guesses: [1, 100, 3] });
  for (let i = 1; ; i++) { E.timeoutAct(g); if (!E.proceed(g)) { assert.equal(i, 10); break; } E.startHand(g, Q); guess(g, i === 5 ? [100, 1, 1] : [1, 100, 3]); }
  assert.deepEqual(g.players.map((p) => p.place), [2, 1, 3]);
});

test('Ausscheiden und Platzierung', () => {
  const g = game(3, { chips: [150, 100, 1000], settings: { questions: 0, rebuys: 0 }, boss: 2, guesses: [1, 2, 100] });
  go(g, 'p3', 'raise', 250); go(g, 'p1', 'call'); go(g, 'p2', 'call');
  assert.deepEqual(g.result.eliminated, ['p2', 'p1']); assert.equal(E.proceed(g), false);
  assert.deepEqual(g.players.map((p) => p.place), [2, 3, 1]); assert.equal(g.phase, 'gameover');
});

test('Überspringen gibt alle Einsätze zurück', () => {
  const g = game(3, { guesses: [1, 2, 3] }); go(g, 'p1', 'raise', 200); go(g, 'p2', 'call');
  E.voidHand(g); assert.deepEqual(chips(g), [1000, 1000, 1000]);
});

test('Spieler entfernen in jeder Phase', () => {
  let g = game(4, { guesses: [1, 2, 100, 4] }); E.removePlayer(g, 'p1'); // Boss geht
  assert.equal(g.phase, 'reveal'); assert.equal(E.chipTotal(g), 4000);
  g = game(4, { guesses: [1, 2, 100, 4] }); go(g, 'p1', 'raise', 200); go(g, 'p3', 'fold'); E.removePlayer(g, 'p1'); // Boss geht nach der Erhöhung
  assert.equal(g.phase, 'reveal'); assert.deepEqual(chips(g), [0, 950, 1150, 950]); assert.equal(g.removedChips, 950);
  g = game(3, { guesses: [1, 2, 100] }); go(g, 'p1', 'raise', 200); go(g, 'p3', 'call'); E.removePlayer(g, 'p2'); // Letzter, auf den gewartet wird
  assert.equal(g.phase, 'reveal'); assert.equal(E.chipTotal(g), 3000);
  g = game(3); E.submitGuess(g, 'p1', 1); E.submitGuess(g, 'p3', 3); E.removePlayer(g, 'p2');
  assert.equal(g.phase, 'boss'); assert.equal(E.chipTotal(g), 3000);
  g = game(2, { guesses: [1, 2] }); E.removePlayer(g, 'p2'); assert.equal(E.proceed(g), false); assert.equal(g.players[0].place, 1);
});

test('Deutsche Zahleneingabe', () => {
  const cases = { '1.000': 1000, '3,5': 3.5, '1.234.567,89': 1234567.89, '3.5': 3.5, '0.125': 0.125, '1000': 1000, '1.00': 1, '-12': -12,
    '1 000': 1000, '2,5 Mio': 2500000, '7,': 7, ',5': 0.5, '1,000': 1, '10.000,5': 10000.5 };
  for (const [k, v] of Object.entries(cases)) assert.equal(parseGerman(k), v, k);
  for (const k of ['', 'abc', '1,2,3', '1.00.000', '1.0000.0', '-', ',', '1e5', '--3']) assert.equal(parseGerman(k), null, k);
  assert.equal(formatValue(1969, 'Jahr'), '1969'); assert.equal(formatValue(2962, 'm'), '2.962\u00a0m');
});

test('Auflösung dauert höchstens 8 Sekunden, die Lösung steht mindestens 4 davon', () => {
  for (let n = 2; n <= 10; n++) { const p = revealPlan({ kind: 'showdown', order: ids(n) }); assert.ok(p.total <= 15000 && p.total - p.answerAt >= 4000); }
  assert.ok(revealPlan({ kind: 'fold' }).total <= 15000);
});

test('Rebuy: neues Startkapital, Chipsumme, Limit, nicht nach der letzten Frage', () => {
  const g = game(3, { chips: [100, 100, 1000], boss: 2, settings: { questions: 0 }, guesses: [1, 2, 100] });
  go(g, 'p3', 'raise', 100); go(g, 'p1', 'call'); go(g, 'p2', 'call');
  assert.deepEqual(E.undecided(g), ['p1', 'p2']); assert.equal(E.rebuy(g, 'p3').ok, false);
  assert.ok(E.rebuy(g, 'p1').ok); assert.equal(E.rebuy(g, 'p1').ok, false); assert.equal(E.proceed(g), true);
  E.startHand(g, Q); assert.equal(E.chipTotal(g), 2200); assert.equal(g.players[0].inHand, true); assert.equal(g.players[1].inHand, false);
  assert.equal(E.rebuy(g, 'p2').ok, false, 'nicht während einer Frage');
  for (const [round, settings, okay] of [[10, {}, true], [11, {}, false], [10, { questions: 10 }, false], [9, { questions: 10 }, true]]) {
    const h = game(2, { chips: [50, 1000], settings }); h.round = round; guess(h, [1, 100]);
    assert.equal(E.rebuy(h, 'p1').ok, okay, `Frage ${round}`);
  }
});

// ---------- Bot-Partien ----------
function rng(a) { return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; }
const seen = { side: 0, many: 0, bossFold: 0, short: 0, tie: 0, noBoss: 0, refund: 0, rebuy: 0, full: 0 };
function playOut(n, seed, removals) {
  const r = rng(seed); const pick = (a) => a[Math.floor(r() * a.length)];
  const settings = { ante: pick(E.ANTES), questions: pick(E.LENGTHS), doubleAnte: r() < 0.3, rebuys: pick([0, 1, 2]), startChips: pick([300, 1000, 1010]) };
  const g = E.createGame({ playerIds: ids(n), settings, bossIndex: Math.floor(r() * n) });
  const check = () => {
    assert.equal(E.chipTotal(g), settings.startChips * (n + g.players.reduce((a, p) => a + p.rebuys, 0)));
    for (const p of g.players) assert.ok(p.chips >= 0 && Number.isInteger(p.chips));
  };
  for (let h = 1; ; h++) {
    assert.ok(h < 20000, 'Partie endet nicht');
    E.startHand(g, { ...Q, answer: 1 + Math.floor(r() * 60) }); check();
    if (r() < 0.03) { E.voidHand(g); check(); E.startHand(g, Q, { redo: true }); check(); }
    for (const p of g.players) p.offline = r() < 0.03;
    for (const p of g.players) if (p.inHand && g.phase === 'guess' && r() > 0.05) E.submitGuess(g, p.id, Math.floor(r() * 60));
    E.closeGuessing(g); check();
    const start = Object.fromEntries(g.players.map((p) => [p.id, p.startChips]));
    if (g.phase === 'boss') {
      const b = g.players[g.boss]; assert.ok(!b.offline && b.guess !== null && b.chips >= 100);
      if (removals && r() < 0.03) E.removePlayer(g, pick(ids(n)));
      if (g.phase !== 'boss') { /* Boss ist gegangen */ } else if (r() < 0.05) E.timeoutAct(g);
      else { const a = r() < 0.3 ? null : pick(E.legalActions(g, b.id).raises.filter((x) => x.ok)).amount; assert.ok(E.act(g, b.id, a ? { type: 'raise', amount: a } : { type: 'check' }).ok); }
      check();
    }
    let steps = 0; const foldy = r();
    while (g.phase === 'call') {
      assert.ok(++steps < 50);
      if (removals && r() < 0.02) { E.removePlayer(g, pick(ids(n))); check(); continue; }
      if (r() < 0.03) { E.timeoutAct(g); check(); continue; }
      const id = pick(E.waitingFor(g)); if (E.legalActions(g, id).toCall < g.raise) seen.short++;
      assert.ok(E.act(g, id, { type: r() < foldy ? 'fold' : 'call' }).ok); check();
    }
    assert.equal(g.phase, 'reveal');
    const x = g.result; const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    assert.equal(sum(x.won) + sum(x.refunds), x.pot);
    // Niemand gewinnt mehr als seinen eigenen Einsatz von jedem Beteiligten.
    for (const id in x.won) { const p = g.players.find((q) => q.id === id); assert.ok(x.won[id] <= (p.total - (x.refunds[id] || 0)) * n, 'Side-Pot-Grenze'); assert.ok(p.total <= start[id]); }
    if (x.pots.length > 1) seen.side++; if (x.pots.length > 2) seen.many++; if (x.kind === 'fold' && g.raise) seen.bossFold++;
    if (x.pots.some((p) => p.winners.length > 1)) seen.tie++; if (g.boss < 0) seen.noBoss++; if (sum(x.refunds)) seen.refund++;
    for (const p of g.players) if (r() < 0.6 && E.rebuy(g, p.id).ok) seen.rebuy++;
    check();
    if (!E.proceed(g)) { if (settings.questions && g.round === settings.questions) seen.full++; assert.ok(!settings.questions || g.round <= settings.questions); break; }
  }
  const rest = g.players.filter((p) => !p.out); const top = Math.max(...rest.map((p) => p.chips));
  for (const p of rest) assert.equal(p.place === 1, p.chips === top);
}
for (const n of [2, 5, 10]) test(`Ganze Bot-Partien mit ${n} Spielern: Chipsumme konstant außer Rebuys`, () => {
  for (let s = 1; s <= 500; s++) playOut(n, s * 7919, false);
  if (n > 2) for (let s = 1; s <= 200; s++) playOut(n, s * 104729, true);
});
test('Die Bot-Partien haben alle Sonderfälle wirklich erreicht', () => { console.log(seen); for (const k in seen) assert.ok(seen[k] > 50, `${k}: ${seen[k]}`); });
