/**
 * The pull between electrons and an atom that is short of them, told by the pouch of the electrons alone
 * (docs/plan/depiction.md 2.15): nothing is drawn between the two. The pouch is sucked toward the
 * other atom. Its far end narrows and comes open, and speed lines lie along it to that end, as things that
 * are sucked in are drawn in comics. The lines do not move: they belong to the pouch and go where it goes, and
 * nothing runs along them. Which way it is drawn is told by their shape alone, in a still picture as well: each
 * comes out of nothing at its tail, grows darker and thicker toward the other atom and ends in a point.
 * Two measures, and each says one thing:
 *
 *  - how many lines: how large the two charges are. It never changes on the way.
 *  - how far the pouch is drawn out, and its lines with it: how strong the pull is at this moment. It grows
 *    as the two come near, and is there from the first moment on.
 *
 * It is the same for a lone pair and for a single electron. A pair that holds two atoms together is drawn out as a
 * whole, like the string of a bow, and stays fast at both of them (bowedPouch). The pouch gives a little and no more:
 * it is taut, not elastic.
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
}
export interface Pull {
  /** How strong it is now (0: not at all, 1: as two that all but touch). */
  f: number;
  /** How many speed lines. */
  lines: number;
  /** The place it goes to: the centre of the other atom, and its radius. */
  to: Vec;
  rim: number;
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
  const from = b.up * 0.7;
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
  const begin = Math.max(0, b.up - 1);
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
  const heel = [0.15, 0.35, 0.5, 0.65, 0.85].map((x) => add(b.foot, add(scale(u, -w0 * Math.sin(Math.PI * x)), scale(perp(u), w0 * Math.cos(Math.PI * x)))));
  const path = [...stops.map((s) => side(s, -width(s))), ...stops.reverse().map((s) => side(s, width(s))), ...heel];
  const d = `M${path.map((v) => `${f1(v.x)} ${f1(v.y)}`).join('L')}`;
  const tip = point(L).c;
  const open = f2(1 - q);
  const grad = (id: string, colour: string) =>
    `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(b.foot.x)}" y1="${f1(b.foot.y)}" x2="${f1(tip.x)}" y2="${f1(tip.y)}"><stop offset="0.5" style="stop-color:${colour}"/><stop offset="1" style="stop-color:${colour}" stop-opacity="${open}"/></linearGradient>`;
  const [fill, edge] = [tinted('pouch', p.tint), tinted('pouch-edge', p.tint)];
  // Speed lines. Between two dark ones lies a light one, like the ridges of a cloth that is drawn into a hole.
  const strokes: string[] = [];
  const blade = (k: number, a: number, z: number, thick: number, cls: string, paint: string) => {
    if (z - a < 0.6) return;
    const pts = [0, 0.25, 0.5, 0.72, 0.88, 1].map((x) => ({ s: lerp(a, z, x), w: thick * (x < 0.72 ? 0.12 + 0.88 * (x / 0.72) : 1 - ((x - 0.72) / 0.28) * 0.9) }));
    const lane = (s: number) => k * Math.max(0.5, width(Math.min(s, L)) * lerp(0.86, 1, clamp(s / L, 0, 1)) - 0.5 * (1 - clamp((s - L) / Math.max(1, past), 0, 1)));
    const [l, r] = [pts.map((x) => side(x.s, lane(x.s) - x.w)), [...pts].reverse().map((x) => side(x.s, lane(x.s) + x.w))];
    strokes.push(`<path class="speed${cls}" d="M${[...l, ...r].map((v) => `${f2(v.x)} ${f2(v.y)}`).join('L')}Z" style="fill:url(#${paint})" opacity="${f2(q * p.op)}"/>`);
  };
  const far = point(total).c;
  const shade = (id: string, colour: string, stops: [number, number][]) =>
    `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(b.foot.x)}" y1="${f1(b.foot.y)}" x2="${f1(far.x)}" y2="${f1(far.y)}">${stops.map(([at, op]) => `<stop offset="${at}" style="stop-color:${colour}" stop-opacity="${op}"/>`).join('')}</linearGradient>`;
  const [dark, light] = [`${p.id}d`, `${p.id}l`];
  const laneOf = (i: number) => (p.lines > 1 ? (2 * i) / (p.lines - 1) - 1 : 0);
  for (let i = 0; i + 1 < p.lines; i++) blade((laneOf(i) + laneOf(i + 1)) / 2, L * (0.16 + 0.12 * (i % 2)), L + past * 0.35, 0.5, ' light', light);
  for (let i = 0; i < p.lines; i++) {
    // (Long and short in turn, the ones in the middle reaching furthest: they run together to where they go.)
    const k = laneOf(i), long = i % 2 === 0;
    blade(k, L * (long ? 0.04 : 0.34), L + past * (1 - 0.55 * Math.abs(k)) * (long ? 1 : 0.8), long ? 0.68 : 0.5, '', dark);
  }
  if (strokes.length) strokes.unshift(`<defs>${shade(dark, 'var(--pouch-hot-edge)', [[0, 0], [0.3, 0.3], [0.62, 0.85], [1, 1]])}${shade(light, 'var(--pouch-ridge, #fff)', [[0, 0], [0.4, 0.75], [0.8, 0.9], [1, 0]])}</defs>`);
  return {
    edge: `<defs>${grad(`${p.id}e`, edge)}</defs><path class="pedge sucked${p.cls}" d="${d}${heel.length ? 'Z' : ''}" style="fill:none;stroke:url(#${p.id}e);stroke-width:2.6px;stroke-linejoin:round" opacity="${f2(p.op)}"/>`,
    fill: `<defs>${grad(p.id, fill)}</defs><path class="pouch sucked${p.cls}" data-lines="${p.lines}" data-way="${wayOf(b.foot, tip)}" d="${d}Z" style="stroke:none;fill:url(#${p.id})" opacity="${f2(p.op)}"/>`,
    lines: strokes.join(''),
    up: sub2(point(b.up + GIVE_UP * p.f).c, heart),
  };
}

