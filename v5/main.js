/* ============================================================
   نور والقنديل — a single playable scene for ages 1-2+
   All art is drawn in code. All sound is synthesised live.
   ============================================================ */
'use strict';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const ease = {
  outCubic: t => 1 - Math.pow(1 - t, 3),
  inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
  outBack: t => { const c = 1.7; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  outElastic: t => { const c = TAU / 3; return t === 0 ? 0 : t === 1 ? 1 : Math.pow(2, -9 * t) * Math.sin((t * 9 - 0.75) * c) + 1; }
};
const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);
const pick = arr => arr[(Math.random() * arr.length) | 0];

/* ---------------- audio: everything is synthesised ----------------
   Phones and in-app WebViews (WhatsApp, Facebook) interrupt an AudioContext
   for reasons the page never sees: audio focus, the host activity pausing, the
   WebView reporting the page hidden. So the graph is built to survive that:
   the context is unlocked on the first gesture, resumed before every sound,
   rebuilt if it dies, and no sound can throw and take the graph down.
   ---------------------------------------------------------------------- */
const WebAudioKit = {
  ctx: null, master: null, comp: null, ambientGain: null, noiseBuf: null,
  voiceBuf: null, voicePlays: 0,
  on: true, started: false,
  sounds: 0, errors: 0, lastError: '', rebuilds: 0, resumeTries: 0,
  blocked: false, watchdog: 0, analyser: null, probeBuf: null, probeTimer: 0, silentHits: 0, peak: 0,

  /* build (or rebuild) the whole graph on a fresh context */
  build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { this.blocked = true; return false; }
    if (this.ctx) { try { this.ctx.close(); } catch (e) {} this.ctx = null; }
    let c;
    try { c = new AC({ latencyHint: 'interactive' }); }
    catch (e) { try { c = new AC(); } catch (e2) { this.blocked = true; return false; } }
    this.ctx = c;

    try {
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = -16; comp.knee.value = 22; comp.ratio.value = 3.2;
      comp.attack.value = 0.004; comp.release.value = 0.22;
      const master = c.createGain();
      master.gain.value = this.on ? 0.85 : 0;
      master.connect(comp).connect(c.destination);
      const an = c.createAnalyser();
      an.fftSize = 512;
      master.connect(an);
      this.analyser = an;
      this.probeBuf = new Float32Array(an.fftSize);
      this.comp = comp; this.master = master;
    } catch (e) { this.blocked = true; return false; }

    if (!this.noiseBuf) {
      const len = Math.floor(c.sampleRate * 2.2);
      const buf = c.createBuffer(1, len, c.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;
    }
    this.ambientGain = null;
    this.startAmbient();
    this.voiceBuf = null;
    this.loadVoice();
    return true;
  },

  /* the first gesture: create, resume and push one silent sample through the
     graph. This is the unlock every mobile browser actually respects. */
  unlock() {
    if (!this.ctx && !this.build()) return false;
    const c = this.ctx;
    try {
      const b = c.createBuffer(1, 1, c.sampleRate);
      const s = c.createBufferSource();
      s.buffer = b; s.connect(c.destination); s.start(0);
    } catch (e) {}
    const running = this.resume();
    if (running && !this.started) { this.started = true; this.chime(); }
    if (!this.watchdog) this.watchdog = setInterval(() => this.check(), 1500);
    return running;
  },

  resume() {
    if (!this.ctx && !this.build()) return false;
    const c = this.ctx;
    const started = () => {
      if (this.ctx !== c) return;
      if (!this.started) { this.started = true; this.chime(); }
    };
    if (c.state === 'running') { started(); return true; }
    try {
      const p = c.resume();
      if (p && p.then) p.then(started).catch(() => {});
      else setTimeout(started, 80);
    } catch (e) {}
    return c.state === 'running';
  },

  /* Run a sound only on a context that is actually running. resume() resolves
     later, so a sound scheduled in the same tick as the resume would be
     scheduled into a suspended timeline and never heard. */
  withAudio(fn) {
    if (!this.ctx) this.unlock();
    if (!this.ctx) return;
    const c = this.ctx;
    if (c.state === 'running') { fn(); return; }
    const run = () => { if (this.ctx === c) fn(); };
    try {
      const p = c.resume();
      if (p && p.then) p.then(run).catch(() => {});
      else setTimeout(run, 80);
    } catch (e) { setTimeout(run, 80); }
  },

  /* before every sound: make sure the graph can actually make noise */
  live() {
    if (!this.ctx && !this.build()) return false;
    const c = this.ctx;
    if (c.state === 'running') return true;
    this.resumeTries++;
    try {
      const p = c.resume();
      if (p && p.catch) p.catch(() => {});
    } catch (e) {}
    if (c.state === 'running') return true;
    if (c.state === 'closed' || this.resumeTries > 3) {
      this.resumeTries = 0;
      this.rebuilds++;
      return this.build() ? (this.resume(), this.ctx.state === 'running') : false;
    }
    return false;
  },

  /* A context can be interrupted without ever reporting 'suspended', and it can
     report 'running' while its clock is frozen because the audio device went
     away. Silence on its own is NOT evidence of either: the scene is quiet
     between taps, so a silence test would rebuild a healthy graph. Only a
     non-running state or a frozen currentTime triggers recovery. */
  check() {
    if (!this.ctx || !this.started) return;
    if (this.ctx.state !== 'running') { this.frozenHits = 0; this.live(); return; }
    const t = this.ctx.currentTime;
    if (this._lastClock != null && Math.abs(t - this._lastClock) < 0.0015) {
      this.frozenHits = (this.frozenHits || 0) + 1;
      if (this.frozenHits >= 3 && this.rebuilds < 3) { this.frozenHits = 0; this.rebuild(); return; }
    } else {
      this.frozenHits = 0;
    }
    this._lastClock = t;
    this.resumeTries = 0;
  },

  /* every touch is another chance to win the audio device back */
  gesture() {
    if (!this.ctx) { this.unlock(); return; }
    if (this.ctx.state !== 'running') this.unlock(); else this.resume();
  },

  /* peak of what the graph is actually putting out */
  probe() {
    if (!this.analyser || !this.probeBuf) return 0;
    try {
      this.analyser.getFloatTimeDomainData(this.probeBuf);
      let p = 0;
      for (let i = 0; i < this.probeBuf.length; i++) {
        const v = Math.abs(this.probeBuf[i]);
        if (v > p) p = v;
      }
      this.peak = p;
      return p;
    } catch (e) { return 0; }
  },

  /* A quiet scene can't tell a dead audio device from a pause, so the signal is
     only tested during the celebration, where a loud chord and the voice line
     are certainly playing. Two silent reads there mean the device is gone. */
  armProbe() {},
  armSignalCheck() {
    if (!this.on || this.rebuilds >= 3) return;
    const self = this;
    if (this._sigT) { clearTimeout(this._sigT); this._sigT = 0; }
    let hits = 0, reads = 0;
    const read = () => {
      reads++;
      if (!self.ctx || self.ctx.state !== 'running' || !self.on) return;
      if (self.probe() >= 0.005) { hits = 0; }
      else hits++;
      if (reads < 2) { self._sigT = setTimeout(read, 520); return; }
      self._sigT = 0;
      if (hits >= 2 && self.rebuilds < 3) { self.silentHits++; self.rebuild(); }
    };
    this._sigT = setTimeout(read, 430);
  },

  rebuild() {
    this.rebuilds++;
    const wasStarted = this.started;
    this.build();
    if (wasStarted) this.started = false;   // let the next touch re-unlock and chime
    this.resume();
  },

  safe(fn) {
    try { fn(); this.sounds++; }
    catch (e) { this.errors++; this.lastError = String((e && e.message) || e); }
  },

  setOn(v) {
    this.on = v;
    if (this.master && this.ctx) {
      try { this.master.gain.setTargetAtTime(v ? 0.85 : 0, this.ctx.currentTime, 0.03); }
      catch (e) { this.master.gain.value = v ? 0.85 : 0; }
    }
    if (v) this.live();
  },

  startAmbient() {
    const c = this.ctx;
    if (!c || !this.noiseBuf) return;
    try {
      const src = c.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 0.6;
      const g = c.createGain(); g.gain.value = 0.0001;
      src.connect(lp).connect(g).connect(this.master);
      const lfo = c.createOscillator(); lfo.frequency.value = 0.055;
      const lfoG = c.createGain(); lfoG.gain.value = 160;
      lfo.connect(lfoG).connect(lp.frequency);
      src.start(); lfo.start();
      g.gain.linearRampToValueAtTime(0.055, c.currentTime + 4);
      this.ambientGain = g;
    } catch (e) { this.errors++; this.lastError = String((e && e.message) || e); }
  },

  loadVoice() {
    if (this.voiceBuf || !this.ctx || !window.VOICE_B64) return;
    try {
      const bin = atob(window.VOICE_B64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const self = this, ctx = this.ctx;
      const done = b => { if (self.ctx === ctx) self.voiceBuf = b; };
      const p = ctx.decodeAudioData(arr.buffer, done, () => {});
      if (p && p.then) p.then(done).catch(() => {});
    } catch (e) { this.errors++; this.lastError = String((e && e.message) || e); }
  },

  /* a tuned bell: sine fundamental + soft partials */
  bell(freq, when, gain, dur, bright) {
    if (!this.ctx || !this.on) return;
    when = when || 0; gain = gain == null ? 0.32 : gain; dur = dur || 2.0; bright = bright == null ? 1 : bright;
    const c = this.ctx, t = c.currentTime + when;
    const out = c.createGain(); out.gain.value = 0;
    out.connect(this.master);
    const parts = [[1, 1], [2.01, 0.34 * bright], [3.02, 0.13 * bright], [4.98, 0.05 * bright]];
    for (let i = 0; i < parts.length; i++) {
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = freq * parts[i][0];
      const g = c.createGain(); g.gain.value = parts[i][1];
      o.connect(g).connect(out);
      o.start(t); o.stop(t + dur + 0.12);
    }
    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(gain, t + 0.012);
    out.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  },

  tone(f0, f1, dur, type, gain, when, curve) {
    if (!this.ctx || !this.on) return;
    type = type || 'sine'; gain = gain == null ? 0.2 : gain; when = when || 0;
    const c = this.ctx, t = c.currentTime + when;
    const o = c.createOscillator(); o.type = type;
    const g = c.createGain(); g.gain.value = 0;
    o.frequency.setValueAtTime(f0, t);
    if (curve === 'lin') o.frequency.linearRampToValueAtTime(f1, t + dur);
    else o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    o.connect(g).connect(this.master);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.start(t); o.stop(t + dur + 0.06);
  },

  noise(dur, gain, f0, f1, type, when, q) {
    if (!this.ctx || !this.on) return;
    type = type || 'lowpass'; when = when || 0; q = q == null ? 0.7 : q;
    const c = this.ctx, t = c.currentTime + when;
    const s = c.createBufferSource(); s.buffer = this.noiseBuf;
    const f = c.createBiquadFilter(); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, f1), t + dur);
    const g = c.createGain(); g.gain.value = 0;
    s.connect(f).connect(g).connect(this.master);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    s.start(t); s.stop(t + dur + 0.06);
  },

  /* last resort if Web Audio never comes up: a plain <audio> element still
     plays on a phone, so the celebration keeps its voice. */
  voiceElement() {
    if (this._fa === undefined) {
      this._fa = null;
      if (window.VOICE_B64) {
        try {
          const el = new Audio('data:audio/mpeg;base64,' + window.VOICE_B64);
          el.preload = 'auto'; el.setAttribute('playsinline', '');
          this._fa = el;
        } catch (e) { this._fa = null; }
      }
    }
    return this._fa;
  },

  playVoiceFallback(when, gain) {
    const el = this.voiceElement();
    if (!el) return false;
    try {
      el.volume = Math.max(0, Math.min(1, gain == null ? 0.42 : gain));
      setTimeout(() => {
        try {
          el.currentTime = 0;
          const p = el.play();
          if (p && p.catch) p.catch(() => {});
        } catch (e) {}
      }, Math.max(0, (when || 0) * 1000));
      this.voicePlays++;
      this.usedFallback = true;
      return true;
    } catch (e) { return false; }
  },

  playVoice(when, gain) {
    if (!this.on) return false;
    if (!this.voiceBuf || !this.ctx || this.blocked) return this.playVoiceFallback(when, gain);
    let ok = false;
    this.withAudio(() => this.safe(() => {
      const t = this.ctx.currentTime + (when || 0);
      const src = this.ctx.createBufferSource();
      src.buffer = this.voiceBuf;
      const g = this.ctx.createGain();
      g.gain.value = gain == null ? 0.42 : gain;
      src.connect(g).connect(this.master);
      src.start(t);
      ok = true;
    }));
    if (ok) this.voicePlays++;
    return ok;
  },

  /* ---- the sounds of the scene; each one keeps the graph alive ---- */
  chime() { this.withAudio(() => this.safe(() => { this.bell(523.25, 0, 0.16, 1.6); this.bell(783.99, 0.09, 0.13, 1.8); })); this.armProbe(); },
  hop() { this.withAudio(() => this.safe(() => { this.tone(190, 430, 0.13, 'sine', 0.13); this.noise(0.09, 0.05, 900, 2600, 'bandpass', 0, 1.2); })); this.armProbe(); },
  land() { this.withAudio(() => this.safe(() => { this.noise(0.12, 0.1, 700, 140, 'lowpass'); this.tone(150, 78, 0.14, 'sine', 0.13); })); this.armProbe(); },
  giggle() {
    this.withAudio(() => this.safe(() => {
      for (let i = 0; i < 3; i++) this.tone(620 + i * 130, 780 + i * 150, 0.075, 'triangle', 0.13, i * 0.085, 'lin');
      this.noise(0.05, 0.03, 2400, 3800, 'bandpass', 0.02, 1.6);
    }));
    this.armProbe();
  },
  sparkle() {
    const base = [1046, 1318, 1568, 2093, 2637];
    this.withAudio(() => this.safe(() => { for (let i = 0; i < 4; i++) this.bell(pick(base), i * 0.045, 0.07, 0.9, 0.7); }));
  },
  bloom(note) { this.withAudio(() => this.safe(() => { this.bell(note, 0, 0.30, 2.4, 1.1); this.bell(note * 2, 0.02, 0.07, 1.2, 1.4); })); this.armProbe(); },
  swoosh() { this.withAudio(() => this.safe(() => this.noise(0.5, 0.075, 300, 2600, 'bandpass', 0, 1.1))); },
  celebrate() {
    this.withAudio(() => this.safe(() => {
      const ch = [523.25, 659.25, 783.99, 987.77, 1174.66];
      ch.forEach((f, i) => this.bell(f, i * 0.07, 0.2, 3.2, 1.2));
      for (let i = 0; i < 6; i++) this.bell(1567.98 * Math.pow(2, i / 12), 0.35 + i * 0.06, 0.06, 1.4, 1.5);
      this.tone(130.81, 130.81, 1.6, 'sine', 0.1, 0, 'lin');
    }));
    this.armProbe();
    this.armSignalCheck();
  },

  /* diagnostics used by the automated checks */
  status() {
    return {
      state: this.ctx ? this.ctx.state : 'none',
      on: this.on, started: this.started, blocked: this.blocked,
      sounds: this.sounds, errors: this.errors, lastError: this.lastError,
      rebuilds: this.rebuilds, resumeTries: this.resumeTries,
      voice: this.voiceBuf ? +this.voiceBuf.duration.toFixed(2) : 0,
      voicePlays: this.voicePlays,
      peak: +this.probe().toFixed(4), silentHits: this.silentHits,
      clock: this.ctx ? +this.ctx.currentTime.toFixed(2) : 0,
      frozen: this.frozenHits || 0, fallback: !!this.usedFallback,
      sr: this.ctx ? this.ctx.sampleRate : 0
    };
  },

  capture() {
    if (!this.ctx || !this.master) return null;
    const dest = this.ctx.createMediaStreamDestination();
    this.master.connect(dest);
    return dest.stream;
  }
};

/* ================= plain <audio> engine =================
   No AudioContext at all: one pool of preloaded HTMLAudioElements per sound,
   and a fresh play() on every tap. Nothing to suspend, nothing to rebuild,
   which is what Android Chrome and in-app WebViews handle most reliably. */
