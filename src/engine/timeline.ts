import type { Diag } from '../dsl/parser';
import type { StageDef } from '../stage/stages';
import type { Vec } from '../util/math';
import { clamp, lerp, smooth } from '../util/math';
import type { Lens, World } from './world';

export interface Keyframe {
  t: number;
  x: number;
  y: number;
  /**
   * How the segment that ends at this keyframe is travelled. true: starts and stops gently.
   * 'snap': leaves at once and lands softly (an atom passed from one molecule to another).
   */
  ease?: boolean | 'snap';
}

/** 렌더러와 같은 보간이다. 표본 사이도 실제 재생 좌표로 검사한다. */
export function trackAt(kf: Keyframe[], t: number): Vec {
  if (t <= kf[0].t) return kf[0];
  const last = kf[kf.length - 1];
  if (t >= last.t) return last;
  // The first keyframe that is not before t (there may be hundreds, and this is asked for every atom in every frame).
  let lo = 1, hi = kf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (kf[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const a = kf[lo - 1], b = kf[lo];
  const span = b.t - a.t;
  let u = span < 1e-9 ? 1 : (t - a.t) / span;
  if (b.ease === 'snap') u = 1 - Math.pow(1 - u, 3);
  else if (b.ease) u = smooth(u);
  return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) };
}

/** How far up a vapour bubble is after the fraction u of its rise. `lifted`: it starts slowly and is soon at its full speed. */
export function bubbleRise(u: number, lifted = false): number {
  const x = clamp(u, 0, 1);
  return lifted ? Math.pow(x, 1.6) : smooth(x);
}

/**
 * A single electron that goes from one atom to another, over its turn (0..1). Plainly it glides.
 * `instant` (CompileOptions.instant): it stays where it is for most of its turn and is then across
 * in a few frames, like everything else that changes hands.
 */
export const HOP_WAIT = 0.86;
export function hopFlight(x: number, instant = false, whole = false): number {
  const u = clamp(x, 0, 1);
  if (!instant) return smooth(u);
  // (CompileOptions.whole: it is torn loose, crosses, and is caught.)
  if (whole) return smooth(1 - Math.pow(1 - hopTurn(u), 1.4));
  return u <= HOP_WAIT ? 0 : 1 - Math.pow(1 - (u - HOP_WAIT) / (1 - HOP_WAIT), 2.5);
}

/** How much of its leap an electron has used, evenly in time (`x` as in hopFlight; over 1: that long since, in the same measure). */
export const hopTurn = (x: number): number => Math.max(0, (x - HOP_WAIT) / (1 - HOP_WAIT));

/**
 * Where the i-th of `n` electrons that leave one after another is in its turn, in the measure of hopFlight and hopTurn, when the part
 * `frac` of the change window has gone by. (A beat lies between one and the next, in which the charges can be read.)
 * CompileOptions.even: by the step's own measure (StepAnim.leap).
 */
export function leapAt(step: Pick<StepAnim, 'leap'> | undefined, frac: number, i: number, n: number): number {
  const l = step?.leap;
  if (!l) return ((frac - i / n) * n) / 0.8;
  const x = frac * l.n - i;
  return x < l.wait ? (HOP_WAIT * x) / l.wait : HOP_WAIT + ((1 - HOP_WAIT) * (x - l.wait)) / (l.land - l.wait);
}

/** pairs 렌더러가 같은 원자에서 출발하는 홑전자를 차례로 보내는 진행률이다. */
export function hopProgress(phase: { b0: number; b1: number }, index: number, count: number, t: number, instant = false, whole = false): number {
  const fraction = clamp((t - phase.b0) / Math.max(1e-9, phase.b1 - phase.b0), 0, 1);
  return hopFlight((fraction * count - index) / 0.8, instant, whole);
}

/**
 * An atom snatched from one molecule by another, as fractions of the electrons' window: the pair
 * that held it has drawn back by `free`; the taker's pair reaches for it from `grab`; it lands at
 * `hit`. Between `free` and `grab` no pair touches the atom. The engine moves the atom by
 * `snatchAt`, the drawing times the two pairs by `snatchPairs`: one clock for both.
 */
export const SNATCH = { free: 0.42, slide: 0.5, grab: 0.6, hit: 0.7 };

