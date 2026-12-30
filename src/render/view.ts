/**
 * Draws one moment of a timeline into an SVG element: atoms, bonds, lone
 * pairs, charges, electron arrows, moving electrons, notes and so on.
 */
import { prettyFormula, prettyText } from '../chem/format';
import { METALS, bondLength, element, writtenOn, writtenSize } from '../chem/elements';
import { electronDomains, lonePairAngles } from '../chem/geometry';
import { bubbleRise, plateSlot, rateAt, seenTime, profileOf, reachPairs, tallyBox, trackAt, type ArrowAnim, type NoteTarget, type StepAnim, type Timeline } from '../engine/timeline';
import { allComponents, component, formalCharge, oxidationState, type Atom, type Lens, type World } from '../engine/world';
import { inRegion } from '../stage/stages';
import {
  add,
  centroid,
  clamp,
  deg,
  dist,
  fromAngle,
  lerp,
  lerpV,
  norm,
  perp,
  polyAt,
  qbez,
  qbezTangent,
  rotate,
  scale,
  smooth,
  sub,
  type Vec,
} from '../util/math';
import { hashString } from '../util/rng';
import { pressOf, turnAt, WHEEL } from '../engine/enzyme';
import { channel, electronPair, leftBehind, pairOnWay, pumpBody, relayBody, synthase } from './enzyme';
import { flapOpen, relayBox } from '../engine/relay';
import { awakeIn, blendDomains, bystanders, chargeOn, leanOn, drawPairs, drawSolids, gripsOf, stableDomains, stableFreeAngle, turnOf, type ChargeLaw, type Lean, type Tide } from './pairs';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f1 = (n: number) => n.toFixed(1);

export { trackAt };

export interface DrawOptions {
  lens: Lens;
  /** Seconds since start, drives thermal motion. */
  clock: number;
  /** Thermal motion on/off (off for tests and reduced motion). */
  motion: boolean;
  /** Seconds since the last frame; 0 snaps the camera. */
  dt?: number;
  /**
   * How electrons are drawn. 'lines' (the default): bonds as lines, moving electrons along curved
   * arrows. 'pairs': every electron pair as a pouch that lets go of an atom or takes hold of one.
   */
  style?: 'lines' | 'pairs';
  /**
   * How atoms and charge look. 'color': each element its own colour, charges as small badges.
   * 'glow': atoms without colour (symbol and size tell them apart), and charge as light around
   * the atom: red where electrons are short, blue where there are more of them.
   * 'cause': the glow look, with every change drawn as the effect of what moves (charge follows
   * the electrons). 'tangible': 'cause', with the heat of a reaction shown at the moment it
   * happens, on the molecules themselves (for a timeline compiled with `tangible`).
   * 'reach', 'snap', 'meet': drawn as 'tangible' (for a timeline compiled with `reach`, `reach: 'stiff'`,
   * or `reach: 'firm'` and `encounter`). 'force': for a timeline compiled with `instant` as well.
   * 'clear': the same laws as 'force', with marks that read at a glance: how far an atom is short of
   * electrons or has more of them tints the atom itself, and only what has a charge as a whole (an
   * ion) shines; pouches are solid; what moves fast leaves a wake; heat is a wave that pushes what
   * it passes (docs/plan/depiction.md 2.10).
   */
  look?: Look;
  /**
   * Which colour means which charge in the 'glow' look. 'red-positive': red where electrons are
   * short, blue where there are more. 'red-negative': the other way round, as electrostatic
   * potential maps and molecule viewers usually have it.
   */
  palette?: 'red-positive' | 'red-negative';
  /** The heat of a reaction at the moment it happens (flash, ring, the shaking round about). On unless false. */
  heat?: boolean;
  /**
   * 'clear' look: the pull between two charges is drawn for as long as it is there, up to the instant in
   * which they react, and the number of its lines is its strength (pairs.ts, gripsOf). On unless false:
   * then only while one comes to the other, as it was before (depiction.md 2.12).
   */
  grip?: boolean;
  /**
   * How such a pull is told. 'pouch': by the pouch of the electrons alone, which is sucked toward the other atom, with
   * speed lines along it (pouch.ts, depiction.md 2.15). 'lines': as lines of force from the one to the other
   * (2.12, 2.13). 'pouch' unless said otherwise, for scenes compiled with CompileOptions.follow.
   */
  pull?: 'pouch' | 'lines';
}

export type Look = 'color' | 'glow' | 'cause' | 'tangible' | 'reach' | 'snap' | 'meet' | 'force' | 'clear';
/** Looks for a timeline whose molecules move as bodies moved by forces. */
const TANGIBLE = new Set<Look | undefined>(['tangible', 'reach', 'snap', 'meet', 'force', 'clear']);

/** Where an ion's charge is written: an offset from one of its atoms, in the world's coordinates. */
interface IonLabel {
  key: string;
  ids: string[];
  q: number;
  anchor: string;
  off: Vec;
}