const HtmlAudioKit = {
  engine: 'html',
  ctx: null, on: true, started: false, unlocked: false,
  sounds: 0, confirmed: 0, errors: 0, lastError: '', last: '',
  voicePlays: 0, blocked: false, rebuilds: 0, resumeTries: 0,
  peak: 0, silentHits: 0, frozenHits: 0, ready: 0, total: 0,
  pools: {}, rr: {}, _built: false,

  /* per-sound trim, keeps the balance the synthesised version had */
  G: { chime: 0.55, hop: 0.80, land: 0.90, giggle: 0.75, note: 0.95,
       celebrate: 1.0, swoosh: 0.65, voice: 0.40,
       cow: 1.0, cat: 0.95, sheep: 0.95, bird: 0.90, dog: 0.88, frog: 0.92 },
  POOL: { voice: 1, celebrate: 2, chime: 2, note: 3, hop: 3, land: 3, giggle: 2, swoosh: 2,
       cow: 2, cat: 2, sheep: 2, bird: 2, dog: 2, frog: 2 },

  build() {
    if (this._built) return this.total > 0;
    this._built = true;
    const srcs = Object.assign({}, window.CLIPS || {}, window.VOICES || {});
    if (window.VOICE_B64) srcs.voice = 'data:audio/mpeg;base64,' + window.VOICE_B64;
    for (const name in srcs) {
      const key = name.indexOf('note') === 0 ? 'note' : name;
      const n = this.POOL[key] || 2;
      const pool = [];
      for (let i = 0; i < n; i++) {
        let el = null;
        try {
          el = new Audio();
          el.preload = 'auto';
          el.setAttribute('playsinline', '');
          el.src = srcs[name];
          el.load();
          const self = this;
          el.addEventListener('canplaythrough', () => { if (!el.__c) { el.__c = 1; self.ready++; } });
          el.addEventListener('error', () => { self.errors++; self.lastError = 'decode:' + name; });
        } catch (e) { this.errors++; this.lastError = 'build:' + (e && e.message || e); }
        if (el) pool.push(el);
      }
      this.pools[name] = pool;
      this.total += pool.length;
    }
    return this.total > 0;
  },

  /* every sound is a fresh play() of an element that is already decoded */
  play(name, gain) {
    if (!this.on || !this.started) return false;
    if (!this._built) this.build();
    /* the first tap arrives in the same tick as the unlock; hold its sounds
       until an element has actually started, so the very first touch is heard */
    if (!this.unlocked) {
      if (!this._q) this._q = [];
      if (this._q.length < 8) { this._q.push([name, gain]); return true; }
    }
    const pool = this.pools[name];
    if (!pool || !pool.length) return false;
    let el = pool.find(e => e.paused || e.ended);
    if (!el) { const i = (this.rr[name] = (this.rr[name] || 0) + 1) % pool.length; el = pool[i]; }
    const base = name.indexOf('note') === 0 ? this.G.note : (this.G[name] == null ? 0.85 : this.G[name]);
    const v = Math.max(0, Math.min(1, (gain == null ? 1 : gain) * base));
    const self = this;
    try {
      el.volume = v;
      el.currentTime = 0;
      const p = el.play();
      if (p && p.then) {
        p.then(() => { self.confirmed++; self.unlocked = true; self.blocked = false; })
         .catch(err => {
           self.errors++;
           self.lastError = (err && err.name ? err.name : String(err)) + ':' + name;
           if (err && err.name === 'NotAllowedError' && self.started) self.blocked = true;
         });
      } else { this.confirmed++; this.unlocked = true; }
      this.sounds++; this.last = name;
      return true;
    } catch (e) { this.errors++; this.lastError = 'play:' + (e && e.message || e); return false; }
  },

  /* first gesture: start every element once, muted, so the phone allows the
     later unmuted plays. Android needs this per element. */
  unlock() {
    if (!this._built) this.build();
    if (this.unlocked) return true;
    const self = this;
    for (const name in this.pools) {
      const el = this.pools[name][0];
      if (!el) continue;
      try {
        el.muted = true; el.volume = 0;
        const p = el.play();
        const done = () => {
          try { el.pause(); el.currentTime = 0; el.muted = false; self.unlocked = true; self.blocked = false; } catch (e) {}
          self.flush();
        };
        if (p && p.then) p.then(done).catch(err => { self.lastError = 'unlock:' + (err && err.name || err); });
        else done();
      } catch (e) { this.lastError = 'unlock:' + (e && e.message || e); }
    }
    this.started = true;
    return this.unlocked;
  },

  flush() {
    const q = this._q ? this._q.splice(0) : [];
    for (const [n, g] of q) this.play(n, g);
  },

  gesture() {
    if (!this._built) this.build();
    if (!this.unlocked) { this.unlock(); setTimeout(() => { if (this._q && this._q.length) { this.unlocked = true; this.flush(); } }, 420); }
    return true;
  },
  resume() { return true; },

  setOn(v) {
    this.on = v;
    if (v) { this.unlocked = false; this.unlock(); }
  },

  NOTE_FREQS: [523.25, 587.33, 659.25, 783.99, 880.00, 1046.50, 1174.66, 1318.51],
  chime() { this.play('chime'); },
  hop() { this.play('hop'); },
  land() { this.play('land'); },
  giggle() { this.play('giggle'); },
  bloom(note) {
    let idx = this.NOTE_FREQS.indexOf(note);
    if (idx < 0) {
      let best = 1e9;
      this.NOTE_FREQS.forEach((f, i) => { const d = Math.abs(f - note); if (d < best) { best = d; idx = i; } });
    }
    this.play('note' + (idx + 1));
  },
  celebrate() { this.play('celebrate'); },
  swoosh() { this.play('swoosh'); },

  playVoice(when, gain) {
    if (!this.on) return false;
    const fire = () => { if (this.play('voice', gain == null ? 0.40 : gain)) this.voicePlays++; };
    if (when && when > 0) setTimeout(fire, when * 1000); else fire();
    return true;
  },

  dur(name) {
    const p = this.pools[name];
    const el = p && p[0];
    const d = el && el.duration;
    return (isFinite(d) && d > 0) ? d : 0;
  },

  probe() { return 0; },
  capture() { return null; },

  status() {
    const v = this.pools.voice && this.pools.voice[0];
    return {
      engine: 'html',
      state: this.blocked ? 'blocked' : (this.unlocked ? 'running' : 'idle'),
      on: this.on, started: this.started, blocked: this.blocked,
      sounds: this.sounds, errors: this.errors, lastError: this.lastError,
      rebuilds: 0, resumeTries: 0,
      voice: v && isFinite(v.duration) ? +v.duration.toFixed(2) : 0,
      voicePlays: this.voicePlays,
      peak: 0, silentHits: 0, clock: 0, frozen: 0, fallback: false, sr: 0,
      ready: this.ready, clips: Object.keys(this.pools).length,
      confirmed: this.confirmed, last: this.last
    };
  }
};

/* ?audio=web keeps the old Web Audio engine reachable on this page for
   comparison; the default here is the plain <audio> engine. */
const AUDIO_ENGINE = (new URLSearchParams(location.search).get('audio') || 'html').toLowerCase();
const AudioKit = AUDIO_ENGINE === 'web' ? WebAudioKit : HtmlAudioKit;


/* ---------------- canvas + world scaffolding ---------------- */
const cv = document.getElementById('stage');
const ctx = cv.getContext('2d', { alpha: false });
const dbgEl = document.getElementById('dbg');

let W = 360, H = 640, DPR = 1, groundY = 460, horizon = 0;
let qDPRCap = 2, qLevel = 1, qChecks = 0;   // adaptive quality for slower phones
let back = null, glowWarm = null, flowerGlows = [], shadowSprite = null, bodyGrad = null, bodyGradS = 0;

const PAL = {
  skyTop: '#0a1a27', skyMid: '#16394c', skyLow: '#2f5f63',
  moon: '#fff4d6',
  hillFar: '#1d4150', hillMid: '#183840', hillNear: '#122f33',
  groundTop: '#1d4038', groundBot: '#0a1c1c',
  fur: '#ffd9b8', furShade: '#f0b98f', belly: '#fff2e2',
  ear: '#ffc9a6', earIn: '#ff9d9d',
  ink: '#3a2430', cheek: '#ff9d9d',
  glow: '#ffd79a'
};

function resize() {
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  DPR = Math.min(window.devicePixelRatio || 1, qDPRCap);
  W = vw; H = vh;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  cv.style.width = W + 'px'; cv.style.height = H + 'px';
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  groundY = Math.round(H * (H > W ? 0.755 : 0.70));
  horizon = Math.round(groundY - Math.min(H * 0.30, 210));
  buildBack();
  buildGlows();
  if (creature) {
    creature.x = clamp(creature.x, W * 0.12, W * 0.88);
    creature.y = groundY;
    creature.s = fitScale();
  }
  flowers.forEach(f => { f.x = clamp(f.x, W * 0.06, W * 0.94); f.y = groundY; });
}

function fitScale() {
  return clamp(Math.min(W * 0.92, H * 0.55) / 250, 1.02, 1.95);
}

function buildGlows() {
  const mk = (rgb, size = 160) => {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d');
    const rad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    rad.addColorStop(0, `rgba(${rgb},0.95)`);
    rad.addColorStop(0.28, `rgba(${rgb},0.42)`);
    rad.addColorStop(0.62, `rgba(${rgb},0.12)`);
    rad.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = rad; g.fillRect(0, 0, size, size);
    return c;
  };
  glowWarm = mk('255,214,150');
  const sc = document.createElement('canvas'); sc.width = 128; sc.height = 64;
  const sctx = sc.getContext('2d');
  const sgr = sctx.createRadialGradient(64, 32, 0, 64, 32, 64);
  sgr.addColorStop(0, 'rgba(3,12,12,0.85)');
  sgr.addColorStop(0.55, 'rgba(3,12,12,0.35)');
  sgr.addColorStop(1, 'rgba(3,12,12,0)');
  sctx.fillStyle = sgr; sctx.fillRect(0, 0, 128, 64);
  shadowSprite = sc;
  flowerGlows = [
    mk('255,150,180'), mk('255,205,120'), mk('150,235,200'), mk('190,170,255'),
    mk('255,170,120'), mk('160,215,255'), mk('240,160,240'), mk('200,240,140')
  ];
}

function buildBack() {
  const c = document.createElement('canvas');
  c.width = Math.round(W * DPR); c.height = Math.round(H * DPR);
  const g = c.getContext('2d');
  g.setTransform(DPR, 0, 0, DPR, 0, 0);

  const sky = g.createLinearGradient(0, 0, 0, groundY);
  sky.addColorStop(0, PAL.skyTop);
  sky.addColorStop(0.45, PAL.skyMid);
  sky.addColorStop(0.82, PAL.skyLow);
  sky.addColorStop(1, '#4d7a6c');
  g.fillStyle = sky; g.fillRect(0, 0, W, groundY + 2);

  // stars
  let seed = 7;
  const rr = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < 120; i++) {
    const x = rr() * W, y = rr() * (horizon - 8);
    const r = rr() * 1.25 + 0.35;
    const a = 0.22 + rr() * 0.68 * (1 - y / (horizon + 1) * 0.55);
    g.fillStyle = `rgba(226,244,255,${a})`;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  }

  // moon + halo
  const mx = W * 0.76, my = Math.max(64, H * 0.155), mr = Math.min(W, H) * 0.088;
  const halo = g.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 4.2);
  halo.addColorStop(0, 'rgba(255,241,205,0.22)');
  halo.addColorStop(0.45, 'rgba(255,231,180,0.07)');
  halo.addColorStop(1, 'rgba(255,231,180,0)');
  g.fillStyle = halo; g.beginPath(); g.arc(mx, my, mr * 4.2, 0, TAU); g.fill();
  const mg = g.createRadialGradient(mx - mr * 0.3, my - mr * 0.35, mr * 0.1, mx, my, mr);
  mg.addColorStop(0, '#fffdf2'); mg.addColorStop(0.72, '#ffefc9'); mg.addColorStop(1, '#f2d9a6');
  g.fillStyle = mg; g.beginPath(); g.arc(mx, my, mr, 0, TAU); g.fill();
  g.fillStyle = 'rgba(226,199,150,0.30)';
  g.beginPath(); g.arc(mx + mr * 0.32, my - mr * 0.18, mr * 0.17, 0, TAU); g.fill();
  g.beginPath(); g.arc(mx - mr * 0.28, my + mr * 0.34, mr * 0.12, 0, TAU); g.fill();

  // layered hills
  const hills = (baseY, amp, color, phase, alpha) => {
    g.save(); g.globalAlpha = alpha; g.fillStyle = color;
    g.beginPath(); g.moveTo(-10, baseY);
    for (let x = -10; x <= W + 10; x += 14) {
      const y = baseY - Math.sin(x / W * Math.PI * 1.6 + phase) * amp - Math.sin(x / W * Math.PI * 0.7 + phase * 2) * amp * 0.45;
      g.lineTo(x, y);
    }
    g.lineTo(W + 10, groundY + 10); g.lineTo(-10, groundY + 10); g.closePath(); g.fill(); g.restore();
  };
  hills(horizon + (groundY - horizon) * 0.28, 26, PAL.hillFar, 0.4, 1);
  hills(horizon + (groundY - horizon) * 0.55, 20, PAL.hillMid, 2.1, 1);
  hills(groundY - 6, 12, PAL.hillNear, 4.2, 1);

  // mist above ground
  const mist = g.createLinearGradient(0, groundY - 90, 0, groundY + 6);
  mist.addColorStop(0, 'rgba(150,205,190,0)');
  mist.addColorStop(1, 'rgba(150,205,190,0.16)');
  g.fillStyle = mist; g.fillRect(0, groundY - 90, W, 96);

  // vignette
  const vg = g.createRadialGradient(W * 0.5, H * 0.62, Math.min(W, H) * 0.22, W * 0.5, H * 0.62, Math.max(W, H) * 0.78);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(2,10,16,0.42)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);

  // ground
  const gr = g.createLinearGradient(0, groundY, 0, H);
  gr.addColorStop(0, PAL.groundTop);
  gr.addColorStop(1, PAL.groundBot);
  g.fillStyle = gr; g.fillRect(0, groundY, W, H - groundY + 1);
  g.strokeStyle = 'rgba(180,235,205,0.20)'; g.lineWidth = 1.4;
  g.beginPath(); g.moveTo(0, groundY + 0.6); g.lineTo(W, groundY + 0.6); g.stroke();

  // soft moonlight pooling on the grass
  const pool = g.createRadialGradient(W * 0.5, groundY + 6, 10, W * 0.5, groundY + 6, Math.max(W, H) * 0.55);
  pool.addColorStop(0, 'rgba(150,220,180,0.10)');
  pool.addColorStop(1, 'rgba(150,220,180,0)');
  g.fillStyle = pool; g.fillRect(0, groundY, W, H - groundY);

  // pebbles + far tufts for depth
  let ps = 41;
  const pr = () => { ps = (ps * 9301 + 49297) % 233280; return ps / 233280; };
  for (let i = 0; i < 14; i++) {
    const px = pr() * W;
    const py = groundY + 16 + pr() * (H - groundY - 22);
    const prr = 1.0 + pr() * 2.6;
    g.fillStyle = `rgba(190,232,208,${0.025 + pr() * 0.03})`;
    g.beginPath(); g.ellipse(px, py, prr * 1.5, prr, 0, 0, TAU); g.fill();
  }

  back = c;
}

/* deterministic grass tufts, swayed every frame */
const grass = [];
(function seedGrass() {
  let s = 91;
  const rr = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  for (let i = 0; i < 108; i++) {
    grass.push({ x: rr(), d: rr(), h: 0.45 + rr() * 0.85, ph: rr() * TAU, lean: (rr() - 0.5) * 0.9 });
  }
})();

function drawGrass(t) {
  const baseY = groundY + 3;
  const k = H / 700;
  // three batched fills instead of one fill per blade
  ctx.beginPath();                                  // far, dark
  for (const b of grass) {
    if (b.d >= 0.55) continue;
    blade(b, baseY, k, 0.5, t);
  }
  ctx.fillStyle = 'rgba(40,86,74,0.72)'; ctx.fill();

  ctx.beginPath();                                  // near, dark
  for (const b of grass) {
    if (b.d < 0.55 || b.d >= 0.82) continue;
    blade(b, baseY, k, 1.0, t);
  }
  ctx.fillStyle = 'rgba(78,152,120,0.95)'; ctx.fill();

  ctx.beginPath();                                  // near, lit
  for (const b of grass) {
    if (b.d < 0.82) continue;
    blade(b, baseY, k, 1.0, t);
  }
  ctx.fillStyle = 'rgba(126,206,164,0.95)'; ctx.fill();
}