/**
 * How far a snatched atom has come from its old place (0) to its new one (1): it slides a little
 * way off as it is let go, is then pulled across faster and faster, lands, presses in a little
 * and springs back (values just over 1).
 */
export function snatchAt(f: number): number {
  const u = clamp(f, 0, 1);
  const loose = 0.16;
  if (u <= SNATCH.slide) return loose * Math.pow(u / SNATCH.slide, 1.6);
  if (u <= SNATCH.hit) {
    const x = (u - SNATCH.slide) / (SNATCH.hit - SNATCH.slide);
    // Leaves the slide at the speed it had, then accelerates all the way in.
    const v = (loose * 1.6 / SNATCH.slide) * (SNATCH.hit - SNATCH.slide);
    return loose + v * x + (1 - loose - v) * x * x * x;
  }
  const x = (u - SNATCH.hit) / (1 - SNATCH.hit);
  return 1 + 0.2 * Math.exp(-5 * x) * Math.sin(9 * x) * (1 - x);
}

/** Progress of the pair that lets a snatched atom go, and of the pair that takes it. */
export function snatchPairs(f: number): { let: number; take: number } {
  return {
    let: smooth(clamp(f / SNATCH.free, 0, 1)),
    take: smooth(clamp((f - SNATCH.grab) / (SNATCH.hit - SNATCH.grab), 0, 1)),
  };
}

/**
 * The same hand-over as a reach (CompileOptions.reach), in fractions of the two pairs' window.
 * From `start` the taker's pair reaches out for the atom like a hand (as far as `reachTo` of the
 * way to it), and the atom is drawn toward it on its own bond, which grows a little longer and
 * thinner. At `snap` the old bond lets go and the atom is on the taker by `hit`, like a piece of
 * iron on a magnet; it presses in and rings like something springy (`ring`).
 *  - `tug`: how much of its way the atom has been drawn out when it snaps across;
 *  - `pow`: how late the drawing out comes (higher: nothing for long, then it strains);
 *  - `thin`: how much of its width the stretched bond loses;
 *  - `strain`: the hand goes out fast and then creeps, as against a stiff pull;
 *  - `recoil`: how far (px) the pair that let go springs back on itself.
 */
export interface Reach {
  start: number;
  snap: number;
  hit: number;
  tug: number;
  pow: number;
  reachTo: number;
  thin: number;
  strain: boolean;
  recoil: number;
  ring: { amp: number; damp: number; freq: number };
  /** (CompileOptions.even) How many times as long as the crossing of one pair the instant is. */
  turns?: number;
}

/** The first reach: the hand goes all the way, the bond stretches by a good sixth, the atom crosses in about 0.07 s. */
export const REACH: Reach = {
  start: 0.08, snap: 0.62, hit: 0.72, tug: 0.38, pow: 1.7, reachTo: 1, thin: 0.32, strain: false, recoil: 0,
  ring: { amp: 0.3, damp: 5, freq: 9 },
};

/**
 * Stiff and springy: the bond hardly gives (a few percent longer, a little thinner), the hand
 * strains most of the way out, and then the atom is across in a frame or two, all but at once.
 * What was under tension springs back: the pair that let go, the atom on its new bond.
 */
export const REACH_STIFF: Reach = {
  start: 0.08, snap: 0.56, hit: 0.59, tug: 0.13, pow: 2.4, reachTo: 0.62, thin: 0.12, strain: true, recoil: 3.4,
  ring: { amp: 0.26, damp: 5.5, freq: 17 },
};

/**
 * As stiff, and the taker's pair is stiff too: it leans out a quarter of the way and no more (it
 * is not drawn out long like something elastic), and the atom, once on it, hardly rings: the bond
 * does not give, so the blow goes into the molecule as a whole (which is knocked and comes back).
 */
export const REACH_FIRM: Reach = {
  ...REACH_STIFF, reachTo: 0.24, ring: { amp: 0.08, damp: 7, freq: 21 },
};

export type ReachKind = 'soft' | 'stiff' | 'firm';

export function reachOf(kind: ReachKind): Reach {
  return kind === 'firm' ? REACH_FIRM : kind === 'stiff' ? REACH_STIFF : REACH;
}

