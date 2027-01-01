/**
 * sonar.js — Ljudspårning: ett lätt klickande som tätnar när du närmar dig
 * en lämning (som en metalldetektor/geigermätare). Handsfree under promenaden.
 *
 *  - Avstånd → takt: ca 3 s mellan klicken på 600 m, några per sekund nära.
 *  - Riktning (om kompass eller färdriktning finns): klicket hörs mer i vänster
 *    eller höger öra, och lägre i tonen när lämningen är bakom dig.
 *  - Framme (inom ARRIVE_M): ett kort tvåtonsljud, en gång per lämning.
 *  - Följer telefonens ljudlösa läge: står den på ljudlöst hörs inget.
 *  - Skärmen hålls tänd (Wake Lock) så att ljud och GPS inte stängs av.
 *    Låser man telefonen stoppar webbläsaren både ljud och GPS.
 */

export const FAR_M = 600;
export const NEAR_M = 5;
export const ARRIVE_M = 10;

/** Tid mellan klick (sekunder) för ett avstånd. Ren funktion, testbar. */
export function tickInterval(d) {
  if (!Number.isFinite(d)) return null;
  if (d >= FAR_M) return 3;
  if (d <= NEAR_M) return 0.12;
  const t = Math.log(d / NEAR_M) / Math.log(FAR_M / NEAR_M); // 0 nära … 1 långt
  return 0.12 + t * (2.4 - 0.12);
}

/** Stereoläge (-1 vänster … 1 höger) och "bakom" för en relativ bäring i grader. */
export function panFor(rel) {
  if (rel == null || !Number.isFinite(rel)) return { pan: 0, behind: false };
  const r = (((rel + 540) % 360) - 180) * (Math.PI / 180);
  return { pan: Math.max(-1, Math.min(1, Math.sin(r))) * 0.85, behind: Math.abs(r) > Math.PI / 2 };
}

export class Sonar {
  constructor() {
    this.ctx = null;
    this.timer = 0;
    this.target = null; // { id, distanceM, rel }
    this.arrived = new Set();
    this.lock = null;
    this.on = false;
  }

  /** Starta (måste ske från ett knapptryck, annars tystar webbläsaren ljudet). */
  async start() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Webbläsaren kan inte spela ljud.');
    // 'ambient': följer ljudlöst läge och blandas med musik/poddar i stället för att stoppa dem.
    try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch { /* äldre iOS */ }
    this.ctx = this.ctx || new AC();
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
    this.on = true;
    this.chime(); // tydlig bekräftelse på att ljudet är på
    this.keepAwake();
    this._onVis = () => { if (document.visibilityState === 'visible' && this.on) this.keepAwake(); };
    document.addEventListener('visibilitychange', this._onVis);
    this.loop();
  }

  stop() {
    this.on = false;
    clearTimeout(this.timer);
    if (this.lock) { this.lock.release().catch(() => {}); this.lock = null; }
    if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
  }

  async keepAwake() {
    try {
      if ('wakeLock' in navigator && !this.lock) {
        this.lock = await navigator.wakeLock.request('screen');
        this.lock.addEventListener('release', () => { this.lock = null; });
      }
    } catch { /* inte tillåtet – ljudet fungerar ändå så länge skärmen är på */ }
  }

  /** Ny mållämning eller nytt avstånd. */
  update(target) {
    this.target = target;
    if (this.on && target && target.distanceM <= ARRIVE_M && !this.arrived.has(target.id)) {
      this.arrived.add(target.id);
      this.chime();
    }
  }

  loop() {
    clearTimeout(this.timer);
    if (!this.on) return;
    // iPhone pausar ljudet efter samtal, notiser eller när appen varit i bakgrunden
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    const t = this.target;
    const iv = t ? tickInterval(t.distanceM) : null;
    if (iv != null) {
      const { pan, behind } = panFor(t.rel);
      const near = 1 - Math.min(1, Math.max(0, (iv - 0.12) / (2.4 - 0.12)));
      this.click(0.35 + near * 0.35, pan, behind, near);
    } else {
      this.blip(); // på, men inget mål: ett dovt ljud då och då
    }
    this.timer = setTimeout(() => this.loop(), (iv || 5) * 1000);
  }

  blip() {
    const c = this.ctx;
    if (!c) return;
    const t0 = c.currentTime + 0.01;
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = 330;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.2, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.25);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + 0.3);
  }

  click(vol = 0.3, pan = 0, behind = false, near = 0) {
    const c = this.ctx;
    if (!c) return;
    const t0 = c.currentTime + 0.01;
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.value = (1100 + near * 900) * (behind ? 0.6 : 1);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.07);
    let out = g;
    if (c.createStereoPanner) {
      const p = c.createStereoPanner();
      p.pan.value = pan;
      g.connect(p);
      out = p;
    }
    o.connect(g);
    out.connect(c.destination);
    o.start(t0);
    o.stop(t0 + 0.08);
  }

  chime() {
    const c = this.ctx;
    if (!c) return;
    [[880, 0], [1320, 0.16]].forEach(([f, dt]) => {
      const t0 = c.currentTime + 0.02 + dt;
      const o = c.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
      o.connect(g).connect(c.destination);
      o.start(t0);
      o.stop(t0 + 0.5);
    });
  }
}