function blade(b, baseY, k, depth, t) {
  const x = b.x * W;
  const h = (5 + 13 * b.d) * k * b.h;
  const w = (0.9 + 1.5 * b.d) * depth;
  const sway = Math.sin(t * 1.05 + b.ph + x * 0.011) * (2.2 + 3.4 * b.d) + Math.sin(t * 2.2 + b.ph) * 0.6;
  const tipX = x + sway + b.lean * 10;
  const tipY = baseY - h;
  ctx.moveTo(x - w, baseY);
  ctx.quadraticCurveTo(x - w * 0.45 + sway * 0.4, baseY - h * 0.55, tipX, tipY);
  ctx.quadraticCurveTo(x + w * 0.45 + sway * 0.4, baseY - h * 0.55, x + w, baseY);
  ctx.closePath();
}

/* ---------------- the character: a glow-tailed meadow creature ---------------- */
const SCALE_NOTES = [523.25, 587.33, 659.25, 783.99, 880.00, 1046.50, 1174.66, 1318.51];

const creature = {
  x: 0, y: 0, s: 1, facing: 1,
  jump: null, squash: 0, squashV: 0,
  earL: 0, earLV: 0, earR: 0, earRV: 0,
  tail: 0, tailV: 0,
  blink: 0, nextBlink: 2.2, blinkDouble: false,
  eyeX: 0, eyeY: 0, eyeTX: 0, eyeTY: 0,
  react: 0, cheer: 0, spin: 0, spinT: 0,
  idleT: 0, nextIdle: 4.0,
  lookT: 0, nextLook: 3.0,
  glowPulse: 0,
  hopCount: 0
};

function creatureBody(s) { return { r: 33 * s, cy: -36 * s }; }

function startJump(tx, opts = {}) {
  const c = creature;
  const dist = Math.abs(tx - c.x);
  const dur = clamp(0.30 + dist / 1500, 0.30, 0.58);
  const h = opts.h != null ? opts.h : clamp(46 + dist * 0.22, 46, 118) * c.s;
  const fromY = c.jump ? c.jump.curY : c.y;
  c.jump = {
    x0: c.x, x1: clamp(tx, W * 0.08, W * 0.92),
    y0: fromY, t: 0, dur, h,
    startSquash: c.squash
  };
  c.facing = (tx >= c.x) ? 1 : -1;
  c.squashV = 4.6;                 // stretch on launch
  c.tailV -= 3.2;
  c.idleT = 0;
  if (!opts.silent) AudioKit.hop();
}

function land(px, opts = {}) {
  const c = creature;
  c.x = px; c.y = groundY;
  c.squashV = -6.2;                // compress on impact
  c.earLV -= 5.5; c.earRV -= 5.5;
  c.tailV += 4.0;
  if (!opts.silent) AudioKit.land();
  spawnDust(px, groundY);
  if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
}

function updateCreature(dt, t) {
  const c = creature;
  const cy = -36 * c.s;

  // squash-and-stretch spring
  const k = 520, damp = 19;
  c.squashV += (-k * c.squash - damp * c.squashV) * dt;
  c.squash += c.squashV * dt;
  c.squash = clamp(c.squash, -0.42, 0.34);

  // secondary motion: ears and tail follow with lag
  const target = clamp(-c.squash * 0.9 + Math.sin(t * 2.2) * 0.05, -0.5, 0.5);
  c.earLV += (-260 * (c.earL - target) - 15 * c.earLV) * dt;
  c.earL += c.earLV * dt;
  const target2 = clamp(-c.squash * 0.9 + Math.sin(t * 2.2 + 0.5) * 0.05, -0.5, 0.5);
  c.earRV += (-260 * (c.earR - target2) - 15 * c.earRV) * dt;
  c.earR += c.earRV * dt;
  c.tailV += (-300 * (c.tail - Math.sin(t * 1.9) * 0.18) - 12 * c.tailV) * dt;
  c.tail += c.tailV * dt;

  // flight
  if (c.jump) {
    const j = c.jump;
    j.t += dt;
    const p = clamp(j.t / j.dur, 0, 1);
    c.x = lerp(j.x0, j.x1, ease.inOutSine(p));
    const arc = Math.sin(Math.PI * p);
    c.y = groundY - (j.y0 < groundY ? 0 : 0) - (j.h * arc) - (groundY - j.y0) * (1 - p);
    j.curY = c.y;
    // vertical velocity drives stretch
    const vy = -j.h * Math.PI * Math.cos(Math.PI * p) / j.dur;
    c.squashV -= vy * 0.0022;
    if (p > 0.06 && Math.random() < 0.55) {
      addParticle({
        type: 'spark', x: c.x + rnd(-6, 6), y: c.y - rnd(18, 46) * c.s,
        vx: rnd(-18, 18), vy: rnd(4, 26), life: 0, max: rnd(0.32, 0.6),
        r: rnd(1.0, 2.2), color: pick(['#ffe9b8', '#fff6dc', '#ffd0dc'])
      });
    }
    if (p >= 1) {
      c.jump = null;
      const fromX = j.x0;
      land(j.x1);
      if (Math.abs(j.x1 - fromX) > 18 * c.s) onTravelLanding(j.x1);
    }
  } else {
    c.y = groundY;
  }

  // blinking
  c.nextBlink -= dt;
  if (c.nextBlink <= 0) {
    c.blink = 1;
    c.nextBlink = rnd(2.3, 5.4);
    c.blinkDouble = Math.random() < 0.28;
  }
  if (c.blink > 0) {
    c.blink -= dt * 6.4;
    if (c.blink <= 0 && c.blinkDouble) { c.blinkDouble = false; c.blink = 0.75; }
  }

  // eyes follow the last touch point
  const recent = (performance.now() - pointer.lastTap) < 2200;
  const lookX = recent ? pointer.x : (c.x + pointer.idleX);
  const lookY = recent ? pointer.y : (c.y + cy + pointer.idleY);
  c.eyeTX = clamp((lookX - c.x) / (110 * c.s), -1, 1);
  c.eyeTY = clamp((lookY - (c.y + cy)) / (120 * c.s), -1, 1);
  c.eyeX = lerp(c.eyeX, c.eyeTX, 1 - Math.pow(0.0015, dt));
  c.eyeY = lerp(c.eyeY, c.eyeTY, 1 - Math.pow(0.0015, dt));

  // idle life: look around, small in-place hop
  c.idleT += dt;
  c.lookT += dt;
  if (c.lookT > c.nextLook) {
    c.lookT = 0; c.nextLook = rnd(2.6, 5.0);
    pointer.idleX = rnd(-1, 1) * 90; pointer.idleY = rnd(-40, 30);
  }
  if (c.idleT > c.nextIdle && !c.jump && c.react <= 0 && !celebrating) {
    c.idleT = 0; c.nextIdle = rnd(4.5, 8.0);
    if (Math.random() < 0.65) startJump(c.x + (Math.random() < 0.5 ? -1 : 1) * rnd(6, 26) * c.s, { h: 20 * c.s, silent: true });
    else c.earLV += 3.5;
  }

  if (c.react > 0) c.react = Math.max(0, c.react - dt);
  if (c.cheer > 0) c.cheer = Math.max(0, c.cheer - dt);
  if (c.spinT > 0) { c.spinT = Math.max(0, c.spinT - dt); c.spin += dt * 9.5; }
  else c.spin = lerp(c.spin, 0, 1 - Math.pow(0.001, dt));

  c.glowPulse = 0.5 + 0.5 * Math.sin(t * 1.6);
}

