import { add, clamp, dist, lerpV, norm, polyAt, polyLength, rotate, scale, sub, type Vec } from '../util/math';

/**
 * The electron transport chain as the machine it is (docs/plan/depiction.md 2.16). Everything about it follows from
 * one thing: an O below that is short of two electrons draws a pair to itself, the whole of the way.
 *
 * The way goes up through the membrane and down again. The first half of it is wide, and H+, which are +, stick to the
 * pair and are taken along. The second half is a wire, narrower than an H+: at its mouth, which lies above, they are
 * held back and torn off, and the pair goes on without them. So the electrons end below and the H+ above.
 * The wide half has a flap at its top that opens only upward. A wall keeps the pair from the O at the foot of it: there is no
 * other way.
 *
 * (Real ones: some forty electron carriers in several proteins, which are bent out of shape as electrons go through, and
 * O2, which takes four electrons for its two atoms. The H+ that go up and the electrons are taken along by the
 * same carrier on the way up, as here, and part above, as here.)
 */
export interface Relay {
  /** 1: the wire lies to the right of the wide way; −1: to the left. */
  side: 1 | -1;
  /** The O atoms below, nearest first. */
  seats: string[];
}
type Face = { y0: number; y1: number };

/** Half the width of the wide way, and the width of the wire. */
export const LEG = 24;
export const WIRE = 15;
/** How far apart the O atoms lie: an O with two H on it needs this. */
export const SEAT = 84;
const TOP = 20, ARM = 34, UNDER = 52;
/** The middle of the wide way and that of the wire. */
export const legOf = (x: number, side: number) => x - side * 31;
export const wireOf = (x: number, side: number) => x + side * 43;
/** The wall between the foot of the wide way and the O atoms: its two faces, and how far down it goes. */
export const wallOf = (x: number, side: number, m: Face) => ({ near: legOf(x, side) + side * (LEG + 2), far: wireOf(x, side) - side * 33, y: m.y1 + 122 });
export const seatAt = (x: number, side: number, m: Face, i: number): Vec => ({ x: wireOf(x, side) + side * SEAT * i, y: m.y1 + UNDER + 22 });
/** Where the flap at the top of the wide way is. */
export const flapAt = (m: Face): number => m.y0 - 8;
/** The outline of the protein: the body in the membrane, and the arm under it that reaches over `n` O atoms. */
export function relayBox(x: number, side: number, m: Face, n: number): { x0: number; x1: number; end: number; top: number; low: number; under: number } {
  const [a, b, end] = [legOf(x, side) - side * (LEG + 13), wireOf(x, side) + side * 23, wireOf(x, side) + side * (SEAT * Math.max(0, n - 1) + 23)];
  return { x0: Math.min(a, b), x1: Math.max(a, b), end, top: m.y0 - TOP, low: m.y1 + TOP, under: m.y1 + UNDER };
}
/** Is `p` in the protein or among its O atoms? */
export function inRelay(p: Vec, x: number, r: Relay, m: Face, pad: number): boolean {
  const b = relayBox(x, r.side, m, r.seats.length);
  if (p.x > b.x0 - pad && p.x < b.x1 + pad && p.y > b.top - pad && p.y < b.low + pad) return true;
  const [l, h] = [Math.min(b.x0, b.end), Math.max(b.x1, b.end)];
  const wall = wallOf(x, r.side, m).near;
  const from = r.side > 0 ? wall : l - 26, to = r.side > 0 ? h + 26 : wall;
  return p.x > from - pad && p.x < to + pad && p.y > m.y1 && p.y < b.under + 76 + pad;
}

/** How far the two H+ lie behind the pair that takes them along, and to either side of it. */
export const BEHIND = 17.5, BESIDE = 11.5;

export interface Way {
  path: Vec[];
  /** How far along it the pair is at the foot of the wide way, at the mouth of the wire where the H+ are held back, and at its place on the O. */
  foot: number;
  mouth: number;
  end: number;
}

/** The way of a pair: in from the edge of the picture, up, over, down the wire, and to its place on the O with the number `i`. */
export function wayOf(x: number, r: Relay, m: Face, i: number, place: Vec, edge: number): Way {
  const { side } = r;
  const [l, w] = [legOf(x, side), wireOf(x, side)];
  const low = m.y1 + 62, high = m.y0 - 26, R = Math.abs(w - l) / 2;
  const path: Vec[] = [{ x: edge, y: low }];
  const bend = (c: Vec, rad: number, from: number, to: number) => {
    for (let k = 0; k <= 16; k++) path.push(add(c, scale({ x: Math.cos(from + ((to - from) * k) / 16), y: Math.sin(from + ((to - from) * k) / 16) }, rad)));
  };
  const H = Math.PI / 2;
  const flip = (a: number) => (side > 0 ? a : Math.PI - a);
  bend({ x: l - side * 30, y: low - 30 }, 30, flip(H), flip(0));
  const foot = polyLength([...path, { x: l, y: m.y1 + 24 }]);
  path.push({ x: l, y: m.y1 + 24 });
  bend({ x: (l + w) / 2, y: high }, R, flip(-Math.PI), flip(0));
  const stop = { x: w, y: m.y0 - TOP - 9.5 + BEHIND };
  const mouth = polyLength([...path, stop]);
  path.push(stop);
  if (i === 0) path.push(place);
  else {
    const y = m.y1 + ARM;
    bend({ x: w + side * 10, y: y - 10 }, 10, flip(Math.PI), flip(H));
    bend({ x: place.x - side * 10, y: y + 10 }, 10, flip(-H), flip(0));
    path.push(place);
  }
  return { path, foot, mouth, end: polyLength(path) };
}