/** The profile by which everything in a step changes hands: the one of its kind, at the moments that are this step's own (StepAnim.even). */
export const profileOf = (step: Pick<StepAnim, 'even'>, kind: ReachKind): Reach => (step.even ? { ...reachOf(kind), ...step.even } : reachOf(kind));

/** How far the atom has come from its old place (0) to its new one (1); a little over 1 as it presses in and springs back. */
export function reachAt(f: number, k: Reach = REACH): number {
  const u = clamp(f, 0, 1);
  const { start, snap, hit, tug, pow } = k;
  if (u <= start) return 0;
  // Drawn out harder and harder as the hand comes near.
  if (u <= snap) return tug * Math.pow((u - start) / (snap - start), pow);
  if (u <= hit) {
    const y = (u - snap) / (hit - snap);
    // Goes on at the speed it was drawn out with, and is across in a few frames.
    const v = Math.min(0.5, (((tug * pow) / (snap - start)) * (hit - snap)) / (k.turns ?? 1));
    return tug + v * y + (1 - tug - v) * Math.pow(y, 2.5);
  }
  const x = (u - hit) / (1 - hit);
  return 1 + k.ring.amp * Math.exp(-k.ring.damp * x) * Math.sin(k.ring.freq * x) * (1 - x);
}

/**
 * The two pairs of a reach. `take`: how far the taker's pair has reached (`reachTo` at `snap`, 1 at
 * `hit`, when it has the atom). `let`: how far the old pair has drawn back (0 until `snap`: it holds
 * the atom until then). `thin`: the old bond's width while it is stretched. `charge`: how far the
 * atom has changed hands, for the reckoning of charge (at the snap, not while the hand is only
 * reaching). `spring`: px by which the pair that let go is shorter (negative) or longer than at
 * rest, as it springs back.
 */
export function reachPairs(f: number, k: Reach = REACH): { take: number; let: number; thin: number; charge: number; spring: number } {
  const u = clamp(f, 0, 1);
  const { start, snap, hit, tug } = k;
  const x = clamp((u - snap) / (hit - snap), 0, 1);
  const r = clamp((u - start) / (snap - start), 0, 1);
  const z = clamp((u - hit) / (1 - hit), 0, 1);
  return {
    take: k.reachTo * (k.strain ? 1 - Math.pow(1 - r, 2.5) : smooth(r)) + (1 - k.reachTo) * smooth(x),
    let: 1 - Math.pow(1 - x, 3),
    thin: 1 - k.thin * (reachAt(Math.min(u, snap), k) / tug),
    charge: smooth(x),
    spring: u > hit && k.recoil ? -k.recoil * Math.exp(-5 * z) * Math.sin(15 * z) * (1 - z) : 0,
  };
}

/**
 * One pair pushes on the next (CompileOptions.follow). A reaction is one event, but not everything in
 * it is a cause: the pair that comes in crowds the pair that has to go, and an atom that has just got a
 * pair is what draws the next atom. Each pair's place in that row: 0 for what starts it, and one more
 * than the pair that sets it off for every other. Pairs that nothing in the step sets off all start.
 */
export function chainOf(moves: { src: ElectronEnd; dst: ElectronEnd }[], isH: (id: string) => boolean): number[] {
  const has = (e: ElectronEnd, id: string | undefined) => !!id && (e.a === id || e.b === id);
  const same = (p: ElectronEnd, q: ElectronEnd) => p.kind === 'bond' && q.kind === 'bond' && has(p, q.a) && has(p, q.b);
  /** The atom a move newly brings electrons to. */
  const reached = (m: { src: ElectronEnd; dst: ElectronEnd }): string | undefined =>
    m.dst.kind !== 'bond' ? m.dst.a : [m.dst.a, m.dst.b!].find((x) => !has(m.src, x));
  const setsOff = (p: { src: ElectronEnd; dst: ElectronEnd }, q: { src: ElectronEnd; dst: ElectronEnd }): boolean => {
    const at = reached(p);
    if (p === q || !at || same(p.dst, q.dst)) return false;
    return q.src.kind === 'bond' ? p.dst.kind === 'bond' && has(q.src, at) && !has(q.dst, at) : p.dst.kind === 'atom' && q.src.a === at;
  };
  const rank = moves.map(() => -1);
  let first = moves.map((_, i) => i).filter((i) => !moves.some((p) => setsOff(p, moves[i])));
  if (!first.length) {
    // They set each other off in a ring: it starts with the free pair that goes for an atom other than H, if there is one.
    first = moves.map((_, i) => i).filter((i) => moves[i].src.kind !== 'bond' && moves[i].dst.kind === 'bond' && !isH(reached(moves[i])!));
    if (first.length !== 1) return moves.map(() => 0);
  }
  for (const i of first) rank[i] = 0;
  for (let row = first, r = 1; row.length; r++) {
    row = moves.map((_, i) => i).filter((i) => rank[i] < 0 && row.some((j) => setsOff(moves[j], moves[i])));
    for (const i of row) rank[i] = r;
  }
  return rank.map((r) => Math.max(0, r));
}