let viewCount = 0;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class StageView {
  private svg: SVGSVGElement;
  private bg: SVGGElement;
  /** Names of the stage's parts written at its left edge (물(액체), 공기): they keep inside the view. */
  private edgeLabels: { el: SVGTextElement; x: number; y: number }[] = [];
  private dyn: SVGGElement;
  private tl: Timeline | null = null;
  private boxes: Box[] = [];
  /** (CompileOptions.solo) For a step in which electrons change place: the part of the stage where they do. */
  private nearBoxes: (Box | null)[] = [];
  private roam = { x: false, y: false };
  /** The molecules each step is about: framed by the camera, drawn clearly while the rest steps back. */
  private actors: Set<string>[] = [];
  private cam: Box | null = null;
  /** The scene shows many molecules colliding (collective mode): electrons are left out of the drawing. */
  private collective = false;
  /** Where each note box sits relative to its target, decided once per step so it never jumps. */
  private notePlace = new Map<string, { dx: number; dy: number }>();
  /** The charge each atom was lit with in the last frame drawn (glow looks). For checks: the drawing does not read it. */
  readonly lit = new Map<string, number>();

  constructor(svg: SVGSVGElement) {
    this.svg = svg;
    svg.innerHTML = '<g class="bg"></g><g class="dyn"></g>';
    this.bg = svg.querySelector('.bg')!;
    this.dyn = svg.querySelector('.dyn')!;
  }

  clear(): void {
    this.tl = null;
    this.boxes = [];
    this.actors = [];
    this.cam = null;
    this.notePlace.clear();
    this.bg.innerHTML = '';
    this.edgeLabels = [];
    this.dyn.innerHTML = '';
  }

  /**
   * `bleed`: the water or the air goes on past the edges of the stage. `roam`: and so may the
   * camera, which then keeps what the step is about in the middle of the picture instead of
   * stopping at the edge.
   */
  setTimeline(tl: Timeline, opt: { bleed?: boolean; roam?: boolean } = {}): void {
    this.tl = tl;
    const st = tl.stage;
    const open = opt.bleed && (st.name === 'solution' || st.name === 'gas');
    this.roam = { x: !!opt.roam && (!!open || (!!opt.bleed && st.name === 'interface')), y: !!opt.roam && !!open };
    this.svg.setAttribute('viewBox', `0 0 ${st.width} ${st.height}`);
    this.svg.dataset.stage = st.name;
    this.bg.innerHTML = (opt.bleed ? pastEdges(tl) : '') + st.background();
    // (A stage drawn without a page, as in the unit tests, has no elements to look through.)
    this.edgeLabels = [...(this.bg.querySelectorAll?.<SVGTextElement>('text.bg-label:not([text-anchor])') ?? [])].map((el) => ({ el, x: +el.getAttribute('x')!, y: +el.getAttribute('y')! }));
    this.collective = tl.steps.some((s) => s.tally.length > 0);
    this.actors = tl.steps.map((step) => stepActors(step));
    this.boxes = tl.steps.map((step, k) => this.stepBox(step, this.actors[k]));
    this.nearBoxes = tl.steps.map((step) => (tl.solo ? this.nearBox(step) : null));
    this.cam = null;
    this.notePlace.clear();
  }

  /**
   * Part of the stage a step is shown in: the molecules it is about, close up, so that their
   * electrons and bonds are big enough to read (on a phone too). Steps about nothing in
   * particular show every named molecule.
   */
  private stepBox(step: StepAnim, actors: Set<string>): Box {
    const st = this.tl!.stage;
    const pts: Vec[] = [];
    let full = false;
    // The step's molecules where they start and where they end; helpers that only come to them
    // (water molecules joining an ion) only where they end, so a far start does not widen the view.
    const core = new Set<string>();
    for (const w of [step.before, step.after]) for (const id of step.focus) if (w.atoms.has(id)) for (const x of component(w, id)) core.add(x);
    for (const w of [step.before, step.after]) {
      for (const a of w.atoms.values()) {
        if (!actors.size) {
          if (!a.crowd) pts.push(a);
        } else if (core.has(a.id) || (w === step.after && actors.has(a.id))) pts.push(a);
      }
    }
    for (const id of step.focus) {
      for (const kf of step.tracks.get(id) ?? []) pts.push(kf);
      const a = step.after.atoms.get(id);
      if (a) pts.push(a);
    }
    for (const id of step.trails) for (const kf of step.tracks.get(id) ?? []) pts.push(kf);
    for (const fl of step.flows) pts.push(...fl.path);
    for (const c of step.carriers ?? []) pts.push(...c.keys.filter((q) => q.x > 0 && q.x < st.width));
    for (const l of step.left ?? []) pts.push(...l.keys);
    // A wheel that turns, and what its axle does below.
    for (const p of step.after.proteins) {
      if (!st.membrane || p.kind !== 'synthase' || !step.turns?.some((x) => x.name === p.name)) continue;
      const { box } = pressOf(p.x, st.membrane);
      pts.push({ x: p.x - WHEEL, y: st.membrane.y0 }, { x: box.x + box.w, y: box.y + box.h });
    }
    for (const ph of step.photons) pts.push(ph.p0, ph.p1);
    for (const wr of step.wires) pts.push(...wr.path);
    // Electrons that go between an atom and an electrode: keep the place they are kept in view,
    // so that they do not fly out of the picture.
    for (const ar of step.arrows) {
      const e = ar.free && st.electrodes?.[ar.free.plate];
      if (e) pts.push(plateSlot(e, ar.free!.slot));
    }
    for (const n of step.notes) {
      const tg = n.target;
      if (tg.kind === 'point') {
        const r = Object.values(st.regions).find((g) => g.x + g.w / 2 === tg.p.x && g.y + g.h / 2 === tg.p.y);
        if (r) full = true;
        pts.push(tg.p);
      }
    }
    // What electrons do in an electron transport chain: close enough to follow a pair by eye. (H+ come into the picture when it draws them.)
    const chain = st.membrane && step.carriers?.some((c) => c.go) && step.after.proteins.find((p) => p.relay && step.through?.includes(p.name));
    if (chain && !full) {
      const b = relayBox(chain.x, chain.relay!.side, st.membrane!, chain.relay!.seats.length);
      const [l, r] = [Math.min(b.x0, b.end) - 58, Math.max(b.x1, b.end) + 58];
      const [y0, y1] = [st.membrane!.y0 - 96, b.under + 120];
      return { x: clamp(l, 0, st.width - (r - l)), y: y0, w: r - l, h: y1 - y0 };
    }
    // Collective mode: molecules fly all over, so show the whole stage.
    if (step.tally.length) full = true;
    if (!pts.length || full) return { x: 0, y: 0, w: st.width, h: st.height };
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    // Room around the molecules for their electrons, charges and notes.
    const pad = 0.07 * st.width + (step.notes.length ? 0.06 * st.width : 0);
    x0 -= pad;
    y0 -= pad;
    x1 += pad;
    y1 += pad;
    // Only the molecules' own extent (with a minimum); the shape of the screen is matched later
    // (fitToElement), so a tall phone screen is not first widened to the stage's landscape shape.
    let w = Math.max(x1 - x0, 0.3 * st.width);
    let h = Math.max(y1 - y0, 0.3 * st.height);
    w = Math.min(w, st.width);
    h = Math.min(h, st.height);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    return {
      x: this.roam.x ? cx - w / 2 : clamp(cx - w / 2, 0, st.width - w),
      y: this.roam.y ? cy - h / 2 : clamp(cy - h / 2, 0, st.height - h),
      w,
      h,
    };
  }

  /** The atoms whose electrons change place in a step and those bonded to them, from when the first pair sets off to when the last has come. */
  private nearBox(step: StepAnim): Box | null {
    const who = step.slow?.length ? reacting(step) : null;
    if (!who?.size) return null;
    const st = this.tl!.stage;
    const at = new Set(who);
    for (const w of [step.before, step.after]) for (const b of w.bonds.values()) {
      if (b.order > 0 && who.has(b.a)) at.add(b.b);
      if (b.order > 0 && who.has(b.b)) at.add(b.a);
    }
    const pts: Vec[] = [];
    for (const id of at) {
      const a = step.after.atoms.get(id) ?? step.before.atoms.get(id), tr = step.tracks.get(id);
      if (!a || a.crowd) continue;
      for (const t of [step.slow![0].from, step.slow!.at(-1)!.to]) pts.push(tr ? trackAt(tr, t) : a);
    }
    if (!pts.length) return null;
    const [xs, ys] = [pts.map((p) => p.x), pts.map((p) => p.y)];
    const pad = 46;
    const w = Math.max(Math.max(...xs) - Math.min(...xs) + 2 * pad, 0.26 * st.width), h = Math.max(Math.max(...ys) - Math.min(...ys) + 2 * pad, 0.26 * st.height);
    return { x: (Math.min(...xs) + Math.max(...xs) - w) / 2, y: (Math.min(...ys) + Math.max(...ys) - h) / 2, w, h };
  }

  /** Stretch a box to the element's shape; if it is wider/taller than the stage, centre the stage in it. */
  private fitToElement(b: Box): Box {
    const st = this.tl!.stage;
    const ew = this.svg.clientWidth;
    const eh = this.svg.clientHeight;
    if (!ew || !eh) return b;
    const aspect = ew / eh;
    let { w, h } = b;
    if (w / h < aspect) w = h * aspect;
    else h = w / aspect;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    // (Where it may roam: past the edge by a part of what is seen, so that some of the stage's water is always there.)
    const along = (c: number, size: number, stage: number, free: boolean): number => {
      if (!free) return size >= stage ? (stage - size) / 2 : clamp(c - size / 2, 0, stage - size);
      const over = 0.3 * size;
      const [lo, hi] = [-over, stage - size + over];
      return lo > hi ? (stage - size) / 2 : clamp(c - size / 2, lo, hi);
    };
    return { x: along(cx, w, st.width, this.roam.x), y: along(cy, h, st.height, this.roam.y), w, h };
  }

  /**
   * The camera moves from the previous step's view to this one's at the very start of the step and
   * holds still before anything changes, so the change itself is never mixed up with camera motion.
   * It depends only on (k, t): scrubbing shows exactly what playing shows.
   */
  private updateCamera(k: number, t: number): Box {
    const st = this.tl!.stage;
    const whole = { x: 0, y: 0, w: st.width, h: st.height };
    const to = this.fitToElement(this.boxes[k] ?? whole);
    const from = this.fitToElement(this.boxes[k - 1] ?? this.boxes[k] ?? whole);
    const go = (p: Box, q: Box, u: number): Box => ({ x: lerp(p.x, q.x, u), y: lerp(p.y, q.y, u), w: lerp(p.w, q.w, u), h: lerp(p.h, q.h, u) });
    const settled = this.settleTime(k);
    this.cam = go(from, to, smooth(clamp(t / settled, 0, 1)));
    // (CompileOptions.solo: right up to the atoms whose electrons change place, before they do; back out once it is over.)
    const near = this.nearBoxes[k], step = this.tl!.steps[k];
    if (near && step?.slow?.length) {
      const close = this.fitToElement(near), s = step.duration;
      if (close.w < 0.78 * to.w) {
        // (Back out with what the reaction throws off, before that is out of the picture.)
        const there = step.slow[0].from - 0.3 / s, back = step.slow.at(-1)!.to + (this.tl!.magnet ? 0.12 : 0.45) / s;
        const go0 = there - 0.8 / s;
        // (No time between the two moves of the camera: then it goes there at once.)
        const direct = go0 < settled;
        const a = direct ? smooth(clamp(t / Math.max(0.02, Math.min(settled, there)), 0, 1)) : smooth(clamp((t - go0) / (there - go0), 0, 1));
        const b = smooth(clamp((t - back) / Math.max(0.02, Math.min((this.tl!.magnet ? 0.8 : 1.1) / s, 1 - back)), 0, 1));
        this.cam = b > 0 ? go(close, to, b) : go(direct ? from : this.cam, close, a);
      }
    }
    const c = this.cam;
    this.svg.setAttribute('viewBox', `${f1(c.x)} ${f1(c.y)} ${f1(c.w)} ${f1(c.h)}`);
    // When the camera comes close, a name written at the stage's left edge would be cut by the
    // frame: it stays at the left of what is seen instead.
    for (const { el, x } of this.edgeLabels) el.setAttribute('x', f1(Math.max(x, c.x + c.w * 0.018)));
    return c;
  }

  /** How long into a step the camera and the stepping back of the other molecules take. */
  private settleTime(k: number): number {
    const ph = this.tl?.steps[k]?.phase;
    return ph && ph.b0 > 0.05 ? Math.min(ph.b0, 0.22) : 0.16;
  }

  /** k = step index, t = progress 0..1 inside that step. */
  draw(k: number, t: number, opt: DrawOptions): void {
    const tl = this.tl;
    if (!tl) return;
    const step = tl.steps[k] as StepAnim | undefined;
    this.gripping = opt.grip !== false;
    const cam = this.updateCamera(k, t);
    const out: string[] = [];
    const onTop: string[] = [], onPairs: string[] = [];
    // On a small screen the whole scene shrinks with the stage, and an electron would end up
    // a pixel or two across. Moving electrons keep a size you can see instead.
    const ew = this.svg.clientWidth;
    const ppu = ew ? Math.min(ew / cam.w, this.svg.clientHeight / cam.h) : 1;
    eScale = clamp(0.95 / ppu, 1, 2.6);

    // The change window. Until w0 what is about to change is marked where it is; between w0 and
    // w1 everything changes together (electrons travel, bonds grow or shrink, lone pairs and
    // charges turn over, atoms glide); after w1 the result holds.
    const ph = step?.phase ?? null;
    const w0 = ph ? ph.b0 : 0.1;
    const w1 = ph ? Math.max(ph.b0, ph.b1) : 0.8;
    // (A step in which things change one after another: what stands now is the world of its latest change.)
    const stage = step?.stages ? step.stages.reduce((now, s) => (s.from <= t ? s : now)).world : null;
    // (Its latest change comes up over a fifth of a second: `born` is how far, `last` what stood before it.)
    const latest = stage ? step!.stages!.findIndex((s) => s.world === stage) : 0, last = latest > 0 && t < 1 ? step!.stages![latest - 1].world : null;
    // (whole: an O that gets a pair changes its colour as long as that takes to come to rest on it.)
    const dock = tl.whole ? step?.carriers?.find((c) => c.on && c.there !== undefined && t >= c.there && t < c.to) : undefined;
    const born = last ? smooth(clamp(((t - step!.stages![latest].from) * step!.duration) / (dock && Math.abs(dock.there! - step!.stages![latest].from) < 1e-6 ? (dock.to - dock.there!) * step!.duration : 0.24), 0, 1)) : 1;
    const evented = !!step && (step.events.length > 0 || !!stage);
    const pre = !!step && !evented && t < w0;
    const during = !!step && !evented && t >= w0 && t < w1;
    const post = !!step && !evented && t >= w1;
    const c1 = ph?.c1 ?? 1;
    const settle = post ? smooth(clamp((t - w1) / Math.max(0.05, c1 - w1), 0, 1)) : 0;
    const prog = !step ? 1 : w1 > w0 ? smooth(clamp((t - w0) / (w1 - w0), 0, 1)) : t >= w0 ? 1 : 0;
    const cue = pre && w0 > 0 ? smooth(clamp(t / w0, 0, 1)) : 0;

    // Which bonds/lone pairs exist at this moment.
    let topo: World;
    let chargeWorld: World;
    const after = step ? step.after : tl.initial;
    if (!step) {
      topo = tl.initial;
      chargeWorld = tl.initial;
    } else if (stage) {
      topo = chargeWorld = t >= 1 ? step.after : stage;
    } else if (!evented) {
      topo = pre ? step.before : during ? step.mid : step.after;
      chargeWorld = pre || (during && prog < 0.5) ? step.before : step.after;
    } else if (t > 0 && t < 1) {
      // Collective mode: bonds break and form one collision at a time.
      const m = new Map(step.before.bonds);
      for (const e of step.events) {
        if (e.t > t) break;
        const key = keyOf(e.a, e.b);
        if (e.order > 0) m.set(key, { a: e.a, b: e.b, order: e.order });
        else m.delete(key);
      }
      topo = { ...step.before, bonds: m };
      chargeWorld = topo;
    } else {
      topo = t <= 0 ? step.before : step.after;
      chargeWorld = topo;
    }
    // Bonds that steer lone pairs and charge badges: during the change, the bonds being made.
    const dirWorld = during ? after : topo;

    const atoms: Atom[] = [];
    for (const [id, a] of after.atoms) {
      // Used-up atoms fade out in their step and are gone afterwards.
      if (a.gone && (!step || step.before.atoms.get(id)?.gone)) continue;
      const ta = topo.atoms.get(id);
      atoms.push(ta ?? a);
    }
    const bonds = [...topo.bonds.values()].filter((b) => b.order > 0);
    if (step) {
      // Molecules that appear in this step bring their own bonds.
      for (const b of step.after.bonds.values()) {
        if (step.appear.has(b.a) && !topo.bonds.has(`${b.a < b.b ? b.a : b.b}|${b.a < b.b ? b.b : b.a}`)) bonds.push(b);
      }
    }

    // Positions.
    const pos = new Map<string, Vec>();
    for (const a of atoms) {
      const tr = step?.tracks.get(a.id);
      pos.set(a.id, tr ? trackAt(tr, t) : { x: after.atoms.get(a.id)!.x, y: after.atoms.get(a.id)!.y });
    }

    // Positions before thermal motion: used to decide which attractions exist, so that the
    // decorative jiggle alone never makes a line appear or vanish.
    const basePos = new Map(pos);

    // Thermal motion, molecule by molecule.
    if (opt.motion && opt.look === 'clear') this.warmth(step, t, pos, opt, evented, w0, w1);
    else if (opt.motion) {
      const parent = new Map<string, string>();
      const find = (x: string): string => {
        let r = x;
        while (parent.get(r) !== r) r = parent.get(r)!;
        parent.set(x, r);
        return r;
      };
      for (const a of atoms) parent.set(a.id, a.id);
      for (const b of bonds) {
        if (!parent.has(b.a) || !parent.has(b.b)) continue;
        const ra = find(b.a);
        const rb = find(b.b);
        if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
      }
      const comps = new Map<string, string[]>();
      for (const a of atoms) {
        const r = find(a.id);
        if (!comps.has(r)) comps.set(r, []);
        comps.get(r)!.push(a.id);
      }
      const moving = (id: string) => step && t > 0 && t < 1 && step.tracks.has(id);
      for (const [root, ids] of comps) {
        if (ids.some(moving)) continue;
        const c = centroid(ids.map((i) => pos.get(i)!));
        const temp = this.tempAt(c, step, t);
        const h = hashString(root);
        const warm = opt.heat !== false && TANGIBLE.has(opt.look) && step ? heatOf(step) : null;
        const amp = warm ? 1.3 * temp * stillness(warm, c, step!, t) + shaking(warm, c, step!, t)
          : 1.3 * temp + (opt.look === 'cause' ? this.kick(c, step, t, w1, basePos) : 0);
        const fq = 0.8 * Math.sqrt(temp);
        const ph1 = (h % 1000) / 159;
        const ph2 = ((h >> 10) % 1000) / 159;
        const off = {
          x: amp * Math.sin(opt.clock * fq * 6.283 + ph1),
          y: amp * Math.cos(opt.clock * fq * 1.13 * 6.283 + ph2),
        };
        for (const id of ids) pos.set(id, add(pos.get(id)!, off));
      }
    }

    // Molecules the step is not about step back (fainter), so the ones that change stand out;
    // between steps this hands over smoothly from the previous step's molecules to this one's.
    const nowActors = this.actors[k];
    const prevActors = this.actors[k - 1] ?? nowActors;
    const hand = step ? smooth(clamp(t / this.settleTime(k), 0, 1)) : 1;
    const back = (set: Set<string> | undefined, id: string) => (set && set.size && !set.has(id) ? 0.38 : 1);
    const presence = (id: string) => lerp(back(prevActors, id), back(nowActors, id), hand);
    // (CompileOptions.solo: while a pair changes its place, everything that has no part in it steps back as well.)
    const eye = tl.solo && step ? watching(step, t) : 0;
    const watched = eye > 0 ? reacting(step!) : null;
    const opacity = (id: string) => {
      const p = presence(id) * (watched && !watched.has(id) ? 1 - (1 - AWAY) * eye : 1);
      if (step && after.atoms.get(id)?.gone) return p * clamp((0.86 - t) / 0.26, 0, 1);
      return p * (step && step.appear.has(id) ? clamp(t / 0.18, 0, 1) : 1);
    };
    // Water molecules around an ion (a hydration shell) move with it, so they are drawn as
    // clearly as the ion; otherwise they would look like stray water being dragged along.
    const shell = new Set<string>();
    for (const list of after.attached.values()) {
      for (const id of list) if (after.atoms.has(id)) for (const x of component(after, id)) shell.add(x);
    }
    const isCrowd = (a: Atom) => a.crowd && !shell.has(a.id) && !(step && step.focus.has(a.id));

    // Vapour bubbles (boiling): grow in place, rise, burst at the surface.
    for (const b of step?.bubbles ?? []) {
      const u = clamp((t - b.t0) / (b.t1 - b.t0), 0, 1);
      const fade = t <= b.t1 ? 1 : clamp(1 - (t - b.t1) / 0.12, 0, 1);
      if (t <= b.t0 || fade <= 0) continue;
      const grow = clamp(u / 0.3, 0, 1);
      const rise = clamp((u - 0.3) / 0.7, 0, 1);
      const p = lerpV(b.p0, b.p1, bubbleRise(rise, b.lifted));
      out.push(`<circle class="bubble" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(6 + (b.r - 6) * grow)}" opacity="${f1(fade)}"/>`);
    }

    // Membrane proteins (drawn under the molecules that pass through them).
    if (tl.stage.membrane) {
      const mb = tl.stage.membrane;
      if (eye > 0) out.push(`<g opacity="${(1 - (1 - AWAY) * eye).toFixed(2)}">`);
      for (const p of after.proteins) {
        // (How far a wheel has turned follows from the H+ that have gone through it, src/engine/enzyme.ts.)
        const turns = step?.turns?.find((x) => x.name === p.name);
        // (Those that have no part in the step stand back, as the molecules do.)
        const part = (s: StepAnim | undefined) => (!tl.solo || !s?.through?.length || s.through.includes(p.name) ? 1 : 0.4);
        const shown = lerp(part(tl.steps[k - 1]), part(step), hand);
        if (shown < 0.99) out.push(`<g opacity="${shown.toFixed(2)}">`);
        if (p.relay) out.push(relayBody(p.x, p.relay, mb, flapOpen(p.x, p.relay.side, mb, [
          ...atoms.filter((a) => !a.crowd && step?.tracks.has(a.id)).map((a) => ({ ...pos.get(a.id)!, r: element(a.el).r })),
          ...(step?.carriers ?? []).filter((c) => t >= c.from && t <= c.to).map((c) => ({ ...trackAt(c.keys, t), r: 7 })),
        ])));
        else if (p.kind === 'synthase') out.push(synthase(`${this.uid}-${p.name}`, p.x, mb, turns ? turnAt(turns, t, step!.duration) : p.turn ?? 0));
        else out.push(p.kind === 'pump' ? pumpBody(p.x, mb) : channel(p.x, mb));
        if (shown < 0.99) out.push('</g>');
      }
      // (Electrons are never under what they take along.)
      // What each charged particle that went through has left behind (or takes with it).
      const news = step?.left ?? [];
      for (const l of after.left ?? []) if (!l.on && !news.some((x) => x.id === l.id)) out.push(leftBehind(l, 1, l.plus));
      for (const n of news) {
        if (t < n.from || (n.to !== undefined && t >= n.to)) continue;
        const [come, go] = [n.from > 0 ? ((t - n.from) * step!.duration) / 0.2 : 1, n.to === undefined ? 1 : ((n.to - t) * step!.duration) / 0.25];
        out.push(leftBehind(trackAt(n.keys, t), smooth(clamp(Math.min(come, go), 0, 1)), n.plus));
      }
      for (const c of step?.carriers ?? []) {
        if (t < c.from || t > c.to) continue;
        const [i, o] = [((t - c.from) * step!.duration) / 0.3, ((c.to - t) * step!.duration) / 0.3];
        if (c.go) {
          const near = ((c.there! - t) * step!.duration) / 0.16;
          const way = pairOnWay(`way${step!.carriers!.indexOf(c)}`, trackAt(c.keys, t), c.go[Math.max(0, c.keys.reduce((n, q, i) => (q.t <= t ? i : n), 0))], smooth(clamp(i, 0, 1)), smooth(clamp(1 - near, 0, 1)), smooth(clamp((t - c.there!) / Math.max(1e-6, c.to - c.there!), 0, 1)));
          // (whole: once it has left behind what it took along, it goes to its O as a pair of that one: its pouch comes out from under the atom.)
          (tl.whole && t >= Math.min(c.there!, ...(c.takes ?? []).map((x) => x.free)) ? onPairs : onTop).push(way.pouch);
          onTop.push(way.dots);
          continue;
        }
        out.push(electronPair(trackAt(c.keys, t), smooth(clamp(Math.min(i, o), 0, 1))));
      }
      if (eye > 0) out.push('</g>');
    }

    // Trails of wandering particles.
    if (step) {
      for (const id of step.trails) {
        const tr = step.tracks.get(id);
        if (!tr) continue;
        const pts = tr.filter((kf) => kf.t <= t).map((kf) => ({ x: kf.x, y: kf.y }));
        if (pts.length < 1) continue;
        pts.push(pos.get(id) ?? pts[pts.length - 1]);
        out.push(`<polyline class="trail" points="${pts.map((p) => `${f1(p.x)},${f1(p.y)}`).join(' ')}"/>`);
      }
      // Water flowing through pores.
      for (const fl of step.flows) {
        const u = clamp((t - fl.t0) / (fl.t1 - fl.t0), 0, 1);
        for (let i = 0; i < fl.count; i++) {
          const f = u * 1.45 - i * (0.75 / fl.count) * 1.2;
          if (f < 0 || f > 1) continue;
          const h = hashString(`${fl.seed}:${i}`);
          const lat = ((h % 100) / 100 - 0.5) * 34;
          const p0 = polyAt(fl.path, f);
          const p1 = polyAt(fl.path, Math.min(1, f + 0.005));
          const n = perp(norm(sub(p1, p0)));
          const p = add(p0, scale(n, lat));
          const ang = ((h >> 8) % 628) / 100 + f * 6;
          const a = clamp(Math.min(f, 1 - f) * 12, 0, 1) * 0.85;
          out.push(waterSvg(p, ang, a));
        }
      }
    }

    // The film (SEI) on a battery's graphite: lithium and used-up electrolyte locked together.
    for (const a of atoms) {
      if (!after.atoms.get(a.id)?.sei) continue;
      const p = pos.get(a.id)!;
      const was = step?.before.atoms.get(a.id);
      const old = was ? !!was.sei : true;
      const alpha = old ? 1 : clamp((t - 0.78) / 0.18, 0, 1);
      if (alpha <= 0) continue;
      out.push(`<circle class="sei" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(element(a.el).r + 20)}" opacity="${f1(alpha)}"/>`);
    }

    // Attractions between molecules (hydrogen bonds, ion–water).
    // (Molecules of a vapour hold on to nothing: those in a bubble, and those of the air above the surface.)
    if (opt.lens.attract) {
      const boils = step?.bubbles.some((b) => t > b.t0 + 0.2 * (b.t1 - b.t0)), top = tl.stage.surfaceY;
      const gas = (a: Atom) => !!a.crowd && ((!!boils && step!.focus.has(a.id)) || (tl.magnet && top !== undefined && basePos.get(a.id)!.y < top - 14));
      out.push(this.attractions(atoms.filter((a) => !gas(a)), pos, basePos, chargeWorld, topo));
    }

    // Focus rings.
    if (step) {
      // Collective mode: a short ring where a collision has just made new bonds.
      for (const e of step.events) {
        if (e.order <= 0) continue;
        const since = (t - e.t) * step.duration;
        if (since < 0) break;
        if (since > 0.5) continue;
        const pa = pos.get(e.a);
        const pb = pos.get(e.b);
        if (!pa || !pb) continue;
        const c = lerpV(pa, pb, 0.5);
        const q = since / 0.5;
        out.push(`<circle class="spark" cx="${f1(c.x)}" cy="${f1(c.y)}" r="${f1(14 + 26 * q)}" opacity="${f1(0.9 * (1 - q))}"/>`);
      }
    }

    // Bonds. Outside the change they are drawn as they are; inside it, a bond that is made or
    // broken grows or shrinks while it happens (see drawBonds).
    const frac = !step ? 1 : w1 > w0 ? clamp((t - w0) / (w1 - w0), 0, 1) : t >= w0 ? 1 : 0;
    const win = { pre, during, post, settle, prog, cue, frac };
    if (this.svg.dataset.style !== (opt.style ?? 'lines')) this.svg.dataset.style = opt.style ?? 'lines';
    // 'cause' is the glow look with one more rule: what changes is drawn as the effect of what moves.
    const tangible = TANGIBLE.has(opt.look);
    const clear = opt.look === 'clear';
    const cause = tangible || opt.look === 'cause';
    const glow = cause || opt.look === 'glow';
    const law: ChargeLaw = tangible ? 'firm' : cause ? 'count' : 'spread';
    if (this.svg.dataset.look !== (glow ? 'glow' : 'color')) this.svg.dataset.look = glow ? 'glow' : 'color';
    if ((this.svg.dataset.cause ?? '') !== (cause ? '1' : '')) {
      if (cause) this.svg.dataset.cause = '1';
      else delete this.svg.dataset.cause;
    }
    if ((this.svg.dataset.skin ?? '') !== (clear ? 'clear' : '')) {
      if (clear) this.svg.dataset.skin = 'clear';
      else delete this.svg.dataset.skin;
    }
    if (this.svg.dataset.palette !== (opt.palette ?? 'red-positive')) this.svg.dataset.palette = opt.palette ?? 'red-positive';
    // Where electrons are the subject (a scene with reactions), the solvent steps back to one quiet
    // colour. Where the solvent itself is the subject (evaporation, ice), it keeps its colours.
    const quiet = tl.steps.some((s) => s.arrows.length > 0 || !!s.shifts?.length) ? 'quiet' : 'plain';
    if (this.svg.dataset.crowd !== quiet) this.svg.dataset.crowd = quiet;
    const pairs = opt.style === 'pairs' ? drawPairs({ step, win, topo, after, atoms, pos, isCrowd, opacity, eScale, t, electrodes: tl.stage.electrodes, simple: this.collective, aside: bystanders(tl), cause, law: tangible ? 'firm' : 'count', uid: this.uid, clear, ...(clear && this.gripping && step ? { grips: gripsOf(tl)[k], follow: !!tl.follow, intact: !!tl.intact, solo: !!tl.solo, flow: !!tl.flow, whole: !!tl.whole, magnet: !!tl.magnet, sucked: !!tl.follow && opt.pull !== 'lines', ...(tl.follow ? { awake: awakeIn(tl, k) } : {}) } : {}) }) : null;
    if (clear && step) {
      // Heat first, then wakes: both lie under the molecules, which stay in sight at the very moment they change.
      if (opt.heat !== false) out.push(heatUnder(step, t, this.uid));
      out.push(...wakes(step, t, atoms, opacity, !!tl.follow, !!tl.magnet && !tl.even));
    }
    if (pairs) out.push(...drawSolids(step?.before ?? topo, step ? after : topo, pos, !step ? 1 : pre ? 0 : during ? prog : 1, (n) => !!tl.stage.electrodes?.[n]));
    // Charge as light: under the atoms and their electrons, so that it reads as something the
    // place has rather than a thing of its own. While charges change, the light changes with them.
    // (CompileOptions.solo: the charge of a whole molecule is told anew as the last pair that changes it comes to rest, not on the way.)
    const told = (ids: string[]): number => pairs?.told?.(ids) ?? (during && step?.instant ? reachPairs(frac, profileOf(step, step.instant)).charge : prog);
    if (glow) {
      const turn = smooth(clamp((prog - 0.4) / 0.6, 0, 1));
      const lights: string[] = [];
      this.lit.clear();
      // An atom that leaves a piece of metal as an ion takes the piece's charge with it: the piece
      // loses its light, and the ion gains it, as far as the ion has come away.
      const parting = new Map<string, number>();
      if (cause && step) {
        for (const ids of step.before.crystals.values()) {
          let away = -1;
          for (const id of ids) {
            const b = step.before.atoms.get(id);
            const p = pos.get(id);
            if (!b?.lattice || !p || after.atoms.get(id)?.lattice) continue;
            away = Math.max(away, clamp(dist(p, b) / (element(b.el).r * 2.2), 0, 1));
          }
          if (away >= 0) for (const id of ids) parting.set(id, away);
        }
      }
      for (const a of atoms) {
        if (a.crowd) continue;
        let q: number;
        const b0 = step?.before.atoms.get(a.id);
        const z0 = after.atoms.get(a.id);
        const followed = cause ? pairs?.now?.get(a.id) : undefined;
        if (followed !== undefined) q = followed;
        else if (during && step && b0 && z0) {
          const stepped = pairs?.charges?.get(a.id);
          const qa = chargeOn(after, z0, law);
          const qb = chargeOn(step.before, b0, law);
          // An atom whose electrons leave or arrive one at a time: its light steps with them.
          const held = pairs?.held?.get(a.id) ?? stepped;
          q = held !== undefined ? qa + (held - formalCharge(after, z0)) : qb + (qa - qb) * (cause ? (parting.get(a.id) ?? turn) : turn);
        } else {
          // With cause and effect the light never runs ahead of the electrons: before they move it
          // is as it was, after they have moved as it will be.
          const w0 = cause && step && !stage ? (pre ? step.before : after) : chargeWorld;
          const w = w0.atoms.has(a.id) ? w0 : after;
          q = chargeOn(w, w.atoms.get(a.id)!, law);
          if (born < 1 && last!.atoms.has(a.id)) q = lerp(chargeOn(last!, last!.atoms.get(a.id)!, law), q, born);
        }
        this.lit.set(a.id, q);
        if (clear) continue;
        // The light comes up from nothing as the charge grows: no threshold at which it pops in.
        const mag = Math.max(Math.abs(q) - 0.04, 0);
        if (mag < 0.01) continue;
        const p = pos.get(a.id)!;
        const r = element(a.el).r + 8 + 16 * Math.pow(Math.min(mag, 2), 0.7);
        const op = 0.95 * (1 - Math.exp(-mag / 0.42)) * opacity(a.id);
        if (op < 0.03) continue;
        lights.push(`<circle class="glow" fill="url(#${this.uid}-${q > 0 ? 'pos' : 'neg'})" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(r)}" opacity="${op.toFixed(2)}"/>`);
      }
      if (clear) lights.push(...this.shine(step, atoms, pos, eye > 0 ? (id) => opacity(id) * (1 - 0.7 * eye) : opacity, !step ? tl.initial : stage ? chargeWorld : pre ? step.before : during ? null : after, during && step ? (tl.solo && step.instant ? told : step.instant ? reachPairs(frac, profileOf(step, step.instant)).charge : pairs?.turn ?? prog) : born, born < 1 ? last! : undefined));
      if (lights.length && clear) {
        // Strong at the atom's edge, gone a good way out: a light round the ion, not a ring that would read as one more atom.
        const grad = (id: string) => `<radialGradient id="${this.uid}-${id}" class="glow-${id}"><stop offset="0.3" stop-opacity="0.85"/><stop offset="0.55" stop-opacity="0.5"/><stop offset="0.78" stop-opacity="0.16"/><stop offset="1" stop-opacity="0"/></radialGradient>`;
        out.push(`<defs>${grad('pos')}${grad('neg')}</defs>`, ...lights);
      } else if (lights.length) {
        out.push(
          `<defs><radialGradient id="${this.uid}-pos" class="glow-pos"><stop offset="0.25" stop-opacity="0.95"/><stop offset="1" stop-opacity="0"/></radialGradient>` +
            `<radialGradient id="${this.uid}-neg" class="glow-neg"><stop offset="0.25" stop-opacity="0.95"/><stop offset="1" stop-opacity="0"/></radialGradient></defs>`,
          ...lights,
        );
      }
    }
    if (pairs) out.push(...pairs.under, ...onPairs);
    else out.push(...this.drawBonds(step, t, win, bonds, pos, atoms, isCrowd, opacity));
    // Moving electrons: marked where they are before the change, then carried as the tip of the
    // bond they leave or make. The pieces of bond they drag go under the atoms, the electrons over.
    const moving = step && step.arrows.length ? this.drawElectrons(step, win, pos, !!pairs) : { under: [], over: [] };
    out.push(...moving.under);

    // Atoms.
    let [tides, leans] = [0, 0];
    for (const a of atoms) {
      const p = pos.get(a.id)!;
      const e = element(a.el);
      const crowd = isCrowd(a);
      if (clear) {
        // Water that is held round an ion, or that is what the scene is about, shows which end of it is + and which −: that is what turns it.
        const q = this.lit.get(a.id) ?? (tl.whole ? pairs?.now?.get(a.id) : undefined) ?? (a.crowd && (!crowd || quiet === 'plain') ? leanOn(topo.atoms.has(a.id) ? topo : after, a) : 0);
        const tide = pairs?.tide?.get(a.id);
        // (whole: the − of a pair that has come through the membrane seeps into its O from where it lies.)
        const dw = dock?.on === a.id ? Math.min(1, 8 * born * (1 - born)) : 0, by = dw > 0.02 ? trackAt(dock!.keys, t) : p;
        const lean = dw > 0.02 ? { ang: Math.atan2(by.y - p.y, by.x - p.x), by: dw, mouths: [{ ang: Math.atan2(by.y - p.y, by.x - p.x), half: Math.asin(6.5 / e.r), open: smooth(clamp(6 * born * (1 - born), 0, 1)) }] } : pairs?.lean?.get(a.id);
        out.push(...clearAtom(a, p, crowd, opacity(a.id), quiet === 'plain', q, tide && { ...tide, id: `${this.uid}-tide${tides++}` }, lean && { ...lean, id: `${this.uid}-lean${leans++}` }));
        continue;
      }
      const op = opacity(a.id) * (crowd ? 0.55 : 1);
      out.push(
        `<circle class="atom${crowd ? ' crowd' : ''}${METALS.has(a.el) ? ' metal' : ''}${a.lattice ? ' lat' : ''}"${crowd ? '' : ` data-id="${a.id}"`} cx="${f1(p.x)}" cy="${f1(p.y)}" r="${e.r}" fill="${e.color}" opacity="${f1(op)}"/>`,
      );
      if (!crowd) {
        const size = writtenSize(a.el, e.r);
        out.push(
          `<text class="sym" x="${f1(p.x)}" y="${f1(p.y)}" dy="0.36em" font-size="${f1(size)}" fill="${e.ink}" opacity="${f1(op)}">${writtenOn(a.el)}</text>`,
        );
      }
    }

    // An ion's charge is written once, outside, beside the ion (one atom or several): never inside
    // an atom and never on the atom a formal charge happens to fall on. The light shows where the
    // charge is. A label keeps its place on the ion; when the charge changes, the old one fades
    // where it was and the new one comes up in its own place.
    if (glow && opt.lens.charge) {
      const ionLabels = (W: World) => (clear ? this.ionSigns(W) : this.ionLabels(W));
      const spot = (W: World, ion: IonLabel): Vec | null => {
        const anchor = pos.get(ion.anchor);
        return anchor ? add(anchor, rotate(ion.off, turnOf(W, ion.anchor, pos))) : null;
      };
      // What rides behind a pair of electrons has its sign on the far side of it, clear of the pair.
      const aside = (id: string, at: Vec): Vec => {
        for (const c of step?.carriers ?? []) {
          const by = c.takes?.find((x) => x.id === id), p = pos.get(id);
          if (!by || !p) continue;
          const secs = step!.duration, k = smooth(clamp(Math.min(((t - by.from) * secs) / 0.7, ((by.to - t) * secs) / 0.7), 0, 1));
          if (k <= 0) continue;
          // (Once it has been torn off, where the pair goes or it goes itself is no matter: the sign turns back to its own place.)
          const off = sub(at, p), a = Math.atan2(off.y, off.x), when = Math.min(t, by.free), own = step!.tracks.get(id);
          const e = trackAt(c.keys, when), h = own ? trackAt(own, when) : p;
          return add(p, fromAngle(a + half(Math.atan2(h.y - e.y, h.x - e.x) - a) * k, Math.hypot(off.x, off.y)));
        }
        return at;
      };
      const label = (W: World, ion: IonLabel, q: number, op: number, from?: { W: World; ion: IonLabel; u: number }) => {
        let at = spot(W, ion);
        // (One that rides sets out with its sign where it had it, and gets off with it where it will have it: on the way it is neither.)
        const ride = from && step?.carriers?.flatMap((c) => c.takes ?? []).find((x) => x.id === ion.anchor);
        if (ride && from) {
          if (t < (ride.from + ride.to) / 2) at = spot(from.W, from.ion) ?? at;
          from = undefined;
        }
        if (at) at = aside(ion.anchor, at);
        if (!at || q === 0 || op <= 0.02) return;
        // The same ion, with what is around it changed: its sign goes over to its new place.
        const was0 = from ? spot(from.W, from.ion) : null;
        const was = was0 && aside(from!.ion.anchor, was0);
        // (Its new place may be beside another atom of the ion. It still goes round, not straight over the one it stood at.)
        const [stood, goes] = [from && W.atoms.get(from.ion.anchor), W.atoms.get(ion.anchor)];
        const hub = clear && from && stood && goes ? pos.get(from.ion.anchor) : undefined;
        // (Follow: a place further round the ion is not gone to, over what is round it: the sign fades here and comes up there.)
        if (tl.follow && from && was && hub && dist(was, at) > 16 && angDist(Math.atan2(was.y - hub.y, was.x - hub.x), Math.atan2(at.y - hub.y, at.x - hub.x)) > 0.6) {
          const u = from.u;
          const text = (c: Vec, o: number) => o > 0.02 && out.push(`<text class="ionq ${q > 0 ? 'pos' : 'neg'}" data-a="${ion.anchor}" x="${f1(c.x)}" y="${f1(c.y)}" dy="0.36em" opacity="${f1(o * Math.min(...ion.ids.map((id) => opacity(id))))}">${Math.abs(q) > 1 ? Math.abs(q) : ''}${q > 0 ? '+' : '−'}</text>`);
          text(was, op * clamp(1 - 2 * u, 0, 1));
          text(at, op * clamp(2 * u - 1, 0, 1));
          return;
        }
        if (from && was && hub && stood && goes) {
          const to = sub(add(goes, ion.off), stood);
          // (Round the atom it stands at, a little further out on the way: not across the electrons that stick out of it.)
          const [p, q0] = [sub(was, hub), sub(at, hub)];
          const [a0, a1] = [Math.atan2(p.y, p.x), Math.atan2(q0.y, q0.x)];
          // (Which way round is settled once, from where the ion ends up: the two places may be opposite each other.)
          const ref = half(Math.atan2(to.y, to.x) - Math.atan2(from.ion.off.y, from.ion.off.x) - turnOf(from.W, from.ion.anchor, W.atoms));
          const way = ref + half(a1 - a0 - ref);
          const r = Math.hypot(p.x, p.y) * (1 - from.u) + Math.hypot(q0.x, q0.y) * from.u + 14 * Math.min(1, Math.abs(way)) * Math.sin(Math.PI * from.u);
          at = add(hub, fromAngle(a0 + way * from.u, r));
        } else if (from && was) at = lerpV(was, at, from.u);
        out.push(
          `<text class="ionq ${q > 0 ? 'pos' : 'neg'}" data-a="${ion.anchor}" x="${f1(at.x)}" y="${f1(at.y)}" dy="0.36em" opacity="${f1(op * Math.min(...ion.ids.map((id) => opacity(id))))}">${Math.abs(q) > 1 ? Math.abs(q) : ''}${q > 0 ? '+' : '−'}</text>`,
        );
      };
      // With cause and effect a sign is there as far as the electrons make the ion's charge what the sign says.
      const fit = (ion: IonLabel): number | null => {
        if (!cause || !pairs?.now) return null;
        let sum = 0;
        for (const id of ion.ids) {
          const v = pairs.now.get(id);
          if (v === undefined) return null;
          sum += v;
        }
        return clamp(1 - 2.5 * Math.abs(sum - ion.q), 0, 1);
      };
      if (during && step) {
        const turn = smooth(clamp((prog - 0.4) / 0.6, 0, 1));
        const calm = !!tl.solo && !!step.instant, turned = (...ions: IonLabel[]) => (calm ? told(ions.flatMap((x) => x.ids)) : prog);
        const A = new Map(ionLabels(step.before).map((x) => [x.key, x]));
        const Z = new Map(ionLabels(after).map((x) => [x.key, x]));
        /** The number of an atom whose electrons leave or arrive one at a time (whole: the old one goes and the new one comes with the electron, one after the other). */
        const steps = (ion: IonLabel): [number, number][] | undefined => {
          const [now, held] = ion.ids.length === 1 ? [pairs?.charges?.get(ion.ids[0]), pairs?.held?.get(ion.ids[0])] : [];
          if (held === undefined) return now === undefined ? undefined : [[now, 1]];
          const low = Math.floor(held + 1e-6), part = clamp(held - low, 0, 1);
          return [[low, 1 - smooth(clamp(part / 0.5, 0, 1))], [low + 1, smooth(clamp((part - 0.5) / 0.5, 0, 1))]];
        };
        for (const [key, a] of A) {
          // An atom whose electrons leave or arrive one at a time: its number steps with them.
          const stepped = steps(a);
          const z = Z.get(key);
          if (stepped) {
            // (An atom that becomes an ion has its sign where the ion will have it.)
            for (const [q, op] of stepped) {
              if (clear && z && a.q === 0) label(after, z, q, op);
              else if (clear && z && z.q !== 0) label(after, z, q, op, { W: step.before, ion: a, u: prog });
              else label(step.before, a, q, op);
            }
            Z.delete(key);
          } else if (z && z.q === a.q) {
            // The same ion with the same charge: its sign stays. If what is around it changes so
            // much that the sign needs another place, it fades there instead of travelling.
            label(after, z, z.q, 1, { W: step.before, ion: a, u: turned(a, z) });
            Z.delete(key);
          } else {
            // The ion goes on as part of a larger one with the same charge (a metal ion taking on ligands): still one sign.
            const grown = [...Z.values()].find((x) => x.q === a.q && a.ids.every((id) => x.ids.includes(id)));
            if (grown) {
              label(after, grown, grown.q, 1, { W: step.before, ion: a, u: turned(a, grown) });
              Z.delete(grown.key);
            } else label(step.before, a, a.q, calm ? 1 - turned(a) : fit(a) ?? 1 - turn);
          }
        }
        // A new ion's sign comes up once its atoms have settled (below), not while they are still moving.
        for (const z of Z.values()) {
          const stepped = steps(z);
          if (stepped) for (const [q, op] of stepped) label(after, z, q, op);
          else if (cause) label(after, z, z.q, calm ? turned(z) : fit(z) ?? 0);
        }
      } else if (post && step) {
        const A = new Map(ionLabels(step.before).map((x) => [x.key, x.q]));
        for (const ion of ionLabels(after)) label(after, ion, ion.q, cause || A.get(ion.key) === ion.q ? 1 : settle);
      } else {
        const W = !step ? tl.initial : pre ? step.before : after;
        if (stage) {
          // (What is the same before or after has its sign where it has it then: it does not hop as the others change.)
          const A = new Map(ionLabels(step!.before).map((x) => [x.key, x])), Z = new Map(ionLabels(after).map((x) => [x.key, x]));
          const sign = (W: World, ion: IonLabel, op: number) => {
            const a = A.get(ion.key), z = Z.get(ion.key);
            if (z?.q === ion.q) label(after, z, z.q, op, a?.q === ion.q ? { W: step!.before, ion: a, u: smooth(clamp((t * step!.duration) / 0.4, 0, 1)) } : undefined);
            else if (a?.q === ion.q) label(step!.before, a, a.q, op);
            else label(W, ion, ion.q, op);
          };
          // (What has just changed: the old sign goes as the new one comes, each in its own place.)
          const now = ionLabels(chargeWorld), was = born < 1 ? ionLabels(last!) : [];
          const same = (list: IonLabel[], x: IonLabel) => list.some((y) => y.key === x.key && y.q === x.q);
          for (const ion of was) if (!same(now, ion)) sign(last!, ion, 1 - born);
          for (const ion of now) sign(chargeWorld, ion, born < 1 && !same(was, ion) ? born : 1);
        } else for (const ion of ionLabels(W)) label(W, ion, ion.q, 1);
      }
    }

    // Non-bonding electrons: lone pairs as two dots, unpaired electrons as one.
    // (Not for atoms inside a metal electrode: their outer electrons belong to the whole metal.)
    // Electrons on their way between atoms are drawn by drawElectrons; electrons that change
    // without being carried there (a net reaction) fade from the old count to the new one.
    const carriedTo = new Set<string>();
    for (const ar of step?.arrows ?? []) if (ar.dst?.kind === 'atom') carriedTo.add(ar.dst.a);
    for (const a of atoms) {
      if (pairs || isCrowd(a) || a.lattice) continue;
      const p = pos.get(a.id)!;
      if (during && step) {
        const m = step.mid.atoms.get(a.id) ?? a;
        const z = after.atoms.get(a.id) ?? a;
        const same = m.lp === z.lp && m.rad === z.rad && (m.skip ?? 0) === (z.skip ?? 0);
        if (same || carriedTo.has(a.id)) {
          // The electrons it keeps turn from where they were to where the new bonds leave room.
          const to = stableDomains(after, a.id, pos, m);
          const mix = step.before.atoms.has(a.id) && after.atoms.has(a.id) ? blendDomains(stableDomains(step.before, a.id, pos), to, smooth(clamp(prog / 0.45, 0, 1))) : null;
          out.push(...this.domainDots(after, m, p, pos, opacity(a.id), mix ?? undefined));
        } else {
          const had = step.before.atoms.has(a.id) && step.mid.atoms.has(a.id) ? blendDomains(stableDomains(step.before, a.id, pos), stableDomains(step.mid, a.id, pos, m), smooth(clamp(prog / 0.45, 0, 1))) : null;
          out.push(...this.domainDots(step.mid, m, p, pos, opacity(a.id) * (1 - prog), had ?? undefined));
          out.push(...this.domainDots(after, z, p, pos, opacity(a.id) * prog));
        }
      } else out.push(...this.domainDots(dirWorld, a, p, pos, opacity(a.id)));
    }

    // Formal charges.
    // While electrons move, the old charge fades out and the new one in, in step with them.
    if (opt.lens.charge) {
      const turn = smooth(clamp((prog - 0.4) / 0.6, 0, 1));
      for (const a of atoms) {
        const p = pos.get(a.id)!;
        const r = element(a.el).r;
        // (What it touches in a solid stands where the world has it: turned along with the atom, or its trembling would choose the place anew.)
        const beside = this.touching(after, a.id), flying = pairs?.avoid?.get(a.id) ?? [];
        const freeIn = (w: World) => stableFreeAngle(w, a.id, pos, beside.length && w.atoms.has(a.id) ? [...flying, ...beside.map((x) => x + turnOf(w, a.id, pos))] : [...flying, ...beside]);
        // Where the badge sits: decided once from the world's own coordinates and turned with the
        // molecule, so that it does not hop about.
        const at = (w: World, sweep = true) => {
          let ang = freeIn(w);
          if (sweep && during && step && step.before.atoms.has(a.id) && after.atoms.has(a.id)) {
            // While the atom's surroundings change, the badge goes round from its old place to its new one.
            const from = freeIn(step.before);
            const to = freeIn(after);
            let d = to - from;
            while (d > Math.PI) d -= Math.PI * 2;
            while (d < -Math.PI) d += Math.PI * 2;
            ang = from + d * prog;
          }
          return add(p, fromAngle(ang, r + 6));
        };
        const badge = (q: number, op: number, c: Vec) => {
          if (q === 0 || op <= 0.01) return;
          const txt = (Math.abs(q) > 1 ? String(Math.abs(q)) : '') + (q > 0 ? '+' : '−');
          out.push(
            `<g class="charge ${q > 0 ? 'pos' : 'neg'}" data-a="${a.id}" opacity="${f1(op)}"><circle cx="${f1(c.x)}" cy="${f1(c.y)}" r="${txt.length > 1 ? 9 : 7.5}"/><text x="${f1(c.x)}" y="${f1(c.y)}" dy="0.36em">${txt}</text></g>`,
          );
        };
        if (during && step && pairs?.charges?.has(a.id)) {
          // An atom that gives up or gains electrons one at a time: its charge steps with each of them.
          badge(pairs.charges.get(a.id)!, opacity(a.id), at(step.before.atoms.has(a.id) ? step.before : after));
          continue;
        }
        if (during && step) {
          const b0 = step.before.atoms.get(a.id);
          const qa = formalCharge(after, after.atoms.get(a.id)!);
          const qb = b0 ? formalCharge(step.before, b0) : qa;
          if (qa === qb) badge(qa, opacity(a.id), at(after));
          else {
            // A charge that changes: the old badge fades where it was and the new one comes up in
            // its own place. Neither travels round the atom, across the electron pairs that are moving.
            badge(qb, opacity(a.id) * (1 - turn), at(b0 ? step.before : after, false));
            badge(qa, opacity(a.id) * turn, at(after, false));
          }
          continue;
        }
        const w = chargeWorld.atoms.has(a.id) ? chargeWorld : after;
        badge(formalCharge(w, w.atoms.get(a.id)!), opacity(a.id), at(w));
      }
    }

    // Oxidation states (small signed numbers beside the atom, clear of the charge badge).
    if (opt.lens.oxidation) {
      for (const a of atoms) {
        // Electrode metal is all 0; labelling every atom of the plate only adds noise.
        // ('pairs' style: nor is the solvent labelled, shell around an ion or not.)
        if (isCrowd(a) || a.lattice || (pairs && a.crowd)) continue;
        const w = chargeWorld.atoms.has(a.id) ? chargeWorld : after;
        const wa = w.atoms.get(a.id)!;
        let ox = oxidationState(w, wa);
        let q = formalCharge(w, wa);
        const p = pos.get(a.id)!;
        const r = element(a.el).r;
        // An atom whose electrons leave or arrive one at a time: its number steps with them, like its charge.
        const stepped = during && step ? pairs?.charges?.get(a.id) : undefined;
        const b0 = step?.before.atoms.get(a.id);
        if (stepped !== undefined && b0) {
          ox = oxidationState(step!.before, b0) + (stepped - formalCharge(step!.before, b0));
          q = stepped;
        }
        const keep = pairs?.avoid?.get(a.id) ?? [];
        const extra: number[] = [...keep];
        if (opt.lens.charge && q !== 0) extra.push(stableFreeAngle(w, a.id, pos, keep));
        const ang = stableFreeAngle(w, a.id, pos, extra, Math.PI / 4);
        const c = add(p, fromAngle(ang, r + (clear ? 12 : 9)));
        const txt = ox > 0 ? `+${ox}` : ox < 0 ? `−${-ox}` : '0';
        // ('clear': on a small plate of its own, in ink. Red and blue numbers are charges.)
        if (clear) out.push(`<rect class="oxp" x="${f1(c.x - 3.4 * txt.length - 3)}" y="${f1(c.y - 6.6)}" width="${f1(6.8 * txt.length + 6)}" height="13.2" rx="3" opacity="${f1(opacity(a.id))}"/>`);
        out.push(`<text class="ox" x="${f1(c.x)}" y="${f1(c.y)}" dy="0.35em" opacity="${f1(opacity(a.id))}">${txt}</text>`);
      }
    }

    // Tracking numbers.
    if (opt.lens.numbers) {
      for (const a of atoms) {
        if (!a.num) continue;
        const p = pos.get(a.id)!;
        const r = element(a.el).r;
        out.push(`<text class="num" x="${f1(p.x + r * 0.7)}" y="${f1(p.y + r + 10)}">${a.num}</text>`);
      }
    }

    // The electrons themselves, over the atoms.
    out.push(...moving.over);
    if (pairs) out.push(...pairs.over);
    out.push(...onTop);
    // Heat, at the moment of the reaction and on the molecules that react.
    if (clear && step && opt.heat !== false) out.push(heatOver(step, t, pos, this.uid));
    else if (tangible && step && opt.heat !== false) out.push(drawHeat(step, t, pos, cam.w / 1000));

    // Electrode stage: electrons waiting in each plate, and electrons running through the wire.
    if (tl.stage.electrodes) {
      const plateWorld = step && step.phase && t < step.phase.b1 ? step.before : after;
      let counts: Record<string, number> = plateWorld.plate;
      if (pairs && step) {
        // 'pairs' style: an electron is in the plate exactly while it is neither on its way there nor gone from it.
        counts = { ...step.before.plate };
        for (const [name, d] of pairs.plate ?? []) counts[name] = (counts[name] ?? 0) + d;
        for (const wf of step.wires) {
          if (!wf.from || !wf.to) continue;
          const u = clamp((t - wf.t0) / (wf.t1 - wf.t0), 0, 1);
          const gap = Math.min(0.12, 0.6 / wf.count);
          for (let i = 0; i < wf.count; i++) {
            const f = clamp((u - i * gap) / (1 - (wf.count - 1) * gap), 0, 1);
            if (f > 0) counts[wf.from] = (counts[wf.from] ?? 0) - 1;
            if (f >= 1) counts[wf.to] = (counts[wf.to] ?? 0) + 1;
          }
        }
      }
      for (const [name, e] of Object.entries(tl.stage.electrodes)) {
        const n = Math.min(12, counts[name] ?? 0);
        for (let i = 0; i < n; i++) out.push(dot(plateSlot(e, i), 'e'));
      }
    }
    for (const wf of step?.wires ?? []) {
      const u = clamp((t - wf.t0) / (wf.t1 - wf.t0), 0, 1);
      const gap = Math.min(0.12, 0.6 / wf.count);
      for (let i = 0; i < wf.count; i++) {
        const f = clamp((u - i * gap) / (1 - (wf.count - 1) * gap), 0, 1);
        if (f <= 0 || f >= 1) continue;
        const q = polyAt(wf.path, f);
        // Inside the charger or device box the electron is out of sight, not drawn over its name.
        const dv = tl.stage.device;
        const m = 5 * eScale;
        if (dv && q.x > dv.x - m && q.x < dv.x + dv.w + m && q.y > dv.y - m && q.y < dv.y + dv.h + m) continue;
        out.push(dot(q, 'e wire-e'));
      }
    }

    // Light: a wavy line (hν) runs to the molecule, then a brief flash where it is absorbed.
    if (step) {
      for (const ph of step.photons) {
        const u = clamp((t - ph.t0) / (ph.t1 - ph.t0), 0, 1);
        const fade = t <= ph.t1 ? 1 : clamp(1 - (t - ph.t1) / 0.18, 0, 1);
        if (fade <= 0 || t <= ph.t0) continue;
        const dir = norm(sub(ph.p1, ph.p0));
        const nrm = perp(dir);
        const total = dist(ph.p0, ph.p1) - 26;
        const head = add(ph.p0, scale(dir, total * u));
        const pts: string[] = [];
        for (let s = 0; s <= total * u; s += 3) {
          const q = add(add(ph.p0, scale(dir, s)), scale(nrm, Math.sin(s / 6) * 7));
          pts.push(`${f1(q.x)},${f1(q.y)}`);
        }
        const tipBase = sub(head, scale(dir, 9));
        const tri = `${f1(head.x)},${f1(head.y)} ${f1(tipBase.x + nrm.x * 5)},${f1(tipBase.y + nrm.y * 5)} ${f1(tipBase.x - nrm.x * 5)},${f1(tipBase.y - nrm.y * 5)}`;
        let svg = `<g class="photon" opacity="${f1(fade)}"><polyline points="${pts.join(' ')}"/><polygon points="${tri}"/>`;
        svg += `<text x="${f1(ph.p0.x - 6)}" y="${f1(ph.p0.y - 12)}">hν</text>`;
        if (t > ph.t1) {
          const k2 = clamp((t - ph.t1) / 0.18, 0, 1);
          svg += `<circle class="flash" cx="${f1(ph.p1.x)}" cy="${f1(ph.p1.y)}" r="${f1(18 + 30 * k2)}" opacity="${f1(1 - k2)}"/>`;
        }
        out.push(svg + '</g>');
      }
    }

    // Notes. Box positions are chosen once per step from the still (end-of-step) picture,
    // then follow their target; choosing them every frame made them flicker.
    if (step) {
      const alpha = clamp(t / 0.1, 0, 1);
      const box = this.boxes[k] ?? cam;
      const view = clear ? this.fitToElement(box) : box;
      // Notes are read: as large on the screen as the page's own small text, however close the camera is.
      const nfs = clear && ew ? ((ew < 600 ? 12.5 : 14.5) / 17) * (view.w / ew) : view.w / 1000;
      const basePos = new Map<string, Vec>();
      for (const [id, a] of step.after.atoms) basePos.set(id, { x: a.x, y: a.y });
      const baseBonds = [...step.after.bonds.values()].filter((b) => b.order > 0);
      const baseAtoms = [...step.after.atoms.values()];
      const placed: Box[] = [];
      if (tl.stage.membrane) for (const p of step.after.proteins) if (p.relay && step.through?.includes(p.name)) {
        const b = relayBox(p.x, p.relay.side, tl.stage.membrane, p.relay.seats.length);
        placed.push({ x: b.x0, y: b.top, w: b.x1 - b.x0, h: b.low - b.top }, { x: Math.min(b.x0, b.end), y: b.low, w: Math.max(b.x1, b.end) - Math.min(b.x0, b.end), h: b.under - b.low });
        // (Nor over an ATP synthase that stands by: it would look like its name.)
        for (const q of step.after.proteins) if (q.kind === 'synthase') {
          const { y0, y1 } = tl.stage.membrane, head = pressOf(q.x, tl.stage.membrane).box;
          placed.push({ x: q.x - WHEEL - 14, y: y0 - 26, w: 2 * WHEEL + 28, h: y1 - y0 + 52 }, head);
        }
      }
      // (Nor over the names of the stage's parts.)
      const names = this.edgeLabels.map(({ el, x, y }) => ({ x: Math.max(x, view.x + view.w * 0.018), y: y - 18, w: textWidth(el.textContent ?? '', 18), h: 24 }));
      const obstacles = baseAtoms.map((a) => ({ p: basePos.get(a.id)!, r: element(a.el).r + 6, w: a.crowd ? 12 : 60 }));
      step.notes.forEach((nt, i) => {
        let target = this.notePoint(nt.target, pos, bonds, atoms);
        if (!target) return;
        // What is said of a pair of electrons points at it while it goes, and is over when it has gone into the membrane.
        const ride = nt.target.kind === 'point' && nt.target.ride ? step.carriers?.[0] : undefined;
        const still = target;
        let shown = alpha;
        if (ride) {
          // (It is there until what the pair takes along comes flying to it: a label would lie over that.)
          const face = tl.stage.membrane!.y1, gone = Math.min(ride.keys.find((q) => q.y < face)?.t ?? 1, ...(ride.takes ?? []).map((x) => x.from - 0.36 / step.duration));
          target = trackAt(ride.keys, clamp(t, ride.from, gone));
          shown *= smooth(clamp(((t - ride.from) * step.duration) / 0.3, 0, 1)) * smooth(clamp(((gone - t) * step.duration) / 0.3, 0, 1));
          if (shown < 0.02) return;
        }
        let rr = 0;
        if (nt.target.kind === 'atom') {
          const at = atoms.find((x) => x.id === (nt.target as { id: string }).id);
          if (at) rr = element(at.el).r;
        }
        const key = clear ? `${k}:${i}:${nfs.toFixed(2)}` : `${k}:${i}`;
        let off = this.notePlace.get(key);
        if (!off) {
          const base = this.notePoint(nt.target, basePos, baseBonds, baseAtoms) ?? still;
          let avoid: number | null = null;
          if (nt.target.kind === 'atom') {
            const at = step.after.atoms.get(nt.target.id);
            if (at && opt.lens.charge && formalCharge(step.after, at) !== 0) avoid = stableFreeAngle(step.after, at.id, basePos);
          }
          const b = placeNote(base, nt.text, view, nfs, avoid, [...names, ...placed], obstacles);
          off = { dx: b.x - base.x, dy: b.y - base.y };
          this.notePlace.set(key, off);
        }
        const box = noteBox(nt.text, nfs);
        const bx = still.x + off.dx;
        const by = still.y + off.dy;
        placed.push({ x: bx, y: by, w: box.w, h: box.h });
        out.push(drawNote(target, nt.text, bx, by, nfs, shown, ride ? 9 : rr));
      });
    }

    // Battery: where the lithium is, and how much of it can still move (capacity).
    if (tl.stage.battery) out.push(batteryCount(tl, step && t >= 0.88 ? step.after : step ? step.before : tl.initial));

    // Molecule counts over the step (collective mode), in the stage's top-right corner.
    if (step && step.tally.length) out.push(tallyChart(step.tally, t, tl.stage.width));
    // Energy diagram (scenes that use `energy`), under the count chart when both are shown.
    if (step && tl.steps.some((x) => x.energy)) out.push(energyChart(tl.steps, k, t, tl.stage.width, step.tally.length > 0, cam, tangible, clear && ew ? Math.max(1, 1.9 - ew / 700) : 1));

    this.dyn.innerHTML = out.join('');
  }

  /**
   * The light round what has a charge ('clear'). An atom shines as strongly as the molecule or ion
   * it belongs to is charged as a whole: a water molecule, whose atoms are a little + and a little −,
   * does not shine; an ion shines all round, in one colour. The charge is added up from where the
   * electrons are at this moment (`lit`), so it changes exactly as they change hands. `w`: the world
   * whose molecules count, null while bonds change (`g`: how far that has come).
   */
  private shine(step: StepAnim | undefined, atoms: Atom[], pos: Map<string, Vec>, opacity: (id: string) => number, w: World | null, turned: number | ((ids: string[]) => number), last?: World): string[] {
    // (Follow: while bonds change, what shines goes from what it was to what it will be. Halfway, two
    // molecules that join are not two ions for a moment: that would be a flash with nothing behind it.)
    // (Single electrons that leap are counted where they are.)
    // (`turned`: how far that is, or how far it is for the molecule of these atoms. `last`: `w` has only just come to be, out of this.)
    const leaps = !!step?.strikes?.length || (!!this.tl?.whole && !!step?.arrows.some((ar) => ar.free && !(ar.src && ar.dst)));
    const settled = !!last || (!w && !!this.tl?.follow && !leaps);
    const own = new Map<string, number>();
    const sums = (W: World): Map<string, number> => {
      const m = new Map<string, number>();
      for (const c of wholes(W)) {
        let q = 0;
        let any = false;
        for (const id of c.ids) {
          const v = settled && this.lit.has(id) ? chargeOn(W, W.atoms.get(id)!, 'firm') : this.lit.get(id);
          if (v !== undefined) {
            q += v;
            any = true;
          }
        }
        if (any) for (const id of c.ids) m.set(id, q);
        // (Light that goes, goes with what makes the ion one no more; light that comes, with what makes it one.)
        if (typeof turned === 'function' && Math.abs(q) > 0.03) {
          const g = turned(c.ids);
          for (const id of c.ids) if (!own.has(id)) own.set(id, g);
        }
      }
      return m;
    };
    const A = last ? sums(last) : w ? sums(w) : sums(step!.before);
    const Z = last ? sums(w!) : w ? null : sums(step!.after);
    const out: string[] = [];
    // (Inside a crystal + and − stand side by side and cancel: the atoms' colour tells them apart, with little light.)
    const inCrystal = (W: World | undefined) => new Set(W ? [...W.crystals.values()].filter((ids) => ids.length > 1 && !ids.some((id) => W.atoms.get(id)?.lattice)).flat() : []);
    const was = inCrystal(w ?? step?.before), now = inCrystal(w ?? step?.after);
    for (const a of atoms) {
      if (a.crowd) continue;
      const g = typeof turned === 'number' ? turned : own.get(a.id) ?? turned([a.id]);
      const calm = 1 - 0.62 * (was.has(a.id) ? 1 - g : 0) - 0.62 * (now.has(a.id) ? g : 0);
      const alone = this.lit.get(a.id) ?? 0;
      const q0 = A.get(a.id) ?? alone;
      const q = Z ? lerp(q0, Z.get(a.id) ?? alone, g) : q0;
      const mag = Math.max(0, Math.abs(q) - 0.03);
      const op = 0.8 * (1 - Math.exp(-Math.pow(mag / 0.72, 1.6))) * opacity(a.id) * (w ? (now.has(a.id) ? 0.38 : 1) : calm);
      if (op < 0.02) continue;
      const p = pos.get(a.id)!;
      const r = element(a.el).r + 13 + 9 * Math.pow(Math.min(mag, 3), 0.8);
      out.push(`<circle class="glow" fill="url(#${this.uid}-${q > 0 ? 'pos' : 'neg'})" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(r)}" opacity="${op.toFixed(2)}"/>`);
    }
    return out;
  }

  /**
   * Thermal motion ('clear'): every molecule drifts and rocks a little round where it is, also while
   * it is on its way somewhere, so that nothing slides across like a cut-out and nothing starts or
   * stops shaking all at once. What is about to react goes still as the strain on it grows, and
   * shivers (it holds against a pull); after the instant it takes up its motion again. The heat of
   * the reaction runs outward as a wave that pushes what it passes and leaves it shaking harder.
   */
  private warmth(step: StepAnim | undefined, t: number, pos: Map<string, Vec>, opt: DrawOptions, evented: boolean, w0: number, w1: number): void {
    const tl = this.tl!;
    const change = step ? turnover(step, evented, w0, w1) : null;
    const early = !step || t < change!.at;
    const W = !step ? tl.initial : early ? step.before : step.after;
    const heat = opt.heat !== false && step ? heatOf(step) : null;
    const reacting = new Set(heat?.ids ?? []);
    const list = wholes(W);
    // Molecules that come up in this step are not in the world before it.
    const late = step && early && step.appear.size ? wholes(step.after).filter((c) => c.ids.every((id) => step.appear.has(id))) : [];
    const c0 = opt.clock * 6.283;
    // (CompileOptions.even: while electrons change place, what takes part in it does not stand still. It is held together, so it drifts
    // and rocks as one thing: each goes over from its own stirring into that, and out of it again.)
    const inst = tl.even && step?.slow?.length && change!.changed.size && !evented ? { from: step.slow[0].from, to: step.slow.at(-1)!.to } : null;
    const since = !inst ? 0 : (t < inst.from ? t - inst.from : t > inst.to ? t - inst.to : 0) * step!.duration;
    const as1 = !inst ? 0 : since < 0 ? 1 - smooth(clamp((-since - 0.03) / Math.max(0.05, Math.min(0.5, inst.from * step!.duration - 0.03)), 0, 1))
      : 1 - smooth(clamp((since - 0.12) / Math.max(0.05, Math.min(0.7, (1 - inst.to) * step!.duration - 0.12)), 0, 1));
    const together: string[] = [];
    for (const c of [...list, ...late]) {
      const ps: Vec[] = [];
      for (const id of c.ids) {
        const p = pos.get(id);
        if (p) ps.push(p);
      }
      if (!ps.length) continue;
      const mid = centroid(ps);
      // (Read over a stretch up and down, so that what crosses from water into air does not change its ways in one frame.)
      const temp = [-36, -18, 0, 18, 36].reduce((sum, y) => sum + this.tempAt({ x: mid.x, y: mid.y + y }, step, t), 0) / 5;
      const changes = !!step && change!.changed.has(c.key);
      let env = 1;
      let shiver = 0;
      if (step && changes) {
        const dt = (t - change!.at) * step.duration;
        env = dt < 0 ? smooth(clamp((-dt - 0.03) / Math.max(0.05, Math.min(0.5, change!.at * step.duration - 0.03)), 0, 1))
          : smooth(clamp((dt - 0.12) / Math.max(0.05, Math.min(0.7, (1 - change!.at) * step.duration - 0.12)), 0, 1));
        if (inst) {
          env = 1 - as1;
          together.push(...c.ids);
        }
        if (step.instant && dt < 0 && w1 > w0) {
          const K = profileOf(step, step.instant);
          const strain = clamp(((t - w0) / (w1 - w0) - K.start) / (K.snap - K.start), 0, 1);
          shiver = 1.25 * strain * strain;
          // (It holds against the pull until the electrons go over, and no longer.)
          if (inst) shiver *= 1 - smooth(clamp((t - inst.from) / (0.5 * ((inst.to - inst.from) / (K.turns ?? 1))), 0, 1));
        }
      }
      let amp = 1.3 * temp * env;
      let push: Vec | null = null;
      if (heat && step) {
        // (Begins within a few frames of the blow, and is over by the end of the step, whatever is left of it.)
        const over = smooth(clamp(((1 - t) * step.duration) / 0.35, 0, 1));
        const begun = clamp(((t - lastAt(heat, t)) * step.duration) / 0.06, 0, 1);
        amp = lerp(amp, amp * stillness(heat, mid, step, t), over) + shaking(heat, mid, step, t) * (changes ? 0.35 * env : 1) * over * begun;
        if (!c.fixed && !c.ids.some((id) => reacting.has(id))) push = shove(heat, mid, step, t);
      }
      // (One pace for all, whatever the temperature: a pace that changes throws the whole phase about, the
      // more the longer the page has been open. Warmth shows in how far they go, and in a quicker tremble.)
      const fq = 0.8 + 0.12 * (((c.hash >> 7) % 100) / 100 - 0.5);
      const hot = Math.max(0, temp - 1) * env;
      const p1 = (c.hash % 1000) / 159;
      const p2 = ((c.hash >> 10) % 1000) / 159;
      const p3 = ((c.hash >> 5) % 1000) / 159;
      // Two tones each way: a drift that does not visibly repeat.
      let dx = amp * (0.8 * Math.sin(c0 * fq + p1) + 0.35 * Math.sin(c0 * fq * 1.83 + p2));
      let dy = amp * (0.8 * Math.cos(c0 * fq * 1.13 + p2) + 0.35 * Math.sin(c0 * fq * 2.07 + p3));
      if (hot > 0) {
        dx += 0.8 * hot * Math.sin(c0 * 2.3 + p3);
        dy += 0.8 * hot * Math.sin(c0 * 2.5 + p1);
      }
      if (shiver) {
        dx += shiver * Math.sin(c0 * 13 + p1);
        dy += shiver * Math.sin(c0 * 14.3 + p2);
      }
      if (push) {
        dx += push.x;
        dy += push.y;
      }
      const rock = ps.length > 1 && !c.fixed ? 0.026 * (amp / 1.3) * Math.sin(c0 * fq * 0.71 + p3) : 0;
      const cos = Math.cos(rock);
      const sin = Math.sin(rock);
      for (const id of c.ids) {
        const p = pos.get(id);
        if (!p) continue;
        const x = p.x - mid.x;
        const y = p.y - mid.y;
        pos.set(id, { x: mid.x + x * cos - y * sin + dx, y: mid.y + x * sin + y * cos + dy });
      }
    }
    if (as1 > 0 && together.length) {
      const own = together.filter((id) => pos.has(id)), mid = centroid(own.map((id) => pos.get(id)!));
      const [dx, dy] = [1.7 * as1 * Math.sin(c0 * 0.62 + 0.4) + 0.6 * as1 * Math.sin(c0 * 1.21), 1.7 * as1 * Math.cos(c0 * 0.71 + 1.3) + 0.6 * as1 * Math.sin(c0 * 1.37 + 2)];
      const rock = 0.022 * as1 * Math.sin(c0 * 0.53 + 2.2), [cos, sin] = [Math.cos(rock), Math.sin(rock)];
      for (const id of own) {
        const p = pos.get(id)!, x = p.x - mid.x, y = p.y - mid.y;
        pos.set(id, { x: mid.x + x * cos - y * sin + dx, y: mid.y + x * sin + y * cos + dy });
      }
    }
  }

  /**
   * Where the sign of an ion is written ('clear'): against the ion's own edge, beside the atom that
   * carries the most of its charge if there is room there, clear of its electrons, of its neighbours
   * and of other signs. Of all places round all its atoms the best one is taken, once, from the
   * world's own coordinates; it is kept as an offset from that atom and turns with the ion.
   */
  /** DrawOptions.grip. */
  private gripping = true;
  private signCache = new WeakMap<World, IonLabel[]>();
  private ionSigns(w: World): IonLabel[] {
    let list = this.signCache.get(w);
    if (list) return list;
    list = [];
    // (The same at the end of a step and at the start of the next.)
    const at = this.tl?.steps.findIndex((s, j, all) => s.before === w || (j > 0 && all[j - 1].after === w)) ?? -1;
    const pulls = at < 0 ? [] : this.gripping ? gripsOf(this.tl!)[at] : this.tl!.steps[at].pulls ?? [];
    // (Follow: a sign stays where it stood as the step began, if it can: it would have to pass over what has come round the ion.)
    const past = this.tl?.follow ? (at < 0 ? this.tl.steps.at(-1)?.before : at > 0 ? this.tl.steps[at - 1].before : undefined) : undefined;
    const stood = past && past !== w ? this.ionSigns(past) : [];
    const solid = new Set([...w.crystals.values()].flat());
    const metalPiece = new Set([...w.crystals.values()].filter((ids) => ids.some((id) => w.atoms.get(id)?.lattice)).flat());
    const all = [...w.atoms.values()].filter((a) => !a.gone);
    const wpos = new Map(all.map((a) => [a.id, { x: a.x, y: a.y }]));
    const taken: Vec[] = [];
    for (const ids of allComponents(w)) {
      const first = w.atoms.get(ids[0])!;
      if (first.crowd || first.gone || ids.some((id) => w.atoms.get(id)!.lattice || (solid.has(id) && !metalPiece.has(id)))) continue;
      const mine = ids.map((id) => w.atoms.get(id)!);
      const q = mine.reduce((sum, a) => sum + formalCharge(w, a), 0);
      const inIon = new Set(ids);
      // Half the width and height of what is written, and how far a point is from that box.
      const hw = Math.abs(q) > 1 ? 11.5 : 6;
      const hh = Math.abs(q) > 1 ? 7 : 6;
      const gapTo = (p: Vec, s: Vec) => Math.hypot(Math.max(0, Math.abs(p.x - s.x) - hw), Math.max(0, Math.abs(p.y - s.y) - hh));
      const links = [...w.bonds.values()].filter((b) => b.order > 0 && inIon.has(b.a) && inIon.has(b.b)).map((b) => ({ a: w.atoms.get(b.a)!, b: w.atoms.get(b.b)!, wide: b.order >= 2 ? 13 : 7 }));
      const share = new Map(mine.map((a) => [a.id, chargeOn(w, a, 'firm') * Math.sign(q || 1)]));
      const top = Math.max(...share.values());
      const partners = pulls.filter((x) => inIon.has(x.a) !== inIon.has(x.b)).map((x) => w.atoms.get(inIon.has(x.a) ? x.b : x.a)).filter((x): x is Atom => !!x);
      const tips: Vec[] = [];
      for (const a of mine) for (const d of stableDomains(w, a.id, wpos)) tips.push(add(a, fromAngle(d.angle, element(a.el).r + 6)));
      let best: { p: Vec; a: Atom; cost: number } | null = null;
      const had = stood.find((x) => x.q === q && q !== 0 && inIon.has(x.anchor))?.anchor;
      for (const a of mine) {
        const was = stood.find((x) => x.anchor === a.id && x.q === q && q !== 0);
        const first = was ? Math.atan2(was.off.y, was.off.x) + turnOf(past!, a.id, wpos) : -Math.PI / 4;
        for (let k = 0; k < 24; k++) {
          const ang = -Math.PI / 4 + (((k % 2 ? 1 : -1) * Math.ceil(k / 2)) * Math.PI) / 12;
          for (const gap of [9, 12, 15, 19, 24, 31]) {
            const p = add(a, fromAngle(ang, element(a.el).r + gap));
            // Up and to the right, close by, at the atom that carries the charge: as far as nothing is in the way.
            let cost = 0.35 * (gap - 9) + (was ? 6 : 3.2) * angDist(ang, first) + 9 * (top - share.get(a.id)!) + (had && had !== a.id ? 4 : 0);
            // Not in a pocket between the ion's own atoms, even one it fits into: the sign belongs to the outside.
            let round = 0;
            for (const b of mine) round += Math.max(0, 1 - (dist(p, b) - element(b.el).r) / 26);
            cost += 9 * Math.max(0, round - 1.2);
            for (const b of all) {
              const d = gapTo(p, b) - element(b.el).r;
              const room = b.crowd ? 1.5 : inIon.has(b.id) ? 2.5 : 18;
              if (d < room) cost += (room - d) * (b.crowd ? 2.5 : inIon.has(b.id) ? 7 : 2);
            }
            for (const s of tips) cost += Math.max(0, 8.5 - gapTo(p, s)) * 5;
            for (const l of links) for (const u of [0.3, 0.5, 0.7]) cost += Math.max(0, l.wide + 2 - gapTo(p, lerpV(l.a, l.b, u))) * 4;
            for (const s of taken) cost += Math.max(0, 30 - dist(p, s)) * 2;
            // What it is about to be drawn to will be on that side.
            for (const o of partners) cost += 26 * Math.max(0, 1 - angDist(ang, Math.atan2(o.y - a.y, o.x - a.x)) / 1.4);
            // (And the lines of the pull run between the two.)
            if (this.tl?.follow) for (const o of partners) for (const u of [0.3, 0.5, 0.7]) cost += Math.max(0, 9 - gapTo(p, lerpV(a, o, u))) * 4;
            if (!best || cost < best.cost - 1e-6) best = { p, a, cost };
          }
        }
      }
      if (q !== 0) taken.push(best!.p);
      list.push({ key: [...ids].sort().join(' '), ids, q, anchor: best!.a.id, off: sub(best!.p, best!.a) });
    }
    this.signCache.set(w, list);
    return list;
  }

  /** Lone pairs (two dots) and unpaired electrons (one dot) around an atom. */
  /**
   * Where the charge of each ion of a world is written: beside the ion, up and to the right if
   * that is clear, else the nearest direction that is clear of atoms and of the ion's own lone
   * pairs. Decided once from the world's own coordinates and kept as an offset from one atom, so
   * that it turns with the ion and never hops. Every molecule and lone atom gets a place (its
   * charge may be zero now and not later); ions inside a solid get none: there the light says it.
   */
  private labelCache = new WeakMap<World, IonLabel[]>();
  private ionLabels(w: World): IonLabel[] {
    let list = this.labelCache.get(w);
    if (list) return list;
    list = [];
    const solid = new Set([...w.crystals.values()].flat());
    const metalPiece = new Set([...w.crystals.values()].filter((ids) => ids.some((id) => w.atoms.get(id)?.lattice)).flat());
    const all = [...w.atoms.values()].filter((a) => !a.crowd && !a.gone);
    const wpos = new Map(all.map((a) => [a.id, { x: a.x, y: a.y }]));
    for (const ids of allComponents(w)) {
      const first = w.atoms.get(ids[0])!;
      // Not atoms of a piece of metal, nor ions of an ionic solid. An ion resting against a piece of metal keeps its sign.
      if (first.crowd || first.gone || ids.some((id) => w.atoms.get(id)!.lattice || (solid.has(id) && !metalPiece.has(id)))) continue;
      const mine = ids.map((id) => w.atoms.get(id)!);
      const q = mine.reduce((sum, a) => sum + formalCharge(w, a), 0);
      const c = { x: mine.reduce((sum, a) => sum + a.x, 0) / mine.length, y: mine.reduce((sum, a) => sum + a.y, 0) / mine.length };
      // The tips of the ion's lone pairs, to keep clear of.
      const tips: Vec[] = [];
      for (const a of mine) for (const d of stableDomains(w, a.id, wpos)) tips.push(add(a, fromAngle(d.angle, element(a.el).r + 9)));
      const inIon = new Set(ids);
      let best: Vec | null = null;
      let bestClear = -Infinity;
      // The water held round the ion is in the way too: the sign goes outside it.
      const shell: Atom[] = [];
      for (const id of ids) for (const sh of w.attached.get(id) ?? []) if (w.atoms.has(sh)) for (const x of component(w, sh)) shell.push(w.atoms.get(x)!);
      for (let k = 0; k < 96 && !(best && bestClear === Infinity); k++) {
        const ang = -Math.PI / 4 + (((k % 16) % 2 ? 1 : -1) * Math.ceil((k % 16) / 2) * Math.PI) / 8;
        const u = fromAngle(ang);
        let reach = 0;
        for (const a of mine) reach = Math.max(reach, (a.x - c.x) * u.x + (a.y - c.y) * u.y + element(a.el).r);
        const p = add(c, scale(u, reach + 13 + 22 * Math.floor(k / 16)));
        let clear = Infinity;
        for (const a of shell) clear = Math.min(clear, dist(p, a) - element(a.el).r - 13);
        // Well away from other molecules: a sign between two ions would belong to neither.
        for (const a of all) clear = Math.min(clear, dist(p, a) - element(a.el).r - (inIon.has(a.id) ? 9 : 36));
        for (const t of tips) clear = Math.min(clear, dist(p, t) - 11);
        if (clear >= 0) {
          best = p;
          bestClear = Infinity;
          break;
        }
        if (clear > bestClear) {
          bestClear = clear;
          best = p;
        }
      }
      // Kept relative to the atom nearest the label.
      const anchor = mine.reduce((b, a) => (dist(a, best!) < dist(b, best!) ? a : b), mine[0]);
      list.push({ key: [...ids].sort().join(' '), ids, q, anchor: anchor.id, off: sub(best!, anchor) });
    }
    this.labelCache.set(w, list);
    return list;
  }

  /** Names the gradients of this view apart from those of another view on the same page. */
  private uid = `v${++viewCount}`;

  /** Directions from an atom of a solid to the atoms packed against it (a charge badge keeps clear of them). */
  private touchCache = new WeakMap<World, Map<string, number[]>>();
  private touching(w: World, id: string): number[] {
    let m = this.touchCache.get(w);
    if (!m) {
      m = new Map();
      for (const ids of w.crystals.values()) {
        for (const x of ids) {
          const a = w.atoms.get(x);
          if (!a) continue;
          const out: number[] = [];
          for (const y of ids) {
            const b = w.atoms.get(y);
            if (!b || y === x) continue;
            if (Math.hypot(b.x - a.x, b.y - a.y) < element(a.el).r + element(b.el).r + 12) out.push(Math.atan2(b.y - a.y, b.x - a.x));
          }
          m.set(x, out);
        }
      }
      this.touchCache.set(w, m);
    }
    return m.get(id) ?? [];
  }

  private domainDots(w: World, a: Atom, p: Vec, pos: Map<string, Vec>, op: number, given?: { angle: number; single: boolean }[]): string[] {
    if (a.lp + a.rad <= 0 || op <= 0.01) return [];
    const out: string[] = [];
    const r = element(a.el).r + 5.5;
    // Directions come from the world's stored coordinates and turn with the molecule; taken from
    // the positions of the moment they would flip between near-equal choices as the atoms jiggle.
    const doms = given ?? (w.atoms.has(a.id) ? stableDomains(w, a.id, pos, a) : electronDomains(p, [], a.lp, a.rad, a.face, a.skip ?? 0));
    for (const d of doms) {
      const c = add(p, fromAngle(d.angle, r));
      if (d.single) {
        out.push(dot(c, 'lp single', op, a.id));
        continue;
      }
      const n = fromAngle(d.angle + Math.PI / 2, 3.3);
      out.push(dot(add(c, n), 'lp', op, a.id), dot(sub(c, n), 'lp', op, a.id));
    }
    return out;
  }

  /**
   * Bonds at this moment. Outside the change window they are drawn as they are (with the bonds
   * about to break marked during the cue). Inside it, bonds that stay slide into their new
   * spacing, and a bond that is made or broken grows or shrinks while it happens: carried by
   * moving electrons (drawElectrons draws those), or, in a net reaction, from both atoms at once.
   */
  private drawBonds(
    step: StepAnim | undefined,
    t: number,
    win: Win,
    bonds: { a: string; b: string; order: number; dative?: string }[],
    pos: Map<string, Vec>,
    atoms: Atom[],
    isCrowd: (a: Atom) => boolean,
    opacity: (id: string) => number,
  ): string[] {
    const out: string[] = [];
    const byId = new Map(atoms.map((a) => [a.id, a]));
    const look = (id: string, op: number) => op * (byId.get(id) && isCrowd(byId.get(id)!) ? 0.55 : 1);
    const seg = (p0: Vec, p1: Vec, cls: string, op: number) =>
      op > 0.01 ? out.push(`<line class="${cls}" x1="${f1(p0.x)}" y1="${f1(p0.y)}" x2="${f1(p1.x)}" y2="${f1(p1.y)}" opacity="${f1(op)}"/>`) : 0;
    const crowdCls = (id: string) => (byId.get(id) && isCrowd(byId.get(id)!) ? ' crowd' : '');
    /** A whole bond: one line per electron pair, dashed for a lone electron; plus the coordinate-bond mark. */
    const whole = (b: { a: string; b: string; order: number; dative?: string }, op: number, skipSlot = -1) => {
      const pa = pos.get(b.a);
      const pb = pos.get(b.b);
      if (!pa || !pb) return;
      const n = perp(norm(sub(pb, pa)));
      const lines = lineCount(b.order);
      slotsOf(lines).forEach((o, i) => {
        if (i === skipSlot) return;
        const half = isHalf(b.order) && i === lines - 1;
        seg(add(pa, scale(n, o)), add(pb, scale(n, o)), `bond${crowdCls(b.a)}${half ? ' half' : ''}`, op);
      });
      if (b.dative) {
        const from = b.dative === b.a ? pa : pb;
        const to = b.dative === b.a ? pb : pa;
        const u = norm(sub(to, from));
        const tip = add(from, scale(sub(to, from), 0.62));
        const base = sub(tip, scale(u, 8));
        const pn = perp(u);
        out.push(
          `<polygon class="dative" points="${f1(tip.x)},${f1(tip.y)} ${f1(base.x + pn.x * 4.5)},${f1(base.y + pn.y * 4.5)} ${f1(base.x - pn.x * 4.5)},${f1(base.y - pn.y * 4.5)}" opacity="${f1(op)}"/>`,
        );
      }
    };
    const opOf = (a: string, b: string) => look(a, Math.min(opacity(a), opacity(b)));

    // Collective mode: a bond made in a collision grows from both atoms, a broken one shrinks back to them.
    if (step && step.events.length) {
      const span = 0.35 / step.duration;
      const growing = new Map<string, number>();
      const shrinking: { a: string; b: string; q: number }[] = [];
      for (const e of step.events) {
        const q = (t - e.t) / span;
        if (q < 0) break;
        if (q >= 1) continue;
        if (e.order > 0) growing.set(keyOf(e.a, e.b), smooth(q));
        else shrinking.push({ a: e.a, b: e.b, q: smooth(q) });
      }
      for (const b of bonds) {
        const q = growing.get(keyOf(b.a, b.b));
        if (q === undefined) whole(b, opOf(b.a, b.b));
        else this.meet(b.a, b.b, q, 0, false, pos, (p0, p1) => seg(p0, p1, `bond${crowdCls(b.a)}`, opOf(b.a, b.b)));
      }
      for (const x of shrinking) {
        if (bonds.some((b) => keyOf(b.a, b.b) === keyOf(x.a, x.b))) continue;
        this.meet(x.a, x.b, 1 - x.q, 0, false, pos, (p0, p1) => seg(p0, p1, `bond${crowdCls(x.a)}`, opOf(x.a, x.b)));
      }
      return out;
    }

    const claims = step ? electronClaims(step) : { form: new Map<string, number>(), brk: new Map<string, number>() };
    const driven = step ? drivenPieces(step) : new Map<string, Piece[]>();
    if (!step || !win.during) {
      for (const b of bonds) whole(b, opOf(b.a, b.b));
      // Cue: a bond about to break is coloured as the electrons that will leave it (pink), or,
      // in a net reaction, in the colour of the things that change.
      if (step && win.pre && win.cue > 0) {
        for (const [k, bb] of step.before.bonds) {
          const ob = bb.order;
          const oa = step.after.bonds.get(k)?.order ?? 0;
          if (oa >= ob) continue;
          const pa = pos.get(bb.a);
          const pb = pos.get(bb.b);
          if (!pa || !pb) continue;
          const n = perp(norm(sub(pb, pa)));
          const nb = lineCount(ob);
          const stable = lineCount(Math.min(ob, oa));
          let carried = claims.brk.get(k) ?? 0;
          let units = ob - Math.min(ob, oa);
          let jE = 0;
          let jU = 0;
          while (units > 0.25) {
            const u = units >= 0.75 ? 1 : 0.5;
            const byElectrons = carried >= u - 1e-9;
            const slot = byElectrons ? slotsOf(nb)[nb - 1 - jE++] ?? 0 : slotsOf(nb)[stable + jU++] ?? 0;
            seg(add(pa, scale(n, slot)), add(pb, scale(n, slot)), byElectrons ? 'bond hot' : 'bond brk', win.cue * opOf(bb.a, bb.b));
            if (byElectrons) carried -= u;
            units -= u;
          }
        }
      }
      return out;
    }

    // Inside the change window.
    const keys = new Set([...step.before.bonds.keys(), ...step.after.bonds.keys()]);
    for (const k of keys) {
      const bb = step.before.bonds.get(k);
      const ba = step.after.bonds.get(k);
      const b = (ba ?? bb)!;
      const pa = pos.get(b.a);
      const pb = pos.get(b.b);
      if (!pa || !pb) continue;
      const op = opOf(b.a, b.b);
      // A molecule that arrives in this step brings its bonds with it.
      if (step.appear.has(b.a) || step.appear.has(b.b)) {
        if (ba && ba.order > 0) whole(ba, op);
        continue;
      }
      const ob = bb?.order ?? 0;
      const oa = ba?.order ?? 0;
      if (Math.abs(ob - oa) < 1e-9) {
        if (oa > 0) whole(ba!, op);
        continue;
      }
      const n = perp(norm(sub(pb, pa)));
      const nb = lineCount(ob);
      const na = lineCount(oa);
      const stable = Math.min(ob, oa);
      const ns = lineCount(stable);
      // Bonds that stay slide from their old spacing to their new one.
      for (let i = 0; i < ns; i++) {
        const o = lerp(slotsOf(nb)[i] ?? 0, slotsOf(na)[i] ?? 0, win.prog);
        const half = isHalf(stable) && i === ns - 1;
        seg(add(pa, scale(n, o)), add(pb, scale(n, o)), `bond${crowdCls(b.a)}${half ? ' half' : ''}`, op);
      }
      // A net reaction (no electrons drawn): the new bond grows from both atoms and meets in the middle;
      // the old bond splits in the middle and shrinks back into both atoms.
      let form = oa - stable - (claims.form.get(k) ?? 0);
      for (let j = 0; form > 0.25; j++) {
        const u = form >= 0.75 ? 1 : 0.5;
        const o = slotsOf(na)[ns + j] ?? 0;
        this.meet(b.a, b.b, win.prog, o, u < 1, pos, (p0, p1) => seg(p0, p1, `bond${u < 1 ? ' half' : ''}`, op));
        form -= u;
      }
      let brk = ob - stable - (claims.brk.get(k) ?? 0);
      for (let j = 0; brk > 0.25; j++) {
        const u = brk >= 0.75 ? 1 : 0.5;
        const o = slotsOf(nb)[ns + j] ?? 0;
        this.meet(b.a, b.b, 1 - win.prog, o, u < 1, pos, (p0, p1) => seg(p0, p1, `bond brk${u < 1 ? ' half' : ''}`, op));
        brk -= u;
      }
      // Bonds changed by moving electrons, in step with them: the bond they leave shrinks into the
      // atom they go to during the first half of their trip (it stays pink, the colour of the
      // leaving electrons); the bond they make grows out of the atom they come from and is
      // complete when they arrive.
      const pieces = driven.get(k) ?? [];
      let jf = 0;
      let jb = 0;
      for (const pc of pieces) {
        const from = pos.get(pc.at);
        const other = pos.get(pc.at === b.a ? b.b : b.a);
        if (!from || !other) continue;
        const m = lerpV(from, other, 0.5);
        if (pc.kind === 'form') {
          const o = slotsOf(na)[na - 1 - jf++] ?? 0;
          const q = smooth(clamp((win.prog - 0.4) / 0.6, 0, 1));
          const end = lerpV(from, pc.half ? m : other, q);
          // Pink while the electrons are still on their way (it is their bond), ordinary once they arrive.
          const ink = smooth(clamp((win.prog - 0.85) / 0.15, 0, 1));
          seg(add(from, scale(n, o)), add(end, scale(n, o)), `bond hot${pc.half ? ' half' : ''}`, op * (1 - ink));
          seg(add(from, scale(n, o)), add(end, scale(n, o)), `bond${pc.half ? ' half' : ''}`, op * ink);
        } else {
          const o = slotsOf(nb)[nb - 1 - jb++] ?? 0;
          const q = smooth(clamp(win.prog / 0.55, 0, 1));
          if (pc.at === '') {
            this.meet(b.a, b.b, 1 - q, o, pc.half, pos, (p0, p1) => seg(p0, p1, `bond hot${pc.half ? ' half' : ''}`, op));
            continue;
          }
          const start = lerpV(pc.half ? m : other, from, q);
          seg(add(from, scale(n, o)), add(start, scale(n, o)), `bond hot${pc.half ? ' half' : ''}`, op);
        }
      }
    }
    return out;
  }

  /** Two pieces of a bond line, each from one atom toward the middle, `q` of the way (1 = they meet). */
  private meet(a: string, b: string, q: number, o: number, _half: boolean, pos: Map<string, Vec>, draw: (p0: Vec, p1: Vec) => void): void {
    const pa = pos.get(a);
    const pb = pos.get(b);
    if (!pa || !pb || q <= 0.001) return;
    const n = scale(perp(norm(sub(pb, pa))), o);
    const m = lerpV(pa, pb, 0.5);
    draw(add(pa, n), add(lerpV(pa, m, q), n));
    draw(add(pb, n), add(lerpV(pb, m, q), n));
  }

  /** Where electrons that are about to leave an atom sit now (a lone pair or unpaired electron facing their way). */
  private electronSite(step: StepAnim, ar: ArrowAnim, pos: Map<string, Vec>, nth = 0): { c: Vec; ang: number; pairDots: boolean; one: Vec } | null {
    const S = ar.src;
    if (!S || S.kind === 'bond') return null;
    const atom = step.before.atoms.get(S.a);
    const p = pos.get(S.a);
    if (!atom || !p) return null;
    const doms = stableDomains(step.before, S.a, pos);
    const want = Math.atan2(ar.p0.y - atom.y, ar.p0.x - atom.x);
    const wantSingle = S.kind === 'e' || (S.kind === 'atom' && atom.rad > 0);
    let cands = doms.filter((d) => d.single === wantSingle);
    if (!cands.length) cands = doms;
    if (!cands.length) {
      const c = add(p, fromAngle(want, element(atom.el).r + 5.5));
      return { c, ang: want, pairDots: false, one: c };
    }
    const best = cands.reduce((b, d) => (angDist(d.angle, want) < angDist(b.angle, want) ? d : b), cands[0]);
    const c = add(p, fromAngle(best.angle, element(atom.el).r + 5.5));
    // One electron taken from a pair: the first one from one side, the next from the other.
    const one = best.single ? c : add(c, fromAngle(best.angle + Math.PI / 2, nth % 2 ? -3.3 : 3.3));
    return { c, ang: best.angle, pairDots: !best.single, one };
  }

  /**
   * Moving electrons. Before the change they turn pink where they sit. During it they travel along
   * the curve a textbook arrow takes, following the atoms as those move, and draw that arrow behind
   * them; on arrival the arrowhead closes it, at the moment the bonds they leave or make have
   * finished changing (drawBonds). The arrow then stays, fainter, until the step ends, so a paused
   * frame still says what happened.
   */
  private drawElectrons(step: StepAnim, win: Win, pos: Map<string, Vec>, freeOnly = false): { under: string[]; over: string[] } {
    const under: string[] = [];
    const out: string[] = [];
    const k = Math.min(eScale, 2);
    const off = Math.max(3.3, FLY_R * eScale * 1.1);
    const lane = 3 * k;

    const fromAtom = new Map<string, number>();
    for (const ar of step.arrows) {
      // In 'pairs' style the electrons that belong to atoms are drawn as pouches; only free ones (into a wire) are left.
      if (freeOnly && ((ar.src && ar.dst) || ar.free)) continue;
      const pair = ar.kind === 'pair';
      const S = ar.src;
      const nth = S && S.kind !== 'bond' ? fromAtom.get(S.a) ?? 0 : 0;
      if (S && S.kind !== 'bond') fromAtom.set(S.a, nth + 1);
      const site = this.electronSite(step, ar, pos, nth);

      // Cue: the electrons that are about to move turn pink where they are.
      if (win.pre) {
        if (win.cue <= 0) continue;
        if (site) {
          const n = fromAngle(site.ang + Math.PI / 2, 3.3);
          if (pair && site.pairDots) out.push(dot(add(site.c, n), 'e cue', win.cue), dot(sub(site.c, n), 'e cue', win.cue));
          else out.push(dot(site.one, 'e cue', win.cue));
        } else if (!S) out.push(dot(ar.p0, 'e cue', win.cue));
        continue;
      }
      if (!win.during && !win.post) continue;

      // The arrow's curve. The atoms hold still while the electrons travel, so it is drawn where
      // they are; it starts exactly at the electrons that were marked.
      const p0 = site ? (pair ? site.c : site.one) : ar.p0;
      const p1 = ar.p1;
      const c = ar.c;
      const u = win.during ? win.prog : 1;
      if (win.post && win.settle >= 1) continue;

      // The arrow drawn so far: two lines for a pair, one for a single electron, with the head
      // added when the electrons arrive.
      const tan1 = qbezTangent(p0, c, p1, 1);
      const head = 12 * k;
      const end = u >= 0.985 ? 1 : u;
      const reach = Math.max(0.02, end - (end >= 1 ? head / Math.max(30, dist(p0, p1) * 1.15) : 0));
      const lanes = pair ? [lane, -lane] : [0];
      const pts = (o: number) => {
        const q: string[] = [];
        const nSeg = Math.max(2, Math.round(18 * reach));
        for (let i = 0; i <= nSeg; i++) {
          const v = (reach * i) / nSeg;
          const at = add(qbez(p0, c, p1, v), scale(perp(qbezTangent(p0, c, p1, v)), o));
          q.push(`${f1(at.x)},${f1(at.y)}`);
        }
        return q.join(' ');
      };
      // While the new bonds pull the atoms into place, the arrow fades: what it said is now the structure.
      const fade = win.post ? 0.85 * (1 - win.settle) : 0.85;
      let g = `<g class="arrow ${pair ? 'pair' : 'hook'}" opacity="${f1(fade)}">`;
      for (const o of lanes) g += `<polyline points="${pts(o)}" style="stroke-width:${f1(2.2 * k)}px"/>`;
      if (end >= 1) {
        const tip = p1;
        const nn = perp(tan1);
        const base = sub(tip, scale(tan1, head));
        const w = 7.5 * k;
        g += pair
          ? `<polygon points="${f1(tip.x)},${f1(tip.y)} ${f1(base.x + nn.x * w)},${f1(base.y + nn.y * w)} ${f1(base.x - nn.x * w)},${f1(base.y - nn.y * w)}"/>`
          : `<polygon points="${f1(tip.x)},${f1(tip.y)} ${f1(base.x + nn.x * w)},${f1(base.y + nn.y * w)} ${f1(base.x)},${f1(base.y)}"/>`;
      }
      // Over the atoms, as in a textbook, so that a short arrow inside a molecule stays visible.
      out.push(g + '</g>');

      // The electrons at the front of the arrow; they melt into their new place as they arrive.
      if (win.during) {
        const at = qbez(p0, c, p1, u);
        const nn = perp(qbezTangent(p0, c, p1, u));
        const op = 1 - smooth(clamp((u - 0.9) / 0.1, 0, 1));
        if (op > 0.01) {
          if (pair) out.push(dot(add(at, scale(nn, off)), 'e fly', op), dot(sub(at, scale(nn, off)), 'e fly', op));
          else out.push(dot(at, 'e fly', op));
        }
      }
    }
    return { under, over: out };
  }

  /**
   * Energy a reaction gives out goes into the motion of what is around it: once the new bonds are
   * made (after w1), the molecules round the place where it happened shake harder, nearest first,
   * the shaking spreading outward and dying down. Extra amplitude at point p.
   */
  private kick(p: Vec, step: StepAnim | undefined, t: number, w1: number, pos: Map<string, Vec>): number {
    const en = step?.energy;
    if (!step || !en || en.to >= en.from || t <= w1) return 0;
    const ends: Vec[] = [];
    for (const ar of step.arrows) for (const id of [ar.src?.a, ar.dst?.a]) if (id && pos.has(id)) ends.push(pos.get(id)!);
    for (const sh of step.shifts ?? []) for (const id of [sh.src.a, sh.dst.a]) if (pos.has(id)) ends.push(pos.get(id)!);
    if (!ends.length) return 0;
    const site = centroid(ends);
    const u = (t - w1) / Math.max(1e-6, 1 - w1);
    const front = 40 + 520 * u;
    const d = dist(p, site);
    if (d > front) return 0;
    // Strongest just behind the front, fading with distance from the site and with time.
    const strength = clamp(Math.abs(en.from - en.to) / 60, 0.6, 2.2);
    return 4.2 * strength * Math.exp(-d / 260) * (1 - 0.75 * u) * clamp((front - d) / 60, 0, 1);
  }

  private tempAt(p: Vec, step: StepAnim | undefined, t: number): number {
    const tl = this.tl!;
    const w0 = step ? step.before : tl.initial;
    const w1 = step ? step.after : tl.initial;
    for (const r of Object.values(tl.stage.regions)) {
      if (!inRegion(r, p)) continue;
      const a = w0.temp[r.name];
      const b = w1.temp[r.name];
      if (a === undefined && b === undefined) continue;
      return lerp(a ?? 1, b ?? 1, smooth(t));
    }
    return 1;
  }

  /**
   * Hydrogen bonds and ion–water attractions. Which pairs are attracted is decided from the
   * positions without thermal motion (base), so lines change only when molecules really move.
   * Each H holds at most one hydrogen bond and only when it points at the acceptor; an O or N
   * accepts at most one per lone pair.
   */
  private attractions(atoms: Atom[], pos: Map<string, Vec>, base: Map<string, Vec>, w: World, topo: World): string {
    const nbs = new Map<string, string[]>();
    for (const b of topo.bonds.values()) {
      if (b.order <= 0) continue;
      if (!nbs.has(b.a)) nbs.set(b.a, []);
      if (!nbs.has(b.b)) nbs.set(b.b, []);
      nbs.get(b.a)!.push(b.b);
      nbs.get(b.b)!.push(b.a);
    }
    const owner = new Map<string, string>();
    const seen = new Set<string>();
    for (const a of atoms) {
      if (seen.has(a.id)) continue;
      const stack = [a.id];
      seen.add(a.id);
      while (stack.length) {
        const c = stack.pop()!;
        owner.set(c, a.id);
        for (const n of nbs.get(c) ?? []) if (!seen.has(n)) (seen.add(n), stack.push(n));
      }
    }
    const byId = new Map(atoms.map((a) => [a.id, a]));
    const charge = (a: Atom) => {
      const ww = w.atoms.has(a.id) ? w : topo;
      return ww.atoms.has(a.id) ? formalCharge(ww, ww.atoms.get(a.id)!) : 0;
    };
    const polar = ['O', 'N', 'F'];
    const donors: { h: Atom; d: Atom }[] = [];
    const cations: Atom[] = [];
    const acceptors: Atom[] = [];
    for (const a of atoms) {
      const ns = nbs.get(a.id) ?? [];
      if (a.el === 'H' && ns.length === 1 && polar.includes(byId.get(ns[0])?.el ?? '')) donors.push({ h: a, d: byId.get(ns[0])! });
      else if (ns.length === 0 && charge(a) > 0) cations.push(a);
      if ((polar.includes(a.el) && a.lp > 0) || (ns.length === 0 && charge(a) < 0)) acceptors.push(a);
    }
    const capacity = new Map(acceptors.map((a) => [a.id, Math.max(1, a.lp)]));
    const pairs: { p: Atom; m: Atom; d: number }[] = [];
    const reach = bondLength('O', 'H') * 1.95;
    for (const { h, d } of donors) {
      const ph = base.get(h.id)!;
      const along = norm(sub(ph, base.get(d.id)!));
      let best: { m: Atom; d: number } | null = null;
      for (const m of acceptors) {
        if (owner.get(m.id) === owner.get(h.id)) continue;
        const pm = base.get(m.id)!;
        const dd = dist(ph, pm);
        if (dd > reach || dd < 4) continue;
        const u = norm(sub(pm, ph));
        if (along.x * u.x + along.y * u.y < Math.cos((40 * Math.PI) / 180)) continue;
        if (!best || dd < best.d) best = { m, d: dd };
      }
      if (best) pairs.push({ p: h, m: best.m, d: best.d });
    }
    for (const c of cations) {
      const pc = base.get(c.id)!;
      for (const m of acceptors) {
        if (owner.get(m.id) === owner.get(c.id)) continue;
        const dd = dist(pc, base.get(m.id)!);
        if (dd <= element(c.el).r + element(m.el).r + 26) pairs.push({ p: c, m, d: dd - 1000 });
      }
    }
    // Closest pairs first; an acceptor takes no more partners than it has lone pairs (ions excepted).
    pairs.sort((x, y) => x.d - y.d);
    let s = '';
    for (const { p, m } of pairs) {
      const isIon = p.el !== 'H' || (nbs.get(m.id) ?? []).length === 0;
      if (!isIon) {
        const left = capacity.get(m.id) ?? 0;
        if (left <= 0) continue;
        capacity.set(m.id, left - 1);
      }
      const pp = pos.get(p.id)!;
      const pm = pos.get(m.id)!;
      const u = norm(sub(pm, pp));
      const a0 = add(pp, scale(u, element(p.el).r + 1));
      const a1 = sub(pm, scale(u, element(m.el).r + 1));
      s += `<line class="attract" x1="${f1(a0.x)}" y1="${f1(a0.y)}" x2="${f1(a1.x)}" y2="${f1(a1.y)}"/>`;
    }
    return s;
  }

  private notePoint(
    tg: NoteTarget,
    pos: Map<string, Vec>,
    bonds: { a: string; b: string; order: number }[],
    atoms: Atom[],
  ): Vec | null {
    switch (tg.kind) {
      case 'atom':
        return pos.get(tg.id) ?? null;
      case 'bond': {
        const a = pos.get(tg.a);
        const b = pos.get(tg.b);
        return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
      }
      case 'lp': {
        const p = pos.get(tg.id);
        const at = atoms.find((x) => x.id === tg.id);
        if (!p || !at) return null;
        const dirs = bonds
          .filter((b) => b.a === tg.id || b.b === tg.id)
          .map((b) => {
            const q = pos.get(b.a === tg.id ? b.b : b.a)!;
            return Math.atan2(q.y - p.y, q.x - p.x);
          });
        const doms = electronDomains(p, dirs, at.lp, at.rad, at.face, at.skip ?? 0);
        const pairs = doms.filter((d) => !d.single).map((d) => d.angle);
        const angs = pairs.length ? pairs : doms.length ? doms.map((d) => d.angle) : lonePairAngles(p, dirs, 1);
        const up = -Math.PI / 2;
        // Two lone pairs often sit symmetrically about "up"; round the score so floating-point noise
        // from thermal motion cannot flip the choice between them from frame to frame.
        const score = (a: number) => Math.round(Math.abs(Math.sin((a - up) / 2)) * 1e4);
        const best = [...angs].sort((p2, q2) => score(p2) - score(q2) || Math.cos(q2) - Math.cos(p2))[0];
        return add(p, fromAngle(best, element(at.el).r + 6));
      }
      case 'group': {
        const ps = tg.ids.map((i) => pos.get(i)).filter(Boolean) as Vec[];
        return ps.length ? centroid(ps) : null;
      }
      case 'point':
        return tg.p;
    }
  }
}

