import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Room, MAX_PLAYERS } from '../js/room.js';
import { chipTotal } from '../js/engine.js';

const raw = JSON.parse(readFileSync(new URL('../questions.json', import.meta.url)));
const questions = raw.map(({ question, ...q }) => ({ text: question, ...q }));

test('Fragenkatalog ist vollständig', () => {
  assert.ok(raw.length >= 150);
  assert.equal(new Set(raw.map((q) => q.question)).size, raw.length);
  for (const q of raw) {
    assert.equal(typeof q.answer, 'number'); assert.equal(q.hints.length, 2);
    for (const k of ['question', 'unit', 'category', 'explanation']) assert.ok(q[k], q.question);
  }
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

for (const n of [2, 3, 10]) test(`Ganze Partie über Nachrichten mit ${n} Bots`, () => {
  const { room, conns, run, rng } = setup(n, { mode: n === 3 ? 'klassisch' : 'schnell' });
  assert.ok(room.start().ok);
  let guard = 0;
  while (room.running()) {
    assert.ok(++guard < 20000);
    assert.equal(chipTotal(room.game), n * 1000);
    const g = room.game;
    for (const c of conns) if (g.phase !== 'reveal' && c.view.game.question) assert.equal(c.view.game.question.answer, undefined);
    if (g.phase === 'guess') { for (const c of conns) room.receive(c, { t: 'guess', hand: g.hand, value: Math.round(rng() * 1000) }); }
    else if (g.phase === 'bet') {
      const c = conns.find((x) => x.view.game.legal); const la = c.view.game.legal; const seq = g.turnSeq; const r = rng();
      room.receive(conns.find((x) => x !== c), { t: 'act', turnSeq: seq, type: 'allin' }); // Mogelversuch
      assert.equal(g.turnSeq, seq);
      room.receive(c, { t: 'act', turnSeq: seq, type: r < 0.1 ? 'allin' : la.canCheck ? 'check' : r < 0.4 ? 'fold' : 'call' });
      room.receive(c, { t: 'act', turnSeq: seq, type: 'fold' }); // Doppeltipp zählt nicht
    } else run(1000);
  }
  assert.equal(new Set(room.used).size, room.used.length);
  assert.equal(conns[0].view.game.players.find((p) => p.place === 1).chips, n * 1000);
});

test('Wiederkommen, Speichern, Uhr steht bei Host-Pause', () => {
  const { room, conns, add, run, clock } = setup(3);
  room.start(); room.receive(conns[1], { t: 'guess', hand: 1, value: 77 });
  room.disconnect(conns[1]);
  const back = add(1, { resume: true });
  assert.equal(back.view.game.myGuess, 77); assert.equal(room.members.length, 3);
  run(5000); const left = room.remaining;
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
  run(47000); assert.equal(room.game.phase, 'bet'); assert.equal(room.game.players[2].folded, true);
  const q = room.game.question.text;
  assert.ok(room.skipQuestion()); assert.notEqual(room.game.question.text, q); assert.equal(room.game.round, 1);
  room.remove('p3'); assert.equal(chipTotal(room.game), 3000);
  assert.deepEqual(conns[2].inbox.filter((m) => m.t === 'denied').map((m) => m.reason), ['kicked']);
  assert.equal(add(2).inbox[0].reason, 'kicked');
  for (let i = 10; room.members.length < MAX_PLAYERS; i++) add(i);
  assert.equal(add(99).inbox[0].reason, 'full');
});

test('Wer lange offline ist, hält die Runde nicht auf', () => {
  const { room, conns, run } = setup(3);
  room.start(); room.disconnect(conns[2]);
  room.receive(conns[0], { t: 'guess', hand: 1, value: 1 }); room.receive(conns[1], { t: 'guess', hand: 1, value: 2 });
  run(20000); assert.equal(room.game.phase, 'guess');
  run(6000); assert.equal(room.game.phase, 'bet');
});

test('Kaputte Nachrichten richten nichts an', () => {
  const { room, conns } = setup(2); room.start();
  for (const m of [null, 5, 'x', {}, { t: 'guess', hand: 1 }, { t: 'guess', hand: 1, value: 'abc' }, { t: 'guess', hand: 1, value: Infinity }, { t: 'act', turnSeq: 1, type: '__proto__' }, { t: 'join' }]) room.receive(conns[1], m);
  assert.equal(room.game.phase, 'guess'); assert.equal(room.game.players[1].guess, null);
});
