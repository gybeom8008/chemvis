/**
 * Bodies with weight (CompileOptions.weight). What people know about things in their hands, worked
 * out instead of drawn in: a thing moves because something reached it; the heavier gives less; a
 * blow off the middle turns it; what hangs on it lags and swings; what is thrown off is quick at
 * first and soon stopped by the water. Only plausible, not real mechanics: every number is chosen
 * for how it looks (docs/plan/depiction.md 2.11).
 */
import { element } from '../chem/elements';
import { clamp, lerp, type Vec } from '../util/math';
import type { Keyframe } from './timeline';

export interface Disc extends Vec {
  id: string;
  el: string;
}

/** How heavy an atom looks: by its drawn size, an H next to nothing. An O is 1. */
export function weightOf(el: string): number {
  return el === 'H' ? 0.2 : (element(el).r / element('O').r) ** 2;
}

/** Reads a track at times that only go forward, without searching it from the start each time. */
export function reader(tr: Keyframe[] | undefined, still: Vec): (t: number) => Vec {
  if (!tr?.length) return () => still;
  let i = 1;
  return (t) => {
    if (i > 1 && t < tr[i - 1].t) i = 1;
    while (i < tr.length && tr[i].t < t) i++;
    if (t <= tr[0].t) return tr[0];
    if (i >= tr.length) return tr[tr.length - 1];
    const a = tr[i - 1], b = tr[i];
    const span = b.t - a.t;
    let u = span < 1e-9 ? 1 : (t - a.t) / span;
    if (b.ease === 'snap') u = 1 - Math.pow(1 - u, 3);
    else if (b.ease) u = u * u * (3 - 2 * u);
    return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) };
  };
}

/**
 * Thrown off, in seconds: quickest at the start, slowed by the water (its speed falls to a third
 * every `tau` seconds) and then still. The farther it has to go the longer it runs, but it never
 * starts faster than about 450 px/s: a thing flung across half the stage at a blow is not believed.
 */
export function flung(way: number, secs: number): (u: number) => number {
  const tau = clamp(way / 430, 0.15, Math.max(0.15, secs * 0.45));
  const all = 1 - Math.exp(-secs / tau);
  return (u) => (1 - Math.exp((-clamp(u, 0, 1) * secs) / tau)) / all;
}

/** Something that swims: its atoms, how far each is from its middle to its edge, where each is, and from when to when it swims. */
export interface Swimmer {
  ids: string[];
  r: number[];
  read: ((t: number) => Vec)[];
  weight: number;
  from: number;
  to: number;
}

/**
 * CompileOptions.flow: electrons push electrons, and everything that swims is wrapped in them. Where the ways of two
 * swimmers run through each other, each bends round the other to its own side and comes back, the lighter one more.
 * Gives how far each is off its way as time goes by. `out`: how far (px) a place is out of bounds. `most`: how fast (px/s) it may be pushed.
 */
