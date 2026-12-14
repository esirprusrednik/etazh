// Эффекты морского боя: взрывы, всплески, огонь, дым, тряска и вспышки. Почти всё рисуется частицами; взрыв и столб воды — раскадровки.
// Экран боя перерисовывается целиком (innerHTML) каждую секунду, поэтому эффекты живут отдельно — на одном холсте
// поверх страницы, и перерисовка их не обрывает. Клетки находим по их месту на экране в момент выстрела.
// Спокойный вариант (см. still ниже): огонь, дым, взрыв и всплеск видны, но без сильной тряски, вспышек во весь экран,
// замедления и «кино», и частиц вдвое меньше.

// Спокойный режим включает сам человек в профиле («Спокойные эффекты в бою»). Системную настройку «уменьшить движение»
// бой не слушает: на части телефонов она включается сама (экономия батареи), и люди видели урезанный бой, не зная почему
const still = () => document.body.classList.contains('calm');
const R = Math.random;
const rnd = (a, b) => a + R() * (b - a);
const TAU = Math.PI * 2;
const MAX = 900;

let cv = null; let ctx = null; let raf = 0; let dpr = 1;
let parts = [];
let timers = [];
let active = false;
let lastFresh = null;
let lastWin = null;
let ambientAt = 0;
// Подбитые, но не потопленные палубы: на каждой горит своё пламя и стоит столб дыма — пока бой не кончится или корабль не утонет
let burning = [];
let fireT = 0;
let last = 0;
// Погода: когда в следующий раз ударит молния
const due = { bolt: 0 };
// Частицы, которые рождаются прямо во время кадра (дым за снарядом, брызги за дельфином): добавляются после прохода
let born = [];
const addLate = (p) => { p.t = 0; born.push(p); };
// Замедление: в момент гибели корабля время эффектов на полсекунды течёт втрое медленнее
let slowUntil = 0;
// «Кино»: чёрные полосы сверху и снизу, виньетка и лёгкий наезд на поле — на гибель корабля
let cine = null;
function cinema(ms) {
  if (still()) return;
  if (!cine) { cine = document.createElement('div'); cine.className = 'cine'; cine.setAttribute('aria-hidden', 'true'); cine.innerHTML = '<i></i><i></i><b></b>'; document.body.appendChild(cine); }
  cine.classList.add('on'); document.body.classList.add('fx-kill');
  clearTimeout(cinema.t); cinema.t = setTimeout(() => { cine.classList.remove('on'); document.body.classList.remove('fx-kill'); }, ms);
}
function punch() { if (still()) return; const b = document.body; b.classList.remove('fx-punch'); void b.offsetWidth; b.classList.add('fx-punch'); clearTimeout(punch.t); punch.t = setTimeout(() => b.classList.remove('fx-punch'), 260); }

function ensure() {
  if (cv) return;
  cv = document.createElement('canvas');
  cv.className = 'seafx';
  cv.setAttribute('aria-hidden', 'true');
  document.body.appendChild(cv);
  ctx = cv.getContext('2d');
  size();
  window.addEventListener('resize', size);
}
function size() {
  if (!cv) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(window.innerWidth * dpr);
  cv.height = Math.round(window.innerHeight * dpr);
}

// Частица живёт в координатах страницы: прокрутка её не сдвигает относительно поля
function add(p) {
  if (p.k === 'veil' && still()) return;
  if (parts.length >= MAX) parts.splice(0, parts.length - MAX + 1);
  p.t = 0; p.x += window.scrollX; p.y += window.scrollY;
  parts.push(p);
}
const later = (ms, fn) => { timers.push(setTimeout(() => { if (active) fn(); }, ms)); };

// ---------- клубы: огонь, дым, водяная пыль ----------
// Вместо пластилиновых кадров — сотни мягких пятен, каждое живёт своей жизнью: пламя дрожит, дым сносит ветром,
// вода встаёт столбом и опадает. Пятно нарисовано один раз на маленьком холсте, дальше только масштаб и прозрачность
const BLOB = {};
function blob(kind) {
  if (BLOB[kind]) return BLOB[kind];
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  const stops = {
    fire: [[0, 'rgba(255,248,214,1)'], [0.3, 'rgba(255,186,70,.9)'], [0.65, 'rgba(236,84,14,.4)'], [1, 'rgba(150,20,0,0)']],
    smoke: [[0, 'rgba(34,34,40,.95)'], [0.5, 'rgba(46,46,54,.55)'], [1, 'rgba(56,56,64,0)']],
    mist: [[0, 'rgba(250,253,255,1)'], [0.45, 'rgba(226,241,255,.6)'], [1, 'rgba(206,230,255,0)']]
  }[kind];
  for (const [o, col] of stops) gr.addColorStop(o, col);
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return (BLOB[kind] = c);
}
// Ветер: медленно гуляет и иногда меняет направление — дым от всех пожаров тянет в одну сторону
const wind = (s) => (0.42 + 0.3 * Math.sin(performance.now() / 6100) + 0.18 * Math.sin(performance.now() / 2300 + 1.7)) * s;
const puff = (kind, o) => add({ k: 'puff', kind, ...o });

// ---------- что где на экране ----------
const boardEl = (pre) => document.querySelector(`.board-wrap.${pre === 'o' ? 'opp' : 'me'} .board`);
function cellAt(pre, x, y) {
  const b = boardEl(pre);
  if (!b) return null;
  const el = b.children[y * 10 + x];
  if (!el || !el.classList.contains('bc')) return null;
  const r = el.getBoundingClientRect();
  return { el, cx: r.left + r.width / 2, cy: r.top + r.height / 2, s: r.width };
}
// Все клетки потопленного корабля: идём от клетки по соседям с тем же состоянием
function shipCells(pre, x, y) {
  const seen = new Set([x * 10 + y]); const out = [[x, y]]; const q = [[x, y]];
  while (q.length) {
    const [a, b] = q.pop();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = a + dx; const ny = b + dy; const k = nx * 10 + ny;
      if (nx < 0 || ny < 0 || nx > 9 || ny > 9 || seen.has(k)) continue;
      const c = cellAt(pre, nx, ny);
      if (c && c.el.classList.contains('sunk')) { seen.add(k); out.push([nx, ny]); q.push([nx, ny]); }
    }
  }
  return out;
}

