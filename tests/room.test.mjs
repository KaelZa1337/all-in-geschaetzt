import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Room, MAX_PLAYERS } from '../js/room.js';
import { chipTotal } from '../js/engine.js';

const raw = JSON.parse(readFileSync(new URL('../questions.json', import.meta.url)));
const questions = raw.map(({ question, ...q }) => ({ text: question, ...q }));

test('Fragenkatalog ist vollständig', () => {
  assert.ok(raw.length >= 2200);
  assert.equal(new Set(raw.map((q) => q.question)).size, raw.length);
  for (const q of raw) {
    assert.ok(Number.isFinite(q.answer) && q.answer > 0, q.question); assert.ok(q.question.length <= 160 && q.unit.length <= 16, q.question);
    for (const k of ['question', 'unit', 'category']) assert.ok(q[k], q.question);
  }
});

test('Ziehung mischt Kategorien und wiederholt nichts', () => {
  const { room } = setup(2); const got = [];
  for (let i = 0; i < 1500; i++) got.push(room.drawQuestion());
  assert.equal(new Set(got.map((q) => q.text)).size, 1500);
  const start = got.slice(0, 400); const years = start.filter((q) => q.unit === 'Jahr').length;
  assert.ok(years > 90 && years < 200, `${years} Jahreszahlen`);
  for (let i = 1; i < 400; i++) assert.notEqual(start[i].category, start[i - 1].category);
  while (room.drawQuestion()) got.push(1);
  assert.equal(got.length, raw.length);
});

function setup(n, settings) {
  const clock = { t: 1e6 };
  let seed = 42; const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const room = new Room({ code: 'TEST', questions, rng, now: () => clock.t });
  const conns = [];
  const add = (i, extra = {}) => { const c = { isHost: i === 0, inbox: [], send(m) { this.inbox.push(m); if (m.t === 'view') this.view = m.v; }, close() {} }; room.receive(c, { t: 'join', token: 'token-number-' + i, name: 'S' + i, avatar: '🦊', ...extra }); return c; };
  for (let i = 0; i < n; i++) conns.push(add(i));
  if (settings) room.setSettings(settings);
  const run = (ms) => { for (let i = 0; i < ms / 250; i++) { clock.t += 250; room.tick(); } };
  return { room, conns, add, run, clock, rng };
}

for (const n of [2, 5, 10]) for (const questions of [15, 0]) test(`Ganze Partie über Nachrichten mit ${n} Bots, ${questions || 'unbegrenzt viele'} Fragen`, () => {
  const { room, conns, run, rng, clock } = setup(n, { questions });
  assert.ok(room.start().ok);
  let guard = 0; const start = clock.t;
  while (room.running()) {
    assert.ok(++guard < 20000);
    const g = room.game;
    assert.equal(chipTotal(g), 1000 * (n + g.players.reduce((a, p) => a + p.rebuys, 0)));
    for (const c of conns) if (g.phase !== 'reveal' && c.view.game.question) assert.equal(c.view.game.question.answer, undefined);
    if (g.phase === 'guess') { const h = g.hand; for (const c of conns) room.receive(c, { t: 'guess', hand: h, value: Math.round(rng() * 1000) }); assert.notEqual(g.phase, 'guess', 'sofort weiter'); }
    else if (g.phase === 'boss') {
      const c = conns.find((x) => x.view.game.legal); const seq = g.turnSeq;
      room.receive(conns.find((x) => x !== c), { t: 'act', turnSeq: seq, type: 'raise', amount: 100 }); // Mogelversuch
      assert.equal(g.phase, 'boss');
      room.receive(c, { t: 'act', turnSeq: seq, type: 'raise', amount: 1000 }); assert.equal(g.phase, 'boss');
      room.receive(c, rng() < 0.3 ? { t: 'act', turnSeq: seq, type: 'check' } : { t: 'act', turnSeq: seq, type: 'raise', amount: 100 });
      assert.notEqual(g.phase, 'boss', 'sofort weiter');
    } else if (g.phase === 'call') {
      const seq = g.turnSeq;
      for (const c of conns.filter((x) => x.view.game.legal)) room.receive(c, { t: 'act', turnSeq: seq, type: rng() < 0.4 ? 'fold' : 'call' });
      assert.notEqual(g.phase, 'call', 'sofort weiter');
    } else { for (const c of conns) if (c.view.game.players.find((p) => p.id === c.view.you).rebuysLeft) room.receive(c, { t: rng() < 0.5 ? 'rebuy' : 'norebuy' }); run(1000); }
  }
  assert.equal(new Set(room.used).size, room.used.length);
  if (questions) assert.ok(room.game.round <= questions);
  assert.ok((clock.t - start) / room.game.round <= 16000, 'ohne Bedenkzeit höchstens 15 s je Frage (plus Takt)');
});