/** The molecules, ions and loose atoms of a world, each as one body ('clear'). */
interface Whole {
  ids: string[];
  key: string;
  hash: number;
  /** Part of a crystal or a piece of metal: held in place, it does not turn. */
  fixed: boolean;
}
const wholeCache = new WeakMap<World, Whole[]>();
function wholes(w: World): Whole[] {
  let list = wholeCache.get(w);
  if (list) return list;
  const packed = new Set([...w.crystals.values()].flat());
  list = allComponents(w).map((ids) => {
    const sorted = [...ids].sort();
    return { ids, key: sorted.join(' '), hash: hashString(sorted[0]), fixed: ids.some((id) => packed.has(id) || !!w.atoms.get(id)?.lattice) };
  });
  wholeCache.set(w, list);
  return list;
}

/**
 * The moment of a step at which its molecules become other molecules, and which bodies (Whole.key)
 * are only in one of the two worlds. A step that changes no bonds has no such moment (`at` past its end).
 */
interface Turnover {
  at: number;
  changed: Set<string>;
}
const turnoverCache = new WeakMap<StepAnim, Turnover>();
function turnover(step: StepAnim, evented: boolean, w0: number, w1: number): Turnover {
  let v = turnoverCache.get(step);
  if (v) return v;
  const A = new Set(wholes(step.before).map((c) => c.key));
  const Z = new Set(wholes(step.after).map((c) => c.key));
  const changed = new Set([...A].filter((k) => !Z.has(k)).concat([...Z].filter((k) => !A.has(k))));
  v = { at: !changed.size ? 2 : step.stages ? step.stages.at(-1)!.from : evented ? 0.5 : step.strike ?? (w0 + w1) / 2, changed };
  turnoverCache.set(step, v);
  return v;
}