function drawCreature(t) {
  const c = creature;
  const s = c.s;
  const r = 33 * s;
  const breathe = 1 + Math.sin(t * 1.55) * 0.018;
  const sq = c.squash;
  const sx = (1 - sq * 0.55) * breathe;
  const sy = (1 + sq) / breathe;
  const air = clamp((groundY - c.y) / (120 * s), 0, 1);

  // ground shadow
  const shW = r * (1.45 - air * 0.45) * (1 + sq * 0.25);
  const shA = 0.30 * (1 - air * 0.55);
  ctx.save();
  ctx.globalAlpha = shA * 3.0;
  ctx.drawImage(shadowSprite, c.x - shW, groundY + 2 - shW * 0.30, shW * 2, shW * 0.60);
  ctx.restore();

  // warm glow behind the body
  const gsize = r * 4.2;
  const ga = 0.36 + c.glowPulse * 0.08 + (c.cheer > 0 ? 0.16 : 0) + air * 0.08;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = ga;
  ctx.drawImage(glowWarm, c.x - gsize / 2, c.y - 40 * s - gsize / 2, gsize, gsize);
  ctx.restore();

  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.scale(sx, sy);
  if (c.spinT > 0) {
    const k = Math.sin(c.spin);
    ctx.scale(clamp(Math.abs(k) * 0.55 + 0.45, 0.45, 1), 1);
    ctx.translate(0, -Math.abs(Math.sin(c.spin * 0.5)) * 10 * s);
  }
  ctx.scale(c.facing, 1);
  if (c.jump) ctx.rotate(clamp(c.squash * 0.16, -0.1, 0.1));

  const bodyCy = -36 * s;

  // ---- tail (behind) ----
  const tailA = c.tail;
  const puffX = -r * 0.86, puffY = bodyCy + r * 0.86 + Math.sin(t * 1.9) * 1.8 * s + tailA * 5 * s;
  const puffR = r * 0.26;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.38;
  const tg = puffR * 4.4;
  ctx.drawImage(glowWarm, puffX - tg / 2, puffY - tg / 2, tg, tg);
  ctx.restore();
  ctx.fillStyle = '#ffcfa9';
  ctx.beginPath(); ctx.arc(puffX, puffY, puffR, 0, TAU); ctx.fill();
  ctx.fillStyle = 'rgba(255,238,214,0.9)';
  ctx.beginPath(); ctx.arc(puffX - puffR * 0.22, puffY - puffR * 0.26, puffR * 0.42, 0, TAU); ctx.fill();

  // ---- ears (behind head) ----
  const earBase = bodyCy - r * 0.86;
  const drawEar = (dir, ang) => {
    ctx.save();
    ctx.translate(dir * r * 0.42, earBase + r * 0.16);
    ctx.rotate(dir * (0.16 + ang * 0.55) - dir * 0.12);
    const eh = r * 1.34, ew = r * 0.42;
    ctx.fillStyle = PAL.ear;
    ctx.beginPath();
    ctx.moveTo(-ew * 0.5, 0);
    ctx.quadraticCurveTo(-ew * 0.75, -eh * 0.72, 0, -eh);
    ctx.quadraticCurveTo(ew * 0.78, -eh * 0.7, ew * 0.5, 0);
    ctx.quadraticCurveTo(0, eh * 0.16, -ew * 0.5, 0);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(150,86,72,0.30)'; ctx.lineWidth = 1.6 * s; ctx.stroke();
    ctx.fillStyle = PAL.earIn;
    ctx.beginPath();
    ctx.moveTo(-ew * 0.16, -eh * 0.16);
    ctx.quadraticCurveTo(-ew * 0.34, -eh * 0.62, 0, -eh * 0.78);
    ctx.quadraticCurveTo(ew * 0.36, -eh * 0.6, ew * 0.16, -eh * 0.16);
    ctx.quadraticCurveTo(0, -eh * 0.02, -ew * 0.16, -eh * 0.16);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  };
  drawEar(-1, c.earL);
  drawEar(1, c.earR);

  // ---- feet ----
  const footLift = air * 6 * s;
  ctx.fillStyle = PAL.furShade;
  ctx.beginPath(); ctx.ellipse(-r * 0.42, -3 * s - footLift, r * 0.34, r * 0.20, 0, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.ellipse(r * 0.42, -3 * s - footLift, r * 0.34, r * 0.20, 0, 0, TAU); ctx.fill();

  // ---- body ----
  if (!bodyGrad || bodyGradS !== s) {
    bodyGrad = ctx.createRadialGradient(-r * 0.34, bodyCy - r * 0.42, r * 0.12, 0, bodyCy, r * 1.28);
    bodyGrad.addColorStop(0, '#fff0dc');
    bodyGrad.addColorStop(0.5, PAL.fur);
    bodyGrad.addColorStop(1, PAL.furShade);
    bodyGradS = s;
  }
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.ellipse(0, bodyCy, r * 0.98, r * 1.04, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(120,66,58,0.26)'; ctx.lineWidth = 1.8 * s; ctx.stroke();

  // belly
  ctx.fillStyle = 'rgba(255,250,240,0.92)';
  ctx.beginPath(); ctx.ellipse(0, bodyCy + r * 0.34, r * 0.56, r * 0.62, 0, 0, TAU); ctx.fill();

  // ---- arms ----
  const armSwing = c.jump ? Math.sin(t * 14) * 0.5 : Math.sin(t * 2.0) * 0.10;
  const drawArm = (dir) => {
    ctx.save();
    ctx.translate(dir * r * 0.86, bodyCy + r * 0.22);
    ctx.rotate(dir * (0.35 + armSwing * 0.5) + (c.jump ? dir * 0.28 : 0));
    ctx.fillStyle = PAL.fur;
    ctx.beginPath(); ctx.ellipse(0, r * 0.16, r * 0.19, r * 0.30, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(120,66,58,0.22)'; ctx.lineWidth = 1.4 * s; ctx.stroke();
    ctx.restore();
  };
  drawArm(-1); drawArm(1);

  // ---- face ----
  const eyeY = bodyCy - r * 0.16;
  const eyeDX = r * 0.34;
  const blinkK = clamp(c.blink, 0, 1);
  const eyeOpen = (1 - blinkK) * (c.react > 0 ? 1.18 : 1) * (c.cheer > 0 ? 1.1 : 1);
  const eyeR = r * 0.175;
  const pupilR = r * 0.115;

  const drawEye = (dir) => {
    const ex = dir * eyeDX;
    ctx.save();
    ctx.translate(ex, eyeY);
    ctx.scale(1, Math.max(0.06, eyeOpen));
    ctx.fillStyle = PAL.ink;
    ctx.beginPath(); ctx.ellipse(0, 0, eyeR * 1.06, eyeR * 1.22, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(c.eyeX * pupilR * 0.5 - eyeR * 0.26, c.eyeY * pupilR * 0.4 - eyeR * 0.34, eyeR * 0.30, eyeR * 0.32, 0, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.ellipse(c.eyeX * pupilR * 0.5 + eyeR * 0.22, c.eyeY * pupilR * 0.4 + eyeR * 0.30, eyeR * 0.16, eyeR * 0.16, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  };
  drawEye(-1); drawEye(1);

  // cheeks
  ctx.fillStyle = 'rgba(255,138,138,0.42)';
  ctx.beginPath(); ctx.ellipse(-r * 0.58, eyeY + r * 0.30, r * 0.16, r * 0.11, 0, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.ellipse(r * 0.58, eyeY + r * 0.30, r * 0.16, r * 0.11, 0, 0, TAU); ctx.fill();

  // nose + mouth
  ctx.fillStyle = 'rgba(150,84,90,0.75)';
  ctx.beginPath(); ctx.ellipse(0, eyeY + r * 0.16, r * 0.052, r * 0.042, 0, 0, TAU); ctx.fill();
  const mouthOpen = c.react > 0 || c.cheer > 0;
  ctx.strokeStyle = 'rgba(96,52,58,0.85)'; ctx.lineWidth = 1.7 * s; ctx.lineCap = 'round';
  if (mouthOpen) {
    const mh = r * (0.13 + 0.05 * Math.sin(t * 22));
    ctx.fillStyle = 'rgba(120,58,66,0.9)';
    ctx.beginPath(); ctx.ellipse(0, eyeY + r * 0.36, r * 0.13, mh, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,140,150,0.9)';
    ctx.beginPath(); ctx.ellipse(0, eyeY + r * 0.42, r * 0.07, mh * 0.5, 0, 0, TAU); ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(-r * 0.11, eyeY + r * 0.30);
    ctx.quadraticCurveTo(0, eyeY + r * 0.42, r * 0.11, eyeY + r * 0.30);
    ctx.stroke();
  }

  ctx.restore();

  // little sparkle ring while cheering
  if (c.cheer > 0) {
    const k = 1 - c.cheer / 1.6;
    ctx.save();
    ctx.globalAlpha = clamp(1 - k, 0, 1) * 0.7;
    ctx.strokeStyle = '#ffe9b8'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(c.x, c.y - 40 * s, r * (1.2 + k * 2.4), 0, TAU); ctx.stroke();
    ctx.restore();
  }
}

/* ---------------- flowers, light and small life ---------------- */
const flowers = [];
let bloomIndex = 0;
const particles = [];
const fireflies = [];
const butterflies = [];
let celebrating = 0, rainbowA = 0, celebrationT = 0;

const FLOWER_COLORS = [
  ['#ff9fb6', '#ffd0dc'], ['#ffc46b', '#ffe6b5'], ['#8fe3c2', '#c8f6e4'],
  ['#b7a6ff', '#dcd4ff'], ['#ff9f7a', '#ffd2bd'], ['#8ecbff', '#cbe8ff'],
  ['#f0a3ea', '#fbd6f7'], ['#c2ea7f', '#e2f7bc']
];

function bloom(x) {
  const ci = bloomIndex % FLOWER_COLORS.length;
  const note = SCALE_NOTES[bloomIndex % SCALE_NOTES.length];
  const side = (bloomIndex % 2 === 0) ? 1 : -1;
  const off = side * (36 * creature.s + rnd(0, 8));
  let fx = x + off;
  if (fx < W * 0.07 || fx > W * 0.93) fx = x - off;
  flowers.push({
    x: clamp(fx, W * 0.06, W * 0.94), y: groundY,
    age: 0, ci, note, phase: rnd(0, TAU),
    h: (44 + Math.random() * 20) * (H / 700) * clamp(W / 380, 0.85, 1.2),
    fade: 0, dying: false
  });
  AudioKit.bloom(note);
  spawnBloomSparkle(flowers[flowers.length - 1]);
  bloomIndex++;
  if (flowers.length > 8) {
    const old = flowers.find(f => !f.dying);
    if (old) old.dying = true;
  }
  if (bloomIndex >= 8 && !celebrating) startCelebration();
}

function onTravelLanding(x) { bloom(x); }

function startCelebration() {
  celebrating = 1; celebrationT = 0;
  bloomIndex = 0;                       // one celebration per round, never re-triggered mid-party
  AudioKit.celebrate();
  AudioKit.playVoice(0.85, 0.40);
  AudioKit.swoosh();
  creature.spinT = 1.15;
  creature.cheer = 1.6;
  creature.react = 1.2;
  if (creature.jump) creature.jump = null;
  startJump(clamp(creature.x + (Math.random() < 0.5 ? -1 : 1) * W * 0.12, W * 0.2, W * 0.8), { h: 74 * creature.s });
}

function updateFlowers(dt, t) {
  for (let i = flowers.length - 1; i >= 0; i--) {
    const f = flowers[i];
    f.age += dt;
    if (f.dying) f.fade += dt;
    if (f.fade > 0.9) { flowers.splice(i, 1); continue; }
  }
  if (celebrating) {
    celebrationT += dt;
    rainbowA = clamp(rainbowA + dt * 2.2, 0, 1);
    if (celebrationT > 1.35 && !flowers.burst) {
      flowers.burst = true;
      flowers.forEach(f => { if (!f.dying) { f.dying = true; spawnPetalBurst(f); } });
    }
    if (celebrationT > 2.9) {
      celebrating = 0; celebrationT = 0;
      flowers.burst = false;
    }
  } else {
    rainbowA = clamp(rainbowA - dt * 1.6, 0, 1);
  }
}

function drawFlowers(t) {
  for (const f of flowers) {
    const grow = ease.outCubic(clamp(f.age / 0.42, 0, 1));
    const fade = f.dying ? clamp(1 - f.fade / 0.9, 0, 1) : 1;
    const sway = Math.sin(t * 1.25 + f.phase) * 0.055 + Math.sin(t * 2.1 + f.phase * 1.7) * 0.02;
    const h = f.h * grow;
    const topX = f.x + Math.sin(sway) * h * 0.35;
    const topY = f.y - h;

    ctx.save();
    ctx.globalAlpha = fade;

    // stem
    ctx.strokeStyle = 'rgba(126,198,156,0.92)';
    ctx.lineWidth = 3.4; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(f.x, f.y + 1);
    ctx.quadraticCurveTo(f.x + Math.sin(sway) * h * 0.18, f.y - h * 0.55, topX, topY);
    ctx.stroke();

    // leaves
    const leafAt = 0.42;
    const lx = lerp(f.x, topX, leafAt), ly = lerp(f.y, topY, leafAt);
    ctx.fillStyle = 'rgba(130,205,160,0.8)';
    for (const dir of [-1, 1]) {
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(dir * (0.9 + sway * 2));
      ctx.beginPath(); ctx.ellipse(dir * 7, 0, 9.5, 4.0, 0, 0, TAU); ctx.fill();
      ctx.restore();
    }

    // glow
    const cols = FLOWER_COLORS[f.ci];
    const gs = 62 * (0.75 + grow * 0.35);
    const pulse = 0.55 + 0.45 * Math.sin(t * 2.2 + f.phase);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = fade * (0.36 + pulse * 0.22) * (celebrating ? 1.35 : 1);
    ctx.drawImage(flowerGlows[f.ci], topX - gs / 2, topY - gs / 2, gs, gs);
    ctx.restore();

    // petals
    const open = ease.outElastic(clamp((f.age - 0.10) / 0.55, 0, 1));
    const petalLen = 15.5 * open * clamp(W / 380, 0.85, 1.15);
    const n = 6;
    const spin = t * 0.10 + sway * 0.6;
    ctx.save();
    ctx.translate(topX, topY);
    const d1 = petalLen * 0.62, d2 = petalLen * 0.66;
    ctx.fillStyle = cols[0];
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + spin;
      ctx.ellipse(Math.sin(a) * d1, -Math.cos(a) * d1, petalLen * 0.42, petalLen * 0.72, a, 0, TAU);
    }
    ctx.fill();
    ctx.fillStyle = cols[1];
    ctx.globalAlpha = fade * 0.85;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + spin;
      ctx.ellipse(Math.sin(a) * d2, -Math.cos(a) * d2, petalLen * 0.20, petalLen * 0.42, a, 0, TAU);
    }
    ctx.fill();
    ctx.globalAlpha = fade;
    ctx.fillStyle = '#fff6dc';
    ctx.beginPath(); ctx.arc(0, 0, petalLen * 0.40, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,206,120,0.95)';
    ctx.beginPath(); ctx.arc(0, 0, petalLen * 0.22, 0, TAU); ctx.fill();
    ctx.restore();
    ctx.restore();
  }
}

/* ---- particles ---- */
function addParticle(p) { if (particles.length < 170) particles.push(p); }

function spawnDust(x, y) {
  for (let i = 0; i < 9; i++) {
    const dir = i < 5 ? -1 : 1;
    addParticle({
      type: 'dust', x: x + dir * rnd(2, 12), y: y - rnd(0, 3),
      vx: dir * rnd(18, 74), vy: -rnd(4, 26), life: 0, max: rnd(0.42, 0.72),
      r: rnd(2.4, 5.4)
    });
  }
  addParticle({ type: 'ring', x, y: y - 1, life: 0, max: 0.52, r0: 8, r1: 46 });
}

function spawnBloomSparkle(f) {
  const cols = FLOWER_COLORS[f.ci];
  for (let i = 0; i < 14; i++) {
    const a = rnd(0, TAU), sp = rnd(30, 110);
    addParticle({
      type: 'spark', x: f.x, y: f.y - 40, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40,
      life: 0, max: rnd(0.6, 1.15), r: rnd(1.6, 3.4), color: Math.random() < 0.5 ? cols[0] : cols[1]
    });
  }
}

function spawnPetalBurst(f) {
  const cols = FLOWER_COLORS[f.ci];
  for (let i = 0; i < 9; i++) {
    addParticle({
      type: 'petal', x: f.x + rnd(-8, 8), y: f.y - f.h * 0.8, vx: rnd(-42, 42), vy: rnd(-95, -34),
      life: 0, max: rnd(1.5, 2.6), r: rnd(3.2, 6.2), color: cols[0], rot: rnd(0, TAU), vr: rnd(-3, 3)
    });
  }
}

function spawnCheerSparkle(x, y, n = 16) {
  for (let i = 0; i < n; i++) {
    const a = rnd(0, TAU), sp = rnd(40, 150);
    addParticle({
      type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30,
      life: 0, max: rnd(0.5, 1.0), r: rnd(1.5, 3.2),
      color: pick(['#ffe9b8', '#ffd0dc', '#c8f6e4', '#ffffff'])
    });
  }
}

function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life += dt;
    if (p.life >= p.max) { particles.splice(i, 1); continue; }
    if (p.type === 'dust') {
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 130 * dt; p.vx *= 0.94;
    } else if (p.type === 'spark') {
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 120 * dt; p.vx *= 0.97;
    } else if (p.type === 'petal') {
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vy += 46 * dt; p.vx += Math.sin(p.life * 3 + p.rot) * 14 * dt;
      p.rot += p.vr * dt;
    }
  }
}

function drawParticles() {
  for (const p of particles) {
    const k = p.life / p.max;
    if (p.type === 'ring') {
      const r = lerp(p.r0, p.r1, ease.outCubic(k));
      ctx.save();
      ctx.globalAlpha = (1 - k) * 0.5;
      ctx.strokeStyle = 'rgba(200,245,220,0.9)'; ctx.lineWidth = 2 * (1 - k) + 0.6;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, r, r * 0.34, 0, 0, TAU); ctx.stroke();
      ctx.restore();
    } else if (p.type === 'dust') {
      ctx.save();
      ctx.globalAlpha = (1 - k) * 0.42;
      ctx.fillStyle = 'rgba(198,232,214,0.9)';
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (1 + k * 0.8), 0, TAU); ctx.fill();
      ctx.restore();
    } else if (p.type === 'spark') {
      ctx.save();
      ctx.globalAlpha = (1 - k);
      ctx.fillStyle = p.color;
      const rr = p.r * (1 - k * 0.35);
      ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, TAU); ctx.fill();
      ctx.globalAlpha = (1 - k) * 0.35;
      ctx.beginPath(); ctx.arc(p.x, p.y, rr * 2.6, 0, TAU); ctx.fill();
      ctx.restore();
    } else if (p.type === 'petal') {
      ctx.save();
      ctx.globalAlpha = (1 - k) * 0.95;
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.ellipse(0, 0, p.r, p.r * 0.55, 0, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }
}

/* ---- fireflies + butterflies ---- */
function seedLife() {
  fireflies.length = 0;
  for (let i = 0; i < 14; i++) {
    fireflies.push({
      bx: rnd(0.04, 0.96), by: rnd(0.40, 0.94), ph: rnd(0, TAU),
      sp: rnd(0.25, 0.7), rad: rnd(8, 34), sz: rnd(1.2, 2.4)
    });
  }
  butterflies.length = 0;
  for (let i = 0; i < 2; i++) {
    butterflies.push({ x: rnd(0.2, 0.8), y: rnd(0.45, 0.7), ph: rnd(0, TAU), sp: rnd(0.5, 0.9), target: null, hue: i });
  }
}

function drawFireflies(t) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const f of fireflies) {
    const x = (f.bx * W) + Math.sin(t * f.sp + f.ph) * f.rad;
    const y = (f.by * groundY) + Math.cos(t * f.sp * 0.8 + f.ph * 1.3) * f.rad * 0.6;
    const a = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.8 + f.ph * 2.4));
    ctx.globalAlpha = a;
    ctx.fillStyle = '#f4ffd8';
    ctx.beginPath(); ctx.arc(x, y, f.sz, 0, TAU); ctx.fill();
    ctx.globalAlpha = a * 0.10;
    ctx.beginPath(); ctx.arc(x, y, f.sz * 3.4, 0, TAU); ctx.fill();
  }
  ctx.restore();
}

function updateButterflies(dt, t) {
  const want = flowers.length >= 3 ? 2 : 0;
  while (butterflies.length > want) butterflies.pop();
  while (butterflies.length < want) butterflies.push({ x: W * rnd(0.2, 0.8), y: groundY * rnd(0.45, 0.7), ph: rnd(0, TAU), sp: rnd(0.5, 0.9) });
  for (const b of butterflies) {
    if (!b.target || Math.hypot(b.target.x - b.x, b.target.y - b.y) < 14 || Math.random() < dt * 0.35) {
      const f = flowers[(Math.random() * flowers.length) | 0];
      b.target = f ? { x: f.x + rnd(-18, 18), y: f.y - f.h - rnd(4, 22) } : { x: W * rnd(0.2, 0.8), y: groundY * rnd(0.5, 0.8) };
    }
    const dx = b.target.x - b.x, dy = b.target.y - b.y;
    const d = Math.hypot(dx, dy) || 1;
    b.x += (dx / d) * 34 * dt * b.sp + Math.sin(t * 5 + b.ph) * 12 * dt;
    b.y += (dy / d) * 30 * dt * b.sp + Math.cos(t * 6 + b.ph) * 10 * dt;
  }
}

function drawButterflies(t) {
  for (const b of butterflies) {
    const flap = Math.sin(t * 16 + b.ph);
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(Math.sin(t * 2 + b.ph) * 0.25);
    const col = b.hue ? '#ffd9f2' : '#ffe9b8';
    for (const dir of [-1, 1]) {
      ctx.save();
      ctx.scale(dir * (0.35 + Math.abs(flap) * 0.75), 1);
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.9;
      ctx.beginPath(); ctx.ellipse(6.5, -1.5, 8.4, 5.4, -0.35, 0, TAU); ctx.fill();
      ctx.globalAlpha = 0.7;
      ctx.beginPath(); ctx.ellipse(5.4, 3.4, 5.4, 3.8, 0.4, 0, TAU); ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = 'rgba(80,50,60,0.85)';
    ctx.beginPath(); ctx.ellipse(0, 0, 2.2, 5.4, 0, 0, TAU); ctx.fill();
    ctx.restore();
  }
}

function drawRainbow(t) {
  if (rainbowA <= 0.01) return;
  const cx = W * 0.5, cy = groundY + 14;
  const maxR = Math.min(W * 0.72, H * 0.42);
  const bands = ['#ff8f9e', '#ffb782', '#ffe6a0', '#9ff0b6', '#8fc9ff', '#c0a6ff'];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = rainbowA * 0.30;
  ctx.lineCap = 'round';
  bands.forEach((c, i) => {
    ctx.strokeStyle = c;
    ctx.lineWidth = maxR * 0.055;
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * (0.52 + i * 0.062), Math.PI * 1.06, Math.PI * 1.94);
    ctx.stroke();
  });
  ctx.restore();
}

/* ---------------- touch ---------------- */
const pointer = { x: 0, y: 0, active: false, idleX: 0, idleY: 0, lastTap: -1e9, taps: 0 };
let hintFade = 1;

function creatureHit(x, y) {
  const c = creature, r = 40 * c.s, cy = c.y - 38 * c.s;
  return Math.hypot(x - c.x, (y - cy) * 1.05) < r * 1.05;
}

function onTap(x, y) {
  const errs = window.__errs || (window.__errs = []);
  try { AudioKit.gesture(); } catch (e) { errs.push('audio: ' + e.message); }
  pointer.x = x; pointer.y = y; pointer.active = true;
  pointer.lastTap = performance.now(); pointer.taps++;
  if (hintFade > 0) hintFade = 0;

  try { sceneTap(x, y); } catch (e) { errs.push('tap: ' + e.message); }
}

function tapWorld(x, y) {
  if (creatureHit(x, y)) {
    creature.react = 1.0;
    creature.cheer = Math.max(creature.cheer, 0.55);
    creature.squashV = -3.2;
    creature.earLV += 4.2; creature.earRV += 4.2;
    AudioKit.giggle();
    spawnCheerSparkle(creature.x, creature.y - 46 * creature.s, 12);
    if (!creature.jump) startJump(creature.x, { h: 20 * creature.s, silent: true });
  } else {
    startJump(x);
  }
}

cv.addEventListener('pointerdown', e => {
  e.preventDefault();
  const rect = cv.getBoundingClientRect();
  onTap(e.clientX - rect.left, e.clientY - rect.top);
}, { passive: false });

cv.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
/* a second, independent chance to resume: some phones only hand the audio
   device back on the gesture that follows the one that started it */
for (const ev of ['pointerup', 'touchend', 'click']) {
  document.addEventListener(ev, () => { try { AudioKit.gesture(); } catch (e) {} }, { passive: true });
}
cv.addEventListener('gesturestart', e => e.preventDefault());
document.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('dblclick', e => e.preventDefault());

