/**
 * What moves is moved by a force that can be seen (CompileOptions.magnet). Molecules are magnet blocks in
 * water: like charges throw each other off, unlike ones draw each other, and a force seldom goes through the
 * middle of a thing, so it turns as it goes. Nothing is at full speed from one frame to the next, nothing
 * stops dead, and nothing slides without turning. Only plausible, not real mechanics: the laws are those of
 * bodies with a weight in something that drags, the numbers are chosen for how it looks (docs/plan/depiction.md 2.20).
 */
import { clamp, lerp, type Vec } from '../util/math';

/** How long (s) a push lasts: two that repel each other are soon too far apart for it to matter. */
export const PUSH = 0.055;

/**
 * How far something has come `s` seconds after a push, as a part of the way it goes in the end: the push gathers
 * it up over about `rise` seconds, and what it goes through stops it (its speed falls to a third every `tau` seconds).
 */
export function carried(s: number, tau: number, rise = PUSH): number {
  if (s <= 0) return 0;
  const t = Math.abs(tau - rise) < 1e-3 ? rise + 1e-3 : tau;
  return 1 - (t * Math.exp(-s / t) - rise * Math.exp(-s / rise)) / (t - rise);
}

/** How long a body that is thrown `way` px keeps going, if it has `secs` seconds for it. */
export const slowing = (way: number, secs: number): number => clamp(way / 430, 0.16, Math.max(0.16, secs * 0.4));

/** Thrown off, over `secs` seconds: the fraction of its way after the fraction u of them. */
export function thrown(way: number, secs: number): (u: number) => number {
  const tau = slowing(way, secs), all = carried(secs, tau);
  return (u) => carried(clamp(u, 0, 1) * secs, tau) / all;
}

/** How far a body has gone and turned at a moment. */
export interface Pose extends Vec {
  a: number;
}

/** The part (s) at the end of a journey in which what is left of its speed dies away. */
const REST = 0.4;
/** Things turn on in the water a little longer than they go on. */
const SPIN = 1.25;

/**
 * Knocked along a path by what bumps into it. Each corner of the path is where it is hit next; it still has what is left
 * of its speed and its spin from before, so that its way bends there and does not break. `at`: when it is hit (s; the
 * last: when it is to be at the end of the path). `tau`: how soon what it goes through stops it, after each blow (air: hardly).
 * `turn`: how far it has turned by the end; each blow turns it too, now this way, now that (`spins`, one for each:
 * radians it would turn by if nothing else hit it).
 */
export function buffeted(path: Vec[], at: number[], tau: number[], turn: number, spins: number[]): (s: number) => Pose {
  const n = path.length - 1;
  const kicks: { s: number; x: number; y: number; a: number; tau: number }[] = [];
  const free = (s: number): Pose => {
    const p = { x: path[0].x, y: path[0].y, a: 0 };
    for (const k of kicks) {
      if (k.s >= s) break;
      const c = carried(s - k.s, k.tau);
      p.x += k.x * c;
      p.y += k.y * c;
      p.a += k.a * carried(s - k.s, SPIN * k.tau);
    }
    return p;
  };
  for (let i = 0; i < n; i++) {
    // Where it would be by the next one, left alone: the blow does the rest.
    const there = free(at[i + 1]), c = carried(at[i + 1] - at[i], tau[i]);
    kicks.push({ s: at[i], x: (path[i + 1].x - there.x) / c, y: (path[i + 1].y - there.y) / c, a: spins[i] ?? 0, tau: tau[i] });
  }
  // (What the spins leave over of the turn it is to make is shared out among them.)
  const share = kicks.map((k) => carried(at[n] - k.s, SPIN * k.tau)), sum = share.reduce((m, x) => m + x, 0) || 1;
  const over = turn - kicks.reduce((m, k, i) => m + k.a * share[i], 0);
  for (const k of kicks) k.a += over / sum;
  // It comes to rest, and does not stop dead.
  const rest = Math.min(REST, (at[n] - at[n - 1]) / 2), from = at[n] - rest;
  const p0 = free(from), p1 = { ...path[n], a: turn }, h = 1e-3, near = free(from + h);
  return (s) => {
    if (s <= from) return free(s);
    const u = clamp((s - from) / rest, 0, 1), c = u * u * (3 - 2 * u), go = u * (1 - u) * (1 - u) * (rest / h);
    const by = (a: number, b: number, v: number) => a + (b - a) * c + (v - a) * go;
    return { x: by(p0.x, p1.x, near.x), y: by(p0.y, p1.y, near.y), a: by(p0.a, p1.a, near.a) };
  };
}

