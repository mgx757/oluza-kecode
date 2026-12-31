/**
 * شخصية بوت SeeWork مرسومة على canvas: كرة زجاجية غامقة داخلها ضوء بلون الثيم، وعينين تتابع المستخدم،
 * ونقطة الشعار الخضراء تدور حولها. الحركة كلها هنا، والمكان والسحب في AssistantBot.tsx.
 */
export type Mood = "idle" | "listen" | "think" | "work" | "happy" | "alert" | "error" | "sleep";
export const MOODS: readonly Mood[] = ["idle", "listen", "think", "work", "happy", "alert", "error", "sleep"];

type Rgb = [number, number, number];
interface Spark { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: Rgb; kind: "dot" | "ring" | "z" }

/** نقطة شعار SeeWork */
const BRAND: Rgb = [46, 230, 200];
const TAU = Math.PI * 2;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const mixRgb = (a: Rgb, b: Rgb, k: number): Rgb => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
const css = (c: Rgb, a = 1) => `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0} / ${a})`;
/** اقتراب ناعم ما يتأثر بسرعة الشاشة */
const ease = (dt: number, speed: number) => 1 - Math.exp(-dt * speed);

/** قيم كل حالة؛ الانتقال بينها تدريجي */
interface Pose { glow: number; swirl: number; wobble: number; open: number; wide: number; orbit: number; ring: number; smile: number }
const POSES: Record<Mood, Pose> = {
  idle: { glow: 0.5, swirl: 0.5, wobble: 0.022, open: 1, wide: 1, orbit: 0.7, ring: 0, smile: 0 },
  listen: { glow: 0.75, swirl: 0.8, wobble: 0.034, open: 1.18, wide: 1.08, orbit: 0.9, ring: 0, smile: 0 },
  think: { glow: 0.7, swirl: 2.4, wobble: 0.05, open: 0.72, wide: 1, orbit: 2.2, ring: 0, smile: 0 },
  work: { glow: 0.85, swirl: 1.7, wobble: 0.03, open: 0.62, wide: 1.12, orbit: 3, ring: 1, smile: 0 },
  happy: { glow: 1, swirl: 1.1, wobble: 0.045, open: 1, wide: 1.1, orbit: 1.8, ring: 0, smile: 1 },
  alert: { glow: 0.95, swirl: 1, wobble: 0.03, open: 1.3, wide: 1.1, orbit: 1.2, ring: 0, smile: 0 },
  error: { glow: 0.7, swirl: 0.4, wobble: 0.016, open: 0.5, wide: 1.05, orbit: 0.35, ring: 0, smile: 0 },
  sleep: { glow: 0.2, swirl: 0.16, wobble: 0.012, open: 0.05, wide: 1.1, orbit: 0.16, ring: 0, smile: 0 },
};

export class Orb {
  mood: Mood = "idle";
  /** وين المؤشر بالنسبة للكرة: ‎-1 لين 1 */
  look = { x: 0, y: 0 };
  /** قرب المؤشر: 0 بعيد، 1 فوقها */
  near = 0;
  /** سرعة الكرة نفسها (سحب ورمي): تتمطط باتجاهها */
  velocity = { x: 0, y: 0 };
  /** بدون حركة زايدة (prefers-reduced-motion) */
  still = false;

  private readonly ctx: CanvasRenderingContext2D;
  private pose: Pose = { ...POSES.idle };
  private accent: Rgb = [217, 119, 87];
  private tint: Rgb = [217, 119, 87];
  private colors: Partial<Record<Mood, Rgb>> = {};
  private gaze = { x: 0, y: 0 };
  private stretch = { x: 0, y: 0 };
  private phase = 0;
  private spin = 0;
  private blinkAt = 1.5;
  private blink = 0;
  private pop = 0;
  private popSpeed = 0;
  private dizzy = 0;
  private sleepy = 0;
  private time = 0;
  private sparks: Spark[] = [];

  constructor(private readonly canvas: HTMLCanvasElement, private readonly size: number) {
    this.ctx = canvas.getContext("2d")!;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = canvas.height = Math.round(size * dpr);
    this.ctx.scale(dpr, dpr);
    this.readColors();
  }

  get radius() {
    return this.size * 0.245;
  }

  /** ألوان الثيم المفتوح؛ تنادى من جديد لما يتغيّر */
  readColors() {
    const probe = document.createElement("i");
    probe.style.display = "none";
    (this.canvas.parentElement ?? document.body).append(probe);
    const read = (value: string): Rgb => {
      probe.style.color = value;
      const n = getComputedStyle(probe).color.match(/[\d.]+/g)?.map(Number) ?? [];
      return n.length >= 3 ? [n[0]!, n[1]!, n[2]!] : [217, 119, 87];
    };
    this.accent = read("var(--artk1-accent, var(--seework))");
    this.colors = { alert: read("var(--signal)"), error: read("var(--danger)"), happy: BRAND };
    probe.remove();
  }