// ---------- вода: волны, пена, качка ----------
// Волна — не тонкий кружок, а гребень с тенью перед ним: расходится быстро и затухает, как круг от брошенного камня.
// Смотрим на воду под углом, поэтому круг сплюснут. За край поля волна не выходит
function waves(c, reach, n = 3) {
  const b = c.el && c.el.parentElement ? c.el.parentElement.getBoundingClientRect() : null;
  const clip = b ? { l: b.left + window.scrollX, t: b.top + window.scrollY, w: b.width, h: b.height } : null;
  // Мультяшная рябь: один-два толстых прерывистых круга, которые быстро расходятся и тают. Тонкие ровные кольца смотрелись чертежом
  for (let i = 0; i < Math.min(n, 2); i++) add({ k: 'wave', x: c.cx, y: c.cy, R: Math.min(reach, 2.1) * c.s * (1 - i * 0.34), w: Math.max(2.6, c.s * 0.17) * (1 - i * 0.2), life: 0.75 + i * 0.2, delay: 0.05 + i * 0.16, ph: rnd(0, TAU), clip });
}
// Пена на месте падения: белое пятно расползается и тает
const foam = (c, k = 1) => add({ k: 'foam', x: c.cx, y: c.cy, R: c.s * 0.95 * k, life: 2.2, delay: 0.25 });
// Корабли рядом качает волной: чем ближе к месту падения, тем сильнее. Класс живёт до следующей перерисовки экрана — этого хватает
function rock(c, reach = 3.6) {
  if (still()) return;
  for (const el of document.querySelectorAll('.b-stage .board .ship-slot.spr')) {
    const r = el.getBoundingClientRect(), d = Math.hypot(r.left + r.width / 2 - c.cx, r.top + r.height / 2 - c.cy);
    if (d > c.s * reach) continue;
    el.style.setProperty('--rk', (1 - d / (c.s * reach)).toFixed(2));
    el.style.setProperty('--rkd', Math.round(d / c.s * 70) + 'ms'); // волна доходит не сразу
    el.classList.remove('rock'); void el.offsetWidth; el.classList.add('rock');
  }
}

// ---------- кадры: взрыв и столб воды ----------
// Две раскадровки по 16 кадров с прозрачным фоном, соседние кадры перетекают друг в друга.
// Не загрузились (нет сети, старый кэш) — эффект остаётся прежним, из одних частиц
const SHEET = {};
function sheet(name) {
  if (SHEET[name]) return SHEET[name].ok ? SHEET[name].img : null;
  const img = new Image(); const rec = (SHEET[name] = { img, ok: false });
  img.onload = () => { rec.ok = true; };
  img.src = `/art/sea/${name}.webp`;
  return null;
}
// ax, ay — какая точка кадра ложится на (x, y): у взрыва середина, у всплеска — основание столба
const flip = (name, o) => { const img = sheet(name); if (img) add({ k: 'flip', img, ...o }); return !!img; };

// ---------- эффекты ----------
// Туман войны над клеткой расходится от выстрела: клубы разлетаются в стороны и тают
function fogPuff(c) {
  const s = c.s;
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU + rnd(-0.3, 0.3), v = rnd(1.1, 2.3) * s;
    puff('mist', { x: c.cx + Math.cos(a) * s * 0.2, y: c.cy + Math.sin(a) * s * 0.2, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.8, drag: 2.8, r: rnd(0.4, 0.6) * s, grow: rnd(0.3, 0.6) * s, life: rnd(0.55, 0.9), a: 0.9 });
  }
}
function splash(c) {
  const s = c.s;
  add({ k: 'glow', x: c.cx, y: c.cy, r: s * 0.9, life: 0.22, col: '200,230,255', a: 0.5 });
  // столб: плотный у воды, выше — рассыпается в пыль и опадает
  const col = flip('splash', { x: c.cx, y: c.cy, size: s * 4.3, ax: 0.5, ay: 0.83, life: 0.95, a: 1 });
  // Столб нарисован (мультяшная раскадровка) — водяная пыль из частиц к нему не идёт, она остаётся только запасным вариантом
  for (let i = 0; i < (col ? 0 : 24); i++) {
    const up = rnd(3, 6.4) * s, side = rnd(-0.5, 0.5) * s;
    puff('mist', { x: c.cx + rnd(-0.14, 0.14) * s, y: c.cy, vx: side, vy: -up, g: 10 * s, r: rnd(0.2, 0.4) * s, grow: rnd(0.15, 0.4) * s, life: rnd(0.6, 1.05), a: 1, delay: i * 0.006 });
  }
  for (let i = 0; i < 16; i++) {
    const a = rnd(-Math.PI * 0.93, -Math.PI * 0.07); const v = rnd(60, 210) * (s / 30);
    add({ k: 'drop', x: c.cx + rnd(-3, 3), y: c.cy, vx: Math.cos(a) * v * 0.6, vy: Math.sin(a) * v, g: 560 * (s / 30), life: rnd(0.45, 0.9), r: rnd(1, 2.4) * (s / 30) });
  }
  // корона: брызги разлетаются кольцом вокруг столба
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * TAU + rnd(-0.15, 0.15), v = rnd(1.6, 3) * s;
    add({ k: 'drop', x: c.cx + Math.cos(a) * s * 0.2, y: c.cy + Math.sin(a) * s * 0.1, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.5 - rnd(2.2, 3.6) * s, g: 13 * s, life: rnd(0.45, 0.75), r: rnd(1.2, 2.6) * (s / 30), delay: 0.03 });
  }
  // волны расходятся по воде, на месте падения остаётся пена
  waves(c, 2.6); foam(c);
  if (!col) for (let i = 0; i < 5; i++) puff('mist', { x: c.cx + rnd(-0.3, 0.3) * s, y: c.cy + rnd(-0.1, 0.12) * s, vx: rnd(-0.2, 0.2) * s, vy: 0, r: rnd(0.2, 0.3) * s, grow: 0.3 * s, life: rnd(0.9, 1.4), a: 0.4, delay: 0.3 });
}

