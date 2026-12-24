// Konfetti und fliegende Chips auf einem gemeinsamen Canvas über der Seite.
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const canvas = document.getElementById('fx');
const c = canvas.getContext('2d');
let parts = []; let running = false; let last = 0;

function size() {
  const r = Math.min(2, devicePixelRatio || 1);
  canvas.width = innerWidth * r; canvas.height = innerHeight * r;
  c.setTransform(r, 0, 0, r, 0, 0);
}

function start() {
  if (running) return;
  running = true; size(); last = performance.now();
  requestAnimationFrame(frame);
}

function frame(t) {
  const dt = Math.min(0.05, (t - last) / 1000); last = t;
  c.clearRect(0, 0, innerWidth, innerHeight);
  parts = parts.filter((p) => p.step(dt));
  if (parts.length) requestAnimationFrame(frame);
  else { running = false; c.clearRect(0, 0, innerWidth, innerHeight); }
}

const COLORS = ['#e9b949', '#ffe3a0', '#ff6b57', '#1fae7a', '#f6efe0', '#6aa5ff'];

export function confetti({ count = 90, x = innerWidth / 2, y = innerHeight * 0.35, power = 1 } = {}) {
  if (calm()) return;
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2; const v = (150 + Math.random() * 420) * power;
    const p = { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 260 * power, r: Math.random() * 6, w: 5 + Math.random() * 6, h: 3 + Math.random() * 4, s: Math.random() * 9 - 4.5, life: 2.2 + Math.random() * 1.4, color: COLORS[i % COLORS.length] };
    p.step = (dt) => {
      p.vy += 620 * dt; p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.s * dt; p.life -= dt;
      c.save(); c.globalAlpha = Math.min(1, Math.max(0, p.life)); c.translate(p.x, p.y); c.rotate(p.r);
      c.fillStyle = p.color; c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 1.7)) + 1); c.restore();
      return p.life > 0 && p.y < innerHeight + 30;
    };
    parts.push(p);
  }
  start();
}

const mid = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };

export function flyChips(from, to, { count = 6, color = '#e9b949' } = {}) {
  if (!from || !to || calm()) return;
  const [x0, y0] = mid(from); const [x1, y1] = mid(to);
  for (let i = 0; i < count; i++) {
    let t = -i * 0.06; const dx = Math.random() * 22 - 11; const dy = Math.random() * 16 - 8;
    parts.push({ step(dt) {
      t += dt / 0.55;
      if (t < 0) return true;
      const k = Math.min(1, t); const e = 1 - (1 - k) ** 3;
      const x = x0 + (x1 + dx - x0) * e; const y = y0 + (y1 + dy - y0) * e - Math.sin(Math.PI * e) * 46;
      c.beginPath(); c.arc(x, y, 7, 0, 7); c.fillStyle = color; c.fill();
      c.setLineDash([3.2, 3.2]); c.lineWidth = 2.4; c.strokeStyle = '#fff8e6'; c.beginPath(); c.arc(x, y, 5.6, 0, 7); c.stroke(); c.setLineDash([]);
      return t < 1.12;
    } });
  }
  start();
}
