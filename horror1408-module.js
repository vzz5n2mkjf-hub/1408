/* ============================================================
   HORROR 1408 MODULE — движок ужаса для встраивания в ваше приложение.
   Зависимостей нет. Требуется жест пользователя для звука (unlock/первый клик).
   Быстрый старт:
     <script src="horror1408-module.js"></script>
     Horror1408.sfx.stinger();                          // скример-удар
     Horror1408.whisper('за тобой', {gain:.4, layers:2}); // русский шёпот (синтез)
     Horror1407.setFear(0.7);                            // сердцебиение+дрон
   Голосовой банк (опционально): задайте window.H1408_ASSETS = {name: base64Mp3}
   и вызовите Horror1408.loadVoices(); затем Horror1408.say('room_hour');
   ============================================================ */
/* ============================================================
   H1408 — Ядро хоррор-движка (аудио, шёпот, тряска, WebGL-FX)
   Без внешних зависимостей. Часть сборки index.html.
   ============================================================ */
'use strict';
const H1408 = (() => {

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a);
const pick = arr => arr[(Math.random() * arr.length) | 0];

/* ---------- настройки ---------- */
const settings = {
  volume: 0.9,
  photosensitive: false,   // безопасный режим: без ярких вспышек
  reducedMotion: false,    // без тряски и стробов
  whispers: true,
};

/* ============================================================
   МИНИ-ТВИНЕР (в духе GSAP: ease-функции, таймлайны, kill)
   ============================================================ */
const Ease = {
  linear: t => t,
  p1o: t => 1 - (1 - t) ** 1, p2o: t => 1 - (1 - t) ** 2, p3o: t => 1 - (1 - t) ** 3, p4o: t => 1 - (1 - t) ** 4,
  p2i: t => t * t, p3i: t => t ** 3,
  p2io: t => t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2,
  p3io: t => t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2,
  sine: t => Math.sin(t * Math.PI / 2),
  expo: t => t === 1 ? 1 : 1 - 2 ** (-10 * t),
  back: t => { const c = 1.70158; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; },
  elastic: t => t === 0 ? 0 : t === 1 ? 1 : 2 ** (-10 * t) * Math.sin((t * 10 - .75) * (2 * Math.PI / 3)) + 1,
};
const tweens = new Set();
let tweensPaused = false;
function tween(o) {
  const t = {
    from: o.from ?? 0, to: o.to ?? 1, dur: o.duration ?? 1, delay: o.delay ?? 0,
    ease: Ease[o.ease] || Ease.p2o, onUpdate: o.onUpdate, onComplete: o.onComplete,
    t0: performance.now() + (o.delay ?? 0) * 1000, done: false, killed: false,
    int: o.interpolate || lerp,
  };
  if (settings.reducedMotion) { t.dur = 0.01; t.delay = 0; }
  tweens.add(t);
  return t;
}
function killTween(t) { if (t) { t.killed = true; tweens.delete(t); } }
function tweenTick(now) {
  for (const t of tweens) {
    if (t.killed) { tweens.delete(t); continue; }
    if (now < t.t0) continue;
    const p = t.dur <= 0 ? 1 : clamp((now - t.t0) / (t.dur * 1000), 0, 1);
    const v = t.int(t.from, t.to, t.ease(p));
    t.onUpdate && t.onUpdate(v, p);
    if (p >= 1) { tweens.delete(t); t.done = true; t.onComplete && t.onComplete(); }
  }
}
/* после задержки (реальное время, выживает паузы аудио) */
function after(sec, fn) { return tween({ duration: 0.001, delay: sec, onUpdate: () => {}, onComplete: fn }); }

/* ============================================================
   ШЁПОТ-СИНТЕЗАТОР (формантный синтез русской речи шёпотом)
   Шум → 3 полосовых фильтра (форманты F1/F2/F3) → огибающие.
   ============================================================ */
// Русские гласные: [F1, F2, F3, длит, амп]
const VOWELS = {
  a: [660, 1120, 2560, 1.0, 1.0],   // а/я
  o: [480, 840, 2600, 1.05, .95],   // о/ё
  u: [310, 870, 2250, .95, .9],     // у/ю
  i: [280, 2250, 2950, .95, .85],   // и
  y: [380, 1480, 2350, 1.0, .8],    // ы
  e: [520, 1500, 2500, 1.0, .9],    // э
  ye: [400, 2000, 2550, .9, .85],   // е (йот)
};
// Согласные: [тип, центр, доб, длит, амп]
// типы: burst (взрыв), fric (фрикатив), nasal (носовой), liquid, glide
const CONS = {
  p: ['burst', 900, 0, .05, .85], b: ['burst', 750, 0, .06, .8],
  t: ['burst', 3600, 0, .045, .8], d: ['burst', 3000, 0, .05, .75],
  k: ['burst', 1900, 0, .06, .85], g: ['burst', 1600, 0, .06, .8],
  f: ['fric', 5500, 2.2, .1, .5], v: ['fric', 4200, 2.0, .09, .45],
  s: ['fric', 7200, 3.2, .12, .5], z: ['fric', 6400, 2.8, .11, .45],
  sh: ['fric', 3100, 1.6, .13, .6], zh: ['fric', 2900, 1.5, .12, .55],
  h: ['fric', 1500, 1.0, .11, .45],
  ch: ['affr', 2600, 1.8, .12, .7], ts: ['affr', 4600, 2.6, .11, .65],
  m: ['nasal', 0, 0, .1, .5], n: ['nasal', 0, 0, .09, .5],
  l: ['liquid', 0, 0, .09, .65], r: ['trill', 0, 0, .1, .7],
  y: ['glide', 0, 0, .06, .55],
};
const NASAL_F = { m: [280, 1100, 2000], n: [280, 1700, 2600] };
const LIQ_F = { l: [380, 900, 2400], r: [500, 1300, 2400] };

function ruG2P(text) {
  // Графема → фонемы; хватает для словаря и имён
  const t = text.toLowerCase().replace(/[^а-яёa-z ]/g, '');
  const ph = [];
  let prevVowel = true;
  for (let i = 0; i < t.length; i++) {
    const c = t[i], n = t[i + 1];
    switch (c) {
      case 'а': case 'я': ph.push(['a']); prevVowel = true; break;
      case 'о': case 'ё': ph.push(['o']); prevVowel = true; break;
      case 'у': case 'ю': ph.push(['u']); prevVowel = true; break;
      case 'и': ph.push(['i']); prevVowel = true; break;
      case 'ы': ph.push(['y']); prevVowel = true; break;
      case 'э': ph.push(['e']); prevVowel = true; break;
      case 'е': if (prevVowel || i === 0) ph.push(['y', 'e']); else ph.push(['ye']); prevVowel = true; break;
      case 'б': ph.push(['b']); prevVowel = false; break;
      case 'в': ph.push(['v']); prevVowel = false; break;
      case 'г': ph.push(['g']); prevVowel = false; break;
      case 'д': ph.push(['d']); prevVowel = false; break;
      case 'ж': ph.push(['zh']); prevVowel = false; break;
      case 'з': ph.push(['z']); prevVowel = false; break;
      case 'й': ph.push(['y']); prevVowel = true; break;
      case 'к': ph.push(['k']); prevVowel = false; break;
      case 'л': ph.push(['l']); prevVowel = false; break;
      case 'м': ph.push(['m']); prevVowel = false; break;
      case 'н': ph.push(['n']); prevVowel = false; break;
      case 'п': ph.push(['p']); prevVowel = false; break;
      case 'р': ph.push(['r']); prevVowel = false; break;
      case 'с': ph.push(['s']); prevVowel = false; break;
      case 'т': ph.push(['t']); prevVowel = false; break;
      case 'ф': ph.push(['f']); prevVowel = false; break;
      case 'х': ph.push(['h']); prevVowel = false; break;
      case 'ц': ph.push(['ts']); prevVowel = false; break;
      case 'ч': ph.push(['ch']); prevVowel = false; break;
      case 'ш': case 'щ': ph.push(['sh']); prevVowel = false; break;
      case 'ь': case 'ъ': break; // смягчение: пропускаем
      case ' ': ph.push([' ']); prevVowel = true; break;
      default: if (/[a-z]/.test(c)) ph.push([c]); prevVowel = false;
    }
    void n;
  }
  return ph;
}

/* ---------- АУДИО-ЯДРО ---------- */
const A = {
  ctx: null, master: null, comp: null,
  buses: {}, verb: null, verbGain: null, noiseBuf: null, started: false,
  buffers: {},   // декодированные голосовые mp3
  fear: 0, baseFear: 0,
  _hbTimer: 0, _tickTimer: 0, _murmurTimer: 0,
  drones: null, _water: null, _fire: null, _static: null, _phone: null, _breath: null,
  muzak: null, analyser: null,

  init() {
    if (this.ctx) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.ctx = ctx;
    this.master = ctx.createGain(); this.master.gain.value = settings.volume;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -18; this.comp.ratio.value = 8; this.comp.attack.value = .004; this.comp.release.value = .28;
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 512;
    this.master.connect(this.comp); this.comp.connect(this.analyser); this.analyser.connect(ctx.destination);
    for (const b of ['amb', 'sfx', 'voice', 'ui']) {
      const g = ctx.createGain(); g.gain.value = b === 'ui' ? .8 : 1; g.connect(this.master);
      this.buses[b] = g;
    }
    // шумовой буфер
    const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noiseBuf = nb;
    // реверберация (сгенерированный импульс)
    const len = ctx.sampleRate * 2.6, ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * ((1 - i / len) ** 2.6);
    }
    this.verb = ctx.createConvolver(); this.verb.buffer = ir;
    this.verbGain = ctx.createGain(); this.verbGain.gain.value = .55;
    this.verb.connect(this.verbGain); this.verbGain.connect(this.master);
  },
  async resume() { this.init(); if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e) { /* ignore */ } } },
  setVolume(v) { settings.volume = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, .05); },
  now() { return this.ctx ? this.ctx.currentTime : 0; },
  _noise(loop = true) { const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = loop; return s; },
  _pan(node, pan, bus) {
    const p = this.ctx.createStereoPanner(); p.pan.value = clamp(pan, -1, 1);
    node.connect(p); p.connect(bus || this.buses.sfx); return p;
  },
  _env(g, t0, a, peak, d) { // атака/спад
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + a);
    g.gain.setTargetAtTime(0.0001, t0 + a + d, d * .4);
  },

  /* ---- загрузка голосового банка (base64 mp3) ---- */
  async loadVoices(assets) {
    this.init();
    if (Object.keys(this.buffers).length) {   // уже загружены — цикл перезапуска
      typeof this.onLoadProgress === 'function' && this.onLoadProgress(1);
      return;
    }
    const names = Object.keys(assets);
    let done = 0;
    await Promise.all(names.map(async n => {
      try {
        const bin = atob(assets[n]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        this.buffers[n] = await this.ctx.decodeAudioData(bytes.buffer);
      } catch (e) { console.warn('voice decode fail:', n, e); }
      done++;
      typeof this.onLoadProgress === 'function' && this.onLoadProgress(done / names.length);
    }));
  },
  say(name, o = {}) {
    const buf = this.buffers[name];
    if (!buf || !this.ctx || this.ctx.state !== 'running') { console.warn('no voice:', name); return null; }
    const t = this.now() + (o.when || 0);
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    src.playbackRate.value = o.rate || 1;
    const g = this.ctx.createGain(); g.gain.value = o.volume ?? 0.95;
    src.connect(g);
    let out = g;
    if (o.pan !== undefined) out = this._pan(g, o.pan, this.buses.voice);
    else g.connect(this.buses.voice);
    if (o.reverb !== 0) {
      const send = this.ctx.createGain(); send.gain.value = o.reverb ?? .18;
      out.connect(send); send.connect(this.verb);
    }
    // приглушение эмбиента, пока говорит голос
    this.duck(1.4);
    src.start(t);
    src.onended = () => { try { g.disconnect(); } catch (e) {} };
    return src;
  },
  voiceDur(name) { const b = this.buffers[name]; return b ? b.duration : 2; },
  duck(sec = 1) {
    const g = this.buses.amb.gain;
    g.cancelScheduledValues(this.now());
    g.setTargetAtTime(.25, this.now(), .08);
    g.setTargetAtTime(1, this.now() + sec, .3);
  },

  /* ---- Шёпот ---- */
  whisper(text, o = {}) {
    if (!settings.whispers || !this.ctx || this.ctx.state !== 'running') return null;
    const t0 = this.now() + (o.when || 0);
    const layers = o.layers ?? 1;
    const rate = o.rate ?? 1;
    for (let L = 0; L < layers; L++) {
      const fs = o.formantScale ?? 1;
      const scale = layers === 1 ? fs : fs * [0.84, 1.02, 1.18][L % 3];
      const off = layers === 1 ? 0 : [0, .1, .05][L % 3] * (1 + Math.random() * .6);
      this._whisperLayer(text, t0 + off, {
        rate: rate * (layers === 1 ? 1 : [1, 1.08, .92][L % 3]),
        gain: (o.gain ?? .5) * (layers === 1 ? 1 : [1, .6, .45][L % 3]),
        pan: o.pan === undefined ? (layers === 1 ? 0 : [-0.65, .1, .7][L % 3]) : o.pan,
        scale, reverb: o.reverb ?? .22,
      });
    }
  },
  _whisperLayer(text, t0, { rate, gain, pan, scale, reverb }) {
    const ctx = this.ctx;
    const noise = this._noise();
    // формантный путь
    const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.Q.value = 9;
    const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.Q.value = 11;
    const f3 = ctx.createBiquadFilter(); f3.type = 'bandpass'; f3.Q.value = 13;
    const vg = ctx.createGain(); vg.gain.value = 0;
    // фрикативный путь
    const ff = ctx.createBiquadFilter(); ff.type = 'bandpass'; ff.Q.value = 1.4;
    const fg = ctx.createGain(); fg.gain.value = 0;
    noise.connect(f1); noise.connect(f2); noise.connect(f3); noise.connect(ff);
    f1.connect(vg); f2.connect(vg); f3.connect(vg); ff.connect(fg);
    const out = ctx.createGain(); out.gain.value = gain;
    vg.connect(out); fg.connect(out);
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    out.connect(p); p.connect(this.buses.voice);
    if (reverb) { const s = ctx.createGain(); s.gain.value = reverb; out.connect(s); s.connect(this.verb); }
    noise.start(Math.max(0, t0 - .05));

    let t = t0;
    const setF = (filt, target, at, dt) => { filt.frequency.setTargetAtTime(Math.max(60, target * scale), at, dt); };
    for (const [ph] of ruG2P(text)) {
      if (ph === ' ') { t += .21 / rate; continue; }
      if (VOWELS[ph]) {
        const [f1v, f2v, f3v, d, amp] = VOWELS[ph];
        const dur = d * .125 / rate;
        setF(f1, f1v, t, .02); setF(f2, f2v, t, .02); setF(f3, f3v, t, .02);
        vg.gain.setTargetAtTime(amp * .9, t, .018);
        vg.gain.setTargetAtTime(amp * .5, t + dur * .7, dur * .3);
        fg.gain.setTargetAtTime(0, t, .01);
        t += dur;
      } else if (CONS[ph]) {
        const [type, center, q, d, amp] = CONS[ph];
        const dur = d / rate;
        if (type === 'burst' || type === 'affr') {
          // микропауза + взрыв
          vg.gain.setTargetAtTime(0, t, .008); fg.gain.setTargetAtTime(0, t, .008);
          t += .035 / rate;
          ff.frequency.setTargetAtTime(center * scale, t, .004); ff.Q.value = q || 1;
          fg.gain.setTargetAtTime(amp * .8, t, .004);
          fg.gain.setTargetAtTime(0, t + dur * .8, dur * .5);
          t += dur;
          if (type === 'affr') { t += .06 / rate; }
        } else if (type === 'fric') {
          ff.frequency.setTargetAtTime(center * scale, t, .012); ff.Q.value = q || 1.4;
          fg.gain.setTargetAtTime(amp * .55, t, .015);
          fg.gain.setTargetAtTime(amp * .2, t + dur * .8, dur * .5);
          vg.gain.setTargetAtTime(0, t, .01);
          t += dur;
        } else if (type === 'nasal' || type === 'liquid' || type === 'glide') {
          const F = type === 'nasal' ? NASAL_F[ph] : LIQ_F[ph] || [300, 2200, 2800];
          setF(f1, F[0], t, .02); setF(f2, F[1], t, .02); setF(f3, F[2], t, .02);
          vg.gain.setTargetAtTime(amp * .6, t, .015);
          vg.gain.setTargetAtTime(amp * .3, t + dur * .8, dur * .4);
          fg.gain.setTargetAtTime(0, t, .01);
          t += dur;
        } else if (type === 'trill') {
          const F = LIQ_F.r;
          setF(f1, F[0], t, .02); setF(f2, F[1], t, .02); setF(f3, F[2], t, .02);
          const nD = 4, step = dur / nD;
          for (let k = 0; k < nD; k++) {
            vg.gain.setTargetAtTime(amp * (k % 2 ? .15 : .75), t + k * step, step * .3);
          }
          t += dur;
        }
      }
    }
    const end = t + .25;
    vg.gain.setTargetAtTime(0, end, .06); fg.gain.setTargetAtTime(0, end, .06);
    out.gain.setTargetAtTime(0, end + .12, .1);
    noise.stop(end + .5);
    noise.onended = () => { try { out.disconnect(); p.disconnect(); } catch (e) {} };
    return end + .2;
  },
  // невнятный шёпот-бормотание (фон)
  murmur(o = {}) {
    const syl = ['ша', 'ко', 'ло', 'на', 'ми', 'та', 'ра', 'ве', 'со', 'ну', 'ха', 'по', 'ти'];
    let s = '';
    const n = 3 + (Math.random() * 5 | 0);
    for (let i = 0; i < n; i++) s += pick(syl) + ' ';
    this.whisper(s, { rate: rand(.85, 1.5), gain: o.gain ?? rand(.06, .16), pan: rand(-.9, .9), layers: 1, reverb: .3 });
  },

  /* ---- Процедурные эффекты ---- */
  startDrones() {
    if (this.drones || !this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const g = ctx.createGain(); g.gain.value = 0; g.connect(this.buses.amb);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 240; lp.Q.value = 2; lp.connect(g);
    const oscs = [];
    for (const [type, f, det] of [['sawtooth', 55, -5], ['sawtooth', 55, 6], ['sine', 27.5, 0], ['triangle', 110, 3]]) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = det;
      const og = ctx.createGain(); og.gain.value = type === 'sine' ? .5 : .16;
      o.connect(og); og.connect(lp); o.start(); oscs.push(o);
    }
    // «воздух»
    const air = this._noise(); const alp = ctx.createBiquadFilter(); alp.type = 'lowpass'; alp.frequency.value = 380;
    const ag = ctx.createGain(); ag.gain.value = .05; air.connect(alp); alp.connect(ag); ag.connect(this.buses.amb); air.start();
    // медленное дыхание фильтра
    const lfo = ctx.createOscillator(); lfo.frequency.value = .07;
    const lfoG = ctx.createGain(); lfoG.gain.value = 60; lfo.connect(lfoG); lfoG.connect(lp.frequency); lfo.start();
    g.gain.setTargetAtTime(.16, ctx.currentTime, 3);
    this.drones = { g, lp, oscs, air, ag, lfo };
  },
  stopDrones() {
    if (!this.drones) return;
    const d = this.drones, t = this.now();
    d.g.gain.setTargetAtTime(0, t, 1.2); d.ag.gain.setTargetAtTime(0, t, 1.2);
    setTimeout(() => { d.oscs.forEach(o => { try { o.stop(); } catch (e) {} }); try { d.air.stop(); d.lfo.stop(); } catch (e) {} }, 3500);
    this.drones = null;
  },
  heartbeatTick(dt) {
    if (!this.ctx || this.ctx.state !== 'running' || this.fear < .25) return;
    this._hbTimer -= dt;
    const bpm = 52 + this.fear * 66;
    if (this._hbTimer <= 0) {
      this._hbTimer = 60 / bpm;
      const v = .1 + this.fear * .55;
      this._thump(this.now(), v); this._thump(this.now() + .19, v * .7);
      FX.pulse && FX.pulse();
    }
  },
  _thump(t, v) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(64, t); o.frequency.exponentialRampToValueAtTime(38, t + .13);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(v, t + .012); g.gain.exponentialRampToValueAtTime(.0001, t + .16);
    o.connect(g); g.connect(this.buses.sfx); o.start(t); o.stop(t + .2);
  },
  tick(sec = 1) { // часы
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx;
    const n = this._noise(false);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 9;
    const g = ctx.createGain(); g.gain.setValueAtTime(.06, t); g.gain.exponentialRampToValueAtTime(.0001, t + .035);
    n.connect(bp); bp.connect(g); g.connect(this.buses.ui); n.start(t); n.stop(t + .05);
  },
  knock(times = 3, o = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t0 = this.now() + (o.when || 0), ctx = this.ctx, gap = o.gap ?? .42;
    for (let i = 0; i < times; i++) {
      const t = t0 + i * gap;
      const n = this._noise(false);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320;
      const g = ctx.createGain();
      g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(o.volume ?? .5, t + .006); g.gain.exponentialRampToValueAtTime(.0001, t + .12);
      const b = ctx.createOscillator(); b.type = 'sine'; b.frequency.setValueAtTime(96, t); b.frequency.exponentialRampToValueAtTime(62, t + .1);
      const bg = ctx.createGain(); bg.gain.setValueAtTime(.0001, t); bg.gain.linearRampToValueAtTime((o.volume ?? .5) * .8, t + .008); bg.gain.exponentialRampToValueAtTime(.0001, t + .14);
      n.connect(lp); lp.connect(g); b.connect(bg);
      const out = this._pan(g, o.pan ?? 0); bg.connect(out);
      n.start(t); n.stop(t + .15); b.start(t); b.stop(t + .16);
    }
  },
  slam(o = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx;
    const n = this._noise(false);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(o.volume ?? .85, t + .004); g.gain.exponentialRampToValueAtTime(.0001, t + .3);
    const b = ctx.createOscillator(); b.type = 'sine'; b.frequency.setValueAtTime(52, t); b.frequency.exponentialRampToValueAtTime(26, t + .5);
    const bg = ctx.createGain(); bg.gain.setValueAtTime(.0001, t); bg.gain.linearRampToValueAtTime(.8, t + .01); bg.gain.exponentialRampToValueAtTime(.0001, t + .8);
    n.connect(lp); lp.connect(g); g.connect(this.buses.sfx); b.connect(bg); bg.connect(this.buses.sfx);
    if (o.rattle) { // дребезг стекла
      const r = this._noise(false);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3100; bp.Q.value = 2;
      const rg = ctx.createGain(); rg.gain.setValueAtTime(.0001, t + .02);
      rg.gain.linearRampToValueAtTime(.22, t + .05); rg.gain.setTargetAtTime(0, t + .2, .18);
      r.connect(bp); bp.connect(rg); rg.connect(this.buses.sfx); r.start(t); r.stop(t + 1);
    }
    n.start(t); n.stop(t + .35); b.start(t); b.stop(t + .85);
  },
  stinger(o = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx, v = o.volume ?? 1;
    const g = ctx.createGain(); g.gain.setValueAtTime(.0001, t);
    g.gain.linearRampToValueAtTime(.5 * v, t + .02); g.gain.setTargetAtTime(0, t + .35, .5);
    g.connect(this.buses.sfx);
    for (const f of [920, 970, 1240, 1310, 620]) {
      const os = ctx.createOscillator(); os.type = 'sawtooth';
      os.frequency.setValueAtTime(f, t); os.frequency.linearRampToValueAtTime(f * .82, t + 1.1);
      const og = ctx.createGain(); og.gain.value = .11;
      os.connect(og); og.connect(g); os.start(t); os.stop(t + 1.5);
    }
    const n = this._noise(false);
    const ng = ctx.createGain(); ng.gain.setValueAtTime(.3 * v, t); ng.gain.exponentialRampToValueAtTime(.0001, t + .5);
    n.connect(ng); ng.connect(g); n.start(t); n.stop(t + .6);
    const b = ctx.createOscillator(); b.type = 'sine'; b.frequency.setValueAtTime(58, t); b.frequency.exponentialRampToValueAtTime(30, t + .6);
    const bg = ctx.createGain(); bg.gain.setValueAtTime(.7 * v, t); bg.gain.exponentialRampToValueAtTime(.0001, t + .7);
    b.connect(bg); bg.connect(this.buses.sfx); b.start(t); b.stop(t + .75);
    const send = ctx.createGain(); send.gain.value = .4; g.connect(send); send.connect(this.verb);
  },
  scream(o = {}) { // далёкий вопль за окном
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx, dur = o.dur ?? 1.3;
    const src = ctx.createOscillator(); src.type = 'sawtooth';
    src.frequency.setValueAtTime(620, t); src.frequency.linearRampToValueAtTime(1150, t + dur * .55); src.frequency.linearRampToValueAtTime(760, t + dur);
    const vib = ctx.createOscillator(); vib.frequency.value = 6.5;
    const vibG = ctx.createGain(); vibG.gain.value = 28; vib.connect(vibG); vibG.connect(src.frequency);
    const bp1 = ctx.createBiquadFilter(); bp1.type = 'bandpass'; bp1.Q.value = 8;
    bp1.frequency.setValueAtTime(820, t); bp1.frequency.linearRampToValueAtTime(1200, t + dur);
    const bp2 = ctx.createBiquadFilter(); bp2.type = 'bandpass'; bp2.Q.value = 10;
    bp2.frequency.setValueAtTime(1350, t); bp2.frequency.linearRampToValueAtTime(2400, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(.0001, t);
    g.gain.linearRampToValueAtTime(o.volume ?? .14, t + dur * .3); g.gain.setTargetAtTime(0, t + dur * .75, dur * .3);
    src.connect(bp1); src.connect(bp2); bp1.connect(g); bp2.connect(g);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
    g.connect(lp); lp.connect(this.buses.sfx);
    const send = ctx.createGain(); send.gain.value = .8; g.connect(send); send.connect(this.verb);
    src.start(t); vib.start(t); src.stop(t + dur + .3); vib.stop(t + dur + .3);
  },
  whoosh(o = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx, dur = o.dur ?? .7;
    const n = this._noise(false);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(o.from ?? 500, t);
    bp.frequency.exponentialRampToValueAtTime(o.to ?? 90, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(.0001, t);
    g.gain.linearRampToValueAtTime(o.volume ?? .4, t + dur * .4); g.gain.setTargetAtTime(0, t + dur * .8, dur * .3);
    n.connect(bp); bp.connect(g); g.connect(this.buses.sfx);
    const send = ctx.createGain(); send.gain.value = .35; g.connect(send); send.connect(this.verb);
    n.start(t); n.stop(t + dur + .4);
  },
  staticNoise(on) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (on && !this._static) {
      const ctx = this.ctx, t = this.now();
      const n = this._noise(); const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = .6;
      const g = ctx.createGain(); g.gain.value = 0;
      n.connect(bp); bp.connect(g); g.connect(this.buses.sfx); n.start();
      g.gain.setTargetAtTime(.07, t, .3);
      this._static = { n, g };
    } else if (!on && this._static) {
      const s = this._static; this._static = null;
      s.g.gain.setTargetAtTime(0, this.now(), .15);
      setTimeout(() => { try { s.n.stop(); } catch (e) {} }, 800);
    }
  },
  phoneRing(on) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (on && !this._phone) {
      const ring = () => {
        if (!this._phone) return;
        const t = this.now(), ctx = this.ctx;
        const g = ctx.createGain(); g.gain.value = 0; g.connect(this.buses.sfx);
        for (const f of [1080, 1420]) {
          const o = ctx.createOscillator(); o.frequency.value = f;
          const trem = ctx.createOscillator(); trem.frequency.value = 21;
          const tg = ctx.createGain(); tg.gain.value = .5;
          trem.connect(tg); tg.connect(g.gain);
          o.connect(g); o.start(t); o.stop(t + 1.35); trem.start(t); trem.stop(t + 1.35);
        }
        g.gain.setValueAtTime(.0001, t);
        g.gain.linearRampToValueAtTime(.16, t + .03);
        g.gain.setValueAtTime(.16, t + 1.1); g.gain.linearRampToValueAtTime(0, t + 1.25);
      };
      ring();
      this._phone = setInterval(ring, 3000);
    } else if (!on && this._phone) { clearInterval(this._phone); this._phone = null; }
  },
  waterRise(on) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (on && !this._water) {
      const ctx = this.ctx, t = this.now();
      const n = this._noise();
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260;
      const g = ctx.createGain(); g.gain.value = 0;
      n.connect(lp); lp.connect(g); g.connect(this.buses.amb); n.start();
      lp.frequency.linearRampToValueAtTime(820, t + 26);
      g.gain.setTargetAtTime(.3, t, 4);
      // пузыри
      const bub = () => {
        if (!this._water) return;
        const bt = this.now();
        const o = ctx.createOscillator(); o.type = 'sine';
        const f0 = rand(280, 750);
        o.frequency.setValueAtTime(f0, bt); o.frequency.exponentialRampToValueAtTime(f0 * 1.9, bt + .06);
        const og = ctx.createGain(); og.gain.setValueAtTime(.0001, bt);
        og.gain.linearRampToValueAtTime(rand(.04, .1), bt + .01); og.gain.exponentialRampToValueAtTime(.0001, bt + .09);
        o.connect(og); og.connect(this.buses.sfx); o.start(bt); o.stop(bt + .12);
        this._water.bubT = setTimeout(bub, rand(180, 700));
      };
      this._water = { n, g, lp, bubT: setTimeout(bub, 400) };
    } else if (!on && this._water) {
      const w = this._water; this._water = null;
      clearTimeout(w.bubT);
      w.g.gain.setTargetAtTime(0, this.now(), 1.5);
      setTimeout(() => { try { w.n.stop(); } catch (e) {} }, 4500);
    }
  },
  fireNoise(on) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (on && !this._fire) {
      const ctx = this.ctx;
      const n = this._noise();
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
      const g = ctx.createGain(); g.gain.value = 0;
      n.connect(lp); lp.connect(g); g.connect(this.buses.sfx); n.start();
      g.gain.setTargetAtTime(.22, this.now(), 1.5);
      const crackle = () => {
        if (!this._fire) return;
        const t = this.now();
        const cn = this._noise(false);
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = rand(1800, 5200); bp.Q.value = rand(.8, 2.5);
        const cg = ctx.createGain(); cg.gain.setValueAtTime(rand(.05, .2), t); cg.gain.exponentialRampToValueAtTime(.0001, t + rand(.02, .07));
        cn.connect(bp); bp.connect(cg); cg.connect(this.buses.sfx); cn.start(t); cn.stop(t + .1);
        this._fire.cT = setTimeout(crackle, rand(50, 260));
      };
      this._fire = { n, g, cT: setTimeout(crackle, 120) };
    } else if (!on && this._fire) {
      const f = this._fire; this._fire = null;
      clearTimeout(f.cT);
      f.g.gain.setTargetAtTime(0, this.now(), .8);
      setTimeout(() => { try { f.n.stop(); } catch (e) {} }, 2500);
    }
  },
  creak(o = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx, dur = o.dur ?? 1.7;
    const os = ctx.createOscillator(); os.type = 'sawtooth';
    os.frequency.setValueAtTime(o.from ?? 130, t); os.frequency.linearRampToValueAtTime(o.to ?? 82, t + dur);
    const g = ctx.createGain(); g.gain.value = .0001;
    g.gain.linearRampToValueAtTime(o.volume ?? .07, t + .3); g.gain.setTargetAtTime(0, t + dur * .7, dur * .3);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 3;
    os.connect(bp); bp.connect(g); g.connect(this.buses.sfx);
    const send = ctx.createGain(); send.gain.value = .3; g.connect(send); send.connect(this.verb);
    os.start(t); os.stop(t + dur + .4);
  },
  typeKey() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx;
    const n = this._noise(false);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = rand(2200, 3200); bp.Q.value = 4;
    const g = ctx.createGain(); g.gain.setValueAtTime(.12, t); g.gain.exponentialRampToValueAtTime(.0001, t + .03);
    const b = ctx.createOscillator(); b.type = 'square'; b.frequency.value = rand(120, 160);
    const bg = ctx.createGain(); bg.gain.setValueAtTime(.05, t); bg.gain.exponentialRampToValueAtTime(.0001, t + .04);
    n.connect(bp); bp.connect(g); g.connect(this.buses.sfx); b.connect(bg); bg.connect(this.buses.sfx);
    n.start(t); n.stop(t + .05); b.start(t); b.stop(t + .05);
  },
  ding() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now(), ctx = this.ctx;
    for (const [f, v] of [[1320, .12], [1980, .05]]) {
      const o = ctx.createOscillator(); o.frequency.value = f;
      const g = ctx.createGain(); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(.0001, t + 1.1);
      o.connect(g); g.connect(this.buses.sfx); o.start(t); o.stop(t + 1.2);
    }
  },
  thud(o = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.now() + (o.when || 0), ctx = this.ctx;
    const b = ctx.createOscillator(); b.type = 'sine';
    b.frequency.setValueAtTime(o.f ?? 72, t); b.frequency.exponentialRampToValueAtTime(34, t + .25);
    const g = ctx.createGain(); g.gain.setValueAtTime(.0001, t);
    g.gain.linearRampToValueAtTime(o.volume ?? .5, t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + .4);
    b.connect(g); g.connect(this.buses.sfx); b.start(t); b.stop(t + .45);
  },

  /* ---- Музыкальная шкатулка радио (вальс-мюзак, оригинальная мелодия) ---- */
  playMuzak(onEnd) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.stopMuzak();
    const ctx = this.ctx, t0 = this.now() + .1;
    // простая вальсовая мелодия в ля-миноре (3/4), «как из радио»
    const N = { A3: 220, B3: 246.9, C4: 261.6, D4: 293.7, E4: 329.6, F4: 349.2, G4: 392, Gs4: 415.3, A4: 440, B4: 493.9, C5: 523.3, D5: 587.3, E5: 659.3 };
    const seq = [
      ['A4', 1], ['C5', .5], ['E5', .5], ['A4', 1],
      ['B4', .75], ['C5', .25], ['B4', .5], ['Gs4', .5], ['E4', 1],
      ['A4', 1], ['C5', .5], ['E5', .5], ['D5', 1],
      ['C5', .75], ['B4', .25], ['A4', .5], ['B4', .5], ['Gs4', 1],
      ['E5', 1], ['D5', .5], ['C5', .5], ['B4', 1],
      ['A4', .75], ['B4', .25], ['C5', .5], ['B4', .5], ['A4', 1],
    ];
    const bpm = 118, beat = 60 / bpm;
    let t = t0, total = 0;
    const nodes = [];
    for (const [note, beats] of seq) {
      const dur = beats * beat;
      const f = N[note];
      const g = ctx.createGain();
      g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(.11, t + .012);
      g.gain.exponentialRampToValueAtTime(.0001, t + Math.min(dur * 1.8, 1.4));
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
      const out = ctx.createGain(); out.gain.value = 1;
      for (const [mult, vv] of [[1, 1], [2, .3], [3, .14]]) {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f * mult;
        o.detune.value = rand(-7, 7); // лёгкая расстройка — «мерзость»
        const og = ctx.createGain(); og.gain.value = vv;
        o.connect(og); og.connect(g); o.start(t); o.stop(t + 2); nodes.push(o);
      }
      g.connect(lp); lp.connect(out);
      // радио-окрас
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = .45;
      out.connect(bp); bp.connect(this.buses.amb);
      const send = ctx.createGain(); send.gain.value = .5; out.connect(send); send.connect(this.verb);
      t += dur; total += dur;
    }
    // виниловый шум
    const n = this._noise(); const bp2 = ctx.createBiquadFilter(); bp2.type = 'bandpass'; bp2.frequency.value = 3000; bp2.Q.value = .4;
    const ng = ctx.createGain(); ng.gain.value = .018;
    n.connect(bp2); bp2.connect(ng); ng.connect(this.buses.amb); n.start(t0); n.stop(t0 + total + 1);
    this.muzak = { nodes, stopAt: t0 + total, noise: n };
    if (onEnd) after(total + .3, onEnd);
    return total;
  },
  stopMuzak() {
    if (!this.muzak) return;
    const m = this.muzak; this.muzak = null;
    try { m.noise.stop(this.now()); } catch (e) {}
  },

  /* ---- управление страхом ---- */
  setBaseFear(v) { this.baseFear = v; },
  addFear(v) { this.fear = clamp(this.fear + v * (1 - this.fear * .55), 0, 1); },
  fearTick(dt) {
    this.fear += (this.baseFear - this.fear) * dt * .12;
    this.fear = clamp(this.fear, 0, 1);
    if (this.drones) {
      this.drones.lp.frequency.setTargetAtTime(200 + this.fear * 900, this.now(), .5);
      this.drones.g.gain.setTargetAtTime(.13 + this.fear * .14, this.now(), .5);
    }
    // случайный шёпот-фон
    if (this._murmurTimer > 0) this._murmurTimer -= dt;
    else if (this.fear > .3) {
      this._murmurTimer = Math.max(2.5, rand(4, 12) - this.fear * 5);
      this.murmur();
    }
  },
};