function boom(c, power0 = 1) {
  const power = power0 * (still() ? 0.5 : 1), s = c.s * power0, k = c.s / 30;
  add({ k: 'glow', x: c.cx, y: c.cy, r: s * 2.1, life: 0.18, col: '255,226,170', a: 0.8 });
  add({ k: 'ring', x: c.cx, y: c.cy, r: s * 0.2, vr: s * 4.2, life: 0.4, w: 3, col: '255,214,150' });
  if (c.el) waves(c, 2.2 * power0, 2);
  // огненный шар: рвётся в стороны и сразу уходит вверх
  const ball = flip('boom', { x: c.cx, y: c.cy - s * 0.2, size: s * 3.9, ax: 0.5, ay: 0.5, life: 0.9, a: 1, vy: -s * 0.35, vx: 0 });
  // Взрыв нарисован целиком, с дымом: огонь и чёрный дым из частиц — только запасной вариант
  for (let i = 0; i < Math.round((ball ? 0 : 14) * power); i++) {
    const a = rnd(0, TAU), v = rnd(0.6, 2.6) * s;
    puff('fire', { x: c.cx + rnd(-0.1, 0.1) * s, y: c.cy + rnd(-0.1, 0.1) * s, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.7 - 0.9 * s, drag: 3.4, r: rnd(0.32, 0.6) * s, grow: -0.25 * s, life: rnd(0.28, 0.6), a: 1, add: true });
  }
  // чёрный дым поднимается следом и уходит по ветру
  for (let i = 0; i < Math.round((ball ? 0 : 9) * power); i++) {
    puff('smoke', { x: c.cx + rnd(-0.3, 0.3) * s, y: c.cy + rnd(-0.2, 0.1) * s, vx: rnd(-0.5, 0.5) * s + wind(c.s), vy: -rnd(0.7, 1.7) * s, drag: 1.1, r: rnd(0.24, 0.4) * s, grow: rnd(0.8, 1.3) * s, life: rnd(0.9, 1.7), a: 0.55, delay: rnd(0.05, 0.25) });
  }
  for (let i = 0; i < Math.round((ball ? 6 : 14) * power); i++) {
    const a = rnd(0, TAU); const v = rnd(120, 420) * k;
    add({ k: 'spark', x: c.cx, y: c.cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, g: 480, drag: 2.2, life: rnd(0.3, 0.75), w: rnd(1, 2.2) });
  }
  // обломки летят по дуге и падают в воду
  for (let i = 0; i < Math.round(6 * power); i++) {
    add({ k: 'chip', x: c.cx, y: c.cy, vx: rnd(-2.6, 2.6) * c.s, vy: -rnd(2.2, 5) * c.s, g: 11 * c.s, life: rnd(0.5, 0.9), r: rnd(1.2, 2.6) * k, rot: rnd(0, TAU), vrot: rnd(-14, 14) });
  }
}

// Снаряд летит по дуге. Свой — от моего флота (маленькое поле внизу), чужой — из-за верхнего края экрана.
// У стрелка — дульная вспышка и клуб дыма, под снарядом по воде бежит тень, за ним тянется огненный след и дымок.
// FLIGHT — полёт чужого снаряда; свой летит дольше (FLIGHT_MS): его запускает нажатие, а исход показывается, когда он долетит
const FLIGHT = 0.5;
export const FLIGHT_MS = 720;
function tracer(c, mine, life = FLIGHT) {
  let fromX = c.cx + rnd(-60, 60), fromY = mine ? window.innerHeight - 24 : -20;
  if (mine) {
    const mb = document.querySelector('.b-stage.play .b-mini-board .board');
    if (mb) { const r = mb.getBoundingClientRect(); if (r.top > c.cy + 40) { fromX = r.left + r.width * rnd(0.3, 0.7); fromY = r.top + r.height * 0.35; } const box = mb.closest('.b-mini2') || mb; if (!still()) { box.classList.remove('recoil'); void box.offsetWidth; box.classList.add('recoil'); } }
    // дульная вспышка, сноп искр вперёд и клуб порохового дыма
    add({ k: 'glow', x: fromX, y: fromY, r: 70, life: 0.2, col: '255,232,170', a: 1 });
    for (let i = 0; i < 9; i++) puff('fire', { x: fromX, y: fromY, vx: rnd(-90, 90), vy: -rnd(120, 420), drag: 5, r: rnd(7, 13), grow: -6, life: rnd(0.16, 0.34), a: 1, add: true });
    for (let i = 0; i < 6; i++) puff('smoke', { x: fromX + rnd(-8, 8), y: fromY + rnd(-6, 6), vx: rnd(-30, 30) + wind(30), vy: -rnd(20, 70), drag: 1.5, r: rnd(8, 12), grow: rnd(18, 30), life: rnd(0.7, 1.2), a: 0.4, delay: rnd(0, 0.1) });
    for (let i = 0; i < 8; i++) add({ k: 'spark', x: fromX, y: fromY, vx: rnd(-120, 120), vy: -rnd(160, 420), g: 500, drag: 2.4, life: rnd(0.25, 0.5), w: rnd(1, 2) });
  }
  const dist = Math.hypot(c.cx - fromX, c.cy - fromY);
  add({ k: 'shell', x: fromX, y: fromY, x0: fromX, y0: fromY, tx: c.cx, ty: c.cy, h: Math.min(260, dist * 0.42 + 50), s: Math.max(22, c.s), life });
}
// Мой залп: снаряд уходит к клетке сразу по нажатию. Возвращает, сколько миллисекунд он летит, — экран боя
// показывает исход выстрела, когда снаряд долетел, и тогда взрыв или всплеск идут уже без второго снаряда
let flown = null;
export function seaFxVolley(el) {
  if (!el || !el.getBoundingClientRect) return 0;
  ensure(); active = true;
  const r = el.getBoundingClientRect();
  tracer({ cx: r.left + r.width / 2, cy: r.top + r.height / 2, s: r.width }, true, FLIGHT_MS / 1000);
  flown = { key: `o:${el.dataset.x},${el.dataset.y}`, until: performance.now() + FLIGHT_MS + 2500 };
  kick();
  return FLIGHT_MS;
}