/* soft hint: pulsing rings around the character until the first touch */
function drawHint(t) {
  if (hintFade <= 0.01) return;
  const c = creature, cy = c.y - 38 * c.s;
  ctx.save();
  ctx.globalAlpha = hintFade * 0.55;
  for (let i = 0; i < 3; i++) {
    const k = ((t * 0.55 + i / 3) % 1);
    const r = 30 * c.s + k * 46 * c.s;
    ctx.globalAlpha = hintFade * 0.45 * (1 - k);
    ctx.strokeStyle = '#ffe9b8'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(c.x, cy, r, 0, TAU); ctx.stroke();
  }
  ctx.restore();
}

/* ---------------- frame loop + measurement ---------------- */
let lastTs = 0, worldT = 0, rafId = 0;
const frameMs = [];
const perf = { frames: 0, start: 0, fpsNow: 0, worst: 0 };

function meadowUpdate(dt, t) {
  updateCreature(dt, t);
  updateFlowers(dt, t);
  updateParticles(dt);
  updateButterflies(dt, t);
  if (hintFade > 0 && pointer.taps === 0) hintFade = 0.75 + 0.25 * Math.sin(t * 2);
}

function meadowRender(t) {
  if (back) ctx.drawImage(back, 0, 0, W, H);
  drawRainbow(t);
  drawGrass(t);
  drawFlowers(t);
  drawButterflies(t);
  drawFireflies(t);
  drawCreature(t);
  drawParticles();
  drawHint(t);
}

function frame(ts) {
  rafId = requestAnimationFrame(frame);
  if (!lastTs) { lastTs = ts; perf.start = ts; return; }
  let dtRaw = (ts - lastTs) / 1000;
  lastTs = ts;
  if (dtRaw > 0.25) dtRaw = 0.25;            // tab wake: don't teleport
  const dt = Math.min(dtRaw, 0.05);
  worldT += dt;
  perf.frames++;
  frameMs.push(dtRaw * 1000);
  if (frameMs.length > 400) frameMs.shift();
  sceneUpdate(dt, worldT);
  sceneRender(worldT);
  if (perf.frames % 60 === 0) adaptQuality();
  if (dbgOn && perf.frames % 12 === 0) {
    const st = fpsStats();
    const a = AudioKit.status();
    dbgEl.textContent = `fps ${st.avg.toFixed(1)}  p5 ${st.p5.toFixed(1)}  worst ${st.worst.toFixed(0)}ms\n` +
      `frames ${perf.frames}  flowers ${flowers.length}  bloom ${bloomIndex}  room ${SC.cur}\n` +
      `audio ${a.state} on:${a.on} snd:${a.sounds} err:${a.errors} reb:${a.rebuilds} peak:${a.peak}\n` +
      `clock ${a.clock}s sr:${a.sr} frozen:${a.frozen} fallback:${a.fallback}\n` +
      `engine ${a.engine || 'web'} clips:${a.clips || 0}/${a.ready || 0} ok:${a.confirmed || 0} last:${a.last || '-'}\n` +
      `taps ${pointer.taps}  voice ${a.voice}s x${a.voicePlays}${a.lastError ? '\n!' + a.lastError : ''}`;
  }
}

function adaptQuality() {
  if (frameMs.length < 50) return;
  const recent = frameMs.slice(-50);
  const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
  if (avg > 21.5 && qDPRCap > 1.26) {          // slower than ~46 fps: shed pixels once
    qDPRCap = Math.max(1.25, qDPRCap - 0.375);
    qLevel = qDPRCap / 2;
    qChecks++;
    resize();
  }
}

function fpsStats() {
  if (!frameMs.length) return { avg: 0, p5: 0, worst: 0, under20: 0, n: 0 };
  const arr = frameMs.slice().sort((a, b) => a - b);
  const sum = arr.reduce((a, b) => a + b, 0);
  const p5idx = Math.floor(arr.length * 0.95);
  return {
    avg: 1000 / (sum / arr.length),
    p5: 1000 / arr[p5idx],
    worst: arr[arr.length - 1],
    under20: arr.filter(v => v <= 20).length / arr.length,
    n: arr.length
  };
}

let dbgOn = false;

/* ---------------- sound toggle ---------------- */
const sndBtn = document.getElementById('snd');
sndBtn.addEventListener('pointerdown', e => {
  e.stopPropagation();
  if (!AudioKit.ctx) AudioKit.unlock();
  AudioKit.setOn(!AudioKit.on);
  sndBtn.classList.toggle('off', !AudioKit.on);
  sndBtn.setAttribute('aria-pressed', String(AudioKit.on));
  sndBtn.style.opacity = AudioKit.on ? '.55' : '.4';
});

/* ---------------- boot ---------------- */
function boot() {
  resize();
  creature.x = W * 0.5;
  creature.y = groundY;
  creature.s = fitScale();
  seedLife();
  dbgOn = /[?&](dbg|diag)=1/.test(location.search);
  if (AudioKit.engine === 'html' && AudioKit.build) AudioKit.build();
  if (dbgOn) dbgEl.style.display = 'block';
  rafId = requestAnimationFrame(frame);

  setInterval(() => {
    const a = AudioKit.status();
    sndBtn.classList.toggle('blocked', a.blocked || a.errors > 0 || a.rebuilds >= 3);
    sndBtn.classList.toggle('off', !a.on);
    if (a.blocked) sndBtn.setAttribute('aria-label', 'الصوت غير متاح');
  }, 2000);

  const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if ('serviceWorker' in navigator && secure) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { resize(); seedLife(); }, 120);
});
window.addEventListener('orientationchange', () => setTimeout(() => { resize(); seedLife(); }, 320));
document.addEventListener('visibilitychange', () => {
  if (!AudioKit.ctx) return;
  // Never suspend on hidden: an in-app WebView can report the page hidden while
  // it is still on screen, which would silence the game for the rest of the visit.
  if (!document.hidden) AudioKit.resume();
});
window.addEventListener('focus', () => { if (AudioKit.ctx) AudioKit.resume(); });
window.addEventListener('pageshow', () => { if (AudioKit.ctx) AudioKit.resume(); });

/* hooks used by the automated checks */
window.__errs = [];
window.addEventListener('error', e => { window.__errs.push(String(e.message) + ' @' + e.lineno); });
window.addEventListener('unhandledrejection', e => { window.__errs.push('rejection: ' + e.reason); });
window.__voice = () => ({ loaded: !!AudioKit.voiceBuf, dur: AudioKit.voiceBuf ? +AudioKit.voiceBuf.duration.toFixed(2) : 0, plays: AudioKit.voicePlays || 0 });
window.__audio = () => AudioKit.status();
window.__audioTest = {
  engine: AudioKit.engine,
  suspend: () => { if (AudioKit.ctx) AudioKit.ctx.suspend(); return AudioKit.ctx ? AudioKit.ctx.state : 'none'; },
  kill: () => { if (AudioKit.master) { AudioKit.master.disconnect(); return 'master disconnected'; } return 'none'; },
  _an: null,
  sample: () => {
    if (AudioKit.engine === 'html' || !AudioKit.ctx || !AudioKit.master) return -1;
    if (!window.__audioTest._an || window.__audioTest._anCtx !== AudioKit.ctx) {
      const an = AudioKit.ctx.createAnalyser(); an.fftSize = 2048;
      AudioKit.master.connect(an);
      window.__audioTest._an = an; window.__audioTest._anCtx = AudioKit.ctx;
      window.__audioTest._buf = new Float32Array(an.fftSize);
    }
    const an = window.__audioTest._an, buf = window.__audioTest._buf;
    an.getFloatTimeDomainData(buf);
    let pk = 0; for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > pk) pk = a; }
    return pk;
  }
};
window.__audioCapture = () => AudioKit.capture();
window.__fps = () => fpsStats();
window.__tap = (x, y) => onTap(x, y);
window.__scene = (n) => setScene(n);
window.__state = () => ({
  scene: SC.cur,
  flowers: flowers.length, bloomIndex, celebrating: celebrating === 1,
  x: Math.round(creature.x), y: Math.round(creature.y), air: creature.jump !== null,
  taps: pointer.taps, audio: AudioKit.status(),
  w: W, h: H, groundY, fps: fpsStats()
});

/* ===== 00_dock.js ===== */
/* ============================================================
   The world around the meadow.
   The meadow scene is the v3b one, untouched. This file adds the
   scene switcher (the dock at the bottom) and the other rooms:
   animals, letters, bubbles.
   ============================================================ */

const SC = { cur: 'meadow', veil: 0 };
const SCENE_ORDER = ['meadow', 'animals', 'letters', 'bubbles'];

let layoutKey = '';

/* one embedded Naskh face draws every letter and every label, so the
   glyphs look the same on every phone (see the @font-face in the page) */
const GLYPH_FONT = '"NourNaskh","Noto Naskh Arabic","Geeza Pro",serif';

function sceneUpdate(dt, t) {
  const key = W + 'x' + H + '@' + DPR;
  if (key !== layoutKey) {                 /* rotate / resize: re-place the pieces */
    layoutKey = key;
    if (SC.cur === 'animals') animalsLayout();
    if (SC.cur === 'letters') lettersLayout();
    if (SC.cur === 'bubbles') bubblesLayout();
  }
  if (SC.veil > 0) SC.veil = Math.max(0, SC.veil - dt * 2.4);
  if (SC.cur === 'meadow') { meadowUpdate(dt, t); return; }
  if (SC.cur === 'animals') { animalsUpdate(dt, t); return; }
  if (SC.cur === 'letters') { lettersUpdate(dt, t); return; }
  bubblesUpdate(dt, t);
}

function sceneRender(t) {
  if (SC.cur === 'meadow') meadowRender(t);
  else if (SC.cur === 'animals') animalsDraw(t);
  else if (SC.cur === 'letters') lettersDraw(t);
  else bubblesDraw(t);

  if (SC.veil > 0.002) {              /* soft curtain between rooms */
    ctx.save();
    ctx.globalAlpha = Math.min(1, SC.veil);
    ctx.fillStyle = '#0b1a26';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
}

function sceneTap(x, y) {
  if (SC.veil > 0.30) return;         /* ignore stray taps mid-change */
  if (SC.cur === 'meadow') { tapWorld(x, y); return; }
  if (SC.cur === 'animals') { animalsTap(x, y); return; }
  if (SC.cur === 'letters') { lettersTap(x, y); return; }
  bubblesTap(x, y);
}

function setScene(name) {
  if (SCENE_ORDER.indexOf(name) < 0 || name === SC.cur) return;
  SC.cur = name;
  SC.veil = 1;
  try { AudioKit.swoosh(); } catch (e) {}
  if (name === 'animals') animalsEnter();
  if (name === 'letters') lettersEnter();
  if (name === 'bubbles') bubblesEnter();
  syncDock();
}

function syncDock() {
  const dock = document.getElementById('dock');
  if (!dock) return;
  const btns = dock.querySelectorAll('button');
  for (const b of btns) b.setAttribute('aria-current', String(b.dataset.scene === SC.cur));
}

function initDock() {
  const dock = document.getElementById('dock');
  if (!dock) return;
  dock.addEventListener('pointerdown', e => {
    const b = e.target.closest('button');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    try { AudioKit.gesture(); } catch (err) {}
    if (b.dataset.scene === SC.cur) {   /* tapping the room you are in: a small hello */
      AudioKit.chime();
      spawnCheerSparkle(W * 0.5, H * 0.5, 8);
      return;
    }
    setScene(b.dataset.scene);
  }, { passive: false });
  syncDock();
  const want = new URLSearchParams(location.search).get('room');
  if (want && want !== 'meadow' && SCENE_ORDER.indexOf(want) > 0) setScene(want);
}

/* how wide the pill for this text will be, so it can be kept on screen */
function pillWidth(text, size) {
  ctx.save();
  ctx.font = '700 ' + size + 'px ' + GLYPH_FONT;
  const w = ctx.measureText(text).width + size * 1.15;
  ctx.restore();
  return w;
}

/* a soft round pill of text, used to name a letter or an animal */
function drawPill(text, x, y, size, alpha) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.font = '700 ' + size + 'px ' + GLYPH_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + size * 1.15;
  const h = size * 1.75;
  const r = h / 2;
  ctx.fillStyle = 'rgba(8,20,28,0.62)';
  ctx.beginPath();
  ctx.moveTo(x - w / 2 + r, y - h / 2);
  ctx.arcTo(x + w / 2, y - h / 2, x + w / 2, y + h / 2, r);
  ctx.arcTo(x + w / 2, y + h / 2, x - w / 2, y + h / 2, r);
  ctx.arcTo(x - w / 2, y + h / 2, x - w / 2, y - h / 2, r);
  ctx.arcTo(x - w / 2, y - h / 2, x + w / 2, y - h / 2, r);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,233,201,0.28)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#ffeecb';
  ctx.fillText(text, x, y + size * 0.06);
  ctx.restore();
}

/* ---------- three rooms, three places ----------
   Each room gets its own scene, ground line and light, so a child can tell
   where they are with one glance. */

/* the animals keep the night meadow: sky, stars, moon, hills, grass */
function buildNightBack() {
  const c = document.createElement('canvas');
  c.width = Math.round(W * DPR); c.height = Math.round(H * DPR);
  const g = c.getContext('2d');
  g.setTransform(DPR, 0, 0, DPR, 0, 0);

  const sky = g.createLinearGradient(0, 0, 0, groundY);
  sky.addColorStop(0, '#0a1a20'); sky.addColorStop(0.5, '#173c3f');
  sky.addColorStop(0.92, '#2f6255');
  g.fillStyle = sky; g.fillRect(0, 0, W, groundY + 2);

  let seed = 13;
  const rr = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < 110; i++) {
    const x = rr() * W, y = rr() * (horizon - 6);
    const r = rr() * 1.15 + 0.3;
    g.fillStyle = `rgba(226,244,255,${0.18 + rr() * 0.6})`;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  }

  const mx = W * 0.22, my = Math.max(56, H * 0.13), mr = Math.min(W, H) * 0.072;
  const halo = g.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 4.4);
  halo.addColorStop(0, 'rgba(255,241,205,0.20)');
  halo.addColorStop(1, 'rgba(255,231,180,0)');
  g.fillStyle = halo; g.beginPath(); g.arc(mx, my, mr * 4.4, 0, TAU); g.fill();
  const mg = g.createRadialGradient(mx - mr * 0.3, my - mr * 0.35, mr * 0.1, mx, my, mr);
  mg.addColorStop(0, '#fffdf2'); mg.addColorStop(0.72, '#ffefc9'); mg.addColorStop(1, '#f2d9a6');
  g.fillStyle = mg; g.beginPath(); g.arc(mx, my, mr, 0, TAU); g.fill();

  const hills = (baseY, amp, color, phase) => {
    g.fillStyle = color;
    g.beginPath(); g.moveTo(-10, baseY);
    for (let x = -10; x <= W + 10; x += 14) {
      const y = baseY - Math.sin(x / W * Math.PI * 1.7 + phase) * amp
        - Math.sin(x / W * Math.PI * 0.8 + phase * 2) * amp * 0.4;
      g.lineTo(x, y);
    }
    g.lineTo(W + 10, groundY + 10); g.lineTo(-10, groundY + 10); g.closePath(); g.fill();
  };
  hills(horizon + (groundY - horizon) * 0.3, 24, '#1c4741', 0.6);
  hills(groundY - 5, 12, '#12332f', 3.1);

  const gr = g.createLinearGradient(0, groundY, 0, H);
  gr.addColorStop(0, '#1b3f33'); gr.addColorStop(1, '#0a1d18');
  g.fillStyle = gr; g.fillRect(0, groundY, W, H - groundY + 1);
  g.strokeStyle = 'rgba(180,235,205,0.18)'; g.lineWidth = 1.3;
  g.beginPath(); g.moveTo(0, groundY + 0.6); g.lineTo(W, groundY + 0.6); g.stroke();

  const vg = g.createRadialGradient(W * 0.5, H * 0.6, Math.min(W, H) * 0.24, W * 0.5, H * 0.6, Math.max(W, H) * 0.8);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(2,10,16,0.40)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  return c;
}