test('Wiederkommen, Speichern, Uhr steht bei Host-Pause', () => {
  const { room, conns, add, run, clock } = setup(3);
  room.start(); room.receive(conns[1], { t: 'guess', hand: 1, value: 77 });
  room.disconnect(conns[1]);
  const back = add(1, { resume: true });
  assert.equal(back.view.game.myGuess, 77); assert.equal(room.members.length, 3);
  run(1000); const left = room.remaining;
  const r2 = Room.restore(JSON.parse(JSON.stringify(room.snapshot())), { questions, now: () => clock.t });
  clock.t += 600000; r2.tick();
  assert.equal(r2.remaining, left); assert.ok(r2.hold > 0);
  clock.t += 250; r2.tick(); assert.equal(r2.remaining, left);
  const c = { inbox: [], send(m) { if (m.t === 'view') this.view = m.v; } };
  r2.receive(c, { t: 'join', token: 'token-number-1', name: 'x', resume: true });
  assert.equal(c.view.game.myGuess, 77); assert.equal(r2.members[1].name, 'S1');
});

test('Zeitablauf, Pause, Überspringen, Entfernen, voller Raum', () => {
  const { room, conns, add, run } = setup(3);
  room.start();
  room.setPaused(true); run(100000); assert.equal(room.game.phase, 'guess');
  room.setPaused(false);
  room.receive(conns[0], { t: 'guess', hand: 1, value: 1 }); room.receive(conns[1], { t: 'guess', hand: 1, value: 2 });
  run(19500); assert.equal(room.game.phase, 'guess'); run(750); assert.equal(room.game.phase, 'boss'); assert.equal(room.game.players[2].folded, true);
  const q = room.game.question.text;
  assert.ok(room.skipQuestion()); assert.notEqual(room.game.question.text, q); assert.equal(room.game.round, 1);
  room.remove('p3'); assert.equal(chipTotal(room.game), 3000);
  assert.deepEqual(conns[2].inbox.filter((m) => m.t === 'denied').map((m) => m.reason), ['kicked']);
  assert.equal(add(2).inbox[0].reason, 'kicked');
  for (let i = 10; room.members.length < MAX_PLAYERS; i++) add(i);
  assert.equal(add(99).inbox[0].reason, 'full');
});

test('Wer offline ist, hält nicht lange auf und wird nicht Boss', () => {
  const { room, conns, run } = setup(5);
  room.start(); const next = () => { const g = room.game; const n = g.players.length; return g.players[(g.lastBoss + 1 + n) % n].id; };
  const id = next(); const gone = conns.find((c) => c.view.you === id);
  for (const c of conns) if (c !== gone) room.receive(c, { t: 'guess', hand: 1, value: 1 });
  room.disconnect(gone); run(5000); assert.equal(room.game.phase, 'guess'); // kurz neu laden ist erlaubt
  run(1500); assert.equal(room.game.phase, 'boss'); assert.notEqual(room.viewFor('p1').game.bossId, id);
});

test('Hat jemand geschätzt und ist dann offline, wird er übersprungen', () => {
  const { room, conns } = setup(5); room.start(); const g = room.game; const id = g.players[(g.lastBoss + 6) % 5].id;
  const c = conns.find((x) => x.view.you === id); room.receive(c, { t: 'guess', hand: 1, value: 5 }); room.disconnect(c);
  for (const x of conns) if (x !== c) room.receive(x, { t: 'guess', hand: 1, value: 1 });
  assert.equal(g.phase, 'boss'); assert.notEqual(g.players[g.boss].id, id); assert.equal(g.players.find((p) => p.id === id).folded, false);
});

