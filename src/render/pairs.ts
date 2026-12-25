/**
 * Electrons drawn as what they are in a Lewis structure: pairs.
 *
 * Every electron pair is one visible thing, a soft "pouch" with its two electrons in it.
 * A pouch held by one atom is a lone pair; a pouch held by two atoms is a bond.
 * A reaction is then shown as it happens: a pouch lets go of one atom or takes hold of
 * another, with the same two electrons in it from start to end. Nothing turns into a line,
 * and no arrow has to be decoded.
 *
 * Single electrons (radicals, redox) are half-size pouches with one electron; an electron
 * that goes from one atom to another flies there as a dot.
 */
import { ELECTRONEGATIVITY, METALS as METAL_ELS, element, isPart } from '../chem/elements';
import { electronDomains } from '../chem/geometry';
import { AFTERGLOW, NEXT_AT, bodyGoes, hopFlight, hopTurn, inTurn, onTurn, plateSlot, reachOf, reachPairs, snatchPairs, trackAt, type ArrowAnim, type ElectronEnd, type StepAnim, type Timeline } from '../engine/timeline';
import { needle } from '../engine/forces';
import { component, formalCharge, type Atom, type World } from '../engine/world';
import { add, clamp, dist, fromAngle, lerp, lerpV, norm, perp, scale, smooth, sub, type Vec } from '../util/math';
import { GIVE_UP, pressedPouch, pullAt, pulledPouch, squeezed, tinted } from './pouch';

export interface PairWin {
  pre: boolean;
  during: boolean;
  post: boolean;
  settle: number;
  prog: number;
  cue: number;
  /** Progress through the change window before easing (0..1). */
  frac: number;
}

export interface PairsInput {
  step: StepAnim | undefined;
  win: PairWin;
  /** The world to draw when nothing is changing (before the change, or after it). */
  topo: World;
  after: World;
  atoms: Atom[];
  pos: Map<string, Vec>;
  isCrowd(a: Atom): boolean;
  opacity(id: string): number;
  /** Electrons on the move are enlarged by this on small screens. */
  eScale: number;
  /** Progress through the step (0..1). */
  t: number;
  /** The stage's electrodes (electrons kept in a plate are drawn near its top). */
  electrodes?: Record<string, { x: number; top: number }>;
  /** A scene about many molecules at once (collisions, counts): molecules are drawn without their electrons. */
  simple?: boolean;
  /** Atoms of molecules and ions that take no part in the scene's reactions: drawn without their electrons. */
  aside?: Set<string>;
  /**
   * Cause and effect: the charge of every atom is worked out, moment by moment, from where the
   * electrons are in their moves (returned as `now`), and what attracts is drawn as a pull.
   */
  cause?: boolean;
  /** The law the charges follow under `cause` (see chargeOn): 'count', or 'firm'. */
  law?: ChargeLaw;
  /** Names this drawing's gradients apart from another drawing's on the same page. */
  uid?: string;
  /**
   * The 'clear' look: pouches are solid shapes with an edge, the pairs of a double or triple bond
   * lie far enough apart that no electron is drawn over an atom, and what attracts is drawn as
   * lines of force rather than as one line.
   */
  clear?: boolean;
  /** What draws what in this step, up to the moment they join (gripsOf). Without it, only what comes nearer in this step. */
  grips?: Grip[];
  /** The scene was compiled with CompileOptions.follow. */
  follow?: boolean;
  /** Ions in a solid whose electrons are drawn all the same (awakeIn). */
  awake?: { now: Set<string>; was: Set<string> };
  /** The scene was compiled with CompileOptions.intact: a pair is one body from start to end (Body). */
  intact?: boolean;
  /** The scene was compiled with CompileOptions.solo: the pair whose turn it is stands out, one after another. */
  solo?: boolean;
  /** The scene was compiled with CompileOptions.flow: charge goes through the atoms with the electrons, and pushes off what is in its way. */
  flow?: boolean;
  /** The scene was compiled with CompileOptions.whole: a pair that has been let go keeps clear of the atom it was shared with. */
  whole?: boolean;
  /** The scene was compiled with CompileOptions.magnet: the electrons of a lone atom swing round to what draws them as soon as it does. */
  magnet?: boolean;
  /** What attracts is told by the pouch of the electrons alone, which is sucked toward the other atom (pouch.ts). Needs `follow`. */
  sucked?: boolean;
}

/**
 * CompileOptions.intact. A pair as one body: a pouch that stands on the atom that holds it, with two
 * electrons in it. Everything about it is told by the same few measures whether it is a lone pair or a
 * strand of a bond, so that on the way from the one to the other each of them goes from its old value to
 * its new one and nothing of the pair is ever anywhere else than on the way.
 */
interface Body {
  /** Where on its atom the pouch stands: the direction from the atom's centre, and how far from it. */
  foot: number;
  far: number;
  /** The way the pouch points, how long it is, and how wide. */
  ang: number;
  long: number;
  wide: number;
  /** How far up the pouch the middle of the two electrons is, and the line on which the two lie. */
  up: number;
  line: number;
  /** Radius of an electron. */
  dot: number;
  /** A single electron has half a pouch: how far this lies to the side, and the electron along `line`. */
  aside: number;
  off: number;
  /** Drawn this much larger: it is the one to follow. */
  big?: number;
}
/** From the line `a` to the line `b` (a line has no front or back) by the shorter way. */
const lineDelta = (a: number, b: number): number => {
  const d = angDelta(a, b);
  return d > Math.PI / 2 ? d - Math.PI : d <= -Math.PI / 2 ? d + Math.PI : d;
};
/** A pouch as it has been drawn, and its electrons: where in the drawing they are, so that a pull can change them. */
interface Drawn {
  foot: Vec;
  end: Vec;
  w: number;
  cls: string;
  op: number;
  edge: number;
  fill: number;
  dots: { at: number; p: Vec; cls: string; op: number; r: number; of: string; by?: number; pair?: number; now?: Vec }[];
}
/** Electrons that may be drawn to another atom: their middle, the way they point, and their pouch (`bulge`: a strand, out of whose side they come). */
interface Seat {
  c: Vec;
  ang: number;
  body?: Drawn;
  /** Where its pouch starts, and how wide that is. */
  foot?: Vec;
  wide?: number;
  /** How many electrons it is (a lone pair: 2). */
  n?: number;
  bulge?: boolean;
  /** How much of the pull shows in this way (1 unless said otherwise). */
  share?: number;
  /** The same pouch drawn once more, beneath: while the pair comes to stand out or steps back. */
  also?: Drawn;
}
/** How far each measure of a Body has gone from its old value to its new one. */
interface BodyWay {
  ang: number;
  long: number;
  up: number;
  line: number;
}

const f1 = (n: number) => n.toFixed(1);
/** Width of a pouch with two electrons, and with one. */
const W2 = 13;
const W1 = 8.5;
/** Width of half a pouch: one of the two electrons of a pair, drawn beside the other. */
const WH = 6.6;
/** How far beyond the atom's edge a lone pouch's electrons sit. */
const OUT = 5.5;
/** Half the distance between the two electrons of a pair. */
const SIDE = 3.3;
const DOT = 2.5;
const FLY = 4.2;