/* the letters live in a bright room: warm wall, a lamp, a wooden floor */
function buildWarmBack() {
  const c = document.createElement('canvas');
  c.width = Math.round(W * DPR); c.height = Math.round(H * DPR);
  const g = c.getContext('2d');
  g.setTransform(DPR, 0, 0, DPR, 0, 0);

  const floorY = Math.round(H * 0.80);            /* its own ground line, low in the frame */

  const wall = g.createLinearGradient(0, 0, W * 0.4, H);
  wall.addColorStop(0, '#fbeed6'); wall.addColorStop(0.55, '#f2dcbb'); wall.addColorStop(1, '#e5c8a1');
  g.fillStyle = wall; g.fillRect(0, 0, W, floorY + 1);

  /* light from the lamp in the top left */
  const lx = W * 0.17, ly = Math.max(40, H * 0.07), lr = Math.max(W, H) * 0.62;
  const lg = g.createRadialGradient(lx, ly, 8, lx, ly, lr);
  lg.addColorStop(0, 'rgba(255,248,220,0.85)');
  lg.addColorStop(0.4, 'rgba(255,238,196,0.22)');
  lg.addColorStop(1, 'rgba(255,238,196,0)');
  g.fillStyle = lg; g.fillRect(0, 0, W, floorY + 1);

  /* a nursery wall of soft dots */
  let seed = 7;
  const rr = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < 70; i++) {
    const x = rr() * W, y = rr() * (floorY - 20);
    g.fillStyle = `rgba(176,132,84,${0.05 + rr() * 0.05})`;
    g.beginPath(); g.arc(x, y, 1.4 + rr() * 2.6, 0, TAU); g.fill();
  }

  /* the lamp itself: cord, shade, warm bulb */
  const lampW = Math.max(30, W * 0.10);
  g.strokeStyle = '#8a6a48'; g.lineWidth = 2.4;
  g.beginPath(); g.moveTo(lx, 0); g.lineTo(lx, ly - lampW * 0.75); g.stroke();
  g.fillStyle = '#e8b264';
  g.beginPath();
  g.moveTo(lx - lampW, ly - lampW * 0.70); g.lineTo(lx + lampW, ly - lampW * 0.70);
  g.lineTo(lx + lampW * 0.56, ly + lampW * 0.24); g.lineTo(lx - lampW * 0.56, ly + lampW * 0.24);
  g.closePath(); g.fill();
  g.fillStyle = 'rgba(255,250,226,0.96)';
  g.beginPath(); g.ellipse(lx, ly + lampW * 0.40, lampW * 0.46, lampW * 0.28, 0, 0, TAU); g.fill();

  /* wooden floor */
  const fl = g.createLinearGradient(0, floorY, 0, H);
  fl.addColorStop(0, '#cf9f6d'); fl.addColorStop(1, '#a2733f');
  g.fillStyle = fl; g.fillRect(0, floorY, W, H - floorY + 1);
  g.fillStyle = 'rgba(255,247,230,0.85)'; g.fillRect(0, floorY - 7, W, 7);
  g.strokeStyle = 'rgba(110,74,38,0.22)'; g.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    const y = floorY + (H - floorY) * i / 5;
    g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
  }

  /* a rug on the floor, so the room reads as a room */
  const rugY = floorY + (H - floorY) * 0.52;
  const rugRX = W * 0.36, rugRY = (H - floorY) * 0.30;
  g.fillStyle = 'rgba(180,96,84,0.55)';
  g.beginPath(); g.ellipse(W * 0.5, rugY, rugRX, rugRY, 0, 0, TAU); g.fill();
  g.strokeStyle = 'rgba(255,238,214,0.55)'; g.lineWidth = 3;
  g.beginPath(); g.ellipse(W * 0.5, rugY, rugRX * 0.78, rugRY * 0.72, 0, 0, TAU); g.stroke();

  const vg = g.createRadialGradient(W * 0.5, H * 0.45, Math.min(W, H) * 0.36, W * 0.5, H * 0.45, Math.max(W, H) * 0.92);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(92,60,26,0.18)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  return c;
}

/* the bubbles live in the water: a surface up high, light shafts, a sandy bed */
function buildWaterBack() {
  const c = document.createElement('canvas');
  c.width = Math.round(W * DPR); c.height = Math.round(H * DPR);
  const g = c.getContext('2d');
  g.setTransform(DPR, 0, 0, DPR, 0, 0);

  const surfY = Math.round(H * 0.135);
  const bedY = Math.round(H * 0.88);

  const wg = g.createLinearGradient(0, 0, 0, H);
  wg.addColorStop(0, '#1a6b82'); wg.addColorStop(0.35, '#0e4256');
  wg.addColorStop(0.75, '#082834'); wg.addColorStop(1, '#04141b');
  g.fillStyle = wg; g.fillRect(0, 0, W, H);

  /* daylight pouring through the surface */
  const sg = g.createLinearGradient(0, 0, 0, surfY + 60);
  sg.addColorStop(0, 'rgba(206,250,255,0.70)');
  sg.addColorStop(1, 'rgba(206,250,255,0)');
  g.fillStyle = sg; g.fillRect(0, 0, W, surfY + 60);

  /* three light shafts down through the water */
  g.save(); g.globalCompositeOperation = 'lighter';
  for (const b of [[0.14, 0.10], [0.44, 0.13], [0.74, 0.09]]) {
    const grd = g.createLinearGradient(0, surfY, 0, bedY);
    grd.addColorStop(0, 'rgba(200,248,255,0.20)');
    grd.addColorStop(1, 'rgba(200,248,255,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(W * b[0], surfY); g.lineTo(W * (b[0] + b[1]), surfY);
    g.lineTo(W * (b[0] + b[1] + 0.12), bedY); g.lineTo(W * (b[0] + 0.12), bedY);
    g.closePath(); g.fill();
  }
  g.restore();

  /* the surface line, rippling */
  g.strokeStyle = 'rgba(226,252,255,0.65)'; g.lineWidth = 2.2;
  g.beginPath();
  for (let x = 0; x <= W; x += 6) {
    const y = surfY + Math.sin(x / W * Math.PI * 5.5) * 4;
    if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();

  /* reeds on both sides, growing out of the bed */
  g.strokeStyle = 'rgba(20,64,58,0.85)'; g.lineCap = 'round';
  for (const side of [0, 1]) {
    for (let i = 0; i < 7; i++) {
      const bx = (side ? 1 : 0) * W + (side ? -1 : 1) * (i * W * 0.028 + 6);
      const h = (0.16 + (i % 4) * 0.05) * H;
      g.lineWidth = 2 + (i % 3);
      g.beginPath();
      g.moveTo(bx, bedY + 6);
      g.quadraticCurveTo(bx + (side ? -1 : 1) * 12, bedY - h * 0.6, bx + (side ? -1 : 1) * 22, bedY - h);
      g.stroke();
    }
  }

  /* the bed */
  const bd = g.createLinearGradient(0, bedY, 0, H);
  bd.addColorStop(0, '#2f5148'); bd.addColorStop(1, '#16292a');
  g.fillStyle = bd;
  g.beginPath(); g.moveTo(0, bedY + 8);
  for (let x = 0; x <= W; x += 18) g.lineTo(x, bedY + Math.sin(x / W * Math.PI * 2.2) * 8);
  g.lineTo(W, H); g.lineTo(0, H); g.closePath(); g.fill();

  let seed = 23;
  const rr = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < 22; i++) {
    const x = rr() * W, y = bedY + 12 + rr() * (H - bedY - 18);
    g.fillStyle = `rgba(190,226,208,${0.06 + rr() * 0.08})`;
    g.beginPath(); g.ellipse(x, y, 3 + rr() * 6, 2 + rr() * 3, 0, 0, TAU); g.fill();
  }

  const vg = g.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.30, W * 0.5, H * 0.5, Math.max(W, H) * 0.85);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(1,10,14,0.42)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  return c;
}

/* room backgrounds rebuild only when the canvas size actually changes */
function roomBack(cache, make) {
  const key = W + 'x' + H + '@' + DPR;
  if (cache.key !== key || !cache.canvas) { cache.key = key; cache.canvas = make(); }
  return cache.canvas;
}

/* a shadow pool under a standing thing */
function drawShadow(x, y, rx, ry, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha == null ? 0.30 : alpha;
  ctx.fillStyle = '#03110f';
  ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, TAU); ctx.fill();
  ctx.restore();
}

/* ===== 10_animals.js ===== */
/* ============================================================
   Room 3: الحيوانات — six night-garden animals. Tap one: it hops,
   its real recorded sound plays, then its spoken name, and the name
   appears on a pill above its head.
   Each animal is drawn as a flat sticker: every part of its body is
   filled in one pass and outlined as one silhouette, so no part sits
   on top of another and nothing lands on a face.
   ============================================================ */

const ANIMALS = [
  { key: 'cow',   name: 'بقرة',  v: 'v_cow',   s: 1.00, hw: 38, h: 128 },
  { key: 'cat',   name: 'قطة',   v: 'v_cat',   s: 1.00, hw: 30, h: 128 },
  { key: 'sheep', name: 'خروف',  v: 'v_sheep', s: 1.06, hw: 33, h: 120 },
  { key: 'dog',   name: 'كلب',   v: 'v_dog',   s: 1.06, hw: 33, h: 118 },
  { key: 'bird',  name: 'عصفور', v: 'v_bird',  s: 1.16, hw: 29, h: 108 },
  { key: 'frog',  name: 'ضفدع',  v: 'v_frog',  s: 1.42, hw: 34, h: 78 }
];

const animals = {
  back: { key: '', canvas: null },
  list: [], say: null, t: 0, k: 1, sprites: {}
};

/* ---------- sticker parts (unit space: feet at y = 0, up is negative) ---------- */
function sEll(g, cx, cy, rx, ry, rot) {
  g.beginPath(); g.ellipse(cx, cy, rx, ry, rot || 0, 0, TAU); g.fill();
}
function sBox(g, x, y, w, h, r) {
  const rr = Math.min(r == null ? 6 : r, Math.min(w, h) / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath(); g.fill();
}
function sPoly(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath(); g.fill();
}

const STICK = { x0: -84, x1: 84, y0: -176, y1: 16, res: 2.6, ink: 1.7 };

/* one canvas per animal: legs first (their own outline), then the body on
   top (its own outline), then the flat colour patches inside the body */
function bakeSticker(def) {
  const w = Math.ceil((STICK.x1 - STICK.x0) * STICK.res);
  const h = Math.ceil((STICK.y1 - STICK.y0) * STICK.res);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.setTransform(STICK.res, 0, 0, STICK.res, -STICK.x0 * STICK.res, -STICK.y0 * STICK.res);
  g.lineJoin = 'round'; g.lineCap = 'round';
  const layers = [def.back, def.front].filter(Boolean);
  for (const L of layers) {
    const N = 14, rad = STICK.ink;
    for (let i = 0; i < N; i++) {
      const a = i / N * TAU;
      g.save(); g.translate(Math.cos(a) * rad, Math.sin(a) * rad);
      L.shape(g, L.outline);
      g.restore();
    }
    L.shape(g, L.fill);
    if (L.inner) L.inner(g);
  }
  return c;
}

function eyesOn(g, x1, x2, y, r, blink, ink) {
  const c = ink || '#33232e';
  for (const ex of [x1, x2]) {
    if (blink > 0.6) {
      g.strokeStyle = c; g.lineWidth = r * 0.62; g.lineCap = 'round';
      g.beginPath(); g.moveTo(ex - r * 0.95, y); g.lineTo(ex + r * 0.95, y); g.stroke();
    } else {
      const open = 1 - blink * 0.9;
      g.fillStyle = c;
      g.beginPath(); g.ellipse(ex, y, r, r * open, 0, 0, TAU); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.85)';
      g.beginPath(); g.arc(ex - r * 0.32, y - r * 0.36 * open, r * 0.34, 0, TAU); g.fill();
    }
  }
}

function blushOn(g, x, y, r, a) {
  g.save();
  g.globalAlpha = a == null ? 0.32 : a;
  g.fillStyle = '#ff8f9e';
  g.beginPath(); g.ellipse(x, y, r, r * 0.62, 0, 0, TAU); g.fill();
  g.restore();
}

