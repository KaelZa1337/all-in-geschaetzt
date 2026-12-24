// Netzwerk über PeerJS (WebRTC). Kennt keine Spielregeln, reicht nur Nachrichten weiter.
import { RelayHost, RelayClient } from './relay.js?v=4';

const PREFIX = 'allin-geschaetzt-v1-';
const PING = 2500;
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

export const newCode = () => Array.from(randomBytes(4), (b) => LETTERS[b % LETTERS.length]).join('');
export const newToken = () => Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
/** Vier Buchstaben, nach einem Host-Wechsel mit angehängter Nummer (BCDF -> BCDF2 -> BCDF3). */
export const normalizeCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').match(/^[A-Z]{0,4}(?:(?<=[A-Z]{4})\d{1,2})?/)[0];
export const nextCode = (code, k = 1) => code.slice(0, 4) + (Number(code.slice(4) || 1) + k);
/** Der Host kennt nur den Fingerabdruck. So kann niemand mit der Sicherung einen fremden Platz übernehmen. */
export async function fingerprint(token) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('aig:' + token));
  return Array.from(new Uint8Array(h).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}
function randomBytes(n) { return crypto.getRandomValues(new Uint8Array(n)); }

function peerOptions() {
  // Nur für lokale Tests: eigener PeerJS-Server über ?peerport=9000
  const port = new URLSearchParams(location.search).get('peerport');
  if (port && ['localhost', '127.0.0.1'].includes(location.hostname)) {
    return { host: location.hostname, port: Number(port), path: '/', secure: false, debug: 0, config: { iceServers: [] } };
  }
  return { debug: 0 }; // Voreinstellung: kostenloser PeerJS-Cloud-Server samt STUN/TURN
}

const RELAY_AFTER = 4000; // so lange hat die Direktverbindung Vorsprung
const params = () => new URLSearchParams(location.search);
const relayFirst = () => params().has('relay') || sessionStorage.getItem('aig-relay') === '1';

export const supported = () => !!(window.Peer && window.RTCPeerConnection);

/** Verbindungsstelle auf dem Gerät des Hosts. */
export class HostNet {
  /** onReady(), onTaken() bei belegtem Code, onStatus(online) */
  constructor({ code, room, onReady, onTaken, onStatus }) {
    Object.assign(this, { code, room, onReady, onTaken, onStatus });
    this.links = new Set();
    this.closed = false;
    this.ready = false;
    this.open();
    this.relay = new RelayHost(code, (ch) => this.acceptRelay(ch));
    this.lastBeat = Date.now();
    this.timer = setInterval(() => this.beat(), PING);
  }

  open() {
    if (this.closed) return;
    const peer = this.peer = new window.Peer(PREFIX + this.code, peerOptions());
    peer.on('open', () => {
      if (peer !== this.peer) return;
      this.onStatus?.(true);
      if (!this.ready) { this.ready = true; this.onReady?.(); }
    });
    peer.on('connection', (conn) => this.accept(conn));
    peer.on('disconnected', () => { if (peer === this.peer) { this.onStatus?.(false); this.retry(); } });
    peer.on('error', (e) => {
      if (peer !== this.peer) return;
      if (e.type === 'unavailable-id' && !this.ready) this.onTaken?.();
      else if (e.type !== 'peer-unavailable') this.onStatus?.(false);
      this.retry();
    });
  }

  retry() {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.closed || this.peer.open) return;
      if (this.peer.destroyed) this.open();
      else { try { this.peer.reconnect(); } catch { /* verbindet schon */ } this.retry(); }
    }, 2500);
  }

  async deliver(link, msg) {
    if (msg?.t === 'join') msg = { ...msg, token: await fingerprint(String(msg.token || '').slice(0, 64)) };
    if (this.links.has(link)) this.room.receive(link, msg);
  }

  /** Gast ohne Direktverbindung: gleiche Behandlung, anderer Transport. */
  acceptRelay(ch) {
    const link = { seen: Date.now(), send: (o) => ch.send(o), close: () => ch.send({ t: 'bye' }) };
    link.drop = () => { if (this.links.delete(link)) this.room.disconnect(link); };
    this.links.add(link);
    return (msg) => {
      if (!this.links.has(link)) { ch.send({ t: 'bye' }); return; }
      link.seen = Date.now();
      if (msg?.t === 'bye') link.drop(); else if (msg?.t !== 'ping') this.deliver(link, msg);
    };
  }

  accept(conn) {
    const link = {
      seen: Date.now(),
      send: (o) => { if (conn.open) { try { conn.send(o); } catch { /* Verbindung stirbt gerade */ } } },
      close: () => conn.close(),
    };
    const drop = () => { if (this.links.delete(link)) this.room.disconnect(link); };
    link.drop = drop;
    this.links.add(link);
    conn.on('data', (msg) => {
      link.seen = Date.now();
      if (msg?.t === 'ping') return;
      if (msg?.t === 'bye') { drop(); return; }
      // Nach einer langen Pause gilt eine totgeglaubte Verbindung wieder.
      if (!this.links.has(link)) { conn.close(); return; }
      this.deliver(link, msg);
    });
    conn.on('close', drop);
    conn.on('error', drop);
  }

  beat() {
    const now = Date.now();
    const slept = now - this.lastBeat > PING * 2.5;
    this.lastBeat = now;
    for (const link of [...this.links]) {
      if (slept) link.seen = now;
      if (now - link.seen > 12000) { link.drop(); link.close(); } else link.send({ t: 'ping', r: Math.max(0, this.room.remaining) });
    }
  }

  close() {
    this.closed = true;
    this.relay.close();
    clearInterval(this.timer); clearTimeout(this.retryTimer);
    this.peer?.destroy();
  }
}