export function shunned(swim: Swimmer[], secs: number, out: (at: Vec, reach: number, now: Vec) => number, most = Infinity): ((t: number) => Vec)[] {
  const n = Math.max(2, Math.ceil(secs * 60)), RAMP = 0.55, GAP = most < Infinity ? 8 : 3, NEAR = most < Infinity ? -5 : 2;
  const place = swim.map((s) => s.read.map((read) => Array.from({ length: n + 1 }, (_, i) => ({ ...read(i / n) }))));
  const middle = place.map((atoms) => atoms[0].map((_, i) => ({ x: atoms.reduce((s, a) => s + a[i].x, 0) / atoms.length, y: atoms.reduce((s, a) => s + a[i].y, 0) / atoms.length })));
  const reach = swim.map((s, g) => Math.max(...place[g].map((a, j) => Math.hypot(a[0].x - middle[g][0].x, a[0].y - middle[g][0].y) + s.r[j])));
  const off = swim.map(() => Array.from({ length: n + 1 }, () => ({ x: 0, y: 0 })));
  /** How deep the two lie in each other at the moment i, with the one or the other a little further on. */
  const deep = (g: number, h: number, i: number, dg?: Vec, dh?: Vec): number => {
    const x = off[h][i].x + (dh?.x ?? 0) - off[g][i].x - (dg?.x ?? 0), y = off[h][i].y + (dh?.y ?? 0) - off[g][i].y - (dg?.y ?? 0);
    if (Math.hypot(middle[h][i].x + x - middle[g][i].x, middle[h][i].y + y - middle[g][i].y) > reach[g] + reach[h] + GAP) return -GAP;
    let into = -GAP;
    for (let a = 0; a < place[g].length; a++) for (let b = 0; b < place[h].length; b++) {
      const [p, q] = [place[g][a][i], place[h][b][i]];
      into = Math.max(into, swim[g].r[a] + swim[h].r[b] - Math.hypot(q.x + x - p.x, q.y + y - p.y));
    }
    return into;
  };
  for (let pass = 0; pass < 4; pass++) {
    let any = false;
    for (let g = 0; g < swim.length; g++) for (let h = g + 1; h < swim.length; h++) {
      if (swim[g].ids.some((id) => swim[h].ids.includes(id)) || Math.min(swim[g].weight, swim[h].weight) >= 1e9) continue;
      const first = Math.ceil(Math.max(swim[g].from, swim[h].from) * n), last = Math.floor(Math.min(swim[g].to, swim[h].to) * n);
      for (let i = first; i <= last; i++) {
        if (deep(g, h, i) < NEAR) continue;
        const i0 = i;
        while (i < last && deep(g, h, i + 1) >= NEAR) i++;
        const i1 = i, ramp = Math.min(Math.round(RAMP * 60), i0 - first, last - i1);
        // (Where one of them starts or ends up on the other there is no way round.)
        if (ramp < 8) continue;
        const rel = (k: number): Vec => ({ x: middle[h][k].x + off[h][k].x - middle[g][k].x - off[g][k].x, y: middle[h][k].y + off[h][k].y - middle[g][k].y - off[g][k].y });
        const [p, q] = [rel(i0), rel(i1)];
        const len = Math.hypot(q.x - p.x, q.y - p.y);
        const side = len > 4 ? { x: -(q.y - p.y) / len, y: (q.x - p.x) / len } : { x: p.x / (Math.hypot(p.x, p.y) || 1), y: p.y / (Math.hypot(p.x, p.y) || 1) };
        const env = (k: number): number => {
          const u = k < i0 ? (k - i0 + ramp) / ramp : k > i1 ? (i1 + ramp - k) / ramp : 1;
          return u <= 0 ? 0 : u >= 1 ? 1 : u * u * u * (u * (u * 6 - 15) + 10);
        };
        const share = swim[h].weight / (swim[g].weight + swim[h].weight);
        let best = 0, least = Infinity;
        for (let m = 4; m <= 92; m += 4) for (const by of [m, -m]) {
          let cost = 0.02 * m + 0.5 * Math.max(0, m * Math.max(share, 1 - share) - (most * ramp) / 60 / 1.875);
          for (let k = i0 - ramp; k <= i1 + ramp; k += 2) {
            const e = env(k) * by;
            const dg = { x: -side.x * e * share, y: -side.y * e * share }, dh = { x: side.x * e * (1 - share), y: side.y * e * (1 - share) };
            cost += 0.3 * Math.max(0, deep(g, h, k, dg, dh) + GAP);
            for (const [me, d] of [[g, dg], [h, dh]] as const) {
              const at = { x: middle[me][k].x + off[me][k].x, y: middle[me][k].y + off[me][k].y };
              cost += 0.3 * Math.max(0, out({ x: at.x + d.x, y: at.y + d.y }, reach[me], at));
              for (let o = 0; o < swim.length; o++) if (o !== g && o !== h && !swim[o].ids.some((id) => swim[me].ids.includes(id))) cost += 0.3 * Math.max(0, deep(me, o, k, d) + 1 - Math.max(0, deep(me, o, k) + 1));
            }
            if (cost >= least) break;
          }
          if (cost < least) [least, best] = [cost, by];
        }
        if (!best) continue;
        any = true;
        for (let k = i0 - ramp; k <= i1 + ramp; k++) {
          const e = env(k) * best;
          off[g][k].x -= side.x * e * share;
          off[g][k].y -= side.y * e * share;
          off[h][k].x += side.x * e * (1 - share);
          off[h][k].y += side.y * e * (1 - share);
        }
      }
    }
    if (!any) break;
  }
  return off.map((o) => (t) => {
    const x = clamp(t, 0, 1) * n, i = Math.min(n - 1, Math.floor(x));
    return { x: lerp(o[i].x, o[i + 1].x, x - i), y: lerp(o[i].y, o[i + 1].y, x - i) };
  });
}

/**
 * Jostled along a path by what bumps into it: at each corner of the path it is knocked on and
 * slows down again until the next knock. Gives the fraction of the way after the fraction u of the
 * time, and the moments of the knocks.
 */