/* ---------- the six ---------- */
const ANIMAL_DEF = {
  cow: {
    back: {
      fill: '#e3cdb2', outline: '#6d4f39',
      shape(g, c) {
        g.fillStyle = c;
        sBox(g, -28, -38, 15, 38, 7);
        sBox(g, 13, -38, 15, 38, 7);
      }
    },
    front: {
      fill: '#fdf5e8', outline: '#6d4f39',
      shape(g, c) {
        g.fillStyle = c;
        sEll(g, -27, -103, 11, 7, -0.45);
        sEll(g, 27, -103, 11, 7, 0.45);
        sEll(g, -13, -119, 4.2, 6, 0.25);
        sEll(g, 13, -119, 4.2, 6, -0.25);
        sEll(g, 0, -64, 37, 27);
        sEll(g, 0, -98, 25, 23);
      },
      inner(g) {
        g.fillStyle = '#f2e3cb';
        sEll(g, 0, -98, 24.5, 22.5);          /* the head reads apart from the body */
        g.fillStyle = '#7d5334';
        sEll(g, -21, -55, 10, 8, 0.30);
        sEll(g, 19, -52, 8, 6, -0.20);
        g.fillStyle = '#ffd8c8';
        sEll(g, 0, -90, 15, 11);
        g.fillStyle = '#8a5a58';
        sEll(g, -5.2, -90, 2.2, 2.8);
        sEll(g, 5.2, -90, 2.2, 2.8);
        g.fillStyle = '#5b4433';
        sBox(g, -28, -8, 15, 8, 4);
        sBox(g, 13, -8, 15, 8, 4);
      }
    },
    detail(g, a) {
      eyesOn(g, -10, 10, -104, 4.3, a.blink);
      blushOn(g, -19, -94, 4.6);
      blushOn(g, 19, -94, 4.6);
      g.strokeStyle = '#8a5a58'; g.lineWidth = 1.8; g.lineCap = 'round';
      g.beginPath(); g.arc(0, -85, 4, 0.35, Math.PI - 0.35); g.stroke();
    }
  },

  cat: {
    back: {
      fill: '#dd9c56', outline: '#a2673a',
      shape(g, c) {
        g.fillStyle = c;
        sBox(g, -21, -26, 12, 26, 6);
        sBox(g, 9, -26, 12, 26, 6);
      }
    },
    front: {
      fill: '#f7ba79', outline: '#a2673a',
      shape(g, c) {
        g.fillStyle = c;
        sPoly(g, [[-24, -104], [-29, -128], [-7, -111]]);
        sPoly(g, [[24, -104], [29, -128], [7, -111]]);
        sEll(g, 0, -48, 26, 29);
        sEll(g, 0, -94, 24, 22);
      },
      inner(g) {
        g.fillStyle = '#ffb2ae';
        sPoly(g, [[-21, -107], [-24.5, -121], [-11, -111]]);
        sPoly(g, [[21, -107], [24.5, -121], [11, -111]]);
        g.fillStyle = '#fde5c9';
        sEll(g, 0, -42, 15, 19);
        sEll(g, 0, -88, 11, 8);
      }
    },
    detail(g, a) {
      /* the tail, swaying */
      const wag = Math.sin(a.wag) * 9;
      g.strokeStyle = '#a2673a'; g.lineWidth = 11; g.lineCap = 'round';
      g.beginPath(); g.moveTo(21, -32);
      g.quadraticCurveTo(42, -46 + wag * 0.3, 36, -74 + wag);
      g.stroke();
      g.strokeStyle = '#f7ba79'; g.lineWidth = 7.5;
      g.beginPath(); g.moveTo(21, -32);
      g.quadraticCurveTo(42, -46 + wag * 0.3, 36, -74 + wag);
      g.stroke();
      eyesOn(g, -9, 9, -98, 4.4, a.blink);
      g.fillStyle = '#ff9d9d';
      sPoly(g, [[-3.6, -90], [3.6, -90], [0, -86]]);
      g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 1;
      for (const dy of [-91, -87]) {
        g.beginPath(); g.moveTo(-12, dy); g.lineTo(-26, dy - 2); g.stroke();
        g.beginPath(); g.moveTo(12, dy); g.lineTo(26, dy - 2); g.stroke();
      }
      blushOn(g, -17, -89, 4.4);
      blushOn(g, 17, -89, 4.4);
    }
  },

  sheep: {
    back: {
      fill: '#57576b', outline: '#33333f',
      shape(g, c) {
        g.fillStyle = c;
        sBox(g, -19, -30, 11, 30, 5);
        sBox(g, 8, -30, 11, 30, 5);
      }
    },
    front: {
      fill: '#fbf7ef', outline: '#8c8478',
      shape(g, c) {
        g.fillStyle = c;
        sEll(g, -22, -70, 15, 15);
        sEll(g, 22, -70, 15, 15);
        sEll(g, -16, -48, 14, 14);
        sEll(g, 16, -48, 14, 14);
        sEll(g, 0, -62, 31, 25);
        sEll(g, 0, -80, 17, 16);
        sEll(g, 0, -100, 20, 21);
        sEll(g, -23, -101, 11, 6, -0.35);
        sEll(g, 23, -101, 11, 6, 0.35);
      },
      inner(g) {
        g.fillStyle = '#8e8494';
        sEll(g, 0, -100, 16.5, 17.5);
        g.fillStyle = '#b0a6b6';
        sEll(g, 0, -89, 7.5, 5.5);
      }
    },
    detail(g, a) {
      eyesOn(g, -7.5, 7.5, -103, 3.8, a.blink, '#1d1a26');
      g.fillStyle = '#2b2230';
      sEll(g, -2.6, -90, 1.8, 2.1);
      sEll(g, 2.6, -90, 1.8, 2.1);
      blushOn(g, -13.5, -95, 4.0, 0.24);
      blushOn(g, 13.5, -95, 4.0, 0.24);
    }
  },

  dog: {
    back: {
      fill: '#a9713f', outline: '#6b451e',
      shape(g, c) {
        g.fillStyle = c;
        sBox(g, -23, -30, 12, 30, 6);
        sBox(g, 11, -30, 12, 30, 6);
      }
    },
    front: {
      fill: '#cf9257', outline: '#6b451e',
      shape(g, c) {
        g.fillStyle = c;
        sEll(g, -25, -99, 10, 17, 0.18);
        sEll(g, 25, -99, 10, 17, -0.18);
        sEll(g, 0, -50, 27, 27);
        sEll(g, 0, -94, 23, 22);
      },
      inner(g) {
        g.fillStyle = '#9c6733';
        sEll(g, -25, -99, 8, 15, 0.18);
        sEll(g, 25, -99, 8, 15, -0.18);
        g.fillStyle = '#f7e3c8';
        sEll(g, 0, -44, 15, 18);
        sEll(g, 0, -86, 12, 9);
      }
    },
    detail(g, a) {
      const wag = Math.sin(a.wag * 2.1) * 10;
      g.strokeStyle = '#6b451e'; g.lineWidth = 12; g.lineCap = 'round';
      g.beginPath(); g.moveTo(24, -40);
      g.quadraticCurveTo(40, -52 + wag * 0.3, 34, -70 + wag);
      g.stroke();
      g.strokeStyle = '#b07a48'; g.lineWidth = 8;
      g.beginPath(); g.moveTo(24, -40);
      g.quadraticCurveTo(40, -52 + wag * 0.3, 34, -70 + wag);
      g.stroke();
      eyesOn(g, -9, 9, -98, 4.0, a.blink);
      g.fillStyle = '#3a2b33';
      sEll(g, 0, -90, 5, 4);
      if (a.react > 0.25) {
        g.fillStyle = '#ff8f9e';
        sEll(g, 0, -82, 4.2, 5.5);
      }
      blushOn(g, -17, -90, 4.4);
      blushOn(g, 17, -90, 4.4);
    }
  },

  bird: {
    front: {
      fill: '#86c9ec', outline: '#3d7fa5',
      shape(g, c) {
        g.fillStyle = c;
        sPoly(g, [[-12, -34], [-24, -14], [-4, -26]]);
        sPoly(g, [[-6.5, -85], [6.5, -85], [0, -73]]);
        sEll(g, 0, -54, 27, 29);
        sEll(g, 0, -88, 19, 18);
      },
      inner(g) {
        g.fillStyle = '#e4f6ff';
        sEll(g, 0, -46, 15, 17);
        g.fillStyle = '#ffc073';
        sPoly(g, [[-4.6, -83], [4.6, -83], [0, -75]]);
      }
    },
    detail(g, a) {
      const flap = a.react > 0 ? Math.sin(a.wag * 12) * 0.5 : Math.sin(a.wag * 0.9) * 0.10;
      for (const sgn of [-1, 1]) {
        g.save();
        g.translate(sgn * 22, -58);
        g.rotate(sgn * (0.35 + flap));
        g.fillStyle = '#3d7fa5';
        sEll(g, 0, 6, 13, 8, 0);
        g.fillStyle = '#6fb6da';
        sEll(g, 0, 5, 11, 6.5, 0);
        g.restore();
      }
      g.strokeStyle = '#e8a45c'; g.lineWidth = 2.6; g.lineCap = 'round';
      g.beginPath(); g.moveTo(-6, -22); g.lineTo(-7, -10); g.stroke();
      g.beginPath(); g.moveTo(6, -22); g.lineTo(7, -10); g.stroke();
      eyesOn(g, -8, 8, -92, 3.6, a.blink, '#22303a');
      blushOn(g, -13, -84, 3.6, 0.26);
      blushOn(g, 13, -84, 3.6, 0.26);
    }
  },

  frog: {
    back: {
      fill: '#57a352', outline: '#356e33',
      shape(g, c) {
        g.fillStyle = c;
        sEll(g, -25, -9, 14, 9, -0.15);
        sEll(g, 25, -9, 14, 9, 0.15);
      }
    },
    front: {
      fill: '#74c26d', outline: '#356e33',
      shape(g, c) {
        g.fillStyle = c;
        sEll(g, -15, -56, 11, 11);
        sEll(g, 15, -56, 11, 11);
        sEll(g, 0, -34, 31, 25);
      },
      inner(g) {
        g.fillStyle = '#b9e6a6';
        sEll(g, 0, -28, 19, 15);
      }
    },
    detail(g, a) {
      for (const sgn of [-1, 1]) {
        g.fillStyle = '#fbfdf2';
        sEll(g, sgn * 15, -57, 7.6, 7.6);
        if (a.blink > 0.6) {
          g.strokeStyle = '#2b2230'; g.lineWidth = 2.6; g.lineCap = 'round';
          g.beginPath(); g.moveTo(sgn * 15 - 6, -57); g.lineTo(sgn * 15 + 6, -57); g.stroke();
        } else {
          g.fillStyle = '#2b2230';
          sEll(g, sgn * 15, -57, 3.7, 3.7);
          g.fillStyle = 'rgba(255,255,255,0.9)';
          sEll(g, sgn * 15 - 1.4, -58.6, 1.3, 1.3);
        }
      }
      g.strokeStyle = '#2f5d33'; g.lineWidth = 2.4; g.lineCap = 'round';
      g.beginPath(); g.arc(0, -40, 14, 0.42, Math.PI - 0.42); g.stroke();
      blushOn(g, -23, -36, 4.2, 0.26);
      blushOn(g, 23, -36, 4.2, 0.26);
    }
  }
};

/* ---------- the room ---------- */
function animalsEnter() {
  animalsLayout();
  animals.say = null;
  if (!animals.sprites.cow) {
    for (const A of ANIMALS) animals.sprites[A.key] = bakeSticker(ANIMAL_DEF[A.key]);
  }
}

function animalsLayout() {
  const kBase = clamp(Math.min(W, H) / 360, 0.90, 2.20);
  animals.k = kBase;
  const backY = Math.round(H * 0.555);
  const frontY = Math.round(H * 0.845);
  const xsBack = [0.22, 0.50, 0.78];
  const xsFront = [0.18, 0.50, 0.82];
  animals.list = ANIMALS.map((A, i) => {
    const front = i >= 3;
    const j = i % 3;
    const k = kBase * A.s * (front ? 0.98 : 0.78);
    return {
      key: A.key, name: A.name, v: A.v, k, hw: A.hw * k, h: A.h * k,
      x: (front ? xsFront[j] : xsBack[j]) * W,
      y: front ? frontY : backY,
      ph: i * 1.31,
      blink: 0, nextBlink: rnd(1.5, 5),
      hop: -1, hopH: 0, hopDur: 0.52,
      react: 0, wag: rnd(0, TAU)
    };
  });
}

function animalsUpdate(dt, t) {
  animals.t = t;
  updateParticles(dt);
  for (const a of animals.list) {
    a.nextBlink -= dt;
    if (a.nextBlink <= 0) { a.blink = 1; a.nextBlink = rnd(2.2, 6.5); }
    if (a.blink > 0) a.blink = Math.max(0, a.blink - dt * 6.5);
    if (a.react > 0) a.react = Math.max(0, a.react - dt * 2.0);
    a.wag += dt * 2.2;
    if (a.hop >= 0) {
      a.hop += dt;
      if (a.hop > a.hopDur) { a.hop = -1; spawnCheerSparkle(a.x + (a.x < W / 2 ? 1 : -1) * 52 * a.k, a.y - 26 * a.k, 4); }
    }
  }
  if (animals.say) {
    animals.say.t += dt;
    if (animals.say.t > 2.2) animals.say = null;
  }
}

function animalsTap(x, y) {
  for (let i = animals.list.length - 1; i >= 0; i--) {   /* front row first */
    const a = animals.list[i];
    if (x > a.x - a.hw && x < a.x + a.hw && y > a.y - a.h && y < a.y + 12) {
      a.hop = 0;
      a.hopH = (18 + rnd(0, 8)) * a.k;
      a.react = 1;
      /* the animal's own voice first, its name once the sound has finished */
      try { AudioKit.play(a.key, 1); } catch (e) {}
      const d = (AudioKit.dur && AudioKit.dur(a.key)) || 0.9;
      setTimeout(() => { try { AudioKit.play(a.v); } catch (e) {} }, d * 1000 + 110);
      /* sparkles beside the animal, never on its face */
      const side = a.x < W * 0.5 ? 1 : -1;
      spawnCheerSparkle(a.x + side * (a.hw + 16), a.y - a.h * 0.45, 9);
      const pillH = Math.min(W * 0.075, 26) * 1.75;
      animals.say = { text: a.name, x: a.x, y: a.y - a.h - 16 - pillH / 2, t: 0 };
      return;
    }
  }
  try { AudioKit.chime(); } catch (e) {}
  spawnCheerSparkle(x, y, 5);
}

function drawAnimal(a, t) {
  let dy = Math.sin(t * 1.5 + a.ph) * 1.4;
  let squash = 0;
  if (a.hop >= 0) {
    const p = clamp(a.hop / a.hopDur, 0, 1);
    dy -= Math.sin(Math.PI * p) * a.hopH;
    squash = Math.sin(Math.PI * p) * 0.06;
  }
  const k = a.k;
  drawShadow(a.x, a.y + 2, 32 * k, 7 * k, 0.26);
  ctx.save();
  ctx.translate(a.x, a.y + dy);
  /* rim glow so the animal reads against the dark grass */
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createRadialGradient(0, -58, 6, 0, -58, 76);
  g.addColorStop(0, 'rgba(255,226,180,0.09)');
  g.addColorStop(1, 'rgba(255,226,180,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, -58, 76, 0, TAU); ctx.fill();
  ctx.restore();

  ctx.scale(k * (1 + squash), k * (1 - squash));
  const sp = animals.sprites[a.key];
  if (sp) {
    ctx.drawImage(sp, STICK.x0, STICK.y0, STICK.x1 - STICK.x0, STICK.y1 - STICK.y0);
    (ANIMAL_DEF[a.key].detail || function () {})(ctx, a, t);
  }
  ctx.restore();
}

function animalsDraw(t) {
  const bg = roomBack(animals.back, buildNightBack);
  if (bg) ctx.drawImage(bg, 0, 0, W, H);

  /* a line of little grass tufts so the rows sit on something */
  ctx.save();
  ctx.strokeStyle = 'rgba(150,215,180,0.20)';
  ctx.lineWidth = 1.6; ctx.lineCap = 'round';
  for (let i = 0; i < 26; i++) {
    const x = (i / 25) * W + Math.sin(i * 2.3) * 4;
    const y = groundY + ((i % 2) ? 4 : 9);
    const h = 7 + (i % 5) * 2.2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.sin(t * 1.1 + i) * 2.4, y - h); ctx.stroke();
  }
  ctx.restore();

  for (const a of animals.list) drawAnimal(a, t);

  if (animals.say) {
    const s = animals.say;
    const a = Math.min(1, s.t / 0.18) * Math.min(1, Math.max(0, (2.2 - s.t) / 0.45));
    const size = Math.min(W * 0.075, 26);
    const w = pillWidth(s.text, size);
    drawPill(s.text, clamp(s.x, w / 2 + 8, W - w / 2 - 8), s.y, size, a);
  }

  drawParticles();
}

/* ===== 20_letters.js ===== */
/* ============================================================
   Room 2: الحروف — eight letter cards pinned to the wall of a warm
   room. They stay where they are; a child picks one and it lifts out
   into the middle of the screen, says its name and rings its note.
   Open all eight and the cards light up in a row.
   ============================================================ */

const LETTERS = [
  { ch: 'ا', name: 'ألف', v: 'v_alef' },
  { ch: 'ب', name: 'باء', v: 'v_baa' },
  { ch: 'ت', name: 'تاء', v: 'v_taa' },
  { ch: 'ث', name: 'ثاء', v: 'v_thaa' },
  { ch: 'ج', name: 'جيم', v: 'v_jeem' },
  { ch: 'ح', name: 'حاء', v: 'v_haa' },
  { ch: 'خ', name: 'خاء', v: 'v_khaa' },
  { ch: 'د', name: 'دال', v: 'v_dal' }
];

/* ---------- one typeface, measured once ----------
   The glyphs come from the embedded face (GLYPH_FONT). At a fixed reference
   size each letter's ink box is measured, then the letter is scaled so that
   box is centred where we ask. One shared point size keeps the eight true to
   each other. */
const GLYPH_REF = 200;
const glyphInk = { cache: {}, max: 0 };

function inkOf(ch) {
  let m = glyphInk.cache[ch];
  if (m) return m;
  ctx.save();
  ctx.font = '700 ' + GLYPH_REF + 'px ' + GLYPH_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const t = ctx.measureText(ch);
  ctx.restore();
  let L = t.actualBoundingBoxLeft, R = t.actualBoundingBoxRight;
  let A = t.actualBoundingBoxAscent, D = t.actualBoundingBoxDescent;
  if (!(isFinite(L) && isFinite(R) && isFinite(A) && isFinite(D)) || (L + R) <= 0 || (A + D) <= 0) {
    const w = t.width || GLYPH_REF * 0.55;
    L = w / 2; R = w / 2; A = GLYPH_REF * 0.62; D = GLYPH_REF * 0.16;
  }
  m = { L, R, A, D, w: L + R, h: A + D };
  glyphInk.cache[ch] = m;
  if (m.h > glyphInk.max) glyphInk.max = m.h;
  return m;
}

function glyphPointFit(maxInkH, maxInkW) {
  let h = 0, w = 0;
  for (const L of LETTERS) {
    const m = inkOf(L.ch);
    if (m.h > h) h = m.h;
    if (m.w > w) w = m.w;
  }
  if (!(h > 0)) h = GLYPH_REF * 0.85;
  if (!(w > 0)) w = GLYPH_REF * 0.85;
  return GLYPH_REF * Math.min(maxInkH / h, maxInkW / w);
}

function drawGlyph(ch, cx, cy, pointPx, color) {
  const m = inkOf(ch);
  const s = pointPx / GLYPH_REF;
  const xc = (m.R - m.L) / 2;
  const yc = (m.D - m.A) / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.font = '700 ' + GLYPH_REF + 'px ' + GLYPH_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(ch, -xc, -yc);
  ctx.restore();
}

function remeasureGlyphs() {
  glyphInk.cache = {}; glyphInk.max = 0;
  try { lettersLayout(); } catch (e) {}
}
if (document.fonts && document.fonts.load) {
  document.fonts.load('700 ' + GLYPH_REF + 'px ' + GLYPH_FONT)
    .then(remeasureGlyphs).catch(() => {});
}

const letters = {
  back: { key: '', canvas: null },
  cards: [], open: null, openT: 0, t: 0,
  seen: {}, seenCount: 0, finish: 0,
  cardW: 0, cardH: 0, bigW: 0, bigH: 0, bigCy: 0,
  cardPoint: 0, bigPoint: 0, gridTop: 0
};

function lettersEnter() {
  lettersLayout();
}