/* ============================================================
   ТРЯСКА КАМЕРЫ (trauma-based, по Squirrel Eiserloh)
   ============================================================ */
const Shake = {
  trauma: 0, decay: 1.1,
  t: 0,
  add(v) { if (settings.reducedMotion) return; this.trauma = clamp(this.trauma + v, 0, 1); },
  update(dt) {
    if (this.trauma <= 0) { return { x: 0, y: 0, r: 0, s: 0 }; }
    this.trauma = Math.max(0, this.trauma - this.decay * dt);
    const sh = this.trauma * this.trauma;
    this.t += dt * 30;
    const s1 = Math.sin(this.t * 1.7), s2 = Math.sin(this.t * 2.3 + 1.3), s3 = Math.sin(this.t * 1.1 + 2.1);
    return { x: s1 * 26 * sh, y: s2 * 18 * sh, r: s3 * 1.4 * sh, s: sh };
  },
};

/* ============================================================
   WEBGL-ОВЕРЛЕЙ (зерно, мерцание, жар, изморозь, вода, огонь)
   ============================================================ */
const FX = {
  cv: null, gl: null, prog: null, u: {}, ok: false,
  _pulseV: 0,
  init(canvas) {
    this.cv = canvas;
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false, antialias: false });
    if (!gl) return false;
    this.gl = gl;
    const vs = `
      attribute vec2 p; varying vec2 uv;
      void main(){ uv = p*.5+.5; gl_Position = vec4(p,0.,1.); }`;
    const fs = `
      precision mediump float; varying vec2 uv;
      uniform float uT, uFear, uGlitch, uHeat, uFrost, uWater, uFire, uFlash, uPulse;
      uniform vec2 uRes;
      float hash(vec2 v){ return fract(sin(dot(v, vec2(127.1,311.7)))*43758.5453); }
      void main(){
        vec2 c = uv - .5; c.x *= uRes.x/uRes.y;
        vec3 col = vec3(0.);
        // плёночное зерно
        float g = hash(uv*vec2(1920.,1080.) + fract(uT)*7.13) - .5;
        col += vec3(g) * (.05 + uFear*.16);
        // скан-полосы при глитче
        float band = step(.992 - uGlitch*.2, hash(vec2(floor(uv.y*90.), floor(uT*24.))));
        col += vec3(band) * uGlitch * .5;
        // жар: тёплая рябь
        float heat = sin(uv.y*40. + uT*2.2)*.5+.5;
        col += vec3(.55,.22,.05) * heat * uHeat * .16;
        // изморозь: искристый узор
        float fr = hash(floor(uv*vec2(220.,220.)) + floor(uT*3.));
        float frost = smoothstep(.93, 1., fr);
        col += vec3(.6,.75,.95) * frost * uFrost * .5;
        // вода: каустика
        float ca = sin(uv.x*14.+uT*1.4)*sin(uv.y*9.-uT*.9) + sin(uv.x*7.-uT+.7)*sin(uv.y*12.+uT*.6);
        col += vec3(.1,.3,.22) * (ca*.5+.5) * uWater * .16;
        // огонь: снизу вверх, рваный
        float fl = smoothstep(1.05-uFire*.9, 0., uv.y + hash(vec2(floor(uv.x*60.), floor(uT*18.)))*.25);
        col += vec3(1.,.42,.08) * fl * uFire * .5;
        // пульс страха (сердце)
        col += vec3(.12,.01,.01) * uPulse * uFear;
        // вспышка
        col += vec3(1.) * uFlash;
        gl_FragColor = vec4(col, 1.);
      }`;
    const mk = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(s)); return null; }
      return s;
    };
    const v = mk(gl.VERTEX_SHADER, vs), f = mk(gl.FRAGMENT_SHADER, fs);
    if (!v || !f) return false;
    const pr = gl.createProgram();
    gl.attachShader(pr, v); gl.attachShader(pr, f); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(pr)); return false; }
    this.prog = pr; gl.useProgram(pr);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['uT','uFear','uGlitch','uHeat','uFrost','uWater','uFire','uFlash','uPulse','uRes']) this.u[n] = gl.getUniformLocation(pr, n);
    gl.uniform1i(gl.getUniformLocation(pr, 'tex'), 0);
    this.ok = true;
    this.resize();
    return true;
  },
  resize() {
    if (!this.ok) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.6);
    this.cv.width = Math.round(innerWidth * dpr * .75); // немного размыто — кино
    this.cv.height = Math.round(innerHeight * dpr * .75);
    this.gl.viewport(0, 0, this.cv.width, this.cv.height);
  },
  st: { glitch: 0, heat: 0, frost: 0, water: 0, fire: 0, flash: 0 },
  pulse() { this._pulseV = 1; },
  render(t) {
    if (!this.ok) return;
    const gl = this.gl, s = this.st;
    this._pulseV = Math.max(0, this._pulseV - .04);
    gl.uniform1f(this.u.uT, t / 1000);
    gl.uniform1f(this.u.uFear, A.fear);
    gl.uniform1f(this.u.uGlitch, s.glitch);
    gl.uniform1f(this.u.uHeat, s.heat);
    gl.uniform1f(this.u.uFrost, s.frost);
    gl.uniform1f(this.u.uWater, s.water);
    gl.uniform1f(this.u.uFire, s.fire);
    gl.uniform1f(this.u.uFlash, settings.photosensitive ? s.flash * .15 : s.flash);
    gl.uniform1f(this.u.uPulse, this._pulseV);
    gl.uniform2f(this.u.uRes, this.cv.width, this.cv.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  },
  glitch(sec = .5) { this.st.glitch = 1; tween({ from: 1, to: 0, duration: sec, ease: 'expo', onUpdate: v => this.st.glitch = v }); },
  flashNow(intensity = 1) {
    if (settings.photosensitive) { this.st.flash = intensity * .18; }
    else this.st.flash = intensity;
    tween({ from: this.st.flash, to: 0, duration: .5, ease: 'expo', onUpdate: v => this.st.flash = v });
    const el = $('#flash');
    if (el) {
      el.style.opacity = settings.photosensitive ? 0 : String(intensity * .85);
      tween({ from: intensity, to: 0, duration: .45, ease: 'expo', onUpdate: v => el.style.opacity = String(v * .85) });
    }
  },
  set(name, v) { this.st[name] = v; },
};

