/**
 * The pull between electrons and an atom that is short of them, told by the pouch of the electrons alone
 * (docs/plan/depiction.md 2.15): nothing is drawn between the two. The pouch is sucked toward the
 * other atom. Its far end narrows and comes open, and speed lines run along it to that end, as things that
 * are sucked in are drawn in comics. Two measures, and each says one thing:
 *
 *  - how many lines: how large the two charges are. It never changes on the way.
 *  - how far the pouch is drawn out, and with it how long the lines are and how fast they run: how strong the
 *    pull is at this moment. It grows as the two come near, and is there from the first moment on.
 *
 * It is the same for a lone pair, for a pair of a double bond (which bulges out of the side of its strand) and
 * for a single electron. The pouch gives a little and no more: it is taut, not elastic.
 */
import { add, clamp, fromAngle, lerp, perp, scale, smooth, type Vec } from '../util/math';

export interface Pulled {
  /** Where the pouch stands, the way it points from there, how far its round end's centre is, and its width. */
  foot: Vec;
  ang: number;
  long: number;
  wide: number;
  /** How far up the pouch its electrons are. */
  up: number;
  /** It comes out of the side of a strand: it narrows from its foot on. */
  bulge?: boolean;
}
export interface Pull {
  /** How strong it is now (0: not at all, 1: as two that all but touch). */
  f: number;
  /** How many speed lines. */
  lines: number;
  /** The place it goes to: the centre of the other atom, and its radius. */
  to: Vec;
  rim: number;
  /** Seconds, for the running of the lines. */
  clock: number;
  /** Names the gradients apart. */
  id: string;
  cls: string;
  /** How far the pouch has taken the colour of electrons that are on their way (0..1). */
  tint: number;
  op: number;
}

const f1 = (x: number) => (Math.round(x * 10) / 10).toString();
const f2 = (x: number) => (Math.round(x * 100) / 100).toString();
/** Written on an outline for the checks (tools/cross.cjs, tests): the middle of its foot and the middle of its end. */
const wayOf = (foot: Vec, tip: Vec) => `${f1(foot.x)} ${f1(foot.y)} ${f1(tip.x)} ${f1(tip.y)}`;
const delta = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
/** How much further the end of a pouch comes, and its electrons with it, under the strongest pull. */
const GIVE = 11;
export const GIVE_UP = 3.2;
/** How far its lines run on beyond its open end. */
const PAST = 9;
/** Half the width of the open end. */
const NECK = 3.1;

/** How strong a pull between two that are `gap` apart is, seen beside the same two when they all but touch. */
export const pullAt = (gap: number, force: number): number => clamp(Math.min(1.08, Math.max(0.7, force)) * clamp(Math.pow(20 / Math.max(gap, 20), 0.62), 0.3, 1), 0, 1);

/** The colour of a pouch that is drawn on: between the one of a pair at rest and of a pair on its way. */
export const tinted = (name: 'pouch' | 'pouch-edge', tint: number): string =>
  tint >= 0.995 ? `var(--${name === 'pouch' ? 'pouch-hot' : 'pouch-hot-edge'})`
    : `color-mix(in srgb, var(--${name === 'pouch' ? 'pouch-hot' : 'pouch-hot-edge'}) ${Math.round(tint * 100)}%, var(--${name}))`;