/** The molecules a step is about: whole molecules of the atoms it changes or moves on purpose. */
function stepActors(step: StepAnim): Set<string> {
  const out = new Set<string>();
  for (const w of [step.before, step.after]) {
    for (const id of step.focus) {
      if (!w.atoms.has(id)) continue;
      for (const x of component(w, id)) out.add(x);
    }
  }
  for (const n of step.notes) {
    const tg = n.target;
    const ids = tg.kind === 'atom' || tg.kind === 'lp' ? [tg.id] : tg.kind === 'bond' ? [tg.a, tg.b] : tg.kind === 'group' ? tg.ids : [];
    for (const id of ids) if (step.after.atoms.has(id)) for (const x of component(step.after, id)) out.add(x);
  }
  // Water molecules around an ion belong to it.
  for (const w of [step.before, step.after]) {
    for (const [anchor, shell] of w.attached) {
      if (!out.has(anchor)) continue;
      for (const id of shell) if (w.atoms.has(id)) for (const x of component(w, id)) out.add(x);
    }
  }
  return out;
}

/** (CompileOptions.solo) How much is left to be seen of what has no part in a reaction while it happens. */
const AWAY = 0.24;
/** The atoms whose electrons change place in a step. */
const reactingIn = new WeakMap<StepAnim, Set<string>>();
function reacting(step: StepAnim): Set<string> {
  let out = reactingIn.get(step);
  if (!out) {
    out = new Set();
    for (const m of [...step.arrows, ...(step.shifts ?? [])]) for (const id of m.src && m.dst ? [m.src.a, m.src.b, m.dst.a, m.dst.b] : []) if (id) out.add(id);
    reactingIn.set(step, out);
  }
  return out;
}
/** How much the eye is to be on the reaction alone (0..1): from a little before the first pair sets off to a little after the last has come. */
function watching(step: StepAnim, t: number): number {
  if (!step.slow?.length || step.events.length || !reacting(step).size) return 0;
  const [from, to] = [step.slow[0].from, step.slow.at(-1)!.to];
  return t < from ? smooth(clamp(1 - ((from - t) * step.duration) / 0.5, 0, 1)) : t <= to ? 1 : smooth(clamp(1 - ((t - to) * step.duration) / 0.6, 0, 1));
}

