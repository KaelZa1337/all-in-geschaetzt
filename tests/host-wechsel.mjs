// Browsertest für Host-Wechsel und Rebuy: node tests/host-wechsel.mjs tab|schlaf|geht|rebuy|zeit
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const { PeerServer } = createRequire(process.env.E2E_MODULES || import.meta.url)('peer');
const root = new URL('..', import.meta.url).pathname; const PORT = Number(process.env.PORT || 8300); const what = process.argv[2] || 'tab';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
http.createServer((q, r) => { try { const p = q.url.split('?')[0].slice(1) || 'index.html'; r.writeHead(200, { 'content-type': types[extname(p)] || 'text/plain' }); r.end(readFileSync(join(root, p))); } catch { r.end(); } }).listen(PORT, '127.0.0.1');
PeerServer({ port: PORT + 1000, host: '127.0.0.1', path: '/' });
const url = `http://127.0.0.1:${PORT}/?peerport=${PORT + 1000}&mqttport=9`;
const browser = await chromium.launch(); const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const bad = [];
const t0 = Date.now(); const log = (...a) => console.log(`[${what} ${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);
const ok = (c, text) => { log(c ? 'ok  ' : 'FEHLER', text); if (!c) bad.push(text); };
const hook = (p, n) => { p.on('pageerror', (e) => { bad.push(`${n}: ${e.message}`); log(n, e.stack); }); p.on('dialog', (d) => d.accept().catch(() => {})); };
const mk = async (n) => { const c = await browser.newContext({ viewport: { width: 390, height: 664 } }); const p = await c.newPage(); hook(p, n); return p; };
const open = (p) => p.waitForFunction(() => document.querySelector('#veil').hidden && !document.querySelector('#game').hidden, null, { timeout: 60000 });
const isHost = async (p) => { await p.click('#menuBtn'); const r = !!(await p.$('[data-m=pause]')); await p.click('.sheetbox .close'); return r; };
const guess = async (p, v) => { await p.waitForSelector('#guessInput', { timeout: 9000 }); await p.fill('#guessInput', String(v)); await p.click('.gin .btn'); };
const chips = async (p) => { const n = (s) => Number(s.replace(/\D/g, '') || 0); const a = await p.$$eval('.seat:not(.out) .ch', (l) => l.map((x) => x.textContent)); return a.reduce((x, s) => x + n(s), 0) + n(await p.textContent('#sPot')); };
try {
  const N = { rebuy: 2, zeit: 3 }[what] || 4; const ps = [];
  for (let i = 0; i < N; i++) ps.push(await mk('S' + i));
  const [h, a, b, c] = ps;
  await h.goto(url); await h.click('#btnCreate'); await h.fill('#nameInput', 'Host'); await h.click('#joinBtn'); await h.waitForSelector('#lobby:not([hidden])'); const code = await h.textContent('#lobbyCode');
  for (const [i, p] of ps.entries()) if (i) { await p.goto(`${url}&raum=${code}`); await p.fill('#nameInput', 'Gast' + i); await p.click('#joinBtn'); await p.waitForSelector('#lobby:not([hidden])'); }
  if (process.env.SHOTS) await h.screenshot({ path: join(process.env.SHOTS, what + '-lobby.png'), fullPage: true });
  if (what === 'rebuy') { await h.fill('[name=startChips]', '100'); await h.check('[name=ante][value="100"]', { force: true }); }
  await h.click('#startBtn'); await Promise.all(ps.map(open));
  await Promise.all(ps.map((p, i) => guess(p, 100 + i)));
  if (what === 'rebuy') {
    const right = async (sel) => { for (let k = 0; k < 40; k++) { for (const p of ps) if (await p.$(sel)) return p; await wait(100); } throw new Error('nicht gefunden: ' + sel); };
    await h.waitForSelector('.sol.done', { timeout: 20000 }); await wait(400);
    const loser = await right('[data-r=rebuy]'); const other = loser === h ? a : h; ok(!(await other.$('[data-r=rebuy]')), 'nur der Verlierer bekommt Rebuy angeboten');
    if (process.env.SHOTS) await loser.screenshot({ path: join(process.env.SHOTS, 'rebuy.png') });
    await h.click('[data-next]'); await wait(500); ok(await h.isVisible('#game'), 'Partie wartet auf Entscheidung');
    await loser.click('[data-r=rebuy]'); await h.waitForSelector('#guessInput'); await wait(300); ok(await chips(h) === 300, `Summe nach Rebuy 300 (${await chips(h)})`);
  } else if (what === 'zeit') {
    // Niemand tippt etwas: Boss-Zeit und Antwortzeit laufen von selbst ab
    const first = await Promise.any(ps.map((p) => p.waitForSelector('[data-a=check]').then(() => p))); const s = Date.now();
    await first.waitForSelector('#game.urgent', { timeout: 9000 }); if (process.env.SHOTS) await first.screenshot({ path: join(process.env.SHOTS, 'urgent.png') });
    await h.waitForSelector('#reveal:not([hidden])', { timeout: 9000 }); const t1 = (Date.now() - s) / 1000; ok(t1 > 9 && t1 < 11, `Boss-Zeit ${t1.toFixed(1)} s, keine Erhöhung`);
    const s2 = Date.now(); await h.waitForSelector('#guessInput', { timeout: 17000 }); const t2 = (Date.now() - s2) / 1000; ok(t2 > 14 && t2 < 16, `Auflösung ${t2.toFixed(1)} s, dann automatisch weiter`);
    const s3 = Date.now(); await Promise.all(ps.map((p, i) => guess(p, 5 + i))); const boss = await Promise.any(ps.map((p) => p.waitForSelector('[data-a=check]').then(() => p))); ok(Date.now() - s3 < 2500, 'alle geschätzt: sofort weiter'); ok(boss !== first, 'Boss hat gewechselt');
    await boss.click('[data-n="100"]'); const s4 = Date.now(); await h.waitForSelector('#reveal:not([hidden])', { timeout: 10000 }); const t4 = (Date.now() - s4) / 1000; ok(t4 > 7 && t4 < 9, `Antwortzeit ${t4.toFixed(1)} s, dann gepasst`);
    await boss.getByText('Alle anderen haben gepasst').waitFor({ timeout: 3000 }); ok(true, 'Boss gewinnt kampflos');
  } else {
    // mitten in der Setzrunde: der Boss erhöht, einer geht mit, dann fällt der Host aus
    const boss = await Promise.any(ps.map((p) => p.waitForSelector('[data-a=check]', { timeout: 5000 }).then(() => p))); await boss.click('[data-n="200"]'); await wait(300);
    await ps.find((p) => p !== boss && p !== h).click('[data-a=call]');
    await wait(300); log('Pot vor Ausfall', await a.textContent('#sPot')); const s = Date.now(); let cdp;
    if (what === 'tab') await h.close();
    if (what === 'geht') { await h.click('#menuBtn'); await h.click('[data-m=leave]'); await h.click('.sheetbox .coral'); }
    if (what === 'schlaf') { cdp = await h.context().newCDPSession(h); await cdp.send('Debugger.enable'); cdp.send('Debugger.pause').catch(() => {}); h.evaluate(() => 1).catch(() => {}); }
    await a.getByText('Warte auf Host').waitFor({ timeout: 14000 }); const rest = [a, b, c];
    await Promise.all(rest.map(open)); const secs = (Date.now() - s) / 1000; log(`alle wieder im Spiel nach ${secs.toFixed(1)} s`);
    ok(what === 'geht' ? secs < 12 : secs >= 14 && secs < 35, 'Zeitpunkt der Übernahme');
    await wait(600); const hosts = await Promise.all(rest.map(isHost)); ok(hosts.filter(Boolean).length === 1 && hosts[0], `genau ein Host: ${hosts}`);
    ok(await a.textContent('#sPot') === (what === 'geht' ? '150' : '200') && (await a.textContent('#tRound')).startsWith('Frage 1/'), 'Einsätze zurück, gleiche Fragennummer'); ok(await chips(a) === (what === 'geht' ? 3000 : 4000), `Chipsumme ${await chips(a)}`);
    if (what !== 'geht') {
      let back = h;
      if (what === 'tab') { back = await h.context().newPage(); hook(back, 'alter Host'); await back.goto(`${url}&raum=${code}`); }
      else { log('Host wacht auf'); await cdp.send('Debugger.resume'); await cdp.send('Debugger.disable'); }
      const s2 = Date.now(); await back.waitForFunction(() => /raum=[A-Z]{4}2/.test(location.search) && document.querySelector('#veil').hidden && !document.querySelector('#game').hidden, null, { timeout: 60000 }); log(`alter Host zurück nach ${((Date.now() - s2) / 1000).toFixed(1)} s`);
      await wait(800); const all = [a, b, c, back]; const hs = await Promise.all(all.map(isHost)); ok(hs.filter(Boolean).length === 1 && !hs[3], `immer noch ein Host: ${hs}`);
      ok((await Promise.all(all.map((p) => p.textContent('.front .q')))).every((q, _, l) => q === l[0]), 'alle sehen dieselbe Frage'); ok(await chips(back) === 4000, 'Chipsumme 4000 beim alten Host');
    }
    const late = await mk('spät'); await late.goto(`${url}&raum=${code}`); await late.fill('#nameInput', 'Spät'); await late.click('#joinBtn'); await open(late); ok(true, 'alter Einladungslink führt zum neuen Host');
  }
} catch (e) { bad.push(e.message); log('ABBRUCH', e.message.slice(0, 400)); }
log(bad.length ? 'FEHLGESCHLAGEN' : 'ALLES OK'); await browser.close(); process.exit(bad.length ? 1 : 0);