function shake(level, quiet) {
  if (still() && level === 2) level = 1;
  const b = document.body;
  b.classList.remove('fx-shake-s', 'fx-shake-l');
  void b.offsetWidth;
  b.classList.add(level === 2 ? 'fx-shake-l' : 'fx-shake-s');
  clearTimeout(shake.t);
  shake.t = setTimeout(() => b.classList.remove('fx-shake-s', 'fx-shake-l'), level === 2 ? 620 : 340);
  // quiet — тряска от живности и грома: экран вздрагивает, но телефон не вибрирует
  if (!quiet) try { if (navigator.vibrate) navigator.vibrate(level === 2 ? [30, 40, 90] : 25); } catch { /* вибрации нет — не беда */ }
}

function fireworks() {
  if (still()) return;
  const W = window.innerWidth; const H = window.innerHeight;
  for (let n = 0; n < 6; n++) later(n * 260, () => {
    const x = rnd(W * 0.15, W * 0.85); const y = rnd(H * 0.15, H * 0.5);
    const hue = Math.floor(rnd(0, 360));
    add({ k: 'glow', x, y, r: 90, life: 0.25, col: '255,255,255', a: 0.6 });
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * TAU + rnd(-0.06, 0.06); const v = rnd(90, 250);
      add({ k: 'star', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 150, drag: 1.5, life: rnd(0.8, 1.4), hue: hue + rnd(-20, 20), w: rnd(1.6, 2.8) });
    }
  });
}

function impact(pre, x, y) {
  const c = cellAt(pre, x, y);
  if (!c) return;
  const cls = c.el.classList;
  if (cls.contains('auto')) return;   // клетки вокруг потопленного корабля закрываются сами — без выстрела
  const mine = pre === 'o';
  // Мини-карта (клетка меньше 16 px): полный взрыв закрыл бы её целиком — только вспышка, кольцо и лёгкая тряска
  if (c.s < 16) {
    const hit = !cls.contains('miss');
    // чужой снаряд приходит из-за верхнего края — на маленьком поле тоже видно, откуда прилетело
    tracer(c, mine, 0.42);
    later(420, () => {
    add({ k: 'glow', x: c.cx, y: c.cy, r: c.s * (hit ? 2.2 : 1.4), life: 0.25, col: hit ? '255,214,150' : '220,240,255', a: 0.8 });
    add({ k: 'ring', x: c.cx, y: c.cy, r: c.s * 0.2, vr: c.s * 5, life: 0.4, w: 1.6, col: hit ? '255,214,150' : '220,240,255' });
    if (hit) shake(cls.contains('sunk') ? 2 : 1);
    });
    return;
  }
  const landed = flown && flown.key === `${pre}:${x},${y}` && performance.now() < flown.until;
  if (landed) flown = null; else tracer(c, mine);
  later(landed ? 0 : FLIGHT * 1000, () => {
    const c2 = cellAt(pre, x, y) || c;
    rock(c2, cls.contains('miss') ? 3 : 4.2);
    if (mine) fogPuff(c2);
    if (cls.contains('miss')) { splash(c2); punch(); return; }
    if (cls.contains('sunk')) {
      const cells = shipCells(pre, x, y);
      boom(c2, 1.35); shake(2);
      add({ k: 'veil', x: 0, y: 0, life: 0.3, col: '255,236,200', a: 0.34 });
      if (!still()) slowUntil = performance.now() + 620;
      cinema(2900);
      add({ k: 'ring', x: c2.cx, y: c2.cy, r: c2.s * 0.5, vr: c2.s * 4.6, life: 0.7, w: 3, col: '255,226,120' });
      cells.forEach(([a, b], i) => later(90 + i * 110, () => { const cc = cellAt(pre, a, b); if (cc) { boom(cc, 1.05); if (i % 2 === 0) shake(1); } }));
      // Когда отгремели взрывы, корабль уходит под воду: над ним кипит пена, идут пузыри, расходятся круги.
      // На воде остаётся тёмное масляное пятно и редкий дымок
      const kAt = 250 + cells.length * 110;
      later(kAt, () => {
        const pts = cells.map(([a, b]) => cellAt(pre, a, b)).filter(Boolean); if (!pts.length) return;
        const kx = pts.reduce((t, q) => t + q.cx, 0) / pts.length, ky = pts.reduce((t, q) => t + q.cy, 0) / pts.length, cs = pts[0].s;
        for (const q of pts) {
          // белый пар: раскалённый корпус уходит в воду — клубы поднимаются над каждой клеткой, пока корабль тонет
          for (let i = 0; i < 9; i++) puff('mist', { x: q.cx + rnd(-0.4, 0.4) * cs, y: q.cy + rnd(-0.3, 0.3) * cs, vx: rnd(-0.3, 0.3) * cs + wind(cs) * 0.4, vy: -rnd(0.5, 1.3) * cs, drag: 1.2, r: rnd(0.22, 0.36) * cs, grow: rnd(0.45, 0.8) * cs, life: rnd(0.9, 1.6), a: 0.95, delay: rnd(0.5, 1.9) });
          // пузыри со дна: круглые белые шарики, а не пачка тонких колец
          for (let i = 0; i < 5; i++) add({ k: 'drop', x: q.cx + rnd(-0.35, 0.35) * cs, y: q.cy + rnd(-0.25, 0.25) * cs, vx: rnd(-6, 6), vy: -rnd(8, 22), g: 0, life: rnd(0.5, 0.9), r: rnd(2, 3.6) * (cs / 30), col: '255,255,255', delay: rnd(0.1, 1.6) });
          for (let i = 0; i < 4; i++) add({ k: 'drop', x: q.cx + rnd(-0.4, 0.4) * cs, y: q.cy, vx: rnd(-20, 20), vy: -rnd(40, 130), g: 340, life: rnd(0.4, 0.8), r: rnd(1.1, 2.2), col: '235,246,255', delay: rnd(0, 0.9) });
        }
        waves({ cx: kx, cy: ky, s: cs, el: pts[0].el }, 2.1, 2); rock({ cx: kx, cy: ky, s: cs }, 6);
        if (cs >= 16) add({ k: 'slick', x: kx, y: ky, rx: cs * (0.5 + cells.length * 0.42), ry: cs * 0.42, life: 7, delay: 0.9 });
        later(430, () => shake(1, true));
      });
      return;
    }
    boom(c2, 1); shake(1); punch();
  });
}