/**
 * Drawn into a way, through it, and out into the open, where what is there slows it down, without a stop anywhere:
 * how far (px) it has come after `s` seconds. `into`: how far it is to the way and how long it takes to get there (from rest);
 * `on`: how far it goes from there until it rests, and how long that takes. `drawn`: it goes to what draws it there: slowed at first, then faster
 * and faster until it strikes that.
 */
export function passing(into: { way: number; secs: number }, on: { way: number; secs: number }, drawn = false): (s: number) => number {
  const P = 2.3, mean = on.way / Math.max(1e-6, on.secs);
  let v = (P * into.way) / Math.max(1e-6, into.secs);
  // (No faster at the way than the rest of its way asks for.)
  const p = v > 2.6 * mean ? Math.max(1.4, (2.6 * mean * into.secs) / Math.max(1e-6, into.way)) : P;
  v = (p * into.way) / Math.max(1e-6, into.secs);
  // From there on: what it has, dying away, and what it is given besides (by those behind it, or by what draws it on).
  if (drawn) {
    const own = Math.min(0.62 * mean, v / 2.2), b = v / Math.max(1e-6, own) - 1, pull = mean - own, T = on.secs * 0.96;
    return (s) => {
      if (s <= 0) return 0;
      if (s < into.secs) return into.way * Math.pow(s / into.secs, p);
      const u = clamp((s - into.secs) / T, 0, 1);
      return into.way + (on.way / mean) * ((v / (b + 1)) * (1 - Math.pow(1 - u, b + 1)) + pull * Math.pow(u, 2.7));
    };
  }
  const a = Math.max(1.2, v / Math.max(1e-6, mean) - 1), more = 12 * Math.max(0, mean - v / (a + 1));
  return (s) => {
    if (s <= 0) return 0;
    if (s < into.secs) return into.way * Math.pow(s / into.secs, p);
    const u = clamp((s - into.secs) / on.secs, 0, 1);
    return into.way + on.secs * ((v / (a + 1)) * (1 - Math.pow(1 - u, a + 1)) + more * (u * u / 2 - (2 * u ** 3) / 3 + u ** 4 / 4));
  };
}

/**
 * Thrown off by a push that is soon over, and drawn back by what goes on drawing it (unlike charges): how far out it is, as a part of the
 * furthest, `s` seconds after. Out quickly, slower, and back faster and faster until it strikes; there it trembles once.
 */
export function returned(s: number): number {
  const OUT = 0.26, HOME = 0.72, JOLT = 0.2;
  if (s <= 0 || s >= HOME + JOLT) return 0;
  if (s < OUT) { const u = s / OUT; return u * (2 - u) * Math.min(1, 0.4 + (0.6 * s) / PUSH); }
  if (s < HOME) return 1 - Math.pow((s - OUT) / (HOME - OUT), 2.1);
  const u = (s - HOME) / JOLT;
  return 0.42 * u * (1 - u);
}

/** The part of a meeting's time after which the two touch. */
export const TOUCH = 0.8;
/** How near two that attract each other are where they touch, as a part of how far they come to it. */
const NEAR = 0.33;

/**
 * Two that attract each other, over `secs` seconds; `way`: how far they have to come to each other (px).
 *  - `come`: the fraction of it after the fraction u of the time. They start from rest (late, if it is only a short way), and the pull grows as the inverse square
 *    of the distance: little at first, then faster and faster. They strike (at TOUCH), spring back a little, are drawn together
 *    again, and hold.
 *  - `face`: how far they have turned to each other, of the turn they have to make: as the needle of a compass turns to a magnet.
 *    It swings past, comes back, and swings the quicker and the less the nearer the magnet is.
 */