  /** نطّة: ضغطة أو هبوط بعد الرمي */
  bounce(power = 1) {
    this.popSpeed += 7 * power;
  }

  ripple(color = this.tint) {
    this.sparks.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 0.7, size: this.radius, color, kind: "ring" });
  }

  burst(count = 22, color?: Rgb) {
    if (this.still) return;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU;
      const speed = 40 + Math.random() * 95;
      const c = color ?? [this.accent, BRAND, [255, 255, 255] as Rgb][i % 3]!;
      this.sparks.push({ x: Math.cos(a) * this.radius * 0.9, y: Math.sin(a) * this.radius * 0.9, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed - 25, life: 0, max: 0.6 + Math.random() * 0.6, size: 1 + Math.random() * 2.2, color: c, kind: "dot" });
    }
  }

  /** ضغطات كثيرة ورا بعض: يدوخ */
  makeDizzy() {
    this.dizzy = 1.6;
  }

  tick(dt: number) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    const target = POSES[this.mood];
    const k = ease(dt, 6);
    for (const key of Object.keys(target) as (keyof Pose)[]) this.pose[key] = mix(this.pose[key], target[key], k);
    this.tint = mixRgb(this.tint, this.colors[this.mood] ?? this.accent, ease(dt, 4));
    const pace = this.still ? 0.15 : 1;
    this.phase += dt * (0.8 + this.pose.swirl) * pace;
    this.spin += dt * this.pose.orbit * 1.5 * pace;
    this.dizzy = Math.max(0, this.dizzy - dt);

    // العينين: تتابع المؤشر، وفي التفكير تطلع فوق، وفي الشغل تقرا يمين ويسار
    let gx = this.look.x, gy = this.look.y;
    if (this.mood === "think") { gx = Math.sin(this.time * 1.3) * 0.7; gy = -0.75; }
    if (this.mood === "work") { gx = Math.sin(this.time * 3.4) * 0.85; gy = 0.18; }
    if (this.mood === "sleep") { gx = 0; gy = 0.3; }
    if (this.dizzy) { gx = Math.cos(this.time * 13); gy = Math.sin(this.time * 13); }
    this.gaze.x = mix(this.gaze.x, gx, ease(dt, 11));
    this.gaze.y = mix(this.gaze.y, gy, ease(dt, 11));

    this.blinkAt -= dt;
    if (this.blinkAt < 0) {
      this.blink = 1;
      // رمشتين ورا بعض أحياناً
      this.blinkAt = Math.random() < 0.22 ? 0.24 : 2.2 + Math.random() * 3.6;
    }
    this.blink = Math.max(0, this.blink - dt * 7);

    // نابض النطّة، والتمطط مع السرعة
    this.popSpeed += (-190 * this.pop - 11 * this.popSpeed) * dt;
    this.pop += this.popSpeed * dt;
    this.stretch.x = mix(this.stretch.x, Math.max(-1, Math.min(1, this.velocity.x / 1500)), ease(dt, 14));
    this.stretch.y = mix(this.stretch.y, Math.max(-1, Math.min(1, this.velocity.y / 1500)), ease(dt, 14));

    if (this.mood === "sleep" && !this.still) {
      this.sleepy -= dt;
      if (this.sleepy < 0) {
        this.sleepy = 1.5;
        this.sparks.push({ x: this.radius * 0.5, y: -this.radius * 0.8, vx: 9, vy: -17, life: 0, max: 2.2, size: 9, color: this.accent, kind: "z" });
      }
    }
    if (this.mood === "alert" && Math.floor(this.time / 1.1) !== Math.floor((this.time - dt) / 1.1)) this.ripple();
    for (const s of this.sparks) {
      s.life += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      if (s.kind === "dot") { s.vx *= 1 - 2.2 * dt; s.vy = s.vy * (1 - 2.2 * dt) + 60 * dt; }
    }
    this.sparks = this.sparks.filter((s) => s.life < s.max);
    this.draw();
  }

  private draw() {
    const { ctx, size, pose, tint } = this;
    const R = this.radius;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);

    // هالة
    const glow = pose.glow + this.near * 0.25;
    const halo = ctx.createRadialGradient(0, 0, R * 0.6, 0, 0, R * 2.05);
    halo.addColorStop(0, css(tint, 0.42 * glow));
    halo.addColorStop(0.5, css(tint, 0.13 * glow));
    halo.addColorStop(1, css(tint, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(-size / 2, -size / 2, size, size);

    this.drawOrbit(false);
    ctx.save();
    // يميل للمؤشر لما يقرب، ويتمطط باتجاه حركته
    ctx.translate(this.gaze.x * R * 0.07 * (0.4 + this.near), this.gaze.y * R * 0.07 * (0.4 + this.near));
    const speed = Math.hypot(this.stretch.x, this.stretch.y);
    if (speed > 0.01) {
      const a = Math.atan2(this.stretch.y, this.stretch.x);
      ctx.rotate(a);
      ctx.scale(1 + speed * 0.34, 1 - speed * 0.24);
      ctx.rotate(-a);
    }
    const breath = this.still ? 0 : Math.sin(this.time * (this.mood === "sleep" ? 1.1 : 1.9)) * (this.mood === "sleep" ? 0.035 : 0.016);
    ctx.scale(1 + this.pop * 0.24 + breath + this.near * 0.03, 1 - this.pop * 0.24 - breath * 0.6 + this.near * 0.03);
    this.drawBody(R);
    this.drawEyes(R);
    ctx.restore();
    this.drawOrbit(true);
    if (pose.ring > 0.02) this.drawRing(R, pose.ring);
    this.drawSparks();
    ctx.restore();
  }

  private bodyPath(R: number) {
    const { ctx, phase, pose } = this;
    const amp = this.still ? 0 : pose.wobble + this.near * 0.012;
    ctx.beginPath();
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * TAU;
      const r = R * (1 + amp * (Math.sin(a * 3 + phase * 1.3) + 0.7 * Math.sin(a * 2 - phase * 1.7) + 0.4 * Math.sin(a * 5 + phase * 0.9)));
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
  }

  private drawBody(R: number) {
    const { ctx, phase, tint, pose, accent } = this;
    this.bodyPath(R);
    const base = ctx.createRadialGradient(-R * 0.35, -R * 0.45, R * 0.1, 0, 0, R * 1.15);
    base.addColorStop(0, css(mixRgb([46, 43, 41], tint, 0.2)));
    base.addColorStop(0.55, "rgb(20 19 18)");
    base.addColorStop(1, "rgb(8 8 8)");
    ctx.fillStyle = base;
    ctx.fill();

    ctx.save();
    ctx.clip();
    // الضوء الداخلي: ثلاث سحب تدور حول بعض
    ctx.globalCompositeOperation = "screen";
    const lights: [Rgb, number, number, number][] = [
      [tint, 0.95, 0.62, 0],
      [this.mood === "error" ? accent : BRAND, 0.5, 0.5, 2.2],
      [mixRgb(tint, [255, 255, 255], 0.35), 0.4, 0.38, 4.1],
    ];
    for (const [color, alpha, reach, offset] of lights) {
      const a = phase * 0.9 + offset;
      const x = Math.cos(a) * R * reach, y = Math.sin(a * 1.25) * R * reach * 0.6 + R * 0.42;
      const g = ctx.createRadialGradient(x, y, 0, x, y, R * 0.95);
      g.addColorStop(0, css(color, alpha * (0.3 + pose.glow * 0.7)));
      g.addColorStop(1, css(color, 0));
      ctx.fillStyle = g;
      ctx.fillRect(-R * 1.4, -R * 1.4, R * 2.8, R * 2.8);
    }
    // لمعة الزجاج
    ctx.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.translate(-R * 0.1, -R * 0.74);
    ctx.scale(1, 0.42);
    const shine = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.72);
    shine.addColorStop(0, "rgb(255 255 255 / .42)");
    shine.addColorStop(0.55, "rgb(255 255 255 / .16)");
    shine.addColorStop(1, "rgb(255 255 255 / 0)");
    ctx.fillStyle = shine;
    ctx.fillRect(-R, -R * 2, R * 2, R * 4);
    ctx.restore();
    ctx.restore();

    // حافة مضيئة
    const rim = ctx.createLinearGradient(-R, -R, R, R);
    rim.addColorStop(0, "rgb(255 255 255 / .5)");
    rim.addColorStop(0.45, css(tint, 0.15));
    rim.addColorStop(1, css(tint, 0.9));
    ctx.strokeStyle = rim;
    ctx.lineWidth = Math.max(1, R * 0.035);
    this.bodyPath(R * 0.985);
    ctx.stroke();
  }

  private drawEyes(R: number) {
    const { ctx, pose, gaze } = this;
    const open = Math.max(0.05, pose.open * (1 - this.blink) + this.near * 0.08);
    const cx = gaze.x * R * 0.24, cy = gaze.y * R * 0.2 - R * 0.05;
    ctx.save();
    ctx.shadowColor = "rgb(255 255 255 / .85)";
    ctx.shadowBlur = R * 0.22;
    ctx.fillStyle = ctx.strokeStyle = "rgb(255 253 248)";
    ctx.lineCap = "round";
    ctx.lineWidth = R * 0.13;
    for (const side of [-1, 1]) {
      // العين الأبعد أصغر شوي: الوجه يلف مع النظرة
      const depth = 1 + side * gaze.x * 0.13;
      const x = cx + side * R * 0.32 * (1 - Math.abs(gaze.x) * 0.1);
      const w = R * 0.21 * pose.wide * depth;
      ctx.save();
      ctx.translate(x, cy);
      if (pose.smile > 0.5 && this.blink < 0.4) {
        ctx.beginPath();
        ctx.arc(0, R * 0.09, w * 1.02, Math.PI * 1.12, Math.PI * 1.88);
        ctx.stroke();
      } else if (this.mood === "sleep" && pose.open < 0.25) {
        ctx.beginPath();
        ctx.arc(0, -R * 0.08, w * 0.95, Math.PI * 0.16, Math.PI * 0.84);
        ctx.stroke();
      } else {
        if (this.mood === "error") ctx.rotate(side * 0.24);
        const h = R * 0.54 * open * depth;
        const lift = this.mood === "think" && side > 0 ? 1.18 : 1;
        ctx.beginPath();
        ctx.roundRect(-w / 2, (-h * lift) / 2, w, Math.max(R * 0.07, h * lift), w / 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** مدار مائل: النص الخلفي ينرسم قبل الجسم، والأمامي بعده. الأولى نقطة الشعار ومعها ذيل */
  private drawOrbit(front: boolean) {
    const { ctx, spin, pose } = this;
    const R = this.radius;
    const dots = 5;
    for (let i = 0; i < dots; i++) {
      const lead = i === 0;
      const trail = lead && !this.still ? 9 : 1;
      const base = spin + (i / dots) * TAU;
      const rx = R * (lead ? 1.5 : 1.32 + i * 0.05), ry = R * (0.4 + i * 0.045), tilt = lead ? -0.42 : 0.3 + i * 0.16;
      for (let n = trail - 1; n >= 0; n--) {
        const a = (lead ? 1 : -0.7) * base - n * 0.075;
        if (Math.sin(a) > 0 !== front) continue;
        const ex = Math.cos(a) * rx, ey = Math.sin(a) * ry;
        const x = ex * Math.cos(tilt) - ey * Math.sin(tilt), y = ex * Math.sin(tilt) + ey * Math.cos(tilt);
        const depth = 0.72 + 0.28 * Math.sin(a);
        const fade = (1 - n / trail) * (this.mood === "sleep" ? 0.35 : 1);
        ctx.fillStyle = css(lead ? BRAND : mixRgb(this.tint, [255, 255, 255], 0.35), (lead ? 0.95 : 0.5 + pose.glow * 0.3) * fade * depth);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.4, (lead ? R * 0.105 : R * 0.035) * depth * (lead ? 1 - n / trail / 1.4 : 1)), 0, TAU);
        ctx.fill();
      }
    }
  }

  /** شغّال: قوسين يلفون حوله */
  private drawRing(R: number, alpha: number) {
    const { ctx, tint } = this;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineWidth = R * 0.06;
    const a = this.time * 3.1;
    for (const [r, from, len, color] of [[1.24, a, 1.7, tint], [1.36, -a * 0.8, 1.05, BRAND]] as [number, number, number, Rgb][]) {
      ctx.strokeStyle = css(color, 0.9 * alpha);
      ctx.beginPath();
      ctx.arc(0, 0, R * r, from, from + len);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawSparks() {
    const { ctx } = this;
    for (const s of this.sparks) {
      const k = s.life / s.max;
      if (s.kind === "ring") {
        ctx.strokeStyle = css(s.color, 0.6 * (1 - k));
        ctx.lineWidth = 2.2 * (1 - k) + 0.3;
        ctx.beginPath();
        ctx.arc(0, 0, s.size * (1 + k * 0.95), 0, TAU);
        ctx.stroke();
      } else if (s.kind === "z") {
        ctx.fillStyle = css(mixRgb(s.color, [255, 255, 255], 0.45), Math.sin(Math.min(1, k) * Math.PI) * 0.9);
        ctx.font = `700 ${s.size + k * 6}px "SeeWork Text", sans-serif`;
        ctx.fillText("z", s.x + Math.sin(k * 7) * 4, s.y);
      } else {
        ctx.fillStyle = css(s.color, 1 - k);
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * (1 - k * 0.6), 0, TAU);
        ctx.fill();
      }
    }
  }
}