/** How far into the crossing of one pair the next one is set off (CompileOptions.follow). */
export const NEXT_AT = 0.45;
/** CompileOptions.solo: only as the one before comes to its place, so that the eye has one pair to follow at a time. */
export const NEXT_SOLO = 0.88;

/**
 * The clock of the pair with place `rank` in a row that ends with place `last`: outside the instant
 * (snap to hit) it is the clock of the event; inside it the pairs go one after another, each while the
 * one before is still on its way.
 *
 * CompileOptions.even: it does not stop before and after its turn. The strain on it grows until its turn comes, and what
 * follows its arrival (the last trembling) follows that, not the arrival of the last.
 */
export function inTurn(f: number, k: Reach, rank: number, last: number, next = NEXT_AT): number {
  if (k.turns && last > 0) {
    const [go, there] = [momentOf(0, k, rank, last, next), momentOf(1, k, rank, last, next)];
    return f <= k.start ? f : f < go ? k.start + ((k.snap - k.start) * (f - k.start)) / (go - k.start) : f <= there ? lerp(k.snap, k.hit, (f - go) / (there - go)) : Math.min(1, k.hit + (f - there));
  }
  if (last <= 0 || f <= k.snap || f >= k.hit) return f;
  const y = (f - k.snap) / (k.hit - k.snap);
  return k.snap + (k.hit - k.snap) * clamp(y * (1 + last * next) - rank * next, 0, 1);
}

/**
 * CompileOptions.solo. Whose turn it is: how much the eye is to be on the pair with place `rank` in the row (0..1). One
 * comes up as the one before it has all but arrived, and steps back once it has come to rest itself. The last one does
 * so when time runs at its own pace again: over `rest` of the phase (AFTERGLOW), not in a blink.
 */
export function onTurn(f: number, k: Reach, rank: number, last: number, next = NEXT_AT, rest = 0.2 * (1 - k.hit)): number {
  const y = clamp((f - k.snap) / (k.hit - k.snap), 0, 1);
  const x = y * (1 + last * next) - rank * next + (f > k.hit ? (0.4 * (f - k.hit)) / Math.min(rest, 1 - k.hit) : 0);
  return smooth(clamp((x + 0.16) / 0.16, 0, 1)) * (1 - smooth(clamp((x - 1) / 0.4, 0, 1)));
}

/**
 * CompileOptions.intact. A pair that changes its place, as one body, over its own time `f` (inTurn). What it
 * does follows from what it is held by:
 *  - 'leave' (a shared pair that is left with one atom): the two electrons draw back toward the atom that keeps
 *    them, the end they have gone from lets go of the other atom, and the pair, held at one end only, swings
 *    round to its new place and rings there;
 *  - 'take' (a lone pair that takes hold of an atom): the same the other way round. It leans toward the
 *    atom and holds; in the instant it turns to it and lies down between the two;
 *  - 'swing' (a shared pair that keeps one atom and changes the other): the one and then the other.
 * `ang`: how far it has turned; `long`: how far its end has gone; `up`: its electrons along it; `line`: how far
 * the two electrons have turned about each other; `room`: how much room it has made for the pairs beside it
 * (or has taken from them); `close`: how close it keeps to its atom; `ring`: the last trembling, as part of the
 * turn; `charge`: how far it has changed hands.
 */