test('Kaputte Nachrichten richten nichts an', () => {
  const { room, conns } = setup(2); room.start();
  for (const m of [null, 5, 'x', {}, { t: 'guess', hand: 1 }, { t: 'guess', hand: 1, value: 'abc' }, { t: 'guess', hand: 1, value: Infinity }, { t: 'act', turnSeq: 1, type: '__proto__' }, { t: 'join' }]) room.receive(conns[1], m);
  assert.equal(room.game.phase, 'guess'); assert.equal(room.game.players[1].guess, null);
});

test('Boss hat 10 Sekunden, die anderen 8, Auflösung 15', () => {
  const { room, conns, run } = setup(3); room.start(); const g = room.game;
  const guess = () => { const h = g.hand; for (const c of conns) room.receive(c, { t: 'guess', hand: h, value: 5 + conns.indexOf(c) }); };
  guess(); run(9750); assert.equal(g.phase, 'boss'); run(250); assert.equal(g.phase, 'reveal'); assert.equal(g.raise, 0);
  run(14750); assert.equal(g.phase, 'reveal'); run(250); assert.equal(g.phase, 'guess'); assert.equal(g.round, 2);
  guess(); room.receive(conns.find((c) => c.view.game.legal), { t: 'act', turnSeq: g.turnSeq, type: 'raise', amount: 100 });
  run(7750); assert.equal(g.phase, 'call'); run(250); assert.equal(g.phase, 'reveal'); assert.equal(g.result.kind, 'fold');
});

test('Host-Wechsel mitten in der Antwortrunde: Einsätze zurück, Boss-Reihenfolge bleibt', () => {
  const { room, conns, clock } = setup(4); room.start(); const g = room.game;
  for (const c of conns) room.receive(c, { t: 'guess', hand: 1, value: 4711 });
  const boss = g.players[g.boss].id; room.receive(conns.find((c) => c.view.you === boss), { t: 'act', turnSeq: g.turnSeq, type: 'raise', amount: 200 });
  room.receive(conns.find((c) => c.view.game.legal), { t: 'act', turnSeq: g.turnSeq, type: 'call' });
  const b = room.backup(); const s = JSON.stringify(b); assert.ok(!s.includes('4711') && !s.includes('"choice":"call"') && !s.includes('"answer"'));
  const r = Room.takeOver(b, 'p2', { code: 'TEST2', questions, hostGone: true, now: () => clock.t });
  assert.equal(r.game.phase, 'guess'); assert.equal(r.game.round, 1); assert.equal(chipTotal(r.game), 4000);
  assert.deepEqual(r.game.players.map((p) => p.chips), [950, 950, 950, 950]); assert.equal(r.game.lastBoss, g.lastBoss);
});

test('Sicherung enthält nichts Geheimes, der Nachfolger spielt weiter', () => {
  const { room, conns, clock } = setup(3); room.addQuestion({ text: 'Eigene?', answer: 987654, unit: 'x', category: 'c', hints: ['a', 'b'], explanation: '' });
  room.start(); room.receive(conns[1], { t: 'guess', hand: 1, value: 31337 });
  const answer = room.game.question.answer;
  const { b, you } = conns[2].inbox.filter((m) => m.t === 'backup').at(-1);
  const s = JSON.stringify(b); assert.ok(!s.includes('31337') && !s.includes('987654') && !s.includes('"answer"'), String(answer)); assert.ok(s.length < 15000);
  assert.equal(b.game.players.reduce((n, p) => n + p.chips, 0), 3000);
  const r = Room.takeOver(b, you, { code: 'TEST2', questions, now: () => clock.t });
  const mk = (i) => { const c = { isHost: i === 2, inbox: [], send(m) { if (m.t === 'view') this.view = m.v; }, close() {} }; r.receive(c, { t: 'join', token: 'token-number-' + i, resume: true, name: 'x' }); return c; };
  const me = mk(2); for (let i = 0; i < 200; i++) { clock.t += 250; r.tick(); }
  assert.equal(me.view.hold, true); assert.equal(r.game.phase, 'guess');
  const other = mk(1); assert.equal(other.view.hold, false); assert.equal(other.view.hostId, you); assert.equal(r.game.round, 1); assert.equal(chipTotal(r.game), 3000);
  const back = mk(0); assert.equal(back.view.you, 'p1'); assert.equal(r.members.length, 3);
});