/** Where the pair is that has come `s` along its way, and which way it is going. */
export function onWay(way: Way, s: number): { at: Vec; go: number } {
  const L = way.end, at = (d: number) => polyAt(way.path, clamp(d / L, 0, 1));
  // (It goes round a bend as a body of some length does.)
  const [p, q] = [at(s - 7), at(s + 7)];
  const u = dist(p, q) > 0.5 ? norm(sub(q, p)) : { x: 0, y: 1 };
  return { at: at(s), go: Math.atan2(u.y, u.x) };
}

/** Where the H+ with the number `i` rides behind it. */
export function behind(at: Vec, go: number, i: number): Vec {
  return add(at, rotate({ x: -BEHIND - Math.floor(i / 2) * 21, y: (i % 2 ? 1 : -1) * BESIDE }, go));
}

export interface Trip {
  /** When (s) the pair comes in, is at the foot, is at the mouth of the wire, is torn loose there, and is at its O. */
  start: number;
  foot: number;
  mouth: number;
  loose: number;
  end: number;
}
/** How long those that do the same again take on the way up and at the mouth, against the first. (Any shorter, and they whirl round the bend at the top.) */
const AGAIN = 0.8;
/** The first pair of a scene is given more time than those that do the same again. `lead`: how long the first H+ need to come near. */
export function tripsOf(pairs: number, first: boolean, lead: number, far: number): Trip[] {
  const out: Trip[] = [];
  let start = Math.max(0.35, lead - (first ? 1.08 : 0.05));
  for (let i = 0; i < pairs; i++) {
    const k = first && i === 0 ? 1 : AGAIN;
    const foot = start + (k === 1 ? 2 : 0.72), mouth = foot + 1.6 * k, loose = mouth + 0.6 * k, end = loose + (0.5 + 0.1 * (far + i)) * Math.max(k, 0.8);
    out.push({ start, foot, mouth, loose, end });
    // (The next one sets out when this one is with its O: one at a time, or the eye goes to the one with the H+.)
    start = end + 0.1;
  }
  return out;
}
/** How far along its way a pair is at the time `s`. It is drawn from the start, is heavy with what it takes along, strains at the mouth, and falls. */
export function along(way: Way, trip: Trip, s: number): number {
  const part = (a: number, b: number) => clamp((s - a) / Math.max(1e-6, b - a), 0, 1);
  if (s <= trip.foot) { const u = part(trip.start, trip.foot); return way.foot * (1 - (1 - u) ** 1.7 * (1 + 0.7 * u)) * 1; }
  if (s <= trip.mouth) { const u = part(trip.foot, trip.mouth); return way.foot + (way.mouth - way.foot) * (0.25 * u + 0.75 * u * u * (1.6 - 0.6 * u)); }
  if (s <= trip.loose) { const u = part(trip.mouth, trip.loose); return way.mouth + 3.4 * u * u; }
  const u = part(trip.loose, trip.end);
  return way.mouth + 3.4 + (way.end - way.mouth - 3.4) * (0.15 * u + 0.85 * u * u);
}

/** How far the flap stands open (0..1): pushed up by what comes through under it, shut by its own spring once that is past. */
export function flapOpen(x: number, side: number, m: Face, bodies: { x: number; y: number; r: number }[]): number {
  const [l, y] = [legOf(x, side), flapAt(m)];
  let open = 0;
  for (const b of bodies) {
    if (Math.abs(b.x - l) > LEG + 4) continue;
    const over = b.y - b.r - y;
    // (Pushed as its top reaches it; let go when its foot has cleared it.)
    if (over < 2 && b.y - b.r > y - 60) open = Math.max(open, clamp((2 - over) / 12, 0, 1) * clamp((b.y + b.r - (y - 17)) / 9, 0, 1));
  }
  return open;
}

/** A thing that is drawn to one that moves: from `from` at the time 0 to `to(t)` at the time 1, the faster the nearer. */
export const homing = (from: Vec, to: Vec, u: number): Vec => lerpV(from, to, clamp(u, 0, 1) ** 2.4);