/** The pouch as it is under the pull. `up`: how far its electrons have come toward the other atom. */
export function pulledPouch(b: Pulled, p: Pull): { edge: string; fill: string; lines: string; up: Vec } {
  const hw = b.wide / 2;
  const q = Math.pow(clamp(p.f, 0, 1), 0.6);
  const u = fromAngle(b.ang);
  const heart = add(b.foot, scale(u, b.up));
  const way = Math.atan2(p.to.y - heart.y, p.to.x - heart.x);
  const turn = clamp(delta(b.ang, way), -1, 1);
  // (It never comes over the other atom, and never draws in below what it is at rest.)
  const rest = b.long + hw;
  const most = b.up + Math.hypot(p.to.x - heart.x, p.to.y - heart.y) - p.rim;
  const L = Math.max(rest, Math.min(rest + GIVE * p.f, most - 1));
  const past = clamp(most - 1.5 - L, 0, PAST * p.f);
  // The middle line, bending over to the other atom from the electrons on.
  const N = 18;
  const total = L + past;
  const mid: { c: Vec; a: number; s: number }[] = [];
  let at = b.foot;
  const from = b.bulge ? 0 : b.up * 0.7;
  for (let i = 0; i <= N; i++) {
    const s = (total * i) / N;
    const a = b.ang + turn * smooth(clamp((s - from) / Math.max(1, L - from), 0, 1)) * (0.25 + 0.75 * q);
    if (i) at = add(at, scale(fromAngle(a), total / N));
    mid.push({ c: at, a, s });
  }
  const point = (s: number): { c: Vec; a: number } => {
    const x = clamp((s / total) * N, 0, N);
    const i = Math.min(N - 1, Math.floor(x));
    const k = x - i;
    const [m, n] = [mid[i], mid[i + 1]];
    return { c: { x: lerp(m.c.x, n.c.x, k), y: lerp(m.c.y, n.c.y, k) }, a: lerp(m.a, n.a, k) };
  };
  const begin = b.bulge ? 0 : Math.max(0, b.up - 1);
  const width = (s: number): number => {
    const e = s - (L - hw);
    const round = e <= 0 ? hw : Math.sqrt(Math.max(0, hw * hw - e * e));
    const drawn = lerp(hw, Math.min(NECK, hw * 0.55), smooth(clamp((s - begin) / Math.max(1, L - begin), 0, 1)));
    return lerp(round, drawn, q);
  };
  const side = (s: number, k: number): Vec => {
    const m = point(s);
    return add(m.c, scale(perp(fromAngle(m.a)), k));
  };
  const M = 14;
  // (Closer together toward the end, where it is round when nothing pulls.)
  const stops = [...Array(M + 1)].map((_, i) => L * (1 - Math.pow(1 - i / M, 1.7)));
  const w0 = width(0);
  const heel = b.bulge ? [] : [0.15, 0.35, 0.5, 0.65, 0.85].map((x) => add(b.foot, add(scale(u, -w0 * Math.sin(Math.PI * x)), scale(perp(u), w0 * Math.cos(Math.PI * x)))));
  const path = [...stops.map((s) => side(s, -width(s))), ...stops.reverse().map((s) => side(s, width(s))), ...heel];
  const d = `M${path.map((v) => `${f1(v.x)} ${f1(v.y)}`).join('L')}`;
  const tip = point(L).c;
  const open = f2(1 - q);
  const grad = (id: string, colour: string) =>
    `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(b.foot.x)}" y1="${f1(b.foot.y)}" x2="${f1(tip.x)}" y2="${f1(tip.y)}"><stop offset="0.5" style="stop-color:${colour}"/><stop offset="1" style="stop-color:${colour}" stop-opacity="${open}"/></linearGradient>`;
  const [fill, edge] = [tinted('pouch', p.tint), tinted('pouch-edge', p.tint)];
  // Speed lines: a bundle that is there all the time, thin at its tail, and in every line a stroke that runs along it.
  const strokes: string[] = [];
  const blade = (k: number, a: number, z: number, thick: number, op: number) => {
    if (op < 0.03 || z - a < 0.6) return;
    const pts = [0, 0.3, 0.6, 0.85, 1].map((x) => ({ s: lerp(a, z, x), w: thick * (x < 0.6 ? x / 0.6 : 1 - ((x - 0.6) / 0.4) * 0.75) }));
    const lane = (s: number) => k * Math.max(0.4, width(Math.min(s, L)) * (s > L ? 1 : 0.8) - 0.2);
    const [l, r] = [pts.map((x) => side(x.s, lane(x.s) - x.w)), pts.reverse().map((x) => side(x.s, lane(x.s) + x.w))];
    strokes.push(`<path class="speed" d="M${[...l, ...r].map((v) => `${f2(v.x)} ${f2(v.y)}`).join('L')}Z" opacity="${f2(op)}"/>`);
  };
  for (let i = 0; i < p.lines; i++) {
    const k = p.lines > 1 ? (2 * i) / (p.lines - 1) - 1 : 0;
    const jitter = (i * 0.618034) % 1;
    const a = lerp(1, Math.max(2, b.up * 0.7), jitter);
    const z = L + past * (1 - 0.5 * Math.abs(k)) * (0.75 + 0.25 * jitter);
    blade(k, a, z, 0.42, 0.42 * q * p.op);
    const phase = (p.clock * 1.5 + jitter) % 1;
    const run = (z - a) * 0.5;
    const head = lerp(a, z + run * 0.5, phase);
    blade(k, Math.max(a, head - run), Math.min(z, head), 0.62, Math.sin(Math.PI * phase) * 0.95 * q * p.op);
  }
  return {
    edge: `<defs>${grad(`${p.id}e`, edge)}</defs><path class="pedge sucked${p.cls}" d="${d}${heel.length ? 'Z' : ''}" style="fill:none;stroke:url(#${p.id}e);stroke-width:2.6px;stroke-linejoin:round" opacity="${f2(p.op)}"/>`,
    fill: `<defs>${grad(p.id, fill)}</defs><path class="pouch sucked${p.cls}" data-lines="${p.lines}" data-way="${wayOf(b.foot, tip)}" d="${d}Z" style="stroke:none;fill:url(#${p.id})" opacity="${f2(p.op)}"/>`,
    lines: strokes.join(''),
    up: sub2(point(b.up + GIVE_UP * p.f).c, heart),
  };
}