export function bodyGoes(how: 'leave' | 'take' | 'swing', f: number, k: Reach, pair = true, flow = false, whole = false): { ang: number; long: number; up: number; line: number; room: number; close: number; ring: number; charge: number } {
  const x = clamp((f - k.snap) / (k.hit - k.snap), 0, 1);
  const z = clamp((f - k.hit) / (1 - k.hit), 0, 1);
  const part = (a: number, b: number) => smooth(clamp((x - a) / (b - a), 0, 1));
  const charge = part(0, 1);
  const ring = 0.1 * Math.exp(-5 * z) * Math.sin(13 * z) * (1 - z);
  if (how === 'leave' && flow) {
    // (flow: it holds against the push, then it is off at once, fast at first, and turns to its place once it is clear.)
    const y = clamp((x - GIVES) / (1 - GIVES), 0, 1);
    const flies = (b: number) => 1 - Math.pow(1 - clamp(y / b, 0, 1), 3);
    const turns = (a: number, b: number) => smooth(clamp((y - a) / (b - a), 0, 1));
    return { up: flies(0.55), long: flies(0.5), ang: turns(0.12, 1), line: turns(0.12, 1), room: turns(0, 0.8), close: 0, ring, charge: turns(0, whole ? 0.92 : 0.62) };
  }
  if (how === 'leave') return { up: part(0, 0.55), long: part(0.12, 0.66), ang: part(0.2, 1), line: part(0.2, 1), room: part(0.16, 0.8), close: 0, ring, charge };
  const r = clamp((f - k.start) / (k.snap - k.start), 0, 1);
  const lean = 1 - Math.pow(1 - r, 2.5);
  const with_ = (by: number, u: number) => by * lean + (1 - by) * u;
  if (how === 'take') return { up: with_(k.reachTo, part(0.05, 1)), long: with_(k.reachTo, part(0, 0.9)), ang: with_(k.reachTo, part(0, 0.8)), line: part(0, 0.85), room: part(0, 0.8), close: 0, ring: 0, charge };
  return { up: part(0.1, 0.9), long: part(0.1, 0.9), ang: with_(pair ? 0.05 : 0, part(0.12, 0.88)), line: part(0.12, 0.88), room: part(0.14, 0.8), close: part(0, 0.36) * (1 - part(0.64, 1)), ring: 0, charge };
}

/** CompileOptions.flow: the part of its turn for which a shared pair that is pushed out still holds. */
export const GIVES = 0.28;
/** CompileOptions.flow: the part of the turn of the pair that lets it go in which an atom gets across to what has taken it. */
export const ACROSS = 0.36;
/** CompileOptions.whole: how much room (px) a pair of its own needs between an atom and one it is not bonded to, from disc to disc: the pouch, and as much again as it is wide. */
export const PAIR_ROOM = 20;

/** CompileOptions.flow: the moment of the event's window at which the pair with place `rank` in the row has gone the part `x` of its way. */
export function momentOf(x: number, k: Reach, rank: number, last: number, next = NEXT_AT): number {
  return k.snap + ((k.hit - k.snap) * (Math.max(0, rank) * next + x)) / (1 + Math.max(0, last) * next);
}

/**
 * CompileOptions.flow. How far an atom that changes hands has come from the one to the other (as reachAt), when its old bond is
 * the pair with place `rank`: that holds it, whoever has taken hold of it from the other side. The moment it lets go, the
 * atom is across, pushed off by the one and drawn by the other. `landsAt`: when it is there.
 */
export function freedAt(f: number, k: Reach, rank: number, last: number, next = NEXT_AT): number {
  if (k.turns) {
    // (even: it is drawn out further and further until the bond gives, and rings when it lands.)
    const [go, there] = [momentOf(GIVES, k, rank, last, next), landsAt(k, rank, last, next)];
    if (f <= go) return f <= k.start ? 0 : k.tug * Math.pow((f - k.start) / (go - k.start), k.pow);
    return f < there ? k.tug + (1 - k.tug) * Math.pow((f - go) / (there - go), 1.4) : reachAt(Math.min(1, k.hit + (f - there)), k);
  }
  if (f <= k.snap || f >= k.hit) return reachAt(f, k);
  const x = last > 0 ? (inTurn(f, k, rank, last, next) - k.snap) / (k.hit - k.snap) : (f - k.snap) / (k.hit - k.snap);
  return k.tug + (1 - k.tug) * Math.pow(clamp((x - GIVES) / ACROSS, 0, 1), 1.4);
}
export const landsAt = (k: Reach, rank: number, last: number, next = NEXT_AT): number => momentOf(GIVES + ACROSS, k, rank, last, next);

