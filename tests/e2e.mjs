// Browsertest: node tests/e2e.mjs  (braucht Playwright, "peer" und freie lokale Ports, Standard 8123 und 9123)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
const require = createRequire(process.env.E2E_MODULES || import.meta.url);
const { chromium } = createRequire(import.meta.url)('playwright');
const { PeerServer } = require('peer');
const root = new URL('..', import.meta.url).pathname; const shots = process.env.SHOTS || join(root, 'shots'); mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const PORT = Number(process.env.PORT || 8123);
const base = process.env.BASE || `http://127.0.0.1:${PORT}/all-in-geschaetzt/?peerport=${PORT + 1000}&mqttport=9`;
http.createServer((q, r) => { try { let p = decodeURIComponent(q.url.split('?')[0]).replace('/all-in-geschaetzt/', ''); if (!p) p = 'index.html'; const b = readFileSync(join(root, p)); r.writeHead(200, { 'content-type': types[extname(p)] || 'text/plain' }); r.end(b); } catch { r.writeHead(404); r.end(); } }).listen(PORT, '127.0.0.1');
PeerServer({ port: PORT + 1000, host: '127.0.0.1', path: '/' });
const N = Number(process.env.N || 3); const MODE = process.env.MODE || 'schnell';
const size = { width: Number(process.env.W || 390), height: Number(process.env.H || 664) };
const browser = await chromium.launch(); const pages = []; const errors = [];
const NAMES = ['Mia', 'Jonas', 'Ayşe', 'Maximilian der', 'Tom', 'Lena', 'Kai', 'Zoé', 'Bernd', 'Finn'];
const log = (...a) => console.log(...a); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (p, n) => p.screenshot({ path: join(shots, n + '.png') });
async function open(i, url) {
  const c = await browser.newContext({ viewport: size, hasTouch: true, isMobile: size.width < 700, deviceScaleFactor: 1 }); const p = await c.newPage();
  p.on('pageerror', (e) => errors.push(`${i}: ${e.message}`)); p.on('console', (m) => m.type() === 'error' && !m.text().includes(':9/mqtt') && errors.push(`${i}: ${m.text()}`));
  await p.goto(url); return p;
}
async function noScroll(p, tag) {
  const o = await p.evaluate(() => { const bad = []; const d = document.documentElement; if (d.scrollHeight > innerHeight + 1 || d.scrollWidth > innerWidth + 1) bad.push(`Seite ${d.scrollWidth}x${d.scrollHeight}`); const c = document.querySelector('#controls'); if (document.querySelector('#panel').getBoundingClientRect().right > innerWidth + 1) bad.push('Breite'); if (c.scrollHeight > c.clientHeight + 1) bad.push(`Bedienfeld ${c.scrollHeight}>${c.clientHeight}`); const f = document.querySelector('.front'); if (f.scrollHeight > f.clientHeight + 1 && getComputedStyle(document.querySelector('#qcard')).opacity === '1') bad.push(`Karte ${f.scrollHeight}>${f.clientHeight}`); return bad; });
  if (o.length) errors.push(`Überlauf ${tag}: ${o}`);
}
const host = await open(0, base); await shot(host, '01-start');
await host.click('#btnCreate'); await host.fill('#nameInput', NAMES[0]); await shot(host, '02-name'); await host.click('#joinBtn');
await host.waitForSelector('#lobby:not([hidden])'); const code = await host.textContent('#lobbyCode'); log('Raum', code); pages.push(host);
// falscher Code
const wrong = await open('x', base + '&raum=ZZZZ'); await wrong.fill('#nameInput', 'Irrtum'); await wrong.click('#joinBtn');
await wrong.getByText('Raum nicht gefunden').waitFor({ timeout: 35000 }); await shot(wrong, '03-falscher-code'); await wrong.context().close(); errors.length = 0;
for (let i = 1; i < N; i++) { const p = await open(i, base + '&raum=' + code); await p.fill('#nameInput', NAMES[i]); await p.click('#joinBtn'); await p.waitForSelector('#lobby:not([hidden])', { timeout: 20000 }); pages.push(p); }
await host.waitForFunction((n) => document.querySelectorAll('#lobbyPlayers li').length === n, N);
if (MODE === 'klassisch') await host.click('text=Klassisch');
await host.fill('[name=rebuys]', '0'); await host.locator('[name=rebuys]').blur();
if (process.env.CHIPS) { await host.fill('[name=startChips]', process.env.CHIPS); await host.locator('[name=startChips]').blur(); }
await host.screenshot({ path: join(shots, '04-lobby.png'), fullPage: true }); await shot(pages[1], '05-lobby-gast');
await host.click('#startBtn');
if (process.env.EXTRA) {
  await host.waitForSelector('#guessInput'); const q1 = await host.textContent('.front .q');
  await host.click('#menuBtn'); await host.click('[data-m=pause]'); await pages[1].getByText('Der Host hat die Partie angehalten').waitFor({ timeout: 5000 });
  await host.click('text=Weiterspielen'); await pages[1].waitForFunction(() => document.querySelector('#veil').hidden);
  await host.click('#menuBtn'); await shot(host, '16-menue'); await host.click('[data-m=skip]'); await wait(1500);
  const q2 = await pages[1].textContent('.front .q'); if (q1 === q2) errors.push('Überspringen wirkt nicht'); log('Pause und Überspringen ok, Pot', await host.textContent('#sPot'));
  const late = await open('spät', base + '&raum=' + code); await late.fill('#nameInput', 'Spätkommer'); await late.click('#joinBtn'); await late.waitForSelector('#game:not([hidden])', { timeout: 20000 }); log('Zuschauer:', await late.textContent('#controls'));
  await host.click('#menuBtn'); await host.locator('[data-k]').last().click(); await host.click('.sheetbox .coral'); await late.getByText('Du wurdest entfernt').waitFor({ timeout: 5000 }); log('Entfernen ok'); await late.context().close();
}
let did = {}; const once = async (k, fn) => { if (!did[k]) { did[k] = 1; await fn(); } };
const st = (p) => p.evaluate(() => ({ end: !document.querySelector('#end').hidden, veil: !document.querySelector('#veil').hidden, guess: !!document.querySelector('#guessInput'), bet: !!document.querySelector('[data-a=fold]'), reveal: !document.querySelector('#reveal').hidden, done: !!document.querySelector('.sol.done'), round: document.querySelector('#tRound').textContent }));
const deadline = Date.now() + Number(process.env.MAXMS || 420000); let last = '';
while (Date.now() < deadline) {
  const s = await st(host); if (s.end) break;
  if (s.round !== last) { last = s.round; log(s.round); }
  let hostTurnWaits = false;
  for (const [i, p] of pages.entries()) {
    const x = await st(p); if (x.veil) continue;
    try {
      if (x.guess) {
        if (i === 0) { await wait(1300); await once('g', async () => { await p.click('[data-k="1"]'); await p.click('[data-k="000"]'); await wait(200); await noScroll(p, 'Schätzen'); await shot(p, '06-schaetzen'); await p.click('[data-k=C]'); }); }
        for (const ch of String(1 + Math.floor(Math.random() * 3000))) await p.click(`[data-k="${ch}"]`, { timeout: 1500 });
        await p.click('.gin .btn', { timeout: 1500 });
        if (i === 1) await once('reloadP', async () => { await wait(500); const before = await p.textContent('#sGuess'); const ch = await p.textContent('#sChips'); await p.reload(); await p.waitForSelector('#game:not([hidden])', { timeout: 25000 }); await wait(500); const a = await p.textContent('#sGuess'); const c2 = await p.textContent('#sChips'); log('Spieler neu geladen:', before, '->', a, ch, '->', c2); if (a !== before || c2 !== ch) errors.push('Reload Spieler verliert Daten'); });
      } else if (x.bet) {
        await wait(650); await noScroll(p, 'Setzen');
        await once('b', async () => { await shot(p, '07-setzen'); if (await p.$('[data-q]')) { await p.click('.quick .ai'); await shot(p, '08-allin-gewaehlt'); await p.click('.quick button'); } });
        if (last === 'Runde 2') await once('reloadH', async () => { const b4 = await host.textContent('#sPot'); await host.reload(); const v = pages.find((q) => q !== host); await v.getByText('Warte auf Host').waitFor({ timeout: 15000 }).then(() => shot(v, '09-warte-auf-host')).catch(() => log('(Host war schneller zurück als die Meldung)')); await host.waitForSelector('#game:not([hidden])', { timeout: 40000 }); await host.waitForFunction(() => document.querySelector('#veil').hidden, null, { timeout: 30000 }); log('Host neu geladen, Pot', b4, '->', await host.textContent('#sPot')); if (b4 !== await host.textContent('#sPot')) errors.push('Host verliert Stand'); for (const q of pages) await q.waitForFunction(() => document.querySelector('#veil').hidden, null, { timeout: 30000 }); });
        const can = await p.$('[data-q]'); const r = process.env.CALM ? 0.7 : Math.random(); if (await host.$$eval('.front .hints li', (l) => l.length) === 2) await once('hints', async () => { await wait(700); await noScroll(p, 'Hinweise'); await shot(p, '15-hinweise'); });
        if (can && r < 0.3) { await p.click('.quick .ai', { timeout: 1500 }); await p.click('[data-a=raise]', { timeout: 1500 }); await wait(500); await once('splash', () => shot(host, '10-allin')); }
        else if (can && r < 0.5) { await p.click('.quick button:nth-child(2)', { timeout: 1500 }); await p.click('[data-a=raise]', { timeout: 1500 }); }
        else if (r < 0.6 && await p.$('[data-a=call]')) await p.click('[data-a=fold]', { timeout: 1500 });
        else await p.click('.acts .btn:nth-child(2)', { timeout: 1500 });
        await wait(250); if (N > 3) await once('table', () => shot(host, '11-tisch'));
      }
    } catch (e) { if (!/Timeout/.test(e.message)) throw e; }
  }
  if (s.done) { await wait(700); const fold = /gepasst\./.test(await host.textContent('#controls')); await once(fold ? 'fold' : 'show', async () => { await noScroll(host, 'Aufdecken'); await shot(host, fold ? '13-kampflos' : '12-aufgedeckt'); }); await host.click('#controls .btn', { timeout: 1500 }).catch(() => {}); }
  await wait(200);
}
const ended = (await st(host)).end; log('Partie zu Ende:', ended); if (!ended && !process.env.PARTIAL) errors.push('Partie nicht beendet');
if (ended) { await wait(1500); await host.screenshot({ path: join(shots, '14-ende.png'), fullPage: true }); log((await host.textContent('#stats')).slice(0, 300)); await host.click('#againBtn'); await pages[1].waitForSelector('#lobby:not([hidden])'); await host.click('#startBtn'); await wait(900); await pages[1].waitForSelector('#guessInput'); log('Nochmal spielen klappt'); }
log(errors.length ? 'FEHLER:\n' + errors.join('\n') : 'Keine Fehler'); await browser.close(); process.exit(errors.length ? 1 : 0);
