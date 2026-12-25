// Der Raum auf dem Gerät des Hosts: Mitglieder, Ablauf, Zeit, Speichern.
// Kennt weder PeerJS noch DOM. Verbindungen sind Objekte mit send(obj) und close().
import * as E from './engine.js?v=8';
import { GUESS_TIME, BOSS_TIME, CALL_TIME, REVEAL_TIME } from './timing.js?v=8';

export const MAX_PLAYERS = 10;
export const AVATARS = ['🦊', '🐙', '🦁', '🐼', '🦉', '🐸', '🦄', '🐯', '🐧', '🦈', '🐨', '🦖', '🐝', '🦩', '🐺', '🤖', '👽', '🤠', '👑', '🎩'];

const FREEZE_GAP = 3000; // Sprung in der Uhr = Tab war weg, Timer standen
const OFFLINE_GRACE = 6000; // so lange darf ein Neuladen dauern, dann wird nicht mehr gewartet
const HOLD = 35000; // Zeit, in der sich nach einem Ausfall alle wiederfinden
const REBUY_WAIT = 15000;

/** Kurze Kennung einer Frage, damit die Liste gespielter Fragen klein bleibt. */
const qid = (text) => { let h = 5381; for (const c of text) h = (h * 33 + c.codePointAt(0)) >>> 0; return h.toString(36); };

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
    this.base = 1; // so viele waren zuletzt gemeinsam verbunden
    this.remaining = 0;
    this.total = 0;
    this.conns = new Map(); // Verbindung -> Mitglieds-ID
    this.lastTick = now();
    this.key = '';
  }

  // ---------- Speichern ----------
  snapshot() {
    const { code, custom, settings, nextId, banned, game, used, paused, remaining, total, key } = this;
    return { v: 3, code, custom, settings, nextId, banned, game, used, paused, remaining, total, key,
      members: this.members.map(({ id, token, name, avatar, isHost, connected }) => ({ id, token, name, avatar, isHost, connected })) };
  }

  static restore(data, opts) {
    const r = new Room({ ...opts, code: data.code });
    for (const k of ['custom', 'settings', 'nextId', 'banned', 'game', 'used', 'paused', 'remaining', 'total', 'key']) r[k] = data[k];
    r.settings = E.cleanSettings(r.settings);
    r.members = data.members.map((m) => ({ ...m, connected: false, awaited: m.connected && !m.isHost, offlineSince: r.now() }));
    if (r.running() && r.members.some((m) => m.awaited)) r.hold = HOLD;
    r.base = data.members.filter((m) => m.connected).length || 1;
    return r;
  }

  /**
   * Sicherung für den Fall, dass der Host verschwindet. Geht an alle Mitspieler und enthält deshalb
   * nichts Geheimes: Die laufende Runde ist darin zurückgesetzt (Einsätze zurück, keine Schätzungen, keine Lösung).
   */
  backup() {
    const s = JSON.parse(JSON.stringify(this.snapshot()));
    if (s.game) {
      const open = E.isOpen(s.game);
      if (open) E.voidHand(s.game);
      s.redo = s.game.phase === 'idle';
      if (s.redo) { s.game.question = null; s.game.result = null; }
    }
    s.custom = [];
    return s;
  }

  /** Aus der Sicherung weiterspielen, id ist der neue Host. */
  static takeOver(data, id, opts) {
    const d = JSON.parse(JSON.stringify(data));
    const before = d.members.filter((m) => m.connected).length;
    const old = d.members.find((m) => m.isHost);
    if (old) old.connected = false;
    for (const m of d.members) m.isHost = m.id === id;
    const r = Room.restore({ ...d, code: opts.code, paused: false }, opts);
    r.base = before; r.claim = true; r.hostGone = !!opts.hostGone; r.hold = HOLD;
    if (r.running()) {
      if (d.redo) r.nextHand(true); else if (r.game.phase === 'reveal') r.advanceReveal();
    }
    return r;
  }

  /** Der Host geht absichtlich. Liefert die Sicherung für den Nachfolger. */
  resign() {
    const m = this.members.find((x) => x.isHost);
    if (m) {
      this.members = this.members.filter((x) => x !== m);
      if (this.game) (this.game.names ||= {})[m.id] = { name: m.name, avatar: m.avatar };
      if (this.running()) {
        // Die laufende Frage wird abgebrochen, alle Einsätze gehen zurück.
        E.voidHand(this.game);
        E.removePlayer(this.game, m.id);
        if (!E.enoughPlayers(this.game)) E.endByChips(this.game);
      }
    }
    return this.backup();
  }

  // ---------- Verbindungen ----------
  receive(conn, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'join') return this.join(conn, msg);
    this.syncOnline();
    const m = this.memberOf(conn);
    if (!m) return;
    if (msg.t === 'leave') return this.remove(m.id, 'left');
    if (msg.t === 'rebuy' || msg.t === 'norebuy') return this.rebuy(conn, m, msg.t === 'rebuy');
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
    this.checkClaim();
    if (!this.claim) this.release();
    this.changed();
  }

  /** Den Regeln mitteilen, wer verbunden ist: Wer offline ist, wird nicht Boss. */
  syncOnline() {
    for (const p of this.game?.players || []) E.setOffline(this.game, p.id, !this.members.find((m) => m.id === p.id)?.connected);
  }

  online() { return this.members.filter((m) => m.connected).length; }

  /**
   * Ein Nachfolger wird erst wirklich Host, wenn ihm die Mehrheit folgt oder der alte Host
   * nachweislich weg ist. Sonst könnten nach einer Netzstörung zwei Runden parallel laufen.
   */
  checkClaim() {
    if (!this.claim || this.online() < 2 || !(this.hostGone || this.online() * 2 > this.base)) return;
    this.claim = false; this.base = this.online();
  }

  /** Anhalten beenden, sobald alle Erwarteten wieder da sind. */
  release(force = false) {
    const on = this.online();
    if (force || !this.members.some((m) => m.awaited)) {
      if (this.hold > 0) { this.hold = 0; for (const m of this.members) m.awaited = false; this.base = on; }
      this.base = Math.max(this.base, on);
    }
  }

  /** Gegenstück: Hat der Host selbst die Mehrheit verloren, hält er an, statt allein weiterzuspielen. */
  checkQuorum() {
    if (this.claim || this.hold > 0 || this.online() * 2 >= this.base) return;
    this.hold = HOLD;
  }

  /** Nach dem Aufwachen: Erst weiterspielen, wenn sich die Mitspieler neu gemeldet haben. */
  suspend() {
    for (const [conn, id] of [...this.conns]) {
      const m = this.members.find((x) => x.id === id);
      if (!m || m.isHost) continue;
      this.conns.delete(conn); conn.send({ t: 'bye' });
      m.connected = false; m.awaited = true; m.offlineSince = this.now();
    }
    if (this.running() && this.members.some((m) => m.awaited)) this.hold = HOLD;
    this.changed();
  }

  rebuy(conn, m, yes) {
    if (!this.running()) return;
    const res = yes ? E.rebuy(this.game, m.id) : E.declineRebuy(this.game, m.id);
    if (!res.ok) conn.send({ t: 'toast', text: res.error, bad: true });
    else if (yes) this.toast(`${m.name} kauft sich neu ein.`);
    if (this.game.rebuyWait && !this.waitingForRebuy()) this.advanceReveal();
    this.changed();
  }

  waitingForRebuy() { return E.undecided(this.game).some((id) => this.members.find((m) => m.id === id)?.connected); }

  disconnect(conn) {
    const m = this.memberOf(conn);
    this.conns.delete(conn);
    if (!m) return;
    m.connected = false; m.offlineSince = this.now(); m.awaited = this.running();
    this.checkQuorum();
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
    this.game = E.createGame({ playerIds: ids, settings: this.settings, bossIndex: Math.floor(this.rng() * ids.length) });
    this.used = [];
    this.paused = false; this.hold = 0; this.base = this.online();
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
    const open = (list) => list.filter((q) => !this.used.includes(qid(q.text)));
    const own = open(this.custom);
    let pool = open(this.questions);
    // Fragen aus früheren Partien erst wieder nehmen, wenn alles andere gespielt ist.
    const fresh = pool.filter((q) => !this.seen.includes(qid(q.text)));
    if (fresh.length) pool = fresh;
    if (own.length && (!pool.length || this.rng() < 0.4)) pool = own;
    if (!pool.length) return null;
    if (pool !== own) pool = this.mixed(pool);
    const q = pool[Math.floor(this.rng() * pool.length)];
    this.lastCategory = q.category;
    this.used.push(qid(q.text));
    this.seen.push(qid(q.text));
    return q;
  }

  /** Erst Art und Kategorie auslosen, damit große Kategorien und Jahreszahlen nicht überwiegen. */
  mixed(pool) {
    const some = (list) => (list.length ? list : pool);
    const year = this.rng() < 0.35;
    pool = some(pool.filter((q) => (q.unit === 'Jahr') === year));
    pool = some(pool.filter((q) => q.category !== this.lastCategory));
    const cats = [...new Set(pool.map((q) => q.category))];
    const cat = cats[Math.floor(this.rng() * cats.length)];
    return pool.filter((q) => q.category === cat);
  }

  setPaused(on) { if (this.running()) { this.paused = !!on; this.changed(); } }

  skipQuestion() {
    if (!this.running() || !E.voidHand(this.game)) return false;
    this.toast('Frage übersprungen. Alle Einsätze sind zurück.');
    this.nextHand(true);
    this.changed();
    return true;
  }

  /** Aufdeck-Show beenden und nächste Frage starten. */
  next() {
    if (this.game?.phase !== 'reveal' || this.paused) return;
    this.advanceReveal();
    this.changed();
  }

  advanceReveal() {
    // Bevor die Partie endet, bekommen Ausgeschiedene noch Zeit für einen Rebuy.
    if (!this.game.rebuyWait && this.waitingForRebuy()) { this.game.rebuyWait = true; return; }
    for (const id of E.undecided(this.game)) E.declineRebuy(this.game, id);
    if (E.proceed(this.game)) this.nextHand();
  }

  remove(id, reason = 'kicked') {
    const m = this.members.find((x) => x.id === id);
    if (!m || m.isHost) return;
    if (reason === 'kicked') this.banned.push(m.token);
    this.members = this.members.filter((x) => x !== m);
    if (this.game) {
      (this.game.names ||= {})[id] = { name: m.name, avatar: m.avatar };
      if (this.running()) { this.syncOnline(); E.removePlayer(this.game, id); if (this.game.phase === 'idle') this.nextHand(true); }
    }
    for (const [conn, cid] of this.conns) {
      if (cid === id) { this.conns.delete(conn); conn.send({ t: 'denied', reason }); }
    }
    if (!this.claim) { if (!this.hold) this.base = this.online(); this.release(); }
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
      this.checkClaim();
      if (this.claim) return;
      this.hold -= dt;
      const enough = this.online() > 1 && this.online() * 2 > this.base && this.hold < HOLD - 10000;
      if (this.hold <= 0 || enough) { this.release(true); this.changed(); }
      return;
    }
    this.remaining -= dt;
    this.syncOnline();
    const g = this.game;
    if (this.remaining <= 0 || this.onlyWaitingForOffline()) {
      if (g.phase === 'guess') E.closeGuessing(g);
      else if (g.phase === 'boss' || g.phase === 'call') E.timeoutAct(g);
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
    const waiting = E.waitingFor(g);
    if (!waiting.length || !waiting.every(gone)) return false;
    // Solange noch niemand geschätzt hat, läuft die volle Zeit.
    return g.phase !== 'guess' || g.players.some((p) => p.guess !== null);
  }

  changed() {
    const g = this.game;
    const key = g ? `${g.phase}:${g.hand}${g.rebuyWait ? 'w' : ''}` : '';
    if (key !== this.key) {
      this.key = key;
      this.total = !g ? 0 : g.rebuyWait ? REBUY_WAIT : { guess: GUESS_TIME, boss: BOSS_TIME, call: CALL_TIME, reveal: REVEAL_TIME }[g.phase] || 0;
      this.remaining = this.total;
    }
    this.onSave(this);
    for (const [conn, id] of this.conns) conn.send({ t: 'view', v: this.viewFor(id) });
    const bkey = JSON.stringify([g?.hand, g?.phase === 'reveal' ? 'r' : g?.phase === 'gameover' ? 'e' : '', g?.players.map((p) => p.rebuyPending), this.settings, this.members.map((m) => [m.id, m.name, m.connected])]);
    const isNew = bkey !== this.backupKey;
    this.backupKey = bkey;
    let b;
    for (const [conn, id] of this.conns) {
      if (conn.isHost || (!isNew && conn.gotBackup)) continue;
      conn.gotBackup = true;
      conn.send({ t: 'backup', b: b ||= this.backup(), you: id });
    }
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