/** How long (s) the crossing of one pair is shown to take, and how much a leap of a single electron. */
export const SEEN = 0.42;
/** The same for a leap of one electron, so that it can be followed with the colour that goes with it (CompileOptions.whole). */
export const SEEN_LEAP = 0.62;
/** CompileOptions.intact: long enough to see a pair let go, turn and come to rest. */
export const SEEN_WHOLE = 0.62;
/** CompileOptions.solo: there is nothing else to look at, and time to look at it. */
export const SEEN_SOLO = 0.78;
/** CompileOptions.solo: how long (s) the last pair takes to step back once it has come to rest. */
export const AFTERGLOW = 0.4;
/** The part of a step over which its time slows down before an instant, and picks up again after it. */
const EASE_IN = 0.012, EASE_OUT = 0.003;

/**
 * How fast the time of a step runs at its moment t, in steps per second. A reaction is over in an
 * instant, too fast for an eye: there the time itself runs slower (StepAnim.slow), for everything on the
 * stage alike, as in a film. What happens is the same, and in the same order.
 */
export function rateAt(step: Pick<StepAnim, 'duration' | 'slow'>, t: number): number {
  const plain = 1 / step.duration;
  let rate = plain;
  for (const s of step.slow ?? []) {
    const slow = Math.min(plain, (s.to - s.from) / s.seconds);
    const w = t < s.from ? smooth(clamp(1 - (s.from - t) / EASE_IN, 0, 1)) : t <= s.to ? 1 : smooth(clamp(1 - (t - s.to) / EASE_OUT, 0, 1));
    rate = Math.min(rate, plain * Math.pow(slow / plain, w));
  }
  return rate;
}

/**
 * The time of a step as it is seen: how many seconds of watching have gone by at its moment t, and which moment is seen after so many.
 * `share`: how much of what the slow stretches are drawn out by counts (1: all of it).
 */