/** How far (px) the middle of a pair that two atoms hold is drawn out, under the strongest pull. */
const BOW = 11;
/** How much of that its inner side goes along. */
const ALONG = 0.45;
/**
 * A pair that two atoms hold (a strand of a double or triple bond), under the pull. It has no free end that could narrow and come open: it
 * is held at both of its ends and drawn in the middle, so all of it bends to the other atom, as a string does that is drawn, or a sail
 * in the wind. Nothing sticks out of its side: from the one atom to the other its edge is one even curve. Its lines run across it,
 * side by side, the way it is drawn.
 */
export function bowedPouch(b: { from: Vec; to: Vec; ang: number; wide: number; /** How far its middle stands out as it is. */ lift?: number }, p: Pull): { edge: string; fill: string; lines: string; up: Vec } {
  const hw = b.wide / 2, n = fromAngle(b.ang), v = sub2(b.to, b.from), len = Math.max(1, Math.hypot(v.x, v.y)), u = scale(v, 1 / len);
  const q = Math.pow(clamp(p.f, 0, 1), 0.6), heart = add(b.from, scale(v, 0.5));
  const t = sub2(p.to, heart), [far, aside] = [t.x * n.x + t.y * n.y, t.x * u.x + t.y * u.y];
  const room = Math.max(0, Math.hypot(far, aside) - p.rim - hw - 1), out = Math.min(BOW * p.f, room), past = clamp(room - out - 1.5, 0, 0.72 * PAST * p.f);
  // (Furthest out a little to the side on which the other atom is.)
  const top = clamp(aside / Math.max(20, far), -1, 1) * 0.3 * q;
  const arch = (x: number) => { const d = (x - top) / (x < top ? 1 + top : 1 - top); return 1 - d * d; };
  const at = (x: number, k: number): Vec => add(add(heart, scale(u, (x * len) / 2)), scale(n, k));
  const lift = b.lift ?? 0, outer = (x: number) => hw + (lift + out) * arch(x), inner = (x: number) => -hw + (b.lift === undefined ? ALONG * out : 0) * arch(x);
  const M = 18, xs = [...Array(M + 1)].map((_, i) => (2 * i) / M - 1);
  const cap = (x: number) => [0.15, 0.35, 0.5, 0.65, 0.85].map((a) => add(at(x, 0), add(scale(u, x * hw * Math.sin(Math.PI * a)), scale(n, x * hw * Math.cos(Math.PI * a)))));
  const path = [...xs.map((x) => at(x, outer(x))), ...cap(1), ...[...xs].reverse().map((x) => at(x, inner(x))), ...cap(-1)];
  const d = `M${path.map((w) => `${f1(w.x)} ${f1(w.y)}`).join('L')}Z`;
  const apex = at(top, outer(top)), foot = at(top, 0), end = at(top, outer(top) + past);
  const [fill, edge] = [tinted('pouch', p.tint), tinted('pouch-edge', p.tint)];
  const along = (id: string, to: Vec, stops: string) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(foot.x)}" y1="${f1(foot.y)}" x2="${f1(to.x)}" y2="${f1(to.y)}">${stops}</linearGradient>`;
  const stop = (o: number, colour: string, op: number) => `<stop offset="${o}" style="stop-color:${colour}" stop-opacity="${f2(op)}"/>`;
  // Its lines: from its middle line out over its edge, longest in the middle.
  const way = n.x * t.y - n.y * t.x, lean = clamp(Math.atan2(way, far), -0.6, 0.6) * 0.7, w = { x: n.x * Math.cos(lean) - n.y * Math.sin(lean), y: n.x * Math.sin(lean) + n.y * Math.cos(lean) }, across = perp(w);
  const strokes: string[] = [], [dark, light] = [`${p.id}d`, `${p.id}l`];
  const blade = (k: number, a: number, z: number, thick: number, cls: string, paint: string) => {
    const x = clamp(top * 0.6 + k * Math.min(0.62, 15 / (len / 2)), -0.9, 0.9), long = outer(x) + past * z - a;
    if (long < 0.6) return;
    const from = at(x, a), pts = [0, 0.25, 0.5, 0.72, 0.88, 1].map((y) => ({ c: add(from, scale(w, long * y)), w: thick * (y < 0.72 ? 0.12 + 0.88 * (y / 0.72) : 1 - ((y - 0.72) / 0.28) * 0.9) }));
    strokes.push(`<path class="speed${cls}" d="M${[...pts.map((y) => add(y.c, scale(across, -y.w))), ...[...pts].reverse().map((y) => add(y.c, scale(across, y.w)))].map((y) => `${f2(y.x)} ${f2(y.y)}`).join('L')}Z" style="fill:url(#${paint})" opacity="${f2(q * p.op)}"/>`);
  };
  const laneOf = (i: number) => (p.lines > 1 ? (2 * i) / (p.lines - 1) - 1 : 0);
  for (let i = 0; i + 1 < p.lines; i++) blade((laneOf(i) + laneOf(i + 1)) / 2, 1, 0.1, 0.5, ' light', light);
  for (let i = 0; i < p.lines; i++) blade(laneOf(i), -2, 1 - 0.75 * laneOf(i) ** 2, 0.72, '', dark);
  if (strokes.length) strokes.unshift(`<defs>${along(dark, end, [[0, 0], [0.3, 0.35], [0.6, 0.85], [0.8, 0.8], [1, 0.25]].map(([o, op]) => stop(o, 'var(--pouch-hot-edge)', op)).join(''))}${along(light, end, [[0, 0], [0.4, 0.75], [0.8, 0.9], [1, 0]].map(([o, op]) => stop(o, 'var(--pouch-ridge, #fff)', op)).join(''))}</defs>`);
  return {
    edge: `<defs>${along(`${p.id}e`, apex, stop(0.45, edge, 1) + stop(1, edge, 1 - 0.55 * q))}</defs><path class="pedge sucked${p.cls}" d="${d}" style="fill:none;stroke:url(#${p.id}e);stroke-width:2.6px;stroke-linejoin:round" opacity="${f2(p.op)}"/>`,
    fill: `<defs>${along(p.id, apex, stop(0.45, fill, 1) + stop(1, fill, 1 - 0.45 * q))}</defs><path class="pouch sucked bowed${p.cls}" data-lines="${p.lines}" data-way="${wayOf(foot, apex)}" d="${d}" style="stroke:none;fill:url(#${p.id})" opacity="${f2(p.op)}"/>`,
    lines: strokes.join(''),
    up: scale(n, 0.72 * out),
  };
}