export function jostled(path: Vec[]): { at: (u: number) => number; knocks: { u: number; i: number }[] } {
  const len = path.slice(1).map((p, i) => Math.hypot(p.x - path[i].x, p.y - path[i].y));
  const total = len.reduce((s, l) => s + l, 0) || 1;
  // A longer run took a harder knock: it takes longer, but not in proportion.
  const share = len.map((l) => Math.sqrt(l + 4));
  const time = share.reduce((s, l) => s + l, 0) || 1;
  const legs: { u0: number; u1: number; f0: number; f1: number }[] = [];
  let u = 0, f = 0;
  len.forEach((l, i) => {
    legs.push({ u0: u, u1: u + share[i] / time, f0: f, f1: f + l / total });
    u += share[i] / time;
    f += l / total;
  });
  const K = 2.2;
  return {
    at: (v) => {
      const w = clamp(v, 0, 1);
      const leg = legs.find((g) => w <= g.u1 + 1e-9) ?? legs[legs.length - 1];
      if (!leg) return w;
      const x = clamp((w - leg.u0) / Math.max(1e-9, leg.u1 - leg.u0), 0, 1);
      return lerp(leg.f0, leg.f1, (1 - Math.exp(-K * x)) / (1 - Math.exp(-K)));
    },
    knocks: legs.map((g, i) => ({ u: g.u0, i })),
  };
}

/** Something bumps into a body at a moment and sends it on its way: where it is hit, and which way it goes. */
export interface Knock {
  t: number;
  at: Vec;
  dir: Vec;
  /** Radius of what is hit. */
  r: number;
}

interface Body {
  ids: string[];
  off: Vec[];
  r: number[];
  reach: number;
  x: number;
  y: number;
  a: number;
  /** (The turn for which `cos` and `sin` are.) */
  at: number;
  cos: number;
  sin: number;
  vx: number;
  vy: number;
  va: number;
  px: number;
  py: number;
  pa: number;
  box: { x0: number; x1: number; y0: number; y1: number };
  path: { x: number; y: number; a: number }[];
  /** Squeezed by what is coming: where there will be room for it, and when it last looked for that. */
  room: Vec | null;
  looked: number;
  /** Where it stood when the step began, and since when it has been lying still away from there. */
  home: Vec;
  idle: number;
  back: boolean;
  /** It is on its way to bump into something: until when, and how fast. */
  run: { from: number; to: number; vx: number; vy: number } | null;
}

/**
 * The water that stands about is pushed aside by what comes through it, and by nothing else. Each
 * molecule is a body of discs: what comes nearer than their sizes pushes it away and turns it, it
 * passes the push on to its neighbours, and the water's drag stops it. It stays where it comes to
 * rest. Where a body on its way is knocked (`knocks`), the molecule nearest behind it is what
 * runs into it.
 */