function lettersLayout() {
  const gap = Math.max(7, W * 0.026);
  const cols = 4, rows = 2;
  letters.gridTop = Math.max(H * 0.115, 84);
  const cardW = (W - gap * (cols + 1)) / cols;
  const cardH = Math.min(cardW * 1.22, H * 0.10);
  const gridBottom = letters.gridTop + cardH * rows + gap * (rows - 1);
  const pillSize = Math.min(W * 0.075, 26);
  const pillH = pillSize * 1.75;
  const bottomLimit = H - 96;
  const room = bottomLimit - gridBottom - 18 - 20 - pillH;
  const bigH = Math.max(110, Math.min(W * 0.62 * 1.22, room));
  letters.cardW = cardW; letters.cardH = cardH;
  letters.bigW = bigH / 1.22; letters.bigH = bigH;
  letters.bigCy = gridBottom + 18 + bigH / 2;
  letters.cards = LETTERS.map((L, i) => {
    const col = i % cols, row = (i / cols) | 0;
    return {
      ch: L.ch, name: L.name, v: L.v, i,
      x: gap * (col + 1) + cardW * (col + 0.5),
      y: letters.gridTop + cardH * (row + 0.5) + gap * row,
      w: cardW, h: cardH, pop: 0, press: 0
    };
  });
  letters.cardPoint = glyphPointFit(cardH * 0.62, cardW * 0.62);
  letters.bigPoint = glyphPointFit(bigH * 0.72, letters.bigW * 0.80);
}

function lettersUpdate(dt, t) {
  letters.t = t;
  updateParticles(dt);
  for (const c of letters.cards) {
    if (c.pop > 0) c.pop = Math.max(0, c.pop - dt * 2.2);
    if (c.press > 0) c.press = Math.max(0, c.press - dt * 3.4);
  }
  if (letters.open) {
    letters.openT += dt;
    if (letters.openT > 2.2) letters.open = null;
  }
  if (letters.finish > 0) letters.finish = Math.max(0, letters.finish - dt);
}

/* the letter's rising note first, then its spoken name over the top */
function sayLetter(c) {
  try { AudioKit.bloom(SCALE_NOTES[c.i % SCALE_NOTES.length]); } catch (e) {}
  setTimeout(() => { try { AudioKit.play(c.v); } catch (e) {} }, 280);
}

/* all eight opened: the cards light up one by one, and the notes walk
   back down the row. Nothing like the meadow's party or the water's wave. */
function lettersFinish() {
  letters.finish = 2.6;
  for (let i = 0; i < 8; i++) {
    setTimeout(() => {
      try { AudioKit.bloom(SCALE_NOTES[7 - i]); } catch (e) {}
    }, 120 + i * 190);
  }
}

function lettersTap(x, y) {
  if (letters.open && letters.openT < 1.9) {
    const hw = letters.bigW * 0.5, hh = letters.bigH * 0.5;
    if (Math.abs(x - W * 0.5) < hw && Math.abs(y - letters.bigCy) < hh) {
      letters.openT = 0;
      sayLetter(letters.open);
      spawnCheerSparkle(W * 0.5 + hw * 0.8, letters.bigCy - hh * 0.7, 7);
      return;
    }
  }
  for (const c of letters.cards) {
    if (Math.abs(x - c.x) < c.w * 0.55 && Math.abs(y - c.y) < c.h * 0.55) {
      c.pop = 1; c.press = 1;
      letters.open = c; letters.openT = 0;
      sayLetter(c);
      spawnCheerSparkle(c.x + c.w * 0.55, c.y - c.h * 0.45, 7);
      if (!letters.seen[c.ch]) {
        letters.seen[c.ch] = 1;
        letters.seenCount++;
        if (letters.seenCount === LETTERS.length) lettersFinish();
      }
      return;
    }
  }
  try { AudioKit.chime(); } catch (e) {}
  spawnCheerSparkle(x, y, 4);
}

/* a card: cream face, warm edge, soft shadow */
function drawCard(x, y, w, h, radius, alpha, glow) {
  ctx.save();
  ctx.globalAlpha = alpha == null ? 1 : alpha;
  ctx.shadowColor = 'rgba(96,64,28,0.22)';
  ctx.shadowBlur = Math.max(6, w * 0.10);
  ctx.shadowOffsetY = Math.max(2, w * 0.045);
  ctx.fillStyle = '#fffaf0';
  ctx.beginPath();
  const r = Math.min(radius, Math.min(w, h) / 2);
  ctx.moveTo(x - w / 2 + r, y - h / 2);
  ctx.arcTo(x + w / 2, y - h / 2, x + w / 2, y + h / 2, r);
  ctx.arcTo(x + w / 2, y + h / 2, x - w / 2, y + h / 2, r);
  ctx.arcTo(x - w / 2, y + h / 2, x - w / 2, y - h / 2, r);
  ctx.arcTo(x - w / 2, y - h / 2, x + w / 2, y - h / 2, r);
  ctx.closePath();
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  ctx.strokeStyle = glow > 0 ? 'rgba(255,196,96,' + (0.45 + 0.55 * glow) + ')' : '#d9b98a';
  ctx.lineWidth = Math.max(1.6, w * 0.022);
  ctx.stroke();
  ctx.restore();
}

function lettersDraw(t) {
  const bg = roomBack(letters.back, buildWarmBack);
  if (bg) ctx.drawImage(bg, 0, 0, W, H);

  const open = letters.open;
  const dim = open ? (1 - clamp((letters.openT - 1.85) / 0.35, 0, 1)) : 0;

  /* the shelf the cards sit on */
  const shelfY = letters.gridTop + letters.cardH * 2 + (letters.cardH * 0.22);
  const shelfX = Math.max(6, W * 0.02);
  ctx.save();
  ctx.fillStyle = 'rgba(120,80,40,0.18)';
  ctx.beginPath();
  ctx.ellipse(W * 0.5, shelfY + 14, (W - shelfX * 2) * 0.52, 10, 0, 0, TAU);
  ctx.fill();
  const plank = ctx.createLinearGradient(0, shelfY, 0, shelfY + 14);
  plank.addColorStop(0, '#d9ad7a'); plank.addColorStop(1, '#b98a56');
  ctx.fillStyle = plank;
  ctx.beginPath();
  const pr = 5;
  ctx.moveTo(shelfX + pr, shelfY);
  ctx.arcTo(W - shelfX, shelfY, W - shelfX, shelfY + 14, pr);
  ctx.arcTo(W - shelfX, shelfY + 14, shelfX, shelfY + 14, pr);
  ctx.arcTo(shelfX, shelfY + 14, shelfX, shelfY, pr);
  ctx.arcTo(shelfX, shelfY, W - shelfX, shelfY, pr);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,240,214,0.5)';
  ctx.fillRect(shelfX + 2, shelfY + 1.5, W - shelfX * 2 - 4, 1.8);
  ctx.restore();

  /* ---- the eight cards, fixed on the wall ---- */
  ctx.save();
  ctx.globalAlpha = 1 - 0.55 * dim;
  for (const c of letters.cards) {
    const grow = 1 + c.press * 0.06 + c.pop * 0.03;
    let glow = 0;
    if (letters.finish > 0) {
      const k = clamp((letters.finish - (2.6 - (c.i * 0.19 + 0.3))) / 0.35, 0, 1);
      glow = k > 0 ? Math.min(1, k) : 0;
    }
    drawCard(c.x, c.y, c.w * grow, c.h * grow, c.w * 0.16, 1, glow);
    drawGlyph(c.ch, c.x, c.y + c.h * 0.02, letters.cardPoint * grow, '#4a3520');
  }
  ctx.restore();

  /* ---- the card the child picked, lifted into the middle ---- */
  if (open) {
    const k = clamp(letters.openT / 0.26, 0, 1);
    const out = clamp((letters.openT - 1.85) / 0.35, 0, 1);
    const a = (1 - out) * ease.outCubic(k);
    const scale = lerp(0.72, 1, ease.outBack(k)) * (1 - out * 0.06);
    const cy = letters.bigCy;
    const w = letters.bigW * scale, h = letters.bigH * scale;

    ctx.save();
    ctx.globalAlpha = a * 0.30;
    ctx.fillStyle = '#f6e6c8';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = a;
    drawCard(W * 0.5, cy, w, h, w * 0.13, 1, 0);
    drawGlyph(open.ch, W * 0.5, cy + h * 0.02, letters.bigPoint * scale, '#4a3520');
    ctx.restore();

    const pillSize = Math.min(W * 0.075, 26);
    drawPill(open.name, W * 0.5, cy + h / 2 + 20 + pillSize * 0.88, pillSize, a);
  }

  drawParticles();
}

/* ===== 30_bubbles.js ===== */
/* ============================================================
   Room 4: الفقاعات — bubbles rise out of the water and keep going.
   Catch one before it reaches the surface: it pops with a rising
   note. Let it get away and it fizzes away at the surface uncounted.
   Ten caught and the water itself answers with a wave.
   ============================================================ */

const bubbles = {
  back: { key: '', canvas: null },
  list: [], rings: [], count: 0, goal: 10, t: 0, spawnT: 0,
  wave: 0, lastNote: 0, escaped: 0
};

const BUBBLE_TINTS = [
  ['rgba(190,246,255,0.72)', 'rgba(96,196,240,0.46)'],
  ['rgba(255,226,246,0.72)', 'rgba(228,146,208,0.44)'],
  ['rgba(216,255,232,0.72)', 'rgba(120,214,170,0.44)'],
  ['rgba(255,246,206,0.74)', 'rgba(232,196,116,0.44)']
];

function surfaceY() { return Math.round(H * 0.135); }

function bubblesEnter() {
  bubbles.list.length = 0;
  bubbles.rings.length = 0;
  bubbles.count = 0;
  bubbles.spawnT = 0;
  bubbles.wave = 0;
  bubbles.escaped = 0;
  for (let i = 0; i < 5; i++) spawnBubble(rnd(0.25, 0.95) * H);
}

function bubblesLayout() {
  for (const b of bubbles.list) b.x = clamp(b.x, b.r, W - b.r);
}

function spawnBubble(startY) {
  const r = rnd(Math.min(W, H) * 0.070, Math.min(W, H) * 0.115);
  const b = {
    x: rnd(r + 6, W - r - 6),
    y: startY != null ? startY : H + r,
    r,
    vy: rnd(34, 62),
    ph: rnd(0, TAU),
    drift: rnd(12, 30),
    tint: (Math.random() * BUBBLE_TINTS.length) | 0,
    wob: rnd(0, TAU)
  };
  bubbles.list.push(b);
  return b;
}

function bubblesUpdate(dt, t) {
  bubbles.t = t;
  updateParticles(dt);

  bubbles.spawnT -= dt;
  if (bubbles.spawnT <= 0 && bubbles.list.length < 7) {
    bubbles.spawnT = rnd(0.25, 0.7);
    spawnBubble();
  }

  const surf = surfaceY();
  for (let i = bubbles.list.length - 1; i >= 0; i--) {
    const b = bubbles.list[i];
    b.y -= b.vy * dt;
    b.wob += dt * 1.6;
    b.x += Math.sin(b.wob) * b.drift * dt;
    if (b.y + b.r < surf) {                  /* it got away: a fizz, no count */
      bubbles.rings.push({ x: b.x, y: surf, r: b.r * 0.8, t: 0, tint: b.tint, fizz: 1 });
      bubbles.list.splice(i, 1);
      bubbles.escaped++;
      continue;
    }
    if (b.x < b.r) { b.x = b.r; }
    if (b.x > W - b.r) { b.x = W - b.r; }
  }

  for (let i = bubbles.rings.length - 1; i >= 0; i--) {
    const r = bubbles.rings[i];
    r.t += dt;
    if (r.t > 0.5) bubbles.rings.splice(i, 1);
  }

  if (bubbles.wave > 0) bubbles.wave = Math.max(0, bubbles.wave - dt);
}

function bubblesTap(x, y) {
  for (let i = bubbles.list.length - 1; i >= 0; i--) {
    const b = bubbles.list[i];
    if (Math.hypot(x - b.x, y - b.y) < b.r * 1.08) {
      bubbles.list.splice(i, 1);
      bubbles.rings.push({ x: b.x, y: b.y, r: b.r, t: 0, tint: b.tint });
      spawnCheerSparkle(b.x, b.y, 12);
      bubbles.count++;
      bubbles.lastNote = Math.min(7, bubbles.count - 1);
      try { AudioKit.bloom(SCALE_NOTES[bubbles.lastNote]); } catch (e) {}
      if (bubbles.count >= bubbles.goal) {
        bubbles.count = 0;
        bubbles.wave = 1.8;
        /* the water's own answer: the notes climb, and nothing is spoken */
        for (let k = 0; k < 8; k++) {
          setTimeout(() => { try { AudioKit.bloom(SCALE_NOTES[k]); } catch (e) {} }, k * 75);
        }
        for (let k = 0; k < 6; k++) {
          bubbles.rings.push({ x: W * rnd(0.15, 0.85), y: H - rnd(0, 40), r: rnd(30, 70), t: -k * 0.06, tint: 0 });
        }
        for (let k = 0; k < 5; k++) spawnBubble(rnd(H * 0.6, H * 0.98));
      }
      return;
    }
  }
  try { AudioKit.chime(); } catch (e) {}
  spawnCheerSparkle(x, y, 4);
}

function bubblesDraw(t) {
  const bg = roomBack(bubbles.back, buildWaterBack);
  if (bg) ctx.drawImage(bg, 0, 0, W, H);

  const surf = surfaceY();

  /* the wave: a band of light that climbs out of the water */
  if (bubbles.wave > 0) {
    const k = 1 - bubbles.wave / 1.8;
    const crest = lerp(H * 0.98, surf - H * 0.10, ease.outCubic(clamp(k * 1.25, 0, 1)));
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const band = ctx.createLinearGradient(0, crest - H * 0.22, 0, crest + 12);
    band.addColorStop(0, 'rgba(180,245,255,0)');
    band.addColorStop(0.75, 'rgba(180,245,255,0.20)');
    band.addColorStop(1, 'rgba(220,255,255,0.42)');
    ctx.fillStyle = band;
    ctx.fillRect(0, crest - H * 0.22, W, H * 0.22 + 12);
    ctx.strokeStyle = 'rgba(235,255,255,0.75)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 8) {
      const y = crest + Math.sin(x / W * Math.PI * 4 + k * 6) * 7;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  for (const b of bubbles.list) {
    const tint = BUBBLE_TINTS[b.tint];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(b.x, b.y, b.r * 0.2, b.x, b.y, b.r * 1.5);
    g.addColorStop(0, 'rgba(190,240,255,0.12)');
    g.addColorStop(1, 'rgba(190,240,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r * 1.5, 0, TAU); ctx.fill();
    ctx.restore();

    const body = ctx.createRadialGradient(b.x - b.r * 0.32, b.y - b.r * 0.36, b.r * 0.1, b.x, b.y, b.r);
    body.addColorStop(0, tint[0]);
    body.addColorStop(0.78, tint[1]);
    body.addColorStop(1, 'rgba(10,30,45,0.22)');
    ctx.fillStyle = body;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, TAU); ctx.fill();

    ctx.strokeStyle = 'rgba(230,250,255,0.48)';
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r - 0.8, 0, TAU); ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.46)';
    ctx.beginPath(); ctx.ellipse(b.x - b.r * 0.34, b.y - b.r * 0.40, b.r * 0.24, b.r * 0.14, -0.7, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.20)';
    ctx.beginPath(); ctx.arc(b.x + b.r * 0.26, b.y + b.r * 0.30, b.r * 0.10, 0, TAU); ctx.fill();
  }

  /* pop rings and the fizz of a bubble that got away */
  for (const r of bubbles.rings) {
    if (r.t < 0) continue;
    const k = clamp(r.t / 0.5, 0, 1);
    ctx.save();
    ctx.globalAlpha = (1 - k) * (r.fizz ? 0.45 : 0.7);
    ctx.strokeStyle = r.fizz ? '#cdf4ff' : '#e6fbff';
    ctx.lineWidth = 2.4 * (1 - k) + 0.6;
    ctx.beginPath(); ctx.arc(r.x, r.y, r.r * (1 + k * (r.fizz ? 1.6 : 0.9)), 0, TAU); ctx.stroke();
    ctx.restore();
  }

  drawParticles();

  /* how many caught so far: little bubbles floating under the surface */
  const dots = bubbles.goal;
  const dw = Math.min(W * 0.055, 22);
  const total = dots * dw;
  const y = surf + Math.max(24, H * 0.045);
  for (let i = 0; i < dots; i++) {
    const x = W * 0.5 - total / 2 + dw * (i + 0.5);
    const on = i < bubbles.count;
    if (on) {
      ctx.fillStyle = 'rgba(200,246,255,0.85)';
      ctx.beginPath(); ctx.arc(x, y, dw * 0.28, 0, TAU); ctx.fill();
    } else {
      ctx.strokeStyle = 'rgba(200,246,255,0.34)';
      ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.arc(x, y, dw * 0.28, 0, TAU); ctx.stroke();
    }
  }
}


initDock();

boot();