/** The parts of the change window the drawing needs. */
interface Win {
  pre: boolean;
  during: boolean;
  /** After the change, still inside the step. */
  post: boolean;
  /** How far the atoms have settled after the change (0..1): the arrow fades meanwhile. */
  settle: number;
  prog: number;
  cue: number;
  /** Progress through the change window before easing (0..1). */
  frac: number;
}

/** Number of lines a bond of this order is drawn with (a lone electron counts as a dashed line). */
function lineCount(o: number): number {
  const w = Math.floor(o + 1e-9);
  return w + (o - w > 0.25 ? 1 : 0);
}

function isHalf(o: number): boolean {
  return o - Math.floor(o + 1e-9) > 0.25;
}

/** Sideways offsets of the lines of a bond drawn with n lines. */
function slotsOf(n: number): number[] {
  return n <= 1 ? [0] : n === 2 ? [-3.6, 3.6] : [-5.5, 0, 5.5];
}

/** Turning from angle a to angle b the short way round. */
function angDelta(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** An angle within half a turn either way. */
const half = (x: number): number => Math.atan2(Math.sin(x), Math.cos(x));

function angDist(a: number, b: number): number {
  return Math.abs(angDelta(a, b));
}

/** A piece of bond that moving electrons make (grows out of `at`) or leave (shrinks into `at`; '' = into both atoms). */
interface Piece {
  kind: 'form' | 'brk';
  at: string;
  half: boolean;
}

function drivenPieces(step: StepAnim): Map<string, Piece[]> {
  const out = new Map<string, Piece[]>();
  const add1 = (k: string, p: Piece) => out.set(k, [...(out.get(k) ?? []), p]);
  for (const ar of step.arrows) {
    const S = ar.src;
    const D = ar.dst;
    if (!S || !D) continue;
    const half = ar.kind !== 'pair';
    const shared = S.kind === 'bond' && D.kind === 'bond' ? [S.a, S.b].find((x) => x === D.a || x === D.b) : undefined;
    if (D.kind === 'bond' && D.b) {
      const at = S.kind !== 'bond' ? S.a : shared;
      if (at) add1(keyOf(D.a, D.b), { kind: 'form', at, half });
    }
    if (S.kind === 'bond' && S.b) {
      const at = D.kind === 'atom' && (D.a === S.a || D.a === S.b) ? D.a : shared ?? '';
      add1(keyOf(S.a, S.b), { kind: 'brk', at, half });
    }
  }
  return out;
}

/** How many electron pairs moving electrons bring into each bond, and take out of each bond. */
function electronClaims(step: StepAnim): { form: Map<string, number>; brk: Map<string, number> } {
  const form = new Map<string, number>();
  const brk = new Map<string, number>();
  for (const ar of step.arrows) {
    if (!ar.src || !ar.dst) continue;
    const u = ar.kind === 'pair' ? 1 : 0.5;
    if (ar.dst.kind === 'bond' && ar.dst.b) {
      const k = keyOf(ar.dst.a, ar.dst.b);
      form.set(k, (form.get(k) ?? 0) + u);
    }
    if (ar.src.kind === 'bond' && ar.src.b) {
      const k = keyOf(ar.src.a, ar.src.b);
      brk.set(k, (brk.get(k) ?? 0) + u);
    }
  }
  return { form, brk };
}

function keyOf(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Lithium in each electrode and in the SEI film, with the share that can still carry charge. */
function batteryCount(tl: Timeline, w: World): string {
  const count = (world: World, region: string) => world.sites.filter((x) => x.region === region && x.occupant).length;
  const sei = (world: World) => [...world.atoms.values()].filter((a) => a.sei && a.el === 'Li').length;
  const total = (world: World) => count(world, 'anode') + count(world, 'cathode') + sei(world);
  const all = total(tl.initial) || total(w);
  const usable = count(w, 'anode') + count(w, 'cathode');
  const text = `흑연 속 리튬 ${count(w, 'anode')} · 산화물 속 리튬 ${count(w, 'cathode')} · SEI에 갇힌 리튬 ${sei(w)}`;
  const cx = tl.stage.width / 2;
  const y = tl.stage.height - 26;
  let s = `<g class="bat-count">`;
  s += `<rect x="${f1(cx - 330)}" y="${f1(y - 22)}" width="660" height="34" rx="17"/>`;
  s += `<text x="${f1(cx - 310)}" y="${f1(y)}">${esc(text)}</text>`;
  s += `<text class="cap" x="${f1(cx + 310)}" y="${f1(y)}" text-anchor="end">쓸 수 있는 리튬 ${usable}/${all}</text>`;
  return s + '</g>';
}

/** Energy over the whole scene: one stretch per step, drawn up to the current moment. */
/** When the reaction of a step happens (step time), if it has one. */
function reactionMoment(st: StepAnim): number | null {
  return st.strike ?? (st.phase ? st.phase.b1 : null);
}

/**
 * The heat of the reaction of a step, shown where and when the reaction happens. `s`: how
 * strongly (0..1), from the heat per mole: almost in proportion for small heats, levelling off
 * for large ones, so that a few kJ hardly show and a hundred are plain to see.
 */
interface Heat {
  dH: number;
  s: number;
  at: number;
  /** Each instant at which a part of the heat comes (one, or one for every electron that leaps). */
  ats: number[];
  /** The atoms of the molecules that react. */
  ids: string[];
  /** Middle of those molecules at the moment of the reaction, and the radius of a ring round them. */
  site: Vec;
  r0: number;
}
const heatCache = new WeakMap<StepAnim, Heat | null>();
/** Heat (kJ/mol) at which the effect is at 63% of its full strength. */
const HEAT_SCALE = 150;
/** Seconds the ring lasts. */
const HEAT_LIFE = 0.75;

export function heatOf(step: StepAnim): Heat | null {
  const got = heatCache.get(step);
  if (got !== undefined) return got;
  let h: Heat | null = null;
  const at = reactionMoment(step);
  const dH = step.heat ?? (step.energy ? step.energy.to - step.energy.from : 0);
  const ats = step.strikes?.length ? step.strikes : at !== null ? [at] : [];
  const s = 1 - Math.exp(-Math.abs(dH) / Math.max(1, ats.length) / HEAT_SCALE);
  if (at !== null && s >= 0.02) {
    const ends = new Set<string>();
    for (const ar of step.arrows) for (const id of [ar.src?.a, ar.src?.b, ar.dst?.a, ar.dst?.b]) if (id) ends.add(id);
    for (const sh of step.shifts ?? []) for (const id of [sh.src.a, sh.src.b, sh.dst.a, sh.dst.b]) if (id) ends.add(id);
    if (!ends.size) for (const pl of step.pulls ?? []) ends.add(pl.a).add(pl.b);
    const ids = new Set<string>();
    for (const id of ends) for (const w of [step.before, step.after]) if (w.atoms.has(id)) for (const x of component(w, id)) ids.add(x);
    const spots = [...ids].filter((id) => step.after.atoms.has(id)).map((id) => {
      const tr = step.tracks.get(id);
      return { p: tr ? trackAt(tr, at) : (step.after.atoms.get(id) as Vec), r: element(step.after.atoms.get(id)!.el).r };
    });
    if (spots.length) {
      const site = centroid(spots.map((x) => x.p));
      h = { dH, s, at: ats[0], ats, ids: [...ids], site, r0: Math.max(...spots.map((x) => dist(x.p, site) + x.r)) + 14 };
    }
  }
  heatCache.set(step, h);
  return h;
}

/** The latest of the heat's instants that has come by `t` (the first, before any has). */
function lastAt(h: Heat, t: number): number {
  let at = h.ats[0];
  for (const a of h.ats) if (a <= t) at = a;
  return at;
}

/** Radius of the ring `dt` seconds after the reaction: outward for heat given off, inward for heat taken in. */
function heatRing(h: Heat, dt: number): number {
  if (h.dH < 0) return h.r0 + (60 + 200 * h.s) * (1 - Math.exp(-dt / 0.24));
  return h.r0 * (1 - 0.66 * Math.pow(clamp(dt / HEAT_LIFE, 0, 1), 1.7));
}

/**
 * Heat given off goes into the motion of what is around: as the ring passes, the molecules there
 * shake harder, and it dies down. Extra amplitude at p.
 */
function shaking(h: Heat, p: Vec, step: StepAnim, t: number): number {
  const dt = (t - lastAt(h, t)) * step.duration;
  if (h.dH >= 0 || dt <= 0) return 0;
  const d = dist(p, h.site);
  const front = heatRing(h, dt);
  if (d > front) return 0;
  return (2 + 7 * h.s) * Math.exp(-d / 240) * clamp((front - d) / 40, 0, 1) * Math.exp(-dt / 0.9);
}

/** Heat taken in comes out of the motion of what is around: inside the ring the molecules go still for a while. */
function stillness(h: Heat, p: Vec, step: StepAnim, t: number): number {
  const dt = (t - lastAt(h, t)) * step.duration;
  if (h.dH <= 0 || dt <= 0) return 1;
  const d = dist(p, h.site);
  return 1 - Math.min(0.9, 1.6 * h.s) * Math.exp(-d / (h.r0 * 1.5)) * clamp(dt / 0.15, 0, 1) * Math.exp(-dt / 1.4);
}

/**
 * Heat given off: the reacting molecules go white for an instant and a thin ring round them
 * spreads and fades. Heat taken in: they go a cold blue for an instant and a ring of the same
 * size closes in on them and fades. `u`: stage units per 1/1000 of the width of the view.
 */
function drawHeat(step: StepAnim, t: number, pos: Map<string, Vec>, u: number): string {
  const h = heatOf(step);
  if (!h) return '';
  const exo = h.dH < 0;
  let out = `<g class="heat ${exo ? 'exo' : 'endo'}">`;
  for (const at of h.ats) out += heatAt(h, step, (t - at) * step.duration, pos, u);
  return out + '</g>';
}

function heatAt(h: Heat, step: StepAnim, dt: number, pos: Map<string, Vec>, u: number): string {
  if (dt < 0 || dt > HEAT_LIFE) return '';
  const exo = h.dH < 0;
  let out = '';
  // The flash: up in a twenty-fifth of a second, gone in half a second.
  const pulse = dt < 0.04 ? dt / 0.04 : Math.exp(-(dt - 0.04) / 0.13);
  const op = Math.min(0.94, 2.1 * h.s) * pulse;
  if (op > 0.02) {
    for (const id of h.ids) {
      const p = pos.get(id);
      const a = step.after.atoms.get(id);
      if (p && a) out += `<circle class="flash" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(element(a.el).r + 7)}" opacity="${op.toFixed(2)}"/>`;
    }
  }
  const fade = Math.pow(1 - dt / HEAT_LIFE, exo ? 1.3 : 0.8) * clamp(dt / 0.05, 0, 1);
  const ring = Math.min(1, 1.9 * h.s) * fade;
  if (ring > 0.02) out += `<circle class="ring" cx="${f1(h.site.x)}" cy="${f1(h.site.y)}" r="${f1(heatRing(h, dt))}" stroke-width="${f1((1.4 + 1.6 * h.s) * u)}" opacity="${ring.toFixed(2)}"/>`;
  return out;
}

function energyChart(steps: StepAnim[], k: number, t: number, stageWidth: number, below: boolean, cam: Box, atStrike = false, larger = 1): string {
  // Under the count chart (whole stage in view), else pinned to the view's top-right corner.
  let fs: number;
  let box: Box;
  if (below) {
    fs = stageWidth / 1000;
    const tb = tallyBox(stageWidth);
    box = { x: tb.x, y: tb.y + tb.h + 12 * fs, w: tb.w, h: 132 * fs };
  } else {
    fs = (cam.w / 1000) * larger;
    const w = 280 * fs;
    box = { x: cam.x + cam.w - 20 * fs - w, y: cam.y + 20 * fs, w, h: 124 * fs };
  }
  const pad = 14 * fs;
  const head = 30 * fs;
  const cx = box.x + pad;
  const cy = box.y + head;
  const cw = box.w - 2 * pad;
  const ch = box.h - head - pad;
  // `a`..`c`: the part of the step in which the level changes; `b`: where a barrier peaks.
  type Seg = { from: number; to: number; peak: number | null; a: number; b: number; c: number };
  const segs: Seg[] = [];
  let level = 0;
  for (const st of steps) {
    const e = st.energy;
    // With `atStrike` the level changes when the reaction happens, at the same moment as the
    // flash on the molecules: the hill is climbed while the electrons move and the drop is at the strike.
    const hit = atStrike ? reactionMoment(st) : null;
    const span = hit === null ? { a: 0.2, b: 0.5, c: 0.8 }
      : e?.barrier !== undefined ? { a: Math.max(0, Math.min(st.phase?.b0 ?? hit - 0.25, hit - 0.05)), b: hit, c: Math.min(1, hit + 0.3 / st.duration) }
        : { a: hit, b: hit, c: Math.min(1, hit + 0.3 / st.duration) };
    if (e) {
      segs.push({ from: e.from, to: e.to, peak: e.barrier !== undefined ? Math.max(e.from + e.barrier, e.from, e.to) : null, ...span });
      level = e.to;
    } else segs.push({ from: level, to: level, peak: null, ...span });
  }
  const vals = segs.flatMap((sg) => [sg.from, sg.to, sg.peak ?? sg.from]);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (hi - lo < 1e-9) {
    hi += 1;
    lo -= 1;
  }
  const Y = (v: number) => cy + ch - ((v - lo) / (hi - lo)) * ch;
  const X = (i: number, u: number) => cx + ((i + u) / steps.length) * cw;
  const at = (sg: Seg, u: number) => {
    if (u <= sg.a) return sg.from;
    if (u >= sg.c) return sg.to;
    if (sg.peak === null) return sg.from + (sg.to - sg.from) * smooth((u - sg.a) / (sg.c - sg.a));
    return u < sg.b ? sg.from + (sg.peak - sg.from) * smooth((u - sg.a) / (sg.b - sg.a)) : sg.peak + (sg.to - sg.peak) * smooth((u - sg.b) / (sg.c - sg.b));
  };
  const line = (i: number, u1: number) => {
    const pts: string[] = [];
    const n = Math.max(2, Math.round(60 * u1));
    for (let j = 0; j <= n; j++) {
      const u = (u1 * j) / n;
      pts.push(`${f1(X(i, u))},${f1(Y(at(segs[i], u)))}`);
    }
    return pts.join(' ');
  };
  const size = 14 * fs;
  let s = `<g class="energy">`;
  s += `<rect x="${f1(box.x)}" y="${f1(box.y)}" width="${f1(box.w)}" height="${f1(box.h)}" rx="${f1(12 * fs)}"/>`;
  s += `<text x="${f1(cx)}" y="${f1(box.y + 21 * fs)}" font-size="${f1(size)}">에너지</text>`;
  for (let i = 0; i < k && i < segs.length; i++) s += `<polyline class="past" points="${line(i, 1)}" stroke-width="${f1(2.2 * fs)}"/>`;
  const cur = segs[k];
  if (cur) {
    const u = clamp(t, 0, 1);
    s += `<polyline class="now" points="${line(k, Math.max(u, 0.02))}" stroke-width="${f1(2.8 * fs)}"/>`;
    s += `<circle class="dot" cx="${f1(X(k, u))}" cy="${f1(Y(at(cur, u)))}" r="${f1(4.5 * fs)}"/>`;
    const e = steps[k].energy;
    if (e) {
      const d = e.to - e.from;
      const num = (v: number) => (Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(Math.abs(v))) : Math.abs(v).toFixed(1));
      let label = `${d < 0 ? '−' : d > 0 ? '+' : '±'}${num(d)}${e.unit ? ` ${e.unit}` : ''}`;
      if (e.barrier !== undefined) label = `활성화 에너지 ${num(e.barrier)} · ${label}`;
      const cls = d < 0 ? 'down' : d > 0 ? 'up' : '';
      s += `<text class="delta ${cls}" x="${f1(box.x + box.w - pad)}" y="${f1(box.y + 21 * fs)}" font-size="${f1(size)}" text-anchor="end">${esc(label)}</text>`;
    }
  }
  return s + '</g>';
}

/*
 * Heat in the 'clear' look. The same heat, moment and strength as above, drawn so that the molecules
 * themselves stay in sight in the instant they change: a burst of white under them and a wave that
 * runs out from them over the background, a bright crest with a shadow before it (white alone does
 * not show on a pale ground). What the wave passes is pushed outward and comes back (shove). Heat
 * taken in is the reverse: a cold wave closes in on the molecules and draws what is round them in.
 */
function heatUnder(step: StepAnim, t: number, uid: string): string {
  const h = heatOf(step);
  if (!h) return '';
  const exo = h.dH < 0;
  let out = '';
  h.ats.forEach((at, i) => {
    const dt = (t - at) * step.duration;
    if (dt < 0 || dt > HEAT_LIFE) return;
    const burst = Math.min(1, 2.4 * h.s) * (dt < 0.03 ? dt / 0.03 : Math.exp(-(dt - 0.03) / 0.16));
    if (burst > 0.02) out += `<circle class="burst" cx="${f1(h.site.x)}" cy="${f1(h.site.y)}" r="${f1(h.r0 * (exo ? 1.35 : 1.1))}" fill="url(#${uid}-burst${i})" opacity="${burst.toFixed(2)}"/>`
      + `<defs><radialGradient id="${uid}-burst${i}" class="burst-${exo ? 'exo' : 'endo'}"><stop offset="0.45" stop-opacity="1"/><stop offset="1" stop-opacity="0"/></radialGradient></defs>`;
    const r = heatRing(h, dt);
    const fade = Math.pow(1 - dt / HEAT_LIFE, exo ? 1.1 : 0.7) * clamp(dt / 0.04, 0, 1);
    const op = Math.min(1, 2.2 * h.s) * fade;
    if (op <= 0.02) return;
    // The crest is a band of fixed width at r; a little of the wave runs before it as a shadow.
    const w = 7 + 9 * h.s;
    const R = r + 0.8 * w;
    const at0 = (x: number) => Math.max(0, x / R).toFixed(3);
    out += `<defs><radialGradient id="${uid}-wave${i}" class="wave-${exo ? 'exo' : 'endo'}">`
      + `<stop class="crest" offset="${at0(r - 3 * w)}" stop-opacity="0"/><stop class="crest" offset="${at0(r - 0.4 * w)}" stop-opacity="0.95"/>`
      + `<stop class="shade" offset="${at0(r - 0.1 * w)}" stop-opacity="0.3"/><stop class="shade" offset="1" stop-opacity="0"/></radialGradient></defs>`
      + `<circle class="wave" cx="${f1(h.site.x)}" cy="${f1(h.site.y)}" r="${f1(R)}" fill="url(#${uid}-wave${i})" opacity="${op.toFixed(2)}"/>`;
  });
  return out ? `<g class="heat ${exo ? 'exo' : 'endo'}">${out}</g>` : '';
}

/** What of the heat lies over the molecules: a brief sheen, thin enough to see them through. */
function heatOver(step: StepAnim, t: number, pos: Map<string, Vec>, _uid: string): string {
  const h = heatOf(step);
  if (!h) return '';
  const exo = h.dH < 0;
  let out = '';
  for (const at of h.ats) {
    const dt = (t - at) * step.duration;
    if (dt < 0 || dt > HEAT_LIFE) continue;
    const op = Math.min(0.16, 0.5 * h.s) * (dt < 0.03 ? dt / 0.03 : Math.exp(-(dt - 0.03) / 0.11));
    if (op <= 0.02) continue;
    for (const id of h.ids) {
      const p = pos.get(id);
      const a = step.after.atoms.get(id);
      if (p && a) out += `<circle class="sheen" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(element(a.el).r + 1)}" opacity="${op.toFixed(2)}"/>`;
    }
  }
  return out ? `<g class="heat ${exo ? 'exo' : 'endo'}">${out}</g>` : '';
}

/**
 * How far the wave of heat has pushed what is at `p`: outward as it passes (inward for heat taken
 * in), quickly, and then back. Less the farther from the reaction.
 */
function shove(h: Heat, p: Vec, step: StepAnim, t: number): Vec | null {
  const dt = (t - lastAt(h, t)) * step.duration;
  if (dt <= 0) return null;
  const v = sub(p, h.site);
  const d = Math.hypot(v.x, v.y);
  if (d < 1) return null;
  let since = dt;
  if (h.dH < 0 && d > h.r0) {
    // The moment the front (heatRing) got here; it never gets farther than its own reach.
    const x = 1 - (d - h.r0) / (60 + 200 * h.s);
    if (x <= 0.02) return null;
    since = dt + 0.24 * Math.log(x);
  }
  if (since <= 0) return null;
  const size = (h.dH < 0 ? 7 + 17 * h.s : -(4 + 9 * h.s)) * Math.exp(-Math.max(0, d - h.r0) / 150);
  return scale(v, (size * (1 - Math.exp(-since / 0.07)) * Math.exp(-since / 0.42) * smooth(clamp(((1 - t) * step.duration) / 0.35, 0, 1))) / d);
}

/*
 * What moves fast leaves a wake, as anything seen by the eye does: the way an atom has come in the
 * last third of a second, as wide as it was fast there, fading. An atom that changes hands is
 * across in a frame or two; its wake is what shows where it came from. Slow motion leaves none.
 */
const WAKE = { life: 0.34, step: 0.02, slow: 210, fast: 900 };
const seenIn = new WeakMap<StepAnim, ReturnType<typeof seenTime>>();
function wakes(step: StepAnim, t: number, atoms: Atom[], opacity: (id: string) => number, follow = false, magnet = false): string[] {
  const out: string[] = [];
  // (magnet: by the time that is seen, so that what is thrown off in the slow stretch leaves the wake that it is seen to leave.)
  let seen = magnet && step.slow?.length ? seenIn.get(step) : undefined;
  if (!seen && magnet && step.slow?.length) seenIn.set(step, (seen = seenTime(step)));
  const now = seen ? seen.at(t) : t * step.duration;
  const moment = (s: number) => (seen ? seen.back(s) : s / step.duration);
  if (now <= 0) return out;
  // Sampled at fixed moments of the step, so that the shape stays put while it fades.
  const first = Math.max(0, Math.ceil((now - WAKE.life) / WAKE.step) * WAKE.step);
  for (const a of atoms) {
    const tr = step.tracks.get(a.id);
    if (!tr || a.crowd) continue;
    const pts: Vec[] = [];
    const wide: number[] = [];
    let peak = 0;
    let was = trackAt(tr, moment(first));
    for (let s = first + WAKE.step; ; s += WAKE.step) {
      const at = Math.min(s, now);
      const p = trackAt(tr, moment(at));
      const len = dist(p, was);
      // (The last stretch may be shorter than a whole one.)
      // (As fast as it is seen to go: what crosses in slow motion can be followed, and needs no wake.)
      const speed = (len / Math.max(1e-3, Math.min(WAKE.step, at - (s - WAKE.step)))) * (follow && step.slow?.length && !seen ? rateAt(step, at / step.duration) * step.duration : 1);
      const age = (now - at) / WAKE.life;
      const v = clamp((speed - WAKE.slow) / (WAKE.fast - WAKE.slow), 0, 1) * (1 - age);
      if (!pts.length) {
        pts.push(was);
        wide.push(0);
      }
      pts.push(p);
      wide.push(v);
      peak = Math.max(peak, v);
      was = p;
      if (s >= now) break;
    }
    if (peak < 0.04) continue;
    const r = element(a.el).r;
    // From its narrow far end to the atom, each side one line.
    const L: string[] = [];
    const Rr: string[] = [];
    let grown = 0;
    let begun = false;
    for (let i = 0; i < pts.length; i++) {
      const u = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(0, i - 1)]));
      grown = Math.max(grown * 0.985, wide[i]);
      if (!begun && (wide[i + 1] ?? 0) <= 0.02 && wide[i] <= 0.02) continue;
      const hw = begun ? r * 0.92 * Math.pow(clamp(grown / Math.max(peak, 1e-6), 0, 1), 0.6) : 0.6;
      begun = true;
      const n = scale(perp(u), hw);
      L.push(`${f1(pts[i].x + n.x)},${f1(pts[i].y + n.y)}`);
      Rr.push(`${f1(pts[i].x - n.x)},${f1(pts[i].y - n.y)}`);
    }
    if (L.length < 2) continue;
    out.push(`<polygon class="wake" points="${[...L, ...Rr.reverse()].join(' ')}" opacity="${(0.75 * Math.pow(peak, 0.7) * opacity(a.id)).toFixed(2)}"/>`);
  }
  return out;
}

