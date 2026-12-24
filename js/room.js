// Der Raum auf dem Gerät des Hosts: Mitglieder, Ablauf, Zeit, Speichern.
// Kennt weder PeerJS noch DOM. Verbindungen sind Objekte mit send(obj) und close().
import * as E from './engine.js';
import { revealPlan } from './timing.js';

export const MAX_PLAYERS = 10;
export const AVATARS = ['🦊', '🐙', '🦁', '🐼', '🦉', '🐸', '🦄', '🐯', '🐧', '🦈', '🐨', '🦖', '🐝', '🦩', '🐺', '🤖', '👽', '🤠', '👑', '🎩'];

const FREEZE_GAP = 3000; // Sprung in der Uhr = Tab war weg, Timer standen
const OFFLINE_GRACE = 25000;
const RESUME_HOLD = 15000;

export class Room {
  constructor({ code, questions = [], custom = [], rng = Math.random, now = Date.now, onSave = () => {}, seen = [] }) {
    Object.assign(this, { code, questions, custom, rng, now, onSave });
    this.settings = E.cleanSettings();
    this.members = [];
    this.nextId = 1;
    this.banned = [];
    this.game = null;
    this.used = [];
    this.seen = seen;
    this.paused = false;
    this.hold = 0;
    this.remaining = 0;
    this.total = 0;
    this.conns = new Map(); // Verbindung -> Mitglieds-ID
    this.lastTick = now();
    this.key = '';
  }

  // ---------- Speichern ----------
  snapshot() {
    const { code, custom, settings, nextId, banned, game, used, paused, remaining, total, key } = this;
    return { v: 1, code, custom, settings, nextId, banned, game, used, paused, remaining, total, key,
      members: this.members.map(({ id, token, name, avatar, isHost, connected }) => ({ id, token, name, avatar, isHost, connected })) };
  }

  static restore(data, opts) {
    const r = new Room({ ...opts, code: data.code });
    for (const k of ['custom', 'settings', 'nextId', 'banned', 'game', 'used', 'paused', 'remaining', 'total', 'key']) r[k] = data[k];
    r.members = data.members.map((m) => ({ ...m, connected: false, awaited: m.connected && !m.isHost, offlineSince: r.now() }));
    if (r.running() && r.members.some((m) => m.awaited)) r.hold = RESUME_HOLD;
    return r;
  }