// Постоянный огонь и дым на подбитых палубах, блики на воде
function ambient() {
  const hits = document.querySelectorAll('.board .bc.hit, .board .bc.sunk');
  let n = 0;
  burning = [];
  for (const el of hits) {
    if (++n > 28) break;
    const r = el.getBoundingClientRect();
    if (r.bottom < -40 || r.top > window.innerHeight + 40) continue;
    const s = r.width; const cx = r.left + s / 2; const cy = r.top + s / 2;
    const sunk = el.classList.contains('sunk');
    if (!sunk) {
      burning.push({ x: cx, y: cy, s });
      const big = s >= 16;
      // пламя: два-три языка за такт, у основания шире, кверху сходит на нет
      for (let i = 0; i < (big ? 5 : 1); i++) puff('fire', { x: cx + rnd(-0.2, 0.2) * s, y: cy + rnd(-0.06, 0.08) * s, vx: rnd(-0.1, 0.1) * s + wind(s) * 0.3, vy: -rnd(0.8, 1.9) * s, r: rnd(0.12, 0.22) * s, grow: -0.14 * s, life: rnd(0.32, 0.66), a: 0.85, add: true, tall: 1.8, sway: rnd(0, TAU) });
      // дым: клуб раз в пару тактов, растёт и уходит по ветру
      if (big && R() < 0.55) puff('smoke', { x: cx + rnd(-0.1, 0.1) * s, y: cy - rnd(0.45, 0.7) * s, vx: wind(s) + rnd(-0.1, 0.1) * s, vy: -rnd(0.5, 0.95) * s, r: rnd(0.14, 0.22) * s, grow: rnd(0.5, 0.8) * s, life: rnd(1.5, 2.4), a: 0.34 });
      if (R() < 0.09) add({ k: 'spark', x: cx, y: cy - s * 0.2, vx: rnd(-40, 40) + wind(s), vy: -rnd(60, 140), g: 160, drag: 1, life: rnd(0.5, 0.9), w: 1.2 });
    } else if (R() < 0.1) puff('smoke', { x: cx + rnd(-0.15, 0.15) * s, y: cy - s * 0.1, vx: wind(s) * 0.6, vy: -rnd(0.4, 0.7) * s, r: rnd(0.14, 0.2) * s, grow: s * 0.6, life: rnd(1.4, 2.2), a: 0.22 });
  }
  scene();
  for (const b of document.querySelectorAll('.board')) {
    if (R() > 0.35) continue;
    const r = b.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) continue;
    add({ k: 'glint', x: rnd(r.left + 8, r.right - 8), y: rnd(r.top + 8, r.bottom - 8), life: rnd(0.5, 0.9), r: rnd(0.8, 1.6) * Math.min(1, r.width / 300) });
  }
}

// ---------- погода и живность ----------
// Только украшение: на игру не влияет и о кораблях ничего не говорит — места случайные. Живёт на большом поле;
// на мини-карте и на экране итога ничего не рисуем. Погоду задаёт экран боя (data-wx у .b-stage)
function scene() {
  const stage = document.querySelector('.b-stage.play, .b-stage.setup');
  const board = stage && stage.querySelector('.b-sea > .board-wrap .board');
  if (!board) return;
  const r = board.getBoundingClientRect(); if (r.width < 120) return;
  const s = r.width / 10, k = s / 30, wx = stage.dataset.wx || 'clear', now = performance.now();
  const wet = wx === 'rain' || wx === 'storm';
  if (wet) {
    const n = wx === 'storm' ? 5 : 3;
    for (let i = 0; i < n; i++) add({ k: 'rain', x: rnd(r.left + 6, r.right + 10), y: rnd(r.top - 6, r.bottom - 46 * k), vx: -70 * k, vy: rnd(420, 520) * k, life: rnd(0.16, 0.3), len: rnd(9, 15) * k });
    if (R() < 0.5) add({ k: 'ring', x: rnd(r.left + 8, r.right - 8), y: rnd(r.top + 8, r.bottom - 8), r: 1, vr: s * 0.9, life: 0.5, w: 1, col: '200,225,255' });
  } else if (wx === 'snow') {
    for (let i = 0; i < 2; i++) add({ k: 'snow', x: rnd(r.left, r.right), y: rnd(r.top - 4, r.bottom - 60 * k), vx: rnd(-10, 10), vy: rnd(18, 36) * k, life: rnd(1.6, 2.8), r: rnd(1, 2.4) * k, ph: rnd(0, TAU) });
  }
  if (wx === 'storm' && now > due.bolt) {
    if (due.bolt) {
      const bx = rnd(r.left + s * 2, r.right - s * 2), by = rnd(r.top + s * 2, r.bottom - s * 3);
      add({ k: 'bolt', x: bx, y: by - s * 4, h: s * 4, seed: R() * 1000, life: 0.45 });
      add({ k: 'veil', x: 0, y: 0, life: 0.12, col: '235,240,255', a: 0.42 });
      later(170, () => { add({ k: 'veil', x: 0, y: 0, life: 0.34, col: '225,235,255', a: 0.24 }); shake(1, true); });
      add({ k: 'glow', x: bx, y: by, r: s * 5, life: 0.5, col: '255,240,170', a: 0.7 });
    }
    due.bolt = now + rnd(7000, 15000);
  }
}

