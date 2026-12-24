// Netzwerk über PeerJS (WebRTC). Kennt keine Spielregeln, reicht nur Nachrichten weiter.
const PREFIX = 'allin-geschaetzt-v1-';
const PING = 2500;
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

export const newCode = () => Array.from(randomBytes(4), (b) => LETTERS[b % LETTERS.length]).join('');
export const newToken = () => Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
export const normalizeCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
function randomBytes(n) { return crypto.getRandomValues(new Uint8Array(n)); }

function peerOptions() {
  // Nur für lokale Tests: eigener PeerJS-Server über ?peerport=9000
  const port = new URLSearchParams(location.search).get('peerport');
  if (port && ['localhost', '127.0.0.1'].includes(location.hostname)) {
    return { host: location.hostname, port: Number(port), path: '/', secure: false, debug: 0, config: { iceServers: [] } };
  }
  return { debug: 0 }; // Voreinstellung: kostenloser PeerJS-Cloud-Server samt STUN/TURN
}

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
      // Nach einer langen Pause gilt eine totgeglaubte Verbindung wieder.
      if (!this.links.has(link)) { conn.close(); return; }
      this.room.receive(link, msg);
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
    this.linked = false;
    const current = () => !this.closed && n === this.attempt;
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => current() && this.failed('timeout'), 15000);
    const link = () => {
      if (!current()) return;
      const conn = this.conn = this.peer.connect(PREFIX + this.code, { reliable: true, serialization: 'json' });
      if (!conn) { this.failed('network'); return; }
      conn.on('open', () => {
        if (!current()) return;
        clearTimeout(this.deadline);
        this.linked = true;
        this.seen = Date.now();
        conn.send(this.hello());
      });
      conn.on('data', (msg) => {
        if (!current()) return;
        this.seen = Date.now();
        if (msg?.t === 'view') this.established = true;
        this.onMessage(msg);
      });
      conn.on('close', () => current() && this.failed('closed'));
      conn.on('error', () => current() && this.failed('network'));
    };
    this.peer?.destroy();
    const peer = this.peer = new window.Peer(peerOptions());
    let opened = false;
    peer.on('open', () => { if (!opened) { opened = true; link(); } });
    peer.on('error', (e) => {
      if (!current() || this.linked) return; // Der Vermittlungsserver ist nach dem Verbinden egal.
      this.failed(e.type === 'peer-unavailable' ? 'noroom' : e.type === 'browser-incompatible' ? 'browser' : 'network');
    });
  }

  failed(reason) {
    clearTimeout(this.deadline);
    this.attempt++;
    this.linked = false;
    if (!this.established) { this.close(); this.onFail(reason); return; }
    this.onLost();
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
    if (!this.linked || !this.conn?.open) return false;
    try { this.conn.send(msg); return true; } catch { return false; }
  }

  close() {
    this.closed = true;
    clearInterval(this.timer); clearTimeout(this.deadline); clearTimeout(this.again);
    this.peer?.destroy();
  }
}