  // ---------- Verbindungen ----------
  receive(conn, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'join') return this.join(conn, msg);
    const m = this.memberOf(conn);
    if (!m) return;
    if (msg.t === 'leave') return this.remove(m.id, 'left');
    if (msg.t !== 'guess' && msg.t !== 'act') return;
    const g = this.game;
    let res;
    if (!g) return;
    if (this.paused || this.hold > 0) res = { ok: false, error: 'Die Partie ist gerade angehalten.' };
    else if (msg.t === 'guess') {
      if (msg.hand !== g.hand) return;
      res = E.submitGuess(g, m.id, msg.value);
    } else {
      if (msg.turnSeq !== g.turnSeq) return; // veraltet oder doppelt getippt
      res = E.act(g, m.id, { type: msg.type, amount: msg.amount });
    }
    if (!res.ok) conn.send({ t: 'toast', text: res.error, bad: true });
    this.changed();
  }

  join(conn, msg) {
    const token = String(msg.token || '').slice(0, 64);
    if (token.length < 8) return;
    if (this.banned.includes(token)) { conn.send({ t: 'denied', reason: 'kicked' }); return; }
    let m = this.members.find((x) => x.token === token);
    if (!m) {
      if (msg.resume && !msg.name) { conn.send({ t: 'denied', reason: 'unknown' }); return; }
      if (this.members.length >= MAX_PLAYERS) { conn.send({ t: 'denied', reason: 'full' }); return; }
      m = { id: 'p' + this.nextId++, token, name: this.uniqueName(msg.name), avatar: this.pickAvatar(msg.avatar), isHost: !!conn.isHost };
      this.members.push(m);
      this.toast(`${m.name} ist dabei${this.running() ? ' und schaut bis zur nächsten Partie zu' : ''}.`);
    } else {
      for (const [old, id] of this.conns) {
        if (id === m.id && old !== conn) { this.conns.delete(old); old.send({ t: 'denied', reason: 'replaced' }); }
      }
      if (!this.running() && msg.name && !msg.resume) {
        m.name = ''; m.name = this.uniqueName(msg.name); m.avatar = this.pickAvatar(msg.avatar);
      }
    }
    this.conns.set(conn, m.id);
    m.connected = true; m.awaited = false; m.offlineSince = null;
    if (this.hold > 0 && !this.members.some((x) => x.awaited)) this.hold = 0;
    this.changed();
  }

  disconnect(conn) {
    const m = this.memberOf(conn);
    this.conns.delete(conn);
    if (!m) return;
    m.connected = false; m.offlineSince = this.now();
    this.changed();
  }

  memberOf(conn) { const id = this.conns.get(conn); return id && this.members.find((m) => m.id === id); }

  uniqueName(raw) {
    const base = String(raw || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
    const cut = [...base].slice(0, 14).join('') || 'Gast';
    let name = cut;
    for (let i = 2; this.members.some((m) => m.name.toLowerCase() === name.toLowerCase()); i++) name = `${cut} ${i}`;
    return name;
  }

  pickAvatar(a) { return AVATARS.includes(a) ? a : AVATARS[Math.floor(this.rng() * AVATARS.length)]; }

  // ---------- Host-Befehle ----------
  running() { return !!this.game && this.game.phase !== 'gameover'; }

  setSettings(raw) {
    if (this.running()) return;
    this.settings = E.cleanSettings({ ...this.settings, ...raw });
    this.changed();
  }

  addQuestion(q) { this.custom.push({ ...q, custom: true }); this.changed(); }
  removeQuestion(i) { this.custom.splice(i, 1); this.changed(); }

  start() {
    if (this.running()) return { ok: false, error: 'Die Partie läuft schon.' };
    const ids = this.members.filter((m) => m.connected).map((m) => m.id);
    if (ids.length < 2) return { ok: false, error: 'Es braucht mindestens 2 Spieler.' };
    if (!this.questions.length && !this.custom.length) return { ok: false, error: 'Die Fragen konnten nicht geladen werden. Bitte Seite neu laden.' };
    // Wer in der Lobby offline ist, spielt nicht mit und kann später zuschauen.
    this.game = E.createGame({ playerIds: ids, settings: this.settings, dealerIndex: Math.floor(this.rng() * ids.length) });
    this.used = [];
    this.paused = false; this.hold = 0;
    this.nextHand();
    this.changed();
    return { ok: true };
  }

  nextHand(redo = false) {
    const q = this.drawQuestion();
    if (!q) {
      E.endByChips(this.game);
      this.toast('Alle Fragen sind gespielt. Es gewinnt, wer die meisten Chips hat.');
      return;
    }
    E.startHand(this.game, q, { redo });
  }

  drawQuestion() {
    const open = (list) => list.filter((q) => !this.used.includes(q.text));
    const own = open(this.custom);
    let pool = open(this.questions);
    // Fragen aus früheren Partien erst wieder nehmen, wenn alles andere gespielt ist.
    const fresh = pool.filter((q) => !this.seen.includes(q.text));
    if (fresh.length) pool = fresh;
    if (own.length && (!pool.length || this.rng() < 0.4)) pool = own;
    if (!pool.length) return null;
    const q = pool[Math.floor(this.rng() * pool.length)];
    this.used.push(q.text);
    this.seen.push(q.text);
    return q;
  }

  setPaused(on) { if (this.running()) { this.paused = !!on; this.changed(); } }

  skipQuestion() {
    if (!this.running() || !E.voidHand(this.game)) return false;
    this.toast('Frage übersprungen. Alle Einsätze sind zurück.');
    this.nextHand(true);
    this.changed();
    return true;
  }

  /** Aufdeck-Show beenden und nächste Runde starten. */
  next() {
    if (this.game?.phase !== 'reveal' || this.paused) return;
    this.advanceReveal();
    this.changed();
  }

  advanceReveal() { if (E.proceed(this.game)) this.nextHand(); }

  remove(id, reason = 'kicked') {
    const m = this.members.find((x) => x.id === id);
    if (!m || m.isHost) return;
    if (reason === 'kicked') this.banned.push(m.token);
    this.members = this.members.filter((x) => x !== m);
    if (this.game) {
      (this.game.names ||= {})[id] = { name: m.name, avatar: m.avatar };
      if (this.running()) { E.removePlayer(this.game, id); if (this.game.phase === 'idle') this.nextHand(true); }
    }
    for (const [conn, cid] of this.conns) {
      if (cid === id) { this.conns.delete(conn); conn.send({ t: 'denied', reason }); }
    }
    if (this.hold > 0 && !this.members.some((x) => x.awaited)) this.hold = 0;
    this.toast(reason === 'kicked' ? `${m.name} wurde entfernt.` : `${m.name} hat das Spiel verlassen.`);
    this.changed();
  }

  endGame() { if (this.running()) { E.endByChips(this.game); this.paused = false; this.hold = 0; this.changed(); } }
  backToLobby() { if (this.game?.phase === 'gameover') { this.game = null; this.changed(); } }

  // ---------- Uhr ----------
  /** Regelmäßig aufrufen. Lange Lücken (Tab weg, Neuladen) zählen nicht als Bedenkzeit. */
  tick() {
    const t = this.now();
    const dt = t - this.lastTick;
    this.lastTick = t;
    if (dt <= 0) return;
    if (dt > FREEZE_GAP) {
      for (const m of this.members) if (m.offlineSince) m.offlineSince += dt;
      this.changed();
      return;
    }
    if (!this.running() || this.paused) return;
    if (this.hold > 0) {
      this.hold -= dt;
      if (this.hold <= 0) { this.hold = 0; for (const m of this.members) m.awaited = false; this.changed(); }
      return;
    }
    this.remaining -= dt;
    const g = this.game;
    if (this.remaining <= 0 || this.onlyWaitingForOffline()) {
      if (g.phase === 'guess') E.closeGuessing(g);
      else if (g.phase === 'bet') E.timeoutAct(g);
      else if (g.phase === 'reveal') this.advanceReveal();
      this.changed();
    }
  }

  onlyWaitingForOffline() {
    const g = this.game;
    const gone = (id) => {
      const m = this.members.find((x) => x.id === id);
      return !m || (!m.connected && this.now() - m.offlineSince > OFFLINE_GRACE);
    };
    if (g.phase === 'bet') return gone(g.players[g.turn].id);
    if (g.phase !== 'guess') return false;
    const pending = g.players.filter((p) => p.inHand && !p.folded && p.guess === null);
    const all = g.players.filter((p) => p.inHand && !p.folded);
    return pending.length < all.length && pending.every((p) => gone(p.id));
  }

  changed() {
    const g = this.game;
    const key = g ? `${g.phase}:${g.hand}:${g.phase === 'bet' ? g.turnSeq : ''}` : '';
    if (key !== this.key) {
      this.key = key;
      const think = this.settings.thinkSeconds * 1000;
      this.total = !g ? 0 : g.phase === 'guess' ? think + 1500 : g.phase === 'bet' ? think : g.phase === 'reveal' ? revealPlan(g.result).total : 0;
      this.remaining = this.total;
    }
    this.onSave(this);
    for (const [conn, id] of this.conns) conn.send({ t: 'view', v: this.viewFor(id) });
  }

  toast(text) { for (const conn of this.conns.keys()) conn.send({ t: 'toast', text }); }

  viewFor(id) {
    const g = this.game;
    return {
      code: this.code, you: id, hostId: this.members.find((m) => m.isHost)?.id,
      phase: g ? g.phase : 'lobby',
      paused: this.paused, hold: this.hold > 0, remaining: Math.max(0, this.remaining), total: this.total,
      settings: this.settings, customCount: this.custom.length,
      members: this.members.map(({ id: mid, name, avatar, connected, isHost }) => ({ id: mid, name, avatar, connected, isHost })),
      gone: g?.names || {},
      game: g ? E.viewFor(g, id) : null,
    };
  }
}
