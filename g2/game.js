// ================= gameplay =================
const START = { x: -0.85, z: 0.90 };
const CUP_AT = { x: -0.20, z: 0.62 };
const REACH = 0.66, SPEED = 1.55;
const FACE_Y = -0.45, AWAY_Y = FACE_Y + Math.PI;
const BLOCK = [
  { x0: -0.52, x1: 0.72, z0: -0.07, z1: 0.76 },   // coffee table
  { x0:  0.08, x1: 2.15, z0: -1.98, z1: -1.02 },  // sofa
  { x0: -1.06, x1: -0.34, z0: -1.98, z1: -1.32 }  // side table
];
const G = {
  state: 'intro', stage: 0,
  kx: START.x, kz: START.z, tx: START.x, tz: START.z, moving: false, face: 0.62,
  busy: 0, nState: 'away', nT: 3.2, nFace: AWAY_Y, grace: 0, hop: 0,
  kidRole: 'idle', oldRole: 'idle', holding: false, t: 0
};

function blocked(x, z) {
  if (x < -2.10 || x > 2.10 || z < -1.85 || z > 2.00) return true;
  for (const b of BLOCK) if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) return true;
  return false;
}
function kidRole(name) {
  if (G.kidRole === name) return;
  G.kidRole = name;
  kid.playRole(name).catch(() => {});
}
function oldRole(name) {
  if (G.oldRole === name) return;
  G.oldRole = name;
  oldMan.playRole(name).catch(() => {});
}

// ---------- sound: tiny built-in tones, no files
let ac = null;
function beep(freq, dur, type, vol) {
  try {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine'; o.frequency.value = freq;
    g.gain.value = vol || 0.06;
    o.connect(g); g.connect(ac.destination);
    const t0 = ac.currentTime;
    g.gain.setValueAtTime(g.gain.value, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.start(t0); o.stop(t0 + dur + 0.02);
  } catch (e) {}
}
const sfx = {
  step: () => beep(220, 0.07, 'square', 0.03),
  ok:   () => { beep(660, 0.10, 'sine', 0.07); setTimeout(() => beep(880, 0.14, 'sine', 0.07), 90); },
  bad:  () => { beep(160, 0.30, 'sawtooth', 0.06); setTimeout(() => beep(110, 0.34, 'sawtooth', 0.05), 110); },
  win:  () => { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => beep(f, 0.18, 'triangle', 0.07), i * 110)); }
};

// ---------- ui
const $ = (id) => document.getElementById(id);
const elGoal = $('goal'), elPill = $('pill'), elCard = $('card'), elCardT = $('cardTitle'),
      elCardB = $('cardBody'), elCardBtn = $('cardBtn'), elFlash = $('flash');

function setPill(text, cls) {
  elPill.textContent = text;
  elPill.className = cls;
  elPill.style.opacity = text ? 1 : 0;
}
function setGoal() {
  if (G.stage === 0) elGoal.textContent = 'روح للترابيزة ودوس على الكوباية';
  else elGoal.textContent = 'ارجع لمكانك بسرعة';
}
function showCard(title, body, btn, kind) {
  elCardT.textContent = title;
  elCardB.textContent = body;
  elCardBtn.textContent = btn;
  elCard.className = 'show ' + (kind || '');
}
function hideCard() { elCard.className = ''; }

// ---------- states
function caught() {
  if (G.state !== 'playing') return;
  G.state = 'caught';
  G.holding = false;
  sfx.bad();
  elFlash.className = 'on';
  setTimeout(() => { elFlash.className = ''; }, 380);
  setPill('', '');
  showCard('شافك!', 'مافيش عقاب، جرب تاني على طول.', 'تاني', 'bad');
}
function win() {
  if (G.state !== 'playing') return;
  G.state = 'won';
  G.holding = false;
  sfx.win();
  oldRole('hit');
  G.hop = 1.4;
  showCard('المقلب نجح!', 'شرب الشاي المالح وطلع يجري. عملتها.', 'العب تاني', 'good');
}
function reset() {
  G.state = 'playing'; G.stage = 0;
  G.kx = START.x; G.kz = START.z; G.tx = START.x; G.tz = START.z;
  G.moving = false; G.busy = 0; G.face = 0.62; G.holding = false;
  G.nState = 'away'; G.nT = 2.8; G.nFace = AWAY_Y; G.grace = 0; G.hop = 0;
  tea.material.color.set('#8a4a22');
  cup.scale.setScalar(1);
  kid.holder.position.set(G.kx, 0, G.kz);
  kid.holder.rotation.y = G.face;
  oldMan.holder.rotation.y = AWAY_Y;
  oldMan.holder.position.y = 0;
  oldRole('idle');
  kidRole('idle');
  hideCard();
  setGoal();
  setPill('دلوقتي! امشي', 'go');
}

function startSwap() {
  if (G.state !== 'playing' || G.stage !== 0 || G.busy > 0) return;
  if (Math.hypot(G.kx - CUP_AT.x, G.kz - CUP_AT.z) > REACH) return;
  G.busy = 0.95;
  G.tx = G.kx; G.tz = G.kz;
  G.moving = false;
  kidRole('interact');
  sfx.step();
}