const angOf = (p: Vec, q: Vec) => Math.atan2(q.y - p.y, q.x - p.x);
function angDelta(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
const angDist = (a: number, b: number) => Math.abs(angDelta(a, b));
const angLerp = (a: number, b: number, u: number) => a + angDelta(a, b) * u;
const keyOf = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Sideways offsets of the strands of a bond with n pairs, and how wide each strand is. */
const softOffsets = (n: number): number[] => (n <= 1 ? [0] : n === 2 ? [-5.2, 5.2] : [-8.4, 0, 8.4]);
const softWidth = (n: number): number => (n <= 1 ? W2 : n === 2 ? 8.5 : 6.5);
/*
 * The same in the 'clear' look. A double bond is short: between two C atoms only 8 units are free
 * on the line between them, less than one pair takes up. Off that line the discs curve away, so
 * the two pairs lie apart, each along its own strand, with all four electrons in the open.
 */
const clearOffsets = (n: number): number[] => (n <= 1 ? [0] : n === 2 ? [-7.6, 7.6] : [-9.8, 0, 9.8]);
const clearWidth = (n: number): number => (n <= 1 ? W2 : n === 2 ? 9.6 : 8);
/** Radius of an electron that lies along a strand of a multiple bond ('clear'). */
const DOT_ALONG = 2.3;

/** A lone pouch on an atom: its direction and how many electrons are in it. */
interface Dom {
  angle: number;
  n: number;
}

/*
 * Stability. Which way a lone pair points, which pouch an electron joins, where a charge badge
 * sits: these are decided from the positions stored in the world (no thermal motion, no half-way
 * positions), once, and then only turned with the molecule. Deciding them from the positions of
 * the moment makes them flip between two near-equal choices from one frame to the next.
 */
const adjCache = new WeakMap<World, Map<string, string[]>>();
function adjacency(w: World): Map<string, string[]> {
  let m = adjCache.get(w);
  if (m) return m;
  m = new Map<string, string[]>();
  for (const b of w.bonds.values()) {
    if (b.order <= 0) continue;
    (m.get(b.a) ?? m.set(b.a, []).get(b.a)!).push(b.b);
    (m.get(b.b) ?? m.set(b.b, []).get(b.b)!).push(b.a);
  }
  adjCache.set(w, m);
  return m;
}

/** Lone pouches of an atom, pointing as the world's own coordinates say. */
const domCache = new WeakMap<World, Map<string, Dom[]>>();
function domainsOf(w: World, id: string): Dom[] {
  let m = domCache.get(w);
  if (!m) domCache.set(w, (m = new Map()));
  let d = m.get(id);
  if (d) return d;
  const a = w.atoms.get(id);
  if (!a || a.lp + a.rad <= 0) d = [];
  else {
    const dirs = (adjacency(w).get(id) ?? []).filter((o) => w.atoms.has(o)).map((o) => angOf(a, w.atoms.get(o)!));
    d = electronDomains(a, dirs, a.lp, a.rad, a.face, a.skip ?? 0).map((x) => ({ angle: x.angle, n: x.single ? 1 : 2 }));
  }
  m.set(id, d);
  return d;
}

/** How far the atom's molecule is turned now, compared with the world's coordinates. */
export function turnOf(w: World, id: string, pos: Map<string, Vec>): number {
  const a = w.atoms.get(id);
  const p = pos.get(id);
  if (!a || !p) return 0;
  for (const o of adjacency(w).get(id) ?? []) {
    const wo = w.atoms.get(o);
    const po = pos.get(o);
    if (wo && po) return angDelta(angOf(a, wo), angOf(p, po));
  }
  return 0;
}

/**
 * CompileOptions.intact. Where the direction `ang` of an atom (by the world's coordinates) is now. A lone pair stays
 * between the same two bonds: while these swing toward each other or apart, it keeps its share of the room.
 */
export function aimOf(w: World, id: string, ang: number, pos: Map<string, Vec>): number {
  const turn = turnOf(w, id, pos);
  const [a, p] = [w.atoms.get(id), pos.get(id)];
  if (!a || !p) return ang + turn;
  const at: { from: number; off: number }[] = [];
  for (const o of adjacency(w).get(id) ?? []) {
    const [wo, po] = [w.atoms.get(o), pos.get(o)];
    if (!wo || !po) continue;
    // (Counted from `ang` round the atom.)
    const from = ((angOf(a, wo) - ang) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    at.push({ from, off: angDelta(angOf(a, wo) + turn, angOf(p, po)) });
  }
  if (at.length < 2) return ang + turn;
  at.sort((x, y) => x.from - y.from);
  const [next, last] = [at[0], at[at.length - 1]];
  const back = 2 * Math.PI - last.from;
  return ang + turn + (next.off * back + last.off * next.from) / Math.max(1e-6, back + next.from);
}

/**
 * CompileOptions.solo. The pairs an atom keeps while its molecule is bent into a new shape: which old place becomes which
 * new one, and how far round that is, seen with the atom's bonds held where the step ends. They keep the order in
 * which they stand round the atom, so that none has to pass over another.
 */
const roundCache = new WeakMap<StepAnim, Map<string, { from: number; to: number; by: number; n: number }[] | null>>();
function goRound(B: World, A: World, id: string, was: Dom[], is: Dom[]): { from: number; to: number; by: number; n: number }[] | null {
  if (was.length !== is.length) return null;
  const end = new Map([...A.atoms].map(([k, a]) => [k, { x: a.x, y: a.y }] as const));
  const wrap = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const x = was.map((d) => ({ ...d, at: aimOf(B, id, d.angle, end) })).sort((p, q) => wrap(p.at) - wrap(q.at));
  const y = [...is].sort((p, q) => wrap(p.angle) - wrap(q.angle));
  let best = { cost: Infinity, sh: 0 };
  for (let sh = 0; sh < x.length; sh++) {
    let cost = 0;
    x.forEach((d, i) => (cost += angDist(d.at, y[(i + sh) % y.length].angle) ** 2 + (d.n === y[(i + sh) % y.length].n ? 0 : 100)));
    if (cost < best.cost) best = { cost, sh };
  }
  return x.map((d, i) => ({ from: d.angle, to: y[(i + best.sh) % y.length].angle, by: angDelta(d.at, y[(i + best.sh) % y.length].angle), n: d.n }));
}

/**
 * The lone electrons of an atom for the 'lines' style, steady in the same way: their directions are
 * read from the world's own coordinates and turned with the molecule. `counts` draws another
 * number of electrons than the world's atom has (the 'lines' style draws the electrons an atom
 * keeps in the middle of a step around the bonds it has at the end).
 */
const countCache = new WeakMap<World, Map<string, Dom[]>>();
export function stableDomains(
  w: World,
  id: string,
  pos: Map<string, Vec>,
  counts?: { lp: number; rad: number; face?: number; skip?: number },
): { angle: number; single: boolean }[] {
  const a = w.atoms.get(id);
  if (!a) return [];
  let doms: Dom[];
  if (!counts || (counts.lp === a.lp && counts.rad === a.rad && (counts.skip ?? 0) === (a.skip ?? 0) && counts.face === a.face)) doms = domainsOf(w, id);
  else {
    const key = `${id}|${counts.lp}|${counts.rad}|${counts.skip ?? 0}|${counts.face ?? ''}`;
    let m = countCache.get(w);
    if (!m) countCache.set(w, (m = new Map()));
    let d = m.get(key);
    if (!d) {
      const dirs = (adjacency(w).get(id) ?? []).filter((o) => w.atoms.has(o)).map((o) => angOf(a, w.atoms.get(o)!));
      d = counts.lp + counts.rad <= 0 ? [] : electronDomains(a, dirs, counts.lp, counts.rad, counts.face, counts.skip ?? 0).map((x) => ({ angle: x.angle, n: x.single ? 1 : 2 }));
      m.set(key, d);
    }
    doms = d;
  }
  const turn = turnOf(w, id, pos);
  return doms.map((d) => ({ angle: d.angle + turn, single: d.n === 1 }));
}

/**
 * Electrons half-way between two arrangements around the same atom: each one turns from its old
 * direction to the nearest new one. Null when the two do not have the same electrons.
 */
export function blendDomains(
  from: { angle: number; single: boolean }[],
  to: { angle: number; single: boolean }[],
  u: number,
): { angle: number; single: boolean }[] | null {
  const n = from.length;
  if (n !== to.length) return null;
  if (!n) return [];
  const x = [...from].sort((p, q) => p.angle - q.angle);
  const y = [...to].sort((p, q) => p.angle - q.angle);
  let best = 0;
  let bestCost = Infinity;
  for (let sh = 0; sh < n; sh++) {
    let cost = 0;
    for (let i = 0; i < n; i++) cost += angDist(x[i].angle, y[(i + sh) % n].angle) + (x[i].single === y[(i + sh) % n].single ? 0 : 100);
    if (cost < bestCost) {
      bestCost = cost;
      best = sh;
    }
  }
  if (bestCost >= 100) return null;
  return x.map((d, i) => ({ angle: angLerp(d.angle, y[(i + best) % n].angle, u), single: d.single }));
}

/**
 * A direction around an atom that is clear of its bonds and lone pouches (for the charge badge
 * and the oxidation number), decided in the world's coordinates and turned with the molecule.
 */
const freeCache = new WeakMap<World, Map<string, number>>();
export function stableFreeAngle(w: World, id: string, pos: Map<string, Vec>, extra: number[] = [], prefer = -Math.PI / 4): number {
  const a = w.atoms.get(id);
  if (!a) return prefer;
  const turn = turnOf(w, id, pos);
  const ex = extra.map((x) => x - turn);
  const key = `${id}|${prefer.toFixed(2)}|${ex.map((x) => x.toFixed(1)).join(',')}`;
  let m = freeCache.get(w);
  if (!m) freeCache.set(w, (m = new Map()));
  let best = m.get(key);
  if (best === undefined) {
    const nb = (adjacency(w).get(id) ?? []).filter((o) => w.atoms.has(o)).map((o) => angOf(a, w.atoms.get(o)!));
    const taken = [...nb, ...domainsOf(w, id).map((d) => d.angle), ...ex].map((x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)).sort((p, q) => p - q);
    if (!taken.length) best = prefer;
    else {
      // The middle of the widest gap. Among equal gaps: the first one going round from the atom's
      // first bond (so that the choice turns with the molecule), or, for an atom without bonds,
      // the one nearest the preferred direction.
      const ref = nb.length ? ((nb[0] % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) : null;
      let bestGap = -1;
      let bestRank = Infinity;
      best = prefer;
      taken.forEach((t0, i) => {
        const t1 = i + 1 < taken.length ? taken[i + 1] : taken[0] + 2 * Math.PI;
        const gap = t1 - t0;
        const mid = t0 + gap / 2;
        const rank = ref !== null ? (((mid - ref) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) : angDist(mid, prefer);
        if (gap > bestGap + 1e-6 || (Math.abs(gap - bestGap) <= 1e-6 && rank < bestRank)) {
          bestGap = gap;
          bestRank = rank;
          best = mid;
        }
      });
    }
    m.set(key, best);
  }
  return best + turn;
}

/** Where along a–b the shared electrons sit: nearer the atom that pulls them harder. */
function shareAt(a: Atom, b: Atom): number {
  const ea = ELECTRONEGATIVITY[a.el] ?? 2.2;
  const eb = ELECTRONEGATIVITY[b.el] ?? 2.2;
  return 0.5 + 0.22 * clamp((eb - ea) / 1.4, -1, 1);
}

/** (flow) An atom that electrons are going through: its charge along the line of their way, evenly from the far side (0) to the side at `ang`. */
export interface Tide {
  ang: number;
  q: number[];
}
/**
 * (whole) An atom whose electrons are drawn to one side of it, or driven there: toward `ang`, as strongly as `by` (0: evenly
 * spread, 1: as far as they go). How many it has is another matter (PairsOutput.now): this only says where on the atom they are.
 */
export interface Lean {
  ang: number;
  by: number;
  /** Where its own electrons go out into their pouch or come in from it, its edge is open: in which direction, how wide to each side, how far (0–1). */
  mouths: { ang: number; half: number; open: number }[];
}
/** What part of its turn a pair has used when it has gone the part `done` of its way (it sets out gently and comes to rest gently). */
const spent = (done: number): number => 0.5 - Math.sin(Math.asin(1 - 2 * clamp(done, 0, 1)) / 3);
/** How far a pouch that is sucked to an atom has closed on it, when its pair has gone the part `done` of its way: evenly over nearly all of its turn, so that the eye can follow. */
const closes = (done: number): number => smooth(clamp((spent(done) - 0.12) / 0.8, 0, 1));
/** (whole) How far the charge of a leaping electron has left the one atom and come to the other, when it has used the part `x` of its leap (timeline.ts, hopTurn). */
const leapt = (x: number) => ({ leave: smooth(clamp(x / 0.65, 0, 1)), arrive: smooth(clamp((x - 0.4) / 0.6, 0, 1)) });
/** (whole) How far the pull alone draws the electrons of an atom to the side of its pair, and how far it drives those of the other atom away from that. */
const DRAWN = 0.5, DRIVEN = 0.34;
/** (flow) How wide the front is with which electrons go through an atom, as a part of the atom. */
const FRONT = 0.8;
/** (flow) How much of the front, which stands at `p` (0: not yet in, 1: right through), is over a place; `along`: 1 on the side it comes in by, −1 on the far side. */
const covered = (p: number, along: number): number => smooth(clamp((p * (1 + FRONT) - (1 - along) / 2) / FRONT, 0, 1));
/** (flow) Where the front stands when the part g of the charge is in: the colour of the whole atom, taken together, is its charge at any moment. */
const FRONT_AT: number[] = (() => {
  const xs = Array.from({ length: 41 }, (_, i) => -1 + (2 * (i + 0.5)) / 41), wide = xs.map((x) => Math.sqrt(1 - x * x)), all = wide.reduce((s, w) => s + w, 0);
  const mean = (p: number) => xs.reduce((s, x, i) => s + wide[i] * covered(p, x), 0) / all;
  return Array.from({ length: 65 }, (_, i) => {
    let [lo, hi] = [0, 1];
    for (let k = 0; k < 24; k++) mean((lo + hi) / 2) < i / 64 ? (lo = (lo + hi) / 2) : (hi = (lo + hi) / 2);
    return i === 0 ? 0 : i === 64 ? 1 : (lo + hi) / 2;
  });
})();
const frontAt = (g: number): number => {
  const x = clamp(g, 0, 1) * 64, i = Math.min(63, Math.floor(x));
  return lerp(FRONT_AT[i], FRONT_AT[i + 1], x - i);
};

/** In which direction from the middle of an atom of radius r a pouch that starts at `foot` (seen from there) and points to `ang` goes through its edge. */
const rimOf = (foot: Vec, ang: number, r: number): number => {
  const u = fromAngle(ang), along = foot.x * u.x + foot.y * u.y, in2 = along * along - foot.x * foot.x - foot.y * foot.y + r * r;
  const on = add(foot, scale(u, in2 > 0 ? Math.sqrt(in2) - along : 0));
  return Math.atan2(on.y, on.x);
};

export interface PairsOutput {
  /** Drawn under the atoms: the pouches. */
  under: string[];
  /** Drawn over the atoms: the electrons. */
  over: string[];
  /** Charges of atoms that change one electron at a time, at this moment. */
  charges?: Map<string, number>;
  /** (whole) The same as it goes over: between two whole numbers as long as an electron is between two atoms. */
  held?: Map<string, number>;
  /** Directions around those atoms that pouches occupy, for the charge badge to keep clear of. */
  avoid?: Map<string, number[]>;
  /** Electrodes: how many more (or fewer) electrons a plate keeps at this moment than before the step. */
  plate?: Map<string, number>;
  /** The charge to draw on each atom at this moment, following the electrons (only with `cause`, while they move). */
  now?: Map<string, number>;
  /** How far the change of bonds has come at this moment (0..1), while electrons move. */
  turn?: number;
  /** (flow) The atoms that electrons are going through at this moment. */
  tide?: Map<string, Tide>;
  /** (whole) The atoms whose electrons are off to one side at this moment. */
  lean?: Map<string, Lean>;
  /** (solo) How far the charge of these atoms together has become what the change makes it (0..1): with the last pair that comes to them or goes. Null: none does. */
  told?: (ids: string[]) => number | null;
}

/**
 * The atoms of molecules and ions that take no part in any reaction of a scene (the sulfate ions
 * of a cell, say). Their electrons are not drawn: every dot on the stage should be one that
 * matters to what happens. Empty for a scene without reactions, where nothing competes for the eye.
 */
const asideCache = new WeakMap<Timeline, Set<string>>();
export function bystanders(tl: Timeline): Set<string> {
  let out = asideCache.get(tl);
  if (out) return out;
  out = new Set<string>();
  asideCache.set(tl, out);
  if (!tl.steps.some((s) => s.arrows.length > 0 || !!s.shifts?.length)) return out;
  const active = new Set<string>();
  const mark = (w: World, id: string | undefined) => {
    if (id && w.atoms.has(id)) for (const x of component(w, id)) active.add(x);
  };
  for (const s of tl.steps) {
    const ends: (string | undefined)[] = [];
    for (const ar of s.arrows) ends.push(ar.src?.a, ar.src?.b, ar.dst?.a, ar.dst?.b, ar.free?.atom);
    for (const sh of s.shifts ?? []) ends.push(sh.src.a, sh.src.b, sh.dst.a, sh.dst.b);
    for (const pl of s.pulls ?? []) ends.push(pl.a, pl.b);
    // Anything whose electrons or bonds are different after the step took part in it as well.
    for (const [id, a] of s.after.atoms) {
      const b = s.before.atoms.get(id);
      if (b && (b.lp !== a.lp || b.rad !== a.rad)) ends.push(id);
    }
    for (const [k, bd] of s.after.bonds) if ((s.before.bonds.get(k)?.order ?? 0) !== bd.order) ends.push(bd.a, bd.b);
    for (const [k, bd] of s.before.bonds) if (!s.after.bonds.has(k)) ends.push(bd.a, bd.b);
    for (const id of ends) {
      mark(s.before, id);
      mark(s.after, id);
    }
  }
  const all = new Map<string, Atom>(tl.initial.atoms);
  for (const s of tl.steps) for (const [id, a] of s.after.atoms) all.set(id, a);
  for (const [id, a] of all) if (!active.has(id) && !a.crowd && !a.lattice) out.add(id);
  return out;
}

/** Two atoms that draw each other, as it stands when a step begins. */
export interface Grip {
  a: string;
  b: string;
  /** -1: a has the electrons to spare and b is short of them; +1: the other way round. */
  sign: 1 | -1;
  /** A small − or + is written beside it: it has a partial charge, which no ion's sign says. */
  markA: boolean;
  markB: boolean;
  /** How hard they draw each other when they are all but touching (1: two ions of one charge each, or more). */
  force: number;
  /** They have drawn each other since an earlier step. */
  held: boolean;
  /** There only from the instant of this step on: the electrons that went over made the two opposite in charge. */
  born?: boolean;
  /** What ends it in this step: the event in which the two join, electrons that go over one by one, or becoming one solid. */
  ends: 'event' | 'hop' | 'solid' | null;
  /** How many lines it is drawn with (CompileOptions.follow). By the size of the two charges alone: it does not change as they move. */
  lines: number;
  /** The lone pair (or electron) it starts from: its direction in the world before or after the step. None: from the atom's edge. */
  seat: { after: boolean; angle: number; n: number } | null;
  /** On which side of the line, seen along it from − to +, there is room for the small sign at each end. */
  room: { neg: 1 | -1; pos: 1 | -1 };
}

/** How many lines a pull between charges of these sizes has. (0.4 stands for a partial charge.) */
export function pullLines(p: number, q: number): number {
  const s = Math.sqrt(p * q);
  return s < 0.5 ? 2 : s < 0.95 ? 3 : s < 1.2 ? 4 : s < 1.8 ? 5 : 6;
}

/** Where a pull starts and where there is room for its signs, as it stands in the world w. */
function seated(w: World, neg: string, pos: string, after: boolean): Pick<Grip, 'seat' | 'room'> {
  const [n, p] = [w.atoms.get(neg), w.atoms.get(pos)];
  if (!n || !p) return { seat: null, room: { neg: 1, pos: 1 } };
  const doms = w.atoms.get(neg)!.lattice ? [] : domainsOf(w, neg);
  const want = angOf(n, p);
  let best = doms.length ? doms.reduce((m, d) => (angDist(d.angle, want) < angDist(m.angle, want) ? d : m), doms[0]) : null;
  // (An ion with pairs all round, none of which faces the other: it draws with the whole of its edge.)
  if (best && doms.length > 2 && angDist(best.angle, want) > ((adjacency(w).get(neg) ?? []).length ? 1.3 : 0.6)) best = null;
  const rn = element(n.el).r, rp = element(p.el).r;
  const root = best ? add(n, fromAngle(best.angle, rn + OUT)) : add(n, fromAngle(want, rn));
  const near = [...w.atoms.values()].filter((x) => !x.gone && !x.crowd && dist(x, lerpV(n, p, 0.5)) < 160);
  const tips = [n, p].flatMap((x) => domainsOf(w, x.id).filter((d) => x !== n || d !== best).map((d) => add(x, fromAngle(d.angle, element(x.el).r + OUT))));
  const free = (q: Vec) => Math.min(24, ...near.map((x) => dist(x, q) - element(x.el).r), ...tips.map((x) => dist(x, q) - 6));
  const side = (at: (s: 1 | -1) => Vec): 1 | -1 => {
    const [a, b] = [at(1), at(-1)];
    const [x, y] = [free(a), free(b)];
    return Math.abs(x - y) > 2 ? (x > y ? 1 : -1) : a.y < b.y ? 1 : -1;
  };
  return {
    seat: best ? { after, angle: best.angle, n: best.n } : null,
    room: {
      neg: side((s) => (best ? besideSeat(root, best.angle, s) : besideRim(n, rn, want, s))),
      pos: side((s) => besideRim(p, rp, angOf(p, root), s)),
    },
  };
}
/** The place of a small sign beside a lone pair that points along `ang`, and beside the spot of an atom's edge that lies in the direction `ang`. */
const besideSeat = (c: Vec, ang: number, s: number): Vec => add(add(c, fromAngle(ang + (s * Math.PI) / 2, W2 / 2 + 8)), fromAngle(ang, 1));
const besideRim = (p: Vec, r: number, ang: number, s: number): Vec => add(p, fromAngle(ang + s * clamp(15 / (r + 8), 0.6, 1.25), r + 8.5));

/**
 * What draws what, for every step of a scene. A pull does not belong to the step in which one comes to
 * the other: it is there as long as the two charges face each other, the stronger the nearer they are,
 * and it is over when the electrons it draws have gone over. So it lasts through the steps after an
 * approach, up to the instant of the reaction; and two that react have it whether or not the
 * script had one come to the other first.
 */
const gripCache = new WeakMap<Timeline, Grip[][]>();
export function gripsOf(tl: Timeline): Grip[][] {
  let all = gripCache.get(tl);
  if (all) return all;
  all = [];
  let carried: { a: string; b: string }[] = [];
  const en = (w: World, id: string) => ELECTRONEGATIVITY[w.atoms.get(id)?.el ?? ''] ?? 2.2;
  for (const s of tl.steps) {
    const w = s.before;
    const adj = adjacency(w);
    const lean = (x: Atom): { sign: number; mark: boolean; q: number } => {
      const own = formalCharge(w, x);
      const ion = Math.abs(component(w, x.id).reduce((sum, id) => sum + formalCharge(w, w.atoms.get(id)!), 0));
      // (An ion has its sign written beside it already; a charge inside a molecule that is neutral as a whole has none.)
      if (own) return { sign: Math.sign(own), mark: !!tl.follow && !ion, q: Math.max(1, ion) };
      const near = adj.get(x.id) ?? [];
      if (near.some((o) => en(w, o) - en(w, x.id) >= 0.4)) return { sign: 1, mark: true, q: ion || 0.4 };
      if (x.lp > 0 || x.rad > 0) return { sign: -1, mark: x.lp > 0 && en(w, x.id) >= 2.5, q: ion || 0.4 };
      // (The second pair of a double bond lies open to what is short of electrons.)
      if (near.some((o) => (w.bonds.get(keyOf(o, x.id))?.order ?? 0) >= 2)) return { sign: -1, mark: false, q: 0.4 };
      return { sign: 0, mark: false, q: 0 };
    };
    const inOne = [...w.crystals.values()].map((ids) => new Set(ids));
    const moves = s.events.length ? [] : [...s.arrows.filter((ar) => ar.src && ar.dst).map((ar) => ({ src: ar.src!, dst: ar.dst! })), ...(s.shifts ?? [])];
    const stirred = new Set<string>();
    for (const m of moves) for (const e of [m.src, m.dst]) for (const id of [e.a, e.b]) if (id) stirred.add(id);
    const now = new Map<string, Grip>();
    // (In an approach the two face each other at its end; once they do, it is as it stands when the step begins.)
    const seat = (a: string, b: string, sign: number, after: boolean): Pick<Grip, 'seat' | 'room'> => {
      const [neg, plus] = sign < 0 ? [a, b] : [b, a];
      const got = seated(after ? s.after : w, neg, plus, after);
      // (Joined on the way, at a moment of its own: what draws it is the pair that it will share, as that pair lies until then.)
      if (s.stages && (s.after.bonds.get(keyOf(a, b))?.order ?? 0) > 0) {
        const till = s.stages.filter((x) => !((x.world.bonds.get(keyOf(a, b))?.order ?? 0) > 0)).at(-1)?.world ?? w;
        const way = angOf(s.after.atoms.get(neg)!, s.after.atoms.get(plus)!);
        const d = domainsOf(till, neg).filter((x) => x.n === 2).sort((p, q) => angDist(p.angle, way) - angDist(q.angle, way))[0];
        if (d) return { ...got, seat: { after: false, angle: d.angle, n: 2 } };
      }
      return got;
    };
    const put = (a: string, b: string, held: boolean, hop = false) => {
      const key = keyOf(a, b);
      const [x, y] = [w.atoms.get(a), w.atoms.get(b)];
      if (now.has(key) || !x || !y || x.gone || y.gone || (w.bonds.get(key)?.order ?? 0) > 0 || inOne.some((c) => c.has(a) && c.has(b))) return;
      const [p, q] = [lean(x), lean(y)];
      if (p.sign * q.sign !== -1) {
        // (Follow: an electron without a partner is drawn to the other atom's nucleus, charged or not. That is why a radical goes for what it meets.)
        if (!tl.follow) return;
        // (Of two that pull very unequally only the weaker one's electron goes anywhere: Na's to Cl, not Cl's to Na.)
        const drawnTo = (n: Atom, o: Atom) => n.rad > 0 && en(w, n.id) - en(w, o.id) < 1.5;
        for (const [n, o] of [[x, y], [y, x]]) if (drawnTo(n, o) && !now.has(`${n.id}>${o.id}`)) now.set(`${n.id}>${o.id}`, {
          a: n.id, b: o.id, sign: -1, markA: false, markB: false, held, force: 0.67, lines: drawnTo(o, n) ? 1 : 2,
          ...seat(n.id, o.id, -1, !held && s.tracks.size > 0 && !stirred.has(a) && !stirred.has(b)),
          ends: hop ? 'hop' : stirred.has(a) || stirred.has(b) ? 'event' : null,
        });
        return;
      }
      // (Follow: an ion in a solid has no sign of its own, so it gets one here.)
      const bare = (id: string, mark: boolean) => mark || (!!tl.follow && inOne.some((c) => c.has(id)) && !w.atoms.get(id)!.lattice);
      const turns = !held && s.tracks.size > 0 && !stirred.has(a) && !stirred.has(b);
      now.set(key, {
        a, b, sign: p.sign as 1 | -1, markA: bare(a, p.mark), markB: bare(b, q.mark), held,
        force: Math.min(1.15, 0.55 + 0.3 * Math.sqrt(p.q * q.q)),
        lines: pullLines(p.q, q.q), ...seat(a, b, p.sign, turns),
        ends: hop ? 'hop' : stirred.has(a) || stirred.has(b) ? 'event' : [...s.after.crystals.values()].some((c) => c.includes(a) && c.includes(b)) ? 'solid' : null,
      });
    };
    const hops = moves.filter((m) => m.src.kind !== 'bond' && m.dst.kind === 'atom' && m.dst.a !== m.src.a);
    const isHop = (a: string, b: string) => hops.some((m) => keyOf(m.src.a, m.dst.a) === keyOf(a, b));
    for (const p of carried) put(p.a, p.b, true, isHop(p.a, p.b));
    for (const p of s.pulls ?? []) put(p.a, p.b, false, isHop(p.a, p.b));
    for (const m of moves) if (m.dst.kind === 'bond') put(m.dst.a, m.dst.b!, false);
    for (const m of hops) put(m.src.a, m.dst.a, false, true);
    for (const m of hops) {
      const [x, y] = [s.after.atoms.get(m.src.a), s.after.atoms.get(m.dst.a)];
      const key = keyOf(m.src.a, m.dst.a);
      if (!x || !y || now.has(key) || (s.after.bonds.get(key)?.order ?? 0) > 0) continue;
      const [p, q] = [formalCharge(s.after, x), formalCharge(s.after, y)];
      if (p <= 0 || q >= 0) continue;
      now.set(key, { a: x.id, b: y.id, sign: 1, markA: false, markB: false, held: false, born: true, ends: null, force: Math.min(1.15, 0.55 + 0.3 * Math.sqrt(-p * q)), lines: pullLines(p, -q), ...seat(x.id, y.id, 1, true) });
    }
    // One charge has only so much pull: several that are drawn to it at a time share it.
    const claims = new Map<string, number>();
    for (const g of now.values()) for (const id of [g.a, g.b]) claims.set(id, (claims.get(id) ?? 0) + 1);
    for (const g of now.values()) {
      const n = Math.max(claims.get(g.a)!, claims.get(g.b)!);
      g.force /= Math.sqrt(n);
      if (n > 2) g.lines = 2;
    }
    all.push([...now.values()]);
    carried = [...now.values()].filter((g) => {
      const [x, y] = [s.after.atoms.get(g.a), s.after.atoms.get(g.b)];
      return !g.ends && !!x && !!y && !x.gone && !y.gone && dist(x, y) - element(x.el).r - element(y.el).r < 70;
    });
  }
  gripCache.set(tl, all);
  return all;
}

/**
 * Ions packed in a solid whose electrons are drawn in this step all the same (CompileOptions.follow), and
 * those whose electrons were drawn in the step before: the atoms whose pair draws something to it, or goes over.
 */
const awakeCache = new WeakMap<Timeline, Set<string>[]>();
export function awakeIn(tl: Timeline, k: number): { now: Set<string>; was: Set<string> } {
  let all = awakeCache.get(tl);
  if (!all) {
    const grips = gripsOf(tl);
    all = tl.steps.map((s, j) => {
      const out = new Set(grips[j].map((g) => (g.sign < 0 ? g.a : g.b)));
      for (const ar of s.events.length ? [] : [...s.arrows, ...(s.shifts ?? [])]) for (const e of [ar.src, ar.dst]) for (const id of [e?.a, e?.b]) if (id) out.add(id);
      // (intact: the whole ion, or its other atoms would look as if they had no electrons.)
      if (tl.intact) for (const id of [...out]) if (s.before.atoms.has(id)) component(s.before, id).forEach((x) => out.add(x));
      return out;
    });
    awakeCache.set(tl, all);
  }
  return { now: all[k] ?? new Set(), was: all[k - 1] ?? new Set() };
}

/**
 * How much charge to draw on each atom (the 'glow' look). Not a computed charge distribution: a
 * steady rule of thumb that depends only on the bond graph, so it never flickers. It starts from
 * the formal charges and corrects the three places where formal charge misleads the eye:
 *
 *  - Equal atoms get equal charge. The O atoms of a carboxylate, carbonate, sulfate or phosphate
 *    that are bonded to nothing but the central atom share their formal charge and their bond
 *    order evenly, whichever of them the Lewis structure happens to give the double bond to.
 *  - The + of H3O+ or NH4+ is not on the O or N. It is spread over the H atoms bonded to it.
 *  - Bond electrons lean towards the atom that holds them harder (O in water a little negative,
 *    its H atoms a little positive). A lean too small to show (C–H) is left out at both ends, so
 *    that it cannot tint one atom alone. A coordinate bond gets no lean: its formal charges
 *    already put the whole pair on the donor.
 *
 * The sum over a molecule is always its charge.
 */
const drawnCache = new WeakMap<World, Map<string, number>>();
const countCacheQ = new WeakMap<World, Map<string, number>>();
const firmCacheQ = new WeakMap<World, Map<string, number>>();
/**
 * The lean of a carbon–halogen bond, at least. Electronegativity alone underrates these bonds:
 * by their measured dipoles C–Cl and C–Br are about as polar as C–F (1.4–1.5 D), which over the
 * bond's length is 0.15–0.2 of an electron. Without this the C of CH3Br, which the text calls a
 * little positive (and which is why anything attacks it), would show no charge at all.
 */
const HALOGEN_LEAN = 0.2;
const HALOGENS = new Set(['F', 'Cl', 'Br', 'I']);
/**
 * `spread` (the earlier look): the + of H3O+ or NH4+ is drawn on its H atoms. Without it the one
 * law is electron bookkeeping: an atom is as positive as the electrons it has given into bonds,
 * plus the lean. That is what lets the light follow the electrons as they move.
 * `firm` (with the bookkeeping law): carbon–halogen bonds lean at least HALOGEN_LEAN.
 */
function drawnCharges(w: World, spread = true, firm = false): Map<string, number> {
  const cache = spread ? drawnCache : firm ? firmCacheQ : countCacheQ;
  let out = cache.get(w);
  if (out) return out;
  out = new Map<string, number>();
  cache.set(w, out);
  const adj = adjacency(w);
  const f = new Map<string, number>();
  const order = new Map<string, number>();
  for (const a of w.atoms.values()) if (!a.crowd) f.set(a.id, formalCharge(w, a));
  for (const [k, b] of w.bonds) order.set(k, b.order);
  const real = (el: string) => el in ELECTRONEGATIVITY && !isPart(el);
  // Equal O atoms around one centre.
  for (const z of w.atoms.values()) {
    if (z.crowd) continue;
    const ends = (adj.get(z.id) ?? []).filter((o) => {
      const t = w.atoms.get(o);
      return !!t && t.el === 'O' && (adj.get(o) ?? []).length === 1 && !w.bonds.get(keyOf(z.id, o))?.dative;
    });
    if (ends.length < 2) continue;
    const fm = ends.reduce((sum, o) => sum + (f.get(o) ?? 0), 0) / ends.length;
    const bm = ends.reduce((sum, o) => sum + (order.get(keyOf(z.id, o)) ?? 1), 0) / ends.length;
    for (const o of ends) {
      f.set(o, fm);
      order.set(keyOf(z.id, o), bm);
    }
  }
  // A positive centre with H atoms on it: the charge is drawn on the H atoms.
  for (const x of w.atoms.values()) {
    const fx = f.get(x.id) ?? 0;
    if (!spread || x.crowd || fx <= 0 || METAL_ELS.has(x.el)) continue;
    const hs = (adj.get(x.id) ?? []).filter((o) => w.atoms.get(o)?.el === 'H');
    if (!hs.length) continue;
    for (const h of hs) f.set(h, (f.get(h) ?? 0) + fx / hs.length);
    f.set(x.id, 0);
  }
  for (const [id, v] of f) out.set(id, v);
  for (const [k, b] of w.bonds) {
    const A = w.atoms.get(b.a);
    const Z = w.atoms.get(b.b);
    if (!A || !Z || A.crowd || Z.crowd || b.dative || !real(A.el) || !real(Z.el)) continue;
    let unit = 0.25 * clamp(((ELECTRONEGATIVITY[Z.el] ?? 2.2) - (ELECTRONEGATIVITY[A.el] ?? 2.2)) / 1.5, -1, 1);
    if (firm && !spread) {
      if (A.el === 'C' && HALOGENS.has(Z.el)) unit = Math.max(unit, HALOGEN_LEAN);
      else if (Z.el === 'C' && HALOGENS.has(A.el)) unit = Math.min(unit, -HALOGEN_LEAN);
    }
    if (Math.abs(unit) < 0.07) continue;
    const t = unit * (order.get(k) ?? b.order);
    out.set(A.id, (out.get(A.id) ?? 0) + t);
    out.set(Z.id, (out.get(Z.id) ?? 0) - t);
  }
  // A piece of metal shares its electrons, so it shares what it is short of: the charge of its
  // atoms is that of the piece, spread over all of them (not one atom far from where an electron left).
  if (!spread) poolMetal(w, out);
  return out;
}
/** Spread the charge of each piece of metal evenly over its atoms. */
function poolMetal(w: World, q: Map<string, number>): void {
  for (const ids of w.crystals.values()) {
    const metal = ids.filter((id) => w.atoms.get(id)?.lattice && q.has(id));
    if (metal.length < 2) continue;
    const mean = metal.reduce((sum, id) => sum + q.get(id)!, 0) / metal.length;
    for (const id of metal) q.set(id, mean);
  }
}
/**
 * The charge to draw on an atom of the solvent, which drawnCharges leaves out: what the lean of its
 * bonds makes it (in water O a little −, H a little +).
 */
export function leanOn(w: World, a: Atom): number {
  let q = formalCharge(w, a);
  const e = (el: string) => ELECTRONEGATIVITY[el] ?? 2.2;
  for (const o of adjacency(w).get(a.id) ?? []) {
    const b = w.atoms.get(o);
    if (b) q += 0.25 * clamp((e(b.el) - e(a.el)) / 1.5, -1, 1) * (w.bonds.get(keyOf(a.id, o))?.order ?? 1);
  }
  return q;
}
export type ChargeLaw = 'spread' | 'count' | 'firm';
export function chargeOn(w: World, a: Atom, law: ChargeLaw = 'spread'): number {
  return drawnCharges(w, law === 'spread', law === 'firm').get(a.id) ?? 0;
}

/**
 * What makes a solid read as a solid: its particles lie on one body. An ionic solid gets a pale
 * angular slab behind its ions, a piece of metal one smooth surface around its atoms. The slab is
 * a mark for "these belong to one solid", from the first pair on; it grows as ions join and
 * shrinks as they leave. It is not a crystal face, and it draws no bond between the ions.
 * `skip`: solids the stage draws itself (electrode plates).
 * `prog`: how far the step's change has come (0..1), for atoms that become part of a solid where they are.
 */
export function drawSolids(before: World, after: World, pos: Map<string, Vec>, prog: number, skip: (name: string) => boolean): string[] {
  const back: string[] = [];
  const front: string[] = [];
  const names = new Set([...before.crystals.keys(), ...after.crystals.keys()]);
  for (const name of names) {
    if (skip(name) || name === 'ice') continue;
    const inB = new Set(before.crystals.get(name) ?? []);
    const inA = new Set(after.crystals.get(name) ?? []);
    const ids = [...new Set([...inB, ...inA])].filter((id) => pos.has(id));
    if (!ids.length) continue;
    const atomOf = (id: string) => after.atoms.get(id) ?? before.atoms.get(id)!;
    // How firmly a particle is in the solid at this moment: fully while it is a member before and
    // after; one that arrives counts as it nears its place, one that leaves until it has moved off.
    const hold = (id: string, home: World, reach: number): number => {
      if (inB.has(id) && inA.has(id)) return 1;
      const h = home.atoms.get(id);
      const p = pos.get(id);
      if (!h || !p) return 0;
      return clamp(1.3 - dist(p, h) / reach, 0, 1);
    };
    const metal = ids.some((id) => before.atoms.get(id)?.lattice || after.atoms.get(id)?.lattice);
    if (metal) {
      // Only atoms that are metal (not ions resting against the piece) are inside the surface.
      const whole: { p: Vec; r: number }[] = [];
      for (const id of ids) {
        const a = atomOf(id);
        const wasMetal = !!before.atoms.get(id)?.lattice && inB.has(id);
        const isMetal = !!after.atoms.get(id)?.lattice && inA.has(id);
        if (!wasMetal && !isMetal) continue;
        const r = element(a.el).r;
        // An atom that turns into metal where it rests is taken in as its electrons arrive; one that leaves, as it moves off.
        const k = wasMetal && isMetal ? 1 : isMetal ? smooth(clamp((prog - 0.55) / 0.45, 0, 1)) : hold(id, before, r * 2.2);
        if (k <= 0.01) continue;
        const p = pos.get(id)!;
        back.push(`<circle class="solid metal edge" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(r + 12.5)}" opacity="${f1(k)}"/>`);
        front.push(`<circle class="solid metal" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(r + 11)}" opacity="${f1(k)}"/>`);
        if (k > 0.99) whole.push({ p, r });
      }
      // Between atoms that touch, the surface runs straight across: one body, not a bunch of balls.
      for (let i = 0; i < whole.length; i++) {
        for (let j = i + 1; j < whole.length; j++) {
          const A = whole[i];
          const B = whole[j];
          if (dist(A.p, B.p) > A.r + B.r + 8) continue;
          const w = Math.min(A.r, B.r) * 2;
          back.push(`<line class="solid metal edge" x1="${f1(A.p.x)}" y1="${f1(A.p.y)}" x2="${f1(B.p.x)}" y2="${f1(B.p.y)}" stroke-width="${f1(w + 25)}"/>`);
          front.push(`<line class="solid metal" x1="${f1(A.p.x)}" y1="${f1(A.p.y)}" x2="${f1(B.p.x)}" y2="${f1(B.p.y)}" stroke-width="${f1(w + 22)}"/>`);
        }
      }
      continue;
    }
    // Ionic solid: one square tile per ion, as wide as the ions are apart; together they make the slab.
    const world = inA.size ? after : before;
    const units: string[][] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      const w = after.atoms.has(id) ? after : before;
      const c = component(w, id).filter((x) => pos.has(x));
      c.forEach((x) => seen.add(x));
      units.push(c);
    }
    const home = (u: string[], w: World) => {
      const at = u.map((id) => w.atoms.get(id)).filter(Boolean) as Atom[];
      return at.length ? { x: at.reduce((s, a) => s + a.x, 0) / at.length, y: at.reduce((s, a) => s + a.y, 0) / at.length } : null;
    };
    const homes = units.map((u) => home(u, world)).filter(Boolean) as Vec[];
    let side = Infinity;
    for (let i = 0; i < homes.length; i++) for (let j = i + 1; j < homes.length; j++) side = Math.min(side, dist(homes[i], homes[j]));
    if (!Number.isFinite(side)) side = 2 * Math.max(...units[0].map((id) => element(atomOf(id).el).r)) + 7;
    for (const u of units) {
      const c = { x: u.reduce((s, id) => s + pos.get(id)!.x, 0) / u.length, y: u.reduce((s, id) => s + pos.get(id)!.y, 0) / u.length };
      const k = Math.min(...u.map((id) => hold(id, inA.has(id) ? after : before, side * 0.4)));
      if (k <= 0.01) continue;
      const h = side / 2 + 5;
      back.push(`<rect class="solid salt edge" x="${f1(c.x - h - 1.5)}" y="${f1(c.y - h - 1.5)}" width="${f1(2 * h + 3)}" height="${f1(2 * h + 3)}" rx="4" opacity="${f1(k)}"/>`);
      front.push(`<rect class="solid salt" x="${f1(c.x - h)}" y="${f1(c.y - h)}" width="${f1(2 * h)}" height="${f1(2 * h)}" rx="3" opacity="${f1(k)}"/>`);
    }
  }
  return [...back, ...front];
}

/*
 * The electrons of a piece of metal. A metal's outer electrons are not kept by single atoms: they
 * are shared by the whole piece. So they are drawn as loose dots between and around the atoms,
 * inside the piece's surface, as many as the atoms brought in (the engine's count). The places are
 * decided from the world's own coordinates and move with the piece; they are not where electrons
 * "really" are. When the piece gives an electron to an ion, one of these very dots goes over.
 */
interface Sea {
  /** An atom of the piece and where it is in the world: the dots keep their place relative to it. */
  anchor: string;
  at: Vec;
  /** Where every atom of the piece is in the world (any one that stays put can carry the dots). */
  ref: Map<string, Vec>;
  slots: Vec[];
  /** Atoms and their electron counts, to tell whether two worlds have the same sea. */
  sig: string;
}
const seaCache = new WeakMap<World, Map<string, Sea | null>>();
function seaOf(w: World, name: string): Sea | null {
  let m = seaCache.get(w);
  if (!m) seaCache.set(w, (m = new Map()));
  if (m.has(name)) return m.get(name)!;
  const atoms = (w.crystals.get(name) ?? []).map((id) => w.atoms.get(id)).filter((a): a is Atom => !!a && !!a.lattice);
  // Ions that rest against the piece but are not metal yet: no dot of the piece sits inside one.
  const guests = (w.crystals.get(name) ?? []).map((id) => w.atoms.get(id)).filter((a): a is Atom => !!a && !a.lattice);
  let sea: Sea | null = null;
  const n = atoms.reduce((s, a) => s + 2 * a.lp + a.rad, 0);
  if (atoms.length && n > 0) {
    const R = (a: Atom) => element(a.el).r;
    const touch = (a: Atom, b: Atom) => a !== b && dist(a, b) < R(a) + R(b) + 6;
    const cand: Vec[] = [];
    const push = (p: Vec, apart: number) => {
      if (guests.some((g) => dist(g, p) < element(g.el).r + 4)) return;
      if (!cand.some((q) => dist(p, q) < apart)) cand.push(p);
    };
    const ring = (dense: number) => {
      for (const a of atoms) {
        const nb = atoms.filter((b) => touch(a, b)).sort((p, q) => angOf(a, p) - angOf(a, q));
        if (!nb.length) {
          for (let k = 0; k < 6; k++) push(add(a, fromAngle((Math.PI * k) / 3 + 0.4, R(a) + 6.5)), 8);
          continue;
        }
        nb.forEach((b, i) => {
          const c = nb[(i + 1) % nb.length];
          const a0 = angOf(a, b);
          let width = angOf(a, c) - a0;
          if (width <= 1e-6) width += Math.PI * 2;
          if (nb.length > 1 && width < 1.75 && touch(b, c)) {
            // The gap between three atoms that touch one another.
            push({ x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 }, 4);
            return;
          }
          if (width < 1.75) return;
          // The open side of a surface atom: places along it, just outside the atom.
          const count = Math.max(1, Math.round(width / (0.96 / dense)) - 1);
          for (let k = 1; k <= count; k++) {
            const p = add(a, fromAngle(a0 + (width * k) / (count + 1), R(a) + 6.5));
            if (!atoms.some((o) => o !== a && dist(o, p) < R(o) + 4.5)) push(p, 8);
          }
        });
      }
    };
    ring(1);
    if (cand.length < n) ring(2);
    // Spread out: start nearest the middle, then always the place farthest from those taken.
    const mid = { x: atoms.reduce((s, a) => s + a.x, 0) / atoms.length, y: atoms.reduce((s, a) => s + a.y, 0) / atoms.length };
    const slots: Vec[] = [];
    const left = [...cand];
    while (slots.length < n && left.length) {
      let bi = 0;
      let best = -Infinity;
      left.forEach((p, i) => {
        const score = slots.length ? Math.min(...slots.map((q) => dist(p, q))) : -dist(p, mid);
        if (score > best + 1e-6) {
          best = score;
          bi = i;
        }
      });
      slots.push(left.splice(bi, 1)[0]);
    }
    sea = { anchor: atoms[0].id, at: { x: atoms[0].x, y: atoms[0].y }, ref: new Map(atoms.map((a) => [a.id, { x: a.x, y: a.y }])), slots, sig: atoms.map((a) => `${a.id}:${2 * a.lp + a.rad}`).join(' ') };
  }
  m.set(name, sea);
  return sea;
}

/** How the dots of a piece get from their places before a step to their places after it. */
interface SeaPlan {
  b: Sea | null;
  a: Sea | null;
  /** Dots that stay in the piece (from → to), ones that are gone after (to null), new ones (from null). */
  stay: { from: Vec | null; to: Vec | null }[];
  /**
   * Dots that go over to an atom with one of the step's electron moves: where from; where it goes
   * into that atom if the atom becomes part of the piece; and its place among the piece's dots after.
   */
  fly: Map<ArrowAnim, { from: Vec; to: Vec | null; slot: Vec | null }>;
}
const planCache = new WeakMap<StepAnim, Map<string, SeaPlan | null>>();
function seaPlan(step: StepAnim, name: string): SeaPlan | null {
  let m = planCache.get(step);
  if (!m) planCache.set(step, (m = new Map()));
  if (m.has(name)) return m.get(name)!;
  const b = seaOf(step.before, name);
  const a = seaOf(step.after, name);
  let plan: SeaPlan | null = null;
  if ((b || a) && b?.sig !== a?.sig) {
    const from = [...(b?.slots ?? [])];
    const to = [...(a?.slots ?? [])];
    const take = (list: Vec[], near: Vec): Vec | null => {
      if (!list.length) return null;
      let bi = 0;
      list.forEach((p, i) => {
        if (dist(p, near) < dist(list[bi], near)) bi = i;
      });
      return list.splice(bi, 1)[0];
    };
    const fly = new Map<ArrowAnim, { from: Vec; to: Vec | null; slot: Vec | null }>();
    const inB = new Set(step.before.crystals.get(name) ?? []);
    const inA = new Set(step.after.crystals.get(name) ?? []);
    for (const ar of step.arrows) {
      if (!ar.src || !ar.dst || ar.dst.kind !== 'atom' || ar.src.kind === 'bond') continue;
      const s = step.before.atoms.get(ar.src.a);
      const d0 = step.before.atoms.get(ar.dst.a);
      const d1 = step.after.atoms.get(ar.dst.a);
      if (!s?.lattice || !inB.has(s.id) || !d0) continue;
      const f = take(from, d0);
      if (!f) continue;
      // It goes into the near side of the atom it is given to. Once that atom is part of the
      // piece, the electron is one of the piece's own again (a dot that comes up among the others).
      const end = d1?.lattice && inA.has(d1.id) ? add(d1, scale(norm(sub(f, d1)), element(d1.el).r - 3)) : null;
      // The same electron then takes a place among the piece's dots: it is not drawn twice.
      fly.set(ar, { from: f, to: end, slot: end && d1 ? take(to, d1) : null });
    }
    // The rest: nearest pairs first.
    const all: { i: number; j: number; d: number }[] = [];
    from.forEach((p, i) => to.forEach((q, j) => all.push({ i, j, d: dist(p, q) })));
    all.sort((p, q) => p.d - q.d);
    const usedF = new Set<number>();
    const usedT = new Set<number>();
    const stay: SeaPlan['stay'] = [];
    for (const { i, j } of all) {
      if (usedF.has(i) || usedT.has(j)) continue;
      usedF.add(i);
      usedT.add(j);
      stay.push({ from: from[i], to: to[j] });
    }
    from.forEach((p, i) => !usedF.has(i) && stay.push({ from: p, to: null }));
    to.forEach((q, j) => !usedT.has(j) && stay.push({ from: null, to: q }));
    plan = { b, a, stay, fly };
  }
  m.set(name, plan);
  return plan;
}

const bendCache = new WeakMap<StepAnim, Map<string, number[] | null>>();
export function drawPairs(inp: PairsInput): PairsOutput {
  const { step, win, topo, after, pos, isCrowd, opacity } = inp;
  const under: string[] = [];
  const over: string[] = [];
  const byId = new Map(inp.atoms.map((a) => [a.id, a]));
  /** Solvent: drawn plainly (lines, no electrons), whether it is background or a shell around an ion. */
  const crowd = (id: string) => !!byId.get(id)?.crowd && !called(id);
  /** (intact) A molecule of the background that reacts in this step is one of the scene's own from the beginning of the step. */
  const called = (id: string) => !!inp.intact && !!step?.before.atoms.get(id)?.crowd && step.after.atoms.get(id)?.crowd === false;
  /** How far its electrons have come up by now. */
  const up = (id: string) => (called(id) ? smooth(clamp((inp.t * step!.duration) / 0.3, 0, 1)) : 1);
  const aside = (id: string) => !!inp.aside?.has(id);
  const faint = (id: string) => {
    const a = byId.get(id);
    return !!a && isCrowd(a);
  };
  const R = (id: string) => element((byId.get(id) ?? after.atoms.get(id))!.el).r;
  const clear = !!inp.clear;
  const strandOffsets = clear ? clearOffsets : softOffsets;
  const strandWidth = clear ? clearWidth : softWidth;
  /** How far from the centre of atom `id` (along the bond) a strand `o` off the bond's line ends: just inside the disc. */
  const inset = (id: string, o: number) => (clear ? Math.max(1, Math.sqrt(Math.max(0, R(id) * R(id) - o * o)) - 3) : R(id) - 3);
  /** The edges of the pouches ('clear'), all of them under all of the pouches: where two meet they make one shape. */
  const edges: string[] = [];

  // ---------------------------------------------------------------- primitives

  // `of`: the atom a lone pouch and its electrons belong to (written into the drawing so that
  // tools can follow them from frame to frame).
  const pouch = (p: Vec, q: Vec, w: number, cls: string, op: number, of = ''): Drawn | undefined => {
    if (op <= 0.01) return undefined;
    const at = `x1="${f1(p.x)}" y1="${f1(p.y)}" x2="${f1(q.x)}" y2="${f1(q.y)}"`;
    if (clear) edges.push(`<line class="pedge${cls}" ${at} stroke-width="${f1(w + 2.6)}" opacity="${op.toFixed(2)}"/>`);
    under.push(`<line class="pouch${cls}"${of ? ` data-a="${of}"` : ''} ${at} stroke-width="${f1(w)}" opacity="${clear ? op.toFixed(2) : f1(op)}"/>`);
    return { foot: p, end: q, w, cls, op, edge: edges.length - 1, fill: under.length - 1, dots: [] };
  };
  let pushCount = 0;
  /** (flow) The same, pressed flat at its far end by the electrons of another atom. */
  const pressed = (p: Vec, q: Vec, ang: number, w: number, cls: string, op: number, by: { f: number; at: Vec; rim: number; clear?: number }): Drawn | undefined => {
    if (op <= 0.01) return undefined;
    const s = pressedPouch({ foot: p, ang, long: dist(p, q), wide: w, up: 0 }, { ...by, id: `${inp.uid ?? 'p'}-push${pushCount++}`, cls, tint: cls.includes('hot') ? 1 : 0, op });
    edges.push(s.edge);
    under.push(s.fill);
    return { foot: p, end: q, w, cls, op, edge: edges.length - 1, fill: under.length - 1, dots: [] };
  };
  const electron = (p: Vec, cls: string, op: number, r = DOT, of = '', on?: Drawn) => {
    if (op <= 0.01) return;
    const e = { at: over.length, p, cls, op, r, of, pair: on?.fill };
    over.push(dotAt(e, p));
    on?.dots.push(e);
  };
  /** An electron, drawn at `p`. (`data-p`: the pouch it is in, so that tools can tell which two are a pair.) */
  const dotAt = (e: Drawn['dots'][number], p: Vec): string =>
    `<circle class="pe${e.cls}"${e.of ? ` data-a="${e.of}"` : ''}${e.pair === undefined ? '' : ` data-p="${e.pair}"`} cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(e.r)}" opacity="${f1(e.op)}"/>`;
  /** The electrons of a pouch whose electrons are centred on c, the pouch lying along unit vector u. */
  const electrons = (c: Vec, u: Vec, n: number, across: boolean, cls: string, op: number, of = '', on?: Drawn) => {
    if (n >= 2) {
      const s = scale(across ? perp(u) : u, SIDE);
      const r = clear && !across ? DOT_ALONG : DOT;
      electron(add(c, s), cls, op, r, of, on);
      electron(sub(c, s), cls, op, r, of, on);
    } else if (n === 1) electron(c, cls, op, DOT, of, on);
  };

  /** Where lone electrons have been drawn, for each atom: their middle and the way they point. */
  const seats = new Map<string, Seat[]>();
  /** The strands of each bond as they have been drawn, with how far off its line they lie (as seen from the atom whose name comes first). */
  const strands = new Map<string, { o: number; c: Vec; ang: number; body: Drawn }[]>();
  /** Where the electrons are that go from the atom `neg` (or a bond of it) over to `plus` in this step. */
  let seatOfMove = (_neg: string, _plus: string): Seat | null => null;
  /** (intact) The bonds each atom has at this moment, with how far they are there (0..1). */
  let bondsNow: (id: string) => { to: string; by: number }[] = (id) => (adjacency(topo).get(id) ?? []).map((to) => ({ to, by: 1 }));
  /** A lone pouch on atom `id` pointing at `ang`. */
  const lone = (id: string, ang: number, n: number, cls: string, op: number, dots = true): Drawn | undefined => {
    const p = pos.get(id);
    if (!p || n <= 0) return undefined;
    const u = fromAngle(ang);
    // (intact: where a bond of its atom swings past it, it goes by behind the atom, as in a molecule that turns.)
    let behind = 0;
    if (intact) for (const { to, by } of bondsNow(id)) {
      const q = pos.get(to);
      if (q) behind = Math.max(behind, by * (1 - smooth(clamp((angDist(ang, angOf(p, q)) - 0.2) / 0.75, 0, 1))));
    }
    if (behind > 0.001) {
      const c = add(p, scale(u, R(id) + lerp(OUT, -W2 / 2 - 2, behind)));
      pouch(add(p, scale(u, R(id) * 0.4)), c, n >= 2 ? W2 : W1, cls, op, id);
      if (dots) for (const s of n >= 2 ? [SIDE, -SIDE] : [0]) {
        const e = add(c, scale(perp(u), s));
        under.push(`<circle class="pe${cls}" data-a="${id}" cx="${f1(e.x)}" cy="${f1(e.y)}" r="${f1(DOT)}" opacity="${f1(op)}"/>`);
      }
      return undefined;
    }
    const r = R(id);
    const c = add(p, scale(u, r + OUT));
    const body = pouch(add(p, scale(u, r - 2)), c, n >= 2 ? W2 : W1, cls, op, id);
    if (op > 0.3) (seats.get(id) ?? seats.set(id, []).get(id)!).push({ c, ang, body, n });
    if (dots) electrons(c, u, n, true, cls, op, id, body);
    return body;
  };

  /** Where the electrons of strand `o` of the bond a–b sit. */
  const sharePoint = (a: string, b: string, o: number, along = Math.abs(o) > 0.01): Vec | null => {
    const pa = pos.get(a);
    const pb = pos.get(b);
    const A = byId.get(a) ?? after.atoms.get(a);
    const B = byId.get(b) ?? after.atoms.get(b);
    if (!pa || !pb || !A || !B) return null;
    const u = norm(sub(pb, pa));
    const d = dist(pa, pb);
    const ra = element(A.el).r;
    const rb = element(B.el).r;
    let s = d - ra - rb > 6 ? lerp(ra + 3, d - rb - 3, shareAt(A, B)) : lerp(ra, d - rb, 0.5);
    if (clear) {
      // What is free between the two discs on this strand's own line, less the room the electrons take.
      const need = along ? SIDE + DOT_ALONG : DOT + 0.8;
      const lo = Math.sqrt(Math.max(0, ra * ra - o * o)) + need;
      const hi = d - Math.sqrt(Math.max(0, rb * rb - o * o)) - need;
      s = hi > lo ? lerp(lo, hi, shareAt(A, B)) : (lo + hi) / 2;
    }
    return add(add(pa, scale(u, s)), scale(perp(u), o));
  };

  const intact = !!inp.intact && clear;
  /**
   * (intact) On which side of a multiple bond the strand lies that goes (before) or has come (after) in this
   * step: +1 or -1 along the normal of the bond, seen from the atom whose name comes first. A pair that leaves
   * goes from the side on which its new place is; one that comes takes the side it comes from. It is decided by
   * the worlds' own coordinates, so it is the same through the whole step.
   */
  const sides = { before: new Map<string, number>(), after: new Map<string, number>() };
  /** The strands of a bond of `n` pairs, the one that goes or has come last. (intact: as seen from the atom whose name comes first.) */
  const offsetsOf = (key: string, n: number, w: World): number[] => {
    const side = (w === step?.before ? sides.before : sides.after).get(key) ?? 1;
    return strandOffsets(n).map((o) => o * side);
  };

  /** One strand (one pair) of the bond a–b, `n` strands wide in all. */
  const strand = (a: string, b: string, o: number, n: number, cls: string, op: number, dots = true) => {
    const pa = pos.get(a);
    const pb = pos.get(b);
    if (!pa || !pb) return;
    const u = norm(sub(pb, pa));
    const nn = scale(perp(u), o);
    const body = pouch(add(add(pa, scale(u, inset(a, o))), nn), add(sub(pb, scale(u, inset(b, o))), nn), strandWidth(n), cls, op);
    const c = sharePoint(a, b, o);
    if (dots && c) electrons(c, u, 2, n <= 1 || (clear && Math.abs(o) < 0.01), cls, op, '', body);
    if (c && body) (strands.get(keyOf(a, b)) ?? strands.set(keyOf(a, b), []).get(keyOf(a, b))!).push({ o: a < b ? o : -o, c, ang: Math.atan2(u.y, u.x), body });
  };

  const plainBond = (a: string, b: string, order: number, op0: number) => {
    const op = op0 * (faint(a) ? 0.55 : 1) / 0.55;
    const pa = pos.get(a);
    const pb = pos.get(b);
    if (!pa || !pb) return;
    const n = perp(norm(sub(pb, pa)));
    for (const o of order >= 2 ? [-3.6, 3.6] : [0]) {
      under.push(
        `<line class="bond crowd" x1="${f1(pa.x + n.x * o)}" y1="${f1(pa.y + n.y * o)}" x2="${f1(pb.x + n.x * o)}" y2="${f1(pb.y + n.y * o)}" opacity="${f1(op * 0.55)}"/>`,
      );
    }
  };

  const opOf = (a: string, b: string) => Math.min(opacity(a), opacity(b));

  /** Everything of one world, drawn as it is. `hot` marks pouches to tint (key → strength). */
  /**
   * An atom without bonds that the step turns to face something (its `face` differs before and
   * after): its electrons turn there smoothly through the step instead of snapping round.
   * Returns the turn to apply to the after-world's directions, or null if this is not such an atom.
   */
  const roundTo = (secs: number): number => (inp.magnet ? (inp.t >= 1 ? 1 : lerp(needle(inp.t * secs - 0.08), 1, smooth(clamp((inp.t - 0.8) / 0.2, 0, 1)))) : smooth(clamp(inp.t, 0, 1)));
  const facing = (id: string): number | null => {
    if (!step) return null;
    const b = step.before.atoms.get(id);
    const z = step.after.atoms.get(id);
    if (!b || !z) return null;
    const fb = b.face ?? -Math.PI / 4;
    const fz = z.face ?? -Math.PI / 4;
    if (fb === fz || b.lp !== z.lp || b.rad !== z.rad || (adjacency(step.after).get(id) ?? []).length || (adjacency(step.before).get(id) ?? []).length) return null;
    return -angDelta(fb, fz) * (1 - roundTo(step.duration));
  };
  const bend = (id: string): { angle: number; single: boolean }[] | null => {
    const b = step!.before.atoms.get(id);
    const z = step!.after.atoms.get(id);
    if (!b || !z || b.lp !== z.lp || b.rad !== z.rad || b.lp + b.rad === 0) return null;
    if (inp.solo) {
      // (solo: in the order in which they stand round the atom, so that none has to pass another.)
      let m = roundCache.get(step!);
      if (!m) roundCache.set(step!, (m = new Map()));
      let way = m.get(id);
      if (way === undefined) m.set(id, (way = goRound(step!.before, step!.after, id, domainsOf(step!.before, id), domainsOf(step!.after, id))));
      if (!way || way.every((d) => Math.abs(d.by) < 0.02)) return null;
      const u = roundTo(step!.duration);
      return way.map((d) => {
        const [from, to] = [aimOf(step!.before, id, d.from, pos), aimOf(step!.after, id, d.to, pos)];
        return { angle: from + (d.by + angDelta(d.by, to - from)) * u, single: d.n === 1 };
      });
    }
    const from = stableDomains(step!.before, id, pos);
    const to = stableDomains(step!.after, id, pos);
    if (from.length !== to.length) return null;
    // Which old direction becomes which new one is decided once, where the step ends (by the
    // worlds' own coordinates), not anew in every frame: two near-equal pairings would flip.
    let m = bendCache.get(step!);
    if (!m) bendCache.set(step!, (m = new Map()));
    let perm = m.get(id);
    if (perm === undefined) {
      const endPos = new Map<string, Vec>();
      for (const [k, a] of step!.after.atoms) endPos.set(k, { x: a.x, y: a.y });
      const f0 = stableDomains(step!.before, id, endPos);
      const t0 = stableDomains(step!.after, id, endPos);
      perm = null;
      if (f0.length === t0.length && !f0.every((d, k) => angDist(d.angle, t0[k].angle) < 0.02)) {
        // Nearest first, each new direction used once.
        const all: { i: number; j: number; d: number }[] = [];
        f0.forEach((d, i) => t0.forEach((e, j) => d.single === e.single && all.push({ i, j, d: angDist(d.angle, e.angle) })));
        all.sort((x, y) => x.d - y.d);
        const out = new Array<number>(f0.length).fill(-1);
        const used = new Set<number>();
        for (const { i, j } of all) {
          if (out[i] >= 0 || used.has(j)) continue;
          out[i] = j;
          used.add(j);
        }
        perm = out.every((x) => x >= 0) ? out : null;
      }
      m.set(id, perm);
    }
    if (!perm) return null;
    const u = smooth(clamp(inp.t, 0, 1));
    return from.map((d, k) => ({ angle: angLerp(d.angle, to[perm![k]].angle, u), single: d.single }));
  };
  const still = (w: World, fade: (id: string) => number, hotLone?: Map<string, Dom[]>, hotBond?: Map<string, number>, hotOp = 0, soft?: Set<string>) => {
    for (const b of w.bonds.values()) {
      if (b.order <= 0 || !byId.has(b.a) || !byId.has(b.b)) continue;
      let op = opOf(b.a, b.b) * Math.min(fade(b.a), fade(b.b));
      // A bond made without its electrons being shown (a net reaction) appears as its atoms come together.
      if (soft?.has(keyOf(b.a, b.b))) {
        const pa = pos.get(b.a);
        const pb = pos.get(b.b);
        if (pa && pb) op *= clamp((80 - (dist(pa, pb) - R(b.a) - R(b.b))) / 50, 0, 1);
      }
      if (crowd(b.a) || crowd(b.b)) {
        plainBond(b.a, b.b, b.order, op);
        continue;
      }
      if (up(b.a) < 1) {
        plainBond(b.a, b.b, b.order, op * (1 - up(b.a)));
        op *= up(b.a);
      }
      const n = Math.round(b.order);
      const [p, q] = intact && b.b < b.a ? [b.b, b.a] : [b.a, b.b];
      const offs = intact ? offsetsOf(keyOf(p, q), n, w) : strandOffsets(n);
      const hot = hotBond?.get(keyOf(b.a, b.b)) ?? 0;
      offs.forEach((o, i) => {
        // The strands that are about to leave (or have just arrived) are the last ones.
        const isHot = i >= n - hot && hotOp > 0.01;
        strand(p, q, o, n, '', op, !inp.simple && !aside(b.a));
        if (isHot) strand(p, q, o, n, ' hot', op * hotOp);
      });
    }
    for (const a of inp.atoms) {
      const woken = packed.has(a.id) ? waking(a.id) : 1;
      if (inp.simple || crowd(a.id) || a.lattice || woken <= 0 || aside(a.id)) continue;
      const wa = w.atoms.get(a.id);
      if (!wa) continue;
      const op = opacity(a.id) * fade(a.id) * woken * up(a.id);
      const spin = hotLone ? null : facing(a.id);
      // In a step without electron moves a molecule may still be bent into a new shape (made ready
      // for what comes next). Its lone pairs then turn from their old directions to their new
      // ones through the step, instead of snapping over when the step's end is reached.
      const bent = !hotLone && spin === null && step && !step.arrows.length && !step.shifts?.length ? bend(a.id) : null;
      if (bent) {
        for (const d of bent) lone(a.id, d.angle, d.single ? 1 : 2, '', op);
        continue;
      }
      const turn = spin ?? turnOf(w, a.id, pos);
      const aim = (ang: number) => (intact && spin === null ? aimOf(w, a.id, ang, pos) : ang + turn);
      for (const d of domainsOf(spin !== null ? step!.after : w, a.id)) lone(a.id, aim(d.angle), d.n, '', op);
      for (const h of hotLone?.get(a.id) ?? []) lone(a.id, aim(h.angle), h.n, ' hot', op * hotOp);
    }
  };

  /**
   * Why two molecules come together: where one is a little negative (electrons it holds close)
   * and the other a little positive (its electrons are held by a greedier neighbour), they attract.
   * Marked with a small − and + and a dotted line between the two places.
   */
  let pullCount = 0;
  /**
   * The pull between a place with electrons to spare and one short of them, as lines of force: they
   * leave the one, bow out and come together on the other. The nearer the two, the more of them
   * there are to be seen and the stronger they are (the force grows as the distance shrinks).
   */
  const force = (p: Vec, q: Vec, fromNeg: boolean, op: number, id: string): string[] => {
    const d = dist(p, q);
    const near = clamp(Math.pow(46 / Math.max(d, 24), 1.25), 0, 1);
    const n = perp(norm(sub(q, p)));
    const out = [
      `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(p.x)}" y1="${f1(p.y)}" x2="${f1(q.x)}" y2="${f1(q.y)}"><stop offset="0" class="q-${fromNeg ? 'neg' : 'pos'}"/><stop offset="1" class="q-${fromNeg ? 'pos' : 'neg'}"/></linearGradient></defs>`,
    ];
    // (Close up they run almost straight across the gap.)
    const bow = Math.min(d * 0.17, 15);
    for (const k of d < 22 ? [0, -1, 1] : [0, -1, 1, -2, 2]) {
      const line = op * (0.16 + 0.74 * near) * [1, 0.8, 0.5][Math.abs(k)];
      if (line < 0.03) continue;
      const s = scale(n, k * bow);
      const root = scale(n, k * (d < 22 ? 3.4 : 2));
      const a = add(p, root);
      const b = add(q, root);
      const c1 = add(lerpV(a, b, 0.3), s);
      const c2 = add(lerpV(a, b, 0.7), s);
      out.push(`<path class="pull line" style="stroke:url(#${id})" d="M${f1(a.x)} ${f1(a.y)}C${f1(c1.x)} ${f1(c1.y)} ${f1(c2.x)} ${f1(c2.y)} ${f1(b.x)} ${f1(b.y)}" stroke-width="${f1(1.1 + 1.5 * near)}" opacity="${line.toFixed(2)}"/>`);
    }
    return out;
  };
  /**
   * How far the event of this step has gone (0: not yet, 1: over). For electrons that hop a → b one after
   * another: how far the one has gone that leaves the two no longer opposite in charge.
   */
  let gone = win.during ? win.prog : win.post ? 1 : 0;
  const hopped = new Map<string, number>();
  /** (intact) How far the pair has come that makes the bond between two atoms. */
  const joined = new Map<string, number>();
  /** (solo) How much there is yet of a pull whose pair is not the first to go. */
  const laterPull = new Map<string, number>();
  /**
   * The pull between two atoms as taut lines of force from the one to the other. How many there are is
   * how strong it is: it grows with the two charges and as they come near. They are there until the
   * instant in which the electrons go over, and in it they run together into the new pair.
   */
  const grips = (list: Grip[]) => {
    if (!step) return;
    if (inp.follow) return bonds(list);
    for (const g of list) {
      const [pa, pb] = [pos.get(g.a), pos.get(g.b)];
      const [x, y] = [step.before.atoms.get(g.a), step.before.atoms.get(g.b)];
      if (!pa || !pb || !x || !y) continue;
      const done = g.ends === 'event' ? gone
        : g.ends === 'hop' ? hopped.get(keyOf(g.a, g.b)) ?? gone
        // (Two ions that have met are one solid, and are drawn as that.)
        : g.ends === 'solid' && step.strike != null ? smooth(clamp(((inp.t - step.strike) * step.duration) / 0.06, 0, 1)) : 0;
      const since = g.held ? 1 : g.born ? clamp(((inp.t - (step.strike ?? 1)) * step.duration) / 0.08, 0, 1) : clamp(inp.t / 0.15, 0, 1);
      const op = since * Math.min(opacity(g.a), opacity(g.b)) * (1 - done);
      if (op < 0.02) continue;
      const [ra, rb] = [R(g.a), R(g.b)];
      const gap = dist(pa, pb) - ra - rb;
      const u = norm(sub(pb, pa));
      const n = perp(u);
      if (gap > 3) {
        const strength = g.force * Math.min(1, Math.pow(24 / Math.max(gap, 12), 1.1));
        const id = `${inp.uid ?? 'p'}-pull${pullCount++}`;
        const bow = clamp(gap * 0.17, 2.6, 15);
        const lines: string[] = [];
        for (const k of [0, -1, 1, -2, 2, -3, 3]) {
          // One comes up after another as the pull grows, from the middle outward.
          const line = 0.8 * op * smooth(clamp((strength - [-0.02, 0.16, 0.44, 0.7][Math.abs(k)]) / 0.12, 0, 1));
          if (line < 0.03) continue;
          const side = k * (1 - done);
          const end = (p: Vec, r: number, way: number) => {
            const off = side * Math.min(4.1, r * 0.3);
            return add(add(p, scale(u, way * Math.sqrt(r * r - off * off))), scale(n, off));
          };
          const [p, q] = [end(pa, ra, 1), end(pb, rb, -1)];
          const out2 = scale(n, side * bow);
          const [c1, c2] = [add(lerpV(p, q, 0.3), out2), add(lerpV(p, q, 0.7), out2)];
          lines.push(`<path class="pull line" style="stroke:url(#${id})" d="M${f1(p.x)} ${f1(p.y)}C${f1(c1.x)} ${f1(c1.y)} ${f1(c2.x)} ${f1(c2.y)} ${f1(q.x)} ${f1(q.y)}" stroke-width="1.8" opacity="${line.toFixed(2)}"/>`);
        }
        if (lines.length) {
          const [c0, c1] = g.sign < 0 ? ['neg', 'pos'] : ['pos', 'neg'];
          under.push(`<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(pa.x)}" y1="${f1(pa.y)}" x2="${f1(pb.x)}" y2="${f1(pb.y)}"><stop offset="0" class="q-${c0}"/><stop offset="1" class="q-${c1}"/></linearGradient></defs>`, ...lines);
        }
      }
      // The small − and + stand beside the two places, on the side of the line that is up where the step begins.
      const up = scale(n, perp(norm(sub(y, x))).y < 0 ? 1 : -1);
      const mark = (c: Vec, sign: number) =>
        over.push(`<text class="pq ${sign > 0 ? 'pos' : 'neg'}" x="${f1(c.x)}" y="${f1(c.y)}" dy="0.35em" opacity="${f1(op)}">${sign > 0 ? '+' : '−'}</text>`);
      if (g.markA) mark(add(pa, scale(up, ra + 9)), g.sign);
      if (g.markB) mark(add(pb, scale(up, rb + 9)), -g.sign);
    }
  };
  /**
   * The same under CompileOptions.follow: the pull as what it is, electrons (−) and a place short of them
   * (+) that draw each other. Its lines leave the electrons themselves, the way these point, and come in
   * on the other atom; a small − and + stand at the two ends. There are as many as the two charges are
   * large, and as they come together there are neither more nor fewer. When the pair goes over, it goes along
   * them: they grow short, and are gone when it has arrived.
   */
  /** The pair of the bond x–y that lies open to what comes: the last of the strands of a double or triple bond (the one that goes over). */
  const openPair = (w: World, x: string, y: string, plus: string): Seat | null => {
    const b = w.bonds.get(keyOf(x, y));
    const [px, py, pp] = [pos.get(x), pos.get(y), pos.get(plus)];
    if (!b || !px || !py || !pp) return null;
    // (intact: of the outer two, the one on the side from which the other comes. It is read from where the step
    // ends, so that it does not change in the stirring of the molecules.)
    const outer = strandOffsets(Math.round(b.order)).at(-1) ?? 0;
    const [p, q] = intact && b.b < b.a ? [b.b, b.a] : [b.a, b.b];
    const [zp, zq, zz] = [p, q, plus].map((id) => (step?.after ?? w).atoms.get(id));
    const strandSide = !intact || !zp || !zq || !zz ? 1 : sides.before.get(keyOf(p, q)) ?? (Math.sin(angDelta(angOf(zp, zq), angOf(lerpV(zp, zq, 0.5), zz))) < 0 ? -1 : 1);
    const c = sharePoint(p, q, outer * strandSide);
    if (!c) return null;
    const out = perp(norm(sub(py, px)));
    const side = out.x * (pp.x - c.x) + out.y * (pp.y - c.y) < 0 ? scale(out, -1) : out;
    const mine = strands.get(keyOf(x, y))?.reduce((m, s) => (dist(s.c, c) < dist(m.c, c) ? s : m));
    return { c, ang: Math.atan2(side.y, side.x), body: mine?.body, bulge: true };
  };
  /** (Sucked) The pouches that are drawn on in this moment, each by the one that draws it most. */
  const suckedBy = new Map<Drawn | string, { gap: number; f: number; tint: number; lines: number; seat: Seat | null; neg: string; plus: string }>();
  /** (whole) What the pulls of this moment do to the atoms they are between: their electrons are drawn to the side of the pair, or driven away from it (Lean). */
  const swayed = new Map<string, Lean>();
  const sway = (id: string, v: Vec, mouth?: Lean['mouths'][number]) => {
    const was = swayed.get(id), sum = was ? add(v, fromAngle(was.ang, was.by)) : v;
    swayed.set(id, { ang: Math.atan2(sum.y, sum.x), by: Math.hypot(sum.x, sum.y), mouths: [...(was?.mouths ?? []), ...(mouth ? [mouth] : [])] });
  };
  /** Where a pouch with its foot at `foot`, that points to `ang`, goes through the edge of the atom `id`. */
  const mouthOf = (id: string, foot: Vec, ang: number, wide: number, open: number): Lean['mouths'][number] =>
    ({ ang: rimOf(sub(foot, pos.get(id)!), ang, R(id)), half: Math.asin(clamp((wide / 2 - 0.4) / R(id), 0, 0.95)), open });
  const suck = () => {
    for (const { f, tint, lines, seat, neg, plus } of suckedBy.values()) {
      if (f < 0.01) continue;
      const [pn, to] = [pos.get(neg)!, pos.get(plus)!];
      if (inp.whole) {
        const c = seat?.c ?? add(pn, scale(norm(sub(to, pn)), R(neg))), b = seat?.body;
        sway(neg, scale(norm(sub(c, pn)), DRAWN * f), b && !seat.bulge && dist(b.foot, pn) < R(neg) + 1 ? mouthOf(neg, b.foot, seat.ang, b.w, 0.8 * smooth(f)) : undefined);
        sway(plus, scale(norm(sub(to, c)), DRIVEN * f));
      }
      const pull = { f, lines, to, rim: R(plus), id: `${inp.uid ?? 'p'}-suck${pullCount++}`, tint: seat?.body?.cls.includes('hot') ? 1 : tint, cls: '', op: 1 };
      const body = seat?.body;
      // (Its electrons are on their way: there is nothing left to be drawn on.)
      if (seat && !body && !step!.before.atoms.get(neg)?.lattice && !packed.has(neg)) continue;
      if (!seat || !body) {
        // (No electrons are drawn on it: what it holds bulges out of its edge.)
        const ang = angOf(pn, to);
        const s = pulledPouch({ foot: add(pn, fromAngle(ang, R(neg) - 3)), ang, long: 1, wide: 14, up: 3, bulge: true }, { ...pull, op: Math.min(1, f * 2) });
        edges.push(s.edge);
        under.push(s.fill, s.lines);
        continue;
      }
      const u = fromAngle(seat.ang);
      // (A pair that is about to go is drawn twice, the second time in the colour of what moves: both are drawn on.)
      const twins = seat.also ? [{ body: seat.also }] : seat.bulge ? [...strands.values()].flat().filter((s) => s.body !== body && dist(s.c, seat.c) < 0.5) : (seats.get(neg) ?? []).filter((s) => s.body && s.body !== body && angDist(s.ang, seat.ang) < 0.02);
      if (seat.bulge) {
        // Out of the side of the strand, from its middle line; the strand itself takes on the colour.
        const s = pulledPouch({ foot: seat.c, ang: seat.ang, long: 2.5, wide: 15.5, up: 0, bulge: true }, { ...pull, op: body.op });
        for (const b of [body, ...twins.map((x) => x.body!)]) {
          if (!b.cls.includes('hot')) {
            edges[b.edge] = edges[b.edge].replace('<line ', `<line style="stroke:${tinted('pouch-edge', pull.tint)}" `);
            under[b.fill] = under[b.fill].replace('<line ', `<line style="stroke:${tinted('pouch', pull.tint)}" `);
          }
          shift(b, scale(u, 2.6 * f));
        }
        edges.push(s.edge);
        under.push(s.fill, s.lines);
        continue;
      }
      for (const b of [body, ...twins.map((x) => x.body!)]) {
        const s = pulledPouch({ foot: b.foot, ang: seat.ang, long: dist(b.foot, b.end), wide: b.w, up: clamp((seat.c.x - b.foot.x) * u.x + (seat.c.y - b.foot.y) * u.y, 0, 200) }, { ...pull, id: `${pull.id}${b === body ? '' : 't'}`, tint: b.cls.includes('hot') ? 1 : tint, cls: b.cls, op: b.op });
        edges[b.edge] = s.edge;
        under[b.fill] = s.fill + s.lines;
        shift(b, inp.whole ? inGap(b, u, s.up, neg, plus) : s.up);
      }
    }
  };
  /** (whole) However near what draws it has come, a pair stays in the gap between the two: it lies over neither of the atoms. */
  const inGap = (body: Drawn, u: Vec, d: Vec, neg: string, plus: string): Vec => {
    let [lo, hi] = [-Infinity, Infinity];
    for (const e of body.dots) {
      if ((e.by ?? 1) < 0.99) continue;
      const rim = (id: string, room: number) => {
        const to = sub(pos.get(id)!, e.p), along = to.x * u.x + to.y * u.y, far = R(id) + e.r + room;
        const in2 = far * far - (to.x * to.x + to.y * to.y - along * along);
        return in2 > 0 && (id === neg || along > 0) ? [along - Math.sqrt(in2), along + Math.sqrt(in2)] : [Infinity, -Infinity];
      };
      [lo, hi] = [Math.max(lo, rim(neg, 0.3)[1]), Math.min(hi, rim(plus, 0.8)[0])];
    }
    const want = d.x * u.x + d.y * u.y;
    return want <= hi ? d : scale(u, hi >= lo ? hi : (lo + hi) / 2);
  };
  /** The electrons of a pouch that has been drawn, moved by `d`. */
  const shift = (body: Drawn, d: Vec) => {
    for (const e of body.dots) over[e.at] = dotAt(e, (e.now = add(e.p, scale(d, e.by ?? 1))));
  };
  /**
   * (whole) Single electrons that have come into the same gap between two atoms push each other aside, as all electrons do: they
   * never lie on each other. That of the atom whose name comes later goes to the side of the normal from the one to the other,
   * so that they are on the sides on which the bond or the pair will have them (`moves`, side1).
   */
  const singles: { e: Drawn['dots'][number]; of: string; to?: string }[] = [];
  const apart = () => {
    if (!inp.whole) return;
    for (const body of new Set([...seats.values()].flat().map((s) => s.body))) {
      const own = body?.dots.filter((e) => (e.by ?? 1) >= 0.99) ?? [];
      if (own.length === 1 && own[0].of) singles.push({ e: own[0], of: own[0].of });
    }
    for (let i = 0; i < singles.length; i++) for (let j = i + 1; j < singles.length; j++) {
      const [x, y] = singles[i].of < singles[j].of ? [singles[i], singles[j]] : [singles[j], singles[i]];
      if (x.of === y.of || x.e === y.e) continue;
      const [p, q] = [x.e.now ?? x.e.p, y.e.now ?? y.e.p], room = x.e.r + y.e.r + 0.7;
      if (dist(p, q) >= room) continue;
      const u = norm(sub(pos.get(y.of)!, pos.get(x.of)!)), n = perp(u), d = sub(q, p);
      const [along, off] = [d.x * u.x + d.y * u.y, d.x * n.x + d.y * n.y];
      const need = Math.sqrt(Math.max(0, room * room - along * along));
      const by = (off < -0.35 * room ? -need : need) - off;
      for (const [s, k] of [[x, -0.5], [y, 0.5]] as const) over[s.e.at] = dotAt(s.e, (s.e.now = add(s.e.now ?? s.e.p, scale(n, k * by))));
    }
  };
  /**
   * Two of the same charge that are brought near each other (StepAnim.pushes): the pouches that face each other are
   * pressed flat, the more the nearer they are. It is the opposite of being sucked, by the same law of distance.
   */
  const press = () => {
    for (const { a, b, held, ends } of step?.pushes ?? []) for (const [x, y] of [[a, b], [b, a]]) {
      const [px, py] = [pos.get(x), pos.get(y)];
      if (!px || !py) continue;
      let want = angOf(px, py);
      if (inp.solo) {
        // (Which of its pairs it is, is settled once, by where the two are nearest to each other: in the worlds' own coordinates.)
        const w = held || ends ? step!.before : step!.after;
        const [ax, ay] = [w.atoms.get(x), w.atoms.get(y)];
        if (!ax || !ay) continue;
        const face = domainsOf(w, x).filter((d) => d.n === 2).sort((p, q) => angDist(p.angle, angOf(ax, ay)) - angDist(q.angle, angOf(ax, ay)))[0];
        if (!face || angDist(face.angle, angOf(ax, ay)) > 1) continue;
        want = aimOf(w, x, face.angle, pos);
      }
      const seat = (seats.get(x) ?? []).filter((s) => s.body && s.n === 2).sort((p, q) => angDist(p.ang, want) - angDist(q.ang, want))[0];
      if (!seat?.body || suckedBy.has(seat.body) || angDist(seat.ang, want) > 1) continue;
      const on = smooth(clamp((inp.t * step!.duration) / 0.3, 0, 1));
      const f = (ends ? 1 - on : held ? 1 : on) * clamp(20 / Math.max(20, dist(seat.c, py) - R(y)), 0, 1);
      const { foot, end, w, edge, fill, dots } = seat.body;
      const u = fromAngle(seat.ang);
      const to = add(foot, scale(u, Math.max(1, dist(foot, end) - 5.5 * f)));
      const flat = (tag: string, wide: number) => tag.replace(/x2="[^"]*" y2="[^"]*"/, `x2="${f1(to.x)}" y2="${f1(to.y)}"`).replace(/stroke-width="[^"]*"/, `stroke-width="${f1(wide)}"`);
      edges[edge] = flat(edges[edge], w + 2.6 + 5 * f);
      under[fill] = flat(under[fill], w + 5 * f);
      for (const e of dots) {
        const out = Math.sign((e.p.x - seat.c.x) * -u.y + (e.p.y - seat.c.y) * u.x);
        const p = add(add(e.p, scale(u, -4 * f)), scale(perp(u), out * 1.8 * f));
        over[e.at] = dotAt(e, p);
      }
    }
  };
  /** How much of a pull is there yet: it comes up as the step begins, or when what draws has come to be. */
  const sinceOf = (g: Grip) => (g.held ? 1 : laterPull.get(keyOf(g.a, g.b)) ?? sinceBegun(g));
  const sinceBegun = (g: Grip) => ( g.born ? clamp(((inp.t - (step!.strike ?? 1)) * step!.duration) / 0.12, 0, 1) : smooth(clamp((inp.t * step!.duration) / 0.3, 0, 1)));
  /** (Sucked) How far the electrons at `c` on the atom `neg`, that point along `ang`, are drawn on toward `plus`. */
  const drawnOn = (neg: string, plus: string, c: Vec, ang: number): Vec => {
    const g = inp.sucked ? inp.grips?.find((x) => (x.sign < 0 ? x.a === neg && x.b === plus : x.b === neg && x.a === plus)) : undefined;
    return g?.seat ? fromAngle(ang, GIVE_UP * sinceOf(g) * pullAt(dist(c, pos.get(plus)!) - R(plus), g.force)) : { x: 0, y: 0 };
  };
  const bonds = (list: Grip[]) => {
    for (const g of list) {
      const [neg, plus] = g.sign < 0 ? [g.a, g.b] : [g.b, g.a];
      const [pn, pp] = [pos.get(neg), pos.get(plus)];
      if (!pn || !pp) continue;
      if (step!.stages && (topo.bonds.get(keyOf(g.a, g.b))?.order ?? 0) > 0) continue;
      const own = joined.get(keyOf(g.a, g.b));
      const done = g.ends === 'event' ? own ?? gone
        : g.ends === 'hop' ? hopped.get(keyOf(g.a, g.b)) ?? gone
        : g.ends === 'solid' && step!.strike != null ? smooth(clamp(((inp.t - step!.strike) * step!.duration) / 0.06, 0, 1)) : 0;
      const since = sinceOf(g);
      const op = since * Math.min(opacity(neg), opacity(plus)) * (own === undefined ? 1 - done ** 3 : 1 - smooth(clamp((done - 0.35) / 0.5, 0, 1)));
      if (op < 0.02) continue;
      const [rn, rp] = [R(neg), R(plus)];
      // Where the electrons are now: the pair that is going over, else the lone pair that faces the other.
      let seat = seatOfMove(neg, plus);
      if (!seat && g.seat) {
        const seatWorld = g.seat.after ? step!.after : step!.before;
        // (An atom without bonds that turns to face the other: it is the same electrons that draw, all along.)
        const spin = inp.sucked && g.seat.after ? facing(neg) ?? 0 : 0;
        const want = (intact ? aimOf(seatWorld, neg, g.seat.angle, pos) : g.seat.angle + turnOf(seatWorld, neg, pos)) + spin;
        const mine = seats.get(neg) ?? [];
        for (const s of inp.sucked && mine.some((x) => x.n === g.seat!.n) ? mine.filter((x) => x.n === g.seat!.n) : mine) if (!seat || angDist(s.ang, want) < angDist(seat.ang, want)) seat = s;
      } else if (!seat) {
        const w = topo;
        const other = (adjacency(w).get(neg) ?? []).find((o) => (w.bonds.get(keyOf(o, neg))?.order ?? 0) >= 2);
        if (other) seat = openPair(w, neg, other, plus);
      }
      const from = seat?.c ?? add(pn, scale(norm(sub(pp, pn)), rn));
      if (inp.sucked) {
        // (While its electrons go over, the pouch goes along with them and closes as it arrives.)
        const f = since * Math.min(opacity(neg), opacity(plus)) * (own === undefined ? 1 - done ** 3 : 1 - closes(done));
        const gap = dist(from, pp) - rp;
        const old = suckedBy.get(seat?.body ?? neg);
        if (!old || old.gap > gap) suckedBy.set(seat?.body ?? neg, { gap, f: f * pullAt(gap, g.force) * (seat?.share ?? 1), tint: f, lines: g.lines + 1, seat, neg, plus });
        continue;
      }
      const u = norm(sub(from, pp));
      // (Out of the electrons the way they point; if they point away from it, no further round than this.)
      const straight = angOf(from, pp);
      const v = fromAngle(seat ? straight + clamp(angDelta(straight, seat.ang), -1.1, 1.1) : straight);
      const gap = dist(from, pp) - rp;
      const near = clamp((gap - 2) / 6, 0, 1);
      if (near <= 0) continue;
      // (The signs say what draws the pair: they are over as soon as it goes.)
      const said = op * clamp((gap - 9) / 5, 0, 1) * (1 - smooth(clamp(done / 0.25, 0, 1)));
      const id = `${inp.uid ?? 'p'}-pull${pullCount++}`;
      const wide = g.lines <= 2 ? SIDE : g.lines === 3 ? SIDE * 1.35 : SIDE * 1.7;
      const bow = clamp(gap * 0.13, 0, 12);
      const lines: string[] = [];
      for (let i = 0; i < g.lines; i++) {
        // (Two single electrons, each drawn to the other's atom: one line passes above, the other below.)
        const k = g.lines > 1 ? (2 * i) / (g.lines - 1) - 1 : 1;
        const p = add(from, scale(perp(v), k * wide));
        const off = k * Math.min(wide, rp * 0.45);
        const q = add(add(pp, scale(u, Math.sqrt(rp * rp - off * off))), scale(perp(u), -off));
        const c1 = add(add(p, scale(v, clamp(gap * 0.4, 2, 30))), scale(perp(v), k * bow));
        const c2 = add(add(q, scale(u, clamp(gap * 0.4, 2, 40))), scale(perp(u), -k * bow));
        lines.push(`<path class="pull line" style="stroke:url(#${id})" d="M${f1(p.x)} ${f1(p.y)}C${f1(c1.x)} ${f1(c1.y)} ${f1(c2.x)} ${f1(c2.y)} ${f1(q.x)} ${f1(q.y)}" stroke-width="1.8" opacity="${(0.85 * op * near).toFixed(2)}"/>`);
      }
      under.push(`<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(from.x)}" y1="${f1(from.y)}" x2="${f1(pp.x)}" y2="${f1(pp.y)}"><stop offset="0" class="q-neg"/><stop offset="1" class="q-pos"/></linearGradient></defs>`, ...lines);
      const mark = (c: Vec, plusSign: boolean) =>
        said > 0.02 && over.push(`<text class="pq end ${plusSign ? 'pos' : 'neg'}" x="${f1(c.x)}" y="${f1(c.y)}" dy="0.35em" style="font-size:${f1(17 * clamp(inp.eScale, 1, 1.5))}px" opacity="${said.toFixed(2)}">${plusSign ? '+' : '−'}</text>`);
      if (g.sign < 0 ? g.markA : g.markB) mark(seat ? besideSeat(from, seat.ang, g.room.neg) : besideRim(pn, rn, angOf(pn, pp), g.room.neg), false);
      if (g.sign < 0 ? g.markB : g.markA) mark(besideRim(pp, rp, angOf(pp, from), g.room.pos), true);
    }
  };
  const pulls = () => {
    if (inp.grips) {
      grips(inp.grips);
      suck();
      return press();
    }
    if (!step?.pulls?.length) return;
    const adj = adjacency(topo);
    const en = (id: string) => ELECTRONEGATIVITY[topo.atoms.get(id)?.el ?? ''] ?? 2.2;
    const show = clamp(inp.t / 0.15, 0, 1);
    const Z = step.after;
    for (const { a, b } of step.pulls) {
      const A0 = topo.atoms.get(a);
      const B0 = topo.atoms.get(b);
      const pa = pos.get(a);
      const pb = pos.get(b);
      const za = Z.atoms.get(a);
      const zb = Z.atoms.get(b);
      if (!A0 || !B0 || !pa || !pb || !za || !zb) continue;
      /** +1: short of electrons here; -1: electrons held here; 0: neither. `mark`: no charge badge says so already. */
      const lean = (x: Atom): { sign: number; mark: boolean } => {
        const q = formalCharge(topo, x);
        if (q > 0) return { sign: 1, mark: false };
        if (q < 0) return { sign: -1, mark: false };
        if ((adj.get(x.id) ?? []).some((o) => en(o) - en(x.id) >= 0.4)) return { sign: 1, mark: true };
        if (x.lp > 0 || x.rad > 0) return { sign: -1, mark: x.lp > 0 && en(x.id) >= 2.5 };
        return { sign: 0, mark: false };
      };
      const la = lean(A0);
      const lb = lean(B0);
      if (la.sign * lb.sign !== -1) continue;
      const u = norm(sub(pb, pa));
      // Which of a's pouches faces b is decided where the step ends (there they face each other squarely).
      const endDir = angOf(za, zb);
      const doms = domainsOf(Z, a);
      const facing = doms.length ? doms.reduce((m, d) => (angDist(d.angle, endDir) < angDist(m.angle, endDir) ? d : m), doms[0]) : null;
      const useTip = !!facing && angDist(facing.angle, endDir) < 0.9;
      const from = useTip ? add(pa, fromAngle(facing!.angle + turnOf(Z, a, pos), R(a) + OUT + 7)) : add(pa, scale(u, R(a) + 2));
      const to = sub(pb, scale(u, R(b) + 2));
      const op = show * Math.min(opacity(a), opacity(b));
      if (dist(from, to) > 6 && op > 0.01) {
        if (inp.cause && clear) {
          under.push(...force(from, to, la.sign < 0, op, `${inp.uid ?? 'p'}-pull${pullCount++}`));
        } else if (inp.cause) {
          // The place with electrons to spare and the place short of them draw each other: a band
          // from one colour to the other, stronger the nearer they are.
          const near = clamp(1 - (dist(from, to) - 14) / 220, 0, 1);
          const id = `${inp.uid ?? 'p'}-pull${pullCount++}`;
          const neg = la.sign < 0 ? 'neg' : 'pos';
          const posi = la.sign < 0 ? 'pos' : 'neg';
          under.push(
            `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f1(from.x)}" y1="${f1(from.y)}" x2="${f1(to.x)}" y2="${f1(to.y)}"><stop offset="0" class="q-${neg}"/><stop offset="1" class="q-${posi}"/></linearGradient></defs>` +
              `<line class="pull band" style="stroke:url(#${id})" x1="${f1(from.x)}" y1="${f1(from.y)}" x2="${f1(to.x)}" y2="${f1(to.y)}" stroke-width="${f1(3 + 7 * near * near)}" opacity="${f1(op * (0.25 + 0.55 * near))}"/>`,
          );
        } else over.push(`<line class="pull" x1="${f1(from.x)}" y1="${f1(from.y)}" x2="${f1(to.x)}" y2="${f1(to.y)}" opacity="${f1(op)}"/>`);
      }
      // The marks sit beside the two places, on the side of the line that is up where the step ends.
      const endUp = perp(norm(sub(zb, za))).y < 0 ? 1 : -1;
      const up = scale(perp(u), endUp);
      const mark = (c: Vec, l: { sign: number; mark: boolean }) => {
        if (!l.mark || op <= 0.01) return;
        over.push(`<text class="pq ${l.sign > 0 ? 'pos' : 'neg'}" x="${f1(c.x)}" y="${f1(c.y)}" dy="0.35em" opacity="${f1(op)}">${l.sign > 0 ? '+' : '−'}</text>`);
      };
      mark(useTip ? add(sub(from, scale(u, 7)), scale(up, 13)) : add(pa, scale(up, R(a) + 9)), la);
      mark(add(pb, scale(up, R(b) + 9)), lb);
    }
  };
  /**
   * Electrons between an atom and an electrode. Each is one dot from start to end: beside the
   * atom, on its way, or among the electrons the plate keeps. They go one after another, and the
   * atom's charge steps with each.
   */
  const plateElectrons = (o: PairsOutput) => {
    const list = (step?.arrows ?? []).filter((ar) => ar.free && !(ar.src && ar.dst));
    if (!step || !list.length || !inp.electrodes) return;
    const n = list.length;
    const charges = o.charges ?? new Map<string, number>();
    const held = o.held ?? new Map<string, number>();
    const keep = o.avoid ?? new Map<string, number[]>();
    const plate = new Map<string, number>();
    list.forEach((ar, i) => {
      const f = ar.free!;
      const el = inp.electrodes![f.plate];
      const a0 = step.before.atoms.get(f.atom);
      if (!el || !a0) return;
      const slot = plateSlot(el, f.slot);
      const p0 = f.dir === 'toPlate' ? ar.p0 : slot;
      const p1 = f.dir === 'toPlate' ? slot : ar.p1;
      const turn = ((win.frac - i / n) * n) / 0.8;
      const u = win.pre ? 0 : win.post ? 1 : hopFlight(turn, !!step.instant, !!inp.whole);
      const gone = u > 0.02;
      const there = u >= 0.999;
      if (!charges.has(f.atom)) charges.set(f.atom, formalCharge(step.before, a0));
      if (inp.whole && step.instant) {
        const g = leapt(win.pre ? 0 : win.post ? 1 : hopTurn(turn));
        held.set(f.atom, (held.get(f.atom) ?? formalCharge(step.before, a0)) + (f.dir === 'toPlate' ? g.leave : -g.arrive));
      }
      if (!keep.has(f.atom)) keep.set(f.atom, [...domainsOf(step.before, f.atom), ...domainsOf(step.after, f.atom)].map((d) => d.angle));
      if (f.dir === 'toPlate') {
        if (gone) charges.set(f.atom, charges.get(f.atom)! + 1);
        if (there) plate.set(f.plate, (plate.get(f.plate) ?? 0) + 1);
      } else {
        if (gone) plate.set(f.plate, (plate.get(f.plate) ?? 0) - 1);
        if (there) charges.set(f.atom, charges.get(f.atom)! - 1);
      }
      const bend = add(lerpV(p0, p1, 0.5), scale(perp(norm(sub(p1, p0))), Math.min(22, dist(p0, p1) * 0.18) * (i % 2 ? -1 : 1)));
      const at = (v: number): Vec => lerpV(lerpV(p0, bend, v), lerpV(bend, p1, v), v);
      const fade = win.post ? 1 - win.settle : 1;
      if (u > 0.01 && fade > 0.01) {
        let pts = '';
        const nSeg = Math.max(2, Math.round(14 * u));
        for (let j = 0; j <= nSeg; j++) {
          const q = at((u * j) / nSeg);
          pts += `${f1(q.x)},${f1(q.y)} `;
        }
        // (whole: it goes out once the electron has come to rest.)
        const seen = !inp.whole ? 1 : win.post ? 0 : 1 - smooth(clamp((hopTurn(turn) - 1) / 1.2, 0, 1));
        if (seen > 0.01) over.push(`<polyline class="etrail" points="${pts.trim()}" opacity="${f1(0.7 * fade * seen)}"/>`);
      }
      if (gone && !there) electron(at(u), ' hot fly', 1, lerp(inp.whole ? 2.9 : FLY * inp.eScale, FLY * inp.eScale, smooth(clamp(8 * u * (1 - u), 0, 1))));
      // Beside the atom: before it leaves (it shows up as the change nears), or once it has arrived.
      else if (f.dir === 'toPlate' && !gone) electron(p0, ' hot', win.pre ? win.cue : 1, 2.9);
      else if (f.dir === 'fromPlate' && there) electron(p1, ' hot', fade, 2.9);
    });
    if (held.size) {
      for (const [id, q] of held) charges.set(id, Math.round(q));
      o.held = held;
    }
    o.charges = charges;
    o.avoid = keep;
    o.plate = plate;
  };
  // The loose electrons of pieces of metal (not of electrode plates, which the stage draws).
  const seaNames = [...new Set([...(step ? step.before.crystals.keys() : []), ...(step ? step.after : topo).crystals.keys()])].filter((n) => !inp.electrodes?.[n]);
  const shiftOf = (s: Sea | null): Vec | null => {
    if (!s) return null;
    // Carried by an atom that is in the piece before and after the step (one that leaves would drag the dots along).
    for (const [id, at] of s.ref) {
      const p = pos.get(id);
      if (p && (!step || (step.before.atoms.get(id)?.lattice && step.after.atoms.get(id)?.lattice))) return sub(p, at);
    }
    const p = pos.get(s.anchor);
    return p ? sub(p, s.at) : null;
  };
  /** (whole) An electron that comes to an atom comes to rest at its edge, not on its disc. */
  const beside = (id: string | undefined, p: Vec): Vec => {
    const c = inp.whole && id ? pos.get(id) : undefined;
    return c && dist(p, c) < R(id!) + DOT + 1 ? add(c, scale(norm(sub(p, c)), R(id!) + DOT + 1)) : p;
  };
  /** Where the dot that goes over with this electron move starts and ends, as drawn now. */
  const flyer = (ar: ArrowAnim): { from: Vec; to: Vec | null } | null => {
    if (!step) return null;
    for (const name of seaNames) {
      const plan = seaPlan(step, name);
      const f = plan?.fly.get(ar);
      if (!f || !plan) continue;
      const sb = shiftOf(plan.b);
      const sa = shiftOf(plan.a) ?? sb;
      if (!sb) return null;
      return { from: add(f.from, sb), to: f.to && sa ? beside(ar.dst?.a, add(f.to, sa)) : null };
    }
    return null;
  };
  /** On the way from p to q, at u: round the atom `id`, if that lies between them (whole: not over its disc). */
  const round = (id: string | undefined, p: Vec, q: Vec, u: number): Vec => {
    const straight = lerpV(p, q, u), c = inp.whole && id ? pos.get(id) : undefined;
    if (!c) return straight;
    const least = R(id!) + DOT + 1.5;
    const near = clamp(((c.x - p.x) * (q.x - p.x) + (c.y - p.y) * (q.y - p.y)) / Math.max(1e-6, dist(p, q) ** 2), 0, 1);
    if (dist(lerpV(p, q, near), c) >= least) return straight;
    const [a, b] = [sub(p, c), sub(q, c)];
    const r = lerp(Math.hypot(a.x, a.y), Math.hypot(b.x, b.y), u), out = smooth(clamp(6 * u * (1 - u), 0, 1));
    return add(c, fromAngle(angLerp(Math.atan2(a.y, a.x), Math.atan2(b.y, b.x), u), lerp(r, Math.max(r, least), out)));
  };
  const sea = () => {
    if (inp.simple) return;
    for (const name of seaNames) {
      const plan = step ? seaPlan(step, name) : null;
      if (!plan) {
        const s = seaOf(step ? step.after : topo, name);
        const sh = shiftOf(s);
        if (!s || !sh) continue;
        const op = opacity(s.anchor);
        for (const p of s.slots) electron(add(p, sh), '', op);
        continue;
      }
      const sb = shiftOf(plan.b);
      const sa = shiftOf(plan.a) ?? sb;
      const op = opacity((plan.a ?? plan.b)!.anchor);
      const u = win.pre ? 0 : win.post ? 1 : win.prog;
      for (const d of plan.stay) {
        const p0 = d.from && sb ? add(d.from, sb) : null;
        const p1 = d.to && sa ? add(d.to, sa) : null;
        if (p0 && p1) electron(lerpV(p0, p1, u), '', op);
        else if (p0) electron(p0, '', op * (1 - u));
        else if (p1) electron(p1, '', op * u);
      }
      // The dots that go over: marked where they wait, and plain again where they end up. On the way they are drawn with the move itself.
      for (const [ar, f] of plan.fly) {
        // (One that has just come stays as clear as the atom it has come to, whatever the rest of the piece does.)
        const op = Math.max(opacity((plan.a ?? plan.b)!.anchor), ar.dst?.a && pos.has(ar.dst.a) ? opacity(ar.dst.a) : 0);
        if (win.pre && sb) electron(add(f.from, sb), ' hot', op);
        else if (win.post && f.to && sa) {
          // From where it went in, to its place among the others: one and the same dot.
          const to = beside(ar.dst?.a, add(f.to, sa));
          const p = f.slot ? round(ar.dst?.a, to, add(f.slot, sa), smooth(win.settle)) : to;
          electron(p, win.settle < 1 ? ' hot' : '', f.slot ? op : op * (1 - win.settle));
        }
      }
    }
  };

  /** (whole) What the pulls do to the atoms, and what the pairs on their way do, is one thing. */
  const swaying = (o: PairsOutput) => {
    if (!swayed.size) return;
    const lean = (o.lean ??= new Map<string, Lean>());
    for (const [id, a] of swayed) {
      const b = lean.get(id);
      const sum = b ? add(fromAngle(a.ang, a.by), fromAngle(b.ang, b.by)) : fromAngle(a.ang, a.by);
      const mouths = [...(b?.mouths ?? [])];
      // (The same opening, seen twice: it is as wide open as the one or the other has it.)
      for (const m of a.mouths) {
        const i = mouths.findIndex((x) => angDist(x.ang, m.ang) < 0.3);
        if (i < 0) mouths.push(m);
        else if (mouths[i].open < m.open) mouths[i] = { ...mouths[i], open: m.open };
      }
      lean.set(id, { ang: Math.atan2(sum.y, sum.x), by: Math.min(1, Math.hypot(sum.x, sum.y)), mouths: mouths.filter((x) => x.open > 0.02) });
    }
  };
  const finish = (o: PairsOutput): PairsOutput => {
    sea();
    pulls();
    swaying(o);
    apart();
    plateElectrons(o);
    if (edges.length) o.under.unshift(...edges);
    return o;
  };

  // Ions packed in a crystal: their own electrons are not what the scene is about, and drawing
  // eight dots on every one of them buries the crystal. They get their electrons once they are out of it.
  // (But where one of their pairs draws something to it, that pair is just what the scene is about.)
  const packed = new Set<string>();
  for (const ids of topo.crystals.values()) for (const id of ids) packed.add(id);
  const waking = (id: string): number => {
    if (!inp.awake) return 0;
    const [now, was] = [inp.awake.now.has(id), inp.awake.was.has(id)];
    if (now === was || !step) return now ? 1 : 0;
    const u = smooth(clamp((inp.t * step.duration) / 0.3, 0, 1));
    return now ? u : 1 - u;
  };

  const one = () => 1;
  const netNew = new Set<string>();
  if (step && !step.events.length) for (const [k, b] of step.after.bonds) if (b.order > 0 && !(step.before.bonds.get(k)?.order ?? 0)) netNew.add(k);
  // Electron moves of this step: the ones the script wrote, and for a net reaction the pairs that change holders.
  const bound: ArrowAnim[] = step ? step.arrows.filter((ar) => ar.src && ar.dst) : [];
  /** Part of the change window in which a move happens (the whole of it unless said otherwise). */
  const span = new Map<ArrowAnim, [number, number]>();
  const nShift = step?.shifts?.length ?? 0;
  // One event (StepAnim.instant): every pair of the step holds until the same instant and changes in it.
  const K = step?.instant ? reachOf(step.instant) : null;
  for (const [i, sh] of (step?.shifts ?? []).entries()) {
    // The source's lone pair is chosen by the direction of p0: toward the atom it will join.
    const other = sh.dst.kind === 'bond' ? (sh.dst.a === sh.src.a ? sh.dst.b! : sh.dst.a) : sh.dst.a;
    const o = step!.before.atoms.get(other);
    const p0 = o ? { x: o.x, y: o.y } : { x: 0, y: 0 };
    const ar: ArrowAnim = { kind: 'pair', p0, c: p0, p1: p0, line: 0, src: sh.src, dst: sh.dst };
    // A net reaction's four pairs change as one movement: the second exchange begins while the
    // first is still letting go, so that no piece (an OH, say) is seen cut loose and waiting.
    if (nShift === 4 && !K) span.set(ar, i < 2 ? [0, 0.62] : [0.3, 1]);
    bound.push(ar);
  }
  // (whole: the electrons that make an ion part of an electrode are drawn as they come, not a second time as a pair that comes up.)
  const plated = new Set(inp.whole && step ? step.arrows.flatMap((ar) => (ar.free && !(ar.src && ar.dst) && step.after.atoms.get(ar.free.atom)?.lattice ? [ar.free.atom] : [])) : []);
  if (!step || !bound.length || step.events.length) {
    // Nothing is carried by electrons here. A change without them (a net reaction) fades from the old pouches to the new.
    if (step && win.during && !step.events.length && !step.stages) {
      const changed = new Set<string>();
      for (const [k, b] of step.before.bonds) if ((step.after.bonds.get(k)?.order ?? 0) !== b.order) changed.add(b.a).add(b.b);
      for (const [k, b] of step.after.bonds) if ((step.before.bonds.get(k)?.order ?? 0) !== b.order) changed.add(b.a).add(b.b);
      for (const [id, a] of step.after.atoms) {
        const b = step.before.atoms.get(id);
        if (b && (b.lp !== a.lp || b.rad !== a.rad)) changed.add(id);
      }
      if (changed.size) {
        still(step.before, (id) => (changed.has(id) ? 1 - win.prog : step.appear.has(id) ? 0 : 1));
        still(step.after, (id) => (plated.has(id) ? 0 : changed.has(id) ? win.prog : step.appear.has(id) ? 1 : 0), undefined, undefined, 0, netNew);
        return finish({ under, over });
      }
    }
    still(topo, one, undefined, undefined, 0, step && win.post ? netNew : undefined);
    return finish({ under, over });
  }

  // ---------------------------------------------------------------- a step in which electrons move

  const B = step.before;
  const A = step.after;
  /** Where a direction of atom `id` is now, that is `ang` in the world before the step, or in the one after it. */
  const aimB = (id: string, ang: number, at = pos) => (intact ? aimOf(B, id, ang, at) : ang + turnOf(B, id, at));
  const aimA = (id: string, ang: number, at = pos) => (intact ? aimOf(A, id, ang, at) : ang + turnOf(A, id, at));

  // Lone pouches of every atom the arrows touch, before and after, with the electrons the arrows take or bring counted off.
  const touched = new Set<string>();
  for (const ar of bound) {
    for (const e of [ar.src!, ar.dst!]) {
      touched.add(e.a);
      if (e.b) touched.add(e.b);
    }
  }
  const d0 = new Map<string, (Dom & { left: number })[]>();
  const d1 = new Map<string, (Dom & { left: number })[]>();
  for (const id of touched) {
    d0.set(id, domainsOf(B, id).map((d) => ({ ...d, left: d.n })));
    d1.set(id, domainsOf(A, id).map((d) => ({ ...d, left: d.n })));
  }
  const takeFrom = (list: (Dom & { left: number })[] | undefined, want: number, need: number, preferN?: number, shun?: number): (Dom & { left: number }) | null => {
    let cands = (list ?? []).filter((d) => d.left >= need && (preferN === undefined || d.n === preferN));
    if (!cands.length) cands = (list ?? []).filter((d) => d.left >= need);
    if (!cands.length) return null;
    let best = cands.reduce((b, d) => (angDist(d.angle, want) < angDist(b.angle, want) ? d : b), cands[0]);
    // (Of two places as near, the one away from what drives the pair out.)
    if (shun !== undefined) best = cands.filter((d) => angDist(d.angle, want) < angDist(best.angle, want) + 0.25).reduce((b, d) => (angDist(d.angle, shun) > angDist(b.angle, shun) + 0.01 ? d : b), best);
    best.left -= need;
    return best;
  };

  interface Move {
    ar: ArrowAnim;
    pair: boolean;
    /** Lone pouch the electrons leave (atom-side source). */
    from: (Dom & { left: number }) | null;
    /** Lone pouch they end in (atom-side destination). */
    to: (Dom & { left: number }) | null;
    /** For a single electron: which of the two places of a pair it leaves and takes (+1 / -1). */
    side0: number;
    side1: number;
  }
  /** (solo) The direction from the atom `id` to `other` in the instant of the event, as it would be if `id` lay as it does in `w` (the world before the step, or after it). */
  const whenIn = (w: World, id: string, other: string): number | null => {
    if (!step.phase || !w.atoms.has(id) || !w.atoms.has(other)) return null;
    const t = lerp(step.phase.b0, step.phase.b1, K?.snap ?? 0.5);
    const at = new Map([id, other, ...(adjacency(w).get(id) ?? [])].map((x) => {
      const a = w.atoms.get(x)!, tr = step.tracks.get(x);
      return [x, tr ? trackAt(tr, t) : { x: a.x, y: a.y }] as const;
    }));
    return angOf(at.get(id)!, at.get(other)!) - turnOf(w, id, at);
  };
  const whole = !!inp.flow && !!inp.whole;
  /** One electron that goes from one atom to another by itself. */
  const isJump = (m: Move) => !m.pair && m.ar.src!.kind !== 'bond' && m.ar.dst!.kind === 'atom' && m.ar.dst!.a !== m.ar.src!.a;
  const moves: Move[] = [];
  const fromCount = new Map<string, number>();
  const toCount = new Map<string, number>();
  const nextSide = (m: Map<string, number>, k: string) => {
    const n = m.get(k) ?? 0;
    m.set(k, n + 1);
    return n % 2 ? -1 : 1;
  };
  for (const ar of bound) {
    const S = ar.src!;
    const D = ar.dst!;
    const pair = ar.kind === 'pair';
    const need = pair ? 2 : 1;
    let from: Move['from'] = null;
    let to: Move['to'] = null;
    if (S.kind !== 'bond') {
      const a = B.atoms.get(S.a);
      let want = a ? Math.atan2(ar.p0.y - a.y, ar.p0.x - a.x) : 0;
      if (inp.solo && pair && D.kind === 'bond') {
        const met = whenIn(B, S.a, D.a === S.a ? D.b! : D.a);
        // Where the other one is as they meet, not where it was before the two turned to each other. If the atom gets back
        // a pair from a third that it lets go of in this step, no other pair may lie between the two: that one would be in the way.
        if (met !== null) {
          const back = bound.find((x) => x.src!.kind === 'bond' && x.dst!.kind === 'atom' && x.dst!.a === S.a);
          const X = back && B.atoms.get(back.src!.a === S.a ? back.src!.b! : back.src!.a);
          const all = d0.get(S.a) ?? [];
          const cost = (d: Dom): number => angDist(d.angle, met) + (X && a ? all.filter((o) => {
            const [whole, part] = [angDelta(met, angOf(a, X)), angDelta(met, o.angle)];
            return o !== d && Math.sign(part) === Math.sign(whole) && Math.abs(part) < Math.abs(whole);
          }).length * 1.2 : 0);
          const free = all.filter((d) => d.n === 2 && d.left === 2);
          if (free.length) want = free.reduce((b, d) => (cost(d) < cost(b) - 0.01 ? d : b)).angle;
        }
      }
      const single = !pair && (S.kind === 'e' || (S.kind === 'atom' && (a?.rad ?? 0) > 0));
      from = takeFrom(d0.get(S.a), want, need, pair ? 2 : single ? 1 : undefined);
    }
    if (D.kind === 'atom') {
      // The pouch nearest to where the electrons come from (as the worlds' own coordinates have it).
      const other = S.kind === 'bond' ? (S.a === D.a ? S.b! : S.a) : S.a;
      const p = B.atoms.get(D.a) ?? A.atoms.get(D.a);
      const q = B.atoms.get(other) ?? A.atoms.get(other);
      // (solo: by where the two are as they part, not where they were before either of them turned.)
      const want = (inp.solo && pair ? whenIn(A, D.a, other) : null) ?? (p && q ? angOf(p, q) : 0);
      // One electron either starts a pouch of its own or completes one that had a single electron.
      let shun: number | undefined;
      if (intact && S.kind === 'bond') {
        const comer = bound.find((x) => x !== ar && x.dst!.kind === 'bond' && (x.dst!.a === other || x.dst!.b === other) && x.dst!.a !== D.a && x.dst!.b !== D.a);
        const from = comer && A.atoms.get(comer.dst!.a === other ? comer.dst!.b! : comer.dst!.a);
        const at = A.atoms.get(D.a);
        if (from && at) shun = angOf(at, from);
      }
      to = takeFrom(d1.get(D.a), want, need, pair ? 2 : 1, shun);
    }
    const sk = S.kind === 'bond' ? `b:${keyOf(S.a, S.b!)}` : `a:${S.a}:${from?.angle.toFixed(2)}`;
    const dk = D.kind === 'bond' ? `b:${keyOf(D.a, D.b!)}` : `a:${D.a}:${to?.angle.toFixed(2)}`;
    moves.push({ ar, pair, from, to, side0: nextSide(fromCount, sk), side1: nextSide(toCount, dk) });
  }

  if (whole) for (const m of moves) {
    const [S, D] = [m.ar.src!, m.ar.dst!];
    if (m.pair) continue;
    // (Two that go over from one pair to another keep to their sides of the gap; two that make a bond, one from each atom, come in as they push each other aside.)
    if (isJump(m) && m.from?.n === 2 && m.to?.n === 2) m.side1 = -m.side0;
    if (S.kind !== 'bond' && D.kind === 'bond' && moves.some((o) => o !== m && !o.pair && o.ar.src!.kind !== 'bond' && o.ar.src!.a !== S.a && o.ar.dst!.kind === 'bond' && keyOf(o.ar.dst!.a, o.ar.dst!.b!) === keyOf(D.a, D.b!))) m.side1 = S.a > (D.a === S.a ? D.b! : D.a) ? 1 : -1;
  }
  if (intact) for (const m of moves) {
    const [S, D] = [m.ar.src!, m.ar.dst!];
    /** The side of the bond x–y, by the coordinates of `w`, on which the direction `way` lies. */
    const sideOf = (w: World, x: string, y: string, way: number | null): number | undefined => {
      const [p, q] = x < y ? [w.atoms.get(x), w.atoms.get(y)] : [w.atoms.get(y), w.atoms.get(x)];
      if (!p || !q || way === null) return undefined;
      const s = Math.sin(angDelta(angOf(p, q), way));
      return Math.abs(s) < 0.05 ? undefined : Math.sign(s);
    };
    const shared = S.kind === 'bond' && D.kind === 'bond' ? [S.a, S.b!].find((x) => x === D.a || x === D.b) : undefined;
    const wayTo = (w: World, end: ElectronEnd): number | null => {
      const [h, o] = [w.atoms.get(shared!), w.atoms.get(end.a === shared ? end.b! : end.a)];
      return h && o ? angOf(h, o) : null;
    };
    if (S.kind === 'bond') {
      const s = D.kind === 'atom' ? sideOf(A, S.a, S.b!, m.to?.angle ?? null) : shared ? sideOf(A, S.a, S.b!, wayTo(A, D)) : undefined;
      if (s && !sides.before.has(keyOf(S.a, S.b!))) sides.before.set(keyOf(S.a, S.b!), s);
    }
    if (D.kind === 'bond') {
      const s = S.kind !== 'bond' ? sideOf(B, D.a, D.b!, m.from?.angle ?? null) : shared ? sideOf(B, D.a, D.b!, wayTo(B, S)) : undefined;
      if (s && !sides.after.has(keyOf(D.a, D.b!))) sides.after.set(keyOf(D.a, D.b!), s);
    }
  }
  // (The strands that stay keep their side.)
  for (const [k, s] of sides.before) if (!sides.after.has(k)) sides.after.set(k, s);
  for (const [k, s] of sides.after) if (!sides.before.has(k)) sides.before.set(k, s);

  // (What does not itself move but changes with the event, such as the strands that stay in a bond
  // whose order changes, changes in the instant too.)
  const e = win.during ? (K ? reachPairs(win.frac, K).charge : win.prog) : win.post ? 1 : 0;
  gone = e;
  // The pairs an atom keeps make room for what has come or close up after what has gone: set off by
  // the instant, quickly, but turning (they are pushed round, they do not change places).
  // (Follow: most of it while the instant is being watched, or the pair that arrives would lie on one that is still there.)
  const after0 = win.during && K ? 1 - Math.pow(1 - clamp((win.frac - K.snap) / (1 - K.snap), 0, 1), 2.2) : e;
  const eTurn = inp.follow && K ? lerp(e, after0, 0.25) : after0;
  // (solo: those of an atom that no pair comes to or goes from wait until the last pair has arrived.)
  const late = K ? smooth(clamp((win.frac - K.hit) / (1 - K.hit) / 0.8, 0, 1)) : e;
  // Within a move's part of the window, a pouch that takes hold of a new atom goes first and one
  // that lets go of an atom follows, so that in between the atom is held from both sides. An atom
  // that is snatched from one molecule by another (step.handed) is the other way round: it is let
  // go first, crosses bare, and is taken as it lands (the engine moves it by the same clock).
  // By reach (handed.reach) the atom is never held by nothing: the taker's pair reaches it while the
  // old bond, stretched thin, still holds it, and it changes hands in the instant they meet.
  const snatched = new Map((step.handed ?? []).map((h) => [h.id, h]));
  // (CompileOptions.follow: inside the instant each pair goes when the one before it has set it off.)
  const lastInRow = K && step.chain ? Math.max(0, ...step.chain) : 0;
  /** The time of one move: that of the event, or its own place in the row. */
  const clockOf = (ar: ArrowAnim, f: number) => (lastInRow ? inTurn(f, K!, step.chain![bound.indexOf(ar)] ?? 0, lastInRow, step.next) : f);
  const solo = !!inp.solo && intact && !!K;
  /** (solo) How much the eye is to be on the pair of this move at this moment. */
  const stands = (ar: ArrowAnim): number => (solo ? onTurn(win.pre ? 0 : win.post ? 1 : win.frac, K!, lastInRow ? step.chain![bound.indexOf(ar)] ?? 0 : 0, lastInRow, step.next, AFTERGLOW / Math.max(1e-6, (step.phase!.b1 - step.phase!.b0) * step.duration)) : 1);
  const told = !solo || !bound.length ? undefined : (ids: string[]): number | null => {
    const own = bound.map((ar, i) => (![ar.src, ar.dst].some((e) => e && (ids.includes(e.a) || (!!e.b && ids.includes(e.b)))) ? -1 : step.chain?.[i] ?? 0)).filter((rank) => rank >= 0);
    if (!own.length) return null;
    // (whole: its sign and its light go with the colour of its atoms, as far as that has gone from what it was to what it will be.)
    if (whole && win.during && ids.every((id) => chargeEnds.has(id) && nowQ?.has(id))) {
      const [q0, q1, q] = [0, 1].map((k) => ids.reduce((sum, id) => sum + chargeEnds.get(id)![k], 0)).concat(ids.reduce((sum, id) => sum + nowQ!.get(id)!, 0));
      if (Math.abs(q1 - q0) > 0.4) return clamp((q - q0) / (q1 - q0), 0, 1);
    }
    const f = inTurn(win.pre ? 0 : win.post ? 1 : win.frac, K!, Math.max(...own), lastInRow, step.next);
    return smooth(clamp(((f - K!.snap) / (K!.hit - K!.snap) - 0.6) / 0.4, 0, 1));
  };
  // (solo: what draws a pair whose turn has not come shows as the one before it is all but there: it is what that one leaves behind that draws.)
  if (solo && lastInRow) for (const ar of bound) {
    const rank = step.chain![bound.indexOf(ar)] ?? 0;
    if (rank && ar.dst!.kind === 'bond') laterPull.set(keyOf(ar.dst!.a, ar.dst!.b!), smooth(clamp(((win.pre ? 0 : win.post ? 1 : clamp((win.frac - K!.snap) / (K!.hit - K!.snap), 0, 1)) * (1 + lastInRow * (step.next ?? NEXT_AT)) - rank * (step.next ?? NEXT_AT) + 0.34) / 0.34, 0, 1)));
  }
  /** The atom that is handed from one molecule to another by this move, if any. */
  const handedBy = (ar: ArrowAnim) => {
    const S = ar.src!;
    const D = ar.dst!;
    const other = S.kind !== 'bond' && D.kind === 'bond' ? (D.a === S.a ? D.b : D.a)
      : S.kind === 'bond' && D.kind === 'atom' ? (S.a === D.a ? S.b : S.a) : undefined;
    return other ? snatched.get(other) : undefined;
  };
  const timing = (ar: ArrowAnim, f: number): { take: number; let: number; thin?: number; charge?: number; spring?: number } => {
    const lf = clockOf(ar, f);
    const S = ar.src!;
    const D = ar.dst!;
    const h = handedBy(ar);
    if (h) return h.reach ? reachPairs(lf, reachOf(h.reach)) : snatchPairs(lf);
    // An electron the handed atom keeps (it swings from the old partner to the new one, as when a
    // radical takes an H) goes across with the atom, in the snap: not ahead of it, where it would
    // cut across the pair that is reaching.
    if (S.kind === 'bond' && D.kind === 'bond') {
      const kept = [S.a, S.b!].find((x) => x === D.a || x === D.b);
      const hk = kept ? snatched.get(kept) : undefined;
      if (hk?.reach && hk.reach !== 'soft') {
        const c = reachPairs(lf, reachOf(hk.reach)).charge;
        return { take: c, let: c };
      }
    }
    if (K) {
      // A pair that swings from one partner to another leans toward the new one, then is over in the instant.
      const r = reachPairs(lf, K);
      return S.kind === 'bond' && D.kind === 'bond' ? { take: r.take, let: r.take, charge: r.charge } : r;
    }
    return { take: smooth(clamp(lf / 0.62, 0, 1)), let: smooth(clamp((lf - 0.38) / 0.62, 0, 1)) };
  };

  /**
   * An electron that goes from one atom to another atom flies there. Everything else stays with
   * an atom throughout and is drawn as a pouch (two electrons) or half a pouch (one) that changes
   * its other end.
   */

  /** Sideways direction of the bond a–b, the same whichever atom it is seen from. */
  const across = (a: string, b: string): Vec => {
    const [x, y] = a < b ? [a, b] : [b, a];
    return perp(norm(sub(pos.get(y)!, pos.get(x)!)));
  };
  const freeTip = (id: string, ang: number) => add(pos.get(id)!, fromAngle(ang, R(id) + OUT));
  /** The end of strand `o` of the bond a–b at atom b. */
  const inner = (a: string, b: string, o: number) => {
    const pa = pos.get(a)!;
    const pb = pos.get(b)!;
    return add(sub(pb, scale(norm(sub(pb, pa)), inset(b, o))), scale(across(a, b), o));
  };

  /** Where a single electron sits at its source or destination. */
  const site = (m: Move, end: 'src' | 'dst'): Vec | null => {
    const E = end === 'src' ? m.ar.src! : m.ar.dst!;
    const dom = end === 'src' ? m.from : m.to;
    const side = end === 'src' ? m.side0 : m.side1;
    const p = pos.get(E.a);
    if (!p || E.kind === 'bond') return null;
    const fl = flyer(m.ar);
    if (fl && end === 'src') return fl.from;
    if (fl?.to && end === 'dst') return fl.to;
    if (!dom) return add(p, fromAngle(Math.atan2(m.ar.p0.y - (B.atoms.get(E.a)?.y ?? 0), m.ar.p0.x - (B.atoms.get(E.a)?.x ?? 0)), R(E.a) + OUT));
    const ang = (end === 'src' ? aimB : aimA)(E.a, dom.angle);
    const c = add(p, fromAngle(ang, R(E.a) + OUT));
    return dom.n >= 2 ? add(c, fromAngle(ang + Math.PI / 2, SIDE * side)) : c;
  };

  // Electrons that fly leave one after another, so that the charges can be seen to change one electron at a time.
  const jumps = moves.filter(isJump);
  const perSource = new Map<string, Move[]>();
  for (const m of jumps) (perSource.get(m.ar.src!.a) ?? perSource.set(m.ar.src!.a, []).get(m.ar.src!.a)!).push(m);
  const flight = new Map<Move, number>();
  /** The same, evenly in time (timeline.ts, hopTurn). */
  const leap = new Map<Move, number>();
  for (const list of perSource.values()) {
    list.forEach((m, i) => {
      const t0 = i / list.length;
      // Each flight ends a little before the next begins: a beat in which the charges can be read.
      const turn = ((win.frac - t0) * list.length) / 0.8;
      flight.set(m, win.during ? hopFlight(turn, !!K, whole) : e);
      leap.set(m, win.during ? hopTurn(turn) : e);
    });
  }
  /** (During the change) where the pair of each move is drawn. */
  const carried = new Map<Move, Seat>();
  seatOfMove = (neg, plus) => {
    const joins = (E: ElectronEnd) => E.kind === 'bond' && (E.a === neg || E.b === neg) && (E.a === plus || E.b === plus);
    for (const m of moves) {
      const [S, D] = [m.ar.src!, m.ar.dst!];
      if (isJump(m) ? S.a === neg && D.a === plus && (flight.get(m) ?? 0) < 0.5 : joins(D) && !joins(S)) {
        if (isJump(m)) {
          // (Sucked: the pouch it waits in.)
          const waits = inp.sucked && m.from ? seats.get(neg)?.find((s) => angDist(s.ang, aimB(neg, m.from!.angle)) < 0.05) : undefined;
          if (waits) return waits;
          const c = site(m, 'src');
          return c ? { c, ang: angOf(pos.get(neg)!, c) } : null;
        }
        if (carried.has(m)) {
          // (The pair of a double bond comes out of the side of its strand; once it has let go it is a pouch like any other.)
          const w = ways.get(m);
          if (!w || S.kind !== 'bond' || !inp.sucked) return carried.get(m)!;
          const c = carried.get(m)!;
          const [near, far] = [1 - smooth(clamp(w.ang / 0.3, 0, 1)), smooth(clamp((w.ang - 0.3) / 0.3, 0, 1))];
          if (near <= 0) return { ...c, share: far };
          const [a, b, to] = [pos.get(S.a)!, pos.get(S.b!)!, pos.get(plus)!];
          const out = perp(norm(sub(b, a)));
          const side = out.x * (to.x - c.c.x) + out.y * (to.y - c.c.y) < 0 ? scale(out, -1) : out;
          return { c: c.c, ang: Math.atan2(side.y, side.x), body: c.body, bulge: true, share: near };
        }
        if (win.post) return null;
        if (S.kind !== 'bond') {
          if (!m.from || !pos.has(neg)) return null;
          const ang = aimB(neg, m.from.angle);
          return seats.get(neg)?.find((s) => angDist(s.ang, ang) < 0.02) ?? { c: freeTip(neg, ang), ang };
        }
        return openPair(B, S.a, S.b!, plus);
      }
    }
    return null;
  };
  const left = (m: Move) => (flight.get(m) ?? 0) > 0.02;
  const arrived = (m: Move) => (flight.get(m) ?? 0) >= 0.999;
  for (const m of jumps) {
    const [from, to] = [m.ar.src!.a, m.ar.dst!.a];
    if (hopped.has(keyOf(from, to))) continue;
    const row = jumps.filter((o) => o.ar.src!.a === from && o.ar.dst!.a === to);
    const [x, y] = [B.atoms.get(from), B.atoms.get(to)];
    const [qx, qy] = [x ? formalCharge(B, x) : 0, y ? formalCharge(B, y) : 0];
    const turns = row.findIndex((_, i) => qx + i + 1 > 0 || qy - i - 1 <= 0);
    hopped.set(keyOf(from, to), clamp(flight.get(row[turns < 0 ? row.length - 1 : turns]) ?? 0, 0, 1));
  }
  const arc = (m: Move): ((u: number) => Vec) | null => {
    const p0 = site(m, 'src');
    const p1 = site(m, 'dst');
    if (!p0 || !p1) return null;
    const bend = add(lerpV(p0, p1, 0.5), scale(perp(norm(sub(p1, p0))), Math.min(26, dist(p0, p1) * 0.22) * m.side0));
    return (u) => lerpV(lerpV(p0, bend, u), lerpV(bend, p1, u), u);
  };
  const trail = (m: Move, upTo: number, op: number) => {
    const at = arc(m);
    if (!at || upTo <= 0.01 || op <= 0.01) return;
    let pts = '';
    const nSeg = Math.max(2, Math.round(14 * upTo));
    for (let i = 0; i <= nSeg; i++) {
      const q = at((upTo * i) / nSeg);
      pts += `${f1(q.x)},${f1(q.y)} `;
    }
    over.push(`<polyline class="etrail" points="${pts.trim()}" opacity="${f1(op)}"/>`);
  };

  // Directions the flying electrons' pouches take up around their atoms: the charge badge keeps
  // clear of them through the whole step, so that it does not move when the electrons start or stop.
  const avoid = new Map<string, number[]>();
  for (const m of jumps) {
    if (m.from) (avoid.get(m.ar.src!.a) ?? avoid.set(m.ar.src!.a, []).get(m.ar.src!.a)!).push(aimB(m.ar.src!.a, m.from.angle));
    if (m.to) (avoid.get(m.ar.dst!.a) ?? avoid.set(m.ar.dst!.a, []).get(m.ar.dst!.a)!).push(aimA(m.ar.dst!.a, m.to.angle));
  }

  // ---- the charge of each atom at this moment, from where the electrons are in their moves.
  // An electron counts for the atom that holds it; a shared one counts half for each of the two.
  // So an atom turns positive exactly as far as its pair has gone out to another atom, and
  // negative as far as a shared pair has drawn back onto it.
  /**
   * (flow) What goes into each atom and out of it at this moment: how much charge that will make in all (+ where electrons
   * are lost), how far it has gone, and on which side of the atom the electrons come in or go out. Also whether it takes up
   * room at the atom or makes some (`room` 1: electrons that were not round it before, -1: electrons that will not be round it
   * any more, 0: they are round it before and after). `holds`: they are its own, before or after, and not only shared with it.
   */
  const flows = new Map<string, { m: Move; c: number; g: number; ang: number; room: number; holds: boolean }[]>();
  /**
   * (whole) An atom has room for so many electrons round it and no more (as many as it has before the event or after it,
   * whichever is more). A pair that comes to one that is full is not its own yet: it stands at the door, in its pouch, and
   * drives the electrons of the atom to the far side, onto the pair that will have to go. `over`: how much there is without room.
   */
  /** (whole) The charge of each atom before the event and after it. */
  const chargeEnds = new Map<string, [number, number]>();
  const crowding = (id: string): { over: number; came: number; went: number; spare: number } => {
    let [came, went, all, off] = [0, 0, 0, 0];
    for (const { c, g, room } of flows.get(id) ?? []) {
      if (room > 0) [came, all] = [came + Math.abs(c) * g, all + Math.abs(c)];
      if (room < 0) [went, off] = [went + Math.abs(c) * g, off + Math.abs(c)];
    }
    const spare = Math.max(0, all - off);
    return { over: Math.max(0, came - went - spare), came, went, spare };
  };
  /**
   * (flow) The charge of an atom at its edge in the direction `ang` (`deep` 1), or on the way there from its middle. Electrons
   * go through it as a front: those that come fill it from the side they come in by, those that go leave it from the far side first.
   */
  const chargeAt = (id: string, now: number, ang: number, deep = 1): number => {
    let q = now;
    for (const { c, g, ang: side } of flows.get(id) ?? []) {
      const along = deep * Math.cos(ang - (c < 0 ? side : side + Math.PI));
      q += c * (covered(frontAt(g), along) - g);
    }
    return q;
  };
  /** (flow) How many electrons more than before there are at the edge of an atom in the direction `ang`: they are what pushes. */
  const crowdedAt = (id: string, ang: number): number =>
    (flows.get(id) ?? []).reduce((sum, { c, g, ang: side }) => sum - c * covered(frontAt(g), Math.cos(ang - (c < 0 ? side : side + Math.PI))), 0);
  const chargeNow = (): Map<string, number> | undefined => {
    if (!inp.cause || !win.during) return undefined;
    const share = (E: ElectronEnd, id: string) => (E.kind === 'bond' ? (E.a === id || E.b === id ? 0.5 : 0) : E.a === id ? 1 : 0);
    const prog = (m: Move): { leave: number; arrive: number } => {
      if (isJump(m)) {
        if (whole && K) return leapt(leap.get(m) ?? 0);
        const u = flight.get(m) ?? 0;
        // (flow: while it is on its way, not in the moment it starts, so that the colour can be seen to go.)
        const x = 1 - Math.pow(1 - u, 0.4); // (the time of the leap, timeline.ts, hopFlight)
        return inp.flow ? { leave: smooth(clamp(x / 0.65, 0, 1)), arrive: smooth(clamp((x - 0.4) / 0.6, 0, 1)) } : { leave: clamp(u * 5, 0, 1), arrive: clamp((u - 0.8) * 5, 0, 1) };
      }
      const S = m.ar.src!;
      const D = m.ar.dst!;
      const [f0, f1] = span.get(m.ar) ?? [0, 1];
      const lf = clamp((win.frac - f0) / (f1 - f0), 0, 1);
      const tm = timing(m.ar, lf);
      const g = (inp.flow ? ways.get(m)?.charge : undefined) ?? tm.charge ?? (S.kind === 'bond' && D.kind === 'atom' ? tm.let : D.kind === 'bond' ? tm.take : smooth(lf));
      // (whole: the colour goes over as the pouch closes on the atom, by the same measure; a pair that swings over from another
      // atom is off that one before it is on this one.)
      if (whole && ways.has(m) && D.kind === 'bond') return S.kind !== 'bond' ? { leave: closes(g), arrive: closes(g) } : { leave: smooth(clamp(g / 0.7, 0, 1)), arrive: smooth(clamp((g - 0.62) / 0.38, 0, 1)) };
      return { leave: g, arrive: g };
    };
    const delta = new Map<string, number>();
    const total = new Map<string, number>();
    // (flow: a bond that is shared out electron by electron, one to each of its atoms, makes nothing + or −, on the way neither.)
    const evenly = (id: string): boolean => {
      const own = moves.filter((m) => [m.ar.src!.a, m.ar.src!.b, m.ar.dst!.a, m.ar.dst!.b].includes(id));
      return own.every((m) => !m.pair) && Math.abs(own.reduce((sum, m) => sum + share(m.ar.src!, id) - share(m.ar.dst!, id), 0)) < 1e-9;
    };
    const gSum = new Map<string, number>();
    const gN = new Map<string, number>();
    for (const m of moves) {
      const S = m.ar.src!;
      const D = m.ar.dst!;
      const n = m.pair ? 2 : 1;
      const g = prog(m);
      for (const id of new Set([S.a, S.b, D.a, D.b].filter(Boolean) as string[])) {
        if (inp.flow && evenly(id)) continue;
        const lose = n * share(S, id);
        const gain = n * share(D, id);
        if (inp.flow && lose !== gain && pos.has(id)) {
          const ends = [S.a, S.b, D.a, D.b].filter((x): x is string => !!x && x !== id);
          // (The atom at the other end of its way: the one that holds it all along, or for that one the one it comes from or goes to.)
          const hold = [S.a, S.b].find((x) => !!x && (x === D.a || x === D.b));
          const other = hold && hold !== id ? hold : ends[0];
          if (other && pos.has(other)) (flows.get(id) ?? flows.set(id, []).get(id)!).push({ m, c: lose - gain, g: lose > gain ? g.leave : g.arrive, ang: angOf(pos.get(id)!, pos.get(other)!), room: (gain > 0 ? 1 : 0) - (lose > 0 ? 1 : 0), holds: Math.max(lose, gain) === n });
        }
        // (whole: an atom that keeps its share of it all the while is no more + or − on the way.)
        delta.set(id, (delta.get(id) ?? 0) + (whole && lose === gain ? 0 : lose * g.leave - gain * g.arrive));
        total.set(id, (total.get(id) ?? 0) + lose - gain);
        gSum.set(id, (gSum.get(id) ?? 0) + (g.leave + g.arrive) / 2);
        gN.set(id, (gN.get(id) ?? 0) + 1);
      }
    }
    const meanG = (id: string): number => {
      if (gN.has(id)) return gSum.get(id)! / gN.get(id)!;
      // An atom the moves do not touch follows the ones that touch the atoms it is bonded to.
      const nb = [...(adjacency(B).get(id) ?? []), ...(adjacency(A).get(id) ?? [])].filter((o) => gN.has(o));
      return nb.length ? nb.reduce((sum, o) => sum + gSum.get(o)! / gN.get(o)!, 0) / nb.length : e;
    };
    const now = new Map<string, number>();
    const leans = new Map<string, { v: number; w: number }>();
    // (whole: a molecule of the solvent that takes part is counted like any other.)
    const woken = new Set(whole ? [...flows.keys()].flatMap((id) => [...component(B, id), ...component(A, id)]) : []);
    const lies = (w: World, x: Atom) => (whole && x.crowd ? leanOn(w, x) : chargeOn(w, x, inp.law ?? 'count'));
    for (const a of inp.atoms) {
      const b0 = B.atoms.get(a.id);
      const z0 = A.atoms.get(a.id);
      if (!b0 || !z0 || (a.crowd && !woken.has(a.id))) continue;
      const fb = formalCharge(B, b0);
      const fa = formalCharge(A, z0);
      const g = meanG(a.id);
      // What the bookkeeping of the moves does not account for (the lean of bonds, a net change) goes along with them.
      const rest = fa - fb - (total.get(a.id) ?? 0);
      const l0 = lies(B, b0) - fb;
      const l1 = lies(A, z0) - fa;
      leans.set(a.id, { v: lerp(l0, l1, g), w: Math.abs(l1 - l0) });
      chargeEnds.set(a.id, [fb + l0, fa + l1]);
      // (whole: what there is no room for is not the atom's: it is in the pouch, which has its colour all that while.)
      now.set(a.id, fb + (delta.get(a.id) ?? 0) + rest * g + (whole ? crowding(a.id).over : 0));
    }
    // The lean only moves charge about within a molecule: before and after it adds up to nothing.
    // Each atom's lean turns over at its own pace, so half-way the sum would not: what is over is
    // taken back from the atoms whose lean is changing, and no charge appears from nowhere.
    const adjB = adjacency(B);
    const adjA = adjacency(A);
    const seen = new Set<string>();
    for (const id of leans.keys()) {
      if (seen.has(id)) continue;
      const group = [id];
      seen.add(id);
      for (const x of group) for (const o of [...(adjB.get(x) ?? []), ...(adjA.get(x) ?? [])]) {
        if (leans.has(o) && !seen.has(o)) {
          seen.add(o);
          group.push(o);
        }
      }
      const over = group.reduce((sum, x) => sum + leans.get(x)!.v, 0);
      const weight = group.reduce((sum, x) => sum + leans.get(x)!.w, 0);
      // (whole: not so. The pairs go one after another, and an atom whose pair has come to rest would go on changing with those of
      // the others. In a piece of metal, whose electrons belong to all of it, it does.)
      const each = whole && !group.some((x) => B.atoms.get(x)?.lattice || A.atoms.get(x)?.lattice);
      for (const x of group) {
        const l = leans.get(x)!;
        now.set(x, now.get(x)! + l.v - (weight > 1e-9 && !each ? (over * l.w) / weight : 0));
      }
    }
    poolMetal(B, now);
    // (whole: an atom that becomes part of a piece of metal shares its charge with it as it gets the last of its electrons.)
    if (whole) for (const ids of A.crystals.values()) {
      const metal = ids.filter((id) => A.atoms.get(id)?.lattice && now.has(id)), fresh = metal.filter((id) => !B.atoms.get(id)?.lattice);
      if (metal.length < 2 || !fresh.length) continue;
      const g = smooth(clamp((Math.min(...fresh.map(meanG)) - 0.75) / 0.25, 0, 1)), mean = metal.reduce((sum, id) => sum + chargeOn(A, A.atoms.get(id)!, inp.law ?? 'count'), 0) / metal.length;
      for (const id of metal) now.set(id, lerp(now.get(id)!, mean, g));
    }
    return now;
  };

  // ---- before the change: everything as it was, the pouches about to change tinted
  if (win.pre) {
    const hotLone = new Map<string, Dom[]>();
    const hotBond = new Map<string, number>();
    for (const m of moves) {
      const S = m.ar.src!;
      if (stands(m.ar) < 0.5) continue;
      if (S.kind === 'bond') hotBond.set(keyOf(S.a, S.b!), 1);
      else if (m.from) (hotLone.get(S.a) ?? hotLone.set(S.a, []).get(S.a)!).push({ angle: m.from.angle, n: m.pair ? 2 : m.from.n });
    }
    still(B, one, hotLone, hotBond, win.cue);
    return finish({ under, over, avoid });
  }

  // ---- after the change: everything as it is now, the pouches that changed still tinted while the atoms settle
  if (win.post) {
    const hotLone = new Map<string, Dom[]>();
    const hotBond = new Map<string, number>();
    for (const m of moves) {
      const D = m.ar.dst!;
      if (stands(m.ar) < 0.5) continue;
      if (D.kind === 'bond') hotBond.set(keyOf(D.a, D.b!), 1);
      else if (m.to) (hotLone.get(D.a) ?? hotLone.set(D.a, []).get(D.a)!).push({ angle: m.to.angle, n: m.pair ? 2 : m.to.n });
    }
    still(A, one, hotLone, hotBond, 1 - win.settle);
    if (!whole) for (const m of jumps) trail(m, 1, 0.7 * (1 - win.settle));
    return finish({ under, over, avoid });
  }

  // ---- during the change

  // Bonds, counted in electrons: those that stay, those that pouches and half pouches carry away or bring.
  const eOut = new Map<string, number>();
  const eIn = new Map<string, number>();
  for (const m of moves) {
    const n = m.pair ? 2 : 1;
    if (m.ar.src!.kind === 'bond') eOut.set(keyOf(m.ar.src!.a, m.ar.src!.b!), (eOut.get(keyOf(m.ar.src!.a, m.ar.src!.b!)) ?? 0) + n);
    if (m.ar.dst!.kind === 'bond') eIn.set(keyOf(m.ar.dst!.a, m.ar.dst!.b!), (eIn.get(keyOf(m.ar.dst!.a, m.ar.dst!.b!)) ?? 0) + n);
  }
  /** Index of the next electron a move takes out of a bond, and of the next one it puts in (counted from the last). */
  const outNext = new Map<string, number>();
  const inNext = new Map<string, number>();
  /** (intact) How far each move has gone, measure by measure (timeline.ts, bodyGoes), and how much room it has made or taken. */
  const ways = new Map<Move, ReturnType<typeof bodyGoes>>();
  const roomIn = new Map<string, number>();
  const turnAt = new Map<string, number[]>();
  /** (solo) The same for an atom that has none of the moving pairs to itself: by the bonds that come and go at it. */
  const roomAt = new Map<string, number[]>();
  if (intact && K) for (const m of moves) {
    if (isJump(m)) continue;
    const [S, D] = [m.ar.src!, m.ar.dst!];
    const how = S.kind !== 'bond' ? 'take' : D.kind === 'atom' ? 'leave' : 'swing';
    const h = handedBy(m.ar);
    const w = bodyGoes(how, clockOf(m.ar, win.frac), h?.reach ? reachOf(h.reach) : K, m.pair, inp.flow, whole);
    ways.set(m, w);
    if (D.kind === 'bond') joined.set(keyOf(D.a, D.b!), w.charge);
    for (const [E, room] of [[S, w.room], [D, w.room]] as const) {
      if (E.kind === 'bond') {
        roomIn.set(keyOf(E.a, E.b!), Math.max(roomIn.get(keyOf(E.a, E.b!)) ?? 0, room));
        if (solo) for (const id of [E.a, E.b!]) (roomAt.get(id) ?? roomAt.set(id, []).get(id)!).push(room);
      }
      else (turnAt.get(E.a) ?? turnAt.set(E.a, []).get(E.a)!).push(w.ang);
    }
  }
  const nowQ = chargeNow();
  /** The strand `o` of the bond hold–other as a Body on `hold`. (`o` along the normal seen from the atom whose name comes first; `side`: a single electron.) */
  const strandBody = (hold: string, other: string, o: number, n: number, side = 0): Body | null => {
    const [p, q] = [pos.get(hold), pos.get(other)];
    const c = sharePoint(hold, other, 0, n > 1 && Math.abs(o) > 0.01);
    if (!p || !q || !c) return null;
    const own = hold < other ? 1 : -1;
    const [along, ang] = [inset(hold, o), angOf(p, q)];
    const flat = n <= 1 || Math.abs(o) < 0.01;
    const s = sharePoint(hold, other, o, !flat)!;
    const u = fromAngle(ang);
    return {
      foot: ang + Math.atan2(o * own, along), far: Math.hypot(along, o), ang,
      long: Math.max(1, dist(p, q) - along - inset(other, o)), wide: side && n <= 1 ? WH : strandWidth(n),
      up: (s.x - p.x) * u.x + (s.y - p.y) * u.y - along, line: flat ? ang + Math.PI / 2 : ang, dot: flat ? DOT : DOT_ALONG,
      aside: side && n <= 1 ? SIDE * side * own : 0, off: side && n > 1 ? SIDE * side * own : 0,
    };
  };
  /** The lone pair of `id` that points at `ang`, as a Body. (`side`: a single electron, in a pouch of its own if 0.) */
  const loneBody = (id: string, ang: number, pair: boolean, side = 0): Body => ({
    foot: ang, far: R(id) - 2, ang, long: OUT + 2, wide: pair ? W2 : side ? WH : W1, up: OUT + 2, line: ang + Math.PI / 2, dot: DOT, aside: SIDE * side, off: 0,
  });
  /** A pair on its way from `p` to `q`. `turn`: by how much its two electrons turn, if not simply the shorter way. */
  const between = (p: Body, q: Body, w: BodyWay, turn = lineDelta(p.line, q.line)): Body => ({
    foot: angLerp(p.foot, q.foot, w.ang), far: lerp(p.far, q.far, w.ang), ang: angLerp(p.ang, q.ang, w.ang),
    long: lerp(p.long, q.long, w.long), wide: lerp(p.wide, q.wide, w.long), up: lerp(p.up, q.up, w.up),
    line: p.line + turn * w.line, dot: lerp(p.dot, q.dot, w.line), aside: lerp(p.aside, q.aside, w.ang), off: lerp(p.off, q.off, w.line),
  });
  const drawBody = (hold: string, b: Body, pair: boolean, cls: string, op: number, dots = true, push?: { f: number; at: Vec; rim: number; clear?: number }): Seat => {
    const u = fromAngle(b.ang);
    const at = pos.get(hold)!;
    const big = b.big ?? 1;
    const [dot, side] = [b.dot * big, SIDE * big];
    const foot = add(add(at, fromAngle(b.foot, b.far)), scale(perp(u), b.aside));
    let up = b.up;
    if (pair) {
      // The two lie clear of the atom's disc, however they are turned: they never go in over it.
      const free = R(hold) + dot + 0.8;
      const near = Math.min(...[1, -1].map((s) => dist(at, add(add(foot, scale(u, up)), fromAngle(b.line, side * s)))));
      up += Math.max(0, free - near);
    }
    const c = add(foot, scale(u, up));
    const [end, wide] = [add(foot, scale(u, Math.max(b.long, up))), b.wide * (1 + (big - 1) * 0.7)];
    const body = push && Math.max(push.f, push.clear ?? 0) > 0.02 ? pressed(foot, end, b.ang, wide, cls, op, push) : pouch(foot, end, wide, cls, op);
    const s = fromAngle(b.line, pair ? side : b.off);
    if (dots) {
      electron(add(c, s), cls, op, dot, '', body);
      if (pair) electron(sub(c, s), cls, op, dot, '', body);
    }
    return { c, ang: b.ang, body, foot, wide };
  };

  if (intact) bondsNow = (id) => {
    const [was, is] = [adjacency(B).get(id) ?? [], adjacency(A).get(id) ?? []];
    return [...new Set([...was, ...is])].map((to) => {
      const by = was.includes(to) && is.includes(to) ? 1 : is.includes(to) ? joined.get(keyOf(id, to)) ?? e : 1 - (roomIn.get(keyOf(id, to)) ?? e);
      return { to, by };
    });
  };
  const keys = new Set([...B.bonds.keys(), ...A.bonds.keys()]);
  for (const k of keys) {
    const bb = B.bonds.get(k);
    const ba = A.bonds.get(k);
    const b = (ba ?? bb)!;
    if (!byId.has(b.a) || !byId.has(b.b)) continue;
    const op = opOf(b.a, b.b);
    const ob = Math.round(bb?.order ?? 0);
    const oa = Math.round(ba?.order ?? 0);
    outNext.set(k, 2 * ob - 1);
    inNext.set(k, 2 * oa - 1);
    if (crowd(b.a) || crowd(b.b)) {
      if (oa > 0) plainBond(b.a, b.b, oa, op);
      continue;
    }
    if (step.appear.has(b.a) || step.appear.has(b.b)) {
      strandOffsets(oa).forEach((o) => strand(b.a, b.b, o, oa, '', op, !aside(b.a)));
      continue;
    }
    const base = 2 * ob - (eOut.get(k) ?? 0);
    const target = 2 * oa - (eIn.get(k) ?? 0);
    const stay = Math.max(0, Math.min(base, target));
    const stable = Math.floor(stay / 2);
    const offB = intact ? offsetsOf(k, ob, B) : strandOffsets(ob);
    const offA = intact ? offsetsOf(k, oa, A) : strandOffsets(oa);
    if (intact && K) {
      // The strands that stay move over, and their electrons turn, as far as the pair beside them has made room (or has taken it).
      const [p, q] = b.a < b.b ? [b.a, b.b] : [b.b, b.a];
      const room = roomIn.get(k) ?? e;
      const m = moves.find((x) => !isJump(x) && [x.ar.src!, x.ar.dst!].some((E) => E.kind === 'bond' && keyOf(E.a, E.b!) === k));
      const goes = !!m && m.ar.src!.kind === 'bond' && keyOf(m.ar.src!.a, m.ar.src!.b!) === k;
      const side = (goes ? sides.before : sides.after).get(k) ?? 1;
      // The atom that the pair beside them lets go of first, or takes hold of last: there the room is.
      const E = m && (goes ? m.ar.src! : m.ar.dst!);
      const X = m && (goes ? m.ar.dst! : m.ar.src!);
      const open = E && X ? [E.a, E.b!].find((id) => id !== X.a && id !== X.b) : undefined;
      for (let i = 0; i < stable; i++) {
        const [s0, s1] = [strandBody(p, q, offB[i] ?? 0, ob), strandBody(p, q, offA[i] ?? 0, oa)];
        if (!s0 || !s1) continue;
        // (Of its two electrons the one at the open end goes into the room.)
        const lies = Math.abs(lineDelta(s0.line, s1.line)) > 0.1;
        const turn = lies ? (Math.PI / 2) * side * (open === p ? -1 : 1) * (ob > oa ? 1 : -1) : 0;
        drawBody(p, between(s0, s1, { ang: room, long: room, up: room, line: room }, turn), true, '', op, !aside(b.a));
      }
    }
    const wide = lerp(strandWidth(ob || oa), strandWidth(oa || ob), e);
    const pa = pos.get(b.a)!;
    const pb = pos.get(b.b)!;
    const u = norm(sub(pb, pa));
    for (let i = 0; i < (intact && K ? 0 : stable); i++) {
      const o = lerp(offB[i] ?? 0, offA[i] ?? 0, e);
      const nn = scale(perp(u), o);
      pouch(add(add(pa, scale(u, inset(b.a, o))), nn), add(sub(pb, scale(u, inset(b.b, o))), nn), wide, '', op);
      // ('clear': its two electrons lie along it in a multiple bond and side by side in a single one, whichever it is now.)
      const flat = clear ? Math.abs(o) < 2.5 : Math.max(ob, oa) <= 1;
      const c = sharePoint(b.a, b.b, o, !flat);
      if (c && !aside(b.a)) electrons(c, u, 2, flat, '', op);
    }
    if (stay % 2 === 1) {
      // One electron of a strand stays while its partner leaves or a new one arrives: half a pouch, on the side the others do not use.
      const nn = scale(across(b.a, b.b), (offB[stable] ?? 0) - SIDE);
      pouch(add(add(pa, scale(u, R(b.a) - 3)), nn), add(sub(pb, scale(u, R(b.b) - 3)), nn), WH, '', op);
      const c = sharePoint(b.a, b.b, 0);
      if (c) electron(add(c, nn), '', op);
    }
    // A change that no move accounts for (part of a net reaction): the strand fades.
    for (let i = Math.ceil(stay / 2); i < Math.ceil(base / 2); i++) strand(b.a, b.b, offB[i] ?? 0, ob, ' hot', op * (1 - e));
    for (let i = Math.ceil(stay / 2); i < Math.ceil(target / 2); i++) strand(b.a, b.b, offA[i] ?? 0, oa, ' hot', op * e);
  }

  /** Where the atoms are when the step is over. */
  let ends: Map<string, Vec> | null = null;
  const endPos = () => (ends ??= new Map([...A.atoms].map(([id, a]) => [id, { x: a.x, y: a.y }])));
  /** (whole) The pouch that a leaping electron leaves or comes to: what the pull does to that, it does to the electron too. */
  const held0 = new Map<Dom, Drawn>();
  /**
   * (intact) An electron whose partner flies away, or to which a partner comes: in the pouch of two it lies at
   * the side, alone in the middle, and it moves over as the other goes or comes near.
   */
  const partner = (id: string, was: Dom & { left: number }, is: Dom & { left: number }, ang: number, op: number): boolean => {
    const goes = was.n === 2 && was.left === 1 ? jumps.find((m) => m.from === was) : undefined;
    const comes = is.n === 2 && is.left === 1 ? jumps.find((m) => m.to === is) : undefined;
    if (!goes && !comes) return false;
    // (whole: it is pushed aside by the one that comes, before that one is there.)
    const near = whole && K ? (goes ? 1 - smooth(clamp((leap.get(goes) ?? 0) / 0.6, 0, 1)) : 0) + (comes ? smooth(clamp(((leap.get(comes) ?? 0) - 0.05) / 0.45, 0, 1)) : 0)
      : (goes ? 1 - smooth(clamp((flight.get(goes) ?? 0) / 0.5, 0, 1)) : 0) + (comes ? smooth(clamp(((flight.get(comes) ?? 0) - 0.5) / 0.5, 0, 1)) : 0);
    const side = near > 0 ? (goes && (flight.get(goes) ?? 0) < 0.5 ? -goes.side0 : comes ? -comes.side1 : 0) : 0;
    const u = fromAngle(ang);
    const c = add(pos.get(id)!, scale(u, R(id) + OUT));
    const body = pouch(add(pos.get(id)!, scale(u, R(id) - 2)), c, lerp(W1, W2, clamp(near, 0, 1)), '', op, id);
    if (op > 0.3) (seats.get(id) ?? seats.set(id, []).get(id)!).push({ c, ang, body, n: near > 0.5 ? 2 : 1 });
    if (body) for (const x of [goes && was, comes && is]) if (x) held0.set(x, body);
    electron(add(c, scale(perp(u), SIDE * side * clamp(near, 0, 1))), '', op, DOT, id, body);
    return true;
  };

  // Lone pouches. Untouched atoms: as they are. Touched atoms: the pouches that stay turn from
  // their old directions to their new ones while the others leave and arrive.
  for (const a of inp.atoms) {
    if (crowd(a.id) || a.lattice || aside(a.id)) continue;
    if (plated.has(a.id)) continue;
    const op = opacity(a.id);
    if (!touched.has(a.id) && packed.has(a.id) && waking(a.id) <= 0) continue;
    if (!B.atoms.has(a.id) || !A.atoms.has(a.id)) {
      // Only in one of the two worlds (it appears or is used up in this step): drawn as it is there.
      const w = A.atoms.has(a.id) ? A : B;
      const turn = turnOf(w, a.id, pos);
      for (const d of domainsOf(w, a.id)) lone(a.id, d.angle + turn, d.n, '', op);
      continue;
    }
    // Atoms the moves do not touch are treated the same way: their molecule may be re-drawn in a
    // new shape by the step, and their pouches then turn from the old directions to the new.
    const all0 = d0.get(a.id) ?? domainsOf(B, a.id).map((d) => ({ ...d, left: d.n }));
    const all1 = d1.get(a.id) ?? domainsOf(A, a.id).map((d) => ({ ...d, left: d.n }));
    const s0 = all0.filter((d) => d.left > 0);
    const s1 = all1.filter((d) => d.left > 0);
    let matched = false;
    if (s0.length === s1.length) {
      matched = true;
      const n = s0.length;
      if (n) {
        const x = [...s0].sort((p, q) => p.angle - q.angle);
        const y = [...s1].sort((p, q) => p.angle - q.angle);
        let bestShift = 0;
        let bestCost = Infinity;
        for (let sh = 0; sh < n; sh++) {
          let cost = 0;
          for (let i = 0; i < n; i++) cost += angDist(inp.solo ? aimB(a.id, x[i].angle, endPos()) : x[i].angle, y[(i + sh) % n].angle) + (x[i].left === y[(i + sh) % n].left ? 0 : 10);
          if (cost < bestCost) {
            bestCost = cost;
            bestShift = sh;
          }
        }
        for (let i = 0; i < n; i++) {
          const q = y[(i + bestShift) % n];
          // (intact: they are pushed round by the pair that comes, and close up behind the one that goes.)
          const pushed = turnAt.get(a.id) ?? roomAt.get(a.id);
          const u = pushed ? pushed.reduce((sum, v) => sum + v, 0) / pushed.length : solo ? late : eTurn;
          const [from, to] = [aimB(a.id, x[i].angle), aimA(a.id, q.angle)];
          // (Which way round is decided where the step ends, or a pair that goes nearly half round would change its mind on the way.)
          const settled = intact ? angDelta(aimB(a.id, x[i].angle, endPos()), q.angle) : 0;
          const ang = intact ? from + (settled + angDelta(settled, to - from)) * u : angLerp(from, to, u);
          if (intact && partner(a.id, x[i], q, ang, op)) continue;
          lone(a.id, ang, Math.min(x[i].left, q.left), '', op);
        }
      }
    }
    if (!matched) {
      for (const d of s0) lone(a.id, aimB(a.id, d.angle), d.left, '', op * (1 - e));
      for (const d of s1) lone(a.id, aimA(a.id, d.angle), d.left, '', op * e);
    }
  }

  // Pouches and half pouches that change one end.
  for (const m of moves) {
    if (isJump(m)) continue;
    const S = m.ar.src!;
    const D = m.ar.dst!;
    const n = m.pair ? 2 : 1;
    const went = ways.get(m);
    if (went) {
      const hold = S.kind !== 'bond' ? S.a : D.kind === 'atom' ? D.a : [S.a, S.b!].find((x) => x === D.a || x === D.b);
      if (!hold || !pos.has(hold)) continue;
      /** Where it is in the world `w`, seen from the atom that holds it all along. */
      const place = (E: ElectronEnd, dom: Move['from'], w: World, next: Map<string, number>, side: number): Body | null => {
        if (E.kind !== 'bond') {
          if (dom) return loneBody(hold, (w === B ? aimB : aimA)(hold, dom.angle), m.pair, !m.pair && dom.n === 2 ? side : 0);
          const other = S.kind === 'bond' ? (S.a === hold ? S.b! : S.a) : D.a === hold ? D.b! : D.a;
          return pos.has(other) ? loneBody(hold, angOf(pos.get(hold)!, pos.get(other)!), m.pair) : null;
        }
        const k = keyOf(E.a, E.b!);
        const i = next.get(k) ?? 0;
        next.set(k, i - n);
        const orders = Math.round(w.bonds.get(k)?.order ?? 0);
        const other = E.a === hold ? E.b! : E.a;
        const s = strandBody(hold, other, offsetsOf(k, orders, w)[Math.floor(i / 2)] ?? 0, orders, m.pair ? 0 : side);
        // (A bond gives a little and no more: the atom that is torn off does not draw its pair out after it.)
        const [x, y] = [w.atoms.get(hold), w.atoms.get(other)];
        if (s && x && y && w === B) {
          const o = offsetsOf(k, orders, w)[Math.floor(i / 2)] ?? 0;
          const most = 1.1 * Math.max(1, dist(x, y) - inset(hold, o) - inset(other, o));
          if (s.long > most) [s.up, s.long] = [(s.up * most) / s.long, most];
        }
        return s;
      };
      const [p, q] = [place(S, m.from, B, outNext, m.side0), place(D, m.to, A, inNext, m.side1)];
      if (!p || !q) continue;
      if (S.kind === 'bond' && D.kind === 'atom') p.wide *= timing(m.ar, win.frac).thin ?? 1;
      const now = between(p, q, went);
      // On its way round its atom it keeps close to it, so that it does not sweep through what is beside it.
      const round = smooth(clamp((Math.abs(angDelta(p.ang, q.ang)) - 0.5) / 0.9, 0, 1)) * went.close;
      const [long, up] = [Math.min(now.long, OUT + 2), Math.min(now.up, OUT + 2)];
      [now.long, now.up] = [lerp(now.long, long, round), lerp(now.up, up, round)];
      // It comes to its place with a swing, and rings there.
      const ring = clamp(angDelta(p.ang, q.ang), -1.2, 1.2) * went.ring;
      now.ang += ring;
      now.foot += ring;
      // (flow: the electrons that have come into the atom it is bonded to press on it, from the side they have reached.)
      let push: { f: number; at: Vec; rim: number; clear?: number } | undefined;
      const other = inp.flow && S.kind === 'bond' && D.kind === 'atom' ? (S.a === hold ? S.b! : S.a) : undefined;
      // (Not where each of the two atoms goes off with one electron of the bond: none of them has come from elsewhere.)
      const from = whole && other && moves.some((o) => o !== m && !o.pair && o.ar.src!.kind === 'bond' && keyOf(o.ar.src!.a, o.ar.src!.b!) === keyOf(S.a, S.b!) && o.ar.dst!.kind === 'atom' && o.ar.dst!.a === other) ? undefined : other;
      if (from && pos.has(from)) {
        const [ph, px] = [pos.get(hold)!, pos.get(from)!];
        const faces = angOf(ph, px);
        const gap = dist(ph, px) - R(from) - (now.far + now.long + now.wide / 2);
        const f = clamp((whole ? crowding(from).over : crowdedAt(from, faces + Math.PI)) / 0.7, 0, 1) * clamp(1 - Math.max(0, gap) / 18, 0, 1) * clamp(Math.cos(angDelta(now.ang, faces)) * 2 - 1, 0, 1);
        // (whole: once it is let go it is a pair of its own, and keeps clear of the atom it was shared with for as long as that is near.)
        const own = inp.whole ? { at: px, rim: R(from), clear: clamp(went.up * 5, 0, 1) } : undefined;
        const foot = add(add(ph, fromAngle(now.foot, now.far)), scale(perp(fromAngle(now.ang)), now.aside));
        const hard = Math.max(f, own ? squeezed({ foot, ang: now.ang, long: now.long, wide: now.wide, up: now.up }, own) : 0);
        if (hard > 0.02 || own?.clear) {
          push = { f, at: px, rim: R(from), ...(own ? { clear: own.clear } : {}) };
          now.up -= 3 * hard * (n === 2 ? 1 : 0.6);
          if (own && m.pair) {
            // (whole: pressed flat, the two lie side by side before what presses them; and they come no nearer to that atom than its edge.)
            // (On its atom they will lie side by side as well: seen from there, turned back by as much as the pouch has yet to swing.)
            now.line = lerp(now.line, p.line + lineDelta(p.line, q.line) - angDelta(now.ang, q.ang), Math.max(Math.min(f, crowding(from).over), own.clear));
            const big = 1 + 0.24 * stands(m.ar), u = fromAngle(now.ang), room = own.rim + now.dot * big + 0.8;
            for (const s of [1, -1]) {
              const v = sub(sub(px, foot), fromAngle(now.line, s * SIDE * big)), along = v.x * u.x + v.y * u.y, in2 = room * room - (v.x * v.x + v.y * v.y - along * along);
              if (along > 0 && in2 > 0) now.up = Math.min(now.up, lerp(now.up, along - Math.sqrt(in2), Math.max(hard, own.clear)));
            }
            // (Pressed from one side of it, as a strand of a double bond is: no part of the pouch goes on past the two, beside that atom.)
            const off = Math.abs((px.x - foot.x) * -u.y + (px.y - foot.y) * u.x);
            now.long = lerp(now.long, Math.min(now.long, now.up + 2), hard * smooth(clamp((off - 2) / 4, 0, 1)));
          }
        }
      }
      if (!solo) carried.set(m, drawBody(hold, now, m.pair, ' hot', opacity(hold)));
      else {
        // The one to follow is larger and has the colour of what moves; before its turn and after it, it is a pair like any other.
        const h = stands(m.ar);
        // (The first one stands out by and by while it holds on, not all at once as the event begins.)
        now.big = 1 + 0.24 * h * (win.during ? smooth(clamp(win.frac / K!.snap, 0, 1)) : 1);
        const plain = h < 0.98 ? drawBody(hold, now, m.pair, '', opacity(hold), true, push) : null;
        const hot = h > 0.02 ? drawBody(hold, now, m.pair, ' hot', opacity(hold) * h, true, push) : null;
        carried.set(m, hot && plain ? { ...hot, also: plain.body } : (hot ?? plain)!);
      }
      continue;
    }
    const kS = S.kind === 'bond' ? keyOf(S.a, S.b!) : '';
    const kD = D.kind === 'bond' ? keyOf(D.a, D.b!) : '';
    const nS = Math.round(B.bonds.get(kS)?.order ?? 0);
    const nD = Math.round(A.bonds.get(kD)?.order ?? 0);
    let oS = 0;
    let oD = 0;
    if (S.kind === 'bond') {
      const i = outNext.get(kS) ?? 0;
      outNext.set(kS, i - n);
      oS = strandOffsets(nS)[Math.floor(i / 2)] ?? 0;
    }
    if (D.kind === 'bond') {
      const i = inNext.get(kD) ?? 0;
      inNext.set(kD, i - n);
      oD = strandOffsets(nD)[Math.floor(i / 2)] ?? 0;
    }
    const z: Vec = { x: 0, y: 0 };
    let hold: string;
    const [f0, f1] = span.get(m.ar) ?? [0, 1];
    const lf = clamp((win.frac - f0) / (f1 - f0), 0, 1);
    const { take: eTake, let: eLet, thin = 1, spring = 0 } = timing(m.ar, lf);
    // (Only the pair that let go springs: the one that took the atom has it ringing on its end already.)
    let sprung = 0;
    let g = smooth(lf);
    let tip0: Vec;
    let tip1: Vec;
    let c0: Vec | null;
    let c1: Vec | null;
    let w0 = m.pair ? W2 : W1;
    let w1 = m.pair ? W2 : W1;
    let lat0 = z;
    let lat1 = z;
    let acr0 = true;
    let acr1 = true;
    if (S.kind !== 'bond' && D.kind === 'bond' && m.from && (D.a === S.a || D.b === S.a)) {
      // Electrons of one atom take hold of another atom.
      g = eTake;
      hold = S.a;
      const other = D.a === S.a ? D.b! : D.a;
      if (!pos.has(hold) || !pos.has(other)) continue;
      const a0 = aimB(hold, m.from.angle);
      tip0 = freeTip(hold, a0);
      c0 = tip0;
      if (!m.pair && m.from.n === 2) {
        lat0 = fromAngle(a0 + Math.PI / 2, SIDE * m.side0);
        w0 = WH;
      }
      tip1 = inner(hold, other, oD);
      c1 = sharePoint(hold, other, oD);
      if (m.pair) {
        w1 = strandWidth(nD);
        acr1 = nD <= 1 || (clear && Math.abs(oD) < 0.01);
      } else {
        lat1 = scale(across(hold, other), SIDE * m.side1);
        w1 = WH;
      }
    } else if (S.kind === 'bond' && D.kind === 'atom' && (D.a === S.a || D.a === S.b)) {
      // Shared electrons let go of one atom and stay on the other.
      g = eLet;
      sprung = spring;
      hold = D.a;
      const other = S.a === D.a ? S.b! : S.a;
      if (!pos.has(hold) || !pos.has(other)) continue;
      tip0 = inner(hold, other, oS);
      c0 = sharePoint(hold, other, oS);
      if (m.pair) {
        // (Stretched thin while the atom it holds is being drawn away.)
        w0 = strandWidth(nS) * thin;
        acr0 = nS <= 1 || (clear && Math.abs(oS) < 0.01);
      } else {
        lat0 = scale(across(hold, other), SIDE * m.side0);
        w0 = WH;
      }
      const ang = m.to ? angLerp(angOf(pos.get(hold)!, pos.get(other)!), aimA(hold, m.to.angle), g) : angOf(pos.get(hold)!, pos.get(other)!);
      tip1 = freeTip(hold, ang);
      c1 = tip1;
      if (!m.pair && m.to && m.to.n === 2) {
        lat1 = fromAngle(ang + Math.PI / 2, SIDE * m.side1);
        w1 = WH;
      }
    } else if (S.kind === 'bond' && D.kind === 'bond') {
      // Shared electrons keep one atom and swing from the old partner to a new one.
      g = eTake;
      const shared = [S.a, S.b!].find((x) => x === D.a || x === D.b);
      if (!shared) continue;
      hold = shared;
      const was = S.a === shared ? S.b! : S.a;
      const now = D.a === shared ? D.b! : D.a;
      if (!pos.has(hold) || !pos.has(was) || !pos.has(now)) continue;
      tip0 = inner(hold, was, oS);
      c0 = sharePoint(hold, was, oS);
      tip1 = inner(hold, now, oD);
      c1 = sharePoint(hold, now, oD);
      if (m.pair) {
        w0 = strandWidth(nS);
        w1 = strandWidth(nD);
        acr0 = nS <= 1;
        acr1 = nD <= 1;
      } else {
        lat0 = scale(across(hold, was), SIDE * m.side0);
        lat1 = scale(across(hold, now), SIDE * m.side1);
        w0 = w1 = WH;
      }
    } else continue;
    if (!c0 || !c1) continue;
    const ph = pos.get(hold)!;
    // Turn about the atom that holds them, so that the pouch swings instead of cutting through the atom.
    // (Follow: an electron that goes round to the far side of its atom keeps close to it on the way, and
    // its pouch goes with it: a long pouch swept through the open would be one more thing to watch.)
    const [t0, t1] = [angOf(ph, tip0), angOf(ph, tip1)];
    const way = angLerp(t0, t1, 1) - t0;
    const hug = inp.follow && S.kind === 'bond' && D.kind === 'bond' ? Math.sin(Math.PI * g) * smooth(clamp((Math.abs(way) - 0.6) / 1.2, 0, 1)) : 0;
    const swing = (p0: Vec, p1: Vec, near = 0): Vec => {
      const far = lerp(dist(ph, p0), dist(ph, p1), g);
      return add(ph, fromAngle(hug > 0 ? angOf(ph, p0) + way * g : angLerp(angOf(ph, p0), angOf(ph, p1), g), lerp(far, Math.min(far, R(hold) + near), hug)));
    };
    const u0 = norm(sub(swing(tip0, tip1, 3), ph));
    // Sprung back on itself: shorter than at rest, then a little longer, then still.
    const tip = add(swing(tip0, tip1, 3), scale(u0, sprung));
    const c = add(swing(c0, c1, 2), scale(u0, sprung));
    const u = norm(sub(tip, ph));
    const lat = lerpV(lat0, lat1, g);
    carried.set(m, { c: add(c, lat), ang: angOf(ph, tip) });
    const op = opacity(hold);
    pouch(add(add(ph, scale(u, R(hold) - 3)), lat), add(tip, lat), lerp(w0, w1, g), ' hot', op);
    if (m.pair) electrons(c, u, 2, g < 0.5 ? acr0 : acr1, ' hot', op);
    else electron(add(c, lat), ' hot', op);
  }

  /** (flow) The atoms that electrons are going through, each with its charge from the one side of it to the other. */
  const tides = (): Map<string, Tide> | undefined => {
    if (!inp.flow || !nowQ) return undefined;
    const out = new Map<string, Tide>();
    for (const [id, list] of flows) {
      const a = byId.get(id);
      if (!a || a.lattice || !nowQ.has(id)) continue;
      // Along the way of what is most on the move.
      const main = list.reduce((p, q) => (Math.abs(q.c) * q.g * (1 - q.g) > Math.abs(p.c) * p.g * (1 - p.g) ? q : p));
      const ang = main.ang;
      const q = Array.from({ length: 9 }, (_, i) => chargeAt(id, nowQ.get(id)!, i < 4 ? ang + Math.PI : ang, Math.abs(i - 4) / 4));
      if (Math.max(...q) - Math.min(...q) > 0.03) out.set(id, { ang, q });
    }
    return out;
  };

  /**
   * (whole) Where on each atom its electrons are. Like the poles of a magnet: unlike colours that face each other draw each
   * other, like colours push each other off.
   *  - An atom whose own pair is drawn off, or comes home, has its electrons where the pair is: blue on that side.
   *  - An atom to which the pair comes, or from which it is taken, has them driven away from it: red on that side.
   *  - One that is full has them driven onto the pair that will have to go (the less it has room, the more): these push that off.
   * All are vectors, from the place of the electrons at this moment, and add up: nothing turns over from one moment to the next.
   */
  const leans = (): Map<string, Lean> | undefined => {
    if (!whole || !nowQ) return undefined;
    const out = new Map<string, Lean>();
    for (const [id, list] of flows) {
      if (!pos.has(id) || !nowQ.has(id)) continue;
      const { over, came, went, spare } = crowding(id);
      let sum: Vec = { x: 0, y: 0 };
      const [ins, outs] = [{ x: 0, y: 0, w: 0 }, { x: 0, y: 0, w: 0 }];
      const mouths: Lean['mouths'] = [];
      for (const { m, c, g, room, holds } of list) {
        const at = carried.get(m)?.c ?? arc(m)?.(flight.get(m) ?? 0);
        if (!at) continue;
        const u = norm(sub(at, pos.get(id)!)), w = Math.abs(c);
        const own = room > 0 ? clamp(spare + went, 0, 1) : room < 0 ? 1 - clamp(came - spare, 0, 1) : 1;
        sum = add(sum, scale(u, (holds ? 1 : -1) * w * own * 4 * g * (1 - g)));
        const seat = carried.get(m);
        const open = smooth(clamp(6 * g * (1 - g), 0, 1));
        if (holds && seat?.foot && seat.wide) mouths.push(mouthOf(id, seat.foot, seat.ang, seat.wide, open));
        // (A single electron that leaps goes out by the pouch it was in, and comes in by the one it will be in.)
        const dom = isJump(m) ? (m.ar.src!.a === id ? m.from : m.to) : null;
        if (dom && !byId.get(id)?.lattice) {
          const out = m.ar.src!.a === id, free = out ? undefined : flyer(m.ar)?.to;
          const side = free ? angOf(pos.get(id)!, free) : (out ? aimB : aimA)(id, dom.angle), u = fromAngle(side);
          mouths.push(mouthOf(id, add(add(pos.get(id)!, scale(u, R(id) - 2)), scale(perp(u), dom.n >= 2 && !free ? SIDE * (out ? m.side0 : m.side1) : 0)), side, W1, open));
        }
        const to = room > 0 ? ins : room < 0 ? outs : null;
        if (to) [to.x, to.y, to.w] = [to.x + u.x * w, to.y + u.y * w, to.w + w];
      }
      if (over > 0 && ins.w && outs.w) {
        const off = { x: 0.7 * (outs.x / outs.w) - 0.3 * (ins.x / ins.w), y: 0.7 * (outs.y / outs.w) - 0.3 * (ins.y / ins.w) };
        sum = add(sum, scale(off, over / Math.max(0.7, Math.hypot(off.x, off.y))));
      }
      const by = Math.min(1, Math.hypot(sum.x, sum.y));
      if (by > 0.02) out.set(id, { ang: Math.atan2(sum.y, sum.x), by, mouths: mouths.filter((x) => x.open > 0.02) });
    }
    return out;
  };

  // Electrons that fly, one after another. Each is drawn the whole time: waiting, on its way, or arrived.
  const charges = new Map<string, number>();
  const bump = (id: string, d: number) => {
    const a0 = B.atoms.get(id);
    if (!a0) return;
    if (!charges.has(id)) charges.set(id, formalCharge(B, a0));
    charges.set(id, charges.get(id)! + d);
  };
  const waiting = new Map<Dom, number>();
  const landed = new Map<Dom, number>();
  for (const m of jumps) {
    bump(m.ar.src!.a, left(m) ? 1 : 0);
    bump(m.ar.dst!.a, arrived(m) ? -1 : 0);
    if (m.from && !left(m)) waiting.set(m.from, (waiting.get(m.from) ?? 0) + 1);
    if (m.to && arrived(m)) landed.set(m.to, (landed.get(m.to) ?? 0) + 1);
  }
  // (whole: a pouch is as large as what is in it: it goes back into the atom as an electron leaves it, and comes out with one that arrives. One
  // that is alone in it has it to itself, on its own side: two that wait on two atoms for the next leap are not the pair of a bond.)
  if (whole) {
    const nests = new Map<Dom, { id: string; ang: number; n: number; in: { side: number; w: number }[] }>();
    for (const m of jumps) for (const [dom, E, side, w] of [
      [m.from, m.ar.src!, m.side0, 1 - smooth(clamp((leap.get(m) ?? 0) / 0.6, 0, 1))],
      [m.to, m.ar.dst!, m.side1, smooth(clamp(((leap.get(m) ?? 0) - 0.4) / 0.6, 0, 1))],
    ] as const) {
      const out = E === m.ar.src;
      if (!dom || dom.left > 0 || (out ? B : A).atoms.get(E.a)?.lattice || !pos.has(E.a)) continue;
      (nests.get(dom) ?? nests.set(dom, { id: E.a, ang: (out ? aimB : aimA)(E.a, dom.angle), n: dom.n, in: [] }).get(dom)!).in.push({ side, w });
    }
    for (const [dom, { id, ang, n, in: list }] of nests) {
      const full = list.reduce((sum, x) => sum + x.w, 0);
      if (full < 0.03) continue;
      const u = fromAngle(ang), aside = scale(perp(u), n >= 2 ? (SIDE * list.reduce((sum, x) => sum + x.w * x.side, 0)) / full : 0);
      const foot = add(add(pos.get(id)!, scale(u, R(id) - 2)), aside), c = add(foot, scale(u, 2 + OUT));
      const back = scale(u, (6 + OUT) * Math.min(0, full - 1));
      const body = pouch(add(foot, back), add(c, back), lerp(W1, W2, clamp(full - 1, 0, 1)), ' hot', opacity(id) * clamp(full * 4, 0, 1), id);
      if (body) held0.set(dom, body);
      if (opacity(id) > 0.3) (seats.get(id) ?? seats.set(id, []).get(id)!).push({ c, ang, body, n: full > 1.5 ? 2 : 1 });
    }
  }
  for (const m of jumps) {
    const at = arc(m);
    if (!at) continue;
    const u = flight.get(m) ?? 0;
    // The pouch an electron waits in or has landed in, when no other electron keeps it drawn.
    if (!whole && m.from && m.from.left === 0 && waiting.has(m.from) && !B.atoms.get(m.ar.src!.a)?.lattice) {
      lone(m.ar.src!.a, aimB(m.ar.src!.a, m.from.angle), waiting.get(m.from)!, ' hot', opacity(m.ar.src!.a), false);
      waiting.delete(m.from);
    }
    if (!whole && m.to && m.to.left === 0 && landed.has(m.to) && !A.atoms.get(m.ar.dst!.a)?.lattice) {
      lone(m.ar.dst!.a, aimA(m.ar.dst!.a, m.to.angle), landed.get(m.to)!, ' hot', opacity(m.ar.dst!.a), false);
      landed.delete(m.to);
    }
    // (whole: it goes out once the electron has come to rest.)
    if (u > 0.01) trail(m, u, 0.7 * (whole ? 1 - smooth(clamp(((leap.get(m) ?? 0) - 1) / 1.2, 0, 1)) : 1));
    const flying = u > 0.01 && u < 0.999;
    let c = at(u);
    // (It leaves from where the pull has drawn it to, and comes to where the new one holds it.)
    const [S, D] = [m.ar.src!.a, m.ar.dst!.a];
    const [out, home] = [1 - smooth(clamp(u / 0.3, 0, 1)), smooth(clamp((u - 0.7) / 0.3, 0, 1))];
    const dom = out > 0 ? m.from : m.to, body = whole && dom ? held0.get(dom) : undefined, by = Math.max(out, home);
    if (whole) {
      const big = flying ? lerp(DOT, FLY * inp.eScale, smooth(clamp(8 * u * (1 - u), 0, 1))) : DOT;
      const e: Drawn['dots'][number] = { at: over.length, p: c, cls: flying ? ' hot fly' : ' hot', op: 1, r: big, of: flying || !body ? '' : out > 0 ? S : D, by, pair: flying ? undefined : body?.fill };
      over.push(dotAt(e, c));
      if (by > 0) body?.dots.push(e);
      if (flying) singles.push({ e, of: S });
      continue;
    }
    if (m.from && out > 0) c = add(c, scale(drawnOn(S, D, at(0), aimB(S, m.from.angle)), out));
    if (m.to && home > 0) c = add(c, scale(drawnOn(D, S, at(1), aimA(D, m.to.angle)), home));
    electron(c, flying ? ' hot fly' : ' hot', 1, flying ? (whole ? lerp(DOT, FLY * inp.eScale, smooth(clamp(8 * u * (1 - u), 0, 1))) : FLY * inp.eScale) : DOT);
  }

  const held = whole && K && jumps.length ? new Map<string, number>() : undefined;
  if (held) {
    const add1 = (id: string, d: number) => B.atoms.has(id) && held.set(id, (held.get(id) ?? formalCharge(B, B.atoms.get(id)!)) + d);
    for (const m of jumps) {
      const g = leapt(leap.get(m) ?? 0);
      add1(m.ar.src!.a, g.leave);
      add1(m.ar.dst!.a, -g.arrive);
    }
    for (const [id, q] of held) charges.set(id, Math.round(q));
  }
  return finish({ told, under, over, charges, held, avoid, now: nowQ, tide: whole ? undefined : tides(), lean: leans(), turn: e });
}