export interface Push {
  /** How strong it is now (0: not at all, 1: as strong as it gets). */
  f: number;
  /** (CompileOptions.whole) How far it is a pair of its own already (0..1), which keeps clear of the atom it was shared with: no part of it lies over that. */
  clear?: number;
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
/** (CompileOptions.whole) How hard a pair of its own is pressed (0..1) by the atom it was shared with, from how much too little room it has there. */
export function squeezed(b: Pulled, p: Pick<Push, 'at' | 'rim' | 'clear'>): number {
  if (!p.clear) return 0;
  const v = sub2(p.at, b.foot), u = fromAngle(b.ang);
  const [far, off] = [v.x * u.x + v.y * u.y, v.x * -u.y + v.y * u.x];
  if (far <= 0) return 0;
  const r = p.rim + OFF, face = far - Math.sqrt(Math.max(0, r * r - off * off));
  // (As it swings past the edge of the atom the pressure goes, and does not stop all at once.)
  return p.clear * clamp((r - Math.abs(off)) / OFF, 0, 1) * clamp((b.long + b.wide / 2 - face) / 6, 0, 1);
}
/**
 * The other side of the same law (docs/plan/depiction.md 2.18): electrons that are pushed by electrons. Where what is
 * drawn on narrows and comes open, what is pushed is pressed flat: its face is hollowed out along the edge of the
 * atom that pushes, it grows a little wider, and its colour is densest there.
 */
export function pressedPouch(b: Pulled, p: Push): { edge: string; fill: string } {
  const u = fromAngle(b.ang), n = perp(u);
  const f = Math.max(clamp(p.f, 0, 1), squeezed(b, p)), hold = Math.max(f, p.clear ?? 0);
  const hw = b.wide / 2, wide = hw + SWELL * f;
  const v = sub2(p.at, b.foot);
  const [far, off] = [v.x * u.x + v.y * u.y, v.x * n.x + v.y * n.y];
  const r = p.rim + OFF * hold, round = 4.2;
  const face = (k: number): number => {
    const x = (k / wide) * hw;
    const cap = b.long + Math.sqrt(Math.max(0, hw * hw - x * x));
    const c = Math.max(0, Math.abs(k) - (wide - round)) / round;
    const flat = far - Math.sqrt(Math.max(0, r * r - (k - off) * (k - off))) - round * (1 - Math.sqrt(Math.max(0, 1 - c * c)));
    // (Only what is before the atom is held up by it, not what goes by beside it.)
    const before = far > 0 ? smooth(clamp((r - Math.abs(k - off)) / (OFF * hold + 0.01), 0, 1)) : 0;
    return Math.max(1, lerp(cap, Math.min(cap, flat), hold * (p.clear ? before : 1)));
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