export function attracted(way: number, secs: number): { come: (u: number) => number; face: (u: number) => number } {
  const key = `${Math.round(way / 4)} ${Math.round(secs * 20)}`;
  const known = meetings.get(key);
  if (known) return known;
  const N = 480, dt = secs / N, touch = TOUCH * secs, W = Math.max(6, way);
  // (With only a short way to go they hold against the pull until then, and do not creep.)
  const holds = Math.max(0, touch - (0.5 + W / 85));
  const TAU = 0.2, BACK = 0.5, FAST = 80;
  // Closes the way under a pull of the strength A (1 at the start); gives when it touches, and the fraction closed at each moment.
  const fall = (A: number, all: boolean): { hit: number; f: number[] } => {
    const f = [0], sub = 4, h = dt / sub;
    let d = W, v = 0, hit = Infinity;
    for (let i = 1; i <= N * sub; i++) {
      if (i * h <= holds) {
        if (all && i % sub === 0) f.push(0);
        continue;
      }
      const near = Math.max(0, d) / W + NEAR;
      // (The faster it goes the more the water holds it back: from far off it does not come like a shot.)
      v += (-A * ((1 + NEAR) / near) ** 2 - (v / TAU) * (1 + Math.abs(v) / FAST)) * h;
      d += v * h;
      if (d <= 0 && v < 0) {
        if (hit === Infinity) {
          hit = i * h;
          if (!all) break;
        }
        // (A blow that is hardly one does not throw it back any more.)
        v = -v > 26 ? Math.min(210, -v * BACK) : 0;
        d = 0;
      }
      if (all && i % sub === 0) f.push(1 - d / W);
    }
    return { hit, f };
  };
  let lo = 0, hi = 4e6;
  for (let i = 0; i < 44; i++) {
    const A = (lo + hi) / 2;
    if (fall(A, false).hit > touch) lo = A;
    else hi = A;
  }
  const f = fall(hi, true).f;
  const k = [0];
  let off = 1, w = 0;
  for (let i = 1; i <= N; i++) {
    const near = Math.max(0, 1 - f[i]) + NEAR, held = i * dt > touch;
    const beat = ((held ? 7 : 4.6) / touch) * ((1 + NEAR) / near);
    w += (-beat * beat * off - 2 * (held ? 0.5 : 0.36) * beat * w) * dt;
    off += w * dt;
    k.push(1 - off);
  }
  // It is where it is to be, and still, when the time is over.
  const still = (list: number[]) => list.map((x, i) => 1 + (x - 1) * clamp((N - i) / (0.06 * N), 0, 1));
  const read = (list: number[]) => (u: number): number => {
    const x = clamp(u, 0, 1) * N, i = Math.min(N - 1, Math.floor(x));
    return lerp(list[i], list[i + 1], x - i);
  };
  const got = { come: read(still(f)), face: read(still(k)) };
  meetings.set(key, got);
  return got;
}
/** Something that is drawn to a place at what draws it: its discs about its middle, the way there, how far it has to turn, from when to when (s), and which way (radians) its place is from what draws it. */
export interface Drawn {
  off: Vec[];
  r: number[];
  path: Vec[];
  turn: number;
  from: number;
  to: number;
  side: number;
}

/**
 * Several that are drawn to the same thing at once (water to an ion): each is pulled to its place, the harder the nearer it is,
 * and none goes through another, nor through what stands or passes there: they push each other aside, and what draws them pushes
 * them on if it comes their way. Alike as they are, two take each other's places if that is nearer for them. `shift`: how far what draws
 * them is from where it will be in the end (`core`, if it is a single atom: each turns the same side to it wherever it is).
 * Gives the poses, `rate` a second, and whose place each has in the end.
 */