export interface Push {
  /** How strong it is now (0: not at all, 1: as strong as it gets). */
  f: number;
  /** What it comes from: the centre of the atom whose electrons press on it, and its radius. */
  at: Vec;
  rim: number;
  id: string;
  cls: string;
  /** 0: a pair at rest, 1: one on its way. */
  tint: number;
  op: number;
}
/** How far (px) the face of a pouch is pressed off the atom that pushes on it, and by how much it grows wider there. */
const OFF = 3.4, SWELL = 2.4;
/**
 * The other side of the same law (docs/plan/depiction.md 2.18): electrons that are pushed by electrons. Where what is
 * drawn on narrows and comes open, what is pushed is pressed flat: its face is hollowed out along the edge of the
 * atom that pushes, it grows a little wider, and its colour is densest there.
 */
export function pressedPouch(b: Pulled, p: Push): { edge: string; fill: string } {
  const f = clamp(p.f, 0, 1);
  const u = fromAngle(b.ang), n = perp(u);
  const hw = b.wide / 2, wide = hw + SWELL * f;
  const v = sub2(p.at, b.foot);
  const [far, off] = [v.x * u.x + v.y * u.y, v.x * n.x + v.y * n.y];
  const r = p.rim + OFF * f, round = 4.2;
  const face = (k: number): number => {
    const x = (k / wide) * hw;
    const cap = b.long + Math.sqrt(Math.max(0, hw * hw - x * x));
    const c = Math.max(0, Math.abs(k) - (wide - round)) / round;
    const flat = far - Math.sqrt(Math.max(0, r * r - (k - off) * (k - off))) - round * (1 - Math.sqrt(Math.max(0, 1 - c * c)));
    return Math.max(1, lerp(cap, Math.min(cap, flat), f));
  };
  const at = (s: number, k: number): string => {
    const q = add(add(b.foot, scale(u, s)), scale(n, k));
    return `${f1(q.x)} ${f1(q.y)}`;
  };
  const M = 16;
  const ks = [...Array(M + 1)].map((_, i) => wide * Math.sin(Math.PI * (i / M - 0.5)));
  const [l, h] = [face(-wide), face(wide)];
  const side = (end: number, way: number) => [0, 0.5, 0.8].map((x) => at(end * x, way * lerp(hw, wide, smooth(x))));
  // (Its foot is round, as that of every pouch: it may stand out beside the atom it is on.)
  const foot = [0.15, 0.35, 0.5, 0.65, 0.85].map((x) => at(-hw * Math.sin(Math.PI * x), hw * Math.cos(Math.PI * x)));
  const d = `M${[...side(l, -1), ...ks.map((k) => at(face(k), k)), ...side(h, 1).reverse(), ...foot].join('L')}Z`;
  const tip = add(b.foot, scale(u, face(0)));
  const grad = (id: string, colour: string, dense: number) =>
    `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(b.foot.x)}" y1="${f1(b.foot.y)}" x2="${f1(tip.x)}" y2="${f1(tip.y)}"><stop offset="0.45" style="stop-color:${colour}"/><stop offset="1" style="stop-color:color-mix(in srgb, var(--q-neg) ${Math.round(dense * f * 100)}%, ${colour})"/></linearGradient>`;
  const [fill, edge] = [tinted('pouch', p.tint), tinted('pouch-edge', p.tint)];
  return {
    edge: `<defs>${grad(`${p.id}e`, edge, 0.6)}</defs><path class="pedge pressed${p.cls}" d="${d}" style="fill:none;stroke:url(#${p.id}e);stroke-width:2.6px;stroke-linejoin:round" opacity="${f2(p.op)}"/>`,
    fill: `<defs>${grad(p.id, fill, 0.5)}</defs><path class="pouch pressed${p.cls}" data-way="${wayOf(b.foot, tip)}" d="${d}" style="stroke:none;fill:url(#${p.id})" opacity="${f2(p.op)}"/>`,
  };
}
const sub2 = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