test('Host verlässt den Raum mitten in der Antwortrunde: Einsätze zurück, Partie geht weiter', () => {
  const { room, conns, clock } = setup(4); room.start(); const g = room.game;
  for (const c of conns) room.receive(c, { t: 'guess', hand: 1, value: 4711 });
  room.receive(conns.find((c) => c.view.game.legal), { t: 'act', turnSeq: g.turnSeq, type: 'raise', amount: 200 });
  const b = room.resign(); assert.ok(!JSON.stringify(b).includes('4711') && !JSON.stringify(b).includes('"answer"'));
  const r = Room.takeOver(b, 'p2', { code: 'TEST2', questions, hostGone: true, now: () => clock.t });
  assert.equal(r.game.phase, 'guess'); assert.equal(r.game.round, 1); assert.deepEqual(r.game.players.map((p) => p.chips), [0, 950, 950, 950]); assert.equal(chipTotal(r.game), 4000);
  const two = setup(2); two.room.start(); assert.equal(two.room.resign().game.phase, 'gameover');
});

test('Letzter Rebuy hält das Partie-Ende auf', () => {
  const { room, conns, run } = setup(2, { rebuys: 1, startChips: 100, ante: 100 }); room.start();
  const play = () => { const g = room.game; const a = g.question.answer; const h = g.hand; room.receive(conns[0], { t: 'guess', hand: h, value: a }); room.receive(conns[1], { t: 'guess', hand: h, value: a + 5 }); };
  play(); assert.equal(room.game.phase, 'reveal'); room.next(); assert.equal(room.game.rebuyWait, true); run(14000); assert.equal(room.game.phase, 'reveal');
  room.receive(conns[1], { t: 'rebuy' }); assert.equal(room.game.phase, 'guess'); assert.equal(chipTotal(room.game), 300);
  play(); if (room.game.phase === 'boss') run(10000); room.next(); assert.equal(room.running(), false); assert.equal(room.game.players[0].place, 1);
});

test('Nie zwei Hosts: Nachfolger braucht Mehrheit, Host ohne Mehrheit hält an', () => {
  const { room, conns, run, clock } = setup(5); room.start();
  const { b, you } = conns[3].inbox.filter((m) => m.t === 'backup').at(-1);
  const r = Room.takeOver(b, you, { code: 'TEST2', questions, now: () => clock.t });
  const mk = (i) => r.receive({ isHost: i === 3, send() {}, close() {} }, { t: 'join', token: 'token-number-' + i, resume: true, name: 'x' });
  mk(3); mk(4); assert.equal(r.claim, true); // 2 von 5
  room.disconnect(conns[3]); room.disconnect(conns[4]); assert.equal(room.hold, 0); // alter Host hat noch 3 von 5
  mk(2); assert.equal(r.claim, false); // 3 von 5: übernimmt
  room.disconnect(conns[2]); assert.ok(room.hold > 0); // alter Host steht im selben Moment
  const left = room.remaining; run(5000); assert.equal(room.remaining, left);
});

test('Host ist nachweislich weg: ein Mitspieler genügt', () => {
  const { conns, room, clock } = setup(5); room.start();
  const { b, you } = conns[3].inbox.filter((m) => m.t === 'backup').at(-1);
  const r = Room.takeOver(b, you, { code: 'TEST2', questions, hostGone: true, now: () => clock.t });
  const mk = (i) => r.receive({ isHost: i === 3, send() {}, close() {} }, { t: 'join', token: 'token-number-' + i, resume: true, name: 'x' });
  mk(3); assert.equal(r.claim, true); mk(4); assert.equal(r.claim, false);
});