/** Verbindung eines Mitspielers zum Host. Verbindet sich selbst neu, sobald sie einmal stand. */
export class ClientNet {
  /** onMessage(msg), onLost(), onFail(reason) nur beim ersten Verbinden */
  constructor({ code, hello, onMessage, onLost, onFail, established = false }) {
    Object.assign(this, { code, hello, onMessage, onLost, onFail, established });
    this.closed = false;
    this.attempt = 0;
    this.connect();
    this.timer = setInterval(() => this.beat(), PING);
  }

  connect() {
    if (this.closed) return;
    const n = ++this.attempt;
    this.drop();
    const current = () => !this.closed && n === this.attempt;
    let why = 'signal'; let opened = false;
    const failSoon = (ms) => { clearTimeout(this.deadline); this.deadline = setTimeout(() => current() && !this.linked && this.failed(why), ms); };
    failSoon(20000);

    const joined = () => { clearTimeout(this.deadline); this.linked = true; this.seen = Date.now(); this.send(this.hello()); };
    const got = (msg) => {
      this.seen = Date.now();
      if (msg?.t === 'bye') { this.failed('closed'); return; }
      if (msg?.t === 'view') this.established = true;
      this.onMessage(msg);
    };
    const startRelay = () => {
      if (!current() || this.linked || this.relay) return;
      const relay = this.relay = new RelayClient(this.code, () => {
        if (!current() || this.linked) { relay.close(); return; }
        sessionStorage.setItem('aig-relay', '1');
        this.conn = null; this.via = relay; joined();
      }, (msg) => { if (current() && this.via === relay) got(msg); });
    };
    if (relayFirst()) startRelay(); else setTimeout(startRelay, RELAY_AFTER);

    const peer = this.peer = new window.Peer(peerOptions());
    peer.on('open', () => {
      if (opened || !current()) return;
      opened = true; why = 'timeout';
      if (this.linked || params().has('relay')) return;
      const conn = this.conn = peer.connect(PREFIX + this.code, { reliable: true, serialization: 'json' });
      if (!conn) { startRelay(); return; }
      conn.on('open', () => {
        if (!current() || this.linked) { conn.close(); return; }
        this.relay?.close(); this.relay = null;
        this.via = { send: (o) => { if (!conn.open) return false; conn.send(o); return true; }, close: () => conn.close() };
        this.conn = conn; joined();
      });
      conn.on('data', (msg) => { if (current() && this.linked && this.conn === conn) got(msg); });
      const lost = (reason) => { if (!current()) return; if (!this.linked) startRelay(); else if (this.conn === conn) this.failed(reason); };
      conn.on('close', () => lost('closed'));
      conn.on('error', () => lost('network'));
    });
    peer.on('error', (e) => {
      if (!current() || this.linked) return; // Der Vermittlungsserver ist nach dem Verbinden egal.
      startRelay();
      // Kennt der Vermittlungsserver den Raum nicht, bekommt der Ersatzweg noch eine kurze Chance.
      if (e.type === 'peer-unavailable') { why = 'noroom'; failSoon(4000); }
    });
  }

  drop() { this.linked = false; this.relay?.close(); this.relay = null; this.via = null; this.conn = null; this.peer?.destroy(); }

  failed(reason) {
    clearTimeout(this.deadline);
    this.attempt++;
    const silent = this.linked ? Date.now() - this.seen : 0;
    this.drop();
    if (!this.established) { this.close(); this.onFail(reason); return; }
    this.onLost(reason, silent);
    clearTimeout(this.again);
    this.again = setTimeout(() => this.connect(), 1500);
  }

  beat() {
    const now = Date.now();
    // Nach dem Aufwachen des Handys kurz abwarten, ob die alte Leitung noch lebt.
    if (now - (this.lastBeat || now) > PING * 2.5) this.seen = now - 4500;
    this.lastBeat = now;
    if (!this.linked) return;
    if (now - this.seen > 9000) { this.failed('timeout'); return; }
    this.send({ t: 'ping' });
  }

  send(msg) {
    if (!this.linked || !this.via) return false;
    try { return this.via.send(msg) !== false; } catch { return false; }
  }

  close() {
    this.send({ t: 'bye' });
    this.closed = true;
    clearInterval(this.timer); clearTimeout(this.deadline); clearTimeout(this.again);
    // Kurz warten, damit eine letzte Nachricht noch hinausgeht.
    setTimeout(() => this.drop(), 150);
  }
}