/** Shades of the atoms ('clear'): no hue, only light and dark, by kind of element. Hue is charge. */
function shadeOf(el: string): string {
  if (el === 'C') return '#cfd3da';
  if (el === 'H') return '#ffffff';
  if (METALS.has(el)) return '#dcdfe6';
  if (el === 'O' || el === 'N' || el === 'F') return '#f8f8f5';
  return '#ebecee';
}

/** How strong the colour of a charge is: 0 none, 1 as strong as that of an atom by itself gets (+: red, −: blue). */
const depthOf = (q: number): number => Math.sign(q) * (1 - Math.exp(-Math.max(0, Math.abs(q) - 0.03) / 0.38));

/**
 * (CompileOptions.whole) The colour across an atom whose electrons are off to one side (pairs.ts, `Lean`). It goes in rounds about
 * the place of the pair that has them there, CENTRE radii from the middle of the atom: bluer near it, redder away from it. FALL is
 * how much of them is at each of its stops, from the side of the pair to the far side; SHARE how much of the atom lies about each.
 */
const CENTRE = 1.4, STOPS = 9, POLE = 1.3, DEEPEST = 1.25;
const FALL: number[] = Array.from({ length: STOPS }, (_, i) => Math.exp(-Math.pow(i / (STOPS - 1) / 0.45, 2)));
const SHARE: number[] = (() => {
  const w = FALL.map(() => 0), n = 60;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const [x, y] = [(2 * (i + 0.5)) / n - 1, (2 * (j + 0.5)) / n - 1];
    if (x * x + y * y > 1) continue;
    const s = clamp((Math.hypot(CENTRE - x, y) - (CENTRE - 1)) / 2, 0, 1) * (STOPS - 1), k = Math.min(STOPS - 2, Math.floor(s));
    w[k] += 1 - (s - k);
    w[k + 1] += s - k;
  }
  const all = w.reduce((x, y) => x + y, 0);
  return w.map((x) => x / all);
})();
/** The depth of the colour at each stop: taken over the whole atom it is that of its charge, however far its electrons lean. */
export function leaning(depth: number, by: number): number[] {
  const at = (off: number) => FALL.map((x) => clamp(depth + off - POLE * by * x, -DEEPEST, DEEPEST));
  let [lo, hi] = [0, POLE * by];
  for (let i = 0; i < 16; i++) at((lo + hi) / 2).reduce((sum, x, k) => sum + x * SHARE[k], 0) < depth ? (lo = (lo + hi) / 2) : (hi = (lo + hi) / 2);
  return at((lo + hi) / 2);
}