export function seenTime(step: Pick<StepAnim, 'duration' | 'slow'>, share = 1): { at: (t: number) => number; back: (s: number) => number } {
  const ts = [...new Set([...Array.from({ length: 401 }, (_, i) => i / 400), ...(step.slow ?? []).flatMap((s) => Array.from({ length: 301 }, (_, i) => clamp(s.from - EASE_IN - 0.002 + ((s.to - s.from + EASE_IN + EASE_OUT + 0.004) * i) / 300, 0, 1)))])].sort((p, q) => p - q);
  const ss = [0];
  for (let i = 1; i < ts.length; i++) {
    const plain = (ts[i] - ts[i - 1]) * step.duration;
    ss.push(ss[i - 1] + plain + share * ((ts[i] - ts[i - 1]) / rateAt(step, (ts[i] + ts[i - 1]) / 2) - plain));
  }
  const read = (from: number[], to: number[], x: number): number => {
    let lo = 1, hi = from.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (from[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lerp(to[lo - 1], to[lo], clamp((x - from[lo - 1]) / Math.max(1e-12, from[lo] - from[lo - 1]), 0, 1));
  };
  return { at: (t) => read(ts, ss, t), back: (s) => read(ss, ts, s) };
}

/** The moment of a step `dt` seconds after its moment t. */
export function passed(step: Pick<StepAnim, 'duration' | 'slow'>, t: number, dt: number): number {
  if (!step.slow?.length) return t + dt / step.duration;
  const n = 24;
  for (let i = 0; i < n && t < 1; i++) t += (rateAt(step, t) * dt) / n;
  return t;
}

/** Where moving electrons start or end, when that is on atoms (lone pair, unpaired electron, bond, atom). */
export interface ElectronEnd {
  kind: 'lp' | 'e' | 'atom' | 'bond';
  a: string;
  b?: string;
}

/**
 * Electrons moving in a step. With `src` and `dst` the electrons belong to atoms: the renderer
 * moves them as the tip of the bond they leave or form. Without, they fly freely from p0 to p1
 * (electrons going into or out of an electrode). p0/c/p1 also give the textbook curved arrow.
 */
export interface ArrowAnim {
  /** 'pair' = two electrons (full arrowhead), 'single' = one electron (fishhook). */
  kind: 'pair' | 'single';
  p0: Vec;
  c: Vec;
  p1: Vec;
  line: number;
  src?: ElectronEnd;
  dst?: ElectronEnd;
  /**
   * An electron that goes between an atom and the electrons kept in an electrode: the atom, the
   * electrode, and which of the kept electrons' places it takes or leaves.
   */
  free?: { atom: string; plate: string; slot: number; dir: 'toPlate' | 'fromPlate' };
}

/** Where the i-th electron kept in an electrode is drawn (near the top of the plate, in two columns). */
export function plateSlot(e: { x: number; top: number }, i: number): Vec {
  return { x: e.x - 9 + (i % 2) * 18, y: e.top + 12 + Math.floor(i / 2) * 11 };
}

export type NoteTarget =
  | { kind: 'atom'; id: string }
  | { kind: 'lp'; id: string }
  | { kind: 'bond'; a: string; b: string }
  | { kind: 'group'; ids: string[] }
  /** `ride`: it is said of the first pair of electrons that goes through (StepAnim.carriers), until that is in the membrane. */
  | { kind: 'point'; p: Vec; ride?: boolean };

export interface NoteAnim {
  target: NoteTarget;
  text: string;
}

/** Water molecules streaming along a path (rain soaking through soil pores). */
export interface FlowAnim {
  path: Vec[];
  count: number;
  t0: number;
  t1: number;
  seed: number;
}

/** A photon (drawn as a wavy line, hν) travelling to the molecule that absorbs it. */
export interface PhotonAnim {
  p0: Vec;
  p1: Vec;
  t0: number;
  t1: number;
}

export interface StepAnim {
  index: number;
  text: string;
  line: number;
  endLine: number;
  duration: number;
  before: World;
  /** Topology while electrons are in flight (sources removed, targets not yet formed). */
  mid: World;
  after: World;
  tracks: Map<string, Keyframe[]>;
  arrows: ArrowAnim[];
  /**
   * The change window. Before b0 the things about to change are marked where they are; between
   * b0 and b1 everything changes together (electrons travel, bonds grow or shrink, lone pairs and
   * charges turn over, atoms glide from c0 to c1); after b1 the result holds.
   */
  phase: { b0: number; b1: number; c0: number; c1?: number } | null;
  notes: NoteAnim[];
  focus: Set<string>;
  trails: string[];
  flows: FlowAnim[];
  photons: PhotonAnim[];
  /** Electrons running along the external wire (electrode stage). */
  wires: { path: Vec[]; count: number; t0: number; t1: number; from?: string; to?: string }[];
  /** Vapour bubbles rising through a liquid (boiling). */
  bubbles: { p0: Vec; p1: Vec; r: number; t0: number; t1: number; /** Lifted by the water, not carried (bubbleRise). */ lifted?: boolean }[];
  /** Bonds that change part-way through a step (collective mode): order 0 removes the bond. */
  events: { t: number; a: string; b: string; order: number }[];
  /** Molecule counts over the step (collective mode). */
  tally: { t: number; counts: [string, number][] }[];
  appear: Set<string>;
  lens?: Partial<Lens>;
  /**
   * A net reaction drawn without its mechanism still has a clear outcome for each electron pair:
   * which atoms hold it afterwards. Only the 'pairs' style draws these (as pouches changing ends).
   */
  shifts?: { src: ElectronEnd; dst: ElectronEnd }[];
  /** Atoms that are drawn together in this step: the one that comes (a) and the one it comes to (b). */
  pulls?: { a: string; b: string }[];
  /** Two of the same charge that come near each other in this step and are pushed back: the two atoms that face each other. */
  pushes?: { a: string; b: string; /** They were already as the step began. */ held?: boolean; /** They no longer do: they give way as the step begins. */ ends?: boolean }[];
  /** Wheels of ATP synthases that turn in this step: from what angle, and when each notch begins (enzyme.ts, turnAt). */
  turns?: { name: string; from: number; at: number[] }[];
  /** What a charged particle leaves behind at the membrane (World.left): from `from` on it is there; one that goes with the particle that takes it away, until `to`. */
  left?: { id: string; plus?: boolean; from: number; to?: number; keys: Keyframe[] }[];
  /**
   * Electron pairs that go through a pump and take what is + along: there from `from` to `to`.
   * `go` (relay.ts): which way it is going at each key, and when it is at its place on an atom; what it takes along,
   * from when to when, and when that is torn off.
   */
  carriers?: { from: number; to: number; keys: Keyframe[]; go?: number[]; there?: number; on?: string; takes?: { id: string; from: number; free: number; to: number }[] }[];
  /** What stands when, in a step in which electrons and bonds change one after another (relay.ts, H+ that join an O): each world from `from` on. */
  stages?: { from: number; world: World }[];
  /** CompileOptions.solo. The membrane proteins that have a part in this step. */
  through?: string[];
  /** Energy before and after the step (energy diagram); barrier = height of the hump above `from`. */
  energy?: { from: number; to: number; barrier?: number; unit: string };
  /**
   * Atoms snatched from one molecule by another in this step (see SNATCH): the pair that held the
   * atom lets go first, the atom crosses bare, and the taker's pair closes on it as it lands.
   * `t0`..`t1`: the part of the step in which that happens (the two pairs' part of the change window).
   */
  handed?: { id: string; from: string; to: string; t0: number; t1: number; reach?: ReachKind }[];
  /** The moment (step time) at which the reaction happens: the new bond closes, the two ions touch. */
  strike?: number;
  /**
   * Every change of bonds in this step is one event (CompileOptions.instant): what will change is
   * under strain until the instant, and then pairs, atoms, charge and heat all change at once, by
   * this profile (reachOf). Every pair of the step keeps this one clock.
   */
  instant?: ReachKind;
  /**
   * CompileOptions.even. The moments of that profile in this step, as parts of the change window: the instant has as much of the
   * step as it takes to see it, and nothing has to be slowed down for it. `turns`: Reach.turns.
   */
  even?: { start: number; snap: number; hit: number; turns: number };
  /** CompileOptions.even. The same for electrons that leap one after another: how many turns the window has, and the parts of each at which one leaves and is there. */
  leap?: { n: number; wait: number; land: number };
  /** When the step has several such instants (single electrons that leap one after another): each of them. */
  strikes?: number[];
  /**
   * CompileOptions.follow. The place of each pair in the row in which they set each other off (chainOf):
   * first the electron moves of `arrows` that start and end on atoms, then `shifts`.
   */
  chain?: number[];
  /** CompileOptions.solo. How far into the crossing of one pair the next one is set off, if not NEXT_AT. */
  next?: number;
  /** CompileOptions.follow. The parts of the step in which electrons change place, and how long (s) each is seen to take: in slow motion, unless that is as long as it takes anyway (CompileOptions.even). */
  slow?: { from: number; to: number; seconds: number }[];
  /** Heat given off (negative) or taken in (positive) at `strike`, in kJ per mole of this reaction. */
  heat?: number;
}

/**
 * Where the molecule-count chart of collective mode sits: the stage's top-right corner.
 * Shared by the compiler (molecules keep out of it) and the renderer (draws it there).
 */
export function tallyBox(stageWidth: number): { x: number; y: number; w: number; h: number } {
  const s = stageWidth / 1000;
  const w = 318 * s;
  const h = 104 * s;
  return { x: stageWidth - 20 * s - w, y: 20 * s, w, h };
}

export interface Timeline {
  title: string;
  stage: StageDef;
  initial: World;
  steps: StepAnim[];
  warnings: Diag[];
  /** Compiled with CompileOptions.follow: drawn by the same rules. */
  follow?: boolean;
  /** Compiled with CompileOptions.intact: a pair is drawn as one body from start to end. */
  intact?: boolean;
  /** Compiled with CompileOptions.solo: the pair whose turn it is stands out, and the rest steps back. */
  solo?: boolean;
  /** Compiled with CompileOptions.flow: charge goes through the atoms with the electrons, and pushes off what is in its way. */
  flow?: boolean;
  /** Compiled with CompileOptions.whole: a pair that has been let go keeps clear of the atom it was shared with. */
  whole?: boolean;
  /** Compiled with CompileOptions.magnet: what moves is moved by a force, and turned by it. */
  magnet?: boolean;
  /** Compiled with CompileOptions.even: time runs evenly, also while electrons change place. */
  even?: boolean;
}