export function yielded(input: {
  /** Molecules that give way: their atoms as they are at the start of the step. */
  water: Disc[][];
  /** (magnet) From which part of the step on each of them goes its own way (it is among `others` from then on), if it does. */
  until?: (number | undefined)[];
  /** (magnet) Only up to this part of the step. */
  till?: number;
  /** Everything else, with the paths it has in this step. */
  others: { disc: Disc; track?: Keyframe[]; /** Its radius as time goes by, if it is not an atom (a bubble). */ size?: (t: number) => number }[];
  secs: number;
  box: (at: Vec, reach: number) => { x0: number; x1: number; y0: number; y1: number };
  knocks: Knock[];
  /** (magnet) What is solid and no atom: nothing turns round a corner into it. */
  walls?: { x: number; y: number; w: number; h: number }[];
  /**
   * CompileOptions.magnet: the charges there are, by atom, as time goes by. Water has a + side and a − side: near a charge it turns the
   * one that is drawn to it. What is pushed aside stays where it comes to rest, only what has no charge bumps into
   * others, and nothing that only stands about darts.
   */
  charges?: Map<string, (t: number) => number>;
}): { ids: string[]; tracks: Map<string, Keyframe[]> }[] {
  const { water, others, secs } = input;
  if (!water.length || (!others.some((o) => o.track?.length) && !input.knocks.length)) return [];
  const RATE = 120;
  const n = Math.max(1, Math.ceil(secs * RATE));
  const dt = secs / n;
  const drag = Math.exp(-dt / 0.2);
  const calm = !!input.charges;
  const SOFT = calm ? 20 : 14, MOST = calm ? 3.4 : 4.4, SPUN = calm ? 3.6 : 7;
  const bodies: Body[] = water.map((atoms) => {
    const w = atoms.map((a) => weightOf(a.el));
    const W = w.reduce((s, x) => s + x, 0);
    const x = atoms.reduce((s, a, i) => s + a.x * w[i], 0) / W;
    const y = atoms.reduce((s, a, i) => s + a.y * w[i], 0) / W;
    const off = atoms.map((a) => ({ x: a.x - x, y: a.y - y }));
    const r = atoms.map((a) => element(a.el).r);
    const reach = Math.max(...off.map((o, i) => Math.hypot(o.x, o.y) + r[i]));
    const c = input.box({ x, y }, reach);
    return {
      ids: atoms.map((a) => a.id), off, r, reach,
      x, y, a: 0, vx: 0, vy: 0, va: 0, px: x, py: y, pa: 0, at: 0, cos: 1, sin: 0, run: null, room: null, looked: -1, home: { x, y }, idle: 0, back: false,
      // (Already past the edge of its box: it may stay there.)
      box: { x0: Math.min(c.x0, x), x1: Math.max(c.x1, x), y0: Math.min(c.y0, y), y1: Math.max(c.y1, y) },
      path: [{ x, y, a: 0 }],
    };
  });
  const solid = others.map((o) => ({ r: element(o.disc.el).r, read: reader(o.track, o.disc), moves: !!o.track?.length || !!o.size, size: o.size, x: o.disc.x, y: o.disc.y }));
  const until = bodies.map((_, i) => (input.until?.[i] ?? Infinity) * secs);
  const all = [...bodies];
  for (const s of solid) {
    if (s.moves) Object.assign(s, pick(s.read(0)));
    if (s.size) s.r = s.size(0);
  }
  // Which side of a molecule is + and which −, atom by atom; and what is charged as a whole.
  const pole = water.map((atoms) => {
    const H = atoms.filter((a) => a.el === 'H').length;
    return H && atoms.length === H + 1 ? atoms.map((a) => (a.el === 'H' ? 1 / H : -1)) : null;
  });
  const own = water.map((atoms) => atoms.reduce((s, a) => s + (input.charges?.get(a.id)?.(0) ?? 0), 0));
  const ions = others.flatMap((o, i) => { const q = input.charges?.get(o.disc.id); return q ? [{ q, i }] : []; });
  // The charge of the whole of what each of the others belongs to (it is drawn or pushed off as a whole).
  const whole = new Map<number, number>();
  for (const { q, i } of ions) whole.set(i, q(0));
  /** An ion that only stands by is drawn by an unlike charge that goes past it, and pushed off by a like one (px/s²). */
  const pulled = (b: Body, time: number): Vec => {
    const q0 = own[all.indexOf(b)], f = { x: 0, y: 0 };
    for (const { q, i } of ions) {
      const s = solid[i];
      if (!s.moves) continue;
      const dx = s.x - b.x, dy = s.y - b.y, d = Math.hypot(dx, dy);
      if (d > 130 || d < 1) continue;
      const by = clamp((-q0 * q(time / secs) * 2.6e5) / (d * d), -190, 190) * (1 - d / 130);
      f.x += (by * dx) / d;
      f.y += (by * dy) / d;
    }
    return f;
  };
  /** How hard, and which way round, the charges about turn a molecule. */
  const twist = (b: Body, bi: number, t: number): number => {
    const w = pole[bi];
    if (!w) return 0;
    let sum = 0;
    for (const { q, i } of ions) {
      const s = solid[i], dx = s.x - b.x, dy = s.y - b.y, d2 = dx * dx + dy * dy;
      if (d2 > 118 * 118) continue;
      const by = q(t);
      if (!by) continue;
      const c = Math.cos(b.a), n = Math.sin(b.a);
      // The way its + side points, against the way to the charge: a − draws it round, a + drives it away.
      let px = 0, py = 0;
      b.off.forEach((o, k) => { px += w[k] * (o.x * c - o.y * n); py += w[k] * (o.x * n + o.y * c); });
      sum += (-by * (px * dy - py * dx)) / ((Math.hypot(px, py) || 1) * Math.sqrt(d2)) / (1 + d2 / 4200);
    }
    return clamp(sum, -1.6, 1.6);
  };
  const spot = (b: Body, i: number): Vec => {
    if (b.a !== b.at) [b.at, b.cos, b.sin] = [b.a, Math.cos(b.a), Math.sin(b.a)];
    const o = b.off[i];
    return { x: b.x + o.x * b.cos - o.y * b.sin, y: b.y + o.x * b.sin + o.y * b.cos };
  };
  // Two that are already nearer than they would like at the start are left so (nothing has happened yet).
  const near = new Map<number, number>(), pair = (bi: number, i: number, si: number) => (bi * 64 + i) * 8192 + si;
  bodies.forEach((b, bi) => b.off.forEach((_, i) => {
    const p = spot(b, i);
    solid.forEach((s, si) => {
      if (calm && s.r <= 0) return;
      const d = Math.hypot(p.x - s.x, p.y - s.y);
      if (d < b.r[i] + s.r + SOFT) near.set(pair(bi, i, si), Math.max(d, 0));
    });
  }));
  const K2 = 18 * 18;
  const push = (b: Body, p: Vec, nx: number, ny: number, by: number): void => {
    const rx = p.x - b.x, ry = p.y - b.y;
    const arm = rx * ny - ry * nx;
    const give = 1 / (1 + (arm * arm) / K2);
    b.x += nx * by * give;
    b.y += ny * by * give;
    b.a += ((arm / K2) * by) * give;
  };
  // Where a molecule that something is closing in on can go: the nearest place that stays clear of all that is still
  // going to pass, until the step ends.
  const AHEAD = 24;
  const ahead = others.map((o) => {
    const read = reader(o.track, o.disc);
    const way = Array.from({ length: o.track?.length || o.size ? AHEAD + 1 : 1 }, (_, i) => ({ ...pick(read(i / AHEAD)), r: o.size ? o.size(i / AHEAD) : element(o.disc.el).r }));
    const [xs, ys, r] = [way.map((s) => s.x), way.map((s) => s.y), Math.max(...way.map((s) => s.r))];
    return { way, x0: Math.min(...xs) - r, x1: Math.max(...xs) + r, y0: Math.min(...ys) - r, y1: Math.max(...ys) + r };
  });
  const crowding = (b: Body, time: number): ((p: Vec) => number) => {
    const from = Math.min(AHEAD, Math.ceil((time / secs) * AHEAD)), wide = 0.82 * b.reach + 2;
    return (p) => {
      let c = 0;
      for (const { way, x0, x1, y0, y1 } of ahead) {
        if (p.x < x0 - wide || p.x > x1 + wide || p.y < y0 - wide || p.y > y1 + wide) continue;
        let worst = 0;
        for (let i = way.length === 1 ? 0 : from; i < way.length; i++) {
          const s = way[i];
          if (calm && s.r <= 0) continue;
          const need = s.r + 0.82 * b.reach + 2, dx = Math.abs(s.x - p.x), dy = Math.abs(s.y - p.y);
          if (dx < need && dy < need) worst = Math.max(worst, need - Math.hypot(dx, dy));
        }
        c += 5 * worst;
      }
      for (const o of bodies) {
        // (Where that one is on its way to, if it has been squeezed out itself.)
        const q = o.room ?? o;
        if (o !== b && Math.abs(q.x - p.x) < 70 && Math.abs(q.y - p.y) < 70) c += (o.room ? 3 : 1.2) * Math.max(0, 0.78 * (o.reach + b.reach) - Math.hypot(q.x - p.x, q.y - p.y));
      }
      return c;
    };
  };
  const roomFor = (b: Body, time: number): Vec | null => {
    const cost = crowding(b, time);
    const here = cost(b);
    if (here < 12) return null;
    let best: Vec | null = null, least = here;
    for (let far = 14; far <= 170; far += 13) for (let i = 0; i < 16; i++) {
      const p = { x: b.x + far * Math.cos((i * Math.PI) / 8), y: b.y + far * Math.sin((i * Math.PI) / 8) };
      if (p.x < b.box.x0 || p.x > b.box.x1 || p.y < b.box.y0 || p.y > b.box.y1) continue;
      const c = cost(p) + 0.8 * far;
      if (c < least) [best, least] = [p, c];
    }
    return best;
  };
  // Who bumps: chosen a moment before the knock, from where the molecules are by then.
  const LEAD = calm ? 0.26 : 0.16, DASH = calm ? 215 : 520;
  const knocks = input.knocks.map((k) => ({ ...k, s: k.t * secs, taken: false })).filter((k) => k.s > 0.05).sort((p, q) => p.s - q.s);
  let close: Map<Body, number[]> | null = null, looked = 0;
  let pressed = false, turning = ions.length > 0;
  for (let step = 1; step <= n; step++) {
    const time = step * dt;
    if (input.till !== undefined && time > input.till * secs + 2 * dt) break;
    let stirring = pressed || turning;
    pressed = false;
    turning = false;
    // (What goes its own way from now on is no longer one of those that are pushed.)
    all.forEach((b, i) => {
      if (time < until[i]) return;
      const at = bodies.indexOf(b);
      if (at >= 0) bodies.splice(at, 1);
      b.path.push({ x: b.x, y: b.y, a: b.a });
    });
    for (const s of solid) if (s.moves) {
      const p = s.read(time / secs);
      const r = s.size ? s.size(time / secs) : s.r;
      if (Math.abs(p.x - s.x) + Math.abs(p.y - s.y) + Math.abs(r - s.r) > 1e-4) stirring = true;
      if (Math.abs(p.x - s.x) + Math.abs(p.y - s.y) > 10) close = null;
      s.x = p.x;
      s.y = p.y;
      s.r = r;
    }
    for (const k of knocks) {
      if (k.taken || time < k.s - LEAD) continue;
      k.taken = true;
      const from = { x: k.at.x - k.dir.x * (k.r + 30), y: k.at.y - k.dir.y * (k.r + 30) };
      let best: Body | null = null, bd = calm ? 62 : 74;
      for (const b of bodies) {
        if (b.run || (calm && Math.abs(own[all.indexOf(b)]) > 1e-6)) continue;
        const d = Math.hypot(b.x - from.x, b.y - from.y);
        if (d < bd) [best, bd] = [b, d];
      }
      if (!best) continue;
      // It gets there at the moment of the knock, and comes back off it slower.
      const left = Math.max(dt, k.s - time);
      const to = { x: k.at.x - k.dir.x * (k.r + 15), y: k.at.y - k.dir.y * (k.r + 15) };
      best.run = { from: time, to: k.s, vx: clamp((to.x - best.x) / left, -DASH, DASH), vy: clamp((to.y - best.y) / left, -DASH, DASH) };
    }
    for (const b of bodies) {
      b.px = b.x;
      b.py = b.y;
      b.pa = b.a;
      if (b.run) {
        if (time <= b.run.to) {
          // (calm: it gathers speed, and is there at the moment all the same.)
          const x = calm ? clamp((time - b.run.from) / Math.max(1e-6, b.run.to - b.run.from), 0, 1) : 0, k = calm ? 0.35 + 1.3 * x : 1;
          [b.vx, b.vy] = [k * b.run.vx, k * b.run.vy];
        }
        else {
          [b.vx, b.vy] = calm ? [-0.45 * b.run.vx, -0.45 * b.run.vy] : [-0.35 * b.run.vx, -0.35 * b.run.vy];
          b.va += 1.5 * Math.sign(b.run.vx - b.run.vy);
          b.run = null;
        }
        stirring = true;
      } else if (b.room && !(calm && Math.abs(own[all.indexOf(b)]) > 1e-6 && pulled(b, time).x ** 2 + pulled(b, time).y ** 2 > 400)) {
        // It slips out to where there is room, quickly.
        const dx = b.room.x - b.x, dy = b.room.y - b.y, d = Math.hypot(dx, dy);
        if (d < 5) b.room = null;
        else {
          const v = calm ? Math.min(210, 7 * d) : Math.min(330, 9 * d), soon = Math.min(1, (calm ? 9 : 14) * dt);
          b.vx += ((v * dx) / d - b.vx) * soon;
          b.vy += ((v * dy) / d - b.vy) * soon;
          stirring = true;
        }
      }
      if (calm && ions.length && Math.abs(own[all.indexOf(b)]) > 1e-6) {
        const f = pulled(b, time);
        b.vx += f.x * dt;
        b.vy += f.y * dt;
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.a += b.va * dt;
    }
    // Water closes behind what went through it: once that is past, what was pushed aside comes back, if its place is free.
    for (const b of bodies) {
      if (calm || b.back || b.room || b.run || Math.hypot(b.x - b.home.x, b.y - b.home.y) < 16) continue;
      b.idle = Math.abs(b.vx) + Math.abs(b.vy) < 14 ? b.idle + dt : 0;
      if (b.idle < 0.12 || secs - time < 0.5) continue;
      if (solid.some((s) => Math.hypot(s.x - b.home.x, s.y - b.home.y) < s.r + b.reach + 8) || crowding(b, time)(b.home) > 9) continue;
      b.room = b.home;
      b.back = true;
      stirring = true;
    }
    if (!stirring && !bodies.some((b) => Math.abs(b.vx) + Math.abs(b.vy) > 0.5 || (!b.back && b.idle > 0 && b.idle < 0.5))) {
      for (const b of bodies) b.path.push({ x: b.x, y: b.y, a: b.a });
      continue;
    }
    // (What is anywhere near each of them, looked up now and then: nothing goes far in so short a time.)
    if (!close || step - looked >= 5) {
      looked = step;
      close = new Map(bodies.map((b) => [b, solid.map((_, si) => si).filter((si) => Math.abs(b.x - solid[si].x) < b.reach + solid[si].r + SOFT + 70 && Math.abs(b.y - solid[si].y) < b.reach + solid[si].r + SOFT + 70)]));
    }
    for (let pass = 0; pass < 2; pass++) {
      bodies.forEach((b, bi) => {
        close!.get(b)!.forEach((si) => {
          const s = solid[si];
          if (calm && s.r <= 0) return;
          const reach = b.reach + s.r + SOFT;
          if (Math.abs(b.x - s.x) > reach || Math.abs(b.y - s.y) > reach) return;
          for (let i = 0; i < b.off.length; i++) {
            const p = spot(b, i);
            const dx = p.x - s.x, dy = p.y - s.y;
            const d = Math.hypot(dx, dy) || 1e-6;
            const hard = b.r[i] + s.r + 2;
            if (d >= hard + SOFT - 2) continue;
            const mine = all.indexOf(b), key = pair(mine, i, si);
            // (Unlike charges do not push each other off before they touch.)
            if (d >= hard && Math.abs(own[mine]) > 1e-6 && own[mine] * (whole.get(si) ?? 0) < 0) continue;
            const was = near.get(key);
            // Water gives before it is touched: a cushion of it is pushed ahead.
            let by = d < hard ? hard - d + 0.12 * (SOFT - 2) : 0.12 * (hard + SOFT - 2 - d);
            if (was !== undefined) {
              if (d >= was && was >= hard) {
                if (d > was + 0.5) near.set(key, d);
                continue;
              }
              // (Two that lay on each other before: shaken apart now that something stirs.)
              by = was < hard ? Math.min(by, 0.6) : Math.min(by, was - d);
              if (d > was) near.set(key, d);
            }
            push(b, p, dx / d, dy / d, by);
            if (calm && d < 0.6 * hard) {
              // (Caught in it, it does not turn out of it: straight away.)
              const cx = b.x - s.x, cy = b.y - s.y, c = Math.hypot(cx, cy) || 1, deep = 1.2 * (1 - d / hard);
              b.x += (cx / c) * deep;
              b.y += (cy / c) * deep;
            }
            // (What something is about to draw to it only makes room, and does not go off first.)
            if (!b.room && !b.run && time - b.looked > 0.2 && until[mine] === Infinity) {
              b.looked = time;
              b.room = roomFor(b, time);
            }
          }
        });
        for (let oi = bi + 1; oi < bodies.length; oi++) {
          const o = bodies[oi];
          const reach = b.reach + o.reach + 3;
          if (Math.abs(b.x - o.x) > reach || Math.abs(b.y - o.y) > reach) continue;
          // (Two that nobody has moved are left as they are, however near.)
          if (Math.abs(b.x - b.home.x) + Math.abs(b.y - b.home.y) + Math.abs(o.x - o.home.x) + Math.abs(o.y - o.home.y) + (calm ? 12 * (Math.abs(b.a) + Math.abs(o.a)) : 0) < 0.5) continue;
          let deep = 0;
          for (let i = 0; i < b.off.length; i++) for (let j = 0; j < o.off.length; j++) {
            const p = spot(b, i), q = spot(o, j);
            const dx = p.x - q.x, dy = p.y - q.y;
            const d = Math.hypot(dx, dy) || 1e-6;
            const want = b.r[i] + o.r[j] + 2;
            if (d >= want) continue;
            // (Part by part: two that began entangled are not shot apart.)
            const by = Math.min(1.2, (want - d) / 2);
            if (want - d > 0.5) pressed = true;
            deep = Math.max(deep, 1 - d / want);
            push(b, p, dx / d, dy / d, by);
            push(o, q, -dx / d, -dy / d, by);
          }
          if (calm && deep > 0.35) {
            // (Caught in each other, they do not turn out of it: straight apart.)
            const dx = b.x - o.x, dy = b.y - o.y, d = Math.hypot(dx, dy) || 1, by = 1.4 * deep;
            // (No way out for one of them on that side.)
            for (const [m, x, y] of [[b, dx, dy], [o, -dx, -dy]] as const) if (m.room && (m.room.x - m.x) * x + (m.room.y - m.y) * y < 0) [m.room, m.looked] = [null, time];
            b.x += (dx / d) * by;
            b.y += (dy / d) * by;
            o.x -= (dx / d) * by;
            o.y -= (dy / d) * by;
          }
        }
      });
    }
    for (const b of bodies) for (const h of input.walls ?? []) {
      if (b.x < h.x - b.reach || b.x > h.x + h.w + b.reach || b.y < h.y - b.reach || b.y > h.y + h.h + b.reach) continue;
      for (let i = 0; i < b.off.length; i++) {
        const p = spot(b, i), r = 0.7 * b.r[i];
        const [left, right, up, down] = [p.x - h.x + r, h.x + h.w + r - p.x, p.y - h.y + r, h.y + h.h + r - p.y], least = Math.min(left, right, up, down);
        if (least <= 0) continue;
        push(b, p, least === left ? -1 : least === right ? 1 : 0, least === left || least === right ? 0 : least === up ? -1 : 1, Math.min(least, 1.2));
        pressed = true;
      }
    }
    for (const b of bodies) {
      b.x = clamp(b.x, b.box.x0, b.box.x1);
      b.y = clamp(b.y, b.box.y0, b.box.y1);
      // (Out of the way within a few frames, not from one to the next.)
      const gone = Math.hypot(b.x - b.px, b.y - b.py);
      if (gone > MOST) {
        b.x = b.px + ((b.x - b.px) * MOST) / gone;
        b.y = b.py + ((b.y - b.py) * MOST) / gone;
      }
      b.a = b.pa + clamp(b.a - b.pa, -SPUN / 60, SPUN / 60);
      const v = { x: (b.x - b.px) / dt, y: (b.y - b.py) / dt };
      // (What pushes at 600 px/s for a frame does not send a molecule across the stage.)
      const speed = Math.hypot(v.x, v.y);
      const most = speed > 260 ? 260 / speed : 1;
      if (!b.run) {
        b.vx = v.x * most * drag;
        b.vy = v.y * most * drag;
      }
      b.va = clamp((b.a - b.pa) / dt, -SPUN, SPUN) * drag;
      if (ions.length) {
        const by = twist(b, all.indexOf(b), time / secs);
        b.va += by * 34 * dt;
        if (Math.abs(by) > 0.05) turning = true;
      }
      b.path.push({ x: b.x, y: b.y, a: b.a });
    }
  }
  return all.filter((b) => b.path.some((p) => Math.abs(p.x - b.path[0].x) + Math.abs(p.y - b.path[0].y) + 20 * Math.abs(p.a) > 0.4)).map((b) => {
    const tracks = new Map<string, Keyframe[]>();
    b.ids.forEach((id, i) => {
      const o = b.off[i];
      const tr: Keyframe[] = [];
      // (calm: what is still on its way when the step ends comes to rest by then, and does not stop dead.)
      const last = b.path.length - 1, rest = calm && last === n ? Math.min(last, Math.round(0.4 * RATE)) : 0;
      b.path.forEach((own, k) => {
        // Every other sample, and the last: 60 a second.
        if (k % 2 && k < b.path.length - 1) return;
        let p = own;
        const x = rest ? (k - (last - rest)) / rest : 0;
        if (x > 0 && x < 1) {
          const f = last - rest + rest * (x + x * x - x ** 3), i = Math.min(last - 1, Math.floor(f)), [q, r] = [b.path[i], b.path[i + 1]];
          p = { x: lerp(q.x, r.x, f - i), y: lerp(q.y, r.y, f - i), a: lerp(q.a, r.a, f - i) };
        }
        const c = Math.cos(p.a), s = Math.sin(p.a);
        tr.push({ t: k / n, x: p.x + o.x * c - o.y * s, y: p.y + o.x * s + o.y * c });
      });
      tracks.set(id, tr);
    });
    return { ids: b.ids, tracks };
  });
}

const pick = (p: Vec): Vec => ({ x: p.x, y: p.y });

/**
 * How far (radians) what hangs on an atom swings as that atom is pulled along, knocked and
 * stopped: it lags behind, overshoots and trembles to rest. `parent` and `child` read their paths;
 * the angles are given every `1 / rate` seconds. Null if it hardly stirs.
 */
export function wagged(parent: (t: number) => Vec, child: (t: number) => Vec, secs: number, rate = 240): Float64Array | null {
  const n = Math.ceil(secs * rate);
  const dt = secs / n;
  const FREQ = 2 * Math.PI * 5.2, DAMP = 0.2, MOST = 0.27;
  const out = new Float64Array(n + 1);
  let angle = 0, speed = 0, most = 0;
  let p0 = parent(0), p1 = p0;
  for (let i = 1; i <= n; i++) {
    const p2 = parent(i / n);
    const ax = (p2.x - 2 * p1.x + p0.x) / dt, ay = (p2.y - 2 * p1.y + p0.y) / dt;
    const c = child(i / n);
    const rx = c.x - p2.x, ry = c.y - p2.y;
    const L2 = Math.max(200, rx * rx + ry * ry);
    // The change of the parent's speed, across the bond, is what it does not follow at once.
    speed -= (rx * ay - ry * ax) / L2;
    speed += (-FREQ * FREQ * angle - 2 * DAMP * FREQ * speed) * dt;
    angle += speed * dt;
    p0 = p1;
    p1 = p2;
    // Nothing is left of it when the step ends.
    const end = clamp(((n - i) * dt) / 0.18, 0, 1);
    out[i] = MOST * Math.tanh(angle / MOST) * end;
    most = Math.max(most, Math.abs(out[i]));
  }
  return most > 0.012 ? out : null;
}