/** How far the colour of an atom goes on into a pouch through its opened edge. */
const SPILL = 11;
/** The gradient of an atom at `p` whose electrons lean (Lean) toward `ang` by `by`: `shade` is its colour at a depth. */
export function leaningFill(id: string, p: Vec, r: number, ang: number, by: number, depth: number, shade: (depth: number) => string): string {
  const c = add(p, scale(fromAngle(ang), CENTRE * r)), far = (CENTRE + 1) * r;
  const stops = leaning(depth, by).map((x, i) => `<stop offset="${((CENTRE - 1 + (2 * i) / (STOPS - 1)) / (CENTRE + 1)).toFixed(3)}" style="stop-color:${shade(x)}"/>`);
  return `<defs><radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${f1(c.x)}" cy="${f1(c.y)}" r="${f1(far)}">${stops.join('')}</radialGradient></defs>`;
}

/** An atom ('clear'): its shade, tinted as far as it is short of electrons (or has more of them). */
function clearAtom(a: Atom, p: Vec, crowd: boolean, op: number, subject: boolean, q: number, tide?: Tide & { id: string }, lean?: Lean & { id: string }): string[] {
  const shade = (depth: number): string => {
    const tint = 100 * (crowd ? 0.45 : 0.7) * Math.abs(depth);
    return tint > 1 ? `color-mix(in srgb, var(--q-${depth > 0 ? 'pos' : 'neg'}) ${tint.toFixed(0)}%, ${shadeOf(a.el)})` : shadeOf(a.el);
  };
  const colour = (x: number): string => shade(depthOf(x));
  const e = element(a.el);
  // (CompileOptions.flow: while electrons go through it, it has its charge where they are: the front of it is seen to pass.)
  let [grad, mouths, spill] = ['', '', ''];
  let fill = colour(q);
  if (tide) {
    const way = scale(fromAngle(tide.ang), e.r), [from, to] = [sub(p, way), add(p, way)];
    grad = `<defs><linearGradient id="${tide.id}" gradientUnits="userSpaceOnUse" x1="${f1(from.x)}" y1="${f1(from.y)}" x2="${f1(to.x)}" y2="${f1(to.y)}">${tide.q.map((x, i) => `<stop offset="${(i / (tide.q.length - 1)).toFixed(3)}" style="stop-color:${colour(x)}"/>`).join('')}</linearGradient></defs>`;
    fill = `url(#${tide.id})`;
  } else if (lean) {
    grad = leaningFill(lean.id, p, e.r, lean.ang, lean.by, depthOf(q), shade);
    fill = `url(#${lean.id})`;
    // Its edge gives way where its own electrons go out into their pouch or come in from it: the two are one body for that while.
    const arc = (from: number, to: number, r: number, o: number, cls: string) => {
      const [x, y] = [from, to].map((g) => add(p, fromAngle(g, r)));
      return `<path class="${cls}" d="M${x.x.toFixed(2)} ${x.y.toFixed(2)}A${r.toFixed(2)} ${r.toFixed(2)} 0 0 1 ${y.x.toFixed(2)} ${y.y.toFixed(2)}" style="stroke:${fill}" opacity="${(o * op).toFixed(2)}"/>`;
    };
    const depths = leaning(depthOf(q), lean.by);
    for (const [k, m] of lean.mouths.entries()) {
      // (Its colour goes on into the pouch and thins out there; the ends of its outline thin out as well.)
      const wide = Math.sin(m.half) * e.r - 0.9, far = e.r + SPILL;
      const edge = Math.hypot(Math.cos(m.ang - lean.ang) - CENTRE, Math.sin(m.ang - lean.ang));
      const c = shade(depths[Math.round(clamp((edge - (CENTRE - 1)) / 2, 0, 1) * (STOPS - 1))]);
      const at = (r: number, s: number) => {
        const q = add(p, fromAngle(m.ang + s * Math.asin(clamp(wide / r, 0, 1)), r));
        return `${q.x.toFixed(2)} ${q.y.toFixed(2)}`;
      };
      const [near, id] = [e.r - 2, `${lean.id}-m${k}`];
      spill += `<defs><radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="${far}">${[0, 0.25, 0.5, 0.75, 1].map((x) => `<stop offset="${((e.r + x * SPILL) / far).toFixed(3)}" style="stop-color:${c}" stop-opacity="${((1 - x) ** 1.5).toFixed(2)}"/>`).join('')}</radialGradient></defs>`
        + `<path class="spill" d="M${at(near, -1)}L${at(far, -1)}A${far} ${far} 0 0 1 ${at(far, 1)}L${at(near, 1)}Z" fill="url(#${id})" opacity="${(m.open * op).toFixed(2)}"/>`;
      const soft = Math.min(0.07, m.half / 4);
      mouths += arc(m.ang - m.half + 2 * soft, m.ang + m.half - 2 * soft, e.r, m.open, 'mouth');
      for (const s of [-1, 1]) for (const [k, o] of [[0, 0.33], [1, 0.72]] as const) {
        const [g0, g1] = [m.ang + s * (m.half - k * soft), m.ang + s * (m.half - (k + 1) * soft)];
        mouths += arc(Math.min(g0, g1), Math.max(g0, g1), e.r, m.open * o, 'mouth');
      }
    }
  }
  const at = `cx="${f1(p.x)}" cy="${f1(p.y)}" r="${e.r}"`;
  const size = writtenSize(a.el, e.r);
  const sym = (o: number) => `<text class="sym" x="${f1(p.x)}" y="${f1(p.y)}" dy="0.36em" font-size="${f1(size)}" opacity="${o.toFixed(2)}">${writtenOn(a.el)}</text>`;
  if (crowd) {
    // Where nothing reacts, the solvent is itself what the scene is about: it is drawn as molecules, not as a backdrop.
    const o = op * (subject ? 1 : 0.55);
    return subject ? [`<circle class="atom crowd own" ${at} style="fill:${fill}" opacity="${o.toFixed(2)}"/>`, sym(0.7 * o)]
      : [`<circle class="atom crowd" ${at} opacity="${o.toFixed(2)}"/>`];
  }
  return [
    `${grad}${spill}<circle class="atom${METALS.has(a.el) ? ' metal' : ''}${a.lattice ? ' lat' : ''}" data-id="${a.id}" ${at} style="fill:${fill}" opacity="${op.toFixed(2)}"/>${mouths}`,
    sym(op),
  ];
}

