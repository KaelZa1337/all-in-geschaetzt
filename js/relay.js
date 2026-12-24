// Ersatzweg, wenn zwei Geräte keine Direktverbindung schaffen: Die Nachrichten laufen über
// offene MQTT-Server (WebSocket). Alles ist zwischen Gast und Host verschlüsselt (ECDH + AES-GCM),
// die Server sehen nur Datensalat. Kein Konto und kein Schlüssel nötig.
const PUBLIC = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt', 'wss://test.mosquitto.org:8081/mqtt', 'wss://mqtt.eclipseprojects.io/mqtt'];
// Nur für lokale Tests: eigener Server über ?mqttport=9001
const port = new URLSearchParams(location.search).get('mqttport');
const BROKERS = port && ['localhost', '127.0.0.1'].includes(location.hostname) ? [`ws://${location.hostname}:${Number(port)}/mqtt`, 'ws://127.0.0.1:9/mqtt'] : PUBLIC;
const ROOT = 'allin-geschaetzt-v1/';
const enc = new TextEncoder(); const dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Kleinster gemeinsamer Nenner von MQTT 3.1.1: verbinden, abonnieren, senden (QoS 0). */
class Mqtt {
  constructor(url, topic, onMessage) {
    Object.assign(this, { url, topic, onMessage, ready: false, closed: false, wait: 1000 });
    this.open();
    this.timer = setInterval(() => this.ready && this.raw(0xc0, []), 25000);
  }

  open() {
    if (this.closed) return;
    let ws;
    try { ws = this.ws = new WebSocket(this.url, 'mqtt'); } catch { return; }
    ws.binaryType = 'arraybuffer';
    this.buf = new Uint8Array(0);
    ws.onopen = () => {
      const id = 'aig' + Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => (b % 36).toString(36)).join('');
      this.raw(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str(id)]);
    };
    ws.onmessage = (e) => this.feed(new Uint8Array(e.data));
    ws.onclose = () => {
      this.ready = false;
      if (!this.closed) { setTimeout(() => this.open(), this.wait); this.wait = Math.min(15000, this.wait * 2); }
    };
  }

  feed(chunk) {
    const all = new Uint8Array(this.buf.length + chunk.length);
    all.set(this.buf); all.set(chunk, this.buf.length); this.buf = all;
    for (;;) {
      const b = this.buf; let len = 0; let i = 1; let mul = 1;
      do { if (i >= b.length) return; len += (b[i] & 127) * mul; mul *= 128; } while (b[i++] & 128);
      if (b.length < i + len) return;
      const body = b.slice(i, i + len); this.buf = b.slice(i + len);
      const type = b[0] >> 4;
      if (type === 2) { if (body[1] === 0) this.raw(0x82, [0, 1, ...str(this.topic), 0]); else this.ws.close(); }
      if (type === 9) { this.ready = true; this.wait = 1000; }
      if (type === 3) { try { this.onMessage(JSON.parse(dec.decode(body.slice(2 + body[0] * 256 + body[1])))); } catch { /* fremder Inhalt */ } }
    }
  }

  raw(head, body) {
    if (this.ws?.readyState !== 1) return false;
    const len = []; let n = body.length;
    do { len.push((n % 128) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
    const out = new Uint8Array(1 + len.length + body.length);
    out[0] = head; out.set(len, 1); out.set(body, 1 + len.length);
    this.ws.send(out);
    return true;
  }

  publish(topic, obj) { return this.ready && this.raw(0x30, [...str(topic), ...enc.encode(JSON.stringify(obj))]); }
  close() { this.closed = true; clearInterval(this.timer); this.ws?.close(); }
}
const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };

// ---------- Verschlüsselung ----------
const newKeys = () => crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
const pubOf = async (keys) => b64(await crypto.subtle.exportKey('raw', keys.publicKey));
async function secret(keys, pub) {
  const other = await crypto.subtle.importKey('raw', unb64(pub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  return crypto.subtle.deriveKey({ name: 'ECDH', public: other }, keys.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Ein verschlüsselter Kanal. Reihenfolge bleibt erhalten, doppelte Pakete fallen weg. */
class Channel {
  constructor(key, out, onData, side) {
    Object.assign(this, { key, out, onData, side, no: 0, seenNo: 0 });
    this.sending = Promise.resolve(); this.reading = Promise.resolve();
  }
  send(obj) {
    this.sending = this.sending.then(async () => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, enc.encode(JSON.stringify({ n: ++this.no, f: this.side, d: obj })));
      this.out({ iv: b64(iv), c: b64(c) });
    }).catch(() => {});
  }
  read(m) {
    this.reading = this.reading.then(async () => {
      const p = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.iv) }, this.key, unb64(m.c));
      const { n, f, d } = JSON.parse(dec.decode(p));
      if (f === this.side || n <= this.seenNo) return;
      this.seenNo = n;
      this.onData(d);
    }).catch(() => {});
  }
}

/** Host: nimmt Gäste über alle Server an. onGuest(channel) liefert die Funktion für eingehende Daten. */
export class RelayHost {
  constructor(code, onGuest) {
    this.guests = new Map();
    this.keys = newKeys();
    this.nets = BROKERS.map((url, i) => new Mqtt(url, `${ROOT}${code}/host`, (m) => this.got(i, code, m, onGuest)));
  }
  async got(i, code, m, onGuest) {
    if (typeof m?.s !== 'string' || !/^[0-9a-f]{16}$/.test(m.s)) return;
    const id = `${i}/${m.s}`;
    const out = (o) => this.nets[i].publish(`${ROOT}${code}/${m.s}`, o);
    let g = this.guests.get(id);
    if (typeof m.pub === 'string') {
      if (!g) {
        if (this.guests.size > 60) this.guests.delete(this.guests.keys().next().value);
        g = {}; this.guests.set(id, g);
        try {
          const ch = new Channel(await secret(await this.keys, m.pub), out, (d) => g.recv?.(d), 'h');
          g.recv = onGuest(ch); g.ch = ch;
        } catch { this.guests.delete(id); return; }
      }
      if (g.ch) out({ pub: await pubOf(await this.keys) });
    } else if (g?.ch && m.c) g.ch.read(m);
  }
  close() { this.nets.forEach((n) => n.close()); }
}

/** Gast: klopft auf allen Servern an, der erste mit Antwort gewinnt. */
export class RelayClient {
  constructor(code, onOpen, onData) {
    const sid = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    const keys = newKeys();
    this.nets = BROKERS.map((url) => {
      const net = new Mqtt(url, `${ROOT}${code}/${sid}`, async (m) => {
        if (m.pub && !this.picked) {
          this.picked = net; clearInterval(this.knock);
          for (const n of this.nets) if (n !== net) n.close();
          this.ch = new Channel(await secret(await keys, m.pub), (o) => net.publish(`${ROOT}${code}/host`, { s: sid, ...o }), onData, 'g');
          onOpen();
        } else if (m.c && this.ch) this.ch.read(m);
      });
      return net;
    });
    const go = async () => { const pub = await pubOf(await keys); if (!this.picked) for (const n of this.nets) n.publish(`${ROOT}${code}/host`, { s: sid, pub }); };
    this.knock = setInterval(go, 700);
  }
  send(o) { if (!this.ch || !this.picked.ready) return false; this.ch.send(o); return true; }
  close() { clearInterval(this.knock); this.nets.forEach((n) => n.close()); }
}