/* ---------- экспорт ---------- */
return { $, $$, clamp, lerp, rand, pick, tween, killTween, after, Ease, A, Shake, FX, settings, ruG2P, tweensTick: tweenTick, tweensClear: () => tweens.clear() };
})();

/* ============================================================
   H1408 MODULE ADAPTER — лёгкий слой для встраивания в ЧУЖОЕ приложение.
   Требует engine.js (H1408). Не требует 3D-комнаты.
   Создаёт свои оверлеи (fx-canvas, flash, darkout), если их нет.
   ============================================================ */
(() => {
'use strict';
const { $, clamp, tween, after, A, Shake, FX, settings } = H1408;

/* --- DOM-подложка эффектов (если приложение не предоставило) --- */
function ensureOverlays() {
  let root = document.getElementById('h1408-fx');
  if (!root) {
    root = document.createElement('div');
    root.id = 'h1408-fx';
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999;';
    root.innerHTML = '<canvas id="fx-canvas" style="position:absolute;inset:0;width:100%;height:100%;mix-blend-mode:screen"></canvas>' +
      '<div id="flash" style="position:absolute;inset:0;background:#fff;opacity:0"></div>' +
      '<div id="darkout" style="position:absolute;inset:0;background:#000;opacity:0;transition:opacity 1.4s"></div>';
    document.body.appendChild(root);
  }
  if (!FX.ok) FX.init(document.getElementById('fx-canvas'));
  let last = performance.now();
  const loop = (now) => {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    H1408.tweensTick(now);
    A.fearTick(dt);
    A.heartbeatTick(dt);
    Shake.update(dt);
    FX.render(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

/* --- публичный API модуля --- */
window.Horror1408 = {
  version: '1.0.0',
  /** Разблокировать аудио (из жеста пользователя). Автоматически при первом trigger. */
  async unlock() {
    // не блокируемся на разблокировке аудио (жест мог не дойти до контекста)
    A.resume().catch(() => {});
    ensureOverlays();
    A.startDrones();
    A.setBaseFear(.15);
  },
  /** Русский шёпот любым текстом — формантный синтез, без аудиофайлов */
  whisper(text, o) { return A.whisper(text, o); },
  /** Голосовой банк: manager_warning, manager_checkin, room_hour, room_same,
      room_neverleave, room_whyreturn, daughter_daddy, daughter_cold, daughter_die,
      daughter_die_ghost, doppel, whisper_eight */
  say(name, o) { return A.say(name, o); },
  /** Процедурные эффекты */
  sfx: {
    knock: (n, o) => A.knock(n, o),
    slam: o => A.slam(o),
    stinger: o => A.stinger(o),
    scream: o => A.scream(o),
    creak: o => A.creak(o),
    thud: o => A.thud(o),
    whoosh: o => A.whoosh(o),
    ding: () => A.ding(),
    typeKey: () => A.typeKey(),
    muzak: () => A.playMuzak(),
    stopMuzak: () => A.stopMuzak(),
    phoneRing: on => A.phoneRing(on),
    static: on => A.staticNoise(on),
    water: on => A.waterRise(on),
    fire: on => A.fireNoise(on),
    heartbeat: () => { A._thump(A.now(), .5); A._thump(A.now() + .19, .35); },
  },
  /** Уровень страха 0..1: сердцебиение, дрон, плотность шёпота */
  setFear(v) { A.fear = clamp(v, 0, 1); A.setBaseFear(v); },
  addFear(v) { A.addFear(v); },
  addShake(v) { Shake.add(v); },
  /** Визуальные эффекты: 'glitch'|'flash'|'blackout' */
  fx(name, o = {}) {
    if (name === 'glitch') FX.glitch(o.sec ?? .5);
    else if (name === 'flash') FX.flashNow(o.intensity ?? 1);
    else if (name === 'blackout') {
      const d = document.getElementById('darkout');
      if (d) { d.style.opacity = '1'; after(o.dur ?? 2, () => d.style.opacity = '0'); }
    } else if (FX.st[name] !== undefined) FX.set(name, o.level ?? 1);
  },
  setVolume(v) { A.setVolume(v); },
  setPhotosensitive(b) { settings.photosensitive = b; },
  setReducedMotion(b) { settings.reducedMotion = b; document.body.classList.toggle('reduced-motion', b); },
  setWhispers(b) { settings.whispers = b; },
  /** Голосовой банк загружается из window.H1408_ASSETS (base64 mp3), если задан */
  async loadVoices() { if (window.H1408_ASSETS) await A.loadVoices(window.H1408_ASSETS); },
  audio: A, fxEngine: FX, shake: Shake, settings,
};

/* автозапуск по первому касанию */
document.addEventListener('pointerdown', () => { window.Horror1408.unlock(); }, { once: true });
})();