// ---------- movement
function updateKid(dt) {
  const k = G;
  if (k.busy > 0) {
    k.busy -= dt;
    if (k.busy <= 0) {
      k.busy = 0; k.stage = 1;
      tea.material.color.set('#f6f2e6');
      sfx.ok();
      setGoal();
      setPill('ارجع بسرعة!', 'go');
    }
  } else if (k.state === 'playing') {
    let dx = k.tx - k.kx, dz = k.tz - k.kz;
    const d = Math.hypot(dx, dz);
    if (d > 0.03) {
      k.moving = true;
      const step = Math.min(d, SPEED * dt);
      const nx = k.kx + (dx / d) * step, nz = k.kz + (dz / d) * step;
      if (!blocked(nx, k.kz)) k.kx = nx;
      if (!blocked(k.kx, nz)) k.kz = nz;
      k.face = Math.atan2(dx, dz);
      kidRole('walk');
    } else {
      k.moving = false;
      kidRole('idle');
    }
  } else {
    k.moving = false;
    kidRole('idle');
  }
  kid.holder.position.set(k.kx, 0, k.kz);
  let df = ((k.face - kid.holder.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  kid.holder.rotation.y += df * Math.min(1, dt * 12);
  cup.scale.setScalar(1 + 0.06 * Math.sin(G.t * 6) * (G.stage === 0 && !G.moving ? 1 : 0));
}

// ---------- the neighbour's routine
function updateNeighbour(dt) {
  if (G.state === 'playing') {
    G.nT -= dt;
    if (G.nState === 'away' && G.nT <= 0) { G.nState = 'turn'; G.nT = 0.42; }
    else if (G.nState === 'turn' && G.nT <= 0) { G.nState = 'look'; G.nT = 2.0 + Math.random() * 0.6; G.grace = 0.20; }
    else if (G.nState === 'look' && G.nT <= 0) { G.nState = 'turnback'; G.nT = 0.42; }
    else if (G.nState === 'turnback' && G.nT <= 0) { G.nState = 'away'; G.nT = 2.4 + Math.random() * 1.3; }
    if (G.grace > 0) G.grace -= dt;
    const want = (G.nState === 'away' || G.nState === 'turnback') ? AWAY_Y : FACE_Y;
    let dd = ((want - G.nFace + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    G.nFace += dd * Math.min(1, dt * 7);
    if (G.nState === 'look' && G.grace <= 0 && (G.moving || G.busy > 0)) caught();
    if (G.state === 'playing') {
      if (G.nState === 'look') setPill('ما تتحركش!', 'stop');
      else if (G.nState === 'turn') setPill('استعد…', 'warn');
      else setPill('دلوقتي! امشي', 'go');
    }
  }
  oldMan.holder.rotation.y = G.nFace;
  if (G.hop > 0) {
    G.hop -= dt;
    oldMan.holder.position.y = Math.abs(Math.sin(G.hop * 12)) * 0.22;
    if (G.hop <= 0) { oldMan.holder.position.y = 0; oldRole('idle'); }
  } else if (G.state !== 'won') {
    oldRole('idle');
  }
}

// ---------- input: hold and drag on the floor to walk, tap the cup to swap
const ray = new THREE.Raycaster();
const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function ndc(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
}
function floorPoint(ev) {
  ray.setFromCamera(ndc(ev), cam);
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(plane, p) ? p : null;
}
function hitCup(ev) {
  ray.setFromCamera(ndc(ev), cam);
  return ray.intersectObject(cup, true).length > 0;
}
function onDown(ev) {
  if (G.state !== 'playing') return;
  ev.preventDefault();
  if (hitCup(ev)) { startSwap(); return; }
  const p = floorPoint(ev);
  if (!p) return;
  G.holding = true; G.tx = p.x; G.tz = p.z;
}
function onMove(ev) {
  if (!G.holding || G.state !== 'playing') return;
  const p = floorPoint(ev);
  if (p) { G.tx = p.x; G.tz = p.z; }
}
function onUp() { G.holding = false; G.tx = G.kx; G.tz = G.kz; }
renderer.domElement.addEventListener('pointerdown', onDown, { passive: false });
renderer.domElement.addEventListener('pointermove', onMove);
renderer.domElement.addEventListener('pointerup', onUp);
renderer.domElement.addEventListener('pointercancel', onUp);
renderer.domElement.addEventListener('pointerleave', onUp);

elCardBtn.addEventListener('click', () => {
  if (G.state === 'intro') { reset(); return; }
  reset();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'r' || e.key === 'R') reset();
});

// ---------- frame
setGoal();
setPill('', '');
const ld = document.getElementById('load');
requestAnimationFrame(() => { ld.style.opacity = 0; setTimeout(() => ld.remove(), 350); });
showCard('مقلب في أوضة الجيران',
  'الجار واقف في الأوضة. استنى لما يلفّ بضهره، اسحب صباعك على الأرض عشان الولد يمشي، وارفع صباعك يقف. المقلب: بدّل كوباية الشاي بتاعته وارجع لمكانك.',
  'يلا', '');

let last = performance.now();
function tick(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  G.t += dt;
  if (innerWidth !== W || innerHeight !== H) {
    W = innerWidth; H = innerHeight;
    renderer.setSize(W, H);
    cam.aspect = W / H;
    frameCamera();
    cam.updateProjectionMatrix();
  }
  if (G.state === 'playing') {
    updateKid(dt);
    if (G.stage === 1 && Math.hypot(G.kx - START.x, G.kz - START.z) < 0.42) win();
  }
  updateNeighbour(dt);
  ring.material.opacity = G.stage === 1 ? 0.35 + 0.35 * Math.sin(G.t * 5) : 0.18;
  oldMan.update(dt);
  kid.update(dt);
  renderer.render(scene, cam);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