// ---------- кадр ----------
function frame(now) {
  raf = 0;
  if (!active && !parts.length) { if (ctx) ctx.clearRect(0, 0, cv.width, cv.height); return; }
  let dt = Math.min(0.05, (now - last) / 1000 || 0.016);
  last = now;
  if (now < slowUntil) dt *= 0.32;
  if (active && now - ambientAt > 95) { ambientAt = now; try { ambient(); } catch (e) { oops(e, 'такт'); } }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  const sx = window.scrollX; const sy = window.scrollY;
  // Пожары рисуем первыми: взрывы, снаряды и живность идут поверх
  if (active && burning.length) {
    fireT += dt;
    for (const b of burning) {
      const fl = 0.8 + 0.2 * Math.sin(fireT * 11 + b.x) * Math.sin(fireT * 7.3 + b.y);
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(b.x, b.y - b.s * 0.1, 0, b.x, b.y - b.s * 0.1, b.s * 0.95);
      g.addColorStop(0, `rgba(255,170,60,${0.3 * fl})`); g.addColorStop(1, 'rgba(255,90,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(b.x, b.y - b.s * 0.1, b.s * 0.95, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  const keep = [];
  for (const p of parts) {
    if (p.delay > 0) { p.delay -= dt; keep.push(p); continue; }
    p.t += dt;
    if (p.t >= p.life) continue;
    keep.push(p);
    const u = p.t / p.life; const x = p.x - sx; const y = p.y - sy;
    if (p.vx !== undefined) {
      if (p.drag) { const d = Math.exp(-p.drag * dt); p.vx *= d; p.vy *= d; }
      if (p.g) p.vy += p.g * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    try { switch (p.k) {
      case 'flip': {
        const f = Math.min(15.999, u * 16), i = Math.floor(f), mix = f - i, fw = p.img.naturalWidth / 4;
        const dx = x - p.size * p.ax, dy = y - p.size * p.ay, fade = u > 0.8 ? (1 - u) / 0.2 : 1;
        ctx.globalAlpha = p.a * fade * (1 - mix);
        ctx.drawImage(p.img, (i % 4) * fw, Math.floor(i / 4) * fw, fw, fw, dx, dy, p.size, p.size);
        if (i < 15 && mix > 0.02) { ctx.globalAlpha = p.a * fade * mix; ctx.drawImage(p.img, ((i + 1) % 4) * fw, Math.floor((i + 1) / 4) * fw, fw, fw, dx, dy, p.size, p.size); }
        ctx.globalAlpha = 1;
        break;
      }
      case 'puff': {
        // мягкое пятно: растёт или сжимается, гаснет к концу жизни; дым в начале проявляется, а не выскакивает
        const r = Math.max(0.5, p.r + (p.grow || 0) * u), ry = r * (p.tall || 1), wx2 = p.sway === undefined ? 0 : Math.sin(p.t * 13 + p.sway) * r * 0.35;
        const a = p.a * (p.kind === 'smoke' ? Math.min(1, u * 6) * (1 - u) : 1 - u * u);
        if (a <= 0.01) break;
        if (p.add) ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = Math.min(1, a);
        ctx.drawImage(blob(p.kind), x - r + wx2, y - ry, r * 2, ry * 2);
        ctx.globalAlpha = 1;
        if (p.add) ctx.globalCompositeOperation = 'source-over';
        break;
      }
      case 'wave': {
        const e = 1 - (1 - u) * (1 - u), Rr = p.R * (0.3 + 0.7 * e), a = (1 - u) * Math.min(1, u * 10);
        ctx.save();
        if (p.clip) { ctx.beginPath(); ctx.rect(p.clip.l - sx, p.clip.t - sy, p.clip.w, p.clip.h); ctx.clip(); }
        // шесть толстых дуг со скруглёнными концами: синяя подложка и белый гребень
        const seg = (TAU * Rr) / 6; ctx.lineCap = 'round'; ctx.setLineDash([seg * 0.56, seg * 0.44]); ctx.lineDashOffset = -(p.ph || 0) * Rr;
        ctx.strokeStyle = `rgba(8,96,170,${0.55 * a})`; ctx.lineWidth = p.w * (1.7 - u * 0.5);
        ctx.beginPath(); ctx.arc(x, y + p.w * 0.25, Rr, 0, TAU); ctx.stroke();
        ctx.strokeStyle = `rgba(255,255,255,${a})`; ctx.lineWidth = p.w * (1 - u * 0.5);
        ctx.beginPath(); ctx.arc(x, y, Rr, 0, TAU); ctx.stroke();
        ctx.restore();
        break;
      }
      case 'foam': {
        // плоское белое пятно пены: расползается и тает (без градиентной дымки)
        const Rr = p.R * (0.35 + 0.65 * (1 - (1 - u) * (1 - u))), a = 0.55 * Math.min(1, u * 8) * (1 - u);
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        for (let i = 0; i < 5; i++) { const an = (i / 5) * TAU + 0.6; ctx.beginPath(); ctx.arc(x + Math.cos(an) * Rr * 0.42, y + Math.sin(an) * Rr * 0.42, Rr * 0.44, 0, TAU); ctx.fill(); }
        ctx.beginPath(); ctx.arc(x, y, Rr * 0.5, 0, TAU); ctx.fill();
        break;
      }
      case 'slick': {
        // масляное пятно на месте гибели: проступает, держится и расходится
        const a = 0.22 * Math.min(1, u * 5) * (1 - u);
        ctx.fillStyle = `rgba(6,10,22,${a})`;
        ctx.beginPath(); ctx.ellipse(x, y, p.rx * (0.7 + u * 0.5), p.ry * (0.7 + u * 0.5), 0, 0, TAU); ctx.fill();
        break;
      }
      case 'bolt': {
        // молния: ломаная сверху вниз, дважды вспыхивает
        const on = u < 0.2 || (u > 0.32 && u < 0.5) ? 1 : 0.25 * (1 - u);
        ctx.globalCompositeOperation = 'lighter'; ctx.strokeStyle = `rgba(236,242,255,${on})`; ctx.lineWidth = 2.2; ctx.lineJoin = 'round';
        ctx.beginPath(); ctx.moveTo(x, y);
        for (let i = 1; i <= 7; i++) ctx.lineTo(x + Math.sin(p.seed + i * 12.9898) * p.h * 0.11, y + (p.h * i) / 7);
        ctx.stroke(); ctx.globalCompositeOperation = 'source-over';
        break;
      }
      case 'fire': {
        const r = p.r * (1 - u * 0.75);
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        const a = (1 - u) * 0.9;
        g.addColorStop(0, `rgba(255,${p.hot ? 246 : 214},${p.hot ? 190 : 110},${a})`);
        g.addColorStop(0.45, `rgba(255,${130 - u * 60},24,${a * 0.75})`);
        g.addColorStop(1, 'rgba(200,30,0,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        break;
      }
      case 'smoke': {
        const r = p.r + p.grow * u;
        const a = (p.soft ? 0.26 : 0.42) * (u < 0.15 ? u / 0.15 : 1 - (u - 0.15) / 0.85);
        const g = ctx.createRadialGradient(x, y, r * 0.2, x, y, r);
        g.addColorStop(0, `rgba(40,40,48,${a})`); g.addColorStop(1, 'rgba(40,40,48,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
        break;
      }
      case 'spark': {
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = `rgba(255,${220 - u * 90},${120 - u * 100},${1 - u})`;
        ctx.lineWidth = p.w; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - p.vx * 0.035, y - p.vy * 0.035); ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
        break;
      }
      case 'star': {
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = `hsla(${p.hue},95%,${70 - u * 20}%,${1 - u * u})`;
        ctx.lineWidth = p.w; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - p.vx * 0.05, y - p.vy * 0.05); ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
        break;
      }
      case 'chip':
        p.rot += p.vrot * dt;
        ctx.save(); ctx.translate(x, y); ctx.rotate(p.rot);
        ctx.fillStyle = `rgba(42,30,24,${1 - u * u})`; ctx.fillRect(-p.r, -p.r * 0.6, p.r * 2, p.r * 1.2);
        ctx.restore();
        break;
      case 'drop':
        ctx.fillStyle = `rgba(${p.col || '214,236,255'},${(1 - u) * 0.95})`;
        ctx.beginPath(); ctx.arc(x, y, p.r, 0, TAU); ctx.fill();
        break;
      case 'ring': {
        // ударное кольцо: толстые короткие штрихи по кругу, как «бум» в комиксе
        const Rr = p.r + p.vr * (1 - (1 - u) * (1 - u)) * p.life * 0.55, seg = (TAU * Rr) / 8;
        ctx.save(); ctx.lineCap = 'round'; ctx.setLineDash([seg * 0.42, seg * 0.58]);
        ctx.strokeStyle = `rgba(${p.col},${(1 - u) * 0.95})`; ctx.lineWidth = Math.max(3, p.w * 2.2) * (1 - u * 0.5);
        ctx.beginPath(); ctx.arc(x, y, Rr, 0, TAU); ctx.stroke(); ctx.restore();
        break;
      }
      case 'glow': {
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createRadialGradient(x, y, 0, x, y, p.r);
        g.addColorStop(0, `rgba(${p.col},${p.a * (1 - u)})`); g.addColorStop(1, `rgba(${p.col},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, p.r, 0, TAU); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        break;
      }
      case 'veil':
        ctx.fillStyle = `rgba(${p.col},${p.a * (1 - u)})`;
        ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
        break;
      case 'trace': {
        const tx = p.tx - sx + window.scrollX; const ty = p.ty - sy + window.scrollY;
        const hx = x + (tx - x) * u; const hy = y + (ty - y) * u;
        const bx = x + (tx - x) * Math.max(0, u - 0.35); const by = y + (ty - y) * Math.max(0, u - 0.35);
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createLinearGradient(bx, by, hx, hy);
        g.addColorStop(0, 'rgba(255,200,90,0)'); g.addColorStop(1, 'rgba(255,246,214,.95)');
        ctx.strokeStyle = g; ctx.lineWidth = 3; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(hx, hy); ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
        break;
      }
      case 'rain':
        ctx.strokeStyle = `rgba(210,230,255,${0.5 * (1 - u * 0.5)})`; ctx.lineWidth = 1.1; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + p.len * 0.16, y - p.len); ctx.stroke();
        break;
      case 'snow': {
        const a = Math.sin(Math.min(1, u * 4) * Math.PI / 2) * (1 - u * u) * 0.9;
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        ctx.beginPath(); ctx.arc(x + Math.sin(p.t * 2.2 + p.ph) * 5, y, p.r, 0, TAU); ctx.fill();
        break;
      }
      case 'shell': {
        // по воде — прямая, над водой — парабола; в верхней точке снаряд крупнее. Тень бежит по воде, хвост горит
        const at = (q) => { const z = Math.sin(q * Math.PI); return [p.x0 + (p.tx - p.x0) * q - sx, p.y0 + (p.ty - p.y0) * q - sy - p.h * z, z]; };
        const [hx, hy, z] = at(u), [bx, by] = at(Math.max(0, u - 0.14)), [b2x, b2y] = at(Math.max(0, u - 0.05));
        const gy = p.y0 + (p.ty - p.y0) * u - sy;
        ctx.fillStyle = `rgba(0,14,40,${0.3 * (1 - z * 0.6)})`; ctx.beginPath(); ctx.ellipse(hx, gy, 6 + z * 5, 2.6 + z * 1.6, 0, 0, TAU); ctx.fill();
        const r2 = (3.4 + z * 3.2) * Math.max(1, p.s / 30), ang = Math.atan2(hy - b2y, hx - b2x);
        ctx.globalCompositeOperation = 'lighter';
        const tail = ctx.createLinearGradient(bx, by, hx, hy); tail.addColorStop(0, 'rgba(255,150,40,0)'); tail.addColorStop(1, 'rgba(255,236,170,.95)');
        ctx.strokeStyle = tail; ctx.lineWidth = r2 * 1.5; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(hx, hy); ctx.stroke();
        const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, r2 * 5); g.addColorStop(0, 'rgba(255,236,170,.8)'); g.addColorStop(1, 'rgba(255,150,40,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(hx, hy, r2 * 5, 0, TAU); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        ctx.save(); ctx.translate(hx, hy); ctx.rotate(ang); ctx.fillStyle = '#1F2430'; ctx.beginPath(); ctx.ellipse(0, 0, r2 * 1.8, r2 * 0.95, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = '#FFE9A8'; ctx.beginPath(); ctx.ellipse(r2 * 1.0, 0, r2 * 0.6, r2 * 0.55, 0, 0, TAU); ctx.fill(); ctx.restore();
        addLate({ k: 'puff', kind: 'smoke', x: hx + sx, y: hy + sy, vx: rnd(-8, 8), vy: rnd(-8, 8), r: r2 * 0.9, grow: r2 * 2.6, life: rnd(0.35, 0.6), a: 0.3 });
        if (R() < 0.6) addLate({ k: 'puff', kind: 'fire', x: bx + sx, y: by + sy, vx: rnd(-10, 10), vy: rnd(-10, 10), r: r2 * 0.8, grow: -r2 * 0.5, life: rnd(0.12, 0.25), a: 0.8, add: true });
        break;
      }
      case 'glint': {
        const a = Math.sin(u * Math.PI) * 0.55; const r = p.r * (0.6 + Math.sin(u * Math.PI) * 0.8);
        ctx.strokeStyle = `rgba(255,255,255,${a})`; ctx.lineWidth = 1; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x - r * 2, y); ctx.lineTo(x + r * 2, y); ctx.moveTo(x, y - r * 2); ctx.lineTo(x, y + r * 2); ctx.stroke();
        break;
      }
      default:
    } } catch (e) { p.life = 0; ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; oops(e, p.k + (p.kind ? ':' + p.kind : '')); }
  }
  parts = born.length ? keep.concat(born) : keep; born = [];
  if (active || parts.length) raf = requestAnimationFrame(frame);
}
// Ошибка в эффектах не должна останавливать бой. Сообщаем о ней один раз — общий обработчик запишет её в журнал
let oopsed = false;
function oops(e, what) {
  if (oopsed) return; oopsed = true;
  // В журнал уходит, что рисовали и где упало: без этого по одной строке «throw» причину не найти
  const where = String((e && e.stack) || '').split('\n').slice(1, 3).map((l) => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+\//, '')).join(' < ');
  setTimeout(() => { throw new Error(`эффекты боя (${what || '?'}): ${(e && e.message) || e} @ ${where}`); }, 0);
}
const kick = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };

// Вызывается после каждой перерисовки экрана. on — открыт ли бой; fresh — набор новых выстрелов ('o:3,4' — по чужому полю,
// 'm:…' — по моему) и срок, до которого они «свежие»; win — id партии, которую я только что выиграл
export function seaFxSync({ on, fresh, freshUntil, win }) {
  if (!on) {
    // Ушёл с экрана боя — со сцены уходит всё разом: облака и живность живут по полминуты и иначе доплывали бы поверх других вкладок
    if (active || parts.length) {
      active = false; timers.forEach(clearTimeout); timers = []; parts = []; born = []; burning = []; lastFresh = null; slowUntil = 0;
      if (ctx && cv) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height); }
      if (cine) cine.classList.remove('on');
      document.body.classList.remove('fx-kill', 'fx-punch');
    }
    return;
  }
  ensure();
  if (!active) { blob('fire'); blob('smoke'); blob('mist'); sheet('boom'); sheet('splash'); }
  active = true;
  if (fresh && fresh !== lastFresh && Date.now() < freshUntil) {
    lastFresh = fresh;
    for (const key of fresh) {
      const m = /^([om]):(\d),(\d)$/.exec(key);
      if (m) impact(m[1], Number(m[2]), Number(m[3]));
    }
  }
  if (win && win !== lastWin) { lastWin = win; later(700, fireworks); }
  kick();
}