/** How many molecules of each kind there are, drawn as lines growing over the step. */
function tallyChart(tally: StepAnim['tally'], t: number, stageWidth: number): string {
  const box = tallyBox(stageWidth);
  const fs = stageWidth / 1000;
  const pad = 14 * fs;
  const legend = 100 * fs;
  const cw = box.w - legend - 2 * pad;
  const ch = box.h - 2 * pad;
  const cx = box.x + pad;
  const cy = box.y + pad;
  const names = tally[0].counts.map((c) => c[0]);
  const max = Math.max(1, ...tally.flatMap((e) => e.counts.map((c) => c[1])));
  let last = tally[0];
  const pts: string[][] = names.map(() => []);
  for (const e of tally) {
    if (e.t > t + 1e-9) break;
    last = e;
    e.counts.forEach((c, i) => pts[i].push(`${f1(cx + e.t * cw)},${f1(cy + ch - (c[1] / max) * ch)}`));
  }
  const size = 15 * fs;
  let s = `<g class="tally">`;
  s += `<rect x="${f1(box.x)}" y="${f1(box.y)}" width="${f1(box.w)}" height="${f1(box.h)}" rx="${f1(12 * fs)}"/>`;
  s += `<line class="axis" x1="${f1(cx)}" y1="${f1(cy + ch)}" x2="${f1(cx + cw)}" y2="${f1(cy + ch)}"/>`;
  // Earlier series are drawn wider, so lines that coincide still show every colour.
  names.forEach((_, i) => {
    const wdt = 2.4 * fs * (1 + 0.9 * (names.length - 1 - i));
    if (pts[i].length > 1) s += `<polyline class="s${i}" points="${pts[i].join(' ')}" stroke-width="${f1(wdt)}"/>`;
  });
  names.forEach((name, i) => {
    const ly = cy + size * 0.95 + i * size * 1.75;
    const lx = cx + cw + 16 * fs;
    s += `<circle class="s${i}" cx="${f1(lx + 4.5 * fs)}" cy="${f1(ly - size * 0.33)}" r="${f1(4.5 * fs)}"/>`;
    s += `<text x="${f1(lx + 15 * fs)}" y="${f1(ly)}" font-size="${f1(size)}">${esc(prettyFormula(name))}</text>`;
    s += `<text class="n" x="${f1(lx + legend - 18 * fs)}" y="${f1(ly)}" font-size="${f1(size)}" text-anchor="end">${last.counts[i][1]}</text>`;
  });
  return s + '</g>';
}

/** Radius of an electron on its way along an arrow. */
const FLY_R = 4.2;
/** How much moving electrons are enlarged on this frame (1 on a large screen, more on a phone). */
let eScale = 1;

function dot(p: Vec, cls: string, op = 1, of = ''): string {
  const base = cls.includes('wire-e') ? 5 : cls.includes('fly') ? FLY_R : cls === 'e' ? 2.9 : cls.includes('single') ? 2.6 : 2.2;
  // Electrons in an electrode sit 11 apart, so they grow less than the ones on the move.
  const grow = cls.includes('wire-e') || cls.includes('fly') ? eScale : cls === 'e' ? Math.min(eScale, 1.5) : 1;
  const r = f1(base * grow);
  return `<circle class="${cls}"${of ? ` data-a="${of}"` : ''} cx="${f1(p.x)}" cy="${f1(p.y)}" r="${r}" opacity="${f1(op)}"/>`;
}

function waterSvg(p: Vec, ang: number, alpha: number): string {
  const l = bondLength('O', 'H');
  const h1 = add(p, fromAngle(ang - deg(52.25), l));
  const h2 = add(p, fromAngle(ang + deg(52.25), l));
  const O = element('O');
  const H = element('H');
  return (
    `<g class="flow" opacity="${f1(alpha)}">` +
    `<line class="bond crowd" x1="${f1(p.x)}" y1="${f1(p.y)}" x2="${f1(h1.x)}" y2="${f1(h1.y)}"/>` +
    `<line class="bond crowd" x1="${f1(p.x)}" y1="${f1(p.y)}" x2="${f1(h2.x)}" y2="${f1(h2.y)}"/>` +
    `<circle class="atom crowd" cx="${f1(h1.x)}" cy="${f1(h1.y)}" r="${H.r}" fill="${H.color}"/>` +
    `<circle class="atom crowd" cx="${f1(h2.x)}" cy="${f1(h2.y)}" r="${H.r}" fill="${H.color}"/>` +
    `<circle class="atom crowd" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${O.r}" fill="${O.color}"/>` +
    `</g>`
  );
}

function overlap(a: Box, b: Box): number {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}

function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x1100 ? size * 0.98 : size * 0.58;
  return w;
}

/**
 * The stage's regions are drawn as rounded panels inside its bounds. A wide screen shows more
 * than the bounds, so the same colours are laid underneath, far past the edges.
 */
function pastEdges(tl: Timeline): string {
  const st = tl.stage;
  const B = 4000;
  const big = (cls: string, y0: number, y1: number) => `<rect class="${cls}" x="${-B}" y="${y0}" width="${st.width + 2 * B}" height="${y1 - y0}"/>`;
  if (st.name === 'solution') return big('bg-water', -B, st.height + B);
  if (st.name === 'gas') return big('bg-air', -B, st.height + B);
  if (st.name !== 'interface') return '';
  const S = st.regions.surface.y + st.regions.surface.h / 2;
  const yl = S + Math.sin(8 / 37) * 3;
  const yr = S + Math.sin(988 / 37) * 3;
  return big('bg-air', -B, S) + big('bg-water', S, st.height + B) + `<path class="bg-surface" d="M${-B},${yl.toFixed(1)} L8,${yl.toFixed(1)} M988,${yr.toFixed(1)} L${st.width + B},${yr.toFixed(1)}"/>`;
}

function noteBox(text: string, fs: number): { w: number; h: number; size: number; lines: string[] } {
  // Its formulas set as printed (H3O+ → H₃O⁺), measured as they will be drawn.
  text = prettyText(text);
  const size = 17 * fs;
  const lines = wrapText(text, 15);
  const w = Math.max(...lines.map((l) => textWidth(l, size))) + 22 * fs;
  const h = lines.length * size * 1.35 + 14 * fs;
  return { w, h, size, lines };
}

/** Pick a spot for a note box near its target, clear of other notes, molecules and the charge badge. */
function placeNote(
  target: Vec,
  text: string,
  view: Box,
  fs: number,
  avoid: number | null,
  placed: Box[],
  obstacles: { p: Vec; r: number; w: number }[],
): Box {
  const { w, h } = noteBox(text, fs);
  const dirs: Vec[] = [
    { x: 1, y: -1 },
    { x: -1, y: -1 },
    { x: 1, y: 1 },
    { x: -1, y: 1 },
  ];
  let best: { bx: number; by: number; score: number } | null = null;
  for (const off of [70 * fs, 120 * fs, 175 * fs]) {
    dirs.forEach((d, k) => {
      let bx = target.x + d.x * off - (d.x < 0 ? w : 0);
      let by = target.y + d.y * off - (d.y < 0 ? h : 0);
      bx = clamp(bx, view.x + 8 * fs, view.x + view.w - w - 8 * fs);
      by = clamp(by, view.y + 8 * fs, view.y + view.h - h - 8 * fs);
      let score = off * 0.02 + k * 0.5;
      for (const b of placed) score += overlap({ x: bx - 6, y: by - 6, w: w + 12, h: h + 12 }, b) / 40;
      for (const o of obstacles) {
        const cx = clamp(o.p.x, bx, bx + w);
        const cy = clamp(o.p.y, by, by + h);
        // Margin keeps borderline cases decided the same way every time.
        if (Math.hypot(cx - o.p.x, cy - o.p.y) < o.r + 8) score += o.w;
      }
      if (avoid !== null) {
        const a = Math.atan2(d.y, d.x);
        if (Math.abs(Math.atan2(Math.sin(a - avoid), Math.cos(a - avoid))) < 0.9) score += 30;
      }
      if (!best || score < best.score - 1e-6) best = { bx, by, score };
    });
  }
  const b = best!;
  return { x: b.bx, y: b.by, w, h };
}

function drawNote(target: Vec, text: string, bx: number, by: number, fs: number, alpha: number, edge = 0): string {
  text = prettyText(text);
  const { w, h, size, lines } = noteBox(text, fs);
  const anchor = { x: clamp(target.x, bx, bx + w), y: clamp(target.y, by, by + h) };
  const tip = edge > 0 ? add(target, scale(norm(sub(anchor, target)), edge + 2)) : target;
  let s = `<g class="note" opacity="${f1(alpha)}">`;
  s += `<line x1="${f1(tip.x)}" y1="${f1(tip.y)}" x2="${f1(anchor.x)}" y2="${f1(anchor.y)}"/>`;
  s += `<circle class="note-dot" cx="${f1(tip.x)}" cy="${f1(tip.y)}" r="${f1(3.5 * fs)}"/>`;
  s += `<rect x="${f1(bx)}" y="${f1(by)}" width="${f1(w)}" height="${f1(h)}" rx="${f1(8 * fs)}"/>`;
  lines.forEach((l, k) => {
    s += `<text x="${f1(bx + 11 * fs)}" y="${f1(by + 7 * fs + size * (k + 1) * 1.2)}" font-size="${f1(size)}">${esc(l)}</text>`;
  });
  return s + '</g>';
}

/** Wraps Korean/English text to roughly `max` wide characters per line. */
function wrapText(text: string, max: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let cur = '';
  const width = (s: string) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x1100 ? 1 : 0.6), 0);
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (width(next) > max && cur) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}