export function gathered(input: Drawn[], shift: (s: number) => Vec, things: { r: number; read: (s: number) => Vec; still?: boolean }[], secs: number, core: Vec | null, swaps = true, side = 0, rate = 60): { poses: Pose[][]; place: number[]; ends: { at: Pose; side: number }[]; mess: number; amiss: number[] } {
  const all = input.map((b) => ({ ...b })), place = input.map((_, i) => i);
  const round = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const SUB = 4, dt = 1 / (rate * SUB), n = Math.max(1, Math.round(secs * rate)), TAU = 0.2, K2 = 18 * 18;
  const now = all.map((b) => ({ x: b.path[0].x, y: b.path[0].y, a: 0, vx: 0, vy: 0, w: 0, f: 0, with: 0, nx: 0, ny: 0, side: 0, was: b.path[0], since: 0 }));
  const long = (b: Drawn) => b.path.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - b.path[i].x, p.y - b.path[i].y), 0);
  const len = all.map(long);
  const on = (b: Drawn, l: number): Vec => {
    let left = l;
    for (let i = 1; i < b.path.length; i++) {
      const [p, q] = [b.path[i - 1], b.path[i]], d = Math.hypot(q.x - p.x, q.y - p.y);
      if (left <= d || i === b.path.length - 1) { const u = d < 1e-6 ? 1 : clamp(left / d, 0, 1); return { x: lerp(p.x, q.x, u), y: lerp(p.y, q.y, u) }; }
      left -= d;
    }
    return b.path[0];
  };
  const spot = (p: Pose, o: Vec): Vec => { const c = Math.cos(p.a), s = Math.sin(p.a); return { x: p.x + o.x * c - o.y * s, y: p.y + o.x * s + o.y * c }; };
  const last = all.map((b): Pose => ({ ...b.path[b.path.length - 1], a: b.turn }));
  const end = things.map((t) => t.read(secs)), start = things.map((t) => t.read(0));
  // (No farther apart than they are at the start, or will be in the end.)
  const apart = (sum: number, p0: Vec, q0: Vec, p1: Vec, q1: Vec) => Math.min(sum, Math.hypot(p0.x - q0.x, p0.y - q0.y), Math.hypot(p1.x - q1.x, p1.y - q1.y) - 0.3);
  const fixed = all.map((b, g) => b.off.map((o, i) => things.map((t, k) => apart(b.r[i] + t.r + 2, spot(now[g], o), start[k], spot(last[g], o), end[k]))));
  const mutual = new Map<string, number>();
  all.forEach((b, g) => all.forEach((c, h) => { if (h > g) b.off.forEach((o, i) => c.off.forEach((q, j) => mutual.set(`${g} ${i} ${h} ${j}`, apart(b.r[i] + c.r[j] + 1.5, spot(now[g], o), spot(now[h], q), spot(last[g], o), spot(last[h], q))))); }));
  const push = (g: number, p: Vec, nx: number, ny: number, by: number) => {
    const b = now[g], arm = (p.x - b.x) * ny - (p.y - b.y) * nx, give = 1 / (1 + (arm * arm) / K2);
    b.x += nx * by * give;
    b.y += ny * by * give;
    b.a += (arm / K2) * by * give;
    b.nx += nx * by;
    b.ny += ny * by;
    // (It takes on some of the speed with which it is pushed.)
    const v = Math.min(by / dt, 160) * 0.12;
    b.vx += nx * v;
    b.vy += ny * v;
    b.w += (arm / K2) * v;
  };
  let mess = 0;
  // How far each still is from its place when it is to be there, and how much it lies over the rest.
  const amiss = all.map(() => 0);
  // (What stands still is read once.)
  const at = things.map((t) => t.read(0)), moving = things.map((_, k) => k).filter((k) => !things[k].still);
  const wide = all.map((b) => Math.max(...b.off.map((o, i) => Math.hypot(o.x, o.y) + b.r[i])) + 2);
  const out = all.map((b) => [{ x: b.path[0].x, y: b.path[0].y, a: 0 }] as Pose[]);
  // Two take each other's places: the ways of both begin again from where they are.
  const swap = (s: number, by: Vec) => {
    for (let g = 0; g < all.length; g++) for (let h = g + 1; h < all.length; h++) {
      if (Math.min(all[g].to, all[h].to) - s < 0.5 || Math.max(all[g].from, all[h].from) > s) continue;
      const [p, q] = [all[g].path[all[g].path.length - 1], all[h].path[all[h].path.length - 1]];
      const d = (k: number, e: Vec) => (now[k].x - by.x - e.x) ** 2 + (now[k].y - by.y - e.y) ** 2;
      if (d(g, q) + d(h, p) > 0.8 * (d(g, p) + d(h, q)) - 60) continue;
      const [sg, sh] = [all[g].side, all[h].side];
      const to = (k: number, e: Vec, side: number) => {
        const turn = all[k].turn + round(side - all[k].side);
        all[k] = { ...all[k], path: [{ x: now[k].x - by.x, y: now[k].y - by.y }, e], turn: now[k].a + round(turn - now[k].a), side };
        Object.assign(now[k], { f: 0, with: 1 });
        len[k] = long(all[k]);
        last[k] = { ...e, a: all[k].turn };
      };
      to(g, q, sh);
      to(h, p, sg);
      [place[g], place[h]] = [place[h], place[g]];
    }
  };
  for (let i = 1; i <= n * SUB; i++) {
    const s = i * dt, by = shift(s);
    for (const k of moving) at[k] = things[k].read(s);
    if (swaps && i % (SUB * 6) === 0) swap(s, by);
    all.forEach((b, g) => {
      const me = now[g], u = clamp((s - b.from) / Math.max(1e-6, b.to - b.from), 0, 1);
      if (u > 0) {
        const near = Math.max(me.with, clamp(me.f / Math.max(1, len[g]), 0, 1)), goal = on(b, me.f + 34);
        const dx = goal.x + by.x * near - me.x, dy = goal.y + by.y * near - me.y, d = Math.hypot(dx, dy) || 1;
        // (The pull comes on; the nearer the stronger, so that it goes faster and faster until it is there; and strong enough for the way that is left.)
        const T = Math.max(0.3, b.to - 0.32 - b.from), v = clamp((s - b.from) / T, 0.14, 0.97), gain = (1.9 * Math.pow(v, 0.9) * (1 - v)) / (1 - Math.pow(v, 1.9));
        const speed = clamp(((len[g] - me.f) / Math.max(0.1, T * (1 - v))) * gain, 24, 360);
        const pull = (speed / TAU) * Math.min(1, d / 13) * clamp((s - b.from) / 0.2, 0, 1);
        // (What stands in its way it goes round, along it, on the side on which it began to.)
        const n = Math.hypot(me.nx, me.ny);
        let hx = dx / d, hy = dy / d;
        if (n > 0.02 && hx * me.nx + hy * me.ny < 0 && Math.hypot(b.path[b.path.length - 1].x + by.x - me.x, b.path[b.path.length - 1].y + by.y - me.y) > 16) {
          const tx = -me.ny / n, ty = me.nx / n;
          if (!me.side) me.side = side || (tx * hx + ty * hy < 0 ? -1 : 1);
          // (No way through on that side: the other one.)
          if (s - me.since > 0.35) {
            if (Math.hypot(me.x - me.was.x, me.y - me.was.y) < 12) me.side = -me.side;
            me.was = { x: me.x, y: me.y };
            me.since = s;
          }
          [hx, hy] = [0.2 * hx + tx * me.side, 0.2 * hy + ty * me.side];
        } else if (n < 0.002) me.side = 0;
        me.nx *= 0.97;
        me.ny *= 0.97;
        me.vx += hx * pull * dt;
        me.vy += hy * pull * dt;
        // (Which way it is to face, seen from where it is now.)
        const cx = core ? me.x - core.x - by.x : 0, cy = core ? me.y - core.y - by.y : 0, close = core ? clamp((130 - Math.hypot(cx, cy)) / 60, 0, 1) : 0;
        const face = b.turn + (close ? close * round(Math.atan2(cy, cx) - b.side) : 0);
        me.w += (10 + 60 * Math.max(u, near, close)) * clamp(face - me.a, -1.2, 1.2) * dt * clamp((s - b.from) / 0.25, 0, 1);
        const here = on(b, me.f);
        // (Pushed off its way: on from the place on it that is nearest now.)
        if (Math.hypot(here.x + by.x * near - me.x, here.y + by.y * near - me.y) > 30) {
          let f = me.f, least = Infinity;
          for (let l = me.f; l <= len[g]; l += 6) { const p = on(b, l), q = Math.hypot(p.x + by.x * near - me.x, p.y + by.y * near - me.y); if (q < least - 1) [f, least] = [l, q]; }
          me.f = f;
        }
        while (me.f < len[g] && Math.hypot(on(b, me.f + 3).x + by.x * near - me.x, on(b, me.f + 3).y + by.y * near - me.y) <= Math.hypot(here.x + by.x * near - me.x, here.y + by.y * near - me.y) + 3 && Math.hypot(on(b, me.f).x + by.x * near - me.x, on(b, me.f).y + by.y * near - me.y) < 26) me.f += 3;
      }
      // (There, it is held.)
      const e = b.path[b.path.length - 1], slow = Math.exp(-dt / (Math.hypot(e.x + by.x - me.x, e.y + by.y - me.y) < 12 ? 0.06 : TAU));
      me.vx *= slow;
      me.vy *= slow;
      me.w *= Math.exp(-dt / 0.16);
      me.x += me.vx * dt;
      me.y += me.vy * dt;
      me.a += me.w * dt;
    });
    for (let pass = 0; pass < 2; pass++) {
      all.forEach((b, g) => {
        const close = at.map((_, k) => k).filter((k) => Math.abs(at[k].x - now[g].x) < wide[g] + things[k].r + 8 && Math.abs(at[k].y - now[g].y) < wide[g] + things[k].r + 8);
        b.off.forEach((o, a) => close.forEach((k) => {
          const q = at[k], p = spot(now[g], o), dx = p.x - q.x, dy = p.y - q.y, need = fixed[g][a][k];
          if (Math.abs(dx) >= need || Math.abs(dy) >= need) return;
          const d = Math.hypot(dx, dy);
          if (d < need && d > 1e-6) push(g, p, dx / d, dy / d, Math.min(need - d, 2.2));
        }));
      });
      for (let g = 0; g < all.length; g++) for (let h = g + 1; h < all.length; h++) {
        if (Math.hypot(now[g].x - now[h].x, now[g].y - now[h].y) > 100) continue;
        all[g].off.forEach((o, a) => all[h].off.forEach((q, c) => {
          const p = spot(now[g], o), r = spot(now[h], q), d = Math.hypot(p.x - r.x, p.y - r.y), need = mutual.get(`${g} ${a} ${h} ${c}`)!;
          if (d >= need || d < 1e-6) return;
          const nx = (p.x - r.x) / d, ny = (p.y - r.y) / d, half = Math.min((need - d) / 2, 1.1);
          push(g, p, nx, ny, half);
          push(h, r, -nx, -ny, half);
        }));
      }
    }
    if (i % SUB === 0) {
    all.forEach((b, g) => {
      // It is held at its place when its time is over.
      const hold = clamp((s - (b.to - 0.45)) / 0.45, 0, 1), c = hold * hold * (3 - 2 * hold), me = now[g], e = last[g];
      if (c > 0 && c < 0.55) amiss[g] = Math.max(amiss[g], Math.hypot(e.x + by.x - me.x, e.y + by.y - me.y) * (c > 0.4 ? 1 : 0));
      out[g].push({ x: lerp(me.x, e.x + by.x, c), y: lerp(me.y, e.y + by.y, c), a: lerp(me.a, e.a, c) });
    });
    // (How much lies over each other, all in all.)
    if (i % (SUB * 2) === 0) all.forEach((b, g) => {
      const p = out[g][out[g].length - 1], atoms = b.off.map((o) => spot(p, o));
      at.forEach((q, k) => {
        if (Math.abs(q.x - p.x) > wide[g] + things[k].r || Math.abs(q.y - p.y) > wide[g] + things[k].r) return;
        atoms.forEach((x, a) => { const m = Math.max(0, fixed[g][a][k] - 7 - Math.hypot(x.x - q.x, x.y - q.y)); mess += m; amiss[g] += m; });
      });
      for (let h = g + 1; h < all.length; h++) {
        const q = out[h][out[h].length - 1];
        if (Math.hypot(q.x - p.x, q.y - p.y) < 90) atoms.forEach((x, a) => all[h].off.forEach((o, c) => { const y = spot(q, o); const m = Math.max(0, mutual.get(`${g} ${a} ${h} ${c}`)! - 7 - Math.hypot(x.x - y.x, x.y - y.y)); mess += m; amiss[g] += m / 2; amiss[h] += m / 2; }));
      }
    });
    }
  }
  return { poses: out, place, ends: all.map((b, g) => ({ at: last[g], side: b.side })), mess, amiss };
}

/**
 * The electrons of a lone atom have next to no weight: how far they have swung round to what draws them, `s` seconds after it
 * has begun to. A little past it, back, and still.
 */
export function needle(s: number): number {
  return s <= 0 ? 0 : 1 - Math.exp(-2.9 * s) * (Math.cos(5 * s) + (2.9 / 5) * Math.sin(5 * s));
}
const meetings = new Map<string, { come: (u: number) => number; face: (u: number) => number }>();
