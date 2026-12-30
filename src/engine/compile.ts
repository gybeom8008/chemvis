/**
 * Turns a parsed script into a timeline: the world before and after every
 * step plus the motion that connects them. Every command explains what moves
 * where; the compiler derives products, charges and drawing positions, and
 * checks the chemistry (electron counts, charge balance) as it goes.
 */
import { ELECTRONEGATIVITY, METALS, bondLength, element } from '../chem/elements';
import { domainsInWorld, lonePairDirsInWorld, placeNew, relayout } from '../chem/geometry';
import { SmilesError } from '../chem/smiles';
import { stepEnthalpy } from '../chem/enthalpy';
import { formulaCharge, lookupMolecule, normalizeFormula } from '../chem/library';
import { parse, type Cmd, type Diag, type StepAst } from '../dsl/parser';
import { STAGES, channelArcAtY, getStage, inRegion, randomInRegion, regionCenter, type Region, type StageDef } from '../stage/stages';
import {
  add,
  angleOf,
  centroid,
  clamp,
  dist,
  fromAngle,
  lerp,
  lerpV,
  norm,
  perp,
  polyAt,
  polyLength,
  polyNearest,
  polySlice,
  rotate,
  scale,
  smooth,
  sub,
  wrap,
  type Vec,
} from '../util/math';
import { Rng } from '../util/rng';
import { flung, jostled, reader, shunned, wagged, weightOf, yielded, type Disc, type Knock } from './body';
import { passing, attracted, buffeted, carried, gathered, returned, slowing, thrown, type Pose } from './forces';
import { GROOVES, IN, NOTCH, NOTCH_SECS, OUT, STROKE, WHEEL, pressOf, seenAt, shut, turnAt } from './enzyme';
import { SEAT, along, behind, homing, inRelay, legOf, onWay, seatAt, tripsOf, wayOf, wireOf, type Relay, type Trip, relayBox } from './relay';
import type { ArrowAnim, ElectronEnd, Keyframe, NoteTarget, StepAnim, Timeline } from './timeline';
import { ACROSS, GIVES, HOP_WAIT, PAIR_ROOM, profileOf, NEXT_AT, NEXT_SOLO, SEEN, SEEN_LEAP, SEEN_SOLO, SEEN_WHOLE, SNATCH, bubbleRise, chainOf, freedAt, hopProgress, inTurn, landsAt, momentOf, reachAt, reachOf, seenTime, snatchAt, tallyBox, trackAt as trackPos, type Reach, type ReachKind } from './timeline';
import {
  type LeftBehind,
  sameFormula,
  allComponents,
  anchorOf,
  bondKey,
  centerOf,
  cloneWorld,
  component,
  componentCharge,
  electronCount,
  emptyWorld,
  formulaOf,
  formalCharge,
  getBond,
  neighbors,
  type Atom,
  type World,
} from './world';

export interface CompileResult {
  timeline: Timeline | null;
  errors: Diag[];
  warnings: Diag[];
}

export interface EngineEffect {
  kind: 'precipitate';
  stepIndex: number;
  crystalName: string;
  addedAtomIds: string[];
  onto: boolean;
}

export type CompileFromResult =
  | { timeline: Timeline; end: World; effects: EngineEffect[]; errors: []; warnings: Diag[] }
  | { timeline: null; end: null; effects: []; errors: Diag[]; warnings: Diag[] };

export type AddSpeciesResult =
  | { world: World; addedAtomIds: string[]; errors: [] }
  | { world: null; addedAtomIds: []; errors: Diag[] };

/** Bump when continuation geometry/random choices change; independent of scene titles. */
const CONTINUATION_VERSION = 'chemvis-compile-from-v1';
const CREATION_OPS = new Set(['mol', 'place', 'load', 'crystal', 'crowd', 'metal', 'electrode', 'protein']);

/** Stable input encoding: Map/object insertion order must not choose a random seed. */
function canonical(value: unknown): string {
  const ordered = (v: unknown): unknown => {
    if (v instanceof Map) return [...v].sort(([a], [b]) => String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0)
      .map(([k, x]) => [k, ordered(x)]);
    if (v instanceof Set) return [...v].sort().map(ordered);
    if (Array.isArray(v)) return v.map(ordered);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .filter(([, x]) => typeof x !== 'function').map(([k, x]) => [k, ordered(x)]));
    return v;
  };
  return JSON.stringify(ordered(value));
}

/** Validate stored references before a command can dereference them. No chemical rule selection here. */
function worldErrors(w: World): Diag[] {
  const errors: Diag[] = [];
  const bad = (message: string) => errors.push({ line: 1, message });
  for (const [id, a] of w.atoms) {
    if (id !== a.id || !Number.isFinite(a.x) || !Number.isFinite(a.y) ||
        !Number.isInteger(a.lp) || a.lp < 0 || !Number.isInteger(a.rad) || a.rad < 0) bad(`원자 '${id}'의 저장 상태가 올바르지 않아요.`);
  }
  for (const [key, b] of w.bonds) {
    if (!w.atoms.has(b.a) || !w.atoms.has(b.b) || b.a === b.b || key !== bondKey(b.a, b.b) ||
        !Number.isInteger(b.order) || b.order <= 0 || (b.dative && b.dative !== b.a && b.dative !== b.b)) bad(`결합 '${key}'의 저장 상태가 올바르지 않아요.`);
  }
  for (const [name, id] of w.names) if (!w.atoms.has(id)) bad(`이름 '${name}'이 없는 원자를 가리켜요.`);
  const solid = new Set<string>();
  for (const [name, ids] of w.crystals) for (const id of ids) {
    if (!w.atoms.has(id) || solid.has(id)) bad(`고체 '${name}'의 원자 '${id}'가 없거나 중복됐어요.`);
    solid.add(id);
  }
  for (const [id, shell] of w.attached) {
    if (!w.atoms.has(id) || shell.some((x) => !w.atoms.has(x))) bad(`수화 연결 '${id}'이 없는 원자를 가리켜요.`);
  }
  for (const site of w.sites) if (site.occupant && !w.atoms.has(site.occupant)) bad(`자리 '${site.id}'가 없는 원자를 가리켜요.`);
  if (!Number.isInteger(w.counter) || w.counter < 0 || [...w.atoms.values()].some((a) => a.num > w.counter)) bad('원자 번호의 저장 상태가 올바르지 않아요.');
  return errors;
}

/** Compile only steps against a private copy, publishing nothing if any step fails. */
export function compileFrom(base: World, stage: StageDef, steps: string, opts?: { title?: string }): CompileFromResult {
  const ast = parse(steps);
  const ctx = new Ctx();
  ctx.continuation = true;
  ctx.stage = stage;
  ctx.w = cloneWorld(base);
  ctx.errors.push(...ast.errors, ...worldErrors(base));
  for (const cmd of ast.header) ctx.errors.push({ line: cmd.line, message: 'compileFrom에는 step 블록만 적어요. 재료와 무대는 미리 준비해 주세요.' });
  for (const s of ast.steps) for (const cmd of s.cmds) if (CREATION_OPS.has(cmd.op)) {
    ctx.errors.push({ line: cmd.line, message: `compileFrom의 단계 안에서는 '${cmd.op}'으로 재료를 만들 수 없어요.` });
  }
  if (!Number.isFinite(stage.width) || !Number.isFinite(stage.height) || stage.width <= 0 || stage.height <= 0 || !stage.regions[stage.defaultRegion]) {
    ctx.errors.push({ line: 1, message: '무대의 크기나 기본 구역이 올바르지 않아요.' });
  }
  if (ctx.errors.length) return { timeline: null, end: null, effects: [], errors: ctx.errors, warnings: ctx.warnings };
  ctx.rng = new Rng(canonical([CONTINUATION_VERSION, base, stage, ast]));
  // Canonical iteration also makes solvent selection and equal-distance ties reproducible.
  const sorted = <T>(m: Map<string, T>) => new Map([...m].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  ctx.w.atoms = sorted(ctx.w.atoms);
  ctx.w.bonds = sorted(ctx.w.bonds);
  ctx.w.names = sorted(ctx.w.names);
  ctx.w.crystals = sorted(ctx.w.crystals);
  ctx.w.attached = sorted(ctx.w.attached);
  const initial = cloneWorld(base);
  if (!ast.steps.length) ctx.warnings.push({ line: 1, message: 'step이 없어서 있던 상태를 그대로 돌려줘요.' });
  const animations = compileSteps(ctx, ast.steps);
  if (ctx.errors.length) return { timeline: null, end: null, effects: [], errors: ctx.errors, warnings: ctx.warnings };
  return {
    timeline: { title: opts?.title || '제목 없는 장면', stage, initial, steps: animations, warnings: ctx.warnings },
    end: cloneWorld(animations.at(-1)?.after ?? base), effects: ctx.effects, errors: [], warnings: ctx.warnings,
  };
}

/** Add one molecular graph at an exact position; phase/aggregate creation belongs to the lab. */
export function addSpecies(base: World, formulaOrSmiles: string, name: string, at: Vec): AddSpeciesResult {
  const errors = worldErrors(base);
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) errors.push({ line: 1, message: '재료 이름은 영문자로 시작하고 영문자, 숫자, 밑줄로 적어요.' });
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) errors.push({ line: 1, message: '재료 위치에는 유한한 좌표를 적어요.' });
  if (errors.length) return { world: null, addedAtomIds: [], errors };
  const ctx = new Ctx();
  ctx.continuation = true;
  ctx.w = cloneWorld(base);
  try {
    const addedAtomIds = ctx.spawn(formulaOrSmiles, name, false, at);
    return { world: ctx.w, addedAtomIds, errors: [] };
  } catch (e) {
    if (!(e instanceof ScriptError || e instanceof SmilesError)) throw e;
    return { world: null, addedAtomIds: [], errors: [{ line: 1, message: e.message }] };
  }
}

class ScriptError extends Error {}

/**
 * The timing of a reaction step. Until b0 the electrons about to move are marked where they sit.
 * From b0 to b1 they travel along their curved path, drawing the arrow behind them, while the
 * atoms hold still so the path stays clear; the bond they leave shrinks away as they go and the
 * bond they make grows in, complete as they arrive. Then (c0 to c1) the new bonds pull the atoms
 * into place while the arrow fades.
 */
const CHANGE = { b0: 0.12, b1: 0.55, c0: 0.5, c1: 0.86 };

const STEP_BASE = 2.6;
const OP_DURATION: Record<string, number> = {
  charge: 4.6,
  discharge: 4.6,
  sei: 4.2,
  approach: 2.2,
  move: 2.6,
  arrow: 2.8,
  transfer: 2.8,
  hop: 3.0,
  light: 3.0,
  ligand: 2.8,
  unligand: 2.8,
  solvate: 2.8,
  diffuse: 4.5,
  spread: 4.5,
  evaporate: 3.8,
  condense: 3.4,
  dissolve: 4.4,
  exchange: 3.6,
  leach: 5.2,
  oxidize: 3.6,
  precipitate: 4.4,
  land: 2.6,
  join: 3.0,
  leave: 3.6,
  freeze: 4.6,
  melt: 4.6,
  'gas-in': 3.6,
  'gas-out': 3.6,
  boil: 4.6,
  condensation: 3.6,
  hydrolysis: 3.6,
  cross: 3.8,
  pump: 5.0,
  repel: 4.4,
  bind: 3.6,
  osmosis: 4.8,
  wire: 3.2,
  reduce: 3.8,
  bridge: 3.6,
  rain: 3.6,
  heat: 2.4,
  cool: 2.4,
  note: 2.4,
  wait: 1.6,
  mol: 1.8,
  place: 1.8,
  lens: 1.2,
};

export interface CompileOptions {
  /**
   * Lay the motion out for the 'pairs' drawing, where an electron pair is a body that must not be
   * stretched or dragged across things: molecules come right up to each other (so a pair only has
   * to reach across a bond's length), they come in around the other molecule rather than through
   * it, and an atom that passes from one molecule to another does so quickly.
   */
  tight?: boolean;
  /**
   * With `tight`: motion that reads as bodies moved by forces rather than as paths from one point
   * to the next. What is drawn in starts slowly, rushes, and is stopped by what it meets, which
   * gives a little; what is pushed off leaves at once and is slowed by the water; an atom passed
   * from one molecule to another is let go, drifts off and is snatched (timeline.ts, SNATCH);
   * groups that are in the way swing aside as the other molecule gets near, not beforehand.
   */
  tangible?: boolean;
  /**
   * With `tangible`: an atom handed over is never held by nothing (timeline.ts, REACH), and two
   * molecules that come together both move, drawn to each other and turning to face each other,
   * instead of one travelling to the other while that one waits. 'stiff': the hand-over as
   * something stiff and springy (REACH_STIFF): the bond hardly gives, and the atom is across all but at once.
   * 'firm': as stiff, and the taker's pair does not stretch either (REACH_FIRM).
   */
  reach?: boolean | 'stiff' | 'firm';
  /**
   * With `reach`: how two molecules get to each other. They are not flown across the stage:
   *  - two that are going to react start near each other, wherever the script put them (as far
   *    apart as lets each turn freely, and a little more);
   *  - both mill about, turn where they are until the sides that attract face each other, and
   *    close the distance that is left as two things that attract do: slowly, then faster and
   *    faster, until they touch (the distance follows an inverse-square pull against drag);
   *  - neither goes round the other. Where one has to be met on a certain side, it turns that side
   *    to the other instead (condensation), and water that splits a bond comes from where it has a
   *    straight way in (hydrolysis).
   */
  encounter?: boolean;
  /**
   * With `encounter`: one law for every change of bonds, whatever the reaction (an atom handed
   * over, a group that takes another's place, a bond that changes its order, a net reaction, a
   * single electron that leaps). Nothing is given or carried: what will change is under strain
   * and holds, stiffly, and in one instant everything the event consists of happens together:
   * the pairs change hands, the atoms are at their new distance (they clack together, and ring a
   * little), what is let go is thrown off, the charge changes and the heat flashes (StepAnim.instant).
   */
  instant?: boolean;
  /**
   * With `instant`: the same for what changes places without a change of bonds. Ions and water, ions
   * that make a solid, an ion and a metal or clay surface: they are drawn to each other (slowly, then
   * faster and faster), touch in an instant and ring; what is pulled out or pushed off its place holds
   * until the instant and is then thrown off. Nothing slides into its place, and nothing leaves before
   * what makes it leave has happened (an atom leaves an electrode once its electrons have gone).
   */
  clack?: boolean;
  /**
   * With `clack`: things have weight (body.ts). What is hit gives by its weight and turns if it is
   * hit off the middle; what throws something off is thrown back; what is thrown off is slowed by
   * the water in seconds, however long the step; the H atoms that hang on a molecule lag and swing
   * when it is pulled along, hit or stopped. What wanders is knocked on by the water about it, and
   * the water about gives way to what comes through it, and only then.
   */
  weight?: boolean;
  /**
   * With `weight`, on unless false: two ions that an electron has just made of two atoms side by side
   * draw each other from that instant, and snap together until they touch.
   */
  grip?: boolean;
  /**
   * With `weight`: a reaction the eye can follow, from its cause to its effect.
   *  - The instant is shown in slow motion (StepAnim.slow), and in it the pairs go one after another in
   *    the order in which they set each other off (StepAnim.chain): the pair that comes in pushes out the
   *    one that has to go.
   *  - An atom that is to go from one place in a molecule to another is first turned to face where it is
   *    drawn, on the bond it hangs on; it does not fly across the molecule.
   *  - What draws what is shown before anything moves by it, from the electrons to the place short of
   *    them, in as many lines as the charges are large (pairs.ts, gripsOf).
   */
  follow?: boolean;
  /**
   * With `follow`: a pair is one body from start to end (pairs.ts, Body). Its two electrons are never
   * anywhere but on their way: where a pair leaves a double bond they draw back, the end lets go and the pair
   * swings round, while the pair that stays moves over and turns into the room. The instant is shown a little longer.
   */
  intact?: boolean;
  /**
   * With `intact`: the eye has one pair to follow at a time (docs/plan/depiction.md 2.17).
   *  - A pair sets off only as the one before it comes to its place, and what the reaction sets going (atoms that
   *    make room, a water that is thrown off and turns) waits until the last of them has arrived.
   *  - An atom with four bonds that is to get a fifth has room for it before that comes: the five stand evenly round
   *    it, and nothing lies over the place where the new bond is made.
   *  - The drawing puts the pair whose turn it is before everything else (pairs.ts, view.ts).
   */
  solo?: boolean;
  /**
   * With `solo`: what lets a bond go is the push of the electrons that come (docs/plan/depiction.md 2.18), the other
   * side of the law by which they are drawn on.
   *  - An atom is held by its old bond until that lets go, whoever has taken hold of it from the other side. Then the
   *    two that were bonded fly apart at once, both of them, and not some time after.
   *  - The drawing lets the charge go through an atom with the electrons: it comes in where they come in, reaches the
   *    side of the old pair, presses on that, and goes out with it (pairs.ts, `flows`).
   */
  flow?: boolean;
  /**
   * With `flow`: pulling, letting go and colour are one thing (docs/plan/depiction.md 2.19).
   *  - What is let go does not stay where it was bonded until the rest of the reaction is over: the pair that is now its
   *    own pushes it off at once, as far as that pair needs room. Until it is clear the pair stays pressed (pairs.ts).
   */
  whole?: boolean;
  /**
   * With `whole`: molecules are like magnet blocks (docs/plan/depiction.md 2.20, forces.ts). Each time charge changes
   * place, what it acts on moves then and there, and a force that does not go through the middle of a thing turns it.
   *  - What is let go springs off and turns, is drawn round to the atom it takes hold of, and is thrown off, turning,
   *    the moment nothing holds it any more.
   *  - Whatever travels has a weight: it gathers speed, bends where it is knocked, turns as it goes, and comes to rest.
   */
  magnet?: boolean;
  /**
   * With `magnet`: nothing stops for a reaction (docs/plan/depiction.md 2.21). The time of a step runs evenly from its beginning to its
   * end. That electrons change place can be followed because it has the time in the step that this takes, and while it goes on the water,
   * what has been let go and all the rest go on as well.
   */
  even?: boolean;
}

export function compile(src: string, opts: CompileOptions = {}): CompileResult {
  // 거리로 선택하던 H와 물의 ID는 동선을 바꿔도 그대로여야 한다.
  // 해당 명령이 있을 때만 기존 배치로 선택 결과를 먼저 얻는다. 외부 상태는 바꾸지 않는다.
  const needsSelection = opts.tight && parse(src).steps.some((s) => s.cmds.some((c) => c.op === 'condensation' || c.op === 'hydrolysis'));
  const reference = needsSelection ? compileScene(src, opts, true).timeline : null;
  if (opts.tight && opts.tangible && opts.reach && opts.encounter) {
    // Who is going to react is known only once the steps are gone through: a pass notes which
    // molecules should have started nearer each other (or another way round), the next starts
    // them so, and that is repeated until nothing more is asked for (one change can call for another).
    const start: Nearer = new Map();
    const inner: Inner[] = [];
    const swaps: [string, string][] = [];
    for (let pass = 0; ; pass++) {
      const asked: Nearer = new Map();
      const swapped: [string, string][] = [];
      const got = compileScene(src, opts, false, reference, { record: asked, apply: start, inner, swaps, swapped });
      let more = [...asked.values()].some((v) => Math.hypot(v.by.x, v.by.y) > 1 || Math.abs(v.turn) > 0.02);
      if (got.timeline?.follow && pass < 2) {
        // An atom that goes from one place in a molecule to another: which, and from which step on, is known from the first pass.
        for (const s of got.timeline.steps) for (const h of s.handed ?? []) {
          if (inner.some((x) => x.h === h.id && x.to === h.to) || !component(s.before, h.id).includes(h.to)) continue;
          inner.push({ h: h.id, from: h.from, to: h.to, step: s.index });
          more = true;
        }
        if (swapped.length) more = true;
        swaps.push(...swapped);
      }
      if (!more || !got.timeline || pass === 4) return got;
      for (const [id, v] of asked) {
        const had = start.get(id) ?? { by: { x: 0, y: 0 }, turn: 0 };
        start.set(id, { by: add(had.by, v.by), turn: had.turn + v.turn });
      }
    }
  }
  return compileScene(src, opts, false, reference);
}

function compileScene(src: string, opts: CompileOptions, selectionPass: boolean, reference: Timeline | null = null,
  near: { record?: Nearer; apply?: Nearer; inner?: Inner[]; swaps?: [string, string][]; swapped?: [string, string][] } = {}): CompileResult {
  const ast = parse(src);
  const ctx = new Ctx();
  ctx.tight = !!opts.tight;
  ctx.tangible = !!opts.tight && !!opts.tangible && !selectionPass;
  ctx.reach = !ctx.tangible || !opts.reach ? false : opts.reach === 'stiff' || opts.reach === 'firm' ? opts.reach : 'soft';
  ctx.encounter = !!ctx.reach && !!opts.encounter;
  ctx.instant = ctx.encounter && !!opts.instant;
  ctx.clack = ctx.instant && !!opts.clack;
  ctx.weight = ctx.clack && !!opts.weight;
  ctx.grip = ctx.weight && opts.grip !== false;
  ctx.follow = ctx.grip && !!opts.follow;
  ctx.intact = ctx.follow && !!opts.intact;
  ctx.solo = ctx.intact && !!opts.solo;
  ctx.flow = ctx.solo && !!opts.flow;
  ctx.whole = ctx.flow && !!opts.whole;
  ctx.magnet = ctx.whole && !!opts.magnet;
  ctx.even = ctx.magnet && !!opts.even;
  ctx.selectionPass = selectionPass;
  ctx.reference = reference;
  ctx.errors.push(...ast.errors);
  if (ast.errors.length) return { timeline: null, errors: ctx.errors, warnings: ctx.warnings };

  // Header: stage first, then everything else in order.
  const stageCmd = ast.header.find((c) => c.op === 'stage');
  const stageName = stageCmd?.args[0] ?? 'solution';
  const stage = getStage(stageName);
  if (!stage) {
    ctx.errors.push({
      line: stageCmd?.line ?? 1,
      message: `무대 '${stageName}'은(는) 없어요. 쓸 수 있는 무대: ${Object.keys(STAGES).join(', ')}`,
    });
    return { timeline: null, errors: ctx.errors, warnings: ctx.warnings };
  }
  ctx.stage = stage;
  ctx.w.lens.attract = stage.attractDefault;
  if (stage.sites) {
    ctx.w.sites = stage.sites.map((s, i) => ({ id: `site${i}`, ...s, occupant: null }));
  }

  ctx.script = { header: ast.header, steps: ast.steps };
  let title = '';
  for (const cmd of ast.header) {
    if (cmd.op === 'stage') continue;
    ctx.line = cmd.line;
    try {
      if (cmd.op === 'scene') title = cmd.args.join(' ');
      else ctx.header(cmd);
    } catch (e) {
      if (e instanceof ScriptError || e instanceof SmilesError) ctx.errors.push({ line: cmd.line, message: e.message });
      else throw e;
    }
  }
  for (const [id, { by, turn }] of near.apply ?? []) {
    if (!ctx.w.atoms.has(id)) continue;
    const comp = component(ctx.w, id);
    const c = centroid(comp.map((x) => ctx.w.atoms.get(x)!));
    for (const x of ctx.group(comp)) {
      const at = ctx.w.atoms.get(x)!;
      Object.assign(at, add(add(c, rotate(sub(at, c), turn)), by));
    }
  }
  ctx.inner = near.inner ?? [];
  ctx.swapped = near.swapped ?? null;
  for (const [x, y] of near.swaps ?? []) ctx.swapEqual(x, y);
  ctx.faceInside();
  resolveOverlaps(ctx, new Set());
  arrangeHydrogenBonds(ctx);
  resolveOverlaps(ctx, new Set());
  if (ctx.weight) partWater(ctx);
  ctx.clearEnzyme();
  const initial = cloneWorld(ctx.w);
  ctx.placedAt = new Map([...ctx.w.atoms].map(([id, a]) => [id, { x: a.x, y: a.y }]));
  ctx.placed = initial;
  ctx.nearer = near.record ?? null;
  if (ast.steps.length === 0) {
    ctx.warnings.push({ line: 1, message: 'step이 하나도 없어서 처음 모습만 보여요.' });
  }

  const steps = compileSteps(ctx, ast.steps);

  if (ctx.errors.length) return { timeline: null, errors: ctx.errors, warnings: ctx.warnings };
  return {
    timeline: { title: title || '제목 없는 장면', stage, initial, steps, warnings: ctx.warnings, ...(ctx.follow ? { follow: true } : {}), ...(ctx.intact ? { intact: true } : {}), ...(ctx.solo ? { solo: true } : {}), ...(ctx.flow ? { flow: true } : {}), ...(ctx.whole ? { whole: true } : {}), ...(ctx.magnet ? { magnet: true } : {}), ...(ctx.even ? { even: true } : {}) },
    errors: [],
    warnings: ctx.warnings,
  };
}

/**
 * Molecules that should have started nearer another, and turned more nearly to face it
 * (CompileOptions.encounter): their first atom → moved by `by`, turned by `turn` about their centre.
 */
type Nearer = Map<string, { by: Vec; turn: number }>;
/** An atom (h) that in step `step` goes from one atom of a molecule to another atom of the same molecule (CompileOptions.follow). */
type Inner = { h: string; from: string; to: string; step: number };

/** How much a pose lies over other atoms (no further than `limit`), and the atoms it looks at. */
type PosePenalty = ((pose: Map<string, Vec>, limit?: number) => number) & { ids: string[] };

/** Shared step processing; legacy compile retains its original seed, layout and diagnostics. */
function compileSteps(ctx: Ctx, input: StepAst[]): StepAnim[] {
  const steps: StepAnim[] = [];
  input.forEach((s, index) => {
    if (ctx.continuation && ctx.errors.length) return;
    const before = cloneWorld(ctx.w);
    const anim: StepAnim = {
      index,
      text: s.text,
      line: s.line,
      endLine: s.endLine,
      duration: STEP_BASE,
      before,
      mid: before,
      after: before,
      tracks: new Map(),
      arrows: [],
      phase: null,
      notes: [],
      focus: new Set(),
      trails: [],
      flows: [],
      photons: [],
      wires: [],
      bubbles: [],
      events: [],
      tally: [],
      appear: new Set(),
    };
    ctx.anim = anim;
    ctx.mid = null;
    ctx.touched = new Set();
    ctx.turnsInto = [];
    ctx.causalMotion.clear();
    ctx.shedTo = [];
    ctx.knocks = [];
    ctx.swims = [];
    ctx.draws = [];
    ctx.firstHit = 1;
    ctx.afterCommands = [];
    ctx.batteryMode = null;
    ctx.upcoming = input[index + 1]?.cmds ?? [];
    ctx.stepCmds = s.cmds;
    let maxDur = 0;
    for (const cmd of s.cmds) {
      ctx.line = cmd.line;
      try {
        const crystals = ctx.continuation && cmd.op === 'precipitate'
          ? new Map([...ctx.w.crystals].map(([name, ids]) => [name, new Set(ids)])) : null;
        ctx.op(cmd);
        if (crystals) for (const [name, ids] of ctx.w.crystals) {
          const addedAtomIds = ids.filter((id) => !crystals.get(name)?.has(id));
          if (addedAtomIds.length) ctx.effects.push({ kind: 'precipitate', stepIndex: index, crystalName: name, addedAtomIds, onto: crystals.has(name) });
        }
        maxDur = Math.max(maxDur, OP_DURATION[cmd.op] ?? STEP_BASE);
      } catch (e) {
        if (e instanceof ScriptError || e instanceof SmilesError) ctx.errors.push({ line: cmd.line, message: e.message });
        else throw e;
      }
      if (ctx.continuation && ctx.errors.length) return;
    }
    anim.duration = ctx.durationOverride ?? (maxDur || STEP_BASE);
    ctx.durationOverride = null;
    if (ctx.continuation) ctx.layoutMovable = ctx.changedAtoms(before);
    ctx.finishStep(before);
    ctx.setStages(before);
    if (ctx.continuation) ctx.errors.push(...worldErrors(ctx.w).map((d) => ({ ...d, line: s.line })));
    // Two that were pressed against each other at the end of the step before still are as this one begins.
    for (const p of steps[steps.length - 1]?.pushes ?? []) {
      if (p.ends) continue;
      const on = anim.pushes?.find((q) => (q.a === p.a && q.b === p.b) || (q.a === p.b && q.b === p.a));
      if (on) on.held = true;
      else (anim.pushes ??= []).push({ a: p.a, b: p.b, held: true, ends: true });
    }
    steps.push(anim);
  });
  return steps;
}

// ---------------------------------------------------------------------------

interface ArrowEnd {
  kind: 'lp' | 'bond' | 'atom';
  a: string;
  b?: string;
}

interface HopEnd {
  kind: 'lp' | 'e' | 'bond' | 'atom';
  a: string;
  b?: string;
}

class Ctx {
  w: World = emptyWorld();
  stage!: StageDef;
  rng = new Rng('chemvis');
  errors: Diag[] = [];
  warnings: Diag[] = [];
  line = 0;
  anim: StepAnim | null = null;
  mid: World | null = null;
  touched = new Set<string>();
  /** The commands of the step after this one: how a molecule comes up to another depends on what the two do next. */
  upcoming: Cmd[] = [];
  /** The commands of the step in hand. */
  stepCmds: Cmd[] = [];
  autoCount = new Map<string, number>();
  continuation = false;
  /** See CompileOptions.tight. */
  tight = false;
  selectionPass = false;
  reference: Timeline | null = null;
  get plannedMotion(): boolean { return this.tight && !this.selectionPass; }
  /** See CompileOptions.tangible. */
  tangible = false;
  /** See CompileOptions.reach. */
  reach: false | ReachKind = false;
  get reachBy(): Reach { return this.anim ? profileOf(this.anim, this.reach || 'soft') : reachOf(this.reach || 'soft'); }
  /** The hand-over as something stiff and springy ('stiff', 'firm'). */
  get stiff(): boolean { return this.reach === 'stiff' || this.reach === 'firm'; }
  /** See CompileOptions.encounter. */
  encounter = false;
  /** See CompileOptions.instant. */
  instant = false;
  /** See CompileOptions.clack. */
  clack = false;
  /** See CompileOptions.weight. */
  weight = false;
  /** See CompileOptions.grip. */
  grip = false;
  /** See CompileOptions.follow. */
  follow = false;
  /** See CompileOptions.intact. */
  intact = false;
  /** See CompileOptions.solo. */
  solo = false;
  /** See CompileOptions.flow. */
  flow = false;
  /** See CompileOptions.whole. */
  whole = false;
  /** See CompileOptions.magnet. */
  magnet = false;
  /** See CompileOptions.even. */
  even = false;
  /** The whole script: what a protein is for is known only from what is done with it later. */
  script: { header: Cmd[]; steps: StepAst[] } = { header: [], steps: [] };
  /** What changes in the middle of this step, and how it was before (StepAnim.stages). */
  turnsInto: { t: number; id: string; was: Pick<Atom, 'lp' | 'rad' | 'skip'>; bond?: string }[] = [];
  /** Where something that wanders is knocked on in this step (body.ts): the water nearest behind it does it. */
  knocks: Knock[] = [];
  /** The first moment in this step at which something that was drawn is where it was drawn to. */
  firstHit = 1;
  /** How long the step in hand is going to last. */
  get secs(): number {
    return this.durationOverride ?? (Math.max(0, ...this.stepCmds.map((c) => OP_DURATION[c.op] ?? STEP_BASE)) || STEP_BASE);
  }
  /**
   * How a move covers its way in time. Without `tangible` every move starts and stops gently.
   * With it the way is covered as the force behind the move would have it (see Feel).
   * `length`: the way in px, for the size of the give at the end of a pull. `secs`: how long it takes.
   */
  pace(feel: Feel | Pace | undefined, length: number, secs = 1): Pace {
    if (!this.plannedMotion) return smooth;
    if (!this.tangible) return gentle;
    if (typeof feel === 'function') return feel;
    if (feel === 'push' && this.weight) return this.magnet ? thrown(length, secs) : flung(length, secs);
    if (feel === 'pull' && this.clack) return this.meeting(length, secs).come;
    if (feel === 'pull') {
      const give = Math.min(0.04, 5 / Math.max(1, length));
      return (u) => pulled(u, give);
    }
    return feel === 'push' ? pushed : feel === 'even' ? gentle : glide;
  }
  /** How two that attract close a `way` between them, and turn to each other, over `secs` seconds: fractions, after the fraction u of the time. */
  meeting(way: number, secs: number): { come: Pace; face: Pace } {
    return this.magnet ? attracted(way, secs) : { come: drawn(way), face: (u) => smooth(clamp(u / TURNED_BY, 0, 1)) };
  }
  /**
   * Add a passing displacement to atoms on top of whatever paths they have in this step (a body
   * that gives when another reaches it). `at` must be zero at the end of the step.
   */
  sway(ids: string[], at: (t: number) => Vec): void {
    const N = 200;
    for (const id of ids) {
      const a = this.w.atoms.get(id);
      if (!a) continue;
      const tr = this.A.tracks.get(id) ?? [{ t: 0, x: a.x, y: a.y }];
      // The path's own moments are kept (an atom that snaps across in a hundredth of the step stays that sharp).
      const times = [...new Set([...Array.from({ length: N + 1 }, (_, i) => i / N), ...tr.map((k) => k.t)])].sort((p, q) => p - q);
      this.A.tracks.set(id, times.map((t) => ({ t, ...add(trackPos(tr, t), at(t)) })));
    }
  }
  effects: EngineEffect[] = [];
  /** 접촉 순서를 정한 경로는 단계 끝 배치 보정으로 앞당기지 않는다. */
  causalMotion = new Set<string>();
  afterCommands: (() => void)[] = [];
  /** null preserves legacy whole-scene cleanup; a set limits continuation cleanup. */
  layoutMovable: Set<string> | null = null;

  canLayout(ids: string[]): boolean {
    if (ids.some((id) => this.causalMotion.has(id))) return false;
    return this.layoutMovable === null || ids.some((id) => this.layoutMovable!.has(id));
  }

  changedAtoms(before: World): Set<string> {
    const changed = new Set([...this.touched, ...this.A.tracks.keys(), ...this.A.appear, ...this.drift.flatMap((d) => d.ids)]);
    for (const [id, at] of this.w.atoms) if (canonical(at) !== canonical(before.atoms.get(id))) changed.add(id);
    for (const w of [before, this.w]) {
      const other = w === before ? this.w : before;
      for (const [key, b] of w.bonds) if (canonical(b) !== canonical(other.bonds.get(key))) {
        changed.add(b.a); changed.add(b.b);
      }
      for (const [name, ids] of w.crystals) for (const id of ids) if (!other.crystals.get(name)?.includes(id)) changed.add(id);
      for (const [id, shell] of w.attached) if (canonical(shell) !== canonical(other.attached.get(id))) {
        changed.add(id); shell.forEach((x) => changed.add(x));
      }
    }
    // Include both old/new molecular components (a transferred H keeps its old ID), and shells.
    for (const w of [before, this.w]) for (const id of [...changed]) if (w.atoms.has(id)) {
      for (const x of component(w, id)) {
        changed.add(x);
        for (const sh of w.attached.get(x) ?? []) for (const y of component(w, sh)) changed.add(y);
      }
    }
    return changed;
  }

  nameInUse(name: string): boolean {
    const matches = (key: string) => key === name || key.startsWith(`${name}.`);
    return [...this.w.atoms].some(([id, a]) => matches(id) || a.owner === name) ||
      [...this.w.names.keys(), ...this.w.crystals.keys()].some(matches);
  }

  fail(msg: string): never {
    throw new ScriptError(msg);
  }

  warn(msg: string): void {
    this.warnings.push({ line: this.line, message: msg });
  }

  // ------------------------------------------------------------ header

  header(cmd: Cmd): void {
    switch (cmd.op) {
      case 'lens':
        return this.lens(cmd);
      case 'crowd':
        return this.crowd(cmd);
      case 'crystal':
        return this.crystal(cmd);
      case 'metal':
        return this.metal(cmd);
      case 'electrode':
        return this.electrode(cmd);
      case 'protein':
        return this.protein(cmd);
      case 'load':
        return this.load(cmd.args);
      case 'mol':
      case 'place':
        return this.declare(cmd, false);
      default:
        this.fail(`'${cmd.op}'은(는) 첫 step 앞에 쓸 수 없는 명령이에요. step "…" 아래에 적어 주세요.`);
    }
  }

  lens(cmd: Cmd): void {
    const [name, val] = cmd.args;
    const map: Record<string, 'charge' | 'attract' | 'numbers' | 'oxidation' | 'arrows'> = {
      charge: 'charge',
      attract: 'attract',
      numbers: 'numbers',
      oxidation: 'oxidation',
      arrows: 'arrows',
    };
    const key = map[name];
    if (!key) this.fail(`렌즈 '${name}'은(는) 없어요. 쓸 수 있는 렌즈: charge, attract, numbers, oxidation, arrows`);
    if (val !== 'on' && val !== 'off') this.fail('렌즈는 on 또는 off로 정해 주세요. 예: lens attract on');
    this.w.lens[key] = val === 'on';
    if (this.anim) this.anim.lens = { ...(this.anim.lens ?? {}), [key]: val === 'on' };
  }

  region(name: string): Region {
    const r = this.stage.regions[name];
    if (!r) {
      this.fail(
        `'${this.stage.name}' 무대에는 '${name}' 구역이 없어요. 쓸 수 있는 구역: ${Object.keys(this.stage.regions).join(', ')}`,
      );
    }
    return r;
  }

  /** crowd H2O in water 40 */
  crowd(cmd: Cmd): void {
    const a = cmd.args;
    const formula = a[0];
    if (!formula || !lookupMolecule(formula)) this.fail(`crowd 뒤에는 분자 화학식을 적어 주세요. 예: crowd H2O in water 40`);
    let region = this.region(this.stage.defaultRegion);
    let count = 30;
    for (let i = 1; i < a.length; i++) {
      if (a[i] === 'in' && a[i + 1]) region = this.region(a[++i]);
      else if (/^\d+$/.test(a[i])) count = parseInt(a[i], 10);
    }
    count = clamp(count, 0, 160);
    for (let k = 0; k < count; k++) {
      const p = this.freePoint(region, 30, 26);
      if (!p) break;
      this.spawn(formula, this.autoName(`~${normalizeFormula(formula)}`), true, p, this.rng.range(0, Math.PI * 2));
    }
  }

  /** crystal s = NaCl at bottom 4x3 / crystal s = CaCO3 at water 4x2 / crystal s = Ca2+ CO32- … */
  crystal(cmd: Cmd): void {
    const a = cmd.args;
    if (a[1] !== '=' || !a[0] || !a[2]) this.fail('결정은 이렇게 적어요: crystal s = NaCl at bottom 4x3');
    const name = a[0];
    let rest = 3;
    let ions = saltIons(a[2]);
    if (!ions && a[3] && lookupMolecule(a[2]) && lookupMolecule(a[3])) {
      ions = [normalizeFormula(a[2]), normalizeFormula(a[3])];
      rest = 4;
    }
    if (!ions || formulaCharge(ions[0]) <= 0 || formulaCharge(ions[0]) !== -formulaCharge(ions[1])) {
      this.fail(
        `'${a[2]}' 결정은 아직 못 그려요. 전하 크기가 같은 양이온·음이온 짝(NaCl, AgCl, CaCO3, CaSO4 등)만 돼요. 두 이온을 직접 적어도 돼요: crystal s = Ca2+ CO32-`,
      );
    }
    const [cat, an] = ions;
    let region = this.region(this.stage.defaultRegion);
    let nx = 4;
    let ny = 3;
    for (let i = rest; i < a.length; i++) {
      if ((a[i] === 'at' || a[i] === 'in') && a[i + 1]) region = this.region(a[++i]);
      const d = a[i].match(/^(\d+)x(\d+)$/);
      if (d) {
        nx = clamp(parseInt(d[1], 10), 1, 10);
        ny = clamp(parseInt(d[2], 10), 1, 8);
      }
    }
    // Make every ion first; the grid spacing follows from their sizes.
    const units: string[][] = [];
    let k = 0;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const f = (i + j) % 2 === 0 ? cat : an;
        const ids = this.spawn(f, `${name}${++k}`, false, { x: 0, y: 0 });
        this.turnUpright(ids);
        units.push(ids);
      }
    }
    const big = Math.max(this.ionRadius(units[0]), this.ionRadius(units[1] ?? units[0]));
    const s = this.ionRadius(units[0]) + this.ionRadius(units[1] ?? units[0]) + 7;
    const c = regionCenter(region);
    const x0 = c.x - ((nx - 1) * s) / 2;
    const y0 = region.y + region.h - Math.max(50, big + 22) - (ny - 1) * s;
    units.forEach((ids, n) => {
      const goal = { x: x0 + (n % nx) * s, y: y0 + Math.floor(n / nx) * s };
      const d = sub(goal, centerOf(this.w, ids));
      for (const id of ids) shift(this.w.atoms.get(id)!, d);
    });
    this.w.crystals.set(name, units.flat());
    this.w.names.set(name, units[0][0]);
  }

  /** Distance from an ion's centre to the far edge of its outermost atom. */
  ionRadius(ids: string[]): number {
    const c = centerOf(this.w, ids);
    return Math.max(...ids.map((id) => {
      const at = this.w.atoms.get(id)!;
      return dist(at, c) + element(at.el).r;
    }));
  }

  /** How far to turn a polyatomic ion so one outer atom points straight up (as in a crystal). */
  uprightTurn(ids: string[]): number {
    if (ids.length < 2) return 0;
    const c = centerOf(this.w, ids);
    const outer = ids.map((id) => this.w.atoms.get(id)!).filter((at) => dist(at, c) > 4);
    if (!outer.length) return 0;
    const up = -Math.PI / 2;
    const best = outer.reduce((b, at) => (angDiff(angleOf(sub(at, c)), up) < angDiff(angleOf(sub(b, c)), up) ? at : b));
    return signedAng(angleOf(sub(best, c)), up);
  }

  turnUpright(ids: string[]): void {
    const rot = this.uprightTurn(ids);
    if (!rot) return;
    const c = centerOf(this.w, ids);
    for (const id of ids) {
      const at = this.w.atoms.get(id)!;
      const p = add(c, rotate(sub(at, c), rot));
      at.x = p.x;
      at.y = p.y;
    }
  }

  /** A crystal's ions, each as a whole molecule (including atoms added later, such as an H). */
  latticeUnits(lattice: string[]): string[][] {
    const seen = new Set<string>();
    const out: string[][] = [];
    for (const id of lattice) {
      if (seen.has(id) || !this.w.atoms.has(id)) continue;
      const c = component(this.w, id);
      c.forEach((x) => seen.add(x));
      out.push(c);
    }
    return out;
  }

  /** mol w = H2O at center / mol c x3 = Ca2+ on clay in topsoil / place Na+ in left x2 */
  declare(cmd: Cmd, inStep: boolean): void {
    const a = cmd.args;
    let names: string[];
    let formula: string;
    let rest: string[];
    let count = 1;
    if (cmd.op === 'mol') {
      const eq = a.indexOf('=');
      if (eq < 1 || !a[eq + 1]) this.fail('분자는 이렇게 적어요: mol w = H2O at center');
      const head = a.slice(0, eq);
      const mult = head.find((x) => /^x\d+$/.test(x));
      if (mult) count = parseInt(mult.slice(1), 10);
      const base = head[0];
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(base)) this.fail(`이름 '${base}'은(는) 영문자로 시작하고 영문자와 숫자만 써서 지어 주세요.`);
      formula = a[eq + 1];
      rest = a.slice(eq + 2);
      names = count === 1 ? [base] : Array.from({ length: count }, (_, i) => `${base}${i + 1}`);
    } else {
      formula = a[0];
      rest = a.slice(1);
      const mult = rest.find((x) => /^x\d+$/.test(x));
      if (mult) count = parseInt(mult.slice(1), 10);
      names = Array.from({ length: count }, () => this.autoName(normalizeFormula(formula ?? '')));
    }
    rest = rest.filter((x) => !/^x\d+$/.test(x));
    count = clamp(count, 1, 40);
    if (!formula || !lookupMolecule(formula)) this.fail(unknownFormula(formula));
    for (const n of names) if (this.w.names.has(n)) this.fail(`이름 '${n}'은(는) 이미 썼어요.`);

    const placement = this.parsePlacement(rest);
    names.forEach((name, i) => {
      if (placement.kind === 'clay') {
        const ids = this.spawn(formula, name, false, { x: 0, y: 0 });
        this.adsorbNew(ids, placement.region);
      } else {
        let ids: string[];
        if (this.clack && placement.kind === 'region' && !placement.exact) {
          ids = this.spawn(formula, name, false, { x: 0, y: 0 });
          this.putDown(ids, placement.region);
        } else ids = this.spawn(formula, name, false, this.placementPoint(placement, i, names.length));
        if (inStep && this.anim) for (const id of ids) this.anim.appear.add(id);
      }
    });
  }

  parsePlacement(rest: string[]):
    | { kind: 'region'; region: Region; exact: boolean }
    | { kind: 'point'; p: Vec }
    | { kind: 'near'; ref: string; dir: string }
    | { kind: 'clay'; region: Region | null } {
    if (rest.length === 0) return { kind: 'region', region: this.region(this.stage.defaultRegion), exact: false };
    const [kw, arg, ...more] = rest;
    if (kw === 'on' && arg === 'clay') {
      const r = more[0] === 'in' && more[1] ? this.region(more[1]) : null;
      if (!this.stage.plates) this.fail(`'${this.stage.name}' 무대에는 점토가 없어요. on clay는 soil, root 무대에서 써요.`);
      return { kind: 'clay', region: r };
    }
    if (kw === 'at' && arg) {
      const xy = arg.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
      if (xy) return { kind: 'point', p: { x: parseFloat(xy[1]), y: parseFloat(xy[2]) } };
      return { kind: 'region', region: this.region(arg), exact: true };
    }
    if (kw === 'in' && arg) return { kind: 'region', region: this.region(arg), exact: false };
    if (kw === 'near' && arg) return { kind: 'near', ref: arg, dir: more[0] ?? 'right' };
    this.fail(`위치를 알아듣지 못했어요: '${rest.join(' ')}'. at 구역, in 구역, near 이름, on clay 중 하나로 적어 주세요.`);
  }

  placementPoint(
    pl: { kind: 'region'; region: Region; exact: boolean } | { kind: 'point'; p: Vec } | { kind: 'near'; ref: string; dir: string },
    i: number,
    n: number,
  ): Vec {
    if (pl.kind === 'point') return add(pl.p, { x: i * 70, y: 0 });
    if (pl.kind === 'near') {
      const ids = this.mol(pl.ref);
      const c = centerOf(this.w, ids);
      const dirs: Record<string, Vec> = {
        right: { x: 1, y: 0 },
        left: { x: -1, y: 0 },
        above: { x: 0, y: -1 },
        below: { x: 0, y: 1 },
      };
      const d = dirs[pl.dir] ?? dirs.right;
      return add(c, scale(d, 110 + i * 70));
    }
    if (pl.exact && n === 1) return regionCenter(pl.region);
    if (pl.exact) {
      const c = regionCenter(pl.region);
      return { x: c.x + (i - (n - 1) / 2) * 80, y: c.y };
    }
    return this.freePoint(pl.region, 40, 60) ?? randomInRegion(pl.region, this.rng);
  }

  /** A new body goes to a random place in a region where there is room for the whole of it (CompileOptions.clack). */
  putDown(ids: string[], r: Region): void {
    const c = centerOf(this.w, ids);
    const size = Math.max(...ids.map((id) => dist(this.w.atoms.get(id)!, c) + element(this.w.atoms.get(id)!.el).r));
    const others = [...this.w.atoms.values()].filter((a) => !ids.includes(a.id));
    const inset = Math.min(size + 14, r.w / 2 - 1, r.h / 2 - 1);
    let best = { p: regionCenter(r), room: -Infinity };
    for (let tries = 0; tries < 160 && best.room < 0; tries++) {
      const p = randomInRegion(r, this.rng, inset);
      let room = Infinity;
      // (Water of the crowd can be pushed aside a little; what else is there cannot.)
      for (const a of others) room = Math.min(room, dist(a, p) - element(a.el).r - (a.crowd ? Math.max(40, size - 8) : size + 26));
      for (const e of Object.values(this.stage.electrodes ?? {})) if (p.y < e.bottom + 44 + size) room = Math.min(room, Math.abs(p.x - e.x) - 34 - size - 12);
      if (this.stage.grains && this.inGrain(p, 40)) room -= 100;
      if (this.inEnzyme(p, size + 8)) room -= 1000;
      for (const pl of this.stage.plates ?? []) {
        const u = fromAngle(pl.angle);
        const along = clamp((p.x - pl.center.x) * u.x + (p.y - pl.center.y) * u.y, -pl.length / 2, pl.length / 2);
        room = Math.min(room, dist(p, add(pl.center, scale(u, along))) - Math.max(40, size + 14));
      }
      if (room > best.room) best = { p, room };
    }
    for (const id of ids) shift(this.w.atoms.get(id)!, sub(best.p, c));
  }

  /** Random point in a region, away from existing atoms. */
  freePoint(r: Region, clearance: number, margin: number): Vec | null {
    const atoms = [...this.w.atoms.values()];
    for (let tries = 0; tries < 80; tries++) {
      const p = randomInRegion(r, this.rng, margin);
      let ok = true;
      for (const a of atoms) {
        if (Math.hypot(a.x - p.x, a.y - p.y) < clearance + element(a.el).r) {
          ok = false;
          break;
        }
      }
      if (ok && this.stage.grains) ok = !this.inGrain(p, 40);
      if (ok) ok = !this.inEnzyme(p, 26);
      // Keep clear of clay plates.
      for (const pl of this.stage.plates ?? []) {
        if (!ok) break;
        const u = fromAngle(pl.angle);
        const along = clamp((p.x - pl.center.x) * u.x + (p.y - pl.center.y) * u.y, -pl.length / 2, pl.length / 2);
        if (dist(p, add(pl.center, scale(u, along))) < 40) ok = false;
      }
      if (ok) return p;
    }
    return null;
  }

  /**
   * CompileOptions.magnet: where something that comes in at `from` goes on to: clear of all but the free water (that gives way), wherever
   * that is on its way in this step, and if it can be with nothing between.
   */
  openSpot(from: Vec, r: Region, reach: number, margin: number, charge = 0): Vec {
    const all = this.standing(new Set()).map((a) => { const tr = this.A.tracks.get(a.id); return { r: element(a.el).r, solid: !!a.lattice, at: tr?.length ? [tr[0], trackPos(tr, 0.5), tr[tr.length - 1]] : [a] }; });
    const wall = all.filter((a) => a.solid);
    // (A charge goes on to where the unlike ones are, and away from the like ones; and nothing goes back through the tube that it came out of.)
    const ions = charge ? allComponents(this.w).filter((c) => !this.w.atoms.get(c[0])!.crowd).map((c) => ({ q: componentCharge(this.w, c) * charge, at: centerOf(this.w, c) })).filter((o) => o.q) : [];
    const draws = (p: Vec) => ions.reduce((s, o) => { const d = dist(o.at, p); return s + (o.q < 0 ? 0.35 * Math.max(0, 170 - Math.max(d, 85)) : -0.6 * Math.max(0, 170 - d)); }, 0);
    const room = (p: Vec) => Math.min(...all.map((a) => Math.min(...a.at.map((q) => dist(p, q))) - a.r - reach), 60);
    let best = from, most = -Infinity;
    for (let i = 0; i < 160; i++) {
      const p = randomInRegion(r, this.rng, margin);
      const rooms = [0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85].map((f) => room(lerpV(from, p, f))), way = Math.min(...rooms, 20), through = rooms.reduce((s, x) => s + Math.max(0, -x), 0);
      const tube = [0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 1].some((f) => this.inTube(lerpV(from, p, f), reach));
      const shut = tube || wall.some((a) => { const d = sub(p, from), f = clamp(((a.at[0].x - from.x) * d.x + (a.at[0].y - from.y) * d.y) / Math.max(1, d.x * d.x + d.y * d.y), 0, 1); return dist(a.at[0], lerpV(from, p, f)) < a.r + reach; });
      const got = room(p) + 1.5 * way - 2.5 * through - 0.12 * Math.abs(dist(p, from) - 190) - (this.inEnzyme(p, 26) ? 200 : 0) - (shut ? 300 : 0) + draws(p);
      if (got > most) [best, most] = [p, got];
    }
    return best;
  }

  /** Would something so wide be in the glass of the salt bridge here? */
  inTube(p: Vec, pad: number): boolean {
    const b = this.stage.bridge;
    return !!b && [b.left, b.right].some((m) => Math.abs(p.x - m.x) < 13 + pad && p.y < m.y + pad);
  }

  inGrain(p: Vec, pad: number): boolean {
    for (const g of this.stage.grains ?? []) {
      const c = centroid(g.pts);
      const r = Math.max(...g.pts.map((q) => dist(q, c)));
      if (dist(p, c) < r + pad) return true;
    }
    return false;
  }

  /** Water of the crowd that has ended up in the head of an ATP synthase goes elsewhere on its side. */
  clearEnzyme(): void {
    if (!this.w.proteins.some((p) => p.kind === 'synthase' || p.relay)) return;
    for (const c of allComponents(this.w)) {
      if (!this.w.atoms.get(c[0])!.crowd || !c.some((id) => this.inEnzyme(this.w.atoms.get(id)!, 6))) continue;
      const at = centerOf(this.w, c);
      const to = this.freePoint(this.region(this.stage.membrane!.inside), 34, 44) ?? this.freePoint(this.region(this.stage.membrane!.inside), 22, 40);
      if (to) for (const id of c) shift(this.w.atoms.get(id)!, sub(to, at));
    }
  }

  /** Is this place taken up by the head of an ATP synthase? */
  inEnzyme(p: Vec, pad: number): boolean {
    const m = this.stage.membrane;
    return !!m && this.w.proteins.some((x) => {
      if (x.relay) return inRelay(p, x.x, x.relay, m, pad);
      if (x.kind !== 'synthase') return false;
      const b = pressOf(x.x, m).box;
      return p.x > b.x - pad && p.x < b.x + b.w + pad && p.y > m.y0 && p.y < b.y + b.h + pad;
    });
  }

  autoName(base: string): string {
    let n = (this.autoCount.get(base) ?? 0) + 1;
    if (this.continuation) while (this.nameInUse(`${base}#${n}`)) n++;
    this.autoCount.set(base, n);
    return `${base}#${n}`;
  }

  spawn(formula: string, owner: string, crowd: boolean, center: Vec, rotation = 0): string[] {
    const def = lookupMolecule(formula);
    if (!def) this.fail(unknownFormula(formula));
    const ids = def.atoms.map((a) => `${owner}.${a.label}`);
    if (this.continuation && (this.nameInUse(owner) || ids.some((id) => this.nameInUse(id)))) this.fail(`이름 '${owner}' 또는 그 원자 ID가 이미 있어요.`);
    def.atoms.forEach((a, i) => {
      const atom: Atom = {
        id: ids[i],
        el: a.el,
        x: 0,
        y: 0,
        lp: a.lp,
        rad: a.rad ?? 0,
        owner,
        label: a.label,
        num: crowd ? 0 : ++this.w.counter,
        crowd,
      };
      this.w.atoms.set(atom.id, atom);
    });
    for (const [i, j, order] of def.bonds) {
      this.w.bonds.set(bondKey(ids[i], ids[j]), { a: ids[i], b: ids[j], order });
    }
    placeNew(this.w, ids, center, rotation);
    if (!crowd) this.w.names.set(owner, anchorOf(this.w, ids));
    return ids;
  }

  // ------------------------------------------------------------ references

  /** Atoms of the molecule a name or formula points to. */
  mol(word: string, prefer?: (ids: string[]) => boolean): string[] {
    const anchor = this.w.names.get(word);
    if (anchor && this.w.atoms.has(anchor)) return component(this.w, anchor);
    if (word.includes('.')) {
      const id = this.atom(word);
      return component(this.w, id);
    }
    const f = normalizeFormula(word);
    if (lookupMolecule(f) || /^[A-Z]/.test(f)) {
      const comps = allComponents(this.w).filter((c) => !this.w.atoms.get(c[0])!.crowd && sameFormula(this.w, c, f));
      comps.sort((p, q) => this.w.atoms.get(anchorOf(this.w, p))!.num - this.w.atoms.get(anchorOf(this.w, q))!.num);
      const hit = prefer ? comps.find(prefer) ?? comps[0] : comps[0];
      if (hit) return hit;
      this.fail(`장면에 ${f}이(가) 없어요. 먼저 mol이나 place로 넣어 주세요.`);
    }
    this.fail(`'${word}'이(가) 뭔지 알 수 없어요. mol로 지은 이름이나 화학식을 적어 주세요.`);
  }

  /** "w.O" → atom id. */
  atom(ref: string): string {
    const dot = ref.indexOf('.');
    if (dot < 1) this.fail(`원자는 '이름.원자'로 적어요. 예: w.O, a.H`);
    const name = ref.slice(0, dot);
    const label = ref.slice(dot + 1);
    const direct = `${name}.${label}`;
    if (this.w.proteins.some((p) => p.relay && (p.name === name || p.relay.seats.includes(direct))) && !this.w.names.has(name)) this.fail(`${direct}은(는) 전자 전달계에 딸린 산소라서 다른 명령에 쓸 수 없어요. note만 달 수 있어요.`);
    if (this.w.atoms.has(direct)) return direct;
    const owner = this.ownerOf(name);
    const exact = `${owner}.${label}`;
    if (this.w.atoms.has(exact)) return exact;
    const cands = [...this.w.atoms.values()].filter((a) => a.owner === owner && new RegExp(`^${escapeRe(label)}\\d*$`).test(a.label));
    if (cands.length === 1) return cands[0].id;
    if (cands.length > 1) {
      this.fail(`'${ref}'이(가) 여러 개예요(${cands.map((c) => `${name}.${c.label}`).join(', ')}). 번호까지 적어 주세요.`);
    }
    const labels = [...this.w.atoms.values()].filter((a) => a.owner === owner).map((a) => a.label);
    if (labels.length === 0) this.fail(`'${name}'이라는 분자가 없어요.`);
    this.fail(`'${name}'에는 '${label}' 원자가 없어요. 있는 원자: ${labels.join(', ')}`);
  }

  ownerOf(name: string): string {
    const anchor = this.w.names.get(name);
    if (anchor) return this.w.atoms.get(anchor)?.owner ?? name;
    return name;
  }

  arrowEnd(word: string): ArrowEnd {
    if (word.endsWith(':lp')) return { kind: 'lp', a: this.atom(word.slice(0, -3)) };
    if (word.includes('~')) {
      const [x, y] = word.split('~');
      return { kind: 'bond', a: this.atom(x), b: this.atom(y) };
    }
    return { kind: 'atom', a: this.atom(word) };
  }

  // ------------------------------------------------------------ steps

  op(cmd: Cmd): void {
    const a = cmd.args;
    if (this.anim) for (const p of this.w.proteins) if (a.includes(p.name)) this.partIn(p.name);
    switch (cmd.op) {
      case 'mol':
      case 'place':
        return this.declare(cmd, true);
      case 'lens':
        return this.lens(cmd);
      case 'note':
        return this.note(a);
      case 'arrow':
        return this.arrow(a);
      case 'transfer':
        return this.transfer(a);
      case 'hop':
        return this.hop(a);
      case 'ligand':
        return this.ligand(a);
      case 'unligand':
        return this.unligand(a);
      case 'light':
        return this.light(a);
      case 'approach':
        return this.approach(a);
      case 'move':
        return this.move(a);
      case 'solvate':
        return this.solvate(a);
      case 'diffuse':
        return this.diffuse(a);
      case 'spread':
        return this.spread(a);
      case 'evaporate':
        return this.evaporate(a);
      case 'condense':
        return this.condense(a);
      case 'dissolve':
        return this.dissolve(a);
      case 'exchange':
        return this.exchange(a);
      case 'leach':
        return this.leach(a);
      case 'rain':
        return this.rain();
      case 'oxidize':
        return this.oxidize(a);
      case 'wire':
        return this.wireOp(a);
      case 'reduce':
        return this.reduce(a);
      case 'bridge':
        return this.bridgeOp(a);
      case 'ensemble':
        return this.ensemble(a);
      case 'precipitate':
        return a[0] === 'using' ? this.precipitateUsing(a) : this.precipitate(a);
      case 'land':
        return this.land(a);
      case 'join':
        return this.join(a);
      case 'leave':
        return this.leave(a);
      case 'freeze':
        return this.freeze(a);
      case 'melt':
        return this.melt(a);
      case 'gas-in':
        return this.condense(a.length ? a : ['CO2']);
      case 'gas-out':
        return this.evaporate(a.length ? a : ['CO2']);
      case 'boil':
        return this.boil(a);
      case 'condensation':
        return this.condensation(a);
      case 'hydrolysis':
        return this.hydrolysis(a);
      case 'repel':
        return this.repel(a);
      case 'bind':
        return this.bind(a);
      case 'cross':
        return this.cross(a);
      case 'pump':
        return this.pump(a);
      case 'osmosis':
        return this.osmosis(a);
      case 'heat':
      case 'cool':
        return this.temperature(cmd.op, a);
      case 'energy':
        return this.energy(a);
      case 'charge':
      case 'discharge':
        return this.shuttle(cmd.op, a);
      case 'sei':
        return this.sei(a);
      case 'wait':
        return;
      case 'crowd':
      case 'crystal':
      case 'metal':
      case 'load':
      case 'scene':
      case 'stage':
        this.fail(`${cmd.op}은(는) 첫 step 앞에 적어야 해요.`);
      default:
        this.fail(`'${cmd.op}'은(는) 모르는 명령이에요. 쓸 수 있는 명령은 안내서(ai-guide.md)에 있어요.`);
    }
  }

  get A(): StepAnim {
    return this.anim!;
  }

  // ------------------------------------------------------------ motion helpers

  /** Atoms that travel with a molecule: the molecule plus solvent shells attached to it. */
  group(ids: string[]): string[] {
    const out = new Set(ids);
    for (const id of ids) {
      for (const sh of this.w.attached.get(id) ?? []) {
        if (this.w.atoms.has(sh)) for (const x of component(this.w, sh)) out.add(x);
      }
    }
    return [...out];
  }

  detach(ids: string[]): void {
    for (const id of ids) this.w.attached.delete(id);
    const set = new Set(ids.flatMap((i) => component(this.w, i)));
    for (const [k, l] of this.w.attached) {
      const kept = l.filter((x) => !set.has(x));
      if (kept.length) this.w.attached.set(k, kept);
      else this.w.attached.delete(k);
    }
  }

  pushKf(id: string, kf: Keyframe): void {
    const tr = this.A.tracks.get(id);
    if (!tr) {
      this.A.tracks.set(id, [kf]);
      return;
    }
    const last = tr[tr.length - 1];
    if (kf.t < last.t - 1e-6) return;
    tr.push(kf);
  }

  /**
   * Move a set of atoms rigidly along a path of the pivot, optionally turning
   * by `rotation` radians, between step times t0 and t1.
   */
  moveGroup(ids: string[], pivot: Vec, path: Vec[], rotation: number, t0: number, t1: number, turnBy = 1, feel?: Feel | Pace, turns?: Pace): void {
    const pts = resample(path, this.magnet ? 40 : 14);
    const total = polyLength(pts) || 1;
    const fr: number[] = [0];
    for (let i = 1; i < pts.length; i++) fr.push(fr[i - 1] + dist(pts[i - 1], pts[i]) / total);
    const pace = this.pace(feel ?? (total < 1.5 ? 'even' : undefined), total, this.weight ? (t1 - t0) * this.secs : 1);
    // Where the pivot is after the fraction f of the way (a little past its end: straight on).
    const along = (f: number): Vec => {
      if (f > 1 && pts.length > 1 && total > 1.5) {
        const n = pts.length - 1;
        return add(pts[n], scale(norm(sub(pts[n], pts[n - 1])), (f - 1) * total));
      }
      for (let i = 1; i < pts.length; i++) {
        if (f <= fr[i] || i === pts.length - 1) {
          const span = fr[i] - fr[i - 1];
          return lerpV(pts[i - 1], pts[i], span > 1e-9 ? clamp((f - fr[i - 1]) / span, 0, 1) : 1);
        }
      }
      return pts[pts.length - 1];
    };
    // Moves start and stop gently: the same stretch of time covers little ground at both ends
    // and most in the middle. The turn is finished after `turnBy` of the way.
    if (feel === 'pull') this.firstHit = Math.min(this.firstHit, t0 + (t1 - t0) * PULL_MEET);
    const N = Math.max(typeof feel === 'function' || (this.magnet && feel) ? 240 : this.plannedMotion ? 120 : 18, pts.length);
    // (magnet: what is thrown spins on a little after it has slowed; what is drawn swings round to what draws it.)
    const span = (t1 - t0) * this.secs, spin = 1.3 * slowing(total, span);
    const turned: Pace | null = turns ? turns : !this.magnet || !rotation ? null : feel === 'push' ? (u) => carried(u * span, spin) / carried(span, spin) : feel === 'pull' && turnBy >= 1 ? this.meeting(total, span).face : null;
    const offsets = ids.map((id) => {
      const at = this.w.atoms.get(id)!;
      return { id, off: sub(at, pivot), start: { x: at.x, y: at.y } };
    });
    for (const { id, off, start } of offsets) {
      const tr = this.A.tracks.get(id);
      if (!tr) {
        if (t0 > 0) this.pushKf(id, { t: 0, x: start.x, y: start.y });
        if (t0 > 0 && this.plannedMotion) this.pushKf(id, { t: t0, x: start.x, y: start.y });
      } else if (tr[tr.length - 1].t < t0) {
        const l = tr[tr.length - 1];
        this.pushKf(id, { t: t0, x: l.x, y: l.y });
      }
      if (this.tight) {
        for (let i = 0; i <= N; i++) {
          const u = i / N;
          const f = pace(u);
          const q = add(along(f), rotate(off, rotation * (turned ? turned(u) : smooth(clamp(f / Math.max(turnBy, 1e-6), 0, 1)))));
          if (i === 0 && this.A.tracks.get(id)?.length) continue;
          this.pushKf(id, { t: t0 + (t1 - t0) * u, x: q.x, y: q.y });
        }
      } else {
        pts.forEach((p, i) => {
          const f = fr[i];
          const t = t0 + (t1 - t0) * smooth(f);
          const q = add(p, rotate(off, rotation * f));
          if (i === 0 && this.A.tracks.get(id)?.length) return;
          this.pushKf(id, { t, x: q.x, y: q.y });
        });
      }
      const fin = add(pts[pts.length - 1], rotate(off, rotation));
      const at = this.w.atoms.get(id)!;
      at.x = fin.x;
      at.y = fin.y;
    }
  }

  /**
   * CompileOptions.weight: along `via` as things go in water, which is not by themselves: something
   * bumps into it, it is knocked on, is slowed, and is bumped again from another side.
   */
  jostle(ids: string[], via: Vec[], t0: number, t1: number, region: Region | null, rotation = 0, wiggle = 1, then?: Onward): void {
    const from = Math.max(t0, Math.min(0.05, t1 * 0.4));
    const most = Math.max(via.length - 1, Math.floor(((t1 - from) * this.secs) / 0.34));
    const lens = via.slice(1).map((p, i) => dist(p, via[i]));
    const total = lens.reduce((s, l) => s + l, 0) || 1;
    const r = Math.max(...ids.map((id) => dist(this.w.atoms.get(id)!, via[0]) + element(this.w.atoms.get(id)!.el).r));
    const way = (): Vec[] => {
      const path: Vec[] = [via[0]];
      lens.forEach((l, i) => {
        // (magnet: nothing knocks it on a leg that begins or ends within what is solid.)
        const solid = this.magnet && region && [via[i], via[i + 1]].some((p) => p.x < region.x - 1 || p.x > region.x + region.w + 1 || p.y < region.y - 1 || p.y > region.y + region.h + 1);
        const n = solid ? 1 : clamp(Math.round(l / 78), 1, Math.max(1, Math.round((most * l) / total)));
        const side = perp(norm(sub(via[i + 1], via[i])));
        for (let k = 1; k < n; k++) {
          const amp = Math.min(46, (0.62 * l) / n) * wiggle * (0.55 + 0.45 * this.rng.next()) * (this.rng.next() < 0.5 ? -1 : 1);
          let q = add(lerpV(via[i], via[i + 1], (k + this.rng.range(-0.22, 0.22)) / n), scale(side, amp));
          if (region) q = { x: clamp(q.x, region.x + 24, region.x + region.w - 24), y: clamp(q.y, region.y + 24, region.y + region.h - 24) };
          path.push(q);
        }
        path.push(via[i + 1]);
      });
      return path;
    };
    // Of a number of ways, the one on which it runs through the least of what is there or on its way as well.
    // (Water that stands about gives way.)
    const mine = new Set(ids);
    // (magnet: what an ion holds round it does not.)
    const held = new Set(this.magnet ? this.standing(mine).map((a) => a.id) : []);
    const moved = [...this.w.atoms.values()].filter((a) => !a.gone && !mine.has(a.id) && (!a.crowd || this.A.tracks.has(a.id) || held.has(a.id)));
    const N = 36;
    const there = moved.map((a) => {
      const read = reader(this.A.tracks.get(a.id), { x: a.x, y: a.y });
      return { r: element(a.el).r, p: Array.from({ length: N + 1 }, (_, i) => ({ ...read(from + ((t1 - from) * i) / N) })) };
    });
    const through = (path: Vec[]): number => {
      const pace = jostled(path).at, pose = this.magnet ? this.tumbling(ids, path, (t1 - from) * this.secs, rotation).pose : null;
      let cost = 0;
      for (let i = 1; i < N; i++) {
        const q = pose ? pose((i / N) * (t1 - from) * this.secs) : polyAt(path, pace(i / N));
        if (this.inEnzyme(q, r)) cost += 2;
        // (Out of the tube of a salt bridge by its mouth.)
        if (this.magnet && this.inTube(q, r - 4) && Math.abs(q.x - via[0].x) > 5) cost += 2;
        for (const o of there) {
          const d = Math.abs(o.p[i].x - q.x) + Math.abs(o.p[i].y - q.y);
          if (d < 1.5 * (r + o.r)) cost += Math.max(0, 1 - dist(o.p[i], q) / (r + o.r + 3));
        }
      }
      return cost;
    };
    let path = way(), least = through(path);
    for (let i = 0; i < 16 && least > 0; i++) {
      const other = way(), cost = through(other);
      if (cost < least) [path, least] = [other, cost];
    }
    if (this.magnet) {
      const { pose, at } = this.tumbling(ids, path, (t1 - from) * this.secs, rotation);
      if (then) {
        const swum = (t1 - from) * this.secs, starts = (then.from - from) * this.secs, go = this.onward(then), last = via.at(-1)!;
        this.tumble(ids, via[0], (s) => {
          const q = pose(Math.min(s, swum)), p = go(s - starts);
          return { x: q.x + p.x - last.x, y: q.y + p.y - last.y, a: q.a + p.a };
        }, from, then.to);
      } else this.tumble(ids, via[0], pose, from, t1);
      path.slice(1).forEach((p, i) => this.knocks.push({ t: from + at[i] / this.secs, at: path[i], dir: norm(sub(p, path[i])), r }));
    } else {
      const { at, knocks } = jostled(path);
      for (const k of knocks) this.knocks.push({ t: from + (t1 - from) * k.u, at: path[k.i], dir: norm(sub(path[k.i + 1], path[k.i])), r });
      this.moveGroup(ids, via[0], path, rotation, from, t1, 1, at);
    }
    const before = this.swims.find((s) => s.ids[0] === ids[0] && Math.abs(s.to - from) < 0.02);
    if (before) before.to = t1;
    else this.swims.push({ ids, from, to: t1 });
  }

  /** Where something is on its way `then`, so many seconds after it has begun. */
  onward(then: Onward): (s: number) => Pose {
    const path = smoothWay(then.path), long = polyLength(path), secs = (then.to - then.from) * this.secs;
    return (s) => {
      const f = then.law(clamp(s, 0, secs)) / Math.max(1e-6, long);
      return { ...(f > 1 ? add(path.at(-1)!, scale(norm(sub(path.at(-1)!, path.at(-2)!)), (f - 1) * long)) : polyAt(path, f)), a: then.aim ? then.aim.by * smooth(clamp(f / Math.max(0.05, then.aim.in), 0, 1)) + (then.turn ?? 0) * clamp((f - then.aim.out) / (1 - then.aim.out), 0, 1) : (then.turn ?? 0) * f };
    };
  }

  /** CompileOptions.magnet: how things that are knocked along `path` go and turn, over `secs` seconds, and when they are knocked (forces.ts, buffeted). */
  tumbling(ids: string[], path: Vec[], secs: number, turn: number, tau?: number[]): { pose: (s: number) => Pose; at: number[] } {
    const rng = new Rng(`tumble ${[...ids].sort()[0]} ${this.A.index}`);
    const legs = path.slice(1).map((p, i) => dist(p, path[i]));
    // (A longer run took a harder knock: it takes longer, but not in proportion. After the last one there is time to come to rest.)
    const share = legs.map((l, i) => Math.sqrt(l + 4) * (i === legs.length - 1 ? 1.5 : 1)), sum = share.reduce((m, x) => m + x, 0);
    const at = [0];
    for (const x of share) at.push(at[at.length - 1] + (x / sum) * secs);
    const wide = this.breadth(ids);
    const spins = legs.map((l) => (ids.length < 2 ? 0 : (rng.next() < 0.5 ? -1 : 1) * clamp((rng.range(0.25, 0.5) * l) / wide, 0.2, 1.5)));
    return { pose: buffeted(path, at, tau ?? legs.map((_, i) => clamp(0.58 * (at[i + 1] - at[i]), 0.16, 0.56)), turn, spins), at };
  }

  /** How far from its middle the weight of a body lies, px (its radius of gyration, and a little: nothing spins like a top). */
  breadth(ids: string[]): number {
    const atoms = ids.map((id) => this.w.atoms.get(id)!);
    const W = atoms.reduce((s, a) => s + weightOf(a.el), 0);
    const c = atoms.reduce((s, a) => add(s, scale(a, weightOf(a.el) / W)), { x: 0, y: 0 });
    return 8 + Math.sqrt(atoms.reduce((s, a) => s + (weightOf(a.el) / W) * dist(a, c) ** 2, 0));
  }

  /** Move a set of atoms as one body, from now on, as `pose` has it (seconds since t0 → where its `pivot` is, and how far it has turned). */
  tumble(ids: string[], pivot: Vec, pose: (s: number) => Pose, t0: number, t1: number): void {
    const N = Math.max(60, Math.round((t1 - t0) * this.secs * 90));
    const way = Array.from({ length: N + 1 }, (_, i) => pose(((i / N) * (t1 - t0)) * this.secs));
    for (const id of ids) {
      const a = this.w.atoms.get(id)!, off = sub(a, pivot), tr = this.A.tracks.get(id);
      if (!tr) {
        if (t0 > 0) this.pushKf(id, { t: 0, x: a.x, y: a.y });
      } else if (tr[tr.length - 1].t < t0) this.pushKf(id, { t: t0, x: tr[tr.length - 1].x, y: tr[tr.length - 1].y });
      way.forEach((p, i) => {
        if (i === 0 && this.A.tracks.get(id)?.length && this.A.tracks.get(id)!.at(-1)!.t >= t0) return;
        this.pushKf(id, { t: t0 + ((t1 - t0) * i) / N, ...add(p, rotate(off, p.a)) });
      });
      Object.assign(a, add(way[N], rotate(off, way[N].a)));
    }
  }
  /** What swims in this step, and from when to when (jostle). */
  swims: { ids: string[]; from: number; to: number }[] = [];

  /** CompileOptions.flow: those that swim push each other off instead of going through each other (body.ts, shunned). */
  shun(): void {
    const swim = this.swims.filter((s) => s.ids.every((id) => this.w.atoms.has(id) && this.A.tracks.has(id)));
    // (A piece of a solid that stays where it is does not give at all: what swims goes round it.)
    const solid = [...this.w.crystals.values()].filter((ids) => ids.length && ids.every((id) => this.w.atoms.has(id) && !this.A.tracks.has(id) && !this.w.atoms.get(id)!.gone));
    if (!swim.length || swim.length + solid.length < 2) return;
    const atom = (id: string) => this.w.atoms.get(id)!;
    const off = shunned([...swim, ...solid.map((ids) => ({ ids, from: 0, to: 1 }))].map((s, i) => ({
      ids: s.ids, from: s.from, to: s.to,
      r: s.ids.map((id) => element(atom(id).el).r),
      read: s.ids.map((id) => reader(this.A.tracks.get(id), atom(id))),
      weight: i < swim.length ? s.ids.reduce((sum, id) => sum + weightOf(atom(id).el), 0) : 1e9,
    })), this.secs, (p, reach, now) => {
      const b = this.roomFor(now, reach);
      const over = (q: Vec) => Math.max(0, b.x0 - q.x, q.x - b.x1) + Math.max(0, b.y0 - q.y, q.y - b.y1);
      return over(p) - over(now);
    }, this.magnet ? 240 : undefined);
    swim.forEach((s, i) => s.ids.forEach((id) => {
      for (const kf of this.A.tracks.get(id)!) {
        const d = off[i](kf.t);
        kf.x += d.x;
        kf.y += d.y;
      }
    }));
  }

  /**
   * CompileOptions.weight: a body is hit at `at` along `dir` at the moment `hit`. The lighter it is the
   * more it gives; hit off its middle it turns as well; it rings and is soon still.
   */
  blow(ids: string[], at: Vec, dir: Vec, hit: number, strength = 1): void {
    const atoms = ids.map((id) => this.w.atoms.get(id)).filter((a): a is Atom => !!a);
    if (!atoms.length || hit >= 1) return;
    const W = atoms.reduce((s, a) => s + weightOf(a.el), 0);
    const readers = atoms.map((a) => reader(this.A.tracks.get(a.id), { x: a.x, y: a.y }));
    const centre = (t: number): Vec => {
      let x = 0, y = 0;
      atoms.forEach((a, i) => {
        const p = readers[i](t), w = weightOf(a.el) / W;
        x += p.x * w;
        y += p.y * w;
      });
      return { x, y };
    };
    // (magnet: one that is on its way already is not struck besides; and a blow is one swing, not the trembling of a spring.)
    if (this.magnet && this.thrownOff.has(atoms[0].id)) return;
    const secs = this.A.duration;
    const end = Math.min(1, hit + (this.magnet ? 0.8 : 0.62) / secs);
    const c0 = centre(hit);
    const K2 = 90 + atoms.reduce((s, a, i) => { const p = readers[i](hit); return s + (weightOf(a.el) / W) * ((p.x - c0.x) ** 2 + (p.y - c0.y) ** 2); }, 0);
    const amp = 7 * strength * Math.pow(2.4 / (1 + W), 0.6);
    const arm = (at.x - c0.x) * dir.y - (at.y - c0.y) * dir.x;
    const turn = clamp((amp * arm) / K2, -0.2, 0.2);
    const beat = 20 / Math.sqrt(1 + W / 14);
    const ring = (t: number): number => {
      const x = (t - hit) / (end - hit);
      if (this.magnet && x > 0 && x < 1) {
        const s = (this.clock(t) - this.clock(hit)) / (0.085 * Math.sqrt(1 + W / 14));
        return s * Math.exp(1 - s) * (1 - x);
      }
      return x <= 0 || x >= 1 ? 0 : Math.exp((-(t - hit) * secs) / 0.13) * Math.sin(beat * (t - hit) * secs) * (1 - x);
    };
    const N = 90;
    const grid = Array.from({ length: N + 1 }, (_, i) => hit + ((end - hit) * i) / N);
    // (In the stretch that is shown slowly, finely.)
    if (this.magnet && this.slowEnd > hit) grid.push(...Array.from({ length: 60 }, (_, i) => hit + ((this.slowEnd - hit) * (i + 0.5)) / 60));
    grid.sort((p, q) => p - q);
    const middle = reader(grid.map((t) => ({ t, ...centre(t) })), c0);
    for (const a of atoms) {
      const tr = this.A.tracks.get(a.id) ?? [{ t: 0, x: a.x, y: a.y }];
      const times = [...new Set([...tr.map((k) => k.t), ...grid])].sort((p, q) => p - q);
      const own = reader(tr, a);
      this.A.tracks.set(a.id, times.map((t) => {
        const p = own(t), g = ring(t);
        if (!g) return { t, x: p.x, y: p.y };
        const c = middle(t);
        return { t, ...add(add(c, rotate(sub(p, c), turn * g)), scale(dir, amp * g)) };
      }));
    }
  }

  /** CompileOptions.weight: what hangs on an atom by one bond lags behind it, overshoots and trembles to rest (body.ts, wagged). */
  followThrough(before: World, not: (id: string) => boolean): void {
    const A = this.A;
    const fixed = new Set([...this.w.crystals.values()].flat());
    const heavy = [...this.w.atoms.values()].filter((a) => !a.gone);
    // (magnet: by the time that is seen: what goes slowly in the slow stretch drags nothing after it.)
    const seen = this.magnet && A.slow?.length ? seenTime(A) : null, all = seen ? seen.at(1) : A.duration;
    const when = seen ? (u: number) => seen.back(u * all) : (u: number) => u, back = seen ? (t: number) => seen.at(t) / all : (t: number) => t;
    const held = (w: World, id: string, own: Set<string>): boolean => {
      const at = w.atoms.get(id)!;
      return heavy.some((o) => {
        if (own.has(o.id) || (o.crowd && o.el === 'H')) return false;
        const b = w.atoms.get(o.id);
        return !!b && dist(at, b) < element(at.el).r + element(b.el).r + 15 && !b.crowd;
      });
    };
    for (const [id, at] of this.w.atoms) {
      if (at.el !== 'H' || fixed.has(id) || not(id) || (this.magnet && this.thrownOff.has(id))) continue;
      const was = before.atoms.has(id) ? neighbors(before, id) : [], now = neighbors(this.w, id);
      if (was.length !== 1 || now.length !== 1 || was[0].id !== now[0].id) continue;
      const parent = now[0].id;
      const pt = A.tracks.get(parent), tr = A.tracks.get(id);
      if (!pt || !tr || fixed.has(parent)) continue;
      const own = new Set(component(this.w, id));
      // (What it is held to, or is drawn against, does not let it swing.)
      if (held(before, id, new Set([...component(before, id)])) || held(this.w, id, own)) continue;
      const P0 = before.atoms.get(parent)!;
      const [byParent, byOwn] = [reader(pt, P0), reader(tr, at)];
      const swing = wagged((u) => byParent(when(u)), (u) => byOwn(when(u)), all);
      if (!swing) continue;
      const n = swing.length - 1;
      const times = [...new Set([...tr.map((k) => k.t), ...Array.from({ length: Math.ceil(n / 3) + 1 }, (_, i) => when(Math.min(1, (i * 3) / n)))])].sort((p, q) => p - q);
      const p = reader(pt, P0), c = reader(tr, at);
      A.tracks.set(id, times.map((t) => {
        const o = { ...p(t) }, q = c(t);
        const x = clamp(back(t), 0, 1) * n, i = Math.min(n - 1, Math.floor(x));
        return { t, ...add({ x: o.x, y: o.y }, rotate(sub(q, o), lerp(swing[i], swing[i + 1], x - i))) };
      }));
    }
  }

  /**
   * CompileOptions.weight: small ions and molecules that only stand by in this step: nothing is done to them, and
   * nothing holds them. They give way as the water does.
   */
  bystanders(): string[][] {
    const held = new Set([...this.w.crystals.values()].flat());
    for (const s of this.w.sites) if (s.occupant) held.add(s.occupant);
    for (const [id, l] of this.w.attached) if (l.length) held.add(id);
    for (const l of this.w.left ?? []) if (l.with) held.add(l.with);
    for (const id of this.seated()) held.add(id);
    for (const id of [...this.A.focus, ...this.touched, ...this.causalMotion, ...this.A.appear, ...this.A.tracks.keys()]) held.add(id);
    for (const p of this.A.pulls ?? []) [p.a, p.b].forEach((id) => held.add(id));
    for (const { target: g } of this.A.notes) {
      if (g.kind === 'atom' || g.kind === 'lp') held.add(g.id);
      else if (g.kind === 'bond') [g.a, g.b].forEach((id) => held.add(id));
      else if (g.kind === 'group') g.ids.forEach((id) => held.add(id));
    }
    return allComponents(this.w).filter((c) => c.length <= 5 && !c.some((id) => {
      const a = this.w.atoms.get(id)!;
      return a.crowd || a.gone || a.sei || a.lattice || held.has(id);
    }));
  }

  /**
   * CompileOptions.weight: from `from` over `outside` to `goal`, bent to the side if something dissolved stands in the
   * straight way (what is being gone to, `own`, does not count).
   */
  openWay(from: Vec, outside: Vec, goal: Vec, own: Set<string>): Vec[] {
    const all = this.standing(own);
    outside = { x: clamp(outside.x, 26, this.stage.width - 26), y: clamp(outside.y, 26, this.stage.height - 26) };
    const side = perp(norm(sub(outside, from)));
    let best = [from, outside, goal], least = Infinity;
    for (const by of [0, 28, -28, 54, -54, 82, -82, 115, -115]) {
      const path = by ? [...rounded([from, add(lerpV(from, outside, 0.5), scale(side, by)), outside], 2), goal] : [from, outside, goal];
      let cost = Math.abs(by) * 0.12;
      const arrives = 1 - dist(outside, goal) / Math.max(1, polyLength(path));
      for (let i = 1; i < 24; i++) {
        const p = polyAt(path, i / 24);
        for (const a of all) if (i / 24 < arrives || !own.has(a.id)) cost += Math.max(0, element(a.el).r + 21 - dist(a, p));
      }
      if (cost < least - 1e-6) [best, least] = [path, cost];
    }
    return best;
  }

  /** CompileOptions.magnet: water that is drawn to `comp`, all of it at once (forces.ts, gathered). Times are parts of the step. */
  /** (`choosy`: only what gets there in time and in nobody's way. Gives those that come.) */
  drawWater(comp: string[], waters: { ids: string[]; pose: { pivot: Vec; goal: Vec; rot: number }; u: Vec; t0: number; t1: number }[], choosy = false): string[][] {
    if (!waters.length) return [];
    const from = Math.min(...waters.map((w) => w.t0)), to = Math.max(...waters.map((w) => w.t1));
    const all: (typeof this.draws)[number] = { comp, from, to, waters: waters.map((w) => ({
      ids: w.ids, off: w.ids.map((id) => sub(this.w.atoms.get(id)!, w.pose.pivot)), path: this.inward(w.pose.pivot, w.pose.goal, w.u, comp), turn: w.pose.rot, side: angleOf(w.u), t0: w.t0, t1: w.t1,
    })) };
    this.firstHit = Math.min(this.firstHit, lerp(from, to, PULL_MEET));
    this.waterDrawn(all, true, choosy);
    if (all.waters.length) this.draws.push(all);
    return all.waters.map((w) => w.ids);
  }
  /** (magnet) The water that is drawn to something in this step, and how it goes (drawWater). */
  draws: { comp: string[]; from: number; to: number; waters: { ids: string[]; off: Vec[]; path: Vec[]; turn: number; side: number; t0: number; t1: number }[] }[] = [];

  /** The way of water that is drawn (forces.ts, gathered). `first`: not only over again, from where it has been pushed to since. */
  waterDrawn(draw: (typeof this.draws)[number], first: boolean, choosy = false): void {
    const { comp, from, to, waters } = draw, A = this.A, mine = new Set(waters.flatMap((w) => w.ids));
    const drift = new Set(this.adrift().flat()), secs = (to - from) * this.secs;
    const things = [...this.w.atoms.values()].filter((a) => !a.gone && !mine.has(a.id) && !drift.has(a.id)).map((a) => {
      const read = reader(A.tracks.get(a.id), { x: a.x, y: a.y });
      return { r: element(a.el).r, read: (s: number) => read(from + s / this.secs), still: !A.tracks.get(a.id)?.length };
    });
    const lead = this.w.atoms.get(anchorOf(this.w, comp))!, way = reader(A.tracks.get(lead.id), { x: lead.x, y: lead.y }), rest = way(to);
    const end = { x: rest.x, y: rest.y };
    const come = (swaps: boolean, side: number) => gathered(waters.map((w) => ({
      off: w.off, r: w.ids.map((id) => element(this.w.atoms.get(id)!.el).r),
      path: w.path, turn: w.turn, from: (w.t0 - from) * this.secs, to: (w.t1 - from) * this.secs, side: w.side,
    })), (s) => { const p = way(from + s / this.secs); return { x: p.x - end.x, y: p.y - end.y }; }, things, secs, comp.length === 1 ? end : null, swaps, side);
    // (If they get into each other's way they go round on the other side, or each to its own place.)
    let best = come(first, 0);
    for (const [swaps, side] of [[first, 1], [first, -1], ...(first ? [[false, 0], [false, 1], [false, -1]] as const : [])] as const) {
      if (best.mess < 40) break;
      const other = come(swaps, side);
      if (other.mess < 0.7 * best.mess) best = other;
    }
    if (choosy) {
      const worst = best.amiss.reduce((m, x, i) => (x > best.amiss[m] ? i : m), 0);
      if (best.amiss[worst] > 40) {
        waters.splice(worst, 1);
        if (waters.length) this.waterDrawn(draw, first, true);
        return;
      }
    }
    const { poses } = best;
    if (!first) {
      waters.forEach((w, g) => w.ids.forEach((id, i) => {
        const tr = A.tracks.get(id)!, N = poses[g].length - 1;
        A.tracks.set(id, [...tr.filter((k) => k.t < from - 1e-6), ...poses[g].map((p, n) => ({ t: lerp(from, to, n / N), ...add(p, rotate(w.off[i], p.a)) })), ...tr.filter((k) => k.t > to + 1e-6)]);
      }));
      return;
    }
    waters.forEach((w, g) => {
      const N = poses[g].length - 1;
      if (best.place[g] !== g) {
        // (It has taken another's place.)
        const { at, side } = best.ends[g];
        [w.path, w.turn, w.side] = [this.inward(w.path[0], at, fromAngle(side), comp), at.a, side];
      }
      for (const id of w.ids) {
        const at = this.w.atoms.get(id)!, off = w.off[w.ids.indexOf(id)], tr = A.tracks.get(id), here = tr?.[tr.length - 1] ?? { x: at.x, y: at.y };
        if (!tr) this.pushKf(id, { t: 0, x: here.x, y: here.y });
        if (from > 0) this.pushKf(id, { t: from, x: here.x, y: here.y });
        poses[g].forEach((p, i) => {
          if (!i) return;
          const q = add(p, rotate(off, p.a));
          this.pushKf(id, { t: lerp(from, to, i / N), x: q.x, y: q.y });
        });
        const fin = add(poses[g][N], rotate(off, poses[g][N].a));
        at.x = fin.x;
        at.y = fin.y;
      }
    });
  }

  /** Which of the water goes to which place, so that no two have to pass each other: the least of all their ways, squared. */
  shared(waters: string[][], targets: { pos: Vec; u: Vec; mode: 'O' | 'H' }[]): string[][] {
    if (waters.length !== targets.length || waters.length > 6) return waters;
    const cost = waters.map((w) => targets.map((tg) => { const p = this.waterPose(w, tg); return dist(p.pivot, p.goal) ** 2; }));
    let best = waters.map((_, i) => i), least = Infinity;
    const go = (order: number[], sum: number) => {
      if (sum >= least) return;
      if (order.length === waters.length) { best = order; least = sum; return; }
      for (let w = 0; w < waters.length; w++) if (!order.includes(w)) go([...order, w], sum + cost[w][order.length]);
    };
    go([], 0);
    return best.map((w) => waters[w]);
  }

  /** What water that is drawn somewhere has to go round: all but the water that is free; (magnet) also what an ion holds round it. */
  standing(but: Set<string>): Atom[] {
    const held = new Set<string>();
    if (this.magnet) for (const l of this.w.attached.values()) for (const id of l) if (this.w.atoms.has(id)) for (const x of component(this.w, id)) held.add(x);
    return [...this.w.atoms.values()].filter((a) => !a.gone && (!a.crowd || (held.has(a.id) && !but.has(a.id))));
  }

  /** CompileOptions.magnet: straight to where it is drawn, unless something stands there: then round it, and in along `u` from outside. */
  inward(from: Vec, goal: Vec, u: Vec, own: string[]): Vec[] {
    const mine = new Set(own), all = this.standing(mine);
    const free = Array.from({ length: 21 }, (_, i) => i / 20).every((f) => all.every((a) => {
      const p = lerpV(from, goal, f);
      return dist(a, p) > element(a.el).r + 19 || dist(a, p) > dist(a, from) - 1 || (mine.has(a.id) && dist(a, p) >= dist(a, goal) - 2);
    }));
    if (free) return [from, goal];
    // (Not far round about to where it is all but there already: it is pushed past what is in its way.)
    const round = smoothWay(this.openWay(from, add(goal, scale(u, 42)), goal, mine));
    return polyLength(round) > 2.2 * dist(from, goal) + 50 ? [from, goal] : round;
  }

  /** CompileOptions.weight: is this molecule of the background, and nothing has a hold of it? */
  adrift(): string[][] {
    const attached = new Set<string>();
    for (const l of this.w.attached.values()) for (const a of l) if (this.w.atoms.has(a)) component(this.w, a).forEach((x) => attached.add(x));
    const fixed = new Set([...this.w.crystals.values()].flat());
    return allComponents(this.w).filter((c) => this.w.atoms.get(c[0])!.crowd &&
      !c.some((x) => attached.has(x) || fixed.has(x) || this.causalMotion.has(x) || this.anim?.tracks.has(x) || this.anim?.appear.has(x) || this.w.atoms.get(x)!.gone || this.w.atoms.get(x)!.sei));
  }

  /** Where the middle of something that is at `p` and reaches so far may go: on this side of the surface, of the membrane and of what is solid. */
  roomFor(p: Vec, reach: number): { x0: number; x1: number; y0: number; y1: number } {
    const st = this.stage;
    const b = { x0: 15 + reach, x1: st.width - 15 - reach, y0: 15 + reach, y1: st.height - 15 - reach };
    if (st.surfaceY !== undefined) {
      if (p.y > st.surfaceY) b.y0 = st.surfaceY + 16;
      else b.y1 = st.surfaceY - 16;
    }
    // (What is between two electrodes stays between them.)
    if (this.magnet && st.battery && p.x > st.battery.anodeFace && p.x < st.battery.cathodeFace) {
      b.x0 = Math.max(b.x0, st.battery.anodeFace + reach + 4);
      b.x1 = Math.min(b.x1, st.battery.cathodeFace - reach - 4);
      b.y0 = Math.max(b.y0, st.battery.top + reach);
      b.y1 = Math.min(b.y1, st.battery.bottom - reach);
    }
    const mb = st.membrane;
    if (mb) {
      if (p.y < (mb.y0 + mb.y1) / 2) b.y1 = Math.min(b.y1, mb.y0 - 22);
      else b.y0 = Math.max(b.y0, mb.y1 + 22);
      // (The head of an ATP synthase is solid: whatever is beside or below it stays there.)
      if (p.y > mb.y1) for (const e of this.w.proteins) {
        if (e.kind !== 'synthase') continue;
        const h = pressOf(e.x, mb).box;
        const [left, right, below] = [h.x - p.x, p.x - (h.x + h.w), p.y - (h.y + h.h)];
        if (below >= Math.max(left, right)) b.y0 = Math.max(b.y0, h.y + h.h + reach + 8);
        else if (left > right) b.x1 = Math.min(b.x1, h.x - reach);
        else b.x0 = Math.max(b.x0, h.x + h.w + reach);
      }
    }
    return b;
  }

  /** CompileOptions.weight: the water about gives way to all that moves in this step (body.ts, yielded). */
  giveWay(): Set<string> {
    const A = this.A;
    const free = [...this.adrift(), ...this.bystanders()];
    // (magnet: water that something will draw to it later in the step stands about like the rest until then.)
    const later = this.magnet ? this.drawnLater() : [], water = [...free, ...later.map((l) => l.ids)];
    const out = new Set<string>();
    if (!water.length) return out;
    const mine = new Set(free.flat());
    const disc = (a: Atom): Disc => ({ id: a.id, el: a.el, x: a.x, y: a.y });
    for (const l of later) l.start = l.ids.map((id) => ({ ...disc(this.w.atoms.get(id)!), ...trackPos(A.tracks.get(id)!, 0) }));
    const others: Parameters<typeof yielded>[0]['others'] = [...this.w.atoms.values()].filter((a) => !mine.has(a.id) && (!a.gone || (this.magnet && A.tracks.get(a.id)?.length && A.before.atoms.has(a.id) && !A.before.atoms.get(a.id)!.gone))).map((a) => {
      const l = later.find((x) => x.ids.includes(a.id)), r = element(a.el).r;
      return { disc: disc(a), track: A.tracks.get(a.id), ...(l ? { size: (t: number) => (t < l.from ? 0 : r) } : {}) };
    });
    // A bubble pushes the water off as it grows, and goes up through it; once it has burst there is nothing there.
    A.bubbles.forEach((b, i) => {
      const at = (t: number) => clamp((t - b.t0) / (b.t1 - b.t0), 0, 1);
      others.push({
        disc: { id: `bubble${i}`, el: 'O', ...b.p0 },
        track: Array.from({ length: 121 }, (_, n) => ({ t: n / 120, ...lerpV(b.p0, b.p1, bubbleRise((at(n / 120) - 0.3) / 0.7, b.lifted)) })),
        size: (t) => (t >= b.t1 ? 0 : 6 + (b.r - 6) * clamp(at(t) / 0.3, 0, 1)),
      });
    });
    const pushed = (stay: typeof later) => yielded({
      water: [...free.map((c) => c.map((id) => disc(this.w.atoms.get(id)!))), ...stay.map((l) => l.start)],
      ...(stay.length ? { until: [...free.map(() => undefined), ...stay.map((l) => l.from)], till: Math.max(...stay.map((l) => l.from)) } : {}),
      others,
      secs: A.duration,
      knocks: this.knocks,
      box: (p, reach) => this.roomFor(p, reach),
      ...(this.magnet ? { charges: this.chargesIn(), walls: this.stage.membrane ? this.w.proteins.filter((p) => p.kind === 'synthase').map((p) => pressOf(p.x, this.stage.membrane!).box) : [] } : {}),
    });
    let got = pushed(later);
    const again = new Set<(typeof this.draws)[number]>();
    for (const l of later) {
      const g = got.find((x) => x.ids[0] === l.ids[0]);
      if (!g) continue;
      // From where it has been pushed to it goes over into its own way.
      const was = l.ids.map((id) => trackPos(A.tracks.get(id)!, l.from)), is = l.ids.map((id) => trackPos(g.tracks.get(id)!, l.from));
      const mid = (p: Vec[]) => scale(p.reduce((s, q) => add(s, q), { x: 0, y: 0 }), 1 / p.length), by = sub(mid(is), mid(was));
      const turn = l.ids.length > 1 ? signedAng(angleOf(sub(was[1], was[0])), angleOf(sub(is[1], is[0]))) : 0, over = Math.max(0.35 / A.duration, 0.75 * (l.to - l.from));
      const own = l.ids.map((id) => A.tracks.get(id)!), times = own[0].map((k) => k.t).filter((t) => t > l.from + 1e-6);
      l.ids.forEach((id, i) => {
        const tr = g.tracks.get(id)!.filter((k) => k.t < l.from - 1e-6);
        tr.push({ t: l.from, x: is[i].x, y: is[i].y });
        for (const t of times) {
          const c = mid(own.map((o) => trackPos(o, t))), f = 1 - smooth(clamp((t - l.from) / over, 0, 1));
          const p = add(add(c, rotate(sub(trackPos(own[i], t), c), turn * f)), scale(by, f));
          tr.push({ t, x: p.x, y: p.y });
        }
        l.done.set(id, tr);
      });
      const draw = this.draws.find((d) => d.waters.some((w) => w.ids[0] === l.ids[0])), w = draw?.waters.find((x) => x.ids[0] === l.ids[0]);
      for (const [id, tr] of l.done) A.tracks.set(id, w ? [...tr.filter((k) => k.t <= draw!.from), ...own[l.ids.indexOf(id)].filter((k) => k.t > draw!.from)] : tr);
      if (!w) continue;
      // Its way to what draws it begins from there.
      const now = w.ids.map((id) => trackPos(A.tracks.get(id)!, draw!.from - 1e-6)), a = w.ids.length > 1 ? signedAng(angleOf(sub(w.off[1], w.off[0])), angleOf(sub(now[1], now[0]))) : 0;
      w.off = w.off.map((o) => rotate(o, a));
      w.turn = Math.atan2(Math.sin(w.turn - a), Math.cos(w.turn - a));
      const pivot = sub(now[0], w.off[0]), rest = (i: number) => dist(pivot, w.path[i]) + polyLength(w.path.slice(i));
      const on = w.path.map((_, i) => i).slice(1).reduce((m, i) => (rest(i) < rest(m) - 0.5 ? i : m), w.path.length - 1);
      w.path = [pivot, ...w.path.slice(on)];
      again.add(draw!);
    }
    for (const d of again) this.waterDrawn(d, false);
    if (later.length) {
      // (And now all the rest, which has seen where these go.)
      for (const o of others) if (this.w.atoms.has(o.disc.id)) [o.track, o.size] = [A.tracks.get(o.disc.id), undefined];
      got = pushed([]);
    }
    for (const { ids, tracks } of got) for (const id of ids) {
      const tr = tracks.get(id)!;
      A.tracks.set(id, tr);
      const last = tr[tr.length - 1];
      Object.assign(this.w.atoms.get(id)!, { x: last.x, y: last.y });
      out.add(id);
    }
    return out;
  }

  /** (magnet) Free water that is drawn somewhere later in this step: from when, and till when it is on its way. */
  drawnLater(): { ids: string[]; from: number; to: number; start: Disc[]; done: Map<string, Keyframe[]> }[] {
    const A = this.A, held = new Set<string>();
    for (const l of A.before.attached.values()) for (const id of l) if (A.before.atoms.has(id)) for (const x of component(A.before, id)) held.add(x);
    return allComponents(this.w).flatMap((ids) => {
      if (!this.w.atoms.get(ids[0])!.crowd || formulaOf(this.w, ids) !== 'H2O') return [];
      if (ids.some((id) => held.has(id) || A.appear.has(id) || !A.before.atoms.has(id) || !(A.tracks.get(id)?.length) || this.w.atoms.get(id)!.gone)) return [];
      let from = 1, to = 0;
      for (const id of ids) {
        const tr = A.tracks.get(id)!, i = tr.findIndex((k) => dist(k, tr[0]) > 0.05);
        let j = tr.length - 1;
        while (j > 0 && dist(tr[j], tr[tr.length - 1]) <= 0.5) j--;
        if (i > 0) from = Math.min(from, tr[i - 1].t);
        else if (i === 0) from = 0;
        to = Math.max(to, tr[j].t);
      }
      from = Math.min(from, this.draws.find((d) => d.waters.some((w) => w.ids[0] === ids[0]))?.from ?? 1);
      return from * A.duration > 0.2 && from < 1 ? [{ ids, from, to: Math.max(to, from), start: [], done: new Map() }] : [];
    });
  }

  /** (magnet) The charges in this step that turn the water round about: whose they are, and how large, as time goes by. */
  chargesIn(): Map<string, (t: number) => number> {
    const out = new Map<string, (t: number) => number>(), A = this.A, at = A.strike ?? A.phase?.b1 ?? 0;
    for (const [id, a] of this.w.atoms) {
      if (a.crowd || a.gone) continue;
      const was = A.before.atoms.get(id), q0 = was && !was.crowd ? formalCharge(A.before, was) : 0, q1 = formalCharge(this.w, a);
      if (q0 || q1) out.set(id, (t) => (t < at ? q0 : q1));
    }
    return out;
  }

  /** 회전하는 분자 전체를 원자 반지름으로 검사한 뒤 우회 경로를 고른다. */
  clearRoute(ids: string[], pivot: Vec, goal: Vec, rotation: number, t0: number, t1: number,
    original: { path: Vec[]; turnBy: number }, feel?: Feel): { path: Vec[]; turnBy: number } {
    const moving = ids.map((id) => ({ off: sub(this.w.atoms.get(id)!, pivot), r: element(this.w.atoms.get(id)!.el).r }));
    const obstacles = [...this.w.atoms.values()].filter((a) => !ids.includes(a.id) && !a.crowd && !a.gone);
    const clear = (path: Vec[], turnBy: number): boolean => {
      const pts = resample(path, 14);
      const count = Math.max(120, pts.length);
      let previous: Vec[] | null = null;
      for (let i = 0; i <= count; i++) {
        const u = i / count, f = Math.min(1, this.pace(feel, polyLength(pts))(u));
        const center = polyAt(pts, f);
        const angle = rotation * smooth(clamp(f / turnBy, 0, 1));
        const positions = moving.map((a) => add(center, rotate(a.off, angle)));
        for (let j = 0; j < moving.length; j++) for (const o of obstacles) {
          const tr = this.A.tracks.get(o.id);
          const at = (v: number) => tr ? trackPos(tr, t0 + (t1 - t0) * v) : o;
          const min = moving[j].r + element(o.el).r - 0.5;
          if (dist(positions[j], at(u)) < min) return false;
          // 실제 렌더러가 직선 보간하는 표본 사이도 확인한다.
          if (previous && dist(lerpV(previous[j], positions[j], 0.5), at((i - 0.5) / count)) < min) return false;
        }
        previous = positions;
      }
      return true;
    };
    if (clear(original.path, original.turnBy)) return original;
    const candidates: { path: Vec[]; turnBy: number; length: number }[] = [];
    for (const radius of [60, 110, 180]) for (let i = 0; i < 16; i++) {
      const offset = fromAngle(i * Math.PI / 8, radius);
      for (const points of [[pivot, add(lerpV(pivot, goal, 0.5), offset), goal],
        [pivot, add(pivot, offset), add(goal, offset), goal]]) {
        const path = rounded(points, 3);
        const length = polyLength(path);
        for (const turnBy of [0.2, 0.5, 0.8, 1]) candidates.push({ path, turnBy, length });
      }
    }
    candidates.sort((a, b) => a.length - b.length);
    for (const candidate of candidates) if (clear(candidate.path, candidate.turnBy)) return candidate;
    // 정해진 후보만 비교하므로 모든 입력에서 충돌 없는 경로를 보장하지는 않는다.
    return original;
  }

  /** Random-looking walk from p0 to p1 (for diffusion), kept inside a region. */
  wander(p0: Vec, p1: Vec, r: Region | null, wiggle = 1): Vec[] {
    const n = 12;
    const pts: Vec[] = [p0];
    const amp = Math.min(48, dist(p0, p1) / 5 + 16) * wiggle;
    for (let i = 1; i < n; i++) {
      const base = lerpV(p0, p1, i / n);
      let q = { x: base.x + this.rng.range(-amp, amp), y: base.y + this.rng.range(-amp, amp) };
      if (r) q = { x: clamp(q.x, r.x + 24, r.x + r.w - 24), y: clamp(q.y, r.y + 24, r.y + r.h - 24) };
      pts.push(q);
    }
    pts.push(p1);
    // Round the corners (three times): a particle drifts, it does not turn on the spot, and the trail it
    // leaves should read as one path rather than a zigzag.
    let out = pts;
    for (let pass = 0; pass < 3; pass++) {
      const next: Vec[] = [out[0]];
      for (let i = 0; i + 1 < out.length; i++) {
        next.push(lerpV(out[i], out[i + 1], 0.25), lerpV(out[i], out[i + 1], 0.75));
      }
      next.push(out[out.length - 1]);
      out = next;
    }
    return out;
  }

  focus(ids: string[]): void {
    for (const id of ids) this.A.focus.add(id);
  }

  /** Mark a whole molecule as the subject of a step (one ring on its main atom). */
  focusMol(ids: string[]): void {
    this.A.focus.add(anchorOf(this.w, ids));
  }

  // ------------------------------------------------------------ ops: notes & bonds

  note(a: string[]): void {
    const [ref, text] = a;
    if (!ref || text === undefined) this.fail('note는 이렇게 적어요: note w.O:lp "비공유 전자쌍"');
    const target = this.noteTarget(ref);
    if (target) this.A.notes.push({ target, text });
  }

  /** Null: it names a part of an electron transport chain that is not drawn here. */
  noteTarget(ref: string): NoteTarget | null {
    if (ref.endsWith(':lp')) {
      const id = this.w.atoms.has(ref.slice(0, -3)) ? ref.slice(0, -3) : this.atom(ref.slice(0, -3));
      if (this.w.atoms.get(id)!.lp === 0) this.fail(`${ref.slice(0, -3)}에는 비공유 전자쌍이 없어요.`);
      return { kind: 'lp', id };
    }
    if (ref.includes('~')) {
      const [x, y] = ref.split('~');
      const ia = this.atom(x);
      const ib = this.atom(y);
      if (!getBond(this.w, ia, ib)) this.fail(`${x}와 ${y}는 결합해 있지 않아요.`);
      return { kind: 'bond', a: ia, b: ib };
    }
    // (e.e-, e.O1: where the electrons of an electron transport chain come in, and the O that draws them. Drawn without those, the protein itself.)
    const chain = this.stage.membrane && this.w.proteins.find((p) => p.kind === 'pump' && ref.startsWith(`${p.name}.`) && !this.w.names.has(p.name));
    if (chain && this.w.atoms.has(ref)) return { kind: 'atom', id: ref };
    if (chain) {
      const m = this.stage.membrane!;
      if (!/^(e-|O\d+)$/.test(ref.slice(chain.name.length + 1)) || (chain.relay && !ref.endsWith('.e-'))) this.fail(`${ref}은(는) 없어요. 전자 전달계에서 가리킬 수 있는 것: ${[...(chain.relay?.seats ?? []), `${chain.name}.e-`].join(', ')}`);
      if (!chain.relay) return null;
      return { kind: 'point', p: { x: clamp(legOf(chain.x, chain.relay.side) - chain.relay.side * 66, 24, this.stage.width - 24), y: m.y1 + 62 }, ride: true };
    }
    if (ref.includes('.')) return { kind: 'atom', id: this.atom(ref) };
    if (this.stage.regions[ref]) return { kind: 'point', p: regionCenter(this.stage.regions[ref]) };
    if (ref === 'clay' && this.w.sites.length) {
      const s = this.w.sites[0];
      return { kind: 'point', p: { x: s.x, y: s.y } };
    }
    if (ref === 'surface' && this.stage.surfaceY) return { kind: 'point', p: { x: 500, y: this.stage.surfaceY } };
    if (this.w.crystals.has(ref)) return { kind: 'group', ids: [...this.w.crystals.get(ref)!] };
    const prot = this.w.proteins.find((p) => p.name === ref);
    if (prot && this.stage.membrane) {
      // (At the end of the arm of an electron transport chain: its head is where the electrons and the H+ go by.)
      if (prot.relay) return { kind: 'point', p: { x: relayBox(prot.x, prot.relay.side, this.stage.membrane, prot.relay.seats.length).end - prot.relay.side * 7, y: this.stage.membrane.y1 + 34 } };
      return { kind: 'point', p: { x: prot.x, y: this.stage.membrane.y0 - 30 } };
    }
    return { kind: 'group', ids: this.mol(ref) };
  }

  ensureMid(): World {
    if (!this.mid) {
      this.mid = cloneWorld(this.A.before);
      this.A.mid = this.mid;
    }
    return this.mid;
  }

  /** arrow SRC -> DST : one electron pair moves. */
  arrow(a: string[]): void {
    if (a.length !== 3 || (a[1] !== '->' && a[1] !== '→')) {
      this.fail('화살표는 이렇게 적어요: arrow w.O:lp -> w.O~a.H  (출발: 원자:lp 또는 원자~원자, 도착: 원자 또는 원자~원자)');
    }
    const src = this.arrowEnd(a[0]);
    const dst = this.arrowEnd(a[2]);
    this.applyArrow(src, dst);
  }

  applyArrow(src: ArrowEnd, dst: ArrowEnd, dative = false): void {
    const w = this.w;
    const before = this.A.before;
    const mid = this.ensureMid();
    // Validate shape.
    if (src.kind === 'atom') this.fail('화살표는 비공유 전자쌍(w.O:lp)이나 결합(a.H~a.Cl)에서 출발해야 해요.');
    if (dst.kind === 'lp') this.fail('도착점은 :lp 없이 원자(a.Cl)나 새 결합(w.O~a.H)으로 적어 주세요.');
    if (src.kind === 'lp') {
      if (w.atoms.get(src.a)!.lp <= 0) this.fail(`${label(w, src.a)}에는 옮길 비공유 전자쌍이 없어요.`);
      if (dst.kind === 'atom') {
        this.fail('비공유 전자쌍은 다른 원자로 통째로 옮겨 갈 수 없어요. 새 결합(예: w.O~a.H)으로 보내 주세요.');
      }
      if (dst.a !== src.a && dst.b !== src.a) {
        this.fail(`비공유 전자쌍은 ${label(w, src.a)}에서 이어지는 결합으로만 갈 수 있어요.`);
      }
    } else {
      const bnd = getBond(w, src.a, src.b!);
      if (!bnd || bnd.order <= 0) this.fail(`${label(w, src.a)}와 ${label(w, src.b!)}는 결합해 있지 않아요.`);
      if (dst.kind === 'atom' && dst.a !== src.a && dst.a !== src.b) {
        this.fail('결합 전자쌍은 그 결합을 이루는 두 원자 가운데 하나로만 갈 수 있어요.');
      }
      if (dst.kind === 'bond') {
        const share = [dst.a, dst.b].some((x) => x === src.a || x === src.b);
        if (!share) this.fail('결합 전자쌍은 그 결합을 이루는 원자에서 이어지는 새 결합으로만 갈 수 있어요.');
      }
    }

    // Geometry from the "before" picture.
    const P = (id: string) => before.atoms.get(id) ?? w.atoms.get(id)!;
    let p0: Vec;
    let p1: Vec;
    const dstPoint = (): Vec => {
      if (dst.kind === 'atom') {
        const other = src.kind === 'bond' ? (src.a === dst.a ? src.b! : src.a) : dst.a;
        const at = P(dst.a);
        const toward = norm(sub(P(other), at));
        return add(at, scale(toward, element(at.el).r + 7));
      }
      return lerpV(P(dst.a), P(dst.b!), 0.5);
    };
    p1 = dstPoint();
    if (src.kind === 'bond' && dst.kind === 'atom') {
      // The pair slides off the bond onto the atom: end the arrow on the atom's side so it stays visible.
      const at = P(dst.a);
      const other = P(src.a === dst.a ? src.b! : src.a);
      const base = angleOf(sub(other, at));
      const rest = neighbors(before.atoms.has(dst.a) ? before : w, dst.a)
        .filter((n) => n.id !== src.a && n.id !== src.b)
        .map((n) => angleOf(sub(P(n.id), at)));
      const score = (ang: number) => Math.min(Math.PI, ...rest.map((r) => angDiff(r, ang)));
      const cand = [base + 1.15, base - 1.15];
      const best = score(cand[0]) >= score(cand[1]) ? cand[0] : cand[1];
      p1 = add(at, fromAngle(best, element(at.el).r + 7));
    }
    if (src.kind === 'lp') {
      const at = P(src.a);
      const dirs = lonePairDirsInWorld(before.atoms.has(src.a) ? before : w, src.a, P(src.a).lp);
      const want = angleOf(sub(p1, at));
      let best = dirs[0] ?? want;
      for (const d of dirs) if (angDiff(d, want) < angDiff(best, want)) best = d;
      p0 = add(at, fromAngle(best, element(at.el).r + 6));
    } else {
      p0 = lerpV(P(src.a), P(src.b!), 0.5);
    }
    const involved = [src.a, src.b, dst.a, dst.b].filter(Boolean).map((id) => P(id!));
    const cen = centroid(involved);
    const mm = lerpV(p0, p1, 0.5);
    let side = perp(norm(sub(p1, p0)));
    if (dist(add(mm, side), cen) < dist(add(mm, scale(side, -1)), cen)) side = scale(side, -1);
    const bow = Math.max(30, dist(p0, p1) * 0.5);
    const c = add(mm, scale(side, bow));
    const arrow: ArrowAnim = {
      kind: 'pair',
      p0,
      c,
      p1,
      line: this.line,
      src: { kind: src.kind === 'lp' ? 'lp' : 'bond', a: src.a, ...(src.b ? { b: src.b } : {}) },
      dst: { kind: dst.kind === 'bond' ? 'bond' : 'atom', a: dst.a, ...(dst.b ? { b: dst.b } : {}) },
    };
    this.A.arrows.push(arrow);

    // Topology: remove from source (both in mid and final), add to destination (final only).
    for (const world of [mid, w]) {
      if (src.kind === 'lp') world.atoms.get(src.a)!.lp -= 1;
      else {
        const b = getBond(world, src.a, src.b!)!;
        b.order -= 1;
        if (b.order <= 0) world.bonds.delete(bondKey(src.a, src.b!));
      }
    }
    if (dst.kind === 'atom') w.atoms.get(dst.a)!.lp += 1;
    else {
      const k = bondKey(dst.a, dst.b!);
      const b = w.bonds.get(k);
      if (b) b.order += 1;
      else w.bonds.set(k, { a: dst.a, b: dst.b!, order: 1, ...(dative && src.kind === 'lp' ? { dative: src.a } : {}) });
    }
    for (const id of [src.a, src.b, dst.a, dst.b]) if (id) this.touched.add(id);
    this.A.phase = { ...CHANGE };
    this.focus([...this.touched]);
  }

  /** ligand n.N -> c.Cu : the ligand's lone pair forms a coordinate bond to the metal. */
  ligand(a: string[]): void {
    if (a.length !== 3 || (a[1] !== '->' && a[1] !== '→')) this.fail('배위 결합은 이렇게 적어요: ligand n.N -> c.Cu  (전자쌍을 내주는 원자 -> 금속)');
    const donor = this.atom(a[0].replace(/:lp$/, ''));
    const metal = this.atom(a[2]);
    if (this.w.atoms.get(donor)!.lp <= 0) this.fail(`${a[0]}에는 내줄 비공유 전자쌍이 없어요.`);
    if (getBond(this.w, donor, metal)) this.fail(`${a[0]}와 ${a[2]}는 이미 결합해 있어요.`);
    this.applyArrow({ kind: 'lp', a: donor }, { kind: 'bond', a: donor, b: metal }, true);
  }

  /** unligand c.Cu~n.N : a coordinate bond breaks; the pair returns to the ligand. */
  unligand(a: string[]): void {
    const ref = a[0];
    if (!ref || !ref.includes('~')) this.fail('배위 결합을 없애려면 이렇게 적어요: unligand c.Cu~n.N');
    const [x, y] = ref.split('~').map((r) => this.atom(r));
    const b = getBond(this.w, x, y);
    if (!b) this.fail(`${ref}는 결합해 있지 않아요.`);
    const donor = b.dative ?? (METALS.has(this.w.atoms.get(x)!.el) ? y : x);
    this.applyArrow({ kind: 'bond', a: x, b: y }, { kind: 'atom', a: donor });
  }

  /** transfer a.H to w.O : the acceptor's lone pair takes the H, the old bond's pair stays behind. */
  transfer(a: string[]): void {
    const [hRef, kw, accRef] = a;
    if (!hRef || kw !== 'to' || !accRef) this.fail('양성자 이동은 이렇게 적어요: transfer a.H to w.O');
    const h = this.atom(hRef);
    const acc = this.atom(accRef);
    if (this.w.atoms.get(h)!.el !== 'H') this.fail(`${hRef}는 수소 원자가 아니에요. transfer는 H(양성자)를 옮길 때 써요.`);
    const ns = neighbors(this.w, h);
    this.applyArrow({ kind: 'lp', a: acc }, { kind: 'bond', a: acc, b: h });
    if (ns.length === 1) this.applyArrow({ kind: 'bond', a: h, b: ns[0].id }, { kind: 'atom', a: ns[0].id });
  }

  // ------------------------------------------------------------ ops: single electrons

  hopEnd(word: string, isSource: boolean): HopEnd {
    if (word.endsWith(':lp') || word.endsWith(':e')) {
      if (!isSource) this.fail('도착점은 :lp나 :e 없이 원자(c.Cu)나 결합(c.Cl~m.H)으로 적어 주세요.');
      const kind = word.endsWith(':lp') ? 'lp' : 'e';
      return { kind, a: this.atom(word.slice(0, word.lastIndexOf(':'))) };
    }
    if (word.includes('~')) {
      const [x, y] = word.split('~');
      return { kind: 'bond', a: this.atom(x), b: this.atom(y) };
    }
    return { kind: 'atom', a: this.atom(word) };
  }

  /**
   * hop [N] SRC -> DST : one electron moves (fishhook arrow); N repeats it.
   * Sources: atom (its unpaired electron first, else one from a lone pair), atom:e, atom:lp,
   * or a bond (one of its two electrons). Destinations: an atom or a bond (new or existing).
   */
  hop(a: string[]): void {
    let i = 0;
    let n = 1;
    if (/^\d+$/.test(a[0] ?? '')) {
      n = clamp(parseInt(a[0], 10), 1, 4);
      i = 1;
    }
    if (a.length - i !== 3 || (a[i + 1] !== '->' && a[i + 1] !== '→')) {
      this.fail('전자 하나의 이동은 이렇게 적어요: hop z.Zn -> c.Cu  ·  hop 2 z.Zn -> c.Cu  ·  hop c.Cl1~c.Cl2 -> c.Cl1');
    }
    const src = this.hopEnd(a[i], true);
    const dst = this.hopEnd(a[i + 2], false);
    for (let k = 0; k < n; k++) this.applyHop(src, dst);
    this.lastHopLine = this.line;
  }

  lastHopLine = 0;
  hopCount = new Map<string, number>();

  applyHop(src: HopEnd, dst: HopEnd): void {
    const w = this.w;
    const before = this.A.before;
    const mid = this.ensureMid();
    const S = w.atoms.get(src.a)!;
    // What is there to move?
    if (src.kind === 'e' && S.rad <= 0) this.fail(`${label(w, src.a)}에는 홑전자가 없어요.`);
    if (src.kind === 'lp' && S.lp <= 0) this.fail(`${label(w, src.a)}에는 비공유 전자쌍이 없어요.`);
    if (src.kind === 'atom' && S.rad <= 0 && S.lp <= 0) this.fail(`${label(w, src.a)}에는 옮길 비결합 전자가 없어요.`);
    if (src.kind === 'bond') {
      const b = getBond(w, src.a, src.b!);
      if (!b || b.order < 0.5) this.fail(`${label(w, src.a)}와 ${label(w, src.b!)} 사이에 옮길 결합 전자가 없어요.`);
    }
    if (dst.kind === 'atom' && src.kind !== 'bond' && dst.a === src.a) this.fail('전자가 출발한 원자로 다시 가게 적혔어요.');
    if (dst.kind === 'bond') {
      const srcAtoms = src.kind === 'bond' ? [src.a, src.b!] : [src.a];
      if (!srcAtoms.some((x) => x === dst.a || x === dst.b)) {
        this.fail('전자는 출발한 원자(결합에서 출발했다면 그 결합의 원자)에서 이어지는 결합으로만 갈 수 있어요.');
      }
    }

    // Geometry from the "before" picture.
    const P = (id: string) => before.atoms.get(id) ?? w.atoms.get(id)!;
    const srcKey = src.kind === 'bond' ? bondKey(src.a, src.b!) : src.a;
    const dstKey = dst.kind === 'bond' ? bondKey(dst.a, dst.b!) : dst.a;
    const fromSame = this.hopCount.get(srcKey) ?? 0;
    this.hopCount.set(srcKey, fromSame + 1);
    const pairKey = `${srcKey}>${dstKey}`;
    const same = this.hopCount.get(pairKey) ?? 0;
    this.hopCount.set(pairKey, same + 1);

    // For electrons leaving a bond: the open side of the bond (away from the rest of the molecule, else up).
    let bondSide: Vec | null = null;
    if (src.kind === 'bond') {
      const A0 = P(src.a);
      const B0 = P(src.b!);
      let side = perp(norm(sub(B0, A0)));
      const others = [...neighbors(before, src.a), ...neighbors(before, src.b!)]
        .map((x) => x.id)
        .filter((id) => id !== src.a && id !== src.b)
        .map((id) => P(id));
      const m = lerpV(A0, B0, 0.5);
      if (others.length) {
        const c = centroid(others);
        if (dist(add(m, side), c) < dist(add(m, scale(side, -1)), c)) side = scale(side, -1);
      } else if (side.y > 0) side = scale(side, -1);
      bondSide = side;
    }
    let p1: Vec;
    if (dst.kind === 'bond') p1 = lerpV(P(dst.a), P(dst.b!), 0.5);
    else if (src.kind === 'bond' && bondSide && (dst.a === src.a || dst.a === src.b)) {
      // The electron slides off the bond onto one of its atoms, ending on that atom's open outer side.
      const at = P(dst.a);
      const away = norm(sub(at, lerpV(P(src.a), P(src.b!), 0.5)));
      p1 = add(at, scale(norm(add(scale(bondSide, 0.9), scale(away, 0.55))), element(at.el).r + 7));
    } else {
      const at = P(dst.a);
      p1 = add(at, scale(norm(sub(P(src.a), at)), element(at.el).r + 7));
    }
    let p0: Vec;
    if (src.kind === 'bond') {
      const m = lerpV(P(src.a), P(src.b!), 0.5);
      const along = norm(sub(P(src.b!), P(src.a)));
      // The two electrons of the bond start side by side, just off the bond line.
      p0 = add(add(m, scale(bondSide!, 4)), scale(along, fromSame % 2 ? 3.5 : -3.5));
    } else {
      const at = P(src.a);
      const doms = domainsInWorld(before.atoms.has(src.a) ? before : w, src.a);
      const wantSingle = src.kind === 'e' || (src.kind === 'atom' && P(src.a).rad > 0);
      let cands = doms.filter((d) => d.single === wantSingle);
      if (!cands.length) cands = doms;
      const want = angleOf(sub(p1, at));
      const best = cands.reduce((b, d) => (angDiff(d.angle, want) < angDiff(b.angle, want) ? d : b), cands[0]);
      const ang = best ? best.angle : want;
      p0 = add(add(at, fromAngle(ang, element(at.el).r + 6)), fromAngle(ang + Math.PI / 2, fromSame % 2 ? -3.3 : 3.3));
    }
    const involved = [src.a, src.b, dst.a, dst.b].filter(Boolean).map((id) => P(id!));
    const cen = centroid(involved);
    const mm = lerpV(p0, p1, 0.5);
    let side = perp(norm(sub(p1, p0)));
    if (bondSide) {
      // Electrons leaving a bond arc out over its open side.
      if (side.x * bondSide.x + side.y * bondSide.y < 0) side = scale(side, -1);
    } else {
      if (dist(add(mm, side), cen) < dist(add(mm, scale(side, -1)), cen)) side = scale(side, -1);
      if (same % 2 === 1) side = scale(side, -1);
    }
    const bow = Math.max(bondSide ? 22 : 30, dist(p0, p1) * 0.45) * (1 + 0.3 * Math.floor(same / 2));
    this.A.arrows.push({
      kind: 'single',
      p0,
      c: add(mm, scale(side, bow)),
      p1,
      line: this.line,
      src: { kind: src.kind, a: src.a, ...(src.b ? { b: src.b } : {}) },
      dst: { kind: dst.kind === 'bond' ? 'bond' : 'atom', a: dst.a, ...(dst.b ? { b: dst.b } : {}) },
    });

    // Electron bookkeeping: take one from the source (mid and final), give one to the destination.
    const takeOne = (world: World, inFlight: boolean) => {
      const at = world.atoms.get(src.a)!;
      const lone = neighbors(world, src.a).length === 0;
      if (src.kind === 'e' || (src.kind === 'atom' && at.rad > 0 && inFlight && lone)) {
        // An unpaired electron leaves; while in flight its place stays empty.
        at.rad -= 1;
        if (inFlight && lone) at.skip = (at.skip ?? 0) + 1;
      } else if (src.kind === 'lp') {
        at.lp -= 1;
        at.rad += 1;
      } else if (src.kind === 'atom') {
        if (at.rad > 0) at.rad -= 1;
        else {
          at.lp -= 1;
          at.rad += 1;
        }
      } else {
        const b = getBond(world, src.a, src.b!)!;
        b.order -= 0.5;
        if (b.order <= 1e-9) world.bonds.delete(bondKey(src.a, src.b!));
      }
    };
    takeOne(mid, true);
    takeOne(w, false);
    if (dst.kind === 'atom') {
      const at = w.atoms.get(dst.a)!;
      if (at.rad > 0) {
        at.rad -= 1;
        at.lp += 1;
      } else at.rad += 1;
    } else {
      const k = bondKey(dst.a, dst.b!);
      const b = w.bonds.get(k);
      if (b) b.order += 0.5;
      else w.bonds.set(k, { a: dst.a, b: dst.b!, order: 0.5 });
    }
    for (const id of [src.a, src.b, dst.a, dst.b]) if (id) this.touched.add(id);
    this.A.phase = { ...CHANGE };
    this.focus([...this.touched]);
  }

  /** light c : a photon (hν) arrives and is absorbed. */
  light(a: string[]): void {
    const ref = a[0];
    if (!ref) this.fail('빛 흡수는 이렇게 적어요: light c  (분자 이름이나 원자)');
    const ids = ref.includes('.') ? [this.atom(ref)] : this.mol(ref);
    const p1 = centerOf(this.w, ids);
    const p0 = add(p1, { x: -170, y: -115 });
    this.A.photons.push({ p0, p1, t0: 0, t1: 0.2 });
    this.focusMol(ids);
  }

  // ------------------------------------------------------------ ops: moving whole molecules

  /** approach w.O a.H : bring w so that its O (lone pair first) faces a.H. */
  approach(a: string[]): void {
    const [mRef, tRef] = a;
    if (!mRef || !tRef) this.fail('approach는 이렇게 적어요: approach w.O a.H (다가가는 원자, 목표 원자)');
    const mover = this.atom(mRef);
    const target = this.atom(tRef);
    const comp = component(this.w, mover);
    if (comp.includes(target)) this.fail('같은 분자 안의 원자끼리는 approach를 쓰지 않아요.');
    const ids = this.group(comp);
    const T = this.w.atoms.get(target)!;
    const M = this.w.atoms.get(mover)!;
    if (this.nearer) this.startNearer(comp, component(this.w, target), mover);
    const tn = neighbors(this.w, target).map((n) => this.w.atoms.get(n.id)!);
    let dir: Vec;
    // Come in from the target's open side. If its bonds are spread evenly (no open side), come in
    // through a gap between two of them, so that nothing stands between the two atoms: the widest
    // gap, away from the neighbour that pulls electrons hardest (the one likely to leave), and
    // otherwise on the side the mover is already on.
    if (tn.length && dist(T, centroid(tn)) > 6) dir = norm(sub(T, centroid(tn)));
    else if (tn.length >= 2) {
      const angs = tn.map((n) => Math.atan2(n.y - T.y, n.x - T.x)).sort((p, q) => p - q);
      const greedy = tn.reduce((b, n) => ((ELECTRONEGATIVITY[n.el] ?? 0) > (ELECTRONEGATIVITY[b.el] ?? 0) ? n : b), tn[0]);
      const away = Math.atan2(greedy.y - T.y, greedy.x - T.x);
      const side = Math.atan2(M.y - T.y, M.x - T.x);
      let best = side;
      let bestScore = -Infinity;
      angs.forEach((a0, i) => {
        const a1 = i + 1 < angs.length ? angs[i + 1] : angs[0] + 2 * Math.PI;
        const mid = (a0 + a1) / 2;
        // (With `encounter` the side the comer is on counts for more: the less the one come to has to turn round.)
        const score = (a1 - a0) + 0.5 * angDiff(mid, away) - (this.encounter ? 0.9 : 0.2) * angDiff(mid, side);
        if (score > bestScore) {
          bestScore = score;
          best = mid;
        }
      });
      dir = fromAngle(best);
    } else dir = norm(sub(M, T));
    // Tight: so close that the pair which reaches across has only a bond's length to go.
    // With `tangible`, an H that hangs on one atom is come up to only as near as two molecules
    // that attract each other lie (about 1.7 bond lengths): the H is then snatched across that gap,
    // and no pair has to reach over it.
    const snatch = this.tangible && T.el === 'H' && tn.length === 1 && (M.lp > 0 || M.rad > 0);
    // (With `reach` a little nearer: the taker's pair has to reach the H across what is left.)
    const gap = snatch ? bondLength(M.el, T.el, 1) * (this.reach ? 1.5 : 1.7) : this.contact(M.el, T.el, element(T.el).r + element(M.el).r + (this.tight ? 15 : 58));
    const mn = neighbors(this.w, mover).map((n) => this.w.atoms.get(n.id)!);
    const pivot = { x: M.x, y: M.y };
    const later = this.inner.find((x) => x.step > this.A.index && x.from === mover && !!getBond(this.w, x.h, mover) && component(this.w, target).includes(x.to));
    let facing = later?.h;
    // Where the mover ends up when it comes in from `d`, and how far it turns: its unpaired
    // electron (radicals), else a lone pair, else its free side faces the target.
    const pose = (d: Vec): { goal: Vec; rot: number; want: number } => {
      const want = angleOf(scale(d, -1));
      let face: number;
      if (!mn.length) face = want;
      else if (M.rad > 0 || M.lp > 0) {
        const doms = domainsInWorld(this.w, mover);
        const pick = doms.filter((x) => x.single === M.rad > 0);
        const list = pick.length ? pick : doms;
        face = list.reduce((b, x) => (angDiff(x.angle, want) < angDiff(b, want) ? x.angle : b), list[0].angle);
        // (Follow: once the two are one molecule, an H of the comer goes to an atom of the other. It comes in
        // with that H on that atom's side.)
        if (later) {
          const own = this.equals(later.h, mover), X = this.w.atoms.get(later.to)!;
          const goal = add(T, scale(d, gap));
          let bestAt = Infinity;
          for (const x of list) for (const h of own) {
            const off = dist(add(goal, rotate(sub(this.w.atoms.get(h)!, pivot), signedAng(x.angle, want))), X);
            if (off < bestAt - 1) {
              bestAt = off;
              face = x.angle;
              facing = h;
            }
          }
        }
      } else face = angleOf(sub(M, centroid(mn)));
      return { goal: add(T, scale(d, gap)), rot: signedAng(face, want), want };
    };
    // If the two are about to condense, the H that will leave has to end up beside the -OH it
    // leaves with. Otherwise the electron pair that takes the H crosses the one that makes the
    // new bond. Among the gaps around the target, take the one that brings them closest.
    const oh = this.leavingOH(target, mover);
    if (oh && tn.length >= 2 && mn.length) {
      const hs = mn.filter((h) => h.el === 'H');
      const angs = tn.map((n) => Math.atan2(n.y - T.y, n.x - T.x)).sort((p, q) => p - q);
      const gaps = angs.map((a0, i) => ({ mid: (a0 + (i + 1 < angs.length ? angs[i + 1] : angs[0] + 2 * Math.PI)) / 2, width: (i + 1 < angs.length ? angs[i + 1] : angs[0] + 2 * Math.PI) - a0 }));
      const widest = Math.max(...gaps.map((g) => g.width));
      let bestD = Infinity;
      for (const g of gaps) {
        if (g.width < widest - 0.5 || !hs.length) continue;
        const d = fromAngle(g.mid);
        const ps = pose(d);
        let near = Math.min(...hs.map((h) => dist(add(ps.goal, rotate(sub(h, pivot), ps.rot)), oh)));
        // Not a way in that leaves the two molecules lying over each other.
        if (this.tight) {
          const others = component(this.w, target).map((id) => this.w.atoms.get(id)!);
          for (const id of comp) {
            const at = this.w.atoms.get(id)!;
            const p = add(ps.goal, rotate(sub(at, pivot), ps.rot));
            for (const o of others) {
              if (id === mover && o.id === target) continue;
              if (dist(p, o) < element(at.el).r + element(o.el).r + 9) near += 200;
            }
          }
        }
        if (near < bestD - 1e-6) {
          bestD = near;
          dir = d;
        }
      }
    }
    if (this.plannedMotion && oh) {
      const ps = pose(dir);
      const selected = this.reference?.steps[this.A.index + 1]?.shifts?.find((s) => s.src.kind === 'lp' && s.src.a === oh.id && s.dst.kind === 'bond')?.dst.b;
      const h = mn.find((x) => x.id === selected) ?? mn.filter((x) => x.el === 'H').sort((a, b) =>
        dist(add(ps.goal, rotate(sub(a, pivot), ps.rot)), oh) - dist(add(ps.goal, rotate(sub(b, pivot), ps.rot)), oh))[0];
      if (h) {
        if (!(this.encounter && this.condensationMeet(target, mover, oh.id, h.id))) this.condensationApproach(target, mover, oh.id, h.id);
        this.focusMol(comp);
        this.focusMol(component(this.w, target));
        (this.A.pulls ??= []).push({ a: mover, b: target });
        return;
      }
    }
    // 치환에서는 떠날 원자 반대쪽을 먼저 비운다. 새 결합 뒤 큰 회전은 하지 않는다.
    let prepared = false;
    // With `tangible` they are not turned beforehand: they give way as the other molecule gets near.
    const yielding: { ids: string[]; pivot: Vec; rotation: number; from: Map<string, Vec> }[] = [];
    if (this.plannedMotion) for (const cmd of this.upcoming) {
      if (cmd.op !== 'arrow' || !cmd.args[0]?.includes('~')) continue;
      const src = this.arrowEnd(cmd.args[0]);
      const dst = cmd.args[2] ? this.arrowEnd(cmd.args[2]) : null;
      if (src.kind !== 'bond' || !dst || dst.kind !== 'atom') continue;
      const leaving = src.a === target ? src.b : src.b === target ? src.a : undefined;
      if (!leaving || dst.a !== leaving || !['F', 'Cl', 'Br', 'I'].includes(this.w.atoms.get(leaving)!.el)) continue;
      dir = norm(sub(T, this.w.atoms.get(leaving)!));
      const axis = angleOf(dir);
      const hs = tn.filter((x) => x.el === 'H');
      const slots = [axis - 2 * Math.PI / 3, axis - Math.PI / 3, axis + Math.PI / 2];
      // (solo: in the order in which they stand round from the atom that will leave, so that none passes it or another.)
      const inOrder = new Map<string, number>();
      if (this.solo && hs.length === 3) {
        const from = axis + Math.PI, round = (x: number) => ((x - from) % (2 * Math.PI) + 4 * Math.PI) % (2 * Math.PI);
        const hr = hs.map((h) => ({ id: h.id, at: round(angleOf(sub(h, T))) })).sort((p, q) => p.at - q.at);
        const plans = [slots, slots.map((s) => 2 * axis - s)].map((x) => x.map(round).sort((p, q) => p - q));
        const cost = (x: number[]) => hr.reduce((sum, h, i) => sum + Math.abs(h.at - x[i]), 0);
        const plan = cost(plans[0]) <= cost(plans[1]) ? plans[0] : plans[1];
        hr.forEach((h, i) => inOrder.set(h.id, from + plan[i]));
      }
      // 현재 순서에서 가까운 빈 자리를 고르며 H ID를 그대로 유지한다.
      for (const h of hs) {
        slots.sort((a, b) => angDiff(a, angleOf(sub(h, T))) - angDiff(b, angleOf(sub(h, T))));
        const slot = inOrder.get(h.id) ?? slots.shift() ?? axis + Math.PI;
        const later = this.tangible ? this.turnBranchLater(target, h.id, slot) : null;
        if (later) yielding.push(later);
        else this.turnBranch(target, h.id, slot, 0, 0.3);
      }
      prepared = !this.tangible || yielding.length === 0;
      break;
    }
    const { goal, rot, want } = pose(dir);
    if (later && facing && facing !== later.h && this.placed && this.equals(later.h, mover, this.placed).includes(facing)) this.swapped?.push([later.h, facing]);
    // A lone atom: just turn its electrons; the first unpaired electron (or first pair) faces the target.
    if (!mn.length) M.face = want;
    if (this.tight) {
      // Come in along the line of approach, going round the other molecule if it is in the way,
      // and be turned the right way before the last stretch.
      const tc = component(this.w, target).map((id) => this.w.atoms.get(id)!);
      const mc = comp.map((id) => this.w.atoms.get(id)!);
      const around = centroid(tc);
      const clear = Math.max(...tc.map((x) => dist(x, around) + element(x.el).r)) + Math.max(...mc.map((x) => dist(x, M) + element(x.el).r)) + 14;
      const t0 = prepared ? 0.3 : 0;
      const rotation = mn.length ? rot : 0;
      // With `reach` the two come to each other: neither waits for the other.
      // With `encounter` they are drawn together turning where they are; one that cannot move is come to straight.
      const drawnIn = this.encounter && !prepared && (this.drawTogether(comp, mover, target, dir, gap, rotation, want, yielding, true)
        || (angDiff(angleOf(dir), angleOf(sub(M, T))) < 1.05 && this.drawTogether(comp, mover, target, dir, gap, rotation, want, yielding, false)));
      const both = drawnIn || (this.reach && !prepared && !this.encounter ? this.meet(comp, mover, target, pivot, dir, gap, rotation, want, yielding) : false);
      const { path, turnBy } = both ? { path: [], turnBy: 1 } : routeIn(pivot, goal, dir, around, clear);
      const route = both || !this.plannedMotion ? { path, turnBy } : this.clearRoute(ids, pivot, goal, rotation, t0, 1, { path, turnBy }, 'pull');
      if (!both) this.moveGroup(ids, pivot, route.path, rotation, t0, 1, route.turnBy, 'pull');
      if (this.tangible && !both) {
        const way = this.A.tracks.get(mover)!;
        const rest = dist(goal, T);
        // What stands where the mover comes in is pushed aside by it: the nearer it is, the further they have swung.
        const reach = 70;
        let most = 0;
        const given = Array.from({ length: 201 }, (_, i) => {
          most = Math.max(most, smooth(clamp((rest + reach - dist(trackPos(way, i / 200), T)) / reach, 0, 1)));
          return most;
        });
        for (const y of yielding) {
          for (const id of y.ids) {
            const off = sub(y.from.get(id)!, y.pivot);
            this.A.tracks.set(id, given.map((g, i) => ({ t: i / 200, ...add(y.pivot, rotate(off, y.rotation * g)) })));
          }
        }
        // The two draw each other: the one that is come to leans toward the comer (the lighter it
        // is, the more), and is pressed back to its place as the comer arrives.
        const weigh = (list: string[]) => list.reduce((sum, id) => sum + (this.w.atoms.get(id)!.el === 'H' ? 0.15 : 1), 0);
        const other = component(this.w, target);
        const lean = 10 * weigh(comp) / (weigh(comp) + weigh(other));
        this.sway(this.group(other), (t) => {
          const u = clamp((t - t0) / (1 - t0), 0, 1);
          const k = u < PULL_MEET ? Math.pow(u / PULL_MEET, 2.2) : Math.pow(1 - (u - PULL_MEET) / (1 - PULL_MEET), 3);
          return scale(dir, lean * k);
        });
      }
    } else this.moveGroup(ids, pivot, [pivot, goal], mn.length ? rot : 0, 0, 1);
    this.focusMol(comp);
    // The molecule it comes up to is part of the scene too.
    this.focusMol(component(this.w, target));
    (this.A.pulls ??= []).push({ a: mover, b: target });
  }

  /**
   * Two molecules come to each other (CompileOptions.reach). The one that is come to does not
   * wait: it turns the side it is met on toward the comer and moves its share of the way (the
   * lighter of the two the greater share), so that both are seen to be drawn together. Where they
   * end up relative to each other is exactly as `approach` laid it out. False if the one come to
   * cannot move (part of a solid, already moving, or come to by several at once).
   */
  meet(comp: string[], mover: string, target: string, pivot: Vec, dir: Vec, gap: number, rotation: number, want: number,
    yielding: { ids: string[]; pivot: Vec; rotation: number; from: Map<string, Vec> }[]): boolean {
    const other = component(this.w, target);
    const body = this.group(other);
    const ids = this.group(comp);
    const inSolid = [...this.w.crystals.values()].some((list) => list.some((id) => body.includes(id)));
    if (inSolid || body.some((id) => this.w.atoms.get(id)!.lattice || this.w.atoms.get(id)!.sei)) return false;
    if (this.stepCmds.filter((c) => c.op === 'approach').length > 1) return false;
    // (Branches that give way have no path yet: their world positions are where they end up.)
    const giving = new Set(yielding.flatMap((y) => y.ids));
    if (body.some((id) => this.A.tracks.has(id) && !giving.has(id)) || body.some((id) => ids.includes(id))) return false;
    const T = this.w.atoms.get(target)!;
    const M = this.w.atoms.get(mover)!;
    const weigh = (list: string[]) => list.reduce((sum, id) => sum + (this.w.atoms.get(id)!.el === 'H' ? 0.15 : 1), 0);
    const wM = weigh(ids), wT = weigh(body);
    const Tc = centroid(other.map((id) => this.w.atoms.get(id)!));
    // Turn: the side it is met on comes round toward the comer. A heavy molecule turns less.
    const full = other.length > 1 ? signedAng(angleOf(dir), angleOf(sub(pivot, Tc))) : 0;
    const theta = clamp(full * clamp(2.6 / wT, 0.3, 1), -2.6, 2.6);
    const turned = (p: Vec, k: number): Vec => add(Tc, rotate(sub(p, Tc), theta * k));
    const dir1 = rotate(dir, theta);
    const goal1 = add(turned(T, 1), scale(dir1, gap));
    // Its share of the way that is left between them.
    const share = clamp(wM / (wM + wT), 0.2, 0.7);
    const closing = sub(pivot, goal1);
    const len = Math.hypot(closing.x, closing.y);
    const s = scale(closing, (share * Math.min(len, 260 / share)) / Math.max(1, len));
    const goal = add(goal1, s);
    const pace = this.pace('pull', Math.hypot(s.x, s.y) + 1);
    const N = 200;
    const local = new Map(body.map((id) => [id, { x: this.w.atoms.get(id)!.x, y: this.w.atoms.get(id)!.y }]));
    const moved = (p: Vec, t: number): Vec => {
      const f = pace(t);
      return add(turned(p, smooth(clamp(f / 0.85, 0, 1))), scale(s, f));
    };
    // Where the one come to is at each moment (branches that give way: already out of the way, to
    // be on the safe side while the comer's way in is chosen).
    for (const id of body) this.A.tracks.set(id, Array.from({ length: N + 1 }, (_, i) => ({ t: i / N, ...moved(local.get(id)!, i / N) })));
    for (const id of body) Object.assign(this.w.atoms.get(id)!, moved(local.get(id)!, 1));
    const around = add(Tc, s);
    const tc = other.map((id) => this.w.atoms.get(id)!);
    const mc = comp.map((id) => this.w.atoms.get(id)!);
    const clear = Math.max(...tc.map((x) => dist(x, around) + element(x.el).r)) + Math.max(...mc.map((x) => dist(x, M) + element(x.el).r)) + 14;
    // (A lone atom is not turned: its electrons face the other.)
    const turn = comp.length > 1 ? rotation + theta : 0;
    if (comp.length === 1) M.face = want + theta;
    const { path, turnBy } = routeIn(pivot, goal, dir1, around, clear);
    const route = this.clearRoute(ids, pivot, goal, turn, 0, 1, { path, turnBy }, 'pull');
    this.moveGroup(ids, pivot, route.path, turn, 0, 1, route.turnBy, 'pull');
    // What stands where the comer comes in gives way as far as it has come near.
    if (yielding.length) {
      const way = this.A.tracks.get(mover)!;
      const reach = 70;
      let most = 0;
      const given = Array.from({ length: N + 1 }, (_, i) => {
        most = Math.max(most, smooth(clamp((gap + reach - dist(trackPos(way, i / N), moved(local.get(target)!, i / N))) / reach, 0, 1)));
        return most;
      });
      for (const y of yielding) for (const id of y.ids) {
        const off = sub(y.from.get(id)!, y.pivot);
        this.A.tracks.set(id, given.map((g, i) => ({ t: i / N, ...moved(add(y.pivot, rotate(off, y.rotation * g)), i / N) })));
      }
    }
    return true;
  }

  /** See Inner. */
  inner: Inner[] = [];
  /** Pairs of equal atoms on one atom that should have started in each other's place. Filled as they are found. */
  swapped: [string, string][] | null = null;

  /** Two equal atoms on the same atom change places (nobody can tell the one from the other). */
  swapEqual(x: string, y: string): void {
    const [a, b] = [this.w.atoms.get(x), this.w.atoms.get(y)];
    if (!a || !b) return;
    const p = { x: a.x, y: a.y };
    Object.assign(a, { x: b.x, y: b.y });
    Object.assign(b, p);
  }

  /** The atoms on `root` that cannot be told from h (h itself among them). */
  equals(h: string, root: string, w = this.w): string[] {
    const el = w.atoms.get(h)?.el;
    return neighbors(w, root).map((n) => n.id).filter((x) => w.atoms.get(x)!.el === el && neighbors(w, x).length === 1);
  }

  /**
   * CompileOptions.follow. In a molecule that is there from the start, an H that is going to pass to
   * another atom of the same molecule starts on that atom's side of the bond it hangs by. (Which side that
   * is makes no difference to the molecule; on the other side the H would have to cross it.)
   */
  faceInside(): void {
    for (const { h, from, to } of this.inner) {
      if (!this.w.atoms.has(h) || !this.w.atoms.has(from) || !getBond(this.w, h, from) || !component(this.w, h).includes(to)) continue;
      const D = this.w.atoms.get(from)!, X = this.w.atoms.get(to)!;
      const own = this.equals(h, from);
      const rest = neighbors(this.w, from).map((n) => n.id).filter((x) => !own.includes(x));
      if (rest.length !== 1) continue;
      const u = norm(sub(this.w.atoms.get(rest[0])!, D));
      const flip = (p: Vec): Vec => {
        const v = sub(p, D);
        return sub(add(D, scale(u, 2 * (v.x * u.x + v.y * u.y))), v);
      };
      const near = (at: (p: Vec) => Vec) => Math.min(...own.map((x) => dist(at(this.w.atoms.get(x)!), X)));
      if (near(flip) < near((p) => p) - 4) for (const x of own) Object.assign(this.w.atoms.get(x)!, flip(this.w.atoms.get(x)!));
      const best = own.reduce((m, x) => (dist(this.w.atoms.get(x)!, X) < dist(this.w.atoms.get(m)!, X) - 1 ? x : m), h);
      if (best !== h) this.swapEqual(best, h);
    }
  }

  /** Where the header left each atom (CompileOptions.encounter: to tell what has not moved since). */
  placedAt = new Map<string, Vec>();
  /** The world as the header left it. */
  placed: World | null = null;
  /** Molecules that should have started nearer another. Filled by the first pass. */
  nearer: Nearer | null = null;

  /**
   * A molecule that has not moved since the scene began need not start turned right away from
   * what it is going to meet: of the turn it would have to make, all but FACE_TURN is taken off
   * its starting pose. (What is left is the turn that is seen: it comes round to face the other.)
   */
  noteTurn(ids: string[], angle: number): void {
    const rec = this.nearer?.get([...ids].sort()[0]);
    if (rec) rec.turn = angle - clamp(angle, -FACE_TURN, FACE_TURN);
  }

  /**
   * Two molecules that are about to come together and have not moved since the scene began are
   * noted to start nearer each other: as far apart as lets each turn freely, and NEAR_GAP more.
   * What has moved, or is part of something that does not move, stays; one that several come to at once stays.
   */
  startNearer(a: string[], b: string[], mover: string): void {
    const key = (ids: string[]) => [...ids].sort()[0];
    const fixed = new Set([...this.w.crystals.values()].flat());
    const loose = (id: string): boolean => {
      const at = this.w.atoms.get(id);
      return !!at && this.placedAt.has(id) && !at.crowd && !at.lattice && !at.sei && !fixed.has(id) && !this.pieceOf(id);
    };
    const unmoved = (ids: string[]): boolean => !this.nearer!.has(key(ids)) && ids.every((id) =>
      !this.A.tracks.has(id) && loose(id) && dist(this.w.atoms.get(id)!, this.placedAt.get(id)!) < 3);
    const ea = unmoved(a);
    const eb = unmoved(b) && this.stepCmds.filter((c) => c.op === 'approach').length === 1;
    // The comer is a part of a molecule that has come apart since the scene began (a radical, after
    // light broke a bond): that molecule could as well have started the other way round, with this
    // part on the side of what it is going to meet, so that it need not pass the other part.
    const whole = this.placed && this.placed.atoms.has(mover) ? component(this.placed, mover) : [];
    if (!ea && whole.length > 1 && !this.nearer!.has(key(whole)) && whole.every(loose)) {
      const c = centroid(whole.map((id) => this.placedAt.get(id)!));
      const turn = signedAng(angleOf(sub(this.placedAt.get(mover)!, c)), angleOf(sub(centroid(b.map((id) => this.w.atoms.get(id)!)), c)));
      if (Math.abs(turn) > Math.PI / 2) {
        // (How near the other should start is seen once this one starts turned round.)
        this.nearer!.set(key(whole), { by: { x: 0, y: 0 }, turn });
        return;
      }
    }
    if (!ea && !eb) return;
    if (ea) this.nearer!.set(key(a), { by: { x: 0, y: 0 }, turn: 0 });
    if (eb) this.nearer!.set(key(b), { by: { x: 0, y: 0 }, turn: 0 });
    const atoms = (ids: string[]) => ids.map((id) => this.w.atoms.get(id)!);
    const ca = centroid(atoms(a)), cb = centroid(atoms(b));
    const span = (ids: string[], c: Vec) => Math.max(...atoms(ids).map((x) => dist(x, c) + element(x.el).r));
    const over = dist(ca, cb) - (span(a, ca) + span(b, cb) + NEAR_GAP);
    if (over < 12) return;
    const e = norm(sub(cb, ca));
    // Not onto anything else that is there, at the start or now.
    const others = [...this.w.atoms.values()].filter((x) => !x.crowd && !x.gone && !a.includes(x.id) && !b.includes(x.id));
    const free = (ids: string[], by: Vec): boolean => atoms(ids).every((x) => others.every((o) => {
      const min = element(x.el).r + element(o.el).r + 26;
      const p = add(x, by);
      return dist(p, o) >= min && dist(p, this.placedAt.get(o.id) ?? o) >= min;
    }));
    for (let part = 1; part > 0.05; part -= 0.1) {
      const sa = scale(e, over * part * (ea ? (eb ? 0.5 : 1) : 0));
      const sb = scale(e, -over * part * (eb ? (ea ? 0.5 : 1) : 0));
      if ((ea && !free(a, sa)) || (eb && !free(b, sb))) continue;
      if (ea) this.nearer!.get(key(a))!.by = sa;
      if (eb) this.nearer!.get(key(b))!.by = sb;
      return;
    }
  }

  /**
   * The way of one body to a meeting (CompileOptions.encounter). `shape(k, f)`: where its atoms
   * are, relative to each other, when it has turned by the fraction k and the two have closed the
   * fraction f of what was between them; at (0, 0) where they are now. Its centre goes to `c1` as
   * `law` has it. On the way it mills about (the lighter it is the more, and less and less as the
   * pull takes hold of it), and it has turned before the last stretch.
   * `still`: the body itself stays where it is (`shape` gives where its atoms are, not only how
   * they lie to each other). `span`: the part of the step this takes, from its start.
   */
  gather(ids: string[], shape: (k: number, f: number) => Map<string, Vec>, c1: Vec, law: { come: Pace; face: Pace }, weight: number,
    still = false, span = 1): void {
    const rng = new Rng(`mill ${[...ids].sort()[0]} ${this.A.index}`);
    const wave = () => {
      const parts = [[1, rng.range(0.9, 1.6)], [0.6, rng.range(1.9, 2.8)], [0.35, rng.range(3.2, 4.4)]].map(([a, v]) => ({ a, v, p: rng.range(0, 2 * Math.PI) }));
      return (u: number) => parts.reduce((sum, q) => sum + q.a * Math.sin(2 * Math.PI * q.v * u + q.p), 0) / 1.6;
    };
    const nx = wave(), ny = wave(), na = wave();
    // (magnet: it swings to what draws it like the needle of a compass, and does not mill about besides.)
    const amp = this.magnet ? 0 : clamp(MILL / Math.sqrt(weight), 1.5, MILL);
    const wob = ids.length > 1 && !this.magnet ? clamp(0.12 / Math.sqrt(weight), 0.03, 0.12) : 0;
    const mid = (S: Map<string, Vec>) => centroid(ids.map((id) => S.get(id)!));
    const c0 = mid(shape(0, 0));
    const N = this.magnet ? 360 : 240;
    const tracks = new Map<string, Keyframe[]>(ids.map((id) => [id, []]));
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const f = law.come(u);
      // The milling dies down as the pull takes hold; nothing mills once the two have met.
      const loose = still ? 0 : smooth(clamp(u / 0.12, 0, 1)) * Math.pow(clamp(1 - f, 0, 1), 0.7);
      const S = shape(law.face(u), clamp(f, 0, 1));
      const m = mid(S);
      const c = still ? m : add(lerpV(c0, c1, f), { x: amp * loose * nx(u), y: amp * loose * ny(u) });
      const a = wob * loose * na(u);
      for (const id of ids) tracks.get(id)!.push({ t: u * span, ...add(c, rotate(sub(S.get(id)!, m), a)) });
    }
    for (const id of ids) {
      this.A.tracks.set(id, tracks.get(id)!);
      const last = tracks.get(id)![N];
      Object.assign(this.w.atoms.get(id)!, { x: last.x, y: last.y });
    }
  }

  /**
   * Two molecules are drawn together (CompileOptions.encounter). Each turns where it is until the
   * sides that attract face each other, and they close what is between them along the line that
   * joins them, the lighter one covering more of it: neither goes round the other. Where they end
   * up relative to each other is exactly as `approach` laid it out.
   * `mutual` false: the one come to stays as it is (part of a solid, or come to by several), and
   * the comer does all of it. False if it cannot be done (then nothing has been changed).
   */
  drawTogether(comp: string[], mover: string, target: string, dir: Vec, gap: number, rot: number, want: number,
    yielding: { ids: string[]; pivot: Vec; rotation: number; from: Map<string, Vec> }[], mutual: boolean): boolean {
    const other = component(this.w, target);
    const body = this.group(other);
    const ids = this.group(comp);
    const giving = new Set(yielding.flatMap((y) => y.ids));
    if (ids.some((id) => this.A.tracks.has(id)) || body.some((id) => ids.includes(id))) return false;
    if (mutual) {
      const inSolid = [...this.w.crystals.values()].some((list) => list.some((id) => body.includes(id)));
      if (inSolid || body.some((id) => this.w.atoms.get(id)!.lattice || this.w.atoms.get(id)!.sei || !!this.pieceOf(id))) return false;
      if (this.stepCmds.filter((c) => c.op === 'approach').length > 1) return false;
      if (body.some((id) => this.A.tracks.has(id) && !giving.has(id))) return false;
    }
    const now = new Map([...body, ...ids].map((id) => [id, { x: this.w.atoms.get(id)!.x, y: this.w.atoms.get(id)!.y }]));
    const at = (id: string): Vec => now.get(id)!;
    // Where everything is now (groups that will give way: where they were before they were turned).
    const first = new Map([...body, ...ids].map((id) => [id, at(id)]));
    for (const y of yielding) for (const id of y.ids) first.set(id, y.from.get(id)!);
    const mid = (list: string[], P: (id: string) => Vec) => centroid(list.map(P));
    const cT0 = mid(body, (id) => first.get(id)!), cM0 = mid(ids, (id) => first.get(id)!);
    const e = norm(sub(cM0, cT0));
    const turnT = mutual && other.length > 1;
    // The two as they end up, the one come to turned by theta: V is from its centre to the comer's.
    const place = (theta: number) => {
      const FT = new Map(body.map((id) => [id, turnT ? rotate(at(id), theta) : at(id)]));
      const rotM = comp.length > 1 ? signedAng(0, rot + theta) : 0;
      const FM = new Map(ids.map((id) => [id, rotate(at(id), rotM)]));
      const cT = centroid([...FT.values()]), cM = centroid([...FM.values()]);
      const V = add(sub(sub(FT.get(target)!, cT), sub(FM.get(mover)!, cM)), scale(rotate(dir, theta), gap));
      return { cT, cM, V, rotM };
    };
    // Turned so far that the comer's centre lies where it already is, as seen from the other: nothing goes round.
    let theta = 0;
    if (mutual) for (let i = 0; i < 4; i++) theta = signedAng(0, theta + signedAng(angleOf(place(theta).V), angleOf(e)));
    const fin = place(theta);
    this.noteTurn(comp, fin.rotM);
    if (turnT) this.noteTurn(other, theta);
    const weigh = (list: string[]) => list.reduce((sum, id) => sum + (this.w.atoms.get(id)!.el === 'H' ? 0.15 : 1), 0);
    const wM = weigh(ids), wT = weigh(body);
    const closing = dist(cM0, cT0) - Math.hypot(fin.V.x, fin.V.y);
    let cT1 = mutual ? add(cT0, scale(e, closing * clamp(wM / (wM + wT), 0.2, 0.8))) : fin.cT;
    let cM1 = add(cT1, fin.V);
    const r0 = dist(first.get(mover)!, first.get(target)!);
    const law = this.meeting(Math.abs(closing), this.secs);
    // What stands where the comer comes in gives way as far as it has come near.
    const from = Math.min(r0, gap + 70);
    const given = (f: number) => (from - gap < 1 ? 1 : smooth(clamp((from - lerp(r0, gap, f)) / (from - gap), 0, 1)));
    const shapeT = (k: number, f: number): Map<string, Vec> => {
      const P = new Map(body.map((id) => [id, at(id)]));
      for (const y of yielding) for (const id of y.ids) P.set(id, add(y.pivot, rotate(sub(y.from.get(id)!, y.pivot), y.rotation * given(f))));
      if (turnT) for (const [id, p] of P) P.set(id, rotate(p, theta * k));
      return P;
    };
    const shapeM = (k: number): Map<string, Vec> => new Map(ids.map((id) => [id, rotate(at(id), fin.rotM * k)]));
    // Something else in the way (not the water round about, which is pushed aside): the two meet
    // beside it, each going straight to a place off the line that joins them. One that is come
    // to where it is cannot do that: then this is not the way.
    const others = [...this.w.atoms.values()].filter((x) => !x.crowd && !x.gone && !now.has(x.id));
    const hits = (off: Vec): boolean => {
      for (let i = 1; i <= 16; i++) {
        const u = (PULL_MEET * i) / 16;
        const f = clamp(law.come(u), 0, 1), k = law.face(u);
        const parts: [string[], Map<string, Vec>, Vec, Vec][] = [[ids, shapeM(k), cM0, add(cM1, off)]];
        if (mutual) parts.push([body, shapeT(k, f), cT0, add(cT1, off)]);
        for (const [list, S, a0, a1] of parts) {
          const m = centroid(list.map((id) => S.get(id)!));
          const c = lerpV(a0, a1, f);
          for (const id of list) {
            const p = add(c, sub(S.get(id)!, m));
            const r = element(this.w.atoms.get(id)!.el).r;
            if (others.some((o) => dist(p, o) < r + element(o.el).r + 2)) return true;
          }
        }
      }
      return false;
    };
    if (others.length && hits({ x: 0, y: 0 })) {
      if (!mutual) return false;
      const n = { x: -e.y, y: e.x };
      const off = [24, 40, 56, 72, 90, 110].flatMap((l) => [scale(n, l), scale(n, -l)]).find((o) => !hits(o));
      if (off) {
        cT1 = add(cT1, off);
        cM1 = add(cM1, off);
      }
    }
    if (mutual) this.gather(body, shapeT, cT1, law, wT);
    else if (yielding.length) this.gather([...giving], shapeT, cT1, law, wT, true);
    this.gather(ids, shapeM, cM1, law, wM);
    // (A lone atom is not turned: its electrons face the other.)
    if (comp.length === 1) this.w.atoms.get(mover)!.face = want + theta;
    if (this.follow) {
      const single = this.w.atoms.get(mover)!.rad > 0 && this.w.atoms.get(target)!.rad > 0;
      if (other.length === 1) this.turnElectrons(target, want + theta + Math.PI, single);
      if (comp.length === 1 && single) this.turnElectrons(mover, want + theta, single);
    }
    return true;
  }

  /** (intact) An ion that draws another to it, with nothing bonded to it, turns a pair to face it. */
  facePulled(cation: string, anion: string): void {
    this.A.pulls = [...(this.A.pulls ?? []), { a: cation, b: anion }];
    const [c, a] = [this.w.atoms.get(cation)!, this.w.atoms.get(anion)!];
    if (this.intact && !neighbors(this.w, anion).length && !a.lattice) this.turnElectrons(anion, angleOf(sub(c, a)));
  }

  /** The electrons of a lone atom turn until those that are nearest to it (its `single` one, if that is what will find a partner there) face the direction `to`. */
  turnElectrons(id: string, to: number, single = false): void {
    const at = this.w.atoms.get(id)!;
    const all = domainsInWorld(this.w, id);
    const lone = single ? all.filter((d) => d.single) : [];
    const doms = lone.length ? lone : all;
    if (!doms.length) return;
    const near = doms.reduce((b, d) => (angDiff(d.angle, to) < angDiff(b.angle, to) ? d : b), doms[0]);
    at.face = (at.face ?? -Math.PI / 4) + signedAng(near.angle, to);
  }

  /**
   * The same meeting for two that are about to condense (CompileOptions.encounter). The C that
   * gives up its -OH is met on the side away from its other groups, with the H that leaves beside
   * that -OH. Neither molecule goes round the other for that: each turns where it is, its groups
   * swinging to where they are needed as it turns, and the two close in. Of that arrangement and
   * its mirror image the one that asks for less turning is taken. False if it cannot be done.
   */
  condensationMeet(carbon: string, nitrogen: string, oxygen: string, hydrogen: string, into?: { at: Vec; back: Vec; carry: (ids: string[], shape: (k: number) => Map<string, Vec>, to: Vec) => void }): boolean {
    const ids1 = this.group(component(this.w, carbon)), ids2 = this.group(component(this.w, nitrogen));
    const all = [...ids1, ...ids2];
    const fixed = new Set([...this.w.crystals.values()].flat());
    if (all.some((id) => this.A.tracks.has(id) || fixed.has(id) || this.w.atoms.get(id)!.lattice || !!this.pieceOf(id))) return false;
    const A = (id: string) => this.w.atoms.get(id)!;
    const first = new Map(all.map((id) => [id, { x: A(id).x, y: A(id).y }]));
    const restore = () => { for (const [id, p] of first) Object.assign(A(id), p); };
    type Op = { pivot: string; ids: string[]; angle: number };
    const branch = (root: string, child: string): string[] | null => {
      const got = new Set([child]);
      const queue = [child];
      for (const id of queue) for (const n of neighbors(this.w, id)) {
        if (n.id === root) { if (id !== child) return null; continue; }
        if (!got.has(n.id)) { got.add(n.id); queue.push(n.id); }
      }
      return [...got];
    };
    const turn = (ops: Op[], pivot: string, list: string[], angle: number) => {
      const pv = { x: A(pivot).x, y: A(pivot).y };
      for (const id of list) Object.assign(A(id), add(pv, rotate(sub(A(id), pv), angle)));
      ops.push({ pivot, ids: list, angle });
    };
    const turnTo = (ops: Op[], root: string, child: string, angle: number, clear: boolean) => {
      const list = branch(root, child);
      if (!list) return;
      const pv = A(root);
      let rotation = signedAng(angleOf(sub(A(child), pv)), angle);
      if (clear) {
        const penalty = this.posePenalty(list);
        const pose = (th: number) => new Map(list.map((id) => [id, add(pv, rotate(sub(A(id), pv), th))]));
        const preferred = rotation;
        let best = penalty(pose(rotation));
        for (let degrees = 2; degrees <= 90 && best > 0; degrees += 2) for (const sign of [-1, 1]) {
          const th = preferred + sign * degrees * Math.PI / 180;
          const score = penalty(pose(th));
          if (score < best) { best = score; rotation = th; }
          if (best === 0) break;
        }
      }
      turn(ops, root, list, rotation);
    };
    // The molecule as a whole first, by what its largest group needs; then each group the rest of its way.
    const lead = (root: string, slot: (n: { id: string; order: number }) => number): number => {
      const nb = neighbors(this.w, root).map((n) => ({ n, size: branch(root, n.id)?.length ?? 0 })).sort((p, q) => q.size - p.size)[0];
      return nb && nb.size ? signedAng(angleOf(sub(A(nb.n.id), A(root))), slot(nb.n)) : 0;
    };
    const near = (x: string, y: string) => neighbors(this.w, x).some((n) => n.id === y || neighbors(this.w, n.id).some((k) => k.id === y));
    const apart = all.flatMap((x, i) => all.slice(i + 1).map((y): [string, string] => [x, y]))
      .filter(([x, y]) => !(x === carbon && y === nitrogen) && !near(x, y));
    // (`even`: see `five` below. Not where a large group, that goes round as one, would then lie over what is beside it.)
    const lay = (alpha: number, m: number, bend = 0, even = this.solo) => {
      restore();
      const ops1: Op[] = [], ops2: Op[] = [];
      // (A phosphate: the others keep the order in which they stand round it, or they would have to pass through each other.)
      const about = neighbors(this.w, carbon);
      const turnFrom = (id: string) => ((angleOf(sub(A(oxygen), A(carbon))) - angleOf(sub(A(id), A(carbon)))) * m + 4 * Math.PI) % (2 * Math.PI);
      const first4 = about.length === 4 && about.some((n) => n.order === 2) ? about.filter((n) => n.id !== oxygen).sort((p, q) => turnFrom(p.id) - turnFrom(q.id))[0].id : null;
      const rank = new Map(about.map((n) => [n.id, n.id === oxygen ? -1 : turnFrom(n.id)]));
      // (solo: there is room for the fifth before it comes, with nothing over the place where it is to be.)
      const five = even && about.length === 4 && about.every((n) => branch(carbon, n.id)) ? new Map(about.map((n) => n.id).sort((p, q) => rank.get(p)! - rank.get(q)!).map((id, i) => [id, ((100 - (200 / 3) * i) * Math.PI) / 180])) : null;
      const three = this.solo && about.length === 3 ? new Map(about.map((n) => n.id).sort((p, q) => rank.get(p)! - rank.get(q)!).map((id, i) => [id, [Math.PI / 2, 0, -Math.PI / 3][i]])) : null;
      const slotC = (n: { id: string; order: number }) => alpha + m * (five ? five.get(n.id)! : three ? three.get(n.id)! : n.id === oxygen ? Math.PI / 2 : (first4 ? n.id === first4 : n.order === 2) ? 0 : -Math.PI / 3);
      turn(ops1, carbon, ids1, lead(carbon, slotC));
      const nbC = first4 || five ? neighbors(this.w, carbon).sort((p, q) => rank.get(p.id)! - rank.get(q.id)!)
        : neighbors(this.w, carbon).sort((p, q) => Number(p.id !== oxygen && p.order === 1) - Number(q.id !== oxygen && q.order === 1));
      for (const n of nbC) turnTo(ops1, carbon, n.id, slotC(n), !five && n.id !== oxygen && (first4 ? n.id !== first4 : n.order === 1));
      const oldH = neighbors(this.w, oxygen).find((n) => n.id !== carbon)!.id;
      // (solo: with a pair on either side of it, so that no pair has to pass an H when the O has become a water.)
      turnTo(ops1, oxygen, oldH, alpha + (m * (this.solo ? 60 : 14.5) * Math.PI) / 180, false);
      // (The H of an -OH that lies beside the one that leaves points away from it.)
      const ownH = first4 && neighbors(this.w, first4).find((n) => A(n.id).el === 'H')?.id;
      if (ownH) turnTo(ops1, first4!, ownH, five ? alpha : alpha - (m * 70 * Math.PI) / 180, false);
      const slotN = (n: { id: string }) => alpha + (n.id === hydrogen ? m * Math.PI / 2 : A(n.id).el === 'H' ? -m * Math.PI / 2 : Math.PI + bend);
      turn(ops2, nitrogen, ids2, lead(nitrogen, slotN));
      for (const n of neighbors(this.w, nitrogen)) turnTo(ops2, nitrogen, n.id, slotN(n), false);
      const to = add(A(carbon), fromAngle(alpha + Math.PI, this.contact(A(carbon).el, A(nitrogen).el, bondLength(A(carbon).el, A(nitrogen).el, 1))));
      const by = sub(to, A(nitrogen));
      for (const id of ids2) shift(A(id), by);
      const V = sub(centroid(ids2.map(A)), centroid(ids1.map(A)));
      let cost = [...ops1, ...ops2].reduce((sum, op) => sum + Math.abs(op.angle) * op.ids.length, 0);
      // (solo: nor one in which two groups would have to pass through each other to change places round their atom.)
      if (this.solo) for (const id of [carbon, nitrogen]) {
        const nb = neighbors(this.w, id).map((n) => n.id);
        const hand = (at: (x: string) => Vec) => Math.sign(Math.sin(angleOf(sub(at(nb[1]), at(id))) - angleOf(sub(at(nb[0]), at(id)))) + Math.sin(angleOf(sub(at(nb[2]), at(id))) - angleOf(sub(at(nb[1]), at(id)))) + Math.sin(angleOf(sub(at(nb[0]), at(id))) - angleOf(sub(at(nb[2]), at(id)))));
        if (nb.length === 3 && hand((x) => first.get(x)!) !== hand(A)) cost += 400;
      }
      // (clack: not a way that leaves atoms lying over each other, of the two or of one; long ones bend out of it a little.)
      if (this.clack) for (const [x, y] of apart) {
        cost += 8 * Math.max(0, element(A(x).el).r + element(A(y).el).r + 1 - dist(A(x), A(y)));
      }
      return { ops1, ops2, V, even: !!five, cost: cost + 4 * Math.abs(bend) + (this.solo && !five ? 60 : 0) };
    };
    const c10 = centroid(ids1.map((id) => first.get(id)!)), c20 = centroid(ids2.map((id) => first.get(id)!));
    const e = norm(sub(c20, c10));
    // (In the pocket of an enzyme the way they lie is given: the one that gives up its -OH on the left, that -OH below.)
    let best: { alpha: number; m: number; bend: number; even: boolean; cost: number } | null = into ? { alpha: Math.PI, m: -1, bend: 0, even: this.solo, cost: 0 } : null;
    if (!into) for (const even of this.solo && lay(0, 1).even ? [true, false] : [false]) for (const m of [1, -1]) for (const bend of this.clack ? [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9] : [0]) {
      let alpha = 0;
      let got = lay(alpha, m, bend, even);
      for (let i = 0; i < 3; i++) {
        alpha = signedAng(0, alpha + signedAng(angleOf(got.V), angleOf(e)));
        got = lay(alpha, m, bend, even);
      }
      if (!best || got.cost < best.cost) best = { alpha, m, bend, even, cost: got.cost };
    }
    const fin = lay(best!.alpha, best!.m, best!.bend, best!.even);
    const own = sub(centroid(ids1.map(A)), A(carbon));
    restore();
    this.noteTurn(component(this.w, carbon), fin.ops1[0].angle);
    this.noteTurn(component(this.w, nitrogen), fin.ops2[0].angle);
    const posed = (ops: Op[], list: string[], k: number): Map<string, Vec> => {
      const P = new Map(list.map((id) => [id, { ...first.get(id)! }]));
      for (const op of ops) {
        const pv = { ...P.get(op.pivot)! };
        for (const id of op.ids) P.set(id, add(pv, rotate(sub(P.get(id)!, pv), op.angle * k)));
      }
      return P;
    };
    if (into) {
      const c = add(into.at, own);
      into.carry(ids1, (k) => posed(fin.ops1, ids1, k), add(c, into.back));
      into.carry(ids2, (k) => posed(fin.ops2, ids2, k), add(c, fin.V));
      return true;
    }
    const weigh = (list: string[]) => list.reduce((sum, id) => sum + (A(id).el === 'H' ? 0.15 : 1), 0);
    const w1 = weigh(ids1), w2 = weigh(ids2);
    const closing = dist(c10, c20) - Math.hypot(fin.V.x, fin.V.y);
    const c11 = add(c10, scale(e, closing * clamp(w2 / (w1 + w2), 0.2, 0.8)));
    const law = this.meeting(Math.abs(closing), this.secs);
    this.gather(ids1, (k) => posed(fin.ops1, ids1, k), c11, law, w1);
    this.gather(ids2, (k) => posed(fin.ops2, ids2, k), add(c11, fin.V), law, w2);
    return true;
  }

  /** 중심 원자를 축으로 가지 전체를 돌린다. 고리가 축으로 되돌아오면 건드리지 않는다. */
  turnBranch(root: string, child: string, angle: number, t0: number, t1: number, clear = false): void {
    const ids = new Set([child]);
    const queue = [child];
    for (const id of queue) for (const n of neighbors(this.w, id)) {
      if (n.id === root) { if (id !== child) return; continue; }
      if (!ids.has(n.id)) { ids.add(n.id); queue.push(n.id); }
    }
    const pivot = { ...this.w.atoms.get(root)! };
    let rotation = signedAng(angleOf(sub(this.w.atoms.get(child)!, pivot)), angle);
    if (clear) {
      const penalty = this.posePenalty([...ids]);
      const pose = (theta: number) => new Map([...ids].map((id) =>
        [id, add(pivot, rotate(sub(this.w.atoms.get(id)!, pivot), theta))]));
      const preferred = rotation;
      let best = penalty(pose(rotation));
      for (let degrees = 2; degrees <= 90 && best > 0; degrees += 2) for (const sign of [-1, 1]) {
        const theta = preferred + sign * degrees * Math.PI / 180;
        const score = penalty(pose(theta));
        if (score < best) { best = score; rotation = theta; }
        if (best === 0) break;
      }
    }
    this.moveGroup([...ids], pivot, [pivot, pivot], rotation, t0, t1);
  }

  /**
   * Turn a branch to where it will end up, without a path yet: the caller decides when it swings
   * (as another molecule gets near). Null if the branch already has a path in this step or is part of a ring.
   */
  turnBranchLater(root: string, child: string, angle: number): { ids: string[]; pivot: Vec; rotation: number; from: Map<string, Vec> } | null {
    const ids = new Set([child]);
    const queue = [child];
    for (const id of queue) for (const n of neighbors(this.w, id)) {
      if (n.id === root) { if (id !== child) return null; continue; }
      if (!ids.has(n.id)) { ids.add(n.id); queue.push(n.id); }
    }
    if ([...ids].some((id) => this.A.tracks.has(id))) return null;
    const pivot = { x: this.w.atoms.get(root)!.x, y: this.w.atoms.get(root)!.y };
    const rotation = signedAng(angleOf(sub(this.w.atoms.get(child)!, pivot)), angle);
    const from = new Map<string, Vec>();
    for (const id of ids) {
      const at = this.w.atoms.get(id)!;
      from.set(id, { x: at.x, y: at.y });
      Object.assign(at, add(pivot, rotate(sub(at, pivot), rotation)));
    }
    return { ids: [...ids], pivot, rotation, from };
  }

  /** 분자 안팎에서 결합도 공통 이웃도 없는 원자쌍에 필요한 여백을 계산한다. */
  posePenalty(ids: string[], margin = 3.5, during = false): PosePenalty {
    const moved = new Set(ids);
    // (What a phosphate has let go is on its way out, and the atoms that go round into its place follow it.)
    // (Nor is one half of a molecule that has been cut in the way of what the other half gets: it is thrown off.)
    const leaving = new Set([...(this.eased.some((x) => moved.has(x.id)) ? this.drift.flatMap((d) => d.ids) : []), ...(ids.length <= 2 && this.cutOff.length && !ids.some((id) => this.cutOff.includes(id)) ? this.cutOff : [])]);
    const atoms = [...this.w.atoms.values()].filter((a) => !a.gone && !leaving.has(a.id) && (!a.crowd || moved.has(a.id)));
    const adjacent = new Map(atoms.map((a) => [a.id, new Set(neighbors(this.w, a.id).map((n) => n.id))]));
    const pairs: { a: Atom; b: Atom; min: number }[] = [];
    const molecules = new Map<string, Set<string>>();
    const kin = (id: string): Set<string> => {
      let g = molecules.get(id);
      if (!g) {
        g = new Set([id]);
        for (const x of g) for (const y of adjacent.get(x) ?? []) g.add(y);
        for (const x of g) molecules.set(x, g);
      }
      return g;
    };
    for (let i = 0; i < atoms.length; i++) for (const b of atoms.slice(i + 1)) {
      const a = atoms[i];
      if (!moved.has(a.id) && !moved.has(b.id)) continue;
      // (clack: two atoms on the same atom keep an angle between them that can be read, 80° or more.)
      if (this.clack && !during && moved.has(a.id) !== moved.has(b.id) && !adjacent.get(a.id)!.has(b.id)) {
        const hub = [...adjacent.get(a.id)!].find((id) => adjacent.get(b.id)!.has(id));
        if (hub) {
          const h = this.w.atoms.get(hub)!.el;
          const [p, q] = [bondLength(a.el, h, getBond(this.w, a.id, hub)!.order), bondLength(b.el, h, getBond(this.w, b.id, hub)!.order)];
          pairs.push({ a, b, min: Math.sqrt(p * p + q * q - 2 * p * q * Math.cos((80 * Math.PI) / 180)) });
          continue;
        }
      }
      if (adjacent.get(a.id)!.has(b.id) || [...adjacent.get(a.id)!].some((id) => adjacent.get(b.id)!.has(id))) continue;
      if (during && (getBond(this.A.before, a.id, b.id) || neighbors(this.A.before, a.id)
        .some((n) => !!getBond(this.A.before, n.id, b.id)))) continue;
      // 보간 오차가 끝점 여백을 깎지 않도록 반 단위를 더 둔다.
      // (clack: an H stands well off the atoms of its own molecule that it is not bonded to, so that whose it is can be read.)
      const own = this.clack && !during && (a.el === 'H') !== (b.el === 'H') && kin(a.id).has(b.id);
      pairs.push({ a, b, min: element(a.el).r + element(b.el).r + (own ? Math.max(margin, 14) : margin) });
    }
    const penalty = (pose: Map<string, Vec>, limit = Infinity): number => {
      let sum = 0;
      for (const { a, b, min } of pairs) {
        const p = pose.get(a.id) ?? a, q = pose.get(b.id) ?? b;
        const dx = p.x - q.x, dy = p.y - q.y;
        if (Math.abs(dx) >= min || Math.abs(dy) >= min) continue;
        sum += Math.max(0, min - dist(p, q)) ** 2;
        if (sum >= limit) return sum;
      }
      return sum;
    };
    return Object.assign(penalty, { ids: [...new Set(pairs.flatMap(({ a, b }) => [a.id, b.id]))] });
  }

  /** C–N 접촉과 O–H 전달을 동시에 준비한다. 각도는 화면 배치를 위한 값이다. */
  condensationApproach(carbon: string, nitrogen: string, oxygen: string, hydrogen: string): void {
    const C = this.w.atoms.get(carbon)!;
    const N = this.w.atoms.get(nitrogen)!;
    // 반응할 O를 먼저 놓고 나머지 가지를 빈틈으로 돌린다. 가지 내부 결합 길이는 유지한다.
    const branches = neighbors(this.w, carbon).sort((a, b) =>
      Number(a.id !== oxygen && a.order === 1) - Number(b.id !== oxygen && b.order === 1));
    for (const n of branches) {
      const flexible = n.id !== oxygen && n.order === 1;
      this.turnBranch(carbon, n.id, n.id === oxygen ? Math.PI / 2 : n.order === 2 ? 0 : -Math.PI / 3, 0, 0.3, flexible);
    }
    const oldH = neighbors(this.w, oxygen).find((n) => n.id !== carbon)!.id;
    this.turnBranch(oxygen, oldH, 14.5 * Math.PI / 180, 0.3, 0.45);
    for (const n of neighbors(this.w, nitrogen)) {
      this.turnBranch(nitrogen, n.id, n.id === hydrogen ? Math.PI / 2 : this.w.atoms.get(n.id)!.el === 'H' ? -Math.PI / 2 : Math.PI, 0, 0.3);
    }
    const from = { x: N.x, y: N.y };
    const goal = add(C, { x: -bondLength(C.el, N.el, 1), y: 0 });
    const target = component(this.w, carbon).map((id) => this.w.atoms.get(id)!);
    const moving = component(this.w, nitrogen);
    const clearance = Math.max(...target.map((a) => dist(a, C) + element(a.el).r)) +
      Math.max(...moving.map((id) => dist(this.w.atoms.get(id)!, N) + element(this.w.atoms.get(id)!.el).r)) + 20;
    // 아래쪽 외곽으로 들어간다. 마지막 구간에서는 회전하지 않는다.
    const low = Math.max(C.y, from.y) + clearance;
    const path = rounded([from, { x: from.x, y: low }, { x: goal.x - clearance, y: low }, { x: goal.x - clearance, y: goal.y }, goal], 3);
    const ids = this.group(moving);
    const route = this.clearRoute(ids, from, goal, 0, 0.45, 1, { path, turnBy: 1 }, 'pull');
    this.moveGroup(ids, from, route.path, 0, 0.45, 1, 1, 'pull');
  }

  /** The O of the -OH that `a` gives up, if the next step condenses `a` with `b`. */
  leavingOH(a: string, b: string): Atom | null {
    for (const c of this.upcoming) {
      if (c.op !== 'condensation' || c.args.length < 2) continue;
      try {
        if (this.atom(c.args[0]) !== a || this.atom(c.args[1]) !== b) continue;
      } catch {
        continue;
      }
      const oh = this.groupOH(a);
      if (oh) return oh;
    }
    return null;
  }

  /** The O of the –OH bonded to atom `a`. */
  groupOH(a: string): Atom | undefined {
    return neighbors(this.w, a)
      .map((n) => this.w.atoms.get(n.id)!)
      .find((o) => o.el === 'O' && neighbors(this.w, o.id).length === 2 && neighbors(this.w, o.id).some((x) => this.w.atoms.get(x.id)!.el === 'H'));
  }

  /** move w to right / move w to 300,200 / move w near a */
  move(a: string[]): void {
    const [ref, kw, ...rest] = a;
    if (!ref || (kw !== 'to' && kw !== 'near')) this.fail('move는 이렇게 적어요: move w to right');
    const comp = this.mol(ref);
    const ids = this.group(comp);
    const c = centerOf(this.w, comp);
    let goal: Vec;
    if (kw === 'near') goal = this.placementPoint({ kind: 'near', ref: rest[0], dir: rest[1] ?? 'right' }, 0, 1);
    else {
      const xy = rest[0]?.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
      goal = xy ? { x: parseFloat(xy[1]), y: parseFloat(xy[2]) } : regionCenter(this.region(rest[0]));
    }
    this.moveGroup(ids, c, [c, goal], 0, 0, 1);
    this.focusMol(comp);
  }

  // ------------------------------------------------------------ ops: solvent

  freeSolvent(): string[][] {
    const attached = new Set([...this.w.attached.values()].flat());
    return allComponents(this.w).filter((c) => {
      const a = this.w.atoms.get(c[0])!;
      if (!a.crowd) return false;
      if (formulaOf(this.w, c) !== 'H2O') return false;
      return !c.some((x) => attached.has(x));
    });
  }

  /** Where the water molecules of a hydration shell go, and which end faces the ion. */
  shellTargets(comp: string[], n?: number): { pos: Vec; u: Vec; mode: 'O' | 'H' }[] {
    const q = componentCharge(this.w, comp);
    const out: { pos: Vec; u: Vec; mode: 'O' | 'H' }[] = [];
    if (comp.length === 1) {
      const at = this.w.atoms.get(comp[0])!;
      const r = element(at.el).r;
      const k = n ?? (Math.abs(q) >= 2 ? 6 : 4);
      const off = this.rng.range(0, Math.PI / 2);
      for (let i = 0; i < k; i++) {
        const u = fromAngle(off + (2 * Math.PI * i) / k);
        // Six waters need a little more room than four so their H atoms do not collide.
        if (q > 0) out.push({ pos: add(at, scale(u, r + element('O').r + (k >= 6 ? (this.clack ? 20 : 14) : this.clack ? 9 : 7))), u, mode: 'O' });
        else out.push({ pos: add(at, scale(u, r + element('H').r + 12)), u, mode: 'H' });
      }
      return out;
    }
    // Polyatomic: find the charged atom.
    const charged = comp.map((id) => this.w.atoms.get(id)!).find((a) => {
      const fc = element(a.el).valence - a.lp * 2 - a.rad - neighbors(this.w, a.id).reduce((s, x) => s + x.order, 0);
      return fc !== 0;
    });
    if (!charged) return out;
    if (q > 0) {
      for (const nb of neighbors(this.w, charged.id)) {
        const h = this.w.atoms.get(nb.id)!;
        if (h.el !== 'H') continue;
        const u = norm(sub(h, charged));
        out.push({ pos: add(h, scale(u, 50)), u, mode: 'O' });
      }
    } else {
      const dirs = lonePairDirsInWorld(this.w, charged.id, charged.lp);
      for (const d of dirs) {
        const u = fromAngle(d);
        out.push({ pos: add(charged, scale(u, element(charged.el).r + 40)), u, mode: 'H' });
      }
    }
    return out.slice(0, n ?? out.length);
  }

  /** Pose (atom positions) of a water molecule placed at a shell target. */
  waterPose(water: string[], target: { pos: Vec; u: Vec; mode: 'O' | 'H' }): { pivot: Vec; goal: Vec; rot: number } {
    const O = water.map((id) => this.w.atoms.get(id)!).find((a) => a.el === 'O')!;
    const Hs = water.map((id) => this.w.atoms.get(id)!).filter((a) => a.el === 'H');
    const bis = norm(add(sub(Hs[0], O), sub(Hs[1], O)));
    if (target.mode === 'O') {
      // O faces the ion: the H end points away along u.
      const rot = signedAng(angleOf(bis), angleOf(target.u));
      return { pivot: { x: O.x, y: O.y }, goal: target.pos, rot };
    }
    // One H points at the ion: O–H1 bond along −u, O sits further out.
    const oh = sub(Hs[0], O);
    const rot = signedAng(angleOf(oh), angleOf(scale(target.u, -1)));
    const goalO = add(target.pos, scale(target.u, bondLength('O', 'H')));
    return { pivot: { x: O.x, y: O.y }, goal: goalO, rot };
  }

  /**
   * (clack) The places of a shell where nothing else is: round a single atom the whole ring is
   * turned to where it fits best, and a place that something other than water still fills is left out.
   */
  clearTargets(comp: string[], n?: number): { pos: Vec; u: Vec; mode: 'O' | 'H' }[] {
    const targets = this.shellTargets(comp, n);
    const others = [...this.w.atoms.values()].filter((a) => !a.crowd && !a.gone && !comp.includes(a.id));
    const held = new Set([...this.w.attached.values()].flat().flatMap((id) => component(this.w, id)));
    for (const id of held) if (this.w.atoms.has(id)) others.push(this.w.atoms.get(id)!);
    const inside = (tg: { pos: Vec; u: Vec; mode: 'O' | 'H' }): number => {
      let sum = 0;
      // (The molecule as it will lie: its O, and its H atoms on the far side; or one H, then the O.)
      const parts: [Vec, number][] = tg.mode === 'O'
        ? [[tg.pos, 16], [add(tg.pos, scale(rotate(tg.u, 0.91), 30)), 13], [add(tg.pos, scale(rotate(tg.u, -0.91), 30)), 13]]
        : [[tg.pos, 13], [add(tg.pos, scale(tg.u, 30)), 16]];
      for (const [p, r] of parts) for (const o of others) sum += Math.max(0, element(o.el).r + r - dist(o, p));
      return sum;
    };
    let best = targets;
    if (comp.length === 1 && targets.length) {
      const at = this.w.atoms.get(comp[0])!;
      const step = (2 * Math.PI) / targets.length / 12;
      const cost = (list: typeof targets) => list.reduce((sum, tg) => sum + inside(tg), 0);
      let least = cost(targets);
      for (let i = 1; i < 12 && least > 0; i++) {
        const turned = targets.map((tg) => ({ ...tg, u: rotate(tg.u, step * i), pos: add(at, rotate(sub(tg.pos, at), step * i)) }));
        const c = cost(turned);
        if (c < least - 1e-6) [best, least] = [turned, c];
      }
    }
    const free = best.filter((tg) => inside(tg) < 6);
    return free.length ? free : best;
  }

  /** Bring solvent molecules around a solute; returns the anchors of the shell. */
  hydrate(comp: string[], t0: number, t1: number, n?: number, more = false): string[] {
    let targets = this.clack ? this.clearTargets(comp, n) : this.shellTargets(comp, n);
    // (`more`: to what is round it already, only where there is room for another.)
    if (more) {
      const own = new Set(comp), there = [...this.w.atoms.values()].filter((a) => !a.gone && !own.has(a.id) && (!a.crowd || [...this.w.attached.values()].flat().some((id) => this.w.atoms.has(id) && component(this.w, id).includes(a.id))));
      // (From when it gets there on, wherever the two are by then.)
      const lead = this.w.atoms.get(anchorOf(this.w, comp))!, way = reader(this.A.tracks.get(lead.id), lead), when = Array.from({ length: 7 }, (_, i) => lerp(t1, 1, i / 6));
      const by = when.map((t) => sub(way(t), lead));
      const ways = there.map((a) => { const read = reader(this.A.tracks.get(a.id), a); return { r: element(a.el).r, at: when.map((t) => ({ ...read(t) })) }; });
      targets = targets.filter((tg) => {
        const O = tg.mode === 'O' ? tg.pos : add(tg.pos, scale(tg.u, bondLength('O', 'H')));
        return ways.every((a) => a.at.every((p, i) => dist(p, add(O, by[i])) > a.r + 27));
      });
    }
    if (!targets.length) return [];
    // (magnet: only from the same water, not from the other beaker.)
    const home = (p: Vec) => { const off = (r: Region) => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h)); return Object.values(this.stage.regions).reduce((a, b) => (off(b) < off(a) ? b : a)); };
    const pool = this.magnet && this.stage.electrodes ? this.freeSolvent().filter((c) => home(centerOf(this.w, c)) === home(centerOf(this.w, comp))) : this.freeSolvent();
    // Pair places and water molecules shortest first, so that their paths do not cross.
    const pairs: { ti: number; wi: number; d: number }[] = [];
    targets.forEach((tg, ti) =>
      pool.forEach((c, wi) => {
        let d = dist(centerOf(this.w, c), tg.pos);
        // (`more`: only what is near enough to be there in time without a rush.)
        if (d > (more ? Math.min(420, 125 * (t1 - t0) * this.secs) : 420)) return;
        // (magnet: by the way that it has to go.)
        if (this.magnet) {
          const pose = this.waterPose(c, tg), path = this.inward(pose.pivot, pose.goal, tg.u, comp);
          if (path.length > 2) d = polyLength(path) + 50;
          if (more && d > 150 * (t1 - t0) * this.secs) return;
        }
        pairs.push({ ti, wi, d });
      }),
    );
    pairs.sort((p, q) => p.d - q.d);
    const byTarget = new Map<number, { wi: number; d: number }>();
    const used = new Set<number>();
    for (const pr of pairs) {
      if (byTarget.has(pr.ti) || used.has(pr.wi)) continue;
      byTarget.set(pr.ti, { wi: pr.wi, d: pr.d });
      used.add(pr.wi);
    }
    // The nearest water arrives first and the others follow one by one, rather than all at once.
    const order = targets.map((_, ti) => ti).sort((p, q) => (byTarget.get(p)?.d ?? 999) - (byTarget.get(q)?.d ?? 999));
    const span = t1 - t0;
    const shell: string[] = [];
    if (more) targets = targets.filter((_, ti) => byTarget.has(ti));
    if (more && !targets.length) return [];
    if (this.magnet) {
      const got = [...byTarget].sort(([p], [q]) => p - q).map(([, x]) => x);
      if (more) got.forEach((x, i) => byTarget.set(i, x));
      const come = targets.map((tg, ti) => {
        const got = byTarget.get(ti);
        if (got) return pool[got.wi];
        const water = this.spawn('H2O', this.autoName('~H2O'), true, add(tg.pos, scale(tg.u, 140)), this.rng.range(0, 6.28));
        for (const id of water) this.A.appear.add(id);
        return water;
      });
      const waters = this.shared(come, targets).map((ids, i) => ({ ids, pose: this.waterPose(ids, targets[i]), u: targets[i].u, t0, t1 }));
      const far = Math.max(...waters.map((w) => dist(w.pose.pivot, w.pose.goal)), 1);
      for (const w of waters) w.t1 = t0 + span * (0.7 + 0.3 * (dist(w.pose.pivot, w.pose.goal) / far));
      shell.push(...this.drawWater(comp, waters, more).map((ids) => anchorOf(this.w, ids)));
      const key = anchorOf(this.w, comp);
      this.w.attached.set(key, [...(this.w.attached.get(key) ?? []), ...shell]);
      return shell;
    }
    order.forEach((ti, i) => {
      const tg = targets[ti];
      const got = byTarget.get(ti);
      let water: string[];
      if (!got) {
        // No free water close by: a water molecule drifts in from outside.
        const start = add(tg.pos, scale(tg.u, 140));
        water = this.spawn('H2O', this.autoName('~H2O'), true, start, this.rng.range(0, 6.28));
        for (const id of water) this.A.appear.add(id);
      } else water = pool[got.wi];
      const s0 = t0 + (order.length > 1 ? ((this.weight ? 0.1 : 0.4) * span * i) / (order.length - 1) : 0);
      // (Weight: all are drawn from the start, the nearer are there first; none has to race.)
      const s1 = this.weight ? t0 + span * (0.6 + (order.length > 1 ? (0.4 * i) / (order.length - 1) : 0.4)) : s0 + 0.6 * span;
      const pose = this.waterPose(water, tg);
      // Come in from outside the shell along its own direction, not across the ion.
      const outside = add(pose.goal, scale(tg.u, 60));
      const path = this.magnet ? this.inward(pose.pivot, pose.goal, tg.u, comp) : this.weight ? this.openWay(pose.pivot, outside, pose.goal, new Set(comp)) : [pose.pivot, outside, pose.goal];
      this.moveGroup(water, pose.pivot, path, pose.rot, s0, s1, 1, 'pull');
      shell.push(anchorOf(this.w, water));
    });
    const key = anchorOf(this.w, comp);
    this.w.attached.set(key, [...(this.w.attached.get(key) ?? []), ...shell]);
    return shell;
  }

  /** solvate a / solvate all */
  solvate(a: string[]): void {
    const [ref, nStr] = a;
    if (!ref) this.fail('solvate는 이렇게 적어요: solvate a  또는  solvate all');
    const n = nStr && /^\d+$/.test(nStr) ? parseInt(nStr, 10) : undefined;
    let comps: string[][];
    if (ref === 'all') {
      const inCrystal = new Set([...this.w.crystals.values()].flat());
      const adsorbed = new Set(this.w.sites.map((s) => s.occupant).filter(Boolean) as string[]);
      comps = allComponents(this.w).filter((c) => {
        const at = this.w.atoms.get(c[0])!;
        if (at.crowd || c.some((x) => inCrystal.has(x) || adsorbed.has(x))) return false;
        if (this.w.attached.has(anchorOf(this.w, c))) return false;
        return componentCharge(this.w, c) !== 0;
      });
      if (!comps.length) this.warn('물 분자가 둘러쌀 이온이 없어요.');
    } else {
      const c = this.mol(ref);
      if (componentCharge(this.w, c) === 0) {
        this.warn(`${formulaOf(this.w, c)}는 전하가 없어서 물 분자가 둘러싸지 않아요.`);
        return;
      }
      comps = [c];
    }
    for (const c of comps) {
      this.hydrate(c, 0.05, 1, n);
      this.focusMol(c);
    }
  }

  // ------------------------------------------------------------ ops: diffusion

  /** diffuse a b to right */
  diffuse(a: string[]): void {
    const to = a.indexOf('to');
    if (to < 1 || !a[to + 1]) this.fail('diffuse는 이렇게 적어요: diffuse a to right');
    const region = this.region(a[to + 1]);
    for (const ref of a.slice(0, to)) {
      const comp = this.mol(ref);
      const c = centerOf(this.w, comp);
      const goal = this.freePoint(region, 30, 50) ?? randomInRegion(region, this.rng);
      const within = this.stage.regions[this.stage.defaultRegion] ?? null;
      if (this.weight) this.jostle(this.group(comp), [c, goal], 0, 1, within, this.rng.range(-2, 2));
      else this.moveGroup(this.group(comp), c, this.wander(c, goal, within), this.rng.range(-2, 2), 0, 1);
      this.A.trails.push(anchorOf(this.w, comp));
      this.focusMol(comp);
    }
  }

  /** spread Na+ Cl- in water : every matching particle wanders off to its own spot. */
  spread(a: string[]): void {
    const inI = a.indexOf('in');
    const refs = inI >= 0 ? a.slice(0, inI) : a;
    const region = inI >= 0 ? this.region(a[inI + 1]) : this.region(this.stage.defaultRegion);
    if (!refs.length) this.fail('spread는 이렇게 적어요: spread Na+ Cl- in water');
    const comps: string[][] = [];
    for (const ref of refs) {
      if (this.w.names.has(ref)) comps.push(this.mol(ref));
      else {
        const f = normalizeFormula(ref);
        const hits = allComponents(this.w).filter((c) => !this.w.atoms.get(c[0])!.crowd && sameFormula(this.w, c, f));
        if (!hits.length) this.fail(`장면에 ${f}이(가) 없어요.`);
        comps.push(...hits);
      }
    }
    const n = comps.length;
    const cols = Math.ceil(Math.sqrt(n * (region.w / region.h)));
    const rows = Math.ceil(n / cols);
    const slots: Vec[] = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        slots.push({
          x: region.x + ((i + 0.5) / cols) * region.w + this.rng.range(-20, 20),
          y: region.y + ((j + 0.5) / rows) * region.h + this.rng.range(-20, 20),
        });
      }
    }
    // Shuffle slots so neighbours do not stay neighbours.
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng.next() * (i + 1));
      [slots[i], slots[j]] = [slots[j], slots[i]];
    }
    comps.forEach((comp, i) => {
      const c = centerOf(this.w, comp);
      // (Not all at the same moment: each is bumped when something bumps into it.)
      if (this.weight) this.jostle(this.group(comp), [c, slots[i]], 0.05 + (0.09 * (i % 4)) / 3, 1 - 0.05 * this.rng.next(), region, this.rng.range(-2, 2));
      else this.moveGroup(this.group(comp), c, this.wander(c, slots[i], region), this.rng.range(-2, 2), 0, 1);
      this.A.trails.push(anchorOf(this.w, comp));
      this.focusMol(comp);
    });
  }

  // ------------------------------------------------------------ ops: phase changes

  needSurface(op: string): number {
    if (this.stage.surfaceY === undefined) this.fail(`${op}는 수면이 있는 interface 무대에서 써요.`);
    return this.stage.surfaceY;
  }

  pickSolvent(ref: string, pred: (c: string[]) => boolean, score: (c: string[]) => number): string[] {
    if (this.w.names.has(ref)) return this.mol(ref);
    const f = normalizeFormula(ref);
    const cands = allComponents(this.w).filter((c) => sameFormula(this.w, c, f) && pred(c));
    if (!cands.length) this.fail(`조건에 맞는 ${f}이(가) 없어요.`);
    cands.sort((p, q) => score(p) - score(q));
    return cands[0];
  }

  /** evaporate H2O : the water molecule nearest the surface breaks away into the air. */
  evaporate(a: string[]): void {
    const S = this.needSurface('evaporate');
    const ref = a[0] ?? 'H2O';
    const comp = this.pickSolvent(
      ref,
      (c) => centerOf(this.w, c).y > S && !this.A.focus.has(anchorOf(this.w, c)),
      (c) => centerOf(this.w, c).y,
    );
    this.detach(comp);
    const c = centerOf(this.w, comp);
    const air = this.stage.regions.air;
    const goal = { x: clamp(c.x + this.rng.range(-160, 160), air.x + 40, air.x + air.w - 40), y: this.rng.range(air.y + 40, S - 90) };
    if (this.magnet) {
      // The water below knocks it about, and up; the last blow takes it out through the surface, and there is hardly anything in the air to stop it.
      const out = { x: c.x + clamp((goal.x - c.x) * 0.15, -18, 18), y: Math.min(c.y, S + 20) }, deep = c.y - out.y;
      const side = this.rng.next() < 0.5 ? -1 : 1, bob = { x: lerp(c.x, out.x, 0.5) + side * clamp(deep * 0.25, 7, 16), y: lerp(c.y, out.y, 0.45) + 2 };
      const path = [c, bob, out, goal], at = [0, 0.3 + deep / 260, 0.62 + deep / 130], from = 0.04;
      const secs = (0.97 - from) * this.secs, air = clamp(dist(out, goal) / 330, 0.4, 0.42 * (secs - at[2]));
      const r = Math.max(...comp.map((id) => dist(this.w.atoms.get(id)!, c) + element(this.w.atoms.get(id)!.el).r)), wide = this.breadth(comp);
      const turn = side * this.rng.range(1.5, 2.9);
      this.tumble(comp, c, buffeted(path, [...at, secs], [0.18, 0.2, air], turn, [-side * 0.5, side * 0.35, clamp((side * 0.3 * dist(out, goal)) / wide, -2.2, 2.2)]), from, 0.97);
      at.forEach((s, i) => this.knocks.push({ t: from + s / this.secs, at: path[i], dir: norm(sub(path[i + 1], path[i])), r }));
    } else if (this.weight) {
      // The water below holds it until it is hit hard enough from there; then it is out, straight through the air.
      const out = { x: c.x + clamp((goal.x - c.x) * 0.2, -22, 22), y: S - 34 };
      const r = Math.max(...comp.map((id) => dist(this.w.atoms.get(id)!, c) + element(this.w.atoms.get(id)!.el).r));
      this.moveGroup(comp, c, [c, out, goal], this.rng.range(-3, 3), 0.2, 0.86, 1, 'push');
      this.knocks.push({ t: 0.2, at: c, dir: norm(sub(out, c)), r });
    } else {
      const path = [c, { x: c.x, y: S + 6 }, { x: c.x + this.rng.range(-20, 20), y: S - 40 }, ...this.wander({ x: c.x, y: S - 40 }, goal, air, 0.6).slice(1)];
      this.moveGroup(comp, c, path, this.rng.range(-3, 3), 0, 1);
    }
    this.A.trails.push(anchorOf(this.w, comp));
    this.focusMol(comp);
  }

  /** condense H2O : a water molecule in the air drops back into the liquid. */
  condense(a: string[]): void {
    const S = this.needSurface('condense');
    const ref = a[0] ?? 'H2O';
    const comp = this.pickSolvent(
      ref,
      (c) => centerOf(this.w, c).y < S && !this.A.focus.has(anchorOf(this.w, c)),
      (c) => -centerOf(this.w, c).y,
    );
    const c = centerOf(this.w, comp);
    const goal = { x: c.x + this.rng.range(-40, 40), y: S + 38 };
    if (this.weight) {
      // Drawn by the water, faster and faster; under its surface it is soon stopped.
      const at = { x: lerp(c.x, goal.x, 0.75), y: S };
      const part = dist(c, at) / Math.max(1, dist(c, at) + dist(at, goal));
      this.moveGroup(comp, c, [c, at, goal], this.rng.range(-1.2, 1.2), 0.04, 0.7, 1, plunged(part));
    } else {
      const path = [c, ...this.wander(c, { x: goal.x, y: S - 30 }, this.stage.regions.air, 0.5).slice(1), goal];
      this.moveGroup(comp, c, path, this.rng.range(-2, 2), 0, 1);
    }
    this.A.trails.push(anchorOf(this.w, comp));
    this.focusMol(comp);
  }

  /** dissolve 2 from s : ions at the crystal's edge get a water shell and leave. dissolve s1 s2 from s : these ions. */
  dissolve(a: string[]): void {
    const from = a.indexOf('from');
    const name = from >= 0 ? a[from + 1] : undefined;
    const head = from >= 0 ? a.slice(0, from) : [];
    const count = head.length === 1 && /^\d+$/.test(head[0]) ? parseInt(head[0], 10) : 0;
    if (!name || !head.length) this.fail('dissolve는 이렇게 적어요: dissolve 2 from s  (이온을 골라 녹이려면 dissolve s1 s2 from s)');
    const lattice = this.w.crystals.get(name);
    if (!lattice) this.fail(`'${name}'이라는 결정이 없어요.`);
    const picked = count
      ? []
      : head.map((ref) => {
          const c = this.mol(ref);
          if (!c.some((x) => lattice.includes(x))) this.fail(`${ref}은(는) ${name} 결정에 없어요.`);
          return c;
        });
    const n = count || picked.length;
    // (clack: one ion after another, each in its own stretch of the step. The water gathers round it, and pulls it out.)
    // (Weight: an ion that is out is still slowing down in the water while the next is being surrounded.)
    const after = this.weight ? 0.6 : 0;
    const total = Math.max(OP_DURATION.dissolve, (this.magnet ? 2.9 : 2.3) * n) + after;
    const turn = this.clack ? (1 - after / total) / n : 1;
    const [gather, out0] = this.magnet ? [0.53 * turn, 0.57 * turn] : this.clack ? [0.44 * turn, 0.5 * turn] : [0.42, 0.45];
    if (this.clack) this.durationOverride = total;
    let lastCharge = 0;
    for (let k = 0; k < n; k++) {
      const units = this.latticeUnits(lattice);
      if (!units.length) {
        this.warn('결정이 다 녹았어요.');
        break;
      }
      const centers = units.map((u) => centerOf(this.w, u));
      let spacing = Infinity;
      for (let i = 0; i < centers.length; i++) for (let j = i + 1; j < centers.length; j++) spacing = Math.min(spacing, dist(centers[i], centers[j]));
      if (!Number.isFinite(spacing)) spacing = 40;
      let unit: string[];
      if (picked.length) unit = picked[k];
      else {
        const score = (i: number) => {
          let nb = 0;
          for (let j = 0; j < centers.length; j++) if (j !== i && dist(centers[i], centers[j]) < spacing * 1.1) nb++;
          return nb * 10000 + centers[i].y * 10 + centers[i].x / 100;
        };
        const order = units.map((_, i) => i).sort((p, q) => score(p) - score(q));
        const best =
          order.find((i) => Math.sign(componentCharge(this.w, units[i])) !== lastCharge && score(i) < score(order[0]) + 10000) ?? order[0];
        unit = units[best];
      }
      lastCharge = Math.sign(componentCharge(this.w, unit));
      for (const id of unit) {
        const i = lattice.indexOf(id);
        if (i >= 0) lattice.splice(i, 1);
      }
      const pick = anchorOf(this.w, unit);
      const ion = centerOf(this.w, unit);
      const rest = this.latticeUnits(lattice).map((u) => centerOf(this.w, u));
      // Free directions: no lattice neighbour that way.
      const free: Vec[] = [];
      for (let i = 0; i < 8; i++) {
        const u = fromAngle((Math.PI * 2 * i) / 8 - Math.PI / 2);
        const probe = add(ion, scale(u, spacing));
        if (!rest.some((p) => dist(p, probe) < spacing * 0.6)) free.push(u);
      }
      const shellN = Math.min(3, Math.max(1, free.length));
      const q = componentCharge(this.w, unit);
      const r = this.ionRadius(unit);
      const sum = free.reduce((s, u) => add(s, u), { x: 0, y: 0 });
      const out = Math.hypot(sum.x, sum.y) > 1e-6 ? norm(sum) : { x: 0, y: -1 };
      // Water molecules of the shell sit at least a right angle apart, so they never overlap.
      const chosen: Vec[] = [];
      for (const u of [...free].sort((p, q2) => dist(p, out) - dist(q2, out))) {
        if (chosen.length >= shellN) break;
        if (chosen.every((v) => u.x * v.x + u.y * v.y < 0.05)) chosen.push(u);
      }
      // (magnet: only where it can get to without going through the solid, on the side to which the ion can go out of it.)
      const way = this.magnet ? this.wayOut(ion, r, q > 0, lattice, spacing) : null;
      if (way) {
        // (Nor where something is already.)
        const there = this.standing(new Set(unit)).filter((a) => !lattice.includes(a.id));
        const open = way.seats.filter((u) => there.every((a) => dist(a, add(ion, scale(u, q > 0 ? r + element('O').r + 7 : r + element('H').r + 12 + bondLength('O', 'H')))) > element(a.el).r + 20));
        chosen.splice(0, chosen.length, ...(open.length ? open : way.seats));
      }
      const targets = chosen.map((u) =>
        q > 0
          ? { pos: add(ion, scale(u, r + element('O').r + 7)), u, mode: 'O' as const }
          : { pos: add(ion, scale(u, r + element('H').r + 12)), u, mode: 'H' as const },
      );
      const pool = this.freeSolvent();
      const shell: string[] = [];
      const used = new Set<number>();
      const ways: Vec[][] = [], come: string[][] = [], seats: typeof targets = [];
      for (const tg of targets) {
        let bi = -1;
        let bd = Infinity;
        pool.forEach((c, i) => {
          if (used.has(i)) return;
          let d = dist(centerOf(this.w, c), tg.pos);
          if (this.magnet && d < bd) {
            // (By the way it has to go; not across that of another.)
            const pose = this.waterPose(c, tg), path = this.inward(pose.pivot, pose.goal, tg.u, unit);
            const solid = this.standing(new Set(unit)).filter((a) => !unit.includes(a.id));
            d = polyLength(path) + (path.length > 2 ? 40 : 0) + 3 * Array.from({ length: 13 }, (_, j) => polyAt(path, j / 13)).reduce((s, p) => s + solid.reduce((m, l) => Math.max(m, element(l.el).r + 20 - dist(l, p)), 0), 0) + 90 * ways.filter((o) => Array.from({ length: 11 }, (_, j) => j / 10).some((f) => dist(polyAt(o, f), polyAt(path, f)) < 46)).length;
          }
          if (d < bd) {
            bd = d;
            bi = i;
          }
        });
        let water: string[];
        if (bi < 0) {
          water = this.spawn('H2O', this.autoName('~H2O'), true, add(tg.pos, scale(tg.u, 140)), 0);
          for (const id of water) this.A.appear.add(id);
        } else {
          used.add(bi);
          water = pool[bi];
        }
        const pose = this.waterPose(water, tg);
        if (this.magnet) {
          const path = this.inward(pose.pivot, pose.goal, tg.u, unit);
          // (What is too far off to be there in time stays where it is: the ion finds water enough out in the open.)
          if (come.length && polyLength(path) > 130 * (gather + Math.min(k, 0.4) * turn) * total) continue;
          ways.push(path);
          come.push(water);
          seats.push(tg);
          continue;
        }
        const late = this.clack ? (0.12 * turn * shell.length) / Math.max(1, targets.length - 1) : 0;
        const early = this.weight ? Math.min(k, 0.4) * turn : 0;
        this.moveGroup(water, pose.pivot, [pose.pivot, pose.goal], pose.rot, k * (this.clack ? turn : 0) + late - early, k * (this.clack ? turn : 0) + gather - (this.clack ? 0.12 * turn - late : 0), 1, 'pull');
        shell.push(anchorOf(this.w, water));
      }
      if (this.magnet) {
        const waters = this.shared(come, seats).map((ids, i) => ({ ids, pose: this.waterPose(ids, seats[i]), u: seats[i].u, t0: k * turn - Math.min(k, 0.4) * turn, t1: k * turn + gather }));
        this.drawWater(unit, waters);
        shell.push(...waters.map((w) => anchorOf(this.w, w.ids)));
      }
      this.w.attached.set(pick, shell);
      const region = this.region(this.stage.defaultRegion);
      const groupIds = new Set(this.group(unit));
      const solutes = [...this.w.atoms.values()].filter((x) => !x.crowd && !groupIds.has(x.id) && !lattice.includes(x.id));
      let goal = { x: ion.x, y: ion.y - 160 };
      let bestScore = -Infinity;
      for (let i = 0; i < 40; i++) {
        const cand = {
          x: clamp(ion.x + out.x * 120 + this.rng.range(-170, 170), region.x + 70, region.x + region.w - 70),
          // Far enough below the top of the water that the shell around the ion stays in it too.
          y: clamp(ion.y + out.y * 80 - this.rng.range(110, 230), region.y + Math.max(70, r + 66), region.y + region.h - 70),
        };
        let near = 400;
        for (const o of solutes) near = Math.min(near, dist(o, cand));
        for (const j of lattice) near = Math.min(near, dist(this.w.atoms.get(j)!, cand) + 40);
        const score = Math.min(near, 220) - dist(cand, ion) * 0.15;
        if (score > bestScore) {
          bestScore = score;
          goal = cand;
        }
      }
      const start = { x: ion.x, y: ion.y };
      const path = this.wander(start, goal, region, 0.5);
      if (this.plannedMotion) {
        // 물이 모인 쪽으로 빠져나온다. 물이 닿기 전에는 이온을 움직이지 않는다.
        const held = this.group(unit);
        const pull = chosen.reduce((s, u) => add(s, u), { x: 0, y: 0 });
        const direction = way ? way.out : Math.hypot(pull.x, pull.y) > 1e-6 ? norm(pull) : out;
        let reach = Math.max(80, dist(start, goal));
        // 물까지 화면 안에 남을 수 있는 거리만 같은 방향으로 이동한다.
        for (const id of held) {
          const at = this.w.atoms.get(id)!, radius = element(at.el).r;
          for (const [value, delta, low, high] of [
            [at.x, direction.x, 14 + radius, this.stage.width - 14 - radius],
            [at.y, direction.y, Math.max(14, (this.stage.surfaceY ?? 2) + 12) + radius, this.stage.height - 14 - radius],
          ]) {
            if (delta > 1e-6) reach = Math.min(reach, Math.max(0, (high - value) / delta));
            if (delta < -1e-6) reach = Math.min(reach, Math.max(0, (low - value) / delta));
          }
        }
        goal = add(start, scale(direction, reach));
        if (this.clack) {
          goal = this.clearSpot(held, start, direction, lattice);
          if (this.magnet) {
            // Held by both: it leans out of its place, harder and harder, and all at once it is out; what held it springs back.
            const [g0, g1] = [k * turn + 0.3 * turn, k * turn + out0], by = scale(direction, 4.5);
            this.leans.push({ ids: held, at: (t) => scale(by, t <= g0 ? 0 : t < g1 ? ((t - g0) / (g1 - g0)) ** 2.4 : 1 - smooth(clamp(((t - g1) * total) / 0.25, 0, 1))) });
            this.recoil.push({ ids: [...lattice], dir: scale(direction, -1), hit: g1 });
          }
          const gone = k * turn + out0;
          if (this.magnet) this.afterwards.push(() => {
            // Out in the open it draws the water that it had no room for in the solid.
            if (this.w.atoms.has(unit[0])) this.hydrate(unit, gone + 0.45 / total, Math.min(1, gone + 0.45 / total + 1.7 / total), 4, true);
          });
          this.moveGroup(held, start, [start, goal], this.magnet ? (this.rng.next() < 0.5 ? -1 : 1) * this.rng.range(0.35, 0.8) : 0, k * turn + out0, this.weight ? Math.min(1, k * turn + out0 + 2 / total) : k * turn + turn, 1, 'push');
        } else this.moveGroup(held, start, [start, goal], 0, 0.45, 1);
        [...held, ...lattice].forEach((id) => this.causalMotion.add(id));
      } else this.moveGroup(this.group(unit), start, path, 0, 0.45, 1);
      this.A.trails.push(pick);
      this.focusMol(unit);
    }
    for (const more of this.afterwards.splice(0)) more();
  }
  afterwards: (() => void)[] = [];

  /**
   * CompileOptions.magnet: which way an ion can go out of a solid (the most open one, upward if there is a choice: there is the water),
   * and where round it, on that side, water has room beside the rest of the solid (directions from the ion).
   */
  wayOut(ion: Vec, r: number, plus: boolean, lattice: string[], spacing: number): { out: Vec; seats: Vec[] } {
    const solid = lattice.map((id) => this.w.atoms.get(id)!), region = this.region(this.stage.defaultRegion);
    const clear = (p: Vec, own: number) => Math.min(60, ...solid.map((a) => dist(a, p) - element(a.el).r - own));
    const open = (u: Vec) => {
      const room = Math.min(...[0.6, 1, 1.5, 2.2].map((f) => clear(add(ion, scale(u, spacing * f)), r)));
      const far = Math.min(170, u.x > 0.05 ? (region.x + region.w - ion.x) / u.x : u.x < -0.05 ? (region.x - ion.x) / u.x : 1e9, u.y > 0.05 ? (region.y + region.h - ion.y) / u.y : u.y < -0.05 ? (region.y - ion.y) / u.y : 1e9);
      return Math.min(room, 10) + 0.12 * far - 2 * u.y;
    };
    const dirs = Array.from({ length: 24 }, (_, i) => fromAngle((Math.PI * i) / 12)), out = dirs.reduce((m, u) => (open(u) > open(m) + 1e-6 ? u : m));
    const seat = (by: number): Vec | null => {
      const u = rotate(out, by), at = (d: number, x = 0) => add(ion, add(scale(u, d), scale(perp(u), x)));
      const parts: [Vec, number][] = plus ? [[at(r + 23), 14], [at(r + 41, 24), 9], [at(r + 41, -24), 9]] : [[at(r + 22), 9], [at(r + 52), 14]];
      return parts.every(([p, own]) => clear(p, own) >= 0) ? u : null;
    };
    const row = (list: number[]) => { const got = list.map(seat); return got.every((u) => u) ? (got as Vec[]) : null; };
    const deg = Math.PI / 180;
    let seats: Vec[] | null = null;
    for (const a of [100, 90, 80, 72]) seats ??= row([0, a * deg, -a * deg]);
    for (const a of [55, 48, 42, 38]) for (const s of [0, 12, -12]) seats ??= row([(s + a) * deg, (s - a) * deg]);
    return { out, seats: seats ?? [out] };
  }

  /** (magnet) What leans into a pull before it gives, and what springs back when something is torn out of it: added when the ways of the step are known. */
  leans: { ids: string[]; at: (t: number) => Vec }[] = [];
  recoil: { ids: string[]; dir: Vec; hit: number }[] = [];

  /**
   * Where an ion that is pulled out of a solid comes to rest, water and all: a way off on the side
   * its water pulls it to, clear of what else is in the water, and not across the solid.
   */
  clearSpot(held: string[], start: Vec, direction: Vec, lattice: string[], within?: Region, atLeast = 0): Vec {
    const reach = Math.max(atLeast, ...held.map((id) => dist(this.w.atoms.get(id)!, start) + element(this.w.atoms.get(id)!.el).r));
    const lying = lattice.map((id) => this.w.atoms.get(id)!);
    const others = allComponents(this.w)
      .filter((c) => !this.w.atoms.get(c[0])!.crowd && !c.some((id) => held.includes(id) || lattice.includes(id)))
      .map((c) => {
        const g = this.group(c);
        const at = centerOf(this.w, c);
        return { at, q: componentCharge(this.w, c), atoms: g.map((id) => this.w.atoms.get(id)!), r: Math.max(...g.map((id) => dist(this.w.atoms.get(id)!, at) + element(this.w.atoms.get(id)!.el).r)) };
      });
    const box = within
      ? { x0: within.x, x1: within.x + within.w, y0: within.y, y1: within.y + within.h }
      : { x0: 10, x1: this.stage.width - 10, y0: Math.max(14, (this.stage.surfaceY ?? 2) + 12), y1: this.stage.height - 10 };
    let best = { p: start, cost: Infinity };
    const like = this.magnet ? 125 : 150;
    const mine = held.map((id) => { const a = this.w.atoms.get(id)!; return { at: { x: a.x, y: a.y }, r: element(a.el).r }; });
    const charge = componentCharge(this.w, component(this.w, held[0]));
    for (let i = 0; i <= (this.magnet ? 26 : 20); i++) {
      const off = ((i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI) / 18;
      const u = rotate(direction, off);
      for (const far of [110, 140, 170, 205, 245, 290, 340]) {
        const p = add(start, scale(u, far));
        let cost = (this.magnet && far > like ? 0.3 : 0.12) * Math.abs(far - like) + 14 * Math.abs(off);
        // (Out of the stage, or into the air: the part that sticks out.)
        cost += 4 * (Math.max(0, box.x0 + reach - p.x) + Math.max(0, p.x + reach - box.x1) + Math.max(0, box.y0 + reach - p.y) + Math.max(0, p.y + reach - box.y1));
        // (magnet: nor in front of the mouth of a salt bridge, where others come out.)
        if (this.magnet && this.stage.bridge) for (const m of [this.stage.bridge.left, this.stage.bridge.right]) cost += 1.5 * Math.max(0, reach + 62 - dist(p, add(m, { x: 0, y: 40 })));
        for (const o of others) {
          cost += (this.magnet ? 0.25 : 1.6) * Math.max(0, reach + o.r + 6 - dist(o.at, p));
          if (this.magnet) {
            // (Atom by atom: nothing lies on anything. And like charges keep away from each other.)
            if (dist(o.at, p) < reach + o.r + 8) for (const h of mine) for (const a of o.atoms) cost += 3 * Math.max(0, h.r + element(a.el).r + 7 - dist(add(h.at, sub(p, start)), a));
            if (o.q * charge > 0) cost += 0.25 * Math.max(0, 190 - dist(o.at, p));
          }
          if (this.magnet) {
            // (Nor does it go through what is round another on its way.)
            const need = Math.min(reach + o.r + 6, dist(o.at, start));
            cost += 3 * Math.max(...[0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((f) => Math.max(0, need - dist(o.at, lerpV(start, p, f)))));
          } else for (const f of [0.35, 0.6, 0.8]) cost += 0.7 * Math.max(0, reach + o.r - 10 - dist(o.at, lerpV(start, p, f)));
        }
        // (magnet: nor may any of it go through the solid on its way out of it.)
        if (this.magnet) for (const h of mine) for (const l of lying) {
          const now = dist(h.at, l), need = h.r + element(l.el).r;
          for (const f of [0.08, 0.16, 0.25, 0.35, 0.5, 0.7, 1]) cost += 5 * Math.max(0, Math.min(need, now) - dist(add(h.at, scale(sub(p, start), f)), l));
        }
        if (this.magnet) for (const h of mine) for (const l of lying) cost += 2.4 * Math.max(0, h.r + element(l.el).r + 26 - dist(add(h.at, sub(p, start)), l));
        else for (const l of lying) for (const f of [0.5, 0.75, 1]) cost += 0.9 * Math.max(0, reach + element(l.el).r - dist(l, lerpV(start, p, f)));
        if (cost < best.cost - 1e-6) best = { p, cost };
      }
    }
    return best.p;
  }

  // ------------------------------------------------------------ ops: soil

  needSoil(op: string): Vec[][] {
    if (!this.stage.channels) this.fail(`${op}는 soil 무대에서 써요.`);
    return this.stage.channels;
  }

  sitesOf(anchorIds: string[]): typeof this.w.sites {
    const set = new Set(anchorIds);
    return this.w.sites.filter((s) => s.occupant && set.has(s.occupant));
  }

  /** Put a new cation on free clay sites (one site per unit of charge). */
  adsorbNew(ids: string[], region: Region | null): void {
    const q = componentCharge(this.w, ids);
    if (q <= 0) this.fail('점토 표면(음전하)에는 양이온만 흡착할 수 있어요.');
    const need = q;
    const byPlate = new Map<number, typeof this.w.sites>();
    for (const s of this.w.sites) {
      if (s.occupant) continue;
      if (region && s.region !== region.name) continue;
      if (!byPlate.has(s.plate)) byPlate.set(s.plate, []);
      byPlate.get(s.plate)!.push(s);
    }
    let chosen: typeof this.w.sites | null = null;
    const plates = [...byPlate.keys()].sort((p, q2) => p - q2);
    for (const p of plates) {
      const free = byPlate.get(p)!;
      const idxs = free.map((s) => this.w.sites.indexOf(s)).sort((x, y) => x - y);
      for (let i = 0; i + need - 1 < idxs.length; i++) {
        const run = idxs.slice(i, i + need);
        if (run[run.length - 1] - run[0] === need - 1) {
          chosen = run.map((k) => this.w.sites[k]);
          break;
        }
      }
      if (chosen) break;
    }
    if (!chosen) this.fail(`${region ? region.label + '의 ' : ''}점토에 빈 음전하 부위가 모자라요.`);
    const key = anchorOf(this.w, ids);
    for (const s of chosen) s.occupant = key;
    const p = this.sitePoint(chosen, ids);
    for (const id of ids) {
      const at = this.w.atoms.get(id)!;
      at.x = p.x;
      at.y = p.y;
    }
  }

  sitePoint(sites: { x: number; y: number; nx: number; ny: number }[], ids: string[]): Vec {
    const m = centroid(sites);
    const n = norm(sites.reduce((s, x) => add(s, { x: x.nx, y: x.ny }), { x: 0, y: 0 }));
    const r = Math.max(...ids.map((i) => element(this.w.atoms.get(i)!.el).r));
    return add(m, scale(n, r + 4));
  }

  nearestChannel(p: Vec): { ch: Vec[]; s: number; point: Vec } {
    const chans = this.needSoil('이 명령');
    let best = { ch: chans[0], s: 0, point: chans[0][0], d: Infinity };
    for (const ch of chans) {
      const n = polyNearest(ch, p);
      const d = dist(n.point, p);
      if (d < best.d) best = { ch, s: n.s, point: n.point, d };
    }
    return best;
  }

  /** exchange c1 with 2 H+ on clay */
  exchange(a: string[]): void {
    if (!this.stage.plates) this.fail('exchange는 점토가 있는 무대(soil, root)에서 써요.');
    const wi = a.indexOf('with');
    if (wi !== 1 || !a[wi + 1]) this.fail('이온 교환은 이렇게 적어요: exchange Ca2+ with 2 H+ on clay');
    let n = 1;
    let fI = wi + 1;
    if (/^\d+$/.test(a[fI])) {
      n = parseInt(a[fI], 10);
      fI++;
    }
    const f = normalizeFormula(a[fI] ?? '');
    if (!lookupMolecule(f)) this.fail(unknownFormula(f));
    const isAdsorbed = (c: string[]) => this.w.sites.some((s) => s.occupant === anchorOf(this.w, c));
    const out = this.mol(a[0], isAdsorbed);
    const key = anchorOf(this.w, out);
    const sites = this.w.sites.filter((s) => s.occupant === key);
    if (!sites.length) this.fail(`${a[0]}은(는) 점토 표면에 흡착돼 있지 않아요.`);
    const qOut = componentCharge(this.w, out);
    const qIn = formulaCharge(f);
    if (qIn <= 0) this.fail('점토의 음전하 부위에는 양이온만 들어갈 수 있어요.');
    if (qIn * n !== qOut) {
      const fmt = (q: number) => (q > 0 ? `+${q}` : `${q}`);
      this.fail(
        `전하가 맞지 않아요. ${formulaOf(this.w, out)}(${fmt(qOut)}) 하나가 떠난 부위를 ${f}(${fmt(qIn)}) ${n}개(${fmt(qIn * n)})가 대신하게 적혔어요.`,
      );
    }
    // (clack: it holds on until what takes its place is all but there, and is pushed off by it.)
    const [o0, o1, i0, i1, outFeel, inFeel]: [number, number, number, number, Feel | undefined, Feel | undefined] =
      this.clack ? [0.44, 0.96, 0.04, 0.62, 'push', 'pull'] : [0.15, 0.85, 0.1, 0.9, undefined, undefined];
    // The outgoing ion leaves the surface into the water (in soil: into the pore).
    const ch = this.stage.channels ? this.nearestChannel(centerOf(this.w, out)) : null;
    for (const s of sites) s.occupant = null;
    const outStart = centerOf(this.w, out);
    const face = norm(sites.reduce((acc, x) => add(acc, { x: x.nx, y: x.ny }), { x: 0, y: 0 }));
    if (ch) {
      const outGoal = add(ch.point, scale(norm(sub(ch.point, outStart)), 6));
      this.moveGroup(this.group(out), outStart, [outStart, lerpV(outStart, outGoal, 0.5), add(outGoal, { x: 0, y: 26 })], 0, o0, o1, 1, outFeel);
    } else {
      const outGoal = add(outStart, add(scale(face, 80), { x: this.rng.range(-60, 60), y: 0 }));
      this.moveGroup(this.group(out), outStart, [outStart, lerpV(outStart, outGoal, 0.5), outGoal], 0, o0, o1, 1, outFeel);
    }
    this.focusMol(out);
    // Incoming ions: ones already free in the water go first; otherwise new ones arrive with the water.
    const held = new Set(this.w.sites.map((x) => x.occupant).filter(Boolean) as string[]);
    const waiting = allComponents(this.w)
      .filter((c) => !this.w.atoms.get(c[0])!.crowd && sameFormula(this.w, c, f) && !held.has(anchorOf(this.w, c)))
      .sort((p, q) => dist(centerOf(this.w, p), outStart) - dist(centerOf(this.w, q), outStart));
    const tangent = ch ? norm(sub(ch.point, add(ch.point, { x: 0, y: -1 }))) : { x: 0, y: 1 };
    const comes = (i: number): Vec => ch
      ? add(ch.point, add(scale(tangent, -60 - i * 46), { x: (i % 2 ? 1 : -1) * 14, y: 0 }))
      : add(outStart, add(scale(face, 150 + i * 40), { x: (i % 2 ? 1 : -1) * 30, y: 0 }));
    if (this.magnet && n === 2 && sites.length === 2) {
      // (So that the two do not get into each other's way.)
      const [p, q] = [0, 1].map((i) => (waiting[i] ? centerOf(this.w, waiting[i]) : comes(i - waiting.length)));
      if (dist(p, sites[0]) ** 2 + dist(q, sites[1]) ** 2 > dist(p, sites[1]) ** 2 + dist(q, sites[0]) ** 2) sites.reverse();
    }
    for (let i = 0; i < n; i++) {
      let ids: string[];
      let start: Vec;
      if (waiting.length) {
        ids = waiting.shift()!;
        start = centerOf(this.w, ids);
        this.detach(ids);
      } else {
        start = comes(i);
        ids = this.spawn(f, this.autoName(f), false, start);
        for (const id of ids) this.A.appear.add(id);
      }
      const mySites = sites.slice(i * qIn, i * qIn + qIn);
      const k2 = anchorOf(this.w, ids);
      for (const s of mySites) s.occupant = k2;
      const goal = this.sitePoint(mySites, ids);
      this.moveGroup(ids, start, [start, lerpV(start, goal, 0.6), goal], 0, i0, i1, 1, inFeel);
      this.focusMol(ids);
    }
  }

  /** leach c1 from topsoil to subsoil : the ion, with its water shell, travels down a pore. */
  leach(a: string[]): void {
    this.needSoil('leach');
    const ref = a[0];
    const toI = a.indexOf('to');
    if (!ref || toI < 0 || !a[toI + 1]) this.fail('씻겨 내려감은 이렇게 적어요: leach Ca2+ from topsoil to subsoil');
    const target = this.region(a[toI + 1]);
    const fromI = a.indexOf('from');
    const fromRegion = fromI >= 0 && a[fromI + 1] ? this.region(a[fromI + 1]) : null;
    const comp = this.mol(ref, (c) => (fromRegion ? inRegion(fromRegion, centerOf(this.w, c)) : true));
    const start = centerOf(this.w, comp);
    if (fromRegion && !inRegion(fromRegion, start, -40)) this.warn(`${ref}은(는) 지금 ${fromRegion.label}에 있지 않아요.`);
    if (target.y + target.h <= start.y) this.fail('씻겨 내려가는 방향은 아래쪽이에요. 목표 구역이 지금 위치보다 위에 있어요.');
    // Leave the clay if it was adsorbed.
    const key = anchorOf(this.w, comp);
    for (const s of this.w.sites) if (s.occupant === key) s.occupant = null;

    const near = this.nearestChannel(start);
    const sEnter = Math.max(near.s + 30, channelArcAtY(near.ch, target.y));
    const already = this.A.flows.filter((f) => f.path === near.ch).length;
    let sGoal = Math.min(polyLength(near.ch) - 30, sEnter + target.h * 0.4 + already * 34);
    const plates = this.stage.plates ?? [];
    for (let tries = 0; tries < 6; tries++) {
      const p = polyAt(near.ch, sGoal / polyLength(near.ch));
      if (!plates.some((pl) => dist(pl.center, p) < 110)) break;
      sGoal = Math.min(polyLength(near.ch) - 30, sGoal + 55);
    }
    const lateral = (already % 2 ? 1 : -1) * 12;
    const route = polySlice(near.ch, near.s, sGoal).map((p, i, arr) => {
      const nx = i < arr.length - 1 ? norm(perp(sub(arr[i + 1], p))) : norm(perp(sub(p, arr[i - 1])));
      return add(p, scale(nx, lateral));
    });
    // Water molecules from the rain wrap the ion first.
    if (!this.w.attached.get(key)?.length) this.hydrateFromNothing(comp, 0, 0.2);
    if (this.magnet) {
      // The stream carries it: quick where the way is open, held up where it bends round a grain, and turned there.
      const long = polyLength([start, ...route]), way = [start, ...route], n = Math.max(3, Math.round(long / 105));
      const side = this.rng.next() < 0.5 ? -1 : 1, bent = Array.from({ length: n + 1 }, (_, i) => polyAt(way, i / n));
      this.jostle(this.group(comp), bent, 0.2, 1, null, side * this.rng.range(0.7, 1.2), 0.25);
    } else this.moveGroup(this.group(comp), start, [start, ...route], 0, 0.2, 1);
    if (!this.A.flows.some((f) => f.path === near.ch)) {
      this.A.flows.push({ path: near.ch, count: 18, t0: 0, t1: 1, seed: this.A.flows.length + 1 });
    }
    this.A.trails.push(key);
    this.focusMol(comp);
  }

  /** Hydration shell made of water molecules arriving with rain (soil has no standing solvent). */
  hydrateFromNothing(comp: string[], t0: number, t1: number): void {
    const targets = this.magnet ? this.clearTargets(comp, 4) : this.shellTargets(comp, 4);
    const shell: string[] = [];
    for (const tg of targets) {
      // (magnet: from its own side, not over the ion.)
      const water = this.spawn('H2O', this.autoName('~H2O'), true, add(tg.pos, this.magnet ? scale(norm(add(tg.u, { x: 0, y: -0.3 })), 70) : { x: 0, y: -70 }), this.rng.range(0, 6.28));
      for (const id of water) this.A.appear.add(id);
      const pose = this.waterPose(water, tg);
      this.moveGroup(water, pose.pivot, [pose.pivot, pose.goal], pose.rot, t0, t1, 1, 'pull');
      shell.push(anchorOf(this.w, water));
    }
    const key = anchorOf(this.w, comp);
    this.w.attached.set(key, shell);
  }

  rain(): void {
    const chans = this.needSoil('rain');
    chans.forEach((ch, i) => this.A.flows.push({ path: ch, count: 14, t0: 0, t1: 1, seed: i + 11 }));
  }

  // ------------------------------------------------------------ ops: lithium-ion battery

  needBattery(op: string): NonNullable<StageDef['battery']> {
    const b = this.stage.battery;
    if (!b) this.fail(`${op}는 battery 무대에서 써요.`);
    return b;
  }

  batteryName(region: string): string {
    return region === 'anode' ? '음극(흑연)' : '양극(금속 산화물)';
  }

  /** load cathode 8 / load anode 3 : lithium already sitting between an electrode's sheets. */
  load(a: string[]): void {
    this.needBattery('load');
    const where = a[0];
    if (where !== 'anode' && where !== 'cathode') this.fail('load는 이렇게 적어요: load cathode 8  (또는 load anode 3)');
    const n = clamp(parseInt(a[1] ?? '1', 10) || 1, 1, 25);
    const free = this.w.sites.filter((x) => x.region === where && !x.occupant);
    if (free.length < n) this.fail(`${this.batteryName(where)}에는 리튬이 ${free.length}개까지만 더 들어가요.`);
    // Spread the lithium over the gaps instead of filling one row after another.
    for (let i = free.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng.next() * (i + 1));
      [free[i], free[j]] = [free[j], free[i]];
    }
    // In graphite the lithium holds the electron it came with (Li); in the oxide it is an ion (Li+).
    const f = where === 'anode' ? 'Li' : 'Li+';
    for (const site of free.slice(0, n)) {
      const ids = this.spawn(f, this.autoName(f), false, { x: site.x, y: site.y });
      site.occupant = ids[0];
    }
  }

  /** The way a lithium ion takes through the electrolyte, crossing the separator. */
  ionPath(from: Vec, to: Vec, fromFace: number, toFace: number): Vec[] {
    const B = this.stage.battery!;
    const dir = Math.sign(toFace - fromFace);
    const region = this.region('electrolyte');
    const exit = { x: fromFace + dir * 30, y: from.y };
    const cross = { x: B.separatorX, y: clamp(lerp(from.y, to.y, 0.5) + this.rng.range(-40, 40), B.top + 30, B.bottom - 30) };
    const entry = { x: toFace - dir * 30, y: to.y };
    return [from, exit, ...this.wander(exit, cross, region, 0.5).slice(1), ...this.wander(cross, entry, region, 0.5).slice(1), to];
  }

  /** charge 2 / discharge 2 : lithium ions move between the electrodes through the electrolyte; electrons go round the wire. */
  shuttle(op: string, a: string[]): void {
    const B = this.needBattery(op);
    const charging = op === 'charge';
    if (this.A.phase && this.batteryMode && this.batteryMode !== op) this.fail('charge와 discharge는 한 단계에 함께 쓸 수 없어요. 단계를 나눠 주세요.');
    this.batteryMode = op;
    const n = clamp(parseInt(a[0] ?? '1', 10) || 1, 1, 12);
    const src = charging ? 'cathode' : 'anode';
    const dst = charging ? 'anode' : 'cathode';
    const srcFace = charging ? B.cathodeFace : B.anodeFace;
    const dstFace = charging ? B.anodeFace : B.cathodeFace;
    const full = this.w.sites.filter((x) => x.region === src && x.occupant && this.w.atoms.has(x.occupant));
    const free = this.w.sites.filter((x) => x.region === dst && !x.occupant);
    if (full.length < n) this.fail(`${this.batteryName(src)}에 리튬이 ${full.length}개뿐이에요.`);
    if (free.length < n) this.fail(`${this.batteryName(dst)}에 리튬이 들어갈 빈 곳이 ${free.length}개뿐이에요.`);
    // Lithium nearest the electrolyte leaves first, and goes into the free gap nearest the other face.
    full.sort((p, q) => Math.abs(p.x - srcFace) - Math.abs(q.x - srcFace) || p.y - q.y);
    free.sort((p, q) => Math.abs(p.x - dstFace) - Math.abs(q.x - dstFace) || p.y - q.y);
    for (let i = 0; i < n; i++) {
      const from = full[i];
      const to = free[i];
      const id = from.occupant!;
      from.occupant = null;
      to.occupant = id;
      const at = this.w.atoms.get(id)!;
      const start = { x: at.x, y: at.y };
      if (this.weight) this.ionRun(id, start, to, srcFace, dstFace, 0.06 + i * 0.05, Math.min(0.95, 0.86 + i * 0.03));
      else this.moveGroup([id], start, this.ionPath(start, to, srcFace, dstFace), 0, 0.06 + i * 0.05, Math.min(0.95, 0.8 + i * 0.03));
      // In graphite the ion takes an electron from the wire; leaving it, it gives one back.
      at.rad = charging ? 1 : 0;
      this.A.trails.push(id);
      this.focus([id]);
    }
    const wire = this.stage.wire!;
    this.A.wires.push({ path: charging ? [...wire].reverse() : wire, count: n, t0: 0.1, t1: 0.85 });
    // The lithium gains its electron as it arrives (charging) or gives it up as it leaves (discharging).
    const sw = charging ? 0.9 : 0.1;
    this.A.phase = { b0: sw - 0.1, b1: sw, c0: 0 };
  }

  /** CompileOptions.weight: let go by one electrode, knocked across the electrolyte, and drawn into a gap of the other. */
  ionRun(id: string, start: Vec, to: Vec, srcFace: number, dstFace: number, t0: number, t1: number): void {
    const B = this.stage.battery!;
    const dir = Math.sign(dstFace - srcFace);
    const region = this.region('electrolyte');
    const exit = { x: srcFace + dir * 34, y: start.y };
    const cross = { x: B.separatorX, y: clamp(lerp(start.y, to.y, 0.5) + this.rng.range(-40, 40), B.top + 30, B.bottom - 30) };
    const entry = { x: dstFace - dir * 30, y: to.y };
    const at = (u: number): number => lerp(t0, t1, u);
    if (this.magnet) {
      const way = dist(entry, to), secs = clamp(way / 110, 0.6, 1.1), from = t1 - secs / this.secs, { come } = this.meeting(way, secs);
      this.firstHit = Math.min(this.firstHit, lerp(from, t1, PULL_MEET));
      this.jostle([id], [start, exit, cross, entry], t0, from + 0.25 / this.secs, region, 0, 0.7, { path: [entry, to], from, to: t1, law: (s) => way * come(s / secs) });
      return;
    }
    this.moveGroup([id], start, [start, exit], 0, t0, at(0.2), 1, 'push');
    this.jostle([id], [exit, cross, entry], at(0.2), at(0.72), region, 0, 0.7);
    this.moveGroup([id], entry, [entry, to], 0, at(0.72), t1, 1, 'pull');
  }

  batteryMode: string | null = null;

  /** sei 1 : on the graphite surface, lithium and electrolyte react into a film; that lithium is lost for good. */
  sei(a: string[]): void {
    const B = this.needBattery('sei');
    if (this.batteryMode === 'discharge') this.fail('sei는 충전 때 생겨요. discharge와 다른 단계에 적어 주세요.');
    this.batteryMode = 'charge';
    const n = clamp(parseInt(a[0] ?? '1', 10) || 1, 1, 6);
    const full = this.w.sites.filter((x) => x.region === 'cathode' && x.occupant && this.w.atoms.has(x.occupant));
    if (full.length < n) this.fail(`양극에 리튬이 ${full.length}개뿐이에요.`);
    full.sort((p, q) => Math.abs(p.x - B.cathodeFace) - Math.abs(q.x - B.cathodeFace) || p.y - q.y);
    const trapped = [...this.w.atoms.values()].filter((x) => x.sei && x.el === 'Li').length;
    const gap = 80;
    const rows = Math.floor((B.bottom - B.top - 70) / gap);
    const solvent = allComponents(this.w).filter((c) => sameFormula(this.w, c, 'EC') && !this.w.atoms.get(c[0])!.gone);
    for (let i = 0; i < n; i++) {
      const site = full[i];
      const id = site.occupant!;
      site.occupant = null;
      const k = trapped + i;
      const layer = Math.floor(k / rows);
      // Film spots line the graphite face from top to bottom, then a second layer further out.
      const spot = { x: B.anodeFace + 22 + layer * 34, y: B.top + 70 + (k % rows) * gap + (layer % 2 ? gap / 2 : 0) };
      const at = this.w.atoms.get(id)!;
      const start = { x: at.x, y: at.y };
      if (this.weight) this.ionRun(id, start, spot, B.cathodeFace, B.anodeFace, 0.06 + i * 0.05, Math.min(0.95, 0.86 + i * 0.03));
      else this.moveGroup([id], start, this.ionPath(start, spot, B.cathodeFace, B.anodeFace), 0, 0.06 + i * 0.05, Math.min(0.95, 0.8 + i * 0.03));
      at.sei = true;
      this.A.trails.push(id);
      this.focus([id]);
      // A solvent molecule reacts there too: it comes to the surface and is used up into the film.
      if (solvent.length) {
        solvent.sort((p, q) => dist(centerOf(this.w, p), spot) - dist(centerOf(this.w, q), spot));
        const ec = solvent.shift()!;
        const c = centerOf(this.w, ec);
        const goal = { x: spot.x + 30, y: spot.y };
        this.moveGroup(ec, c, [c, lerpV(c, goal, 0.5), goal], this.rng.range(-1.5, 1.5), 0.25, 0.8, 1, this.weight ? 'pull' : undefined);
        for (const x of ec) this.w.atoms.get(x)!.gone = true;
      }
    }
    this.A.wires.push({ path: [...this.stage.wire!].reverse(), count: n, t0: 0.1, t1: 0.85 });
  }

  // ------------------------------------------------------------ ops: energy diagram

  energyLevel = 0;
  energyUnit = '';

  /** energy -212 kJ/mol [barrier 40] : the energy goes down (or up) by this much during the step. */
  energy(a: string[]): void {
    const d = parseFloat((a[0] ?? '').replace('−', '-'));
    if (!Number.isFinite(d)) this.fail('energy는 이렇게 적어요: energy -57 kJ/mol  (에너지 언덕까지 그리려면 energy -57 kJ/mol barrier 40)');
    let unit = '';
    let barrier: number | undefined;
    for (let i = 1; i < a.length; i++) {
      if (a[i] === 'barrier') {
        barrier = parseFloat(a[++i] ?? '');
        if (!(barrier >= 0)) this.fail('barrier 뒤에는 0 이상인 숫자를 적어요(출발점에서 언덕 꼭대기까지 높이).');
      } else unit = a[i];
    }
    const cur = this.A.energy;
    const from = cur ? cur.from : this.energyLevel;
    const to = (cur ? cur.to : this.energyLevel) + d;
    if (unit) this.energyUnit = unit;
    this.A.energy = { from, to, barrier: barrier ?? cur?.barrier, unit: this.energyUnit };
    this.energyLevel = to;
  }

  // ------------------------------------------------------------ ops: collective mode

  durationOverride: number | null = null;

  /**
   * ensemble H2 + I2 <=> 2 HI for 8s : every molecule of these kinds flies about, bounces,
   * and reacts when the right pair collides (forward, and backward with <=>). Shows how an
   * equilibrium is reached and kept by both reactions running at once.
   */
  ensemble(a: string[]): void {
    const arrowI = a.findIndex((x) => x === '<=>' || x === '->' || x === '⇌' || x === '→');
    const forI = a.indexOf('for');
    if (arrowI < 0) this.fail('집단 모드는 이렇게 적어요: ensemble H2 + I2 <=> 2 HI for 8s');
    const reversible = a[arrowI] === '<=>' || a[arrowI] === '⇌';
    const seconds = forI >= 0 ? parseFloat(a[forI + 1]) : 8;
    const D = clamp(Number.isFinite(seconds) ? seconds : 8, 3, 15);
    const left = a.slice(0, arrowI).filter((x) => x !== '+');
    const right = a.slice(arrowI + 1, forI >= 0 ? forI : undefined).filter((x) => x !== '+');
    const expand = (side: string[]) => {
      const out: string[] = [];
      for (let i = 0; i < side.length; i++) {
        if (/^\d+$/.test(side[i])) {
          for (let k = 0; k < parseInt(side[i], 10); k++) out.push(normalizeFormula(side[i + 1]));
          i++;
        } else out.push(normalizeFormula(side[i]));
      }
      return out;
    };
    const L = expand(left);
    const R = expand(right);
    const diatomic = (f: string) => {
      const d = lookupMolecule(f);
      return d && d.atoms.length === 2 && d.bonds.length === 1 ? d : null;
    };
    const dA = diatomic(L[0] ?? '');
    const dB = diatomic(L[1] ?? '');
    const dP = diatomic(R[0] ?? '');
    const ok =
      L.length === 2 && R.length === 2 && R[0] === R[1] && dA && dB && dP &&
      dA.atoms[0].el === dA.atoms[1].el && dB.atoms[0].el === dB.atoms[1].el &&
      new Set(dP.atoms.map((x) => x.el)).size === 2 &&
      dP.atoms.some((x) => x.el === dA.atoms[0].el) && dP.atoms.some((x) => x.el === dB.atoms[0].el);
    if (!ok) this.fail('지금 집단 모드는 X2 + Y2 <=> 2 XY 꼴만 그려요(예: H2 + I2 <=> 2 HI, H2 + Cl2 -> 2 HCl).');
    const elA = dA!.atoms[0].el;
    const region = this.region(this.stage.defaultRegion);
    type Mol = Mol2;
    const kindOf = (c: string[]): Mol['kind'] | null => {
      const f = formulaOf(this.w, c);
      return f === L[0] ? 'A' : f === L[1] ? 'B' : f === R[0] ? 'P' : null;
    };
    const mols: Mol[] = [];
    for (const c of allComponents(this.w)) {
      if (this.w.atoms.get(c[0])!.crowd || c.length !== 2) continue;
      const kind = kindOf(c);
      if (!kind) continue;
      const [p, q] = c.map((id) => this.w.atoms.get(id)!);
      // Products keep the A-element atom first so reverse reactions know who goes where.
      const ordered: [string, string] = kind === 'P' && p.el !== elA ? [q.id, p.id] : [p.id, q.id];
      const pa = this.w.atoms.get(ordered[0])!;
      const pb = this.w.atoms.get(ordered[1])!;
      const speed = 150 * Math.sqrt(this.w.temp[region.name] ?? 1);
      mols.push({
        atoms: ordered,
        kind,
        c: lerpV(pa, pb, 0.5),
        v: fromAngle(this.rng.range(0, Math.PI * 2), speed * this.rng.range(0.6, 1.2)),
        ang: angleOf(sub(pb, pa)),
        spin: this.rng.range(-3, 3),
      });
    }
    if (mols.length < 2) this.fail(`장면에 ${L[0]}, ${L[1]}, ${R[0]} 분자가 거의 없어요. place ${L[0]} in ${region.name} x10 처럼 먼저 넣어 주세요.`);
    const blen = (m: Mol) => bondLength(this.w.atoms.get(m.atoms[0])!.el, this.w.atoms.get(m.atoms[1])!.el);
    const place = (m: Mol) => {
      const h = fromAngle(m.ang, blen(m) / 2);
      const p = this.w.atoms.get(m.atoms[0])!;
      const q = this.w.atoms.get(m.atoms[1])!;
      p.x = m.c.x - h.x;
      p.y = m.c.y - h.y;
      q.x = m.c.x + h.x;
      q.y = m.c.y + h.y;
    };
    const dt = 1 / 40;
    const steps = Math.round(D / dt);
    const sampleEvery = 4;
    const pF = 0.4;
    const pB = 0.1;
    const counts = () => {
      const n = { A: 0, B: 0, P: 0 };
      for (const m of mols) n[m.kind]++;
      return [
        [L[0], n.A],
        [L[1], n.B],
        [R[0], n.P],
      ] as [string, number][];
    };
    const kf = (time: number) => {
      for (const m of mols) {
        place(m);
        for (const id of m.atoms) {
          const at = this.w.atoms.get(id)!;
          const tr = this.A.tracks.get(id) ?? [];
          tr.push({ t: time / D, x: at.x, y: at.y });
          this.A.tracks.set(id, tr);
        }
      }
      this.A.tally.push({ t: time / D, counts: counts() });
    };
    const m0 = 26;
    // The count chart sits in the top-right corner; molecules keep out of it (and leave it if they start there).
    const chart = tallyBox(this.stage.width);
    const radius = (id: string) => element(this.w.atoms.get(id)!.el).r;
    const ends = (m: Mol): [Vec, Vec] => {
      const h = fromAngle(m.ang, blen(m) / 2);
      return [sub(m.c, h), add(m.c, h)];
    };
    /** Smallest gap between the atom surfaces of two molecules. */
    const gap = (p: Mol, q: Mol) => {
      const ep = ends(p);
      const eq = ends(q);
      let g = Infinity;
      for (let u = 0; u < 2; u++) {
        for (let v = 0; v < 2; v++) g = Math.min(g, dist(ep[u], eq[v]) - radius(p.atoms[u]) - radius(q.atoms[v]));
      }
      return g;
    };
    if (this.magnet) {
      this.gas(mols, { region, chart, seconds: D, names: [L[0], L[1], R[0]], react: { forward: 0.4, back: reversible ? 0.1 : 0 } });
      this.durationOverride = D;
      return;
    }
    kf(0);
    for (let s = 1; s <= steps; s++) {
      const time = s * dt;
      for (const m of mols) {
        m.c = add(m.c, scale(m.v, dt));
        m.ang += m.spin * dt;
        if (m.c.x < region.x + m0 || m.c.x > region.x + region.w - m0) {
          m.v.x = -m.v.x;
          m.c.x = clamp(m.c.x, region.x + m0, region.x + region.w - m0);
        }
        if (m.c.y < region.y + m0 || m.c.y > region.y + region.h - m0) {
          m.v.y = -m.v.y;
          m.c.y = clamp(m.c.y, region.y + m0, region.y + region.h - m0);
        }
        const mc = 34;
        if (m.c.x > chart.x - mc && m.c.y < chart.y + chart.h + mc) {
          // Head out through the nearer free side (left or bottom).
          if (m.c.x - (chart.x - mc) < chart.y + chart.h + mc - m.c.y) m.v.x = -Math.abs(m.v.x);
          else m.v.y = Math.abs(m.v.y);
        }
      }
      for (let i = 0; i < mols.length; i++) {
        for (let j = i + 1; j < mols.length; j++) {
          const p = mols[i];
          const q = mols[j];
          const d = sub(q.c, p.c);
          const dd = Math.hypot(d.x, d.y);
          if (dd > 120 || dd < 1e-6) continue;
          const g = gap(p, q);
          if (g > 3) continue;
          const nrm = scale(d, 1 / dd);
          // Molecules that spun into each other are eased apart so they never overlap for long.
          if (g < 0) {
            p.c = sub(p.c, scale(nrm, -g / 2 + 0.5));
            q.c = add(q.c, scale(nrm, -g / 2 + 0.5));
          }
          const rel = sub(q.v, p.v);
          if (rel.x * nrm.x + rel.y * nrm.y >= 0) continue; // already separating
          const forward = (p.kind === 'A' && q.kind === 'B') || (p.kind === 'B' && q.kind === 'A');
          const backward = reversible && p.kind === 'P' && q.kind === 'P';
          if ((forward && this.rng.next() < pF) || (backward && this.rng.next() < pB)) {
            const tn = time / D;
            const [x1, x2] = p.atoms;
            const [y1, y2] = q.atoms;
            for (const [u, w] of [
              [x1, x2],
              [y1, y2],
            ]) {
              this.A.events.push({ t: tn, a: u, b: w, order: 0 });
              this.w.bonds.delete(bondKey(u, w));
            }
            let np: [string, string];
            let nq: [string, string];
            let kp: Mol['kind'];
            let kq: Mol['kind'];
            if (forward) {
              const aMol = p.kind === 'A' ? p : q;
              const bMol = p.kind === 'A' ? q : p;
              // Each atom takes the nearer partner, so nothing jumps across the collision.
              const at = (id: string) => this.w.atoms.get(id)!;
              const [a0, a1] = aMol.atoms;
              const [b0, b1] = bMol.atoms;
              const straight = dist(at(a0), at(b0)) + dist(at(a1), at(b1));
              const crossed = dist(at(a0), at(b1)) + dist(at(a1), at(b0));
              np = [a0, straight <= crossed ? b0 : b1];
              nq = [a1, straight <= crossed ? b1 : b0];
              kp = 'P';
              kq = 'P';
            } else {
              // Products keep the A-element atom first: the two A atoms pair up, so do the two B atoms.
              np = [p.atoms[0], q.atoms[0]];
              nq = [p.atoms[1], q.atoms[1]];
              kp = 'A';
              kq = 'B';
            }
            for (const [u, w] of [np, nq]) {
              this.A.events.push({ t: tn, a: u, b: w, order: 1 });
              this.w.bonds.set(bondKey(u, w), { a: u, b: w, order: 1 });
            }
            const pos = (id: string) => this.w.atoms.get(id)!;
            p.atoms = np;
            p.kind = kp;
            q.atoms = nq;
            q.kind = kq;
            p.c = lerpV(pos(np[0]), pos(np[1]), 0.5);
            q.c = lerpV(pos(nq[0]), pos(nq[1]), 0.5);
            p.ang = angleOf(sub(pos(np[1]), pos(np[0])));
            q.ang = angleOf(sub(pos(nq[1]), pos(nq[0])));
          }
          // Elastic bounce along the line of centres.
          const k = rel.x * nrm.x + rel.y * nrm.y;
          p.v = add(p.v, scale(nrm, k));
          q.v = sub(q.v, scale(nrm, k));
        }
      }
      if (s % sampleEvery === 0) kf(time);
      else for (const m of mols) place(m);
    }
    this.durationOverride = D;
  }

  /**
   * CompileOptions.magnet: the two-atom molecules of a gas as bodies with a weight. Each turns round its heavier end, a light one flies
   * faster than a heavy one; where two atoms touch, the blow goes through the point of contact, so both fly off by their weights and turn
   * differently from then on. Where atoms change partners the new molecules have the speed that their atoms had.
   */
  gas(mols: Mol2[], o: { region: Region; chart: { x: number; y: number; w: number; h: number }; seconds: number; names: [string, string, string]; react: { forward: number; back: number } }): void {
    const { region, chart, seconds: D } = o, A = this.A;
    const atom = (id: string) => this.w.atoms.get(id)!, W = (id: string) => weightOf(atom(id).el), R = (id: string) => element(atom(id).el).r;
    const cross = (p: Vec, q: Vec) => p.x * q.y - p.y * q.x;
    interface Body2 { ids: [string, string]; kind: Mol2['kind']; c: Vec; v: Vec; ang: number; spin: number; long: number }
    const M = (b: Body2) => W(b.ids[0]) + W(b.ids[1]), full = (b: Body2) => bondLength(atom(b.ids[0]).el, atom(b.ids[1]).el);
    // (The electrons round them give it something to turn, or a light one would spin like a top.)
    const inertia = (b: Body2) => (W(b.ids[0]) * W(b.ids[1]) * b.long ** 2) / M(b) + M(b) * 130;
    const ends = (b: Body2): [Vec, Vec] => {
      const u = fromAngle(b.ang), m = M(b);
      return [add(b.c, scale(u, (-b.long * W(b.ids[1])) / m)), add(b.c, scale(u, (b.long * W(b.ids[0])) / m))];
    };
    const speedAt = (b: Body2, r: Vec): Vec => ({ x: b.v.x - b.spin * r.y, y: b.v.y + b.spin * r.x });
    const warm = Math.sqrt(this.w.temp[region.name] ?? 1), mean = mols.reduce((s, m) => s + W(m.atoms[0]) + W(m.atoms[1]), 0) / mols.length;
    const usual = (b: Body2) => clamp(135 * warm * Math.sqrt(mean / M(b)), 70, 260);
    const bodies = mols.map((m): Body2 => {
      const [p, q] = m.atoms.map(atom), b: Body2 = { ids: m.atoms, kind: m.kind, c: { x: 0, y: 0 }, v: { x: 0, y: 0 }, ang: angleOf(sub(q, p)), spin: m.spin * 0.8, long: dist(p, q) };
      b.c = lerpV(p, q, W(q.id) / M(b));
      b.v = scale(norm(m.v), usual(b) * this.rng.range(0.7, 1.2));
      return b;
    });
    const push = (b: Body2, r: Vec, j: Vec) => {
      b.v = add(b.v, scale(j, 1 / M(b)));
      b.spin = clamp(b.spin + cross(r, j) / inertia(b), -7, 7);
    };
    const write = (time: number) => {
      for (const b of bodies) ends(b).forEach((p, i) => {
        const a = atom(b.ids[i]), tr = A.tracks.get(a.id) ?? [];
        Object.assign(a, p);
        tr.push({ t: time / D, ...p });
        A.tracks.set(a.id, tr);
      });
      const n = { A: 0, B: 0, P: 0 };
      for (const b of bodies) n[b.kind]++;
      A.tally.push({ t: time / D, counts: [[o.names[0], n.A], [o.names[1], n.B], [o.names[2], n.P]] });
    };
    /** The face of a wall that this atom has gone through: which way it is pushed back, and how far. */
    const wall = (p: Vec, r: number): { n: Vec; by: number }[] => {
      const out: { n: Vec; by: number }[] = [], x0 = region.x + r + 6, x1 = region.x + region.w - r - 6, y0 = region.y + r + 6, y1 = region.y + region.h - r - 6;
      if (p.x < x0) out.push({ n: { x: 1, y: 0 }, by: x0 - p.x });
      if (p.x > x1) out.push({ n: { x: -1, y: 0 }, by: p.x - x1 });
      if (p.y < y0) out.push({ n: { x: 0, y: 1 }, by: y0 - p.y });
      if (p.y > y1) out.push({ n: { x: 0, y: -1 }, by: p.y - y1 });
      const [dx, dy] = [p.x - (chart.x - r - 6), chart.y + chart.h + r + 6 - p.y];
      if (dx > 0 && dy > 0) out.push(dx < dy ? { n: { x: -1, y: 0 }, by: dx } : { n: { x: 0, y: 1 }, by: dy });
      return out;
    };
    const dt = 1 / 60, steps = Math.round(D / dt);
    write(0);
    for (let s = 1; s <= steps; s++) {
      for (const b of bodies) {
        b.c = add(b.c, scale(b.v, dt));
        b.ang += b.spin * dt;
        // (A new bond draws its two atoms to its length at once.)
        b.long += (full(b) - b.long) * Math.min(1, 16 * dt);
        // (Over time each has the speed that one of its weight has at this temperature.)
        const v = Math.hypot(b.v.x, b.v.y);
        if (v > 1) b.v = scale(b.v, 1 + clamp(usual(b) / v - 1, -0.6, 0.6) * 0.5 * dt);
        b.spin *= 1 - 0.1 * dt;
        for (let i = 0; i < 2; i++) for (const { n, by } of wall(ends(b)[i], R(b.ids[i]))) {
          const r = sub(ends(b)[i], b.c), v = speedAt(b, r), into = v.x * n.x + v.y * n.y;
          b.c = add(b.c, scale(n, Math.min(by, 3)));
          if (into < 0) push(b, r, scale(n, (-2 * into) / (1 / M(b) + cross(r, n) ** 2 / inertia(b))));
        }
      }
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
        const [p, q] = [bodies[i], bodies[j]];
        if (dist(p.c, q.c) > 130) continue;
        const [ep, eq] = [ends(p), ends(q)];
        let near = { g: Infinity, u: 0, v: 0 };
        for (let u = 0; u < 2; u++) for (let v = 0; v < 2; v++) {
          const g = dist(ep[u], eq[v]) - R(p.ids[u]) - R(q.ids[v]);
          if (g < near.g) near = { g, u, v };
        }
        if (near.g > 2) continue;
        let n = norm(sub(eq[near.v], ep[near.u]));
        if (near.g < 0) {
          const by = Math.min(-near.g + 0.3, 4), m = M(p) + M(q);
          p.c = sub(p.c, scale(n, (by * M(q)) / m));
          q.c = add(q.c, scale(n, (by * M(p)) / m));
        }
        let [rp, rq] = [add(sub(ep[near.u], p.c), scale(n, R(p.ids[near.u]))), sub(sub(eq[near.v], q.c), scale(n, R(q.ids[near.v])))];
        const closing = () => { const a = speedAt(p, rp), b = speedAt(q, rq); return (b.x - a.x) * n.x + (b.y - a.y) * n.y; };
        if (closing() >= 0) continue;
        const forward = (p.kind === 'A' && q.kind === 'B') || (p.kind === 'B' && q.kind === 'A'), back = p.kind === 'P' && q.kind === 'P';
        if ((forward && this.rng.next() < o.react.forward) || (back && this.rng.next() < o.react.back)) {
          const t = (s * dt) / D, at = new Map<string, Vec>(), v = new Map<string, Vec>();
          for (const b of [p, q]) ends(b).forEach((e, k) => { at.set(b.ids[k], e); v.set(b.ids[k], speedAt(b, sub(e, b.c))); });
          let pairs: [string, string][];
          if (forward) {
            const [a, b] = p.kind === 'A' ? [p.ids, q.ids] : [q.ids, p.ids], far = (x: string, y: string) => dist(at.get(x)!, at.get(y)!);
            // Each atom takes the nearer partner, so nothing goes across the collision.
            pairs = far(a[0], b[0]) + far(a[1], b[1]) <= far(a[0], b[1]) + far(a[1], b[0]) ? [[a[0], b[0]], [a[1], b[1]]] : [[a[0], b[1]], [a[1], b[0]]];
          } else pairs = [[p.ids[0], q.ids[0]], [p.ids[1], q.ids[1]]];
          for (const b of [p, q]) {
            A.events.push({ t, a: b.ids[0], b: b.ids[1], order: 0 });
            this.w.bonds.delete(bondKey(b.ids[0], b.ids[1]));
          }
          [p, q].forEach((b, k) => {
            const [x, y] = pairs[k];
            A.events.push({ t, a: x, b: y, order: 1 });
            this.w.bonds.set(bondKey(x, y), { a: x, b: y, order: 1 });
            b.ids = pairs[k];
            b.kind = forward ? 'P' : k ? 'B' : 'A';
            b.long = dist(at.get(x)!, at.get(y)!);
            b.ang = angleOf(sub(at.get(y)!, at.get(x)!));
            b.c = lerpV(at.get(x)!, at.get(y)!, W(y) / M(b));
            b.v = scale(add(scale(v.get(x)!, W(x)), scale(v.get(y)!, W(y))), 1 / M(b));
            b.spin = clamp([x, y].reduce((sum, id) => sum + W(id) * cross(sub(at.get(id)!, b.c), sub(v.get(id)!, b.v)), 0) / inertia(b), -5, 5);
          });
          // The new ones throw each other off.
          n = norm(sub(q.c, p.c));
          [rp, rq] = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
          const apart = (q.v.x - p.v.x) * n.x + (q.v.y - p.v.y) * n.y, by = Math.max(0, usual(p) * 0.6 + usual(q) * 0.6 - apart) / (1 / M(p) + 1 / M(q));
          push(p, rp, scale(n, -by));
          push(q, rq, scale(n, by));
          p.spin += this.rng.range(-1.5, 1.5);
          q.spin += this.rng.range(-1.5, 1.5);
          continue;
        }
        const k = (-2 * closing()) / (1 / M(p) + 1 / M(q) + cross(rp, n) ** 2 / inertia(p) + cross(rq, n) ** 2 / inertia(q));
        push(p, rp, scale(n, -k));
        push(q, rq, scale(n, k));
      }
      write(s * dt);
    }
  }

  // ------------------------------------------------------------ ops: more phase changes

  /** 빈 이웃 자리 두 곳 중 다가오는 한 쌍에서 가장 가까운 곳을 고른다. */
  nearestPairSlots(lattice: string[], cat: string[], an: string[], spacing: number, joining: string[] = []): [Vec, Vec] {
    // (clack: not where an ion that takes no part is standing.)
    const busy = new Set([...lattice, ...cat, ...an, ...joining]);
    const standing = this.clack ? [...this.w.atoms.values()].filter((a) => !a.crowd && !a.gone && !busy.has(a.id)) : [];
    const taken = (p: Vec) => standing.reduce((sum, a) => sum + 8 * Math.max(0, spacing / 2 + element(a.el).r + 6 - dist(a, p)), 0);
    const pts = this.latticeUnits(lattice).map((u) => ({ p: centerOf(this.w, u), plus: componentCharge(this.w, u) > 0 }));
    const dirs = [{ x: spacing, y: 0 }, { x: -spacing, y: 0 }, { x: 0, y: spacing }, { x: 0, y: -spacing }];
    const here = lerpV(centerOf(this.w, cat), centerOf(this.w, an), 0.5);
    const free = (p: Vec, plus: boolean) => !pts.some((x) => dist(x.p, p) < spacing * 0.5 ||
      (x.plus === plus && dist(x.p, p) < spacing * 1.1));
    let best: { pair: [Vec, Vec]; distance: number } | null = null;
    for (const x of pts) for (const d of dirs) {
      const p = add(x.p, d);
      if (!free(p, !x.plus)) continue;
      for (const d2 of dirs) {
        const q = add(p, d2);
        if (!free(q, x.plus)) continue;
        const distance = dist(here, lerpV(p, q, 0.5)) + taken(p) + taken(q);
        if (!best || distance < best.distance - 1e-6) best = { pair: x.plus ? [q, p] : [p, q], distance };
      }
    }
    if (!best) this.fail('고체에 이온 한 쌍이 들어갈 빈 곳이 없어요.');
    return best.pair;
  }

  /**
   * The water held round an ion is pushed off it, away from `from` (what the ion is about to
   * touch), between t0 and t1, to where there is room: clear of `keep` (where the ions are going
   * to lie), of what is there already and of each other.
   */
  shed(comp: string[], from: Vec, t0: number, t1: number, keep: Vec[] = [], by = 65): void {
    const waters = [...new Set(comp.flatMap((id) => this.w.attached.get(id) ?? []))].map((anchor) => component(this.w, anchor));
    const own = new Set([...comp, ...waters.flat()]);
    const there = [...this.w.atoms.values()].filter((a) => !a.crowd && !a.gone && !own.has(a.id));
    const gone: Vec[] = [...this.shedTo];
    for (const water of waters) {
      const p = centerOf(this.w, water);
      const away = dist(p, from) > 1e-6 ? norm(sub(p, from)) : { x: 0, y: -1 };
      let best = { p: add(p, scale(away, by)), cost: Infinity };
      for (let i = 0; i <= 12; i++) for (const far of [by, by + 30]) {
        const off = ((i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI) / 12;
        const q = add(p, scale(rotate(away, off), far));
        let cost = 9 * Math.abs(off) + 0.1 * (far - by);
        for (const k of keep) cost += Math.max(0, 62 - dist(k, q));
        for (const a of there) cost += Math.max(0, element(a.el).r + 34 - dist(a, q));
        for (const g of gone) cost += 0.8 * Math.max(0, 62 - dist(g, q));
        cost += 3 * (Math.max(0, 34 - q.x) + Math.max(0, q.x + 34 - this.stage.width) + Math.max(0, 34 - q.y) + Math.max(0, q.y + 34 - this.stage.height));
        if (cost < best.cost - 1e-6) best = { p: q, cost };
      }
      gone.push(best.p);
      this.shedTo.push(best.p);
      this.moveGroup(water, p, [p, best.p], this.magnet ? (this.rng.next() < 0.5 ? -1 : 1) * this.rng.range(0.4, 1) : 0, t0, t1, 1, 'push');
      water.forEach((id) => this.causalMotion.add(id));
    }
    this.detach(comp);
  }
  /** Where water pushed off ions in this step has gone (shed). */
  shedTo: Vec[] = [];

  /**
   * CompileOptions.magnet: something dissolved is drawn along `path` to its place in one pull, from rest until it strikes. The water
   * that is round it goes with it until there is no room for it between the two (`clear` px), and is pushed out. Gives when it strikes.
   */
  drawnHome(ids: string[], path: Vec[], t0: number, t1: number, from: Vec, keep: Vec[], turn = 0, clear = 46): number {
    const way = smoothWay(path), long = polyLength(way), secs = (t1 - t0) * this.secs, end = way.at(-1)!;
    const { come, face } = this.meeting(long, secs), last = way.length > 1 ? norm(sub(end, way.at(-2)!)) : { x: 0, y: 0 };
    this.drawnAlong(ids, path[0], (u) => {
      const f = come(u);
      return { ...(f > 1 ? add(end, scale(last, (f - 1) * long)) : polyAt(way, f)), a: turn * face(u) };
    }, t0, t1, (u) => (1 - come(u)) * long <= clear, from, keep);
    this.firstHit = Math.min(this.firstHit, lerp(t0, t1, PULL_MEET));
    return lerp(t0, t1, PULL_MEET);
  }

  /** The same by a law of its own: `pose` gives where it is after the fraction u of the time, `tight` whether its water is in the way by then. */
  drawnAlong(ids: string[], pivot: Vec, pose: (u: number) => Pose, t0: number, t1: number, tight: (u: number) => boolean, from: Vec, keep: Vec[]): void {
    const own = new Set(ids), waters = this.group(ids).filter((id) => !own.has(id)), secs = (t1 - t0) * this.secs;
    let u = 0;
    while (u < PULL_MEET && !tight(u)) u += 0.002;
    const off = lerp(t0, t1, u);
    this.tumble(ids, pivot, (s) => pose(s / secs), t0, t1);
    if (waters.length) this.tumble(waters, pivot, (s) => pose(s / secs), t0, Math.max(off, t0 + 1e-3));
    this.shed(ids, from, off, Math.min(1, off + Math.max(0.2, 0.8 / this.secs)), keep);
    [...ids, ...waters].forEach((id) => this.causalMotion.add(id));
  }

  /** What is struck gives a little, away from the blow, and rings (a solid an ion has clacked onto). */
  knock(ids: string[], dir: Vec, hit: number, amp = 2.6): void {
    this.sway(ids, (t) => {
      const x = (t - hit) / 0.2;
      return x <= 0 || x >= 1 ? { x: 0, y: 0 } : scale(dir, amp * Math.exp(-4.5 * x) * Math.sin(11 * x) * (1 - x));
    });
  }

  /**
   * CompileOptions.clack: two ions come up with their water, shed it, and are on each other in an
   * instant. The first pair of a solid already lies along the solid's rows when it does; a pair that
   * joins a solid is then drawn onto it as one, and is in its place in an instant again.
   */
  precipitateClack(cat: string[], an: string[], goals: [Vec, Vec], lattice: string[], nth = 0): void {
    if (this.magnet) return this.precipitateDrawn(cat, an, goals, lattice, nth);
    const first = !lattice.length;
    const starts = [centerOf(this.w, cat), centerOf(this.w, an)];
    const middle = lerpV(starts[0], starts[1], 0.5);
    const between = dist(starts[0], starts[1]) > 1e-6 ? norm(sub(starts[1], starts[0])) : { x: 1, y: 0 };
    // (Rows run across and up and down: the first pair turns to whichever is nearer.)
    const axis = !first ? between : Math.abs(between.x) >= Math.abs(between.y) ? { x: Math.sign(between.x) || 1, y: 0 } : { x: 0, y: Math.sign(between.y) };
    const contact = dist(goals[0], goals[1]);
    const release = Math.min(dist(starts[0], starts[1]), contact + 44);
    const [come, meet] = first ? [0.44, 0.66] : [0.34, 0.5];
    [cat, an].forEach((comp, i) => {
      const sign = i === 0 ? -1 : 1;
      const near = add(middle, scale(axis, sign * release / 2));
      const facing = angleOf(scale(axis, -sign));
      const charged = comp.map((id) => this.w.atoms.get(id)!).filter((at) =>
        formalCharge(this.w, at) * componentCharge(this.w, comp) > 0 && dist(at, starts[i]) > 1);
      charged.sort((a, b) => angDiff(angleOf(sub(a, starts[i])), facing) - angDiff(angleOf(sub(b, starts[i])), facing));
      const turn = charged.length ? signedAng(angleOf(sub(charged[0], starts[i])), facing) : 0;
      this.group(comp).forEach((id) => this.causalMotion.add(id));
      this.moveGroup(this.group(comp), starts[i], [starts[i], near], turn, 0, come);
      this.shed(comp, middle, come, come + 0.2, first ? [middle] : [middle, ...goals, lerpV(middle, lerpV(goals[0], goals[1], 0.5), 0.6)]);
      this.moveGroup(comp, near, [near, add(middle, scale(axis, sign * contact / 2))], 0, come, meet, 1, 'pull');
    });
    this.A.strike = come + (meet - come) * PULL_MEET;
    if (!first) {
      const goalMiddle = lerpV(goals[0], goals[1], 0.5);
      const turn = signedAng(angleOf(axis), angleOf(sub(goals[1], goals[0])));
      this.moveGroup([...cat, ...an], middle, [middle, goalMiddle], turn, meet, 0.86, 0.6, 'pull');
      this.A.strike = meet + (0.86 - meet) * PULL_MEET;
      this.knock(lattice, norm(sub(goalMiddle, middle)), this.A.strike);
    }
    lattice.push(...cat, ...an);
    lattice.forEach((id) => this.causalMotion.add(id));
    this.focusMol(cat);
    this.focusMol(an);
    this.facePulled(anchorOf(this.w, cat), anchorOf(this.w, an));
  }

  /**
   * CompileOptions.magnet: the same as one pull that never stops. The two draw each other from the start, the heavier the less it goes,
   * and push out the water between them; before they have quite come to rest on each other the solid draws the pair on, turns it and has it.
   */
  precipitateDrawn(cat: string[], an: string[], goals: [Vec, Vec], lattice: string[], nth: number): void {
    const first = !lattice.length, starts = [centerOf(this.w, cat), centerOf(this.w, an)], [mc, ma] = [this.weigh(cat), this.weigh(an)];
    const between = dist(starts[0], starts[1]) > 1e-6 ? norm(sub(starts[1], starts[0])) : { x: 1, y: 0 };
    const axis = !first ? between : Math.abs(between.x) >= Math.abs(between.y) ? { x: Math.sign(between.x) || 1, y: 0 } : { x: 0, y: Math.sign(between.y) };
    const contact = dist(goals[0], goals[1]), last = lerpV(goals[0], goals[1], 0.5);
    // (They meet on the side of the solid: neither goes past its place there and back again.)
    const span = sub(starts[1], starts[0]), even = clamp(ma / (mc + ma), 0.3, 0.7), off = sub(last, starts[0]);
    const beside = clamp((off.x * span.x + off.y * span.y) / Math.max(1, span.x * span.x + span.y * span.y), even - 0.25, even + 0.25);
    const middle = first ? last : lerpV(starts[0], starts[1], clamp(beside, 0.2, 0.8));
    const late = Math.min(0.24, 0.1 * nth), t0 = late, t1 = first ? 0.72 : 0.5 + late, secs = this.secs, from = lerp(t0, t1, 0.62);
    const t2 = Math.min(0.985, Math.max(t1 + 0.12, from + clamp(dist(middle, last) / 70, 0.9, 1.7) / secs));
    const long = Math.max(...starts.map((s, i) => dist(s, add(middle, scale(axis, ((i ? 1 : -1) * contact) / 2)))));
    const one = this.meeting(long, (t1 - t0) * secs), two = this.meeting(dist(middle, last), (t2 - from) * secs);
    const turn = first ? 0 : signedAng(angleOf(axis), angleOf(sub(goals[1], goals[0])));
    const end = first ? t1 : t2;
    [cat, an].forEach((comp, i) => {
      const sign = i === 0 ? -1 : 1, touch = add(middle, scale(axis, (sign * contact) / 2)), facing = angleOf(scale(axis, -sign));
      const charged = comp.map((id) => this.w.atoms.get(id)!).filter((at) => formalCharge(this.w, at) * componentCharge(this.w, comp) > 0 && dist(at, starts[i]) > 1);
      charged.sort((a, b) => angDiff(angleOf(sub(a, starts[i])), facing) - angDiff(angleOf(sub(b, starts[i])), facing));
      const round = charged.length ? signedAng(angleOf(sub(charged[0], starts[i])), facing) : 0;
      const pose = (u: number): Pose => {
        const t = lerp(t0, end, u), v = clamp((t - t0) / (t1 - t0), 0, 1), w = first ? 0 : clamp((t - from) / (t2 - from), 0, 1);
        const at = lerpV(starts[i], touch, one.come(v));
        // (As a pair they turn when they are one, not while they are still coming to each other.)
        const a = first ? 0 : turn * two.face(w) * smooth(clamp(1.05 - ((1 - one.come(v)) * long) / 150, 0, 1));
        return { ...add(first ? middle : lerpV(middle, last, two.come(w)), rotate(sub(at, middle), a)), a: round * one.face(v) + a };
      };
      this.drawnAlong(comp, starts[i], pose, t0, end, (u) => (1 - one.come(clamp((lerp(t0, end, u) - t0) / (t1 - t0), 0, 1))) * long <= 24, middle, first ? [middle] : [middle, ...goals, lerpV(middle, last, 0.6)]);
    });
    const hit = first ? lerp(t0, t1, PULL_MEET) : lerp(from, t2, PULL_MEET);
    this.A.strike = Math.max(this.A.strike ?? 0, hit);
    this.firstHit = Math.min(this.firstHit, lerp(t0, t1, PULL_MEET));
    if (!first) this.knock(lattice, norm(sub(last, middle)), hit);
    lattice.push(...cat, ...an);
    lattice.forEach((id) => this.causalMotion.add(id));
    this.focusMol(cat);
    this.focusMol(an);
    this.facePulled(anchorOf(this.w, cat), anchorOf(this.w, an));
  }

  /** 물을 붙인 채 접근하고, 접촉 직전에 물을 밀어낸 다음 한 쌍으로 자리 잡는다. */
  precipitatePair(cat: string[], an: string[], goals: [Vec, Vec], lattice: string[], nth = 0): void {
    if (this.clack) {
      this.precipitateClack(cat, an, goals, lattice, nth);
      return;
    }
    const starts = [centerOf(this.w, cat), centerOf(this.w, an)];
    const middle = lerpV(starts[0], starts[1], 0.5);
    const axis = dist(starts[0], starts[1]) > 1e-6 ? norm(sub(starts[1], starts[0])) : { x: 1, y: 0 };
    const contact = dist(goals[0], goals[1]);
    const release = Math.min(dist(starts[0], starts[1]), contact + 40);
    const comps = [cat, an];
    for (let i = 0; i < 2; i++) {
      const comp = comps[i], sign = i === 0 ? -1 : 1;
      const held = this.group(comp);
      const near = add(middle, scale(axis, sign * release / 2));
      const touch = add(middle, scale(axis, sign * contact / 2));
      // 여러 원자로 된 이온은 전하를 띤 바깥 원자가 상대를 향하도록 물과 함께 돌린다.
      const facing = angleOf(scale(axis, -sign));
      const charged = comp.map((id) => this.w.atoms.get(id)!).filter((at) =>
        formalCharge(this.w, at) * componentCharge(this.w, comp) > 0 && dist(at, starts[i]) > 1);
      charged.sort((a, b) => angDiff(angleOf(sub(a, starts[i])), facing) - angDiff(angleOf(sub(b, starts[i])), facing));
      const turn = charged.length ? signedAng(angleOf(sub(charged[0], starts[i])), facing) : 0;
      this.moveGroup(held, starts[i], [starts[i], near], turn, 0, 0.42);
      const waters = [...new Set(comp.flatMap((id) => this.w.attached.get(id) ?? []))];
      for (const anchor of waters) {
        const water = component(this.w, anchor);
        const p = centerOf(this.w, water);
        const away = dist(p, middle) > 1e-6 ? norm(sub(p, middle)) : scale(axis, sign);
        this.moveGroup(water, p, [p, add(p, scale(away, 65))], 0, 0.42, 0.60, 1, 'push');
      }
      this.detach(comp);
      this.moveGroup(comp, near, [near, touch], 0, 0.42, 0.64, 1, 'pull');
      held.forEach((id) => this.causalMotion.add(id));
    }
    // 만난 뒤에는 둘 사이 간격을 유지하며 함께 격자로 간다.
    const goalMiddle = lerpV(goals[0], goals[1], 0.5);
    const turn = signedAng(angleOf(axis), angleOf(sub(goals[1], goals[0])));
    this.moveGroup([...cat, ...an], middle, [middle, goalMiddle], turn, 0.64, 1);
    // The two ions meet where the pull has brought them together (PULL_MEET of the way in).
    if (this.tangible) this.A.strike = 0.42 + (0.64 - 0.42) * PULL_MEET;
    lattice.push(...cat, ...an);
    lattice.forEach((id) => this.causalMotion.add(id));
    this.focusMol(cat);
    this.focusMol(an);
    this.facePulled(anchorOf(this.w, cat), anchorOf(this.w, an));
  }

  /** precipitate Ag+ Cl- x3 [onto s] : dissolved ions shed their water and lock into a solid lattice. */
  precipitate(a: string[]): void {
    const mult = a.find((x) => /^x\d+$/.test(x));
    const n = mult ? clamp(parseInt(mult.slice(1), 10), 1, 12) : 1;
    const ontoI = a.indexOf('onto');
    const onto = ontoI >= 0 ? a[ontoI + 1] : null;
    const [catF, anF] = a.filter((x, i) => !/^x\d+$/.test(x) && x !== 'onto' && (ontoI < 0 || i !== ontoI + 1));
    if (!catF || !anF) this.fail('석출은 이렇게 적어요: precipitate Ag+ Cl- x3  (있던 결정에 더하려면 onto s)');
    if (formulaCharge(catF) <= 0 || formulaCharge(anF) >= 0) this.fail('precipitate는 양이온, 음이온 순서로 적어요. 예: precipitate Ag+ Cl-');
    if (formulaCharge(catF) !== -formulaCharge(anF)) this.fail('지금은 전하 크기가 같은 이온 짝(Ag+와 Cl-, Ca2+와 CO32- 등)만 석출할 수 있어요.');
    const inLattice = new Set([...this.w.crystals.values()].flat());
    const pick = (f: string) =>
      allComponents(this.w)
        .filter((c) => !this.w.atoms.get(c[0])!.crowd && sameFormula(this.w, c, normalizeFormula(f)) && !c.some((x) => inLattice.has(x)))
        .slice(0, n);
    const cats = pick(catF);
    const ans = pick(anF);
    if (cats.length < n || ans.length < n) this.fail(`녹아 있는 ${catF}·${anF}가 ${n}개씩 있어야 해요(지금 ${cats.length}개, ${ans.length}개).`);
    const all = [...cats, ...ans];
    let s = this.ionRadius(cats[0]) + this.ionRadius(ans[0]) + 7;
    // Lattice positions: existing crystal's free neighbours, or a new block where the ions are.
    let name = onto;
    let slots: { p: Vec; parity: number }[] = [];
    let catParity = 0;
    if (onto) {
      const lat = this.w.crystals.get(onto);
      if (!lat) this.fail(`'${onto}'이라는 결정이 없어요.`);
      const units = this.latticeUnits(lat);
      if (!units.length) this.fail(`'${onto}' 결정이 다 녹아서 덧붙일 곳이 없어요.`);
      const pts = units.map((u) => centerOf(this.w, u));
      // Keep the crystal's own spacing.
      let m = Infinity;
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) m = Math.min(m, dist(pts[i], pts[j]));
      if (Number.isFinite(m) && m < s * 1.6) s = m;
      const first = pts[0];
      catParity = componentCharge(this.w, units[0]) > 0 ? 0 : 1;
      const occupied = (p: Vec) => pts.some((x) => dist(x, p) < s * 0.5);
      for (const p of pts) {
        for (const d of [
          { x: s, y: 0 },
          { x: -s, y: 0 },
          { x: 0, y: s },
          { x: 0, y: -s },
        ]) {
          const q = add(p, d);
          if (occupied(q) || slots.some((sl) => dist(sl.p, q) < s * 0.5)) continue;
          const parity = (Math.round((q.x - first.x) / s) + Math.round((q.y - first.y) / s)) & 1;
          slots.push({ p: q, parity });
        }
      }
      // Holes inside the crystal first (most neighbours), then the top face.
      const nb = (q: Vec) => pts.filter((x) => dist(x, q) < s * 1.1).length;
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const inside = (q: Vec) =>
        q.x > Math.min(...xs) - 2 && q.x < Math.max(...xs) + 2 && q.y > Math.min(...ys) - 2 && q.y < Math.max(...ys) + 2 ? 1 : 0;
      slots.sort((p, q) => inside(q.p) - inside(p.p) || nb(q.p) - nb(p.p) || p.p.y - q.p.y);
    } else {
      name = this.autoName('ppt');
      const c = centroid(all.map((x) => centerOf(this.w, x)));
      const cols = Math.max(2, Math.ceil(Math.sqrt(2 * n)));
      const rows = Math.ceil((2 * n) / cols) + 1;
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          slots.push({ p: { x: c.x + (i - (cols - 1) / 2) * s, y: c.y + (j - (rows - 1) / 2) * s }, parity: (i + j) & 1 });
        }
      }
      this.w.crystals.set(name!, []);
    }
    const lattice = this.w.crystals.get(name!)!;
    if (this.plannedMotion) {
      const previous = [...lattice];
      for (let k = 0; k < cats.length; k++) {
        const goals: [Vec, Vec] = lattice.length
          ? this.nearestPairSlots(lattice, cats[k], ans[k], s, all.flat())
          : [centerOf(this.w, cats[k]), centerOf(this.w, ans[k])];
        if (!lattice.length) {
          const middle = lerpV(goals[0], goals[1], 0.5);
          const sign = goals[0].x <= goals[1].x ? -1 : 1;
          goals[0] = add(middle, { x: sign * s / 2, y: 0 });
          goals[1] = add(middle, { x: -sign * s / 2, y: 0 });
        }
        this.precipitatePair(cats[k], ans[k], goals, lattice, k);
      }
      lattice.splice(0, lattice.length, ...previous, ...all.flat());
      return;
    }
    const take = (parity: number) => {
      const k = slots.findIndex((sl) => sl.parity === parity);
      if (k < 0) this.fail('결정에 이온이 들어갈 빈 곳이 모자라요.');
      return slots.splice(k, 1)[0].p;
    };
    // The first cation of a new crystal takes parity 0; for an existing one, cations go where cations sit.
    all.forEach((comp, k) => {
      const isCat = k < cats.length;
      const goal = take(isCat ? catParity : 1 - catParity);
      this.detach(comp);
      const start = centerOf(this.w, comp);
      this.moveGroup(comp, start, this.wander(start, goal, null, 0.3), this.uprightTurn(comp), 0.05, 0.95);
      lattice.push(...comp);
      this.focusMol(comp);
    });
  }

  /**
   * precipitate using a b [onto s] [as s] : exactly these two dissolved ions (by their declared
   * names, cation first) shed their water and become one solid; with `onto`, they join a solid of
   * the same salt that is already there. Nothing is chosen by formula, so no other ion is used up.
   */
  precipitateUsing(a: string[]): void {
    const usage = 'precipitate using a b  (있던 고체에 더하려면 onto s, 새 고체에 이름을 붙이려면 as s)';
    const refs: string[] = [];
    let onto: string | null = null;
    let asName: string | null = null;
    for (let i = 1; i < a.length; i++) {
      if (a[i] === 'onto') onto = a[++i] ?? '';
      else if (a[i] === 'as') asName = a[++i] ?? '';
      else refs.push(a[i]);
    }
    if (refs.length !== 2 || onto === '' || asName === '') this.fail(`고른 이온의 석출은 이렇게 적어요: ${usage}`);
    if (onto && asName) this.fail('onto와 as는 함께 쓰지 않아요. 있던 고체에 더하면 그 고체의 이름을 그대로 써요.');
    const unknown = refs.filter((r) => !this.w.names.has(r));
    if (unknown.length) this.fail(`precipitate using에는 mol로 선언한 이름을 적어요(${unknown.join(', ')}은(는) 선언한 이름이 아니에요).`);
    const cat = component(this.w, this.w.names.get(refs[0])!);
    const an = component(this.w, this.w.names.get(refs[1])!);
    if (cat[0] === an[0]) this.fail('같은 이온을 두 번 적었어요.');
    const inSolid = new Set([...this.w.crystals.values()].flat());
    const adsorbed = new Set(this.w.sites.map((x) => x.occupant).filter(Boolean) as string[]);
    [cat, an].forEach((c, i) => {
      const at = this.w.atoms.get(c[0])!;
      if (c.length !== 1) this.fail(`${refs[i]}은(는) 원자 하나로 된 이온이 아니에요.`);
      if (at.crowd || at.lattice || at.gone || at.sei || inSolid.has(at.id) || adsorbed.has(at.id)) this.fail(`${refs[i]}은(는) 물에 녹아 있는 이온이 아니에요.`);
    });
    const qc = componentCharge(this.w, cat);
    const qa = componentCharge(this.w, an);
    if (qc <= 0 || qa >= 0) this.fail('precipitate using은 양이온, 음이온 순서로 적어요.');
    if (qc !== -qa) this.fail('전하 크기가 같은 이온 짝만 석출할 수 있어요.');
    let s = this.ionRadius(cat) + this.ionRadius(an) + 7;
    let name: string;
    let goalCat: Vec;
    let goalAn: Vec;
    if (onto) {
      const lat = this.w.crystals.get(onto);
      if (!lat) this.fail(`'${onto}'이라는 고체가 없어요.`);
      const units = this.latticeUnits(lat);
      if (!units.length) this.fail(`'${onto}'에는 이온이 남아 있지 않아요.`);
      const kinds = new Set(units.map((u) => formulaOf(this.w, u)));
      if (kinds.size !== 2 || !kinds.has(formulaOf(this.w, cat)) || !kinds.has(formulaOf(this.w, an))) this.fail(`'${onto}'은(는) 같은 염의 고체가 아니에요.`);
      const pts = units.map((u) => ({ p: centerOf(this.w, u), plus: componentCharge(this.w, u) > 0 }));
      let m = Infinity;
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) m = Math.min(m, dist(pts[i].p, pts[j].p));
      if (Number.isFinite(m) && m < s * 1.6) s = m;
      const taken = (q: Vec) => pts.some((x) => dist(x.p, q) < s * 0.5);
      const dirs = [
        { x: s, y: 0 },
        { x: -s, y: 0 },
        { x: 0, y: s },
        { x: 0, y: -s },
      ];
      // A place for the pair: two free neighbouring spots, each beside ions of the other sign.
      // The spots with the most neighbours come first (the solid stays compact), then the ones
      // nearest the middle of the solid and nearest the pair.
      const here = lerpV(centerOf(this.w, cat), centerOf(this.w, an), 0.5);
      const cen = centroid(pts.map((x) => x.p));
      const nb = (q: Vec) => pts.filter((y) => dist(y.p, q) < s * 1.1).length;
      let best: { c: Vec; a: Vec; score: number } | null = null;
      for (const x of pts) {
        for (const d of dirs) {
          const q1 = add(x.p, d);
          if (taken(q1)) continue;
          for (const d2 of dirs) {
            const q2 = add(q1, d2);
            if (taken(q2) || dist(q2, x.p) < 1) continue;
            // q1 sits beside x, so it takes the other sign; q2, one step further, the same sign as x.
            const mid = lerpV(q1, q2, 0.5);
            const score = (nb(q1) + nb(q2)) * 1000 - dist(mid, cen) * 4 - dist(mid, here) * 0.2;
            if (!best || score > best.score) best = { c: x.plus ? q2 : q1, a: x.plus ? q1 : q2, score };
          }
        }
      }
      if (!best) this.fail('고체에 이온 한 쌍이 들어갈 빈 곳이 없어요.');
      name = onto;
      goalCat = best.c;
      goalAn = best.a;
    } else {
      name = asName ?? this.autoName('ppt');
      if (this.w.crystals.has(name) || this.w.names.has(name) || (this.continuation && this.nameInUse(name))) this.fail(`'${name}'이라는 이름은 이미 쓰고 있어요.`);
      const c = lerpV(centerOf(this.w, cat), centerOf(this.w, an), 0.5);
      // Side by side where they meet, each on the side it came from.
      const left = centerOf(this.w, cat).x <= centerOf(this.w, an).x;
      goalCat = { x: c.x + (left ? -s / 2 : s / 2), y: c.y };
      goalAn = { x: c.x + (left ? s / 2 : -s / 2), y: c.y };
      this.w.crystals.set(name, []);
    }
    const lattice = this.w.crystals.get(name)!;
    if (this.plannedMotion) {
      const goals: [Vec, Vec] = onto ? this.nearestPairSlots(lattice, cat, an, s) : [goalCat, goalAn];
      this.precipitatePair(cat, an, goals, lattice);
      return;
    }
    const moves: [string[], Vec][] = [
      [cat, goalCat],
      [an, goalAn],
    ];
    for (const u of this.latticeUnits(lattice)) this.focusMol(u);
    for (const [comp, goal] of moves) {
      this.detach(comp);
      const start = centerOf(this.w, comp);
      this.moveGroup(comp, start, this.wander(start, goal, null, 0.3), 0, 0.05, 0.95);
      lattice.push(...comp);
      this.focusMol(comp);
    }
  }

  // ------------------------------------------------------------ ops: a piece of metal in a solution

  /**
   * metal m = Zn at center 3x2 : a piece of metal, its atoms named m1, m2, … row by row. The outer
   * electrons of these atoms belong to the piece as a whole, so no dots are drawn on them.
   */
  metal(cmd: Cmd): void {
    const a = cmd.args;
    const mol = a[2] ? lookupMolecule(a[2]) : undefined;
    if (a[1] !== '=' || !a[0] || !mol) this.fail('금속 조각은 이렇게 적어요: metal m = Zn at center 3x2');
    if (mol.atoms.length !== 1 || !METALS.has(mol.atoms[0].el)) this.fail(`'${a[2]}'은(는) 금속 조각으로 쓸 수 없어요. Zn, Cu, Ag 같은 금속 원자를 적어 주세요.`);
    const name = a[0];
    let nx = 3;
    let ny = 2;
    let c = regionCenter(this.region(this.stage.defaultRegion));
    for (let i = 3; i < a.length; i++) {
      if (a[i] === 'at' && a[i + 1]) {
        const xy = a[i + 1].match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
        c = xy ? { x: parseFloat(xy[1]), y: parseFloat(xy[2]) } : regionCenter(this.region(a[i + 1]));
        i++;
        continue;
      }
      const d = a[i].match(/^(\d+)x(\d+)$/);
      if (d) {
        nx = clamp(parseInt(d[1], 10), 1, 6);
        ny = clamp(parseInt(d[2], 10), 1, 4);
      }
    }
    const r = element(mol.atoms[0].el).r;
    const step = r * 2 + 2;
    const rowH = step * 0.87;
    const ids: string[] = [];
    let k = 0;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        // Rows are set half a step apart, as close-packed atoms sit.
        const x = c.x + (i - (nx - 1) / 2) * step + (j % 2 ? step / 4 : -step / 4);
        const y = c.y + (j - (ny - 1) / 2) * rowH;
        const got = this.spawn(a[2], `${name}${++k}`, false, { x, y });
        for (const id of got) this.w.atoms.get(id)!.lattice = true;
        ids.push(...got);
      }
    }
    this.w.crystals.set(name, ids);
    this.w.names.set(name, ids[0]);
  }

  /** The piece of metal an atom is part of. */
  pieceOf(id: string): string | null {
    if (!this.w.atoms.get(id)?.lattice) return null;
    for (const [name, ids] of this.w.crystals) if (ids.includes(id)) return name;
    return null;
  }

  /**
   * land a1 a2 on m1 : dissolved metal ions come to rest against a surface atom of a piece of
   * metal, each on its own free spot. Their water stays behind.
   */
  land(a: string[]): void {
    const onI = a.indexOf('on');
    const refs = onI > 0 ? a.slice(0, onI) : [];
    if (!refs.length || !a[onI + 1]) this.fail('land는 이렇게 적어요: land a1 a2 on m1  (금속 표면에 닿을 이온들, 닿을 표면 원자)');
    const spot = this.w.atoms.get(this.mol(a[onI + 1])[0])!;
    const piece = this.pieceOf(spot.id);
    if (!piece) this.fail(`${a[onI + 1]}은(는) 금속 조각의 원자가 아니에요.`);
    const members = this.w.crystals.get(piece)!.map((id) => this.w.atoms.get(id)!);
    const cen = centroid(members);
    const out = angleOf(dist(spot, cen) > 1 ? sub(spot, cen) : { x: 0, y: -1 });
    const rs = element(spot.el).r;
    const ions = refs.map((ref) => {
      const c = this.mol(ref);
      const at = this.w.atoms.get(c[0])!;
      if (c.length !== 1 || !METALS.has(at.el) || at.lattice || this.w.crystals.get(piece)!.includes(at.id)) this.fail(`${ref}은(는) 물에 녹아 있는 금속 이온이 아니에요.`);
      return at;
    });
    // Places touching the surface atom and clear of every other atom of the piece, nearest the outward side first.
    const places: Vec[] = [];
    const r0 = element(ions[0].el).r;
    for (let k = 0; k < 24; k++) {
      const ang = out + ((k % 2 ? -1 : 1) * Math.ceil(k / 2) * Math.PI) / 12;
      const p = add(spot, fromAngle(ang, rs + r0 + 2));
      if (members.some((m) => m.id !== spot.id && dist(m, p) < element(m.el).r + r0 + 1)) continue;
      if (places.some((q) => dist(q, p) < r0 * 2 + 2)) continue;
      places.push(p);
    }
    if (places.length < ions.length) this.fail('이 표면 원자 둘레에 이온이 닿을 자리가 모자라요.');
    // Each ion takes the free place nearest to it, so that their paths do not cross.
    const free = places.slice(0, ions.length);
    const byWay = [...ions].sort((p, q) => dist(p, spot) - dist(q, spot));
    if (this.clack && ions.length === 2) {
      // (Two: whichever way round is shorter for both together, the farther place first.)
      const [p, q] = byWay, [u, v] = free;
      const straight = dist(p, u) + dist(q, v) <= dist(p, v) + dist(q, u);
      const to = new Map([[p.id, straight ? u : v], [q.id, straight ? v : u]]);
      free.splice(0, 2, to.get(p.id)!, to.get(q.id)!);
    }
    for (const ion of byWay) {
      if (!this.clack || ions.length !== 2) free.sort((p, q) => dist(p, ion) - dist(q, ion));
      const goal = free.shift()!;
      const start = { x: ion.x, y: ion.y };
      if (this.clack) {
        // One after another: up to the surface with its water, which is pushed off, and then onto it in an instant.
        const i = ions.length - free.length - 1;
        const t0 = 0.16 * i;
        // (Straight in from over its place, so that two of them do not come through each other.)
        const near = add(goal, scale(norm(sub(goal, spot)), Math.min(dist(start, goal), 46)));
        const route = this.clearRoute([ion.id], start, near, 0, t0, t0 + 0.46, { path: [start, near], turnBy: 1 });
        if (this.magnet) {
          const hit = this.drawnHome([ion.id], [...route.path, goal], t0, t0 + 0.72, spot, places.slice(0, ions.length));
          this.A.strike = Math.max(this.A.strike ?? 0, hit);
          this.knock(members.map((m) => m.id), norm(sub(spot, goal)), hit, 2);
          ion.face = angleOf(sub(spot, goal));
          this.w.crystals.get(piece)!.push(ion.id);
          continue;
        }
        this.group([ion.id]).forEach((id) => this.causalMotion.add(id));
        this.moveGroup(this.group([ion.id]), start, route.path, 0, t0, t0 + 0.46);
        this.shed([ion.id], spot, t0 + 0.46, t0 + 0.72, places.slice(0, ions.length));
        this.moveGroup([ion.id], near, [near, goal], 0, t0 + 0.46, t0 + 0.72, 1, 'pull');
        const hit = t0 + 0.46 + 0.26 * PULL_MEET;
        this.A.strike = Math.max(this.A.strike ?? 0, hit);
        this.knock(members.map((m) => m.id), norm(sub(spot, goal)), hit, 2);
      } else {
        this.detach([ion.id]);
        this.moveGroup([ion.id], start, [start, lerpV(start, goal, 0.6), goal], 0, 0, 1, 1, 'pull');
      }
      // Its electrons, when they come, arrive on the side that touches the metal.
      ion.face = angleOf(sub(spot, goal));
      // From here on it stays where it touches the piece and moves with it.
      this.w.crystals.get(piece)!.push(ion.id);
    }
    this.focus(this.w.crystals.get(piece)!);
  }

  /** join a1 a2 to m : atoms that have become neutral where they touch a piece of metal are part of it from now on. */
  join(a: string[]): void {
    const toI = a.indexOf('to');
    const refs = toI > 0 ? a.slice(0, toI) : [];
    const piece = a[toI + 1];
    if (!refs.length || !piece) this.fail('join은 이렇게 적어요: join a1 a2 to m');
    const lat = this.w.crystals.get(piece);
    if (!lat || !lat.some((id) => this.w.atoms.get(id)?.lattice)) this.fail(`'${piece}'이라는 금속 조각이 없어요.`);
    for (const ref of refs) {
      const c = this.mol(ref);
      const at = this.w.atoms.get(c[0])!;
      if (c.length !== 1 || !METALS.has(at.el)) this.fail(`${ref}은(는) 금속 원자가 아니에요.`);
      if (componentCharge(this.w, c) !== 0) this.fail(`${ref}은(는) 아직 이온이에요. 전자를 받아 원자가 된 뒤에 금속에 붙어요.`);
      if (!lat.includes(at.id)) this.fail(`${ref}은(는) ${piece}에 닿아 있지 않아요. 먼저 land로 표면에 닿게 해 주세요.`);
      at.lattice = true;
      this.touched.add(at.id);
    }
    this.focus(lat);
  }

  /** leave m1 from m : a surface atom that has given up its electrons leaves the piece as an ion and goes out into the water. */
  leave(a: string[]): void {
    const ref = a[0];
    const piece = a[2];
    if (a[1] !== 'from' || !ref || !piece) this.fail('leave는 이렇게 적어요: leave m1 from m');
    const lat = this.w.crystals.get(piece);
    if (!lat) this.fail(`'${piece}'이라는 금속 조각이 없어요.`);
    const c = this.mol(ref);
    const at = this.w.atoms.get(c[0])!;
    if (!lat.includes(at.id)) this.fail(`${ref}은(는) ${piece}의 원자가 아니에요.`);
    if (componentCharge(this.w, c) <= 0) this.fail(`${ref}은(는) 전자를 내주지 않았어요. 이온이 된 원자만 금속에서 떨어져 나와요.`);
    lat.splice(lat.indexOf(at.id), 1);
    at.lattice = false;
    const rest = lat.map((id) => this.w.atoms.get(id)!);
    const cen = rest.length ? centroid(rest) : { x: at.x, y: at.y + 1 };
    // Out through the widest opening between the atoms around it.
    const near = rest
      .filter((m) => dist(m, at) < element(m.el).r + element(at.el).r + 10)
      .map((m) => angleOf(sub(m, at)))
      .sort((p, q) => p - q);
    let dirAng = angleOf(sub(at, cen));
    if (near.length >= 2) {
      let bestGap = -1;
      near.forEach((a0, i) => {
        const a1 = i + 1 < near.length ? near[i + 1] : near[0] + 2 * Math.PI;
        if (a1 - a0 > bestGap) {
          bestGap = a1 - a0;
          dirAng = (a0 + a1) / 2;
        }
      });
    }
    const region = this.region(this.stage.defaultRegion);
    const start = { x: at.x, y: at.y };
    const far = add(start, fromAngle(dirAng, 150));
    const goal = { x: clamp(far.x, region.x + 80, region.x + region.w - 80), y: clamp(far.y, region.y + 90, region.y + region.h - 80) };
    if (this.plannedMotion) {
      this.afterCommands.push(() => {
        const hops = this.A.arrows.filter((a) => a.kind === 'single' && a.src?.a === at.id && a.src.kind !== 'bond' &&
          a.dst?.kind === 'atom' && a.dst.a !== at.id);
        if (hops.length && this.A.phase) {
          const phase = this.A.phase;
          // 첫 전자가 출발하기 전에는 그대로다. 마지막 전자가 도착할 때까지 표면에서 4만큼만 나온다.
          const tr: Keyframe[] = [];
          const count = hops.length;
          let lo = phase.b0, hi = phase.b1;
          for (let i = 0; i < 50; i++) {
            const mid = (lo + hi) / 2;
            if (hopProgress(phase, 0, count, mid, this.instant, this.whole) <= 0.02) lo = mid;
            else hi = mid;
          }
          const still = this.weight ? 0.8 : 0.90;
          const off = this.weight ? this.pace('push', dist(start, goal), (still - phase.b1) * this.secs) : this.clack ? pushed : gentle;
          const samples = [...new Set([lo, phase.b0, phase.b1, still, ...Array.from({ length: 401 }, (_, i) => i / 400)])].sort((a, b) => a - b);
          for (const t of samples) {
            const gone = hops.reduce((sum, _, j) => sum + clamp((hopProgress(phase, j, count, t, this.instant, this.whole) - 0.02) / 0.98, 0, 1), 0) / count;
            const drift = off(clamp((t - phase.b1) / Math.max(1e-9, still - phase.b1), 0, 1));
            const fraction = (4 / Math.max(4, dist(start, goal))) * gone;
            tr.push({ t, ...lerpV(start, goal, fraction + (1 - fraction) * drift) });
          }
          this.A.tracks.set(at.id, tr);
          Object.assign(at, goal);
        } else if (this.clack) this.moveGroup([at.id], start, [start, goal], 0, 0.14, 0.62, 1, 'push');
        else this.moveGroup([at.id], start, [start, goal], 0, 0, 0.6);
        if (this.freeSolvent().length) this.hydrate([at.id], hops.length ? (this.magnet ? 0.6 : this.weight ? 0.68 : 0.90) : 0.6, 1);
        [...this.group([at.id]), ...lat].forEach((id) => this.causalMotion.add(id));
      });
    } else {
      this.moveGroup([at.id], start, [start, lerpV(start, goal, 0.5), goal], 0, 0, 0.6);
      if (this.freeSolvent().length) this.hydrate([at.id], 0.35, 1);
    }
    this.focus([at.id, ...lat]);
    this.touched.add(at.id);
  }

  /** freeze water : water molecules settle into the ordered hydrogen-bond network of ice. */
  freeze(a: string[]): void {
    const r = this.region(a[0] ?? this.stage.defaultRegion);
    const waters = allComponents(this.w).filter(
      (c) => this.w.atoms.get(c[0])!.crowd && formulaOf(this.w, c) === 'H2O' && inRegion(r, centerOf(this.w, c)),
    );
    if (waters.length < 6) this.fail(`${r.label}에 얼 물 분자가 모자라요(crowd H2O로 먼저 깔아 주세요).`);
    // Honeycomb positions for the O atoms (O···O about 2.75 Å apart).
    const d = bondLength('O', 'H') * 2.5;
    const slots: Vec[] = [];
    const c = regionCenter(r);
    const dx = d * Math.sqrt(3);
    for (let row = -6; row <= 6; row++) {
      for (let col = -8; col <= 8; col++) {
        const base = { x: c.x + col * dx + (row & 1 ? dx / 2 : 0), y: c.y + row * 1.5 * d };
        for (const p of [base, { x: base.x, y: base.y + d }]) {
          if (inRegion(r, p, 34)) slots.push(p);
        }
      }
    }
    slots.sort((p, q) => dist(p, c) - dist(q, c));
    const use = slots.slice(0, waters.length);
    // Each slot gets the nearest remaining water.
    const left = [...waters];
    const plan: { comp: string[]; slot: Vec }[] = [];
    for (const slot of use) {
      let bi = 0;
      for (let i = 1; i < left.length; i++) if (dist(centerOf(this.w, left[i]), slot) < dist(centerOf(this.w, left[bi]), slot)) bi = i;
      plan.push({ comp: left.splice(bi, 1)[0], slot });
    }
    if (this.weight) {
      // No molecule goes across the water for a place that another is next to: two swap as long as that shortens the farther way.
      const o = (c: string[]) => centerOf(this.w, c);
      for (let pass = 0, changed = true; changed && pass < 40; pass++) {
        changed = false;
        for (const p of plan) for (const q of plan) {
          const far = (c: string[], s: Vec) => dist(o(c), s) ** 2;
          if (far(p.comp, q.slot) + far(q.comp, p.slot) < far(p.comp, p.slot) + far(q.comp, q.slot) - 1) {
            [p.comp, q.comp] = [q.comp, p.comp];
            changed = true;
          }
        }
      }
    }
    // Work out final orientations on a scratch copy, then animate there.
    const before = new Map(plan.flatMap((p) => p.comp.map((id) => [id, { x: this.w.atoms.get(id)!.x, y: this.w.atoms.get(id)!.y }] as const)));
    for (const { comp, slot } of plan) {
      const O = comp.map((id) => this.w.atoms.get(id)!).find((x) => x.el === 'O')!;
      const sh = sub(slot, O);
      for (const id of comp) shift(this.w.atoms.get(id)!, sh);
    }
    orientWaters(this.w, plan.map((p) => p.comp), 3);
    const ids: string[] = [];
    // (Weight: the ice grows. One after another, from the middle out, a molecule is caught by what has already set.
    // Whoever still stands where it is to go is caught first.)
    const turns = new Map<string[], number>();
    if (this.weight) {
      const seat = new Map(plan.map((p) => [p, before.get(p.comp.find((id) => this.w.atoms.get(id)!.el === 'O')!)!]));
      const waiting = [...plan];
      while (waiting.length) {
        const i = Math.max(0, waiting.findIndex((p) => !waiting.some((q) => q !== p && dist(seat.get(q)!, p.slot) < 24)));
        turns.set(waiting.splice(i, 1)[0].comp, turns.size);
      }
    }
    for (const { comp } of plan) {
      const O = comp.map((id) => this.w.atoms.get(id)!).find((x) => x.el === 'O')!;
      const Hs = comp.map((id) => this.w.atoms.get(id)!).filter((x) => x.el === 'H');
      const finalPos = new Map(comp.map((id) => [id, { x: this.w.atoms.get(id)!.x, y: this.w.atoms.get(id)!.y }]));
      const b0 = before.get(O.id)!;
      const bis0 = add(sub(before.get(Hs[0].id)!, b0), sub(before.get(Hs[1].id)!, b0));
      const bis1 = add(sub(finalPos.get(Hs[0].id)!, finalPos.get(O.id)!), sub(finalPos.get(Hs[1].id)!, finalPos.get(O.id)!));
      // Back to the start pose, then a rigid move with turn to the final pose.
      for (const id of comp) {
        const p = before.get(id)!;
        this.w.atoms.get(id)!.x = p.x;
        this.w.atoms.get(id)!.y = p.y;
      }
      const rot = signedAng(angleOf(bis0), angleOf(bis1));
      if (this.weight) {
        const long = this.magnet ? 0.32 : 0.2, t0 = 0.05 + ((0.92 - long) * turns.get(comp)!) / Math.max(1, plan.length - 1);
        this.moveGroup(comp, b0, [b0, finalPos.get(O.id)!], rot, t0, t0 + long, 1, 'pull');
      } else this.moveGroup(comp, b0, [b0, finalPos.get(O.id)!], rot, 0.05, 0.95);
      // moveGroup turns about O, which reproduces the scratch orientation.
      ids.push(...comp);
    }
    this.w.crystals.set('ice', ids);
    this.w.temp[r.name] = 0.35;
  }

  /** melt water : the ice network loosens and the molecules wander off. */
  melt(a: string[]): void {
    const r = this.region(a[0] ?? this.stage.defaultRegion);
    const ice = this.w.crystals.get('ice');
    if (!ice?.length) this.fail('녹을 얼음이 없어요. 먼저 freeze로 얼려 주세요.');
    const comps = allComponents(this.w).filter((c) => c.some((x) => ice.includes(x)));
    this.w.crystals.delete('ice');
    // (Weight: shaken loose one after another, from the outside in.)
    const middle = regionCenter(r);
    if (this.weight) comps.sort((p, q) => dist(centerOf(this.w, q), middle) - dist(centerOf(this.w, p), middle));
    const taken: Vec[] = [];
    for (const [i, comp] of comps.entries()) {
      const start = centerOf(this.w, comp);
      const spot = (): Vec => ({
        x: clamp(start.x + this.rng.range(-70, 70), r.x + 30, r.x + r.w - 30),
        y: clamp(start.y + this.rng.range(-70, 70), r.y + 30, r.y + r.h - 30),
      });
      let goal = spot();
      if (this.weight) {
        const room = (p: Vec) => Math.min(58, ...taken.map((q) => dist(p, q)));
        for (let n = 0; n < 24 && room(goal) < 58; n++) {
          const other = spot();
          if (room(other) > room(goal)) goal = other;
        }
        taken.push(goal);
      }
      if (this.weight) {
        const t0 = 0.06 + (0.5 * i) / Math.max(1, comps.length - 1);
        this.jostle(comp, [start, goal], t0, Math.min(1, t0 + 0.4), r, this.rng.range(-2, 2), 0.6);
      } else this.moveGroup(comp, start, this.wander(start, goal, r, 0.4), this.rng.range(-2, 2), 0.05, 1);
    }
    this.w.temp[r.name] = 1.6;
  }

  /** How far a molecule of water turns so as to stand in a ring with others (`off`: its place, from the middle): one H (+) to the O (−) of the next, the other one out of the way. */
  headToTail(comp: string[], off: Vec): number {
    const atoms = comp.map((id) => this.w.atoms.get(id)!), O = atoms.find((a) => a.el === 'O')!, H = atoms.filter((a) => a.el === 'H');
    const way = sub(scale(H.reduce((s, h) => add(s, h), { x: 0, y: 0 }), 1 / H.length), O);
    const goal = rotate(perp(off), 0.77);
    return Math.atan2(way.x * goal.y - way.y * goal.x, way.x * goal.x + way.y * goal.y);
  }

  /** boil : a vapour bubble forms inside the liquid, rises and bursts at the surface. */
  boil(a: string[]): void {
    const S = this.needSurface('boil');
    const water = this.stage.regions.water;
    const air = this.stage.regions.air;
    const k = a[0] && /^\d+$/.test(a[0]) ? clamp(parseInt(a[0], 10), 2, 6) : 3;
    const x = this.rng.range(water.x + 120, water.x + water.w - 120);
    // (Weight: room in the bubble for the molecules in it, side by side.)
    const ring = this.weight ? 25 / Math.sin(Math.PI / k) : 14;
    const size = this.weight ? ring + 30 : 38;
    const start = { x, y: water.y + water.h - (this.weight ? size + 24 : 70) };
    const top = { x: x + this.rng.range(-20, 20), y: S + (this.weight ? size - 8 : 26) };
    // (Weight: the bubble is lifted, slowly and then faster, and bursts early enough for what was in it to fly.)
    const burst = this.weight ? 0.66 : 0.85;
    this.A.bubbles.push({ p0: start, p1: top, r: size, t0: 0, t1: burst, ...(this.weight ? { lifted: true } : {}) });
    const pool = allComponents(this.w)
      .filter((c) => this.w.atoms.get(c[0])!.crowd && formulaOf(this.w, c) === 'H2O' && centerOf(this.w, c).y > S)
      .sort((p, q) => dist(centerOf(this.w, p), start) - dist(centerOf(this.w, q), start))
      .slice(0, k);
    // Timed to the bubble: gather while it grows, rise with it, then escape when it bursts.
    const riseStart = 0.3 * burst;
    const slots = pool.map((_, i) => fromAngle((2 * Math.PI * i) / k - (this.weight ? Math.PI / 2 : 0), ring));
    if (this.weight) {
      // (Each to the side of the bubble it comes from, not across the others.)
      const way = (i: number, j: number) => dist(centerOf(this.w, pool[i]), add(start, slots[j])) ** 2;
      for (let again = true; again; ) {
        again = false;
        for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
          if (way(i, j) + way(j, i) >= way(i, i) + way(j, j) - 1) continue;
          [slots[i], slots[j]] = [slots[j], slots[i]];
          again = true;
        }
      }
    }
    // (And out of it to the side it is on.)
    const rank = slots.map((s, i) => slots.filter((o, j) => o.x < s.x - 0.5 || (Math.abs(o.x - s.x) <= 0.5 && j < i)).length);
    pool.forEach((comp, i) => {
      this.detach(comp);
      const c = centerOf(this.w, comp);
      const off = slots[i];
      const goal = { x: clamp(x + this.rng.range(-200, 200), air.x + 40, air.x + air.w - 40), y: this.rng.range(air.y + 40, S - 90) };
      const p1 = add(start, off);
      const p2 = add(top, off);
      if (this.weight) {
        // Torn off its neighbours into the growing hole, up with it, and out as it bursts.
        const any = this.rng.range(-2, 2);
        this.moveGroup(comp, c, [c, p1], this.magnet && k > 1 ? this.headToTail(comp, off) : any, 0.02 + (this.magnet ? 0.018 * (i / k) : 0.03 * i), riseStart, 1, 'push');
        this.moveGroup(comp, p1, [p1, p2], this.magnet ? 0.2 : 0.6 * (i % 2 ? 1 : -1), riseStart, burst, 1, (u) => bubbleRise(u, true));
        // (magnet: so far from each other that they do not touch as they spin.)
        const gap = this.magnet ? 105 : 300 / k, wide = this.magnet ? (gap * (k - 1)) / 2 : 0, stray = this.rng.range(-25, 25);
        const mid = this.magnet ? clamp(top.x, air.x + 40 + wide, Math.max(air.x + 40 + wide, air.x + air.w - 40 - wide)) : top.x;
        const fan = { x: clamp(mid + (rank[i] - (k - 1) / 2) * gap + stray * (this.magnet ? 0.3 : 1), air.x + 40, air.x + air.w - 40), y: goal.y };
        this.moveGroup(comp, p2, [p2, fan], this.rng.range(-3, 3), burst, 1, 1, 'push');
      } else {
        this.moveGroup(comp, c, [c, p1], this.rng.range(-2, 2), 0, riseStart);
        this.moveGroup(comp, p1, [p1, p2], 0, riseStart, 0.85);
        this.moveGroup(comp, p2, [p2, add(top, { x: off.x * 2, y: -60 }), goal], this.rng.range(-2, 2), 0.85, 1);
      }
      this.focusMol(comp);
    });
  }

  // ------------------------------------------------------------ ops: condensation / hydrolysis

  /** Molecules that should slide apart a little more at the end of the step (e.g. released water). */
  /** (`far`: how far it is thrown, px. `off`: an atom of what it has been bonded to.) */
  /** (`light`: it was let go by itself, and nothing in the step waits for it.) */
  /** `back`: how far (px) it is drawn back again to what has thrown it off (unlike charges). */
  drift: { ids: string[]; from: Vec; plain?: boolean; far?: number; off?: string; light?: boolean; back?: number }[] = [];
  /** (magnet) What the reaction of this step throws off, and until when its time is shown slowly. */
  thrownOff = new Set<string>();
  slowEnd = 0;
  /** (magnet) The seconds that have gone by, at each moment of this step, for what is pushed or drawn in it (tightMotion). */
  clock: (t: number) => number = (t) => t * this.secs;
  /** Atoms that have made room for a fifth beside their four in this step (besideBond). */
  fifth = new Set<string>();
  /** The part of a molecule that has been cut in two in this step that is thrown off (partTwo). */
  cutOff: string[] = [];
  /** Atoms that go round the atom they are bonded to, to make even room for a new bond (evenOut). */
  eased: { id: string; on: string }[] = [];
  /** 완성될 물에서 원래 붙어 있던 H가 돌아갈 자리다. */
  waterTurns: { oxygen: string; hydrogen: string; angle: number }[] = [];
  /** Groups of atoms that were moved as one body in this step, and how far each was turned. */
  rigid: { ids: string[]; theta: number }[] = [];
  /** 새 결합점에 맞춘 조각은 접촉 원자를 중심으로 돌며 내부 길이를 유지한다. */
  dockTurns: { ids: string[]; pivot: string; angle: number }[] = [];

  /**
   * Put the atoms `g` back into the shape they had (`pre`), turned and shifted as one body so as
   * to match where they have just been laid out as closely as a rigid move can. The atoms that
   * bond to the rest of the molecule count most, so the new bond comes out right.
   */
  dock(g: string[], pre: Map<string, Vec>, contact?: { inside: string; outside: string }): void {
    if (contact) {
      // 새 결합 길이와 조각 내부 길이는 고정하고, 겹치면 접촉 방향만 조금 바꾼다.
      const a = this.w.atoms.get(contact.inside)!;
      const b = this.w.atoms.get(contact.outside)!;
      const bond = getBond(this.w, a.id, b.id)!;
      const length = bondLength(a.el, b.el, bond.order);
      const direction = norm(sub(pre.get(a.id)!, pre.get(b.id)!));
      const pose = (angle: number, turn: number) => {
        const goal = add(b, scale(rotate(direction, angle), length));
        return new Map(g.map((id) => [id, add(goal, rotate(sub(pre.get(id)!, pre.get(a.id)!), turn))]));
      };
      const penalty = this.posePenalty(g);
      const movingPenalty = this.posePenalty(g, -0.5, true);
      const mine = new Set(g);
      const start = pre.get(a.id)!;
      // Only a score below the limit matters: a pose that is already worse is not followed to its end.
      const scorePose = (candidate: Map<string, Vec>, turn: number, limit = Infinity) => {
        let score = penalty(candidate, limit);
        const positions = new Map<string, Vec>();
        // 끝점이 비어 있어도 직선 이동 중 다른 가지를 스칠 수 있다.
        for (let i = 0; i <= 40 && score < limit; i++) {
          const u = i / 40;
          const center = lerpV(start, candidate.get(a.id)!, u);
          for (const id of movingPenalty.ids) {
            const at = this.w.atoms.get(id)!;
            positions.set(id, mine.has(id) ? add(center, rotate(sub(pre.get(id)!, start), turn * u)) : lerpV(pre.get(id) ?? at, at, u));
          }
          score += movingPenalty(positions, limit - score);
        }
        return score;
      };
      // (solo: an atom taken by what is thrown off at once stays where it was taken: it does not have to find room here.)
      const leaving = this.solo && g.length === 1 && this.drift.some((d) => d.ids.includes(a.id));
      let best = pose(0, 0), turn = 0, score = leaving ? 0 : scorePose(best, 0);
      for (let degrees = 2; degrees <= 180 && score > 0; degrees += 2) for (const sign of [-1, 1]) {
        const candidate = pose(sign * degrees * Math.PI / 180, 0);
        const next = scorePose(candidate, 0, score);
        if (next < score) { best = candidate; score = next; }
        if (score === 0) break;
      }
      // 평행 이동으로 틈을 찾지 못하면 붙는 조각도 돌린다. 큰 쪽 분자는 그대로 둔다.
      if (g.length > 1 && score > 0) {
        for (let degrees = 2; degrees <= 90 && score > 0; degrees += 2) for (const sign of [-1, 1]) {
          const theta = sign * degrees * Math.PI / 180;
          for (const offset of [0, -2, 2, -4, 4, -8, 8, -16, 16, -32, 32]) {
            const candidate = pose(offset * Math.PI / 180, theta);
            const next = scorePose(candidate, theta, score);
            if (next < score) { best = candidate; score = next; turn = theta; }
            if (score === 0) break;
          }
          if (score === 0) break;
        }
      }
      for (const [id, p] of best) Object.assign(this.w.atoms.get(id)!, p);
      if (turn) this.dockTurns.push({ ids: g, pivot: a.id, angle: turn });
      return;
    }
    const inG = new Set(g);
    const wt = (id: string) => (neighbors(this.w, id).some((n) => !inG.has(n.id)) ? 8 : 1);
    let sw = 0;
    const cp = { x: 0, y: 0 };
    const cq = { x: 0, y: 0 };
    for (const id of g) {
      const p = pre.get(id);
      const q = this.w.atoms.get(id);
      if (!p || !q) return;
      const k = wt(id);
      sw += k;
      cp.x += p.x * k;
      cp.y += p.y * k;
      cq.x += q.x * k;
      cq.y += q.y * k;
    }
    cp.x /= sw;
    cp.y /= sw;
    cq.x /= sw;
    cq.y /= sw;
    let sin = 0;
    let cos = 0;
    for (const id of g) {
      const p = sub(pre.get(id)!, cp);
      const q = sub(this.w.atoms.get(id)!, cq);
      const k = wt(id);
      sin += k * (p.x * q.y - p.y * q.x);
      cos += k * (p.x * q.x + p.y * q.y);
    }
    const theta = Math.atan2(sin, cos);
    for (const id of g) {
      const at = this.w.atoms.get(id)!;
      const p = add(cq, rotate(sub(pre.get(id)!, cp), theta));
      at.x = p.x;
      at.y = p.y;
    }
    this.rigid.push({ ids: g, theta });
  }

  /**
   * condensation g1.C2 g2.N : A loses its OH, B loses an H, A–B bond forms and the OH + H
   * leave together as a water molecule (net reaction, drawn without electron arrows).
   */
  condensation(a: string[]): void {
    const [ra, rb] = a;
    if (!ra || !rb) this.fail('축합은 이렇게 적어요: condensation g1.C2 g2.N  (OH를 내보내는 원자, H를 내보내는 원자)');
    const A = this.atom(ra);
    const B = this.atom(rb);
    if (component(this.w, A).includes(B)) this.fail('같은 분자 안의 두 원자는 축합으로 잇지 않아요.');
    const oh = this.groupOH(A);
    if (!oh) this.fail(`${ra}에 결합한 -OH가 없어요. 축합은 -OH와 결합한 원자를 먼저 적어요.`);
    const pocket = this.w.proteins.find((p) => p.holds?.wall === B && p.holds.axle === A);
    if (pocket) this.partIn(pocket.name);
    if (pocket && this.A.turns?.some((x) => x.name === pocket.name)) this.fail('주머니에 넣는 것(bind), 바퀴를 돌리는 것(cross), 잇는 것(condensation)은 단계를 나누어 적어 주세요.');
    if (this.weight && pocket && shut(pocket.turn ?? 0) < 0.9) {
      const more = Math.round((((120 - (pocket.turn ?? 0)) % 360) + 360) % 360 / NOTCH);
      this.warn(`아직 ${pocket.name}의 주머니가 눌리지 않았어요. H+가 ${more}개 더 지나가야 해요. 앞 단계에 cross ${more} H+ via ${pocket.name}를 적어 주세요.`);
    }
    if (this.weight && !pocket && dist(this.w.atoms.get(A)!, this.w.atoms.get(B)!) > 160 && !this.stepCmds.some((c) => c.op === 'approach')) this.warn(`${ra}와(과) ${rb}이(가) 멀리 떨어져 있어요. 앞 단계에서 approach ${rb} ${ra}로 가까이 두면 이어지는 모습이 잘 보여요.`);
    // Of B's hydrogens, the one nearest the -OH leaves with it.
    const selectedH = this.reference?.steps[this.A.index]?.shifts?.find((s) => s.src.kind === 'lp' && s.src.a === oh.id && s.dst.kind === 'bond')?.dst.b;
    const hb = (selectedH && this.w.atoms.get(selectedH)) || neighbors(this.w, B)
      .map((n) => this.w.atoms.get(n.id)!)
      .filter((h) => h.el === 'H')
      .sort((p, q) => dist(p, oh!) - dist(q, oh!))[0];
    if (!hb) this.fail(`${rb}에 결합한 H가 없어요.`);
    // Where each electron pair ends up: B's lone pair joins A, the A–OH pair stays on O, a lone
    // pair of that O takes the H, and the B–H pair stays on B.
    if (this.w.atoms.get(B)!.lp > 0 && oh.lp > 0) {
      this.A.shifts = [
        { src: { kind: 'lp', a: B }, dst: { kind: 'bond', a: B, b: A } },
        { src: { kind: 'bond', a: A, b: oh.id }, dst: { kind: 'atom', a: oh.id } },
        { src: { kind: 'lp', a: oh.id }, dst: { kind: 'bond', a: oh.id, b: hb.id } },
        { src: { kind: 'bond', a: B, b: hb.id }, dst: { kind: 'atom', a: B } },
      ];
    }
    for (const [x, y] of [
      [A, oh.id],
      [B, hb.id],
    ]) {
      this.w.bonds.delete(bondKey(x, y));
    }
    this.w.bonds.set(bondKey(A, B), { a: A, b: B, order: 1 });
    this.w.bonds.set(bondKey(oh.id, hb.id), { a: oh.id, b: hb.id, order: 1 });
    for (const id of [A, B, oh.id, hb.id]) this.touched.add(id);
    const water = component(this.w, oh.id);
    this.drift.push({ ids: water, from: lerpV(this.w.atoms.get(A)!, this.w.atoms.get(B)!, 0.5), ...(this.solo ? { far: 92 } : {}) });
    this.focus([A, B, ...water]);
    // The old bonds shrink and the new ones grow while the pieces move into place and the water leaves.
    this.A.phase = { ...CHANGE };
  }

  /** Whether the straight line from `from` to `to` is clear of the atoms `mol` for an O atom. */
  wayIn(from: Vec, to: Vec, mol: Atom[]): boolean {
    const d = sub(to, from);
    const l2 = d.x * d.x + d.y * d.y;
    return mol.every((x) => {
      const u = l2 ? clamp(((x.x - from.x) * d.x + (x.y - from.y) * d.y) / l2, 0, 1) : 0;
      return dist(x, add(from, scale(d, u))) >= element(x.el).r + element('O').r + 2;
    });
  }

  /**
   * The way of a water's O to the place `spot` beside the molecule `mol`: straight, or else round one corner. It stays in the
   * picture, on its side of a membrane and out of an enzyme. Null if there is no such way.
   * `cost`: how long the way is, and how close it passes by the molecule.
   */
  waysTo(spot: Vec, mol: Atom[]): (from: Vec) => { way: Vec[]; cost: number } | null {
    const clear = (p: Vec, q: Vec) => this.wayIn(p, q, mol) && (!this.stage.membrane || (this.sideOf(p) === this.sideOf(q) && this.pastEnzyme([p, q], p, 2)));
    // (Its H stand out from it: a way that leaves room for them is worth being longer, up to where it goes in.)
    const room = (p: Vec, q: Vec) => Math.min(18, ...Array.from({ length: 13 }, (_, i) => lerpV(p, q, i / 12)).filter((v) => dist(v, spot) > 46).flatMap((v) => mol.map((x) => dist(v, x) - element(x.el).r - element('O').r)));
    let corners: Vec[] | null = null;
    return (from) => {
      if (clear(from, spot)) return { way: [from, spot], cost: dist(from, spot) };
      if (!corners) {
        corners = [];
        for (let x = 40; x <= this.stage.width - 40; x += 20) for (let y = 40; y <= this.stage.height - 34; y += 20) if (clear({ x, y }, spot)) corners.push({ x, y });
      }
      let by: { q: Vec; l: number } | null = null;
      for (const { q, l } of corners.map((q) => ({ q, l: dist(from, q) + dist(q, spot) })).sort((p, q) => p.l - q.l)) {
        // (From the shortest on: once one is found that costs less than the next is long, none can be better.)
        if (by && by.l <= l) break;
        if (!clear(from, q)) continue;
        const cost = l + 8 * (18 - Math.min(room(from, q), room(q, spot)));
        if (!by || cost < by.l) by = { q, l: cost };
      }
      return by ? { way: [from, by.q, spot], cost: by.l + 40 } : null;
    };
  }

  /** (See `comeIn`.) How the O–H of a water that has come up to `spot` lies, the H of which B is to take. */
  offered(spot: Vec, A: string, B: string, oh: number): number {
    const [a, b] = [this.w.atoms.get(A)!, this.w.atoms.get(B)!];
    const toB = angleOf(sub(b, spot));
    // (A halogen has no H and no bond but this one: whatever comes in is not in its way, and the straight way is the shortest.)
    if (!this.solo || (neighbors(this.w, A).length < 4 && ['F', 'Cl', 'Br', 'I'].includes(b.el))) return toB;
    // (solo: not right at B, where it would lie over the pair that B takes it with, but beside that, with room for the
    // pair between the two; and it keeps that when the O has gone in to its bond.)
    const O = add(a, fromAngle(angleOf(sub(spot, a)), bondLength(a.el, 'O', 1))), far = dist(O, b);
    const room = element(b.el).r + element('H').r + 20;
    const off = Math.acos(clamp((far * far + oh * oh - room * room) / (2 * far * oh), -1, 1));
    const away = Math.sign(signedAng(angleOf(sub(a, O)), angleOf(sub(b, O)))) || 1;
    return angleOf(sub(b, O)) + away * Math.min(off, 1.2);
  }

  /**
   * Which H of a water B takes, and how far the water turns for it on its way to `spot` beside A. (solo: the other H then
   * lies clear of the molecule, and of the line on which the O goes in to A.)
   */
  takenBy(O: Atom, Hs: Atom[], spot: Vec, A: string, B: string): { h: Atom; rot: number } {
    const [a, b] = [this.w.atoms.get(A)!, this.w.atoms.get(B)!];
    const goal = add(a, fromAngle(angleOf(sub(spot, a)), bondLength(a.el, 'O', 1)));
    const mol = component(this.w, A).map((id) => this.w.atoms.get(id)!);
    const ways = [...Hs].sort((p, q) => dist(p, b) - dist(q, b)).map((h) => {
      const rot = signedAng(angleOf(sub(h, O)), this.offered(spot, A, B, dist(h, O)));
      let cost = Math.abs(rot) * 12;
      for (const x of Hs) if (x !== h) {
        const off = rotate(sub(x, O), rot);
        cost += 60 * Math.max(0, Math.cos(signedAng(angleOf(sub(a, goal)), angleOf(off))));
        for (const at of [spot, goal]) for (const y of mol) cost += 20 * Math.max(0, element('H').r + element(y.el).r + 2 - dist(add(at, off), y));
      }
      return { h, rot, cost };
    });
    return this.solo ? ways.reduce((p, q) => (q.cost < p.cost - 1e-6 ? q : p)) : ways[0];
  }

  /**
   * How a water comes to split the bond A–B where A has to make room for it (besideBond): on which side, by which way
   * (straight, or round one corner), with which H toward B, and how soon that has turned there. Each is tried out: the
   * molecule makes room as the water comes, and what is wanted is the shortest way on which none touches another, nor the
   * walls of an enzyme, nor what else is about.
   * `under`: only if it costs less than this. Null if there is none, or if A has nothing to make room with.
   */
  comeIn(water: string[], A: string, B: string, under = Infinity): { side: number; way: Vec[]; toB: string; turnBy: number; cost: number } | null {
    const STEPS = 24;
    const [a, b] = [A, B].map((id) => this.w.atoms.get(id)!);
    const mol = component(this.w, A).map((id) => this.w.atoms.get(id)!);
    const atoms = water.map((id) => this.w.atoms.get(id)!);
    const O = atoms.find((x) => x.el === 'O')!, Hs = atoms.filter((x) => x.el === 'H');
    const radii = mol.map((x) => element(x.el).r), [iA, iB] = [a, b].map((x) => mol.indexOf(x));
    const m = this.stage.membrane;
    const passes = (p: Vec, q: Vec) => !m || this.sideOf(p) === this.sideOf(q);
    const others = [...this.w.atoms.values()].filter((x) => !x.gone && x.el !== 'H' && !mol.includes(x) && !atoms.includes(x));
    // (The pocket is open below: a little way into it there is room.)
    const walls = this.w.proteins.filter((p) => m && p.kind === 'synthase').flatMap((p) => {
      const { box: { x, y, w, h }, wall } = pressOf(p.x, m!);
      return [[x, y, p.x + 26, y + h], [p.x + 26, y, wall, y + h - 24], [wall, y, x + w, y + h]];
    });
    let best: ReturnType<Ctx['comeIn']> = null;
    let least = under;
    for (const side of [1, -1]) {
      const { spot, moved } = this.besideBond(A, B, side);
      if (!moved.length) return null;
      if (dist(O, spot) >= least) continue;
      // Where each atom of the molecule is after each part of the way.
      const turned = new Map(moved.flatMap((m) => m.ids.map((id) => [id, m.angle] as const)));
      const there = Array.from({ length: STEPS }, (_, k) => mol.map((x) => (turned.has(x.id) ? add(a, rotate(sub(x, a), turned.get(x.id)! * madeRoom((k + 1) / STEPS))) : { x: x.x, y: x.y })));
      /** What an atom of the water with radius r costs at p after part k. (`own`: the one it is to be bonded to, which it may come as near to as `near`.) */
      const touch = (k: number, p: Vec, r: number, own: number, near: number): number => {
        let over = Math.max(0, p.y + r + 4 - this.stage.height, r + 4 - p.y), tight = 0;
        for (let i = 0; i < mol.length; i++) {
          const least = i === own ? (this.magnet ? Math.min(near, r + radii[i]) : near) : r + radii[i], dx = p.x - there[k][i].x, dy = p.y - there[k][i].y;
          if (dx * dx + dy * dy < (least - over) ** 2) over = Math.max(over, least - Math.sqrt(dx * dx + dy * dy));
          // (magnet: there has to be room for the pairs of the two as well.)
          if (this.magnet && i !== own && r > 11 && radii[i] > 11 && dx * dx + dy * dy < (least + 11) ** 2) tight += 0.5 * (least + 11 - Math.max(least, Math.sqrt(dx * dx + dy * dy))) ** 2;
        }
        for (const [x0, y0, x1, y1] of walls) over = Math.max(over, r - Math.hypot(p.x - clamp(p.x, x0, x1), p.y - clamp(p.y, y0, y1)));
        let past = tight;
        for (const x of others) {
          const dx = p.x - x.x, dy = p.y - x.y;
          if (dx * dx + dy * dy < (r + 20) ** 2) past += 20;
        }
        // (A touch may be worth a shorter way; to be seen lying over each other is not.)
        return past + (over * over) / 2 + (over > 4.5 ? 200 : 0);
      };
      const turns = Hs.flatMap((h) => {
        const rot = signedAng(angleOf(sub(h, O)), this.offered(spot, A, B, dist(h, O)));
        const near = dist(add(spot, rotate(sub(h, O), rot)), b) - 1;
        // (magnet: it is the pairs of the O that are drawn to A. Its other H, which is + as well, is not between the two.)
        const wrong = this.magnet && Hs.some((x) => x !== h && angDiff(angleOf(rotate(sub(x, O), rot)), angleOf(sub(a, spot))) < 1.2) ? 300 : 0;
        return [0.8, 0.5].map((turnBy) => ({ h, rot, near, turnBy, wrong, off: Array.from({ length: STEPS }, (_, k) => Hs.map((x) => rotate(sub(x, O), rot * smooth(Math.min(1, (k + 1) / STEPS / turnBy))))) }));
      });
      const ways: { way: Vec[]; l: number }[] = passes(O, spot) ? [{ way: [{ x: O.x, y: O.y }, spot], l: dist(O, spot) }] : [];
      for (let x = 40; x <= this.stage.width - 40; x += 30) for (let y = 40; y <= this.stage.height - 34; y += 30) {
        // (magnet: what is drawn does not first go away from what draws it.)
        const q = { x, y }, l = dist(O, q) + dist(q, spot) + 40 + (this.magnet && dist(O, q) + dist(q, spot) > 1.5 * dist(O, spot) ? 260 : 0);
        if (l < least && dist(O, q) > 30 && dist(q, spot) > 30) ways.push({ way: [{ x: O.x, y: O.y }, q, spot], l });
      }
      ways.sort((p, q) => p.l - q.l);
      for (const { way, l } of ways) {
        if (l >= least) break;
        const path = rounded(way, 2);
        const at: Vec[] = [];
        let alone = l;
        for (let k = STEPS - 1; k >= 0 && alone < least; k--) alone += touch(k, (at[k] = polyAt(path, (k + 1) / STEPS)), element('O').r, iA, 0);
        if (alone >= least || (way.length > 2 && !(passes(O, way[1]) && passes(way[1], spot)))) continue;
        for (const { h, rot, near, turnBy, wrong, off } of turns) {
          let cost = alone + Math.abs(rot) * 12 + wrong;
          for (let k = STEPS - 1; k >= 0 && cost < least; k--) Hs.forEach((x, i) => (cost += touch(k, add(at[k], off[k][i]), element('H').r, x === h ? iB : -1, near)));
          if (cost >= least) continue;
          least = cost;
          best = { side, way, toB: h.id, turnBy, cost };
        }
      }
    }
    return best;
  }

  /**
   * Where the O of a water comes to split the bond A–B: beside A, in the opening next to B. An atom that has four
   * bonds has no such opening: the three that stay go round it, in the order in which they stand, until the
   * five are evenly spaced. `mol`: the molecule as it then is; `moved`: what has to go round A for it.
   * `side`: on that side of the bond (1, −1), and not on the one that has more room.
   */
  besideBond(A: string, B: string, side?: number): { spot: Vec; mol: Atom[]; moved: { ids: string[]; angle: number }[] } {
    const Aat = this.w.atoms.get(A)!;
    const Bpos = this.w.atoms.get(B)!;
    const mol = component(this.w, A).map((id) => this.w.atoms.get(id)!);
    const reach = this.contact(Aat.el, 'O', element(Aat.el).r + element('O').r + 15);
    const score = (p: Vec, there: Atom[]) => Math.min(34, ...there.filter((o) => o.id !== A).map((o) => dist(o, p) - element(o.el).r)) - dist(p, Bpos) * 0.5;
    const nb = neighbors(this.w, A).map((n) => n.id);
    if (this.follow && nb.length === 4 && !METALS.has(Aat.el)) {
      const sides = nb.filter((x) => x !== B).map((root) => {
        const ids = [root];
        for (const x of ids) for (const n of neighbors(this.w, x)) if (n.id !== A && !ids.includes(n.id)) ids.push(n.id);
        return ids;
      });
      // (Only what is small goes round, as in `evenOut`.)
      if (!sides.some((ids) => ids.length > 3 || ids.includes(B) || ids.some((x) => this.A.tracks.has(x)))) {
        const b = angleOf(sub(Bpos, Aat));
        const ways = [1, -1].map((m) => {
          const round = (id: string) => ((angleOf(sub(this.w.atoms.get(id)!, Aat)) - b) * m + 4 * Math.PI) % (2 * Math.PI);
          const moved = sides.map((ids) => ({ ids, a: round(ids[0]) })).sort((p, q) => p.a - q.a)
            .map(({ ids, a }, i) => ({ ids, angle: m * ((i + 2) * FIFTH - a) }));
          const by = new Map(moved.flatMap((x) => x.ids.map((id) => [id, x.angle] as const)));
          const there = mol.map((o) => (by.has(o.id) ? { ...o, ...add(Aat, rotate(sub(o, Aat), by.get(o.id)!)) } : o));
          const spot = add(Aat, fromAngle(b + m * FIFTH, reach));
          return { spot, mol: there, moved, score: score(spot, there) };
        });
        const best = ways[0].score >= ways[1].score ? 0 : 1;
        return ways[side === undefined ? best : side > 0 ? 0 : 1];
      }
    }
    const angs = nb.map((id) => angleOf(sub(this.w.atoms.get(id)!, Aat))).sort((p, q) => p - q);
    let spot: Vec = add(Aat, scale(norm(sub(Aat, centroid(mol))), reach));
    let bestScore = -Infinity;
    angs.forEach((a0, i) => {
      const a1 = i + 1 < angs.length ? angs[i + 1] : angs[0] + 2 * Math.PI;
      const p = add(Aat, fromAngle((a0 + a1) / 2, reach));
      if (score(p, mol) > bestScore) {
        bestScore = score(p, mol);
        spot = p;
      }
    });
    return { spot, mol, moved: [] };
  }

  /**
   * The water that splits the bond A–B (CompileOptions.encounter): of the free water molecules the
   * one that has the shortest straight way to where it goes in beside A, and has to turn least.
   */
  waterAtHand(A: string, B: string): string[] | null {
    const Bpos = this.w.atoms.get(B)!;
    // (The same place as `hydrolysis` chooses.)
    const { spot, mol, moved } = this.besideBond(A, B);
    const wayFrom = this.waysTo(spot, mol);
    const attached = new Set([...[...this.w.attached.values()].flat(), ...this.seated()]);
    let best: string[] | null = null;
    let least = Infinity;
    const waters = allComponents(this.w).filter((c) => formulaOf(this.w, c) === 'H2O' && !c.some((x) => attached.has(x) || this.A.tracks.has(x)))
      .map((c) => ({ c, O: c.map((id) => this.w.atoms.get(id)!).find((x) => x.el === 'O')! })).sort((p, q) => dist(p.O, Bpos) - dist(q.O, Bpos));
    for (const { c, O } of waters) {
      const turn = Math.abs(this.takenBy(O, c.map((id) => this.w.atoms.get(id)!).filter((x) => x.el === 'H'), spot, A, B).rot);
      // (No way is shorter than the straight one: one that is too far off even so is not looked at.)
      if (!moved.length && dist(O, spot) + turn * 12 >= least) continue;
      const cost = moved.length ? this.comeIn(c, A, B, least)?.cost ?? Infinity : (wayFrom(O)?.cost ?? dist(O, spot) + 500) + turn * 12;
      if (cost < least) {
        least = cost;
        best = c;
      }
    }
    return best;
  }

  /** hydrolysis g1.C2~g2.N [with w] : a water molecule splits the bond: OH goes to the first atom, H to the second. */
  hydrolysis(a: string[]): void {
    const ref = a[0];
    if (!ref || !ref.includes('~')) this.fail('가수분해는 이렇게 적어요: hydrolysis g1.C2~g2.N  (with w 로 물 분자를 고를 수 있어요)');
    const [A, B] = ref.split('~').map((r) => this.atom(r));
    const cut = getBond(this.w, A, B);
    if (!cut) this.fail(`${ref}는 결합해 있지 않아요.`);
    if (cut!.order > 1) this.fail(`${ref}는 이중 결합이에요. 가수분해로 끊는 것은 단일 결합이에요.`);
    const withI = a.indexOf('with');
    let water: string[];
    const referenceShifts = this.reference?.steps[this.A.index]?.shifts;
    const selectedO = referenceShifts?.find((s) => s.dst.kind === 'bond' && s.dst.b === A && s.src.kind === 'lp')?.src.a;
    const atHand = withI < 0 && this.encounter ? this.waterAtHand(A, B) : null;
    if (withI >= 0 && a[withI + 1]) water = this.mol(a[withI + 1]);
    else if (atHand) water = atHand;
    else if (selectedO && this.w.atoms.has(selectedO)) water = component(this.w, selectedO);
    else {
      // The nearest free water molecule: one released earlier counts as much as background water.
      const mid = lerpV(this.w.atoms.get(A)!, this.w.atoms.get(B)!, 0.5);
      const attached = new Set([...this.w.attached.values()].flat());
      const pool = allComponents(this.w)
        .filter((c) => formulaOf(this.w, c) === 'H2O' && !c.some((x) => attached.has(x)))
        .sort((p, q) => dist(centerOf(this.w, p), mid) - dist(centerOf(this.w, q), mid));
      water = pool[0] ?? this.spawn('H2O', this.autoName('~H2O'), true, add(mid, { x: 0, y: -90 }));
    }
    if (formulaOf(this.w, water) !== 'H2O') this.fail('가수분해에 쓸 분자는 물(H2O)이어야 해요.');
    this.detach(water);
    const O = water.map((id) => this.w.atoms.get(id)!).find((x) => x.el === 'O')!;
    const Hs = water.map((id) => this.w.atoms.get(id)!).filter((x) => x.el === 'H');
    // The H nearer to B goes to B.
    const Bpos = this.w.atoms.get(B)!;
    Hs.sort((p, q) => dist(p, Bpos) - dist(q, Bpos));
    const selectedH = referenceShifts?.find((s) => s.src.kind === 'lp' && s.src.a === B && s.dst.kind === 'bond')?.dst.b;
    let hToB = Hs.find((h) => h.id === selectedH) ?? Hs[0];
    if (this.tight) {
      // The water comes right up first: its O beside A, in the opening next to B, with the H that
      // B will take turned towards B. Then its pairs only have a bond's length to reach.
      const Aat = this.w.atoms.get(A)!;
      const come = this.encounter ? this.comeIn(water, A, B) : null;
      const { spot, mol, moved } = this.besideBond(A, B, come?.side);
      const from = { x: O.x, y: O.y };
      if (moved.length) {
        // (Either H may be the one that B takes.)
        if (come) hToB = Hs.find((h) => h.id === come.toB)!;
        // They make room as the water comes near, and only then.
        const law = this.meeting(dist(from, spot), 0.36 * this.secs).come;
        for (const { ids, angle } of moved) for (const id of ids) {
          const at = this.w.atoms.get(id)!, off = sub(at, Aat);
          this.A.tracks.set(id, Array.from({ length: 121 }, (_, i) => {
            const f = clamp(law(i / 120), 0, 1);
            return { t: (i / 120) * 0.36, ...add(Aat, rotate(off, angle * madeRoom(f))) };
          }));
          Object.assign(at, add(Aat, rotate(off, angle)));
        }
        this.fifth.add(A);
      }
      if (this.solo && !come) hToB = this.takenBy(O, Hs, spot, A, B).h;
      const rot = signedAng(angleOf(sub(hToB, O)), this.offered(spot, A, B, dist(hToB, O)));
      const way = come?.way ?? (this.encounter ? this.waysTo(spot, mol)(from)?.way : null);
      if (come || way?.length === 3) {
        this.moveGroup(water, from, rounded(way!, 2), rot, 0, 0.36, come?.turnBy ?? 0.8, 'pull');
      } else if (this.encounter && this.wayIn(from, spot, mol)) {
        // Drawn straight in, turning as it comes: nothing goes round the molecule.
        const was = new Map(water.map((id) => [id, { x: this.w.atoms.get(id)!.x, y: this.w.atoms.get(id)!.y }]));
        const mid = centroid([...was.values()]);
        const weight = water.reduce((sum, id) => sum + (this.w.atoms.get(id)!.el === 'H' ? 0.15 : 1), 0);
        this.gather(water, (k) => new Map(water.map((id) => [id, add(from, rotate(sub(was.get(id)!, from), rot * k))])),
          add(spot, rotate(sub(mid, from), rot)), this.meeting(dist(from, spot), 0.36 * this.secs), weight, false, 0.36);
      } else {
        const around = centroid(mol);
        const clear = Math.max(...mol.map((x) => dist(x, around) + element(x.el).r)) + 34;
        const { path, turnBy } = routeIn(from, spot, norm(sub(spot, Aat)), around, clear);
        const route = this.plannedMotion ? this.clearRoute(water, from, spot, rot, 0, 0.36, { path, turnBy }, 'pull') : { path, turnBy };
        this.moveGroup(water, from, route.path, rot, 0, 0.36, route.turnBy, 'pull');
      }
    }
    // Where each electron pair ends up: a lone pair of the water's O joins A, the A–B pair stays
    // on B, a lone pair of B takes the H, and the O–H pair stays on O.
    if (O.lp > 0 && this.w.atoms.get(B)!.lp > 0) {
      this.A.shifts = [
        { src: { kind: 'lp', a: O.id }, dst: { kind: 'bond', a: O.id, b: A } },
        { src: { kind: 'bond', a: A, b: B }, dst: { kind: 'atom', a: B } },
        { src: { kind: 'lp', a: B }, dst: { kind: 'bond', a: B, b: hToB.id } },
        { src: { kind: 'bond', a: O.id, b: hToB.id }, dst: { kind: 'atom', a: O.id } },
      ];
    }
    this.w.bonds.delete(bondKey(A, B));
    this.w.bonds.delete(bondKey(O.id, hToB.id));
    this.w.bonds.set(bondKey(A, O.id), { a: A, b: O.id, order: 1 });
    this.w.bonds.set(bondKey(B, hToB.id), { a: B, b: hToB.id, order: 1 });
    // The water's atoms now belong to the named molecules: draw them as such.
    for (const at of [O, ...Hs]) {
      if (at.crowd) {
        at.crowd = false;
        at.num = ++this.w.counter;
      }
    }
    for (const id of [A, B, O.id, hToB.id]) this.touched.add(id);
    this.focus([A, B, O.id, ...Hs.map((h) => h.id)]);
    this.A.phase = this.tight ? { b0: 0.42, b1: 0.76, c0: 0.72, c1: 0.96 } : { ...CHANGE };
  }

  // ------------------------------------------------------------ ops: membrane

  needMembrane(op: string) {
    if (!this.stage.membrane) this.fail(`${op}는 membrane 무대에서 써요. stage membrane`);
    return this.stage.membrane;
  }

  /** protein k = channel K+ at 330 / protein p = pump at 680 */
  protein(cmd: Cmd): void {
    this.needMembrane('protein');
    const a = cmd.args;
    const [name, eq, kind] = a;
    if (eq !== '=' || !name || (kind !== 'channel' && kind !== 'pump' && kind !== 'synthase')) {
      this.fail('막 단백질은 이렇게 적어요: protein k = channel K+ at 330  /  protein p = pump at 680  /  protein a = synthase at 700');
    }
    const { asked: x, x: stands, x0, x1 } = this.standsAt(a);
    if (!Number.isFinite(x)) this.fail('단백질 위치는 x 좌표 숫자로 적어 주세요. 예: at 330');
    const carries =
      kind === 'synthase' ? 'H+' : kind === 'channel' ? (a[3] && a[3] !== 'at' ? normalizeFormula(a[3]) : undefined) : undefined;
    if (this.w.proteins.some((p) => p.name === name)) this.fail(`이름 '${name}'은(는) 이미 썼어요.`);
    if (kind === 'synthase' && this.weight) {
      if (x !== stands) this.warn(`ATP 합성 효소의 자리는 ${x0}~${x1}이에요. ${stands}에 놓았어요.`);
      if (pressOf(x, this.stage.membrane!).floor + 58 > this.stage.height) this.warn('이 무대에서는 ATP 합성 효소 아래가 좁아요. mito 무대에서 써 주세요. 예: stage mito');
    }
    this.w.proteins.push({ name, kind, x: stands, carries });
    if (kind === 'pump') this.setRelay(name);
  }

  /** Where along the membrane a protein stands (`a`: the words of its line), whatever its line asks for. */
  standsAt(a: string[]): { asked: number; x: number; x0: number; x1: number } {
    const at = a.indexOf('at'), asked = at >= 0 ? parseFloat(a[at + 1]) : 500;
    // (The head of a synthase reaches far to the right and down; to the left there has to be room for the H+ that come out.)
    const [x0, x1] = a[2] === 'synthase' && this.weight ? [200, this.stage.width - 410] : [60, this.stage.width - 60];
    return { asked, x: clamp(asked, x0, x1), x0, x1 };
  }

  /** CompileOptions.solo. A pump that the script has driven by electrons is an electron transport chain (relay.ts): it is made with an O below for each pair. */
  setRelay(name: string): void {
    if (!this.solo) return;
    const rounds = this.driven(name).map((c) => Math.ceil((parseInt(c.args[1], 10) || 0) / 2));
    const pairs = rounds.reduce((sum, n) => sum + n, 0);
    if (!pairs) return;
    const p = this.w.proteins.find((x) => x.name === name)!, m = this.stage.membrane!;
    // How many O there is room for on either side of it.
    const others = this.script.header.filter((c) => c.op === 'protein' && c.args[0] !== name).map((c) => ({ kind: c.args[2], x: this.standsAt(c.args).x, wide: this.driven(c.args[0]).length ? 84 : 60, made: this.w.proteins.find((o) => o.name === c.args[0])?.relay })).filter((o) => Number.isFinite(o.x));
    const room = (side: 1 | -1) => {
      const walls = others.filter((o) => (o.x - p.x) * side > 0).map((o) => (o.kind === 'synthase' ? (side > 0 ? pressOf(o.x, m).box.x : pressOf(o.x, m).box.x + pressOf(o.x, m).box.w)
        // (Another chain may have its O on this side of it.)
        : o.made?.side === -side ? wireOf(o.x, -side as 1 | -1) - side * (SEAT * (o.made.seats.length - 1) + 60) : o.x - side * o.wide));
      const wall = side > 0 ? Math.min(this.stage.width - 20, ...walls) : Math.max(20, ...walls);
      return 1 + Math.floor(((wall - wireOf(p.x, side)) * side - 52) / SEAT);
    };
    const side = room(1) >= Math.min(pairs, room(-1)) ? 1 : -1;
    // (An O for each pair, or it would have to take in more than it has places for. No room: drawn as a pump that electrons run through.)
    if (room(side) < pairs) {
      const wheel = others.find((o) => o.kind === 'synthase' && o.x > p.x), need = p.x + 190 + SEAT * (pairs - 1);
      this.warn(`${name} 옆이 좁아서 전자를 끌어당기는 산소 ${pairs}개를 놓지 못했어요. 전자가 산소로 가는 모습 없이 그려요. ${wheel && need <= 590 ? `ATP 합성 효소를 ${need}보다 오른쪽에 놓거나, pump 줄의 이온 수를 줄여 주세요.` : 'pump 줄의 이온 수를 줄이거나 옆의 단백질을 더 멀리 놓아 주세요.'}`);
      return;
    }
    // (A molecule may have the same name: its atoms are the ones that name then stands for.)
    const own = [...this.script.header, ...this.script.steps.flatMap((s) => s.cmds)].some((c) => (c.op === 'mol' || c.op === 'place') && c.args[0] === name) ? `${name}:` : name;
    const seats = Array.from({ length: pairs }, (_, i) => {
      const id = `${own}.O${i + 1}`;
      this.w.atoms.set(id, { id, el: 'O', ...seatAt(p.x, side, m, i), lp: 3, rad: 0, skip: 1, face: -Math.PI / 2, owner: own, label: `O${i + 1}`, num: ++this.w.counter, crowd: false });
      return id;
    });
    p.relay = { side, seats };
  }

  /** The commands of the script, from the step `from` on, that have electrons drive the pump `name`. */
  driven(name: string, from = 0): Cmd[] {
    return this.script.steps.slice(from).flatMap((s) => s.cmds).filter((c) => c.op === 'pump' && c.args[0] === name && c.args.includes('by'));
  }

  /** The O atoms that a protein holds, and what has joined them. */
  seated(): Set<string> {
    return new Set(this.w.proteins.flatMap((p) => p.relay?.seats ?? []).flatMap((id) => (this.w.atoms.has(id) ? component(this.w, id) : [])));
  }

  /** The electrons or bonds of the atom `id` change at the time `t` of this step, not over the whole of it. Called before they are changed. */
  changesAt(t: number, id: string, bond?: string): void {
    const { lp, rad, skip } = this.w.atoms.get(id)!;
    this.turnsInto.push({ t, id, was: { lp, rad, skip }, bond });
  }
  setStages(before: World): void {
    if (!this.turnsInto.length) return;
    // (Another reaction in the same step has an instant and a pace of its own: the two cannot be shown at once.)
    const [own, tied] = [new Set(this.turnsInto.map((x) => x.id)), new Set(this.turnsInto.map((x) => x.bond))];
    const other = [...this.A.after.atoms.values()].some((a) => { const was = before.atoms.get(a.id); return was && !own.has(a.id) && (was.lp !== a.lp || was.rad !== a.rad); })
      || [...this.A.after.bonds].some(([k, b]) => !tied.has(k) && before.atoms.has(b.a) && before.atoms.has(b.b) && before.bonds.get(k)?.order !== b.order)
      || [...before.bonds.keys()].some((k) => !this.A.after.bonds.has(k));
    if (other) this.errors.push({ line: this.stepCmds.find((c) => c.op === 'pump' || c.op === 'cross')?.line ?? this.line, message: '전자가 산소로 가거나 막을 지나온 H+가 물이 되는 단계에는 다른 반응을 함께 적을 수 없어요. 단계를 나누어 적어 주세요.' });
    const list = this.turnsInto.map((x, i) => ({ x, i })).sort((p, q) => p.x.t - q.x.t || p.i - q.i).map(({ x }) => x);
    const stages: { from: number; world: World }[] = [];
    let w = this.A.after;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!stages.length || stages[0].from > list[i].t + 1e-9) stages.unshift({ from: list[i].t, world: w });
      w = cloneWorld(w);
      Object.assign(w.atoms.get(list[i].id)!, { skip: undefined }, list[i].was);
      if (list[i].bond) w.bonds.delete(list[i].bond!);
    }
    this.A.stages = [{ from: 0, world: before }, ...stages];
  }

  proteinNamed(name: string) {
    const p = this.w.proteins.find((x) => x.name === name);
    if (!p) this.fail(`'${name}'이라는 막 단백질이 없어요. protein ${name} = channel ... 으로 먼저 넣어 주세요.`);
    return p;
  }

  sideOf(p: Vec): 'outside' | 'inside' {
    const m = this.stage.membrane!;
    return p.y < (m.y0 + m.y1) / 2 ? 'outside' : 'inside';
  }

  /** Path through the membrane at x, from one side to a free spot on the other. */
  crossPath(start: Vec, x: number, to: 'outside' | 'inside', spread = 150): Vec[] {
    const m = this.stage.membrane!;
    const down = to === 'inside';
    const near = down ? m.y0 - 26 : m.y1 + 26;
    const far = down ? m.y1 + 26 : m.y0 - 26;
    const region = this.region(down ? m.inside : m.outside);
    let goal = this.freePoint(region, 36, 50) ?? randomInRegion(region, this.rng);
    goal = { x: clamp(x + this.rng.range(-spread, spread), region.x + 40, region.x + region.w - 40), y: goal.y };
    if (this.weight) {
      // Beyond the mouth, not back against the membrane, and clear of what else is dissolved there.
      const there = [...this.w.atoms.values()].filter((a) => !a.gone && (!a.crowd || this.A.tracks.has(a.id)));
      let best = -Infinity;
      for (let i = 0; i < 30; i++) {
        const p = { x: clamp(x + this.rng.range(-spread, spread), region.x + 46, region.x + region.w - 46), y: this.rng.range(region.y + 46, region.y + region.h - 46) };
        const room = Math.min(90, ...there.map((a) => dist(a, p) - element(a.el).r)) + Math.min(70, Math.abs(p.y - (down ? m.y1 : m.y0))) * 0.5;
        if (room > best && !this.inEnzyme(p, 24)) [best, goal] = [room, p];
      }
    }
    return [start, { x, y: near }, { x, y: (m.y0 + m.y1) / 2 }, { x, y: far }, goal];
  }

  /** Molecules of a formula (or a name) on one side, nearest to x first. */
  onSide(ref: string, side: 'outside' | 'inside' | null, x: number): string[][] {
    if (this.w.names.has(ref)) return [this.mol(ref)];
    const f = normalizeFormula(ref);
    const crowdOk = f === 'H2O';
    const seated = this.seated();
    const comps = allComponents(this.w).filter((c) => {
      const at = this.w.atoms.get(c[0])!;
      if ((at.crowd && !crowdOk) || seated.has(c[0])) return false;
      if (!sameFormula(this.w, c, f)) return false;
      return side === null || this.sideOf(centerOf(this.w, c)) === side;
    });
    comps.sort((p, q) => Math.abs(centerOf(this.w, p).x - x) - Math.abs(centerOf(this.w, q).x - x));
    return comps;
  }

  /** cross K+ via k : one particle passes through a channel to the other side (by default from the crowded side). */
  cross(a: string[]): void {
    this.needMembrane('cross');
    // cross 3 H+ via a : the same crossing several times, one after another.
    if (/^\d+$/.test(a[0] ?? '')) {
      const n = clamp(parseInt(a[0], 10), 1, MOST);
      if (parseInt(a[0], 10) > MOST) this.warn(`cross는 한 단계에 ${MOST}개까지 그려요. 나머지는 다음 단계에 적어 주세요.`);
      if (this.throughWheel(a.slice(1), n)) return;
      // (Which ones go is settled before the first of them has gone: none comes back in the same step.)
      const ref = a[1] ?? '', viaI = a.indexOf('via');
      let all: string[][] | null = null;
      if (n > 1 && ref && !this.w.names.has(ref)) {
        const [outN, inN] = (['outside', 'inside'] as const).map((s) => this.onSide(ref, s, 0).length);
        all = this.onSide(ref, outN >= inN ? 'outside' : 'inside', viaI >= 0 ? this.proteinNamed(a[viaI + 1]).x : 500);
        if (all.length && all.length < n) this.fail(`${ref}이(가) 많은 쪽에도 ${all.length}개뿐이에요. ${n}개가 필요해요.`);
      }
      for (let i = 0; i < n; i++) this.crossOne(a.slice(1), i, n, all?.[i]);
      return;
    }
    if (!this.throughWheel(a, 1)) this.crossOne(a, 0, 1);
  }

  crossOne(a: string[], i: number, n: number, chosen?: string[]): void {
    const ref = a[0];
    if (!ref) this.fail('막 통과는 이렇게 적어요: cross K+ via k  (통로 없이 지나가는 작은 분자는 cross O2)');
    const viaI = a.indexOf('via');
    const ch = viaI >= 0 ? this.proteinNamed(a[viaI + 1]) : null;
    let comp: string[];
    if (this.w.names.has(ref)) comp = this.mol(ref);
    else if (chosen) comp = chosen;
    else {
      const outN = this.onSide(ref, 'outside', 0).length;
      const inN = this.onSide(ref, 'inside', 0).length;
      const from = outN >= inN ? 'outside' : 'inside';
      const list = this.onSide(ref, from, ch?.x ?? 500);
      if (!list.length) this.fail(`${ref}이(가) 막 양쪽 어디에도 없어요.`);
      comp = list[0];
    }
    if (ch?.carries && formulaOf(this.w, comp) !== ch.carries) {
      this.warn(`통로 ${ch.name}은(는) ${ch.carries}용인데 ${formulaOf(this.w, comp)}이(가) 지나가게 적혔어요.`);
    }
    const c = centerOf(this.w, comp);
    const to = this.sideOf(c) === 'outside' ? 'inside' : 'outside';
    this.detach(comp); // the water shell stays at the mouth
    const path = this.crossPath(c, ch ? ch.x : c.x, to);
    const t0 = n > 1 ? (i / n) * 0.55 : 0;
    if (this.weight) {
      const enter = n > 1 ? lerp(0.32, 0.72, i / (n - 1)) : 0.56;
      const row = this.chargeAcross(comp, path[3].x, to, enter + 0.03);
      path[4] = row ?? path[4];
      this.passThrough(comp, path, !!ch, enter, Math.min(1, enter + (n > 1 ? 0.34 : 0.44)), !!row);
    }
    else this.moveGroup(comp, c, path, 0, t0, n > 1 ? t0 + 0.45 : 1);
    this.A.trails.push(anchorOf(this.w, comp));
    this.focusMol(comp);
  }

  /**
   * CompileOptions.weight: a particle goes through the membrane. It wanders, knocked about, until it is near
   * the mouth of a channel; that catches it, and it is through at once and stopped by the water beyond.
   * One that needs no channel is knocked through the membrane as it is through the water.
   */
  passThrough(comp: string[], path: Vec[], channel: boolean, enter: number, t1: number, row = false): void {
    const [from, near, , , goal] = path;
    if (!channel) {
      this.jostle(comp, path, 0, t1, null, 0, 0.7);
      return;
    }
    if (this.magnet) {
      const on = row ? this.landing(path[3], goal) : [path[3], goal];
      this.through(comp, from, near, [near, path[2], ...on], enter, t1, 0, undefined, row);
      return;
    }
    this.toMouth(comp, from, near, near, enter - 0.55 / this.secs, enter);
    this.moveGroup(comp, near, [near, path[2], ...(row ? this.landing(path[3], goal) : [path[3], goal])], 0, enter, t1, 1, 'push');
  }

  /**
   * CompileOptions.magnet: from the open water into the mouth of a way (there at the moment `enter`) and along `on` out of it, in one go:
   * drawn in faster and faster, through, and slowed by the water beyond.
   */
  through(comp: string[], from: Vec, mouth: Vec, on: Vec[], enter: number, t1: number, turn = 0, wait?: Vec, drawn = false): void {
    const by = wait ?? this.before(from, mouth), way = dist(by, mouth), own = clamp(way / 105, 0.5, 0.9);
    const secs = by === from ? Math.min(own, enter * this.secs - 0.02) : own, start = enter - secs / this.secs;
    const law = passing({ way, secs }, { way: polyLength(smoothWay([by, ...on])) - way, secs: (t1 - enter) * this.secs }, drawn);
    const then: Onward = { path: [by, ...on], from: start, to: t1, law, turn };
    // (A water goes through a channel lengthways: its O before or behind the rest, not at the side in the wall.)
    const O = comp.length > 1 ? comp.find((id) => this.w.atoms.get(id)!.el === 'O') : undefined;
    if (O && formulaOf(this.w, comp) === 'H2O') {
      const long = polyLength(smoothWay(then.path)), now = angleOf(sub(this.w.atoms.get(O)!, centerOf(this.w, comp))), down = on[1].y > mouth.y ? Math.PI / 2 : -Math.PI / 2;
      const by = [0, Math.PI].map((x) => signedAng(now, down + x)).sort((p, q) => Math.abs(p) - Math.abs(q))[0];
      then.aim = { by, in: (way - 22) / long, out: Math.min(0.95, (way + dist(mouth, on[1]) + dist(on[1], on[2] ?? on[1])) / long) };
    }
    if (by !== from) this.jostle(comp, this.around(from, by), 0, Math.min(enter, start + 0.3 / this.secs), this.sideOf(from) === 'outside' ? this.region(this.stage.membrane!.outside) : this.region(this.stage.membrane!.inside), 0, 1, then);
    else {
      this.tumble(comp, from, this.onward(then), start, t1);
    }
  }

  /** Where what comes to a mouth from afar is before that draws it in: in the open water, not along the membrane, where others lie. */
  before(from: Vec, mouth: Vec, fan?: { x: number; far: number }): Vec {
    const far = dist(from, mouth), up = this.sideOf(from) === 'outside' ? -1 : 1, dir = norm(sub(from, mouth));
    const region = this.region(up < 0 ? this.stage.membrane!.outside : this.stage.membrane!.inside);
    return far <= 90 ? from : fan ? { x: mouth.x + fan.x, y: clamp(mouth.y + up * fan.far, region.y + 20, region.y + region.h - 20) }
      : add(mouth, scale(Math.abs(dir.x) > 0.7 ? { x: Math.sign(dir.x) * 0.7, y: up * 0.714 } : dir, 52));
  }

  /** CompileOptions.weight: from the start of the step it wanders toward `mouth`; once near, from `caught` on, it is drawn to `site`, and is there by `t1`. */
  toMouth(comp: string[], from: Vec, mouth: Vec, site: Vec, caught: number, t1: number, fan?: { x: number; far: number }): void {
    const far = dist(from, mouth);
    if (this.magnet) {
      // Drawn from where it is while it still goes on from the last knock; the further off, the sooner.
      const near = this.before(from, mouth, fan), path = [near, ...(dist(mouth, site) > 1 ? [mouth, site] : [site])], way = polyLength(path);
      const secs = clamp(way / 125, 0.5, Math.max(0.5, Math.min(1.25, 0.72 * t1 * this.secs))), start = Math.max(0, t1 - secs / this.secs);
      const { come } = this.meeting(way, (t1 - start) * this.secs), then = { path, from: start, to: t1, law: (s: number) => way * come(s / Math.max(1e-6, (t1 - start) * this.secs)) };
      this.firstHit = Math.min(this.firstHit, lerp(start, t1, PULL_MEET));
      if (near !== from) this.jostle(comp, this.around(from, near), 0, Math.min(t1, start + 0.3 / this.secs), this.region(this.sideOf(from) === 'outside' ? this.stage.membrane!.outside : this.stage.membrane!.inside), 0, 1, then);
      else this.tumble(comp, from, this.onward(then), start, t1);
      return;
    }
    // (From the open water, not along the membrane, where others lie.)
    const up = this.sideOf(from) === 'outside' ? -1 : 1, dir = norm(sub(from, mouth));
    const region = this.region(up < 0 ? this.stage.membrane!.outside : this.stage.membrane!.inside);
    // (`fan`: several that come together stand side by side before it, those that go later further off.)
    const by = far > 90 && fan ? { x: mouth.x + fan.x, y: clamp(mouth.y + up * fan.far, region.y + 20, region.y + region.h - 20) }
      : far > 90 ? add(mouth, scale(Math.abs(dir.x) > 0.7 ? { x: Math.sign(dir.x) * 0.7, y: up * 0.714 } : dir, 52)) : from;
    if (far > 90) this.jostle(comp, this.around(from, by), 0, caught, region);
    this.moveGroup(comp, by, dist(mouth, site) > 1 ? [by, mouth, site] : [by, site], 0, caught, t1, 1, 'pull');
  }

  /** Does this path stay out of the head of an ATP synthase? (What lies at its edge, at `from`, may leave it.) */
  pastEnzyme(path: Vec[], from: Vec, room = 12): boolean {
    return path.slice(1).every((q, i) => Array.from({ length: 21 }, (_, k) => lerpV(path[i], q, k / 20)).every((x) => !this.inEnzyme(x, room) || dist(x, from) < 30));
  }

  /** The way from one place to another, round the head of an ATP synthase if that is between them. */
  around(from: Vec, to: Vec): Vec[] {
    const m = this.stage.membrane;
    const clear = (path: Vec[]) => this.pastEnzyme(path, from);
    if (!m || clear([from, to])) return [from, to];
    for (const p of this.w.proteins) {
      if (p.kind !== 'synthase') continue;
      const b = pressOf(p.x, m).box;
      const [left, right] = [{ x: b.x - 24, y: b.y + b.h + 24 }, { x: b.x + b.w + 24, y: b.y + b.h + 24 }];
      const way = [[from, left, to], [from, right, to], [from, right, left, to], [from, left, right, to]].filter(clear).sort((x, y) => polyLength(x) - polyLength(y))[0];
      if (way) return way;
    }
    return [from, to];
  }

  /** pump p 3 Na+ out 2 K+ in : active transport through a pump, one group after the other. */
  pump(a: string[]): void {
    this.needMembrane('pump');
    const p = this.proteinNamed(a[0]);
    if (p.kind !== 'pump') this.fail(`${p.name}은(는) 펌프가 아니라 통로예요.`);
    const by = a.indexOf('by');
    const byElectrons = by >= 0;
    if (byElectrons && a[by + 1] !== 'e-') this.fail('펌프를 움직이는 전자는 이렇게 적어요: pump e 6 H+ out by e-');
    if (byElectrons && a.length > by + 2) this.fail('by e- 뒤에는 아무것도 적지 않아요. 다른 이온은 다음 단계에 적어 주세요. 예: pump e 6 H+ out by e-');
    if (byElectrons) a = a.slice(0, by);
    const groups: { n: number; f: string; dir: 'out' | 'in' }[] = [];
    for (let i = 1; i < a.length; i += 3) {
      const n = parseInt(a[i], 10);
      const f = a[i + 1];
      const dir = a[i + 2];
      if (!(n > 0) || !f || (dir !== 'out' && dir !== 'in')) this.fail('펌프는 이렇게 적어요: pump p 3 Na+ out 2 K+ in');
      groups.push({ n, f, dir });
    }
    if (!groups.length) this.fail('펌프는 이렇게 적어요: pump p 3 Na+ out 2 K+ in');
    if (byElectrons) {
      if (groups.length !== 1 || groups[0].dir !== 'out' || !(formulaCharge(groups[0].f) > 0)) this.fail('전자가 끌고 가는 것은 안에서 밖으로 나가는 양이온이에요. 예: pump e 6 H+ out by e-');
      if (p.relay) return this.relayed(p, p.relay, groups[0]);
      if (this.weight) return this.carriedOut(p, groups[0]);
    }
    groups.forEach((g, gi) => {
      const from = g.dir === 'out' ? 'inside' : 'outside';
      const list = this.onSide(g.f, from, p.x);
      if (list.length < g.n) this.fail(`${from === 'inside' ? '안쪽' : '바깥'}에 ${g.f}이(가) ${list.length}개뿐이에요. ${g.n}개가 필요해요.`);
      const span = 1 / groups.length;
      const t0 = gi * span * 0.9;
      const t1 = Math.min(1, t0 + span * 1.1);
      // (Weight: when the pump turns over for this group.)
      const turn = groups.length > 1 ? lerp(0.38, 0.76, gi / (groups.length - 1)) : 0.48;
      const comps = list.slice(0, g.n), to = g.dir === 'out' ? 'outside' : 'inside';
      if (this.weight) {
        // They are caught at their places in the pump, one after another. When all are there it turns over,
        // and in one instant they are all on the other side.
        const m = this.stage.membrane!;
        const down = g.dir === 'in' ? 1 : -1;
        // (Each takes the place on its own side.)
        comps.sort((q, s) => centerOf(this.w, q).x - centerOf(this.w, s).x);
        const starts = comps.map((comp) => centerOf(this.w, comp));
        const size = comps.map((comp, k) => Math.max(...comp.map((id) => dist(this.w.atoms.get(id)!, starts[k]) + element(this.w.atoms.get(id)!.el).r)));
        const sites = comps.map((_, k) => ({ x: p.x + (k - (g.n - 1) / 2) * Math.min(2 * size[k] + 4, (86 - 2 * size[k]) / Math.max(1, g.n - 1)), y: (down > 0 ? m.y0 : m.y1) + down * (k % 2 ? 16 : 2) }));
        comps.forEach((comp) => this.detach(comp));
        const row = this.dealt(comps, sites.map((s) => s.x), comps.map((comp, k) => this.chargeAcross(comp, sites[k].x, to, turn + 0.02)));
        const goals: Vec[] = [];
        comps.forEach((comp, k) => {
          const [c, site, r] = [starts[k], sites[k], size[k]];
          let goal = row[k] ?? this.crossPath(c, site.x, to, 130)[4];
          if (!row[k]) for (let i = 0; i < 12 && goals.some((q) => dist(q, goal) < 2 * r + 22); i++) goal = this.crossPath(c, site.x, to, 130 + 12 * i)[4];
          goals.push(goal);
          const there = turn - (0.2 + 0.24 * (g.n - 1 - k)) / this.secs;
          this.toMouth(comp, c, { x: site.x, y: down > 0 ? m.y0 - 26 : m.y1 + 26 }, site, there - 0.5 / this.secs, there, { x: (k - (g.n - 1) / 2) * 44, far: gi ? 108 : 52 });
          const out = { x: site.x, y: down > 0 ? m.y1 + 26 : m.y0 - 26 };
          this.moveGroup(comp, site, [site, ...(row[k] ? this.landing(out, goal) : [out, goal])], 0, turn, Math.min(1, turn + 0.4), 1, 'push');
          this.focusMol(comp);
        });
        return;
      }
      comps.forEach((comp, k) => {
        const c = centerOf(this.w, comp);
        this.detach(comp);
        const path = this.crossPath(c, p.x + (k - (g.n - 1) / 2) * 12, g.dir === 'out' ? 'outside' : 'inside', 130);
        this.moveGroup(comp, c, path, 0, t0, t1);
        this.focusMol(comp);
      });
    });
  }

  /**
   * CompileOptions.weight. What a charged particle does to the membrane it goes through (World.left), and where it ends up.
   * The side it has left is short of its charge: a mark of the opposite charge stays there, held at the membrane by what
   * is beyond it. If on the side it comes to a mark that draws it lies open, it lies down beside that one instead.
   * One that lay beside a mark and goes leaves that mark open again. A mark of its own charge on the side it leaves is
   * what it was the other half of, and goes with it.
   * `over`: when it goes through, at `x`; what it leaves is made there and then, and is drawn to its place from there.
   * `only` −1: to the left of `x` only (what comes out under an ATP synthase, whose head takes up the right).
   * Null: it has no charge, or there is no room.
   */
  chargeAcross(comp: string[], x: number, to: 'outside' | 'inside', over: number, only: 0 | -1 = 0): Vec | null {
    const q = componentCharge(this.w, comp);
    if (!this.weight || !q) return null;
    const m = this.stage.membrane!;
    const r = Math.max(...comp.map((id) => element(this.w.atoms.get(id)!.el).r));
    const [near, off, face] = to === 'inside' ? [m.y1, 1, m.y0] : [m.y0, -1, m.y1];
    const ROW = 58;
    const left = (this.w.left ??= []);
    const news = (this.A.left ??= []);
    const plus = q < 0;
    const beyond = (l: { y: number }) => (l.y - near) * off > 0;
    const row = (l: { y: number }) => Math.round((Math.abs(l.y - (beyond(l) ? near : face)) - 17) / ROW);
    const nearest = (list: LeftBehind[]) => list.filter((l) => !only || l.x < x).sort((p, s) => Math.abs(p.x - x) - Math.abs(s.x - x))[0];
    // (Not over one that rests there already, nor past the head of an ATP synthase or in the way of what comes round it.)
    const rests = [...this.w.atoms.values()].filter((a) => !a.gone && !a.crowd && !comp.includes(a.id));
    const wide = { channel: 36, pump: 52, synthase: WHEEL + 13 }, half = (p: World['proteins'][number]) => (p.relay ? 72 : wide[p.kind]);
    const place = (at: number, k: number): Vec => ({ x: at, y: near + off * (14 + r + ROW * k) });
    const open = (at: number, k: number) => at > 40 && at < this.stage.width - 40 && (!only || at < x) &&
      this.w.proteins.every((p) => (k > 0 && p.kind !== 'synthase' && !p.relay) || Math.abs(p.x - at) > half(p) + 14) &&
      this.w.proteins.every((p) => p.kind !== 'synthase' || Math.abs(p.x - x) < 40 || (p.x - x) * (p.x - at) > 0) &&
      !this.inEnzyme(place(at, k), 50) && rests.every((a) => dist(a, place(at, k)) > element(a.el).r + r + 6);
    const search = (from: number, first: number, good: (at: number, k: number) => boolean): { at: number; k: number } | null => {
      for (let k = 0; k < 3; k++) for (let d = first; d < this.stage.width; d += 3) for (const at of [from + d, from - d]) if (good(at, k)) return { at, k };
      return null;
    };
    const mine = left.filter((l) => l.with && comp.includes(l.with));
    for (const l of mine) l.with = undefined;
    let goal: Vec | null = null;
    for (let i = 0; i < Math.abs(q); i++) {
      const was = mine.shift();
      const drawing = left.filter((l) => beyond(l) && !l.with && !!l.plus === plus);
      const draws = nearest(drawing) ?? drawing[0];
      if (draws) {
        draws.with = comp[0];
        // (One that it cannot get to makes up for it from where it is.)
        if (!only || draws.x < x) {
          this.goesTo.set(comp[0], draws);
          goal ??= { x: draws.x, y: draws.y + off * (20 + r) };
        }
        // (The one that had left that mark has now lost its other half, and has the one that this leaves open.)
        if (was && draws.by && this.w.atoms.has(draws.by) && !left.some((l) => l.with === draws.by)) was.with = draws.by;
        continue;
      }
      if (was) {
        was.by = comp[0];
        const at = search(was.x, 0, open);
        if (at) goal ??= place(at.at, at.k);
        continue;
      }
      const half = nearest(left.filter((l) => !beyond(l) && !l.with && !!l.plus !== plus));
      if (half) {
        left.splice(left.indexOf(half), 1);
        const same = news.find((n) => n.id === half.id);
        if (same) same.to = Math.max(same.from, over);
        else {
          const a = Math.max(0, over - 0.7 / this.secs), come = this.meeting(Math.abs(half.x - x), over - a > 0 ? (over - a) * this.secs : 0.7).come, end = { x, y: half.y };
          news.push({ id: half.id, plus: half.plus, from: 0, to: over, keys: [{ t: 0, x: half.x, y: half.y }, ...Array.from({ length: 41 }, (_, k) => ({ t: a + ((over - a) * k) / 40, ...lerpV(half, end, come(k / 40)) }))] });
        }
        const other = half.by && !left.some((l) => l.with === half.by) ? this.w.atoms.get(half.by) : undefined;
        if (other) goal ??= { x: other.x, y: other.y + off * (element(other.el).r + r + 8) };
        continue;
      }
      const slot = search(x, 30, (at, k) => open(at, k) && !this.inEnzyme({ x: at, y: face - off * (41 + ROW * k) }, 50) &&
        left.every((l) => Math.abs(l.x - at) > Math.max(26, 2 * r + 2) || row(l) !== k));
      if (!slot) continue;
      const id = `left${1 + Math.max(0, ...[...left, ...news].map((l) => parseInt(l.id.slice(4), 10)))}`;
      const [mouth, at] = [{ x, y: face - off * 17 }, { x: slot.at, y: face - off * (17 + ROW * slot.k) }];
      left.push({ id, ...at, by: comp[0], ...(plus ? { plus } : {}) });
      const end = Math.min(1, over + 0.75 / this.secs), come = this.meeting(dist(mouth, at), (end - over) * this.secs).come;
      news.push({ id, plus: plus || undefined, from: over, keys: [{ t: 0, ...mouth }, ...Array.from({ length: 61 }, (_, k) => ({ t: over + ((end - over) * k) / 60, ...lerpV(mouth, at, come(k / 60)) })), ...(end < 1 ? [{ t: 1, ...at }] : [])] });
      goal ??= place(slot.at, slot.k);
    }
    return goal;
  }

  /** The charge that has drawn what has come through (an atom of it). */
  goesTo = new Map<string, LeftBehind>();

  /** The last of the way to a place along the membrane (chargeAcross): over those that lie there already, and down to it from the open water. */
  landing(from: Vec, goal: Vec): Vec[] {
    if (Math.abs(goal.x - from.x) < 44) return [from, goal];
    const m = this.stage.membrane!, side = this.region(goal.y < m.y0 ? m.outside : m.inside);
    if (this.magnet) {
      // (Only as far out as those that lie on the way make it go.)
      const off = goal.y < m.y0 ? -1 : 1, rests = [...this.w.atoms.values()].filter((a) => !a.gone && !a.crowd && dist(a, goal) > 8 && dist(a, from) > 8);
      for (const h of [10, 22, 34]) {
        const high = clamp((off < 0 ? Math.min(from.y, goal.y) : Math.max(from.y, goal.y)) + off * h, side.y + 20, side.y + side.h - 20);
        const way = [from, { x: lerp(from.x, goal.x, 0.3), y: high }, { x: lerp(from.x, goal.x, 0.8), y: high }, goal];
        if (Array.from({ length: 25 }, (_, i) => polyAt(way, i / 24)).every((q) => rests.every((a) => dist(a, q) > element(a.el).r + 19))) return way;
      }
    }
    const y = clamp(goal.y + (goal.y < m.y0 ? -48 : 48), side.y + 20, side.y + side.h - 20);
    return rounded([from, { x: lerp(from.x, goal.x, 0.22), y }, { x: goal.x, y }, goal], 1);
  }

  /** The way of a molecule out of the pocket of an ATP synthase that has opened. */
  outOf(p: { x: number }, one: string[]): Vec[] {
    const c = centerOf(this.w, one), m = this.stage.membrane!, { floor } = pressOf(p.x, m), inside = this.region(m.inside);
    return [c, { x: c.x, y: floor + 34 }, { x: clamp(c.x + 50, inside.x + 190, inside.x + inside.w - 190), y: (floor + inside.y + inside.h) / 2 + 4 }];
  }

  /** (Those that go on to an O that waits for them need a while more.) */
  wheelSecs(n: number): number {
    return WHEEL_SECS(n) + (this.w.left?.some((l) => l.on && !l.with) ? 0.9 : 0);
  }

  /** Several that go through side by side, at `xs`: their places are dealt out so that their ways do not cross. */
  dealt(comps: string[][], xs: number[], goals: (Vec | null)[]): (Vec | null)[] {
    if (goals.some((g) => !g)) return goals;
    const byX = (v: number[]) => v.map((_, i) => i).sort((p, q) => v[p] - v[q]);
    const from = byX(xs), to = byX(goals.map((g) => g!.x));
    const out: (Vec | null)[] = [];
    const gets = new Map<string, string>();
    from.forEach((who, i) => { out[who] = goals[to[i]]; gets.set(comps[to[i]][0], comps[who][0]); });
    for (const l of this.w.left ?? []) {
      if (l.with) l.with = gets.get(l.with) ?? l.with;
      if (l.by) l.by = gets.get(l.by) ?? l.by;
    }
    return out;
  }

  leads = new Map<string, number>();
  /** How much later (s) the electrons of a pump come because the first three they are to carry have to come from far. */
  leadOf(p: { name: string; x: number }, formula: string, n: number): number {
    const key = `${this.A.index} ${p.name}`;
    if (!this.leads.has(key)) {
      const low = { x: p.x, y: this.stage.membrane!.y1 - 12 };
      this.leads.set(key, Math.max(0, ...this.onSide(formula, 'inside', p.x).slice(0, Math.min(3, n)).map((c, i) => dist(centerOf(this.w, c), low) / 260 - 0.6 - 0.16 * i)));
    }
    return this.leads.get(key)!;
  }

  /** How long a step lasts in which H+ go through a pump with electrons or through an ATP synthase: as long as the longest of its commands. */
  throughSecs(own: number): number {
    const others = this.stepCmds.map((c) => {
      const a = c.args, many = /^\d+$/.test(a[0] ?? '');
      if (c.op === 'cross' && this.w.proteins.find((p) => p.name === a[a.indexOf('via') + 1])?.kind === 'synthase') return this.wheelSecs(many ? clamp(parseInt(a[0], 10), 1, MOST) : 1);
      const pump = c.op === 'pump' && a.includes('by') ? this.w.proteins.find((p) => p.name === a[0]) : undefined;
      if (pump?.relay && a[2]) return this.relaySecs(pump, pump.relay, parseInt(a[1], 10) || 0).at(-1)!.end + 1.5;
      if (pump && a[2]) return CARRY_SECS(parseInt(a[1], 10) || 0) + this.leadOf(pump, a[2], parseInt(a[1], 10) || 0);
      return 0;
    });
    return Math.max(this.durationOverride ?? 0, own, ...others);
  }

  /** The O atoms of an electron transport chain that are still short of two electrons. */
  waiting(r: Relay): string[] {
    return r.seats.filter((id) => this.w.atoms.get(id)?.skip);
  }
  /** Those below that are nearest to the foot of the wide way go first. */
  nearFoot(f: string, foot: Vec): string[][] {
    return this.onSide(f, 'inside', foot.x).sort((p, q) => dist(centerOf(this.w, p), foot) - dist(centerOf(this.w, q), foot));
  }
  relayTimes = new Map<string, Trip[]>();
  relaySecs(p: { name: string; x: number }, r: Relay, n: number): Trip[] {
    const key = `${this.A.index} ${p.name}`;
    if (!this.relayTimes.has(key)) {
      const open = this.waiting(r).length, m = this.stage.membrane!;
      const foot = { x: legOf(p.x, r.side), y: m.y1 + 60 };
      const far = Math.max(0, ...this.nearFoot('H+', foot).slice(0, 2).map((c) => dist(centerOf(this.w, c), foot)));
      this.relayTimes.set(key, tripsOf(Math.max(1, Math.min(open - this.driven(p.name, this.A.index + 1).length, Math.ceil(n / 2))), open === r.seats.length, far / 130, r.seats.length - open));
    }
    return this.relayTimes.get(key)!;
  }

  /**
   * CompileOptions.solo: pump e 6 H+ out by e- (relay.ts). An O below draws a pair of electrons to itself, up through
   * the membrane and down again. H+ stick to the pair on the way up. Where the way down begins it is too narrow for
   * them: there they are torn off, and lie down above, drawn by the O that is now −.
   */
  relayed(p: { name: string; x: number }, r: Relay, g: { n: number; f: string }): void {
    const m = this.stage.membrane!, { side } = r;
    const [leg, wire] = [legOf(p.x, side), wireOf(p.x, side)];
    const list = this.nearFoot(g.f, { x: leg, y: m.y1 + 60 });
    if (list.length < g.n) this.fail(`안쪽에 ${g.f}이(가) ${list.length}개뿐이에요. ${g.n}개가 필요해요.`);
    const free = this.waiting(r);
    if (!free.length) this.fail(`${p.name}에서 전자를 받을 산소가 남아 있지 않아요. pump 줄의 이온 수를 줄여 주세요.`);
    const trips = this.relaySecs(p, r, g.n);
    this.durationOverride = this.throughSecs(trips.at(-1)!.end + 1.5);
    this.A.duration = this.secs;
    const secs = this.secs, at = (s: number) => clamp(s / secs, 0, 1);
    const region = this.region(m.inside);
    const from = side > 0 ? -16 : this.stage.width + 16, edge = Math.abs(from - leg) < 330 ? from : leg - side * 230;
    // Where the H+ come to lie above: + pushes + away, so the first go farthest and leave room for all that can still come.
    const row = this.berths(wire + side * 52, side, 2 * r.seats.length).slice(0, 2 * free.length);
    let next = 0;
    trips.forEach((trip, k) => {
      const O = this.w.atoms.get(free[k])!;
      const place = { x: O.x, y: O.y - element('O').r - 5.5 };
      const way = wayOf(p.x, r, m, r.seats.indexOf(O.id), place, edge);
      const pair = (s: number) => onWay(way, along(way, trip, s));
      const mine = list.slice(next, k === trips.length - 1 ? g.n : next + 2);
      next += mine.length;
      // (Neither goes across the way of the other, nor of those before them.)
      const off = (comp: string[]) => centerOf(this.w, comp).x * side - centerOf(this.w, comp).y * 0.5;
      mine.sort((p, q) => off(q) - off(p));
      const waits = k ? trips[k - 1].foot + 0.1 : 0;
      // (The one that lies farther along goes farther: neither goes over the other.)
      const berths = mine.map(() => row.shift()).sort((p, q) => (q ? q.x * side : 0) - (p ? p.x * side : 0));
      const takes: { id: string; from: number; free: number; to: number }[] = [];
      this.changesAt(at(trip.end), O.id);
      Object.assign(O, { lp: 4, skip: undefined });
      this.blow([O.id], O, { x: 0, y: 1 }, at(trip.end), 0.55);
      this.causalMotion.add(O.id);
      this.focusMol([O.id]);
      mine.forEach((comp, i) => {
        const c = centerOf(this.w, comp);
        this.detach(comp);
        // It is knocked about until the pair comes near, and is then drawn to it, faster and faster, and sticks.
        const joins = trip.foot - 0.12 + 0.16 * i, caught = joins - 0.55;
        const stand = { x: clamp(leg - side * (i % 2 ? 42 : -2), 24, this.stage.width - 24), y: m.y1 + (i % 2 ? 104 : 124) + 24 * Math.floor(i / 2) };
        const by = dist(c, stand) > 50 ? stand : c;
        if (by !== c) this.jostle(comp, this.around(c, by), at(waits), at(caught), region);
        const own = comp.map((id) => ({ id, off: sub(this.w.atoms.get(id)!, by === c ? c : by) }));
        const put = (s: number, q: Vec) => { for (const { id, off } of own) this.pushKf(id, { t: at(s), ...add(q, off) }); };
        if (by === c) { put(0, c); put(caught, c); }
        const cart = (s: number) => { const { at: q, go } = pair(s); return behind(q, go, i); };
        for (let j = 1; j <= 30; j++) { const s = caught + ((joins - caught) * j) / 30; put(s, homing(by, cart(s), j / 30)); }
        for (let j = 1; j <= 110; j++) { const s = joins + ((trip.mouth - joins) * j) / 110; put(s, cart(s)); }
        // At the mouth of the wire it is held back. It is drawn to the pair until that is gone, and to the O− after that.
        const rim = cart(trip.mouth);
        // (And once that is gone nothing holds the two together: they push each other apart.)
        const other = mine.length > 1 ? behind(pair(trip.mouth).at, pair(trip.mouth).go, 1 - i) : rim, apart = scale(norm(sub(rim, other)), dist(rim, other) > 1 ? 11 : 0);
        const lean = (s: number) => add(this.magnet && s > trip.loose ? add(rim, scale(apart, 1 - Math.exp(-(s - trip.loose) / 0.14))) : rim, { x: (wire - rim.x) * 0.16 * clamp((s - trip.mouth) / (trip.loose - trip.mouth), 0, 1) * (s < trip.loose ? 1 : Math.exp(-(s - trip.loose) * 9) * Math.cos((s - trip.loose) * 26)), y: 0 });
        const goes = trip.end + 0.1 + 0.05 * i;
        takes.push({ id: comp[0], from: at(joins - 0.35), free: at(trip.loose), to: at(goes + 0.5) });
        for (let j = 1; j <= 60; j++) { const s = trip.mouth + ((goes - trip.mouth) * j) / 60; put(s, lean(s)); }
        const stay = lean(goes);
        for (const { id, off } of own) Object.assign(this.w.atoms.get(id)!, add(stay, off));
        const goal = berths[i] ?? this.crossPath(c, wire, 'outside')[4];
        // (What makes it − below is the O with its two electrons, not a mark at the membrane.)
        const left = (this.w.left ??= []);
        for (const l of left) if (l.with && comp.includes(l.with)) l.with = undefined;
        if (i < 2) left.push({ id: `left${1 + Math.max(0, ...[...left, ...(this.A.left ?? [])].map((l) => parseInt(l.id.slice(4), 10)))}`, x: O.x + (i ? side : 0), y: O.y, by: comp[0], on: O.id });
        this.moveGroup(comp, stay, rounded([stay, { x: stay.x + side * 34, y: stay.y - 20 }, { x: goal.x - side * 30, y: goal.y - 14 }, goal], 1), 0, at(goes), at(goes + 1.15), 1, 'push');
        comp.forEach((id) => this.causalMotion.add(id));
        this.focusMol(comp);
      });
      // The pair: along its way, then on the O, with which it gives under the blow.
      const keys: Keyframe[] = [], go: number[] = [];
      for (let j = 0; j <= 260; j++) {
        const s = trip.start + ((trip.end - trip.start) * j) / 260, q = pair(s);
        keys.push({ t: at(s), ...q.at });
        go.push(q.go);
      }
      const read = reader(this.A.tracks.get(O.id), O);
      for (let j = 1; j <= 24; j++) {
        const t = at(trip.end + (0.5 * j) / 24), q = read(t);
        keys.push({ t, ...add(place, sub(q, O)) });
        go.push(Math.PI / 2);
      }
      (this.A.carriers ??= []).push({ from: at(trip.start), to: at(trip.end + 0.5), keys, go, there: at(trip.end), on: O.id, takes });
    });
  }

  /** Those still free of the places for `n` H+ along the outside of the membrane, from `x` on toward `side`, the farthest first. */
  berths(x: number, side: number, n: number): Vec[] {
    const m = this.stage.membrane!, r = element('H').r, out: Vec[] = [];
    const rests = [...this.w.atoms.values()].filter((a) => !a.gone && !a.crowd);
    const wall = this.w.proteins.filter((p) => !p.relay && (p.x - x) * side > 0).map((p) => p.x - side * (p.kind === 'synthase' ? WHEEL + 26 : 62));
    const long = (side > 0 ? Math.min(this.stage.width - 42, ...wall) : Math.max(42, ...wall)) * side - x * side;
    const gap = clamp(long / Math.max(1, n - 1), 34, 46);
    let seen = 0;
    for (let k = 0; k < 2 && seen < n; k++) for (let at = x; at > 40 && at < this.stage.width - 40 && seen < n; at += side * gap) {
      const q = { x: at, y: m.y0 - 14 - r - 44 * k };
      if ((at - x) * side > long + 1) break;
      seen++;
      if (rests.every((a) => dist(a, q) > element(a.el).r + r + 12)) out.push(q);
    }
    return out.reverse();
  }

  /** CompileOptions.solo: this protein has a part in this step; the others step back. */
  partIn(name: string): void {
    if (this.solo && !this.A.through?.includes(name)) (this.A.through ??= []).push(name);
  }

  /**
   * pump e 6 H+ out by e- : electrons go through the protein, two at a time. They are −: three + are drawn to
   * each pair, and go up with it. Above, the pair is handed on along the membrane, and the + are let go.
   */
  carriedOut(p: { name: string; x: number }, g: { n: number; f: string }): void {
    const m = this.stage.membrane!;
    const list = this.onSide(g.f, 'inside', p.x);
    if (list.length < g.n) this.fail(`안쪽에 ${g.f}이(가) ${list.length}개뿐이에요. ${g.n}개가 필요해요.`);
    const rounds = Math.ceil(g.n / 3);
    const low = { x: p.x, y: m.y1 - 12 }, high = { x: p.x, y: m.y0 + 10 };
    const lead = this.leadOf(p, g.f, g.n);
    this.durationOverride = this.throughSecs(CARRY_SECS(g.n) + lead);
    const at = (s: number) => s / this.secs;
    for (let k = 0; k < rounds; k++) {
      const s0 = lead + k * CARRY_EACH, up = s0 + 1.75;
      const start = { x: p.x - 66, y: m.y1 + 150 };
      const keys: Keyframe[] = [];
      const go = (from: Vec, to: Vec, a: number, b: number, law: (u: number) => number) => {
        for (let i = 0; i <= 40; i++) keys.push({ t: at(a + ((b - a) * i) / 40), ...lerpV(from, to, law(i / 40)) });
      };
      const rise = (u: number) => gentle(u);
      go(start, low, s0 + 0.1, s0 + 0.95, this.meeting(dist(start, low), 0.85).come);
      go(low, high, up, up + 0.6, rise);
      const away = { x: p.x + 96, y: high.y + 22 };
      go(high, away, up + 0.75, up + 1.35, this.pace('push', 100, 0.6));
      (this.A.carriers ??= []).push({ from: at(s0 + 0.1), to: at(up + 1.35), keys });
      const three = list.slice(k * 3, Math.min(g.n, k * 3 + 3));
      const offs = [{ x: -23, y: 2 }, { x: 23, y: 2 }, { x: 0, y: 21 }];
      const starts = three.map((comp) => centerOf(this.w, comp));
      three.forEach((comp) => this.detach(comp));
      const goals = this.dealt(three, three.map((_, i) => offs[i].x), three.map((comp, i) => this.chargeAcross(comp, p.x + offs[i].x, 'outside', at(up + 0.12))));
      three.forEach((comp, i) => {
        const off = offs[i], c = starts[i];
        const caught = s0 + 1.15 + 0.16 * i;
        this.toMouth(comp, c, { x: p.x + off.x * 0.6, y: m.y1 + 34 }, add(low, off), at(caught - 0.55), at(caught));
        this.moveGroup(comp, add(low, off), [add(low, off), add(high, off)], 0, at(up), at(up + 0.6), 1, rise);
        const free = goals[i], out = { x: p.x + off.x * 1.3, y: m.y0 - 34 - 9 * i };
        this.moveGroup(comp, add(high, off), [add(high, off), ...(free ? this.landing(out, free) : [out, this.crossPath(c, p.x, 'outside')[4]])], 0, at(up + 0.75 + 0.05 * i), Math.min(1, at(up + 1.7)), 1, 'push');
        comp.forEach((id) => this.causalMotion.add(id));
        this.focusMol(comp);
      });
    }
  }

  /**
   * CompileOptions.weight. H+ go down through an ATP synthase, one after another. Each is caught in the groove under
   * the upper opening and has to turn the wheel by a notch to come over the lower one (enzyme.ts). What lies in the
   * pocket is moved by the bulge of the axle, which is where the wheel has brought it: nothing here has a timetable of its own.
   */
  throughWheel(a: string[], n: number): boolean {
    const viaI = a.indexOf('via');
    const p = viaI >= 0 ? this.w.proteins.find((x) => x.name === a[viaI + 1]) : undefined;
    if (!this.weight || p?.kind !== 'synthase' || normalizeFormula(a[0]) !== 'H+') return false;
    const m = this.stage.membrane!;
    const mouth = { x: p.x + seenAt(IN).x, y: m.y0 - 34 }, mid = (m.y0 + m.y1) / 2, out = p.x + seenAt(OUT).x;
    const list = this.onSide('H+', 'outside', mouth.x);
    if (list.length < n) this.fail(`막 위쪽에 H+가 ${list.length}개뿐이에요. ${n}개가 필요해요.`);
    if (this.A.turns?.some((x) => x.name === p.name)) this.fail(`한 단계에서 ${p.name}(으)로 가는 cross는 한 번만 적어요. 개수를 늘려 주세요. 예: cross 6 H+ via ${p.name}`);
    if (p.holds && [p.holds.wall, p.holds.axle].some((id) => this.A.tracks.has(id))) this.fail('주머니에 넣는 것(bind), 바퀴를 돌리는 것(cross), 잇는 것(condensation)은 단계를 나누어 적어 주세요.');
    const EACH = 1.15;
    this.durationOverride = this.throughSecs(this.wheelSecs(n));
    const secs = this.secs, at = (s: number) => Math.min(1, s / secs);
    const from = p.turn ?? 0;
    const turns = { name: p.name, from, at: Array.from({ length: n }, (_, i) => at(1.5 + EACH * i)) };
    (this.A.turns ??= []).push(turns);
    const turn = (t: number) => turnAt(turns, t, secs);
    list.slice(0, n).forEach((comp, i) => {
      const c = centerOf(this.w, comp);
      this.detach(comp);
      const t0 = turns.at[i], t1 = Math.min(1, t0 + (NOTCH_SECS + 0.03) / secs);
      const site = { x: mouth.x, y: mid };
      this.toMouth(comp, c, mouth, site, t0 - 0.62 / secs, t0 - 0.1 / secs);
      // It goes with its groove.
      const was = turn(t0);
      for (let k = 0; k <= 40; k++) {
        const t = t0 + ((t1 - t0) * k) / 40;
        for (const id of comp) this.pushKf(id, { t, x: p.x + seenAt(IN + turn(t) - was).x, y: mid });
      }
      for (const id of comp) Object.assign(this.w.atoms.get(id)!, { x: out, y: mid });
      const below = { x: out, y: m.y1 + 23 };
      this.goesTo.delete(comp[0]);
      const goal = this.chargeAcross(comp, mouth.x, 'inside', t0 + 0.1 / secs, -1) ?? this.crossPath(c, p.x - 200, 'inside', 60)[4];
      const O = this.w.atoms.get(this.goesTo.get(comp[0])?.on ?? '');
      if (O) {
        this.joinSeat(comp, O, [{ x: out, y: mid }, below, { x: p.x - 106, y: m.y1 + 27 }, { x: p.x - 108, y: m.y1 + 96 }], t1);
        return;
      }
      if (this.magnet) {
        const way = smoothWay([{ x: out, y: mid }, below, { x: p.x - 106, y: m.y1 + 27 }, { x: Math.min(p.x - 122, lerp(p.x - 118, goal.x, 0.3)), y: m.y1 + 88 }, { x: goal.x, y: Math.max(m.y1 + 82, goal.y + 34) }, goal]);
        const long = polyLength(way), end = Math.min(1, t1 + clamp(long / 190, 1.25, 1.9) / secs), law = passing({ way: 0, secs: 0 }, { way: long, secs: (end - t1) * secs });
        this.moveGroup(comp, { x: out, y: mid }, way, 0, t1, end, 1, (u) => law(u * (end - t1) * secs) / long);
      } else this.moveGroup(comp, { x: out, y: mid }, rounded([{ x: out, y: mid }, below, { x: p.x - 106, y: m.y1 + 27 }, { x: Math.min(p.x - 122, lerp(p.x - 118, goal.x, 0.3)), y: m.y1 + 88 }, { x: goal.x, y: Math.max(m.y1 + 82, goal.y + 34) }, goal], 1), 0, t1, Math.min(1, t1 + 1.25 / secs), 1, 'push');
      comp.forEach((id) => this.causalMotion.add(id));
      this.focusMol(comp);
    });
    p.turn = (from + n * NOTCH) % 360;
    const held = p.holds;
    if (!held || !this.w.atoms.has(held.wall) || !this.w.atoms.has(held.axle)) return true;
    const N = 480;
    const one = component(this.w, held.axle);
    if (!one.includes(held.wall)) {
      // Two molecules, both −: the one at the axle is where the bulge has pushed it, and is pressed back against it when it draws away.
      const start = new Map(one.map((id) => [id, { x: this.w.atoms.get(id)!.x, y: this.w.atoms.get(id)!.y }]));
      const by = (t: number) => ({ x: STROKE * (shut(turn(t)) - shut(from)), y: 0 });
      for (const id of one) {
        this.A.tracks.set(id, Array.from({ length: N + 1 }, (_, i) => ({ t: i / N, ...add(start.get(id)!, by(i / N)) })));
        Object.assign(this.w.atoms.get(id)!, add(start.get(id)!, by(1)));
        this.causalMotion.add(id);
      }
      for (const id of component(this.w, held.wall)) this.causalMotion.add(id);
      this.focusMol(one);
      this.focusMol(component(this.w, held.wall));
      this.facePushed(one, component(this.w, held.wall));
      if (shut(p.turn) > 0.9) (this.A.pulls ??= []).push({ a: held.wall, b: held.axle });
      return true;
    }
    // One molecule: once the axle has turned away nothing holds it in, and it goes.
    const open = turns.at.find((t) => shut(turn(Math.min(1, t + NOTCH_SECS / secs))) < 0.35);
    if (open === undefined) return true;
    const way = this.outOf(p, one);
    if (this.magnet) {
      // (Straight out of the pocket, which leaves it no room to turn, and turning in the open.)
      const t0 = open + 0.25 / secs, path = smoothWay(way), long = polyLength(path), law = passing({ way: 0, secs: 0 }, { way: long, secs: (1 - t0) * secs });
      const free = (0.7 * dist(way[0], way[1])) / long;
      this.tumble(one, way[0], (s) => { const f = law(s) / long; return { ...polyAt(path, clamp(f, 0, 1)), a: -0.3 * clamp((f - free) / (1 - free), 0, 1) }; }, t0, 1);
    } else this.moveGroup(one, way[0], way, 0, open + 0.25 / secs, 1, 1, gentle);
    one.forEach((id) => this.causalMotion.add(id));
    this.focusMol(one);
    p.holds = undefined;
    return true;
  }

  /**
   * An H+ that has come through goes to an O that is − (relay.ts) and joins it: a pair that the O has is theirs from the
   * moment they touch. The first takes the pair that points down, the second the one that points to the side it comes from.
   */
  joinSeat(comp: string[], O: Atom, way: Vec[], t0: number): void {
    const H = comp[0], first = !neighbors(this.w, O.id).length, from = way.at(-1)!;
    const side = Math.sign(from.x - O.x) || 1;
    const u = first ? { x: 0, y: 1 } : { x: side, y: 0 };
    const place = add(O, scale(u, bondLength('O', 'H')));
    const last = first ? [{ x: O.x + side * 16, y: O.y + 104 }, add(O, scale(u, 66))] : [{ x: O.x + side * 60, y: O.y + 92 }, { x: O.x + side * 51, y: O.y + 46 }];
    // (Under the O atoms on the way there, and what has joined them.)
    // (magnet: to the one that is nearest, with nothing between, it does not go down past it and up again.)
    const open = this.magnet && ![...this.w.atoms.values()].some((a) => !a.gone && !a.crowd && a.id !== O.id && !comp.includes(a.id) && (a.x - O.x) * side > 8 && (from.x - a.x) * side > -8 && Math.abs(a.y - O.y) < 70);
    const path = open ? smoothWay(first ? [...way, { x: O.x + side * 30, y: Math.max(from.y, O.y + 62) }, place] : [...way, place])
      : rounded([...way, { x: from.x - side * 12, y: O.y + 86 }, ...last, place], 1);
    const secs = this.secs, long = clamp(polyLength(path) / 250, 1, 1.9);
    const t1 = Math.min(0.995, t0 + long / secs);
    // Pushed out by the wheel, slowed by the water, and drawn on by the O the nearer it is.
    this.moveGroup(comp, way[0], path, 0, t0, t1, 1, this.magnet ? drawnOn : (f) => 0.5 * (1 - (1 - f) ** 2) + 0.5 * f ** 3);
    this.changesAt(t1, O.id, bondKey(O.id, H));
    this.w.bonds.set(bondKey(O.id, H), { a: O.id, b: H, order: 1 });
    O.lp -= 1;
    this.A.duration = secs;
    this.blow(component(this.w, O.id), place, scale(u, -1), t1, 0.6);
    (this.A.pulls ??= []).push({ a: O.id, b: H });
    for (const id of component(this.w, O.id)) this.causalMotion.add(id);
    this.focusMol(component(this.w, O.id));
  }

  /** The electrons of two molecules of the same charge that come nearest to each other in this step push on each other (StepAnim.pushes). */
  facePushed(ca: string[], cb: string[], except: string[] = []): void {
    const pairs = (list: string[]) => list.map((id) => this.w.atoms.get(id)!).filter((a) => a.lp > 0 && !except.includes(a.id)).map((a) => ({ a, at: reader(this.A.tracks.get(a.id), { x: a.x, y: a.y }) }));
    const near = pairs(ca).flatMap((x) => pairs(cb).map((y) => {
      let d = Infinity;
      for (let i = 0; i <= 40; i++) d = Math.min(d, dist({ ...x.at(i / 40) }, y.at(i / 40)) - element(x.a.el).r - element(y.a.el).r);
      return { a: x.a.id, b: y.a.id, d };
    })).sort((p, q) => p.d - q.d);
    const taken = new Set<string>();
    for (const { a, b, d } of near) {
      if (d > near[0].d + 14 || taken.has(a) || taken.has(b)) continue;
      taken.add(a).add(b);
      (this.A.pushes ??= []).push({ a, b });
    }
  }

  /** bind p.P d.O7 to a : the two that are to be joined come into the pocket of an ATP synthase, whose + draw their −. */
  bind(a: string[]): void {
    this.needMembrane('bind');
    const usage = '효소의 주머니에 넣는 것은 이렇게 적어요: bind p.P d.O7 to a  (OH를 내보내는 원자, H를 내보내는 원자, ATP 합성 효소의 이름)';
    if (a[2] !== 'to' || !a[3]) this.fail(usage);
    const p = this.proteinNamed(a[3]);
    if (p.kind !== 'synthase') this.fail(`${p.name}은(는) ATP 합성 효소가 아니에요.`);
    if (p.holds) this.fail(`${p.name}의 주머니에는 이미 분자가 들어 있어요.`);
    if (this.A.turns?.some((x) => x.name === p.name)) this.fail('주머니에 넣는 것(bind), 바퀴를 돌리는 것(cross), 잇는 것(condensation)은 단계를 나누어 적어 주세요.');
    const A = this.atom(a[0]), B = this.atom(a[1]);
    const oh = this.groupOH(A);
    const h = neighbors(this.w, B).map((x) => this.w.atoms.get(x.id)!).find((x) => x.el === 'H');
    if (component(this.w, A).includes(B) || !oh || !h) this.fail(usage);
    if (Math.abs(shut(p.turn ?? 0)) > 0.1) this.fail(`${p.name}의 주머니가 닫혀 있어요. H+가 더 지나가서 열린 뒤에 넣을 수 있어요.`);
    const press = pressOf(p.x, this.stage.membrane!);
    const secs = this.secs;
    let turnIn = 0;
    const carry = (ids: string[], shape: (k: number) => Map<string, Vec>, to: Vec) => {
      const mid = (S: Map<string, Vec>) => centroid([...S.values()]);
      const c0 = mid(shape(0));
      const way = rounded([c0, { x: to.x + (turnIn ? 0 : 26), y: press.floor + 58 }, { x: to.x + (turnIn ? 0 : 20), y: press.y + 30 }, to], 2);
      // The one that goes to the wall first, then the one at the axle.
      const [t0, t1] = turnIn ? [0.02, 0.78] : [0.2, 1];
      turnIn++;
      const { come: law, face: turned } = this.meeting(polyLength(way), this.secs);
      const N = 240;
      const tracks = new Map<string, Keyframe[]>(ids.map((id) => [id, []]));
      for (let i = 0; i <= N; i++) {
        const t = i / N, u = clamp((t - t0) / (t1 - t0), 0, 1), f = law(u);
        const S = shape(this.magnet ? turned(u) : smooth(clamp(u / 0.55, 0, 1))), m = mid(S), at = f > 1 ? add(to, { x: 0, y: -(f - 1) * polyLength(way) }) : polyAt(way, f);
        for (const id of ids) tracks.get(id)!.push({ t, ...add(at, sub(S.get(id)!, m)) });
      }
      for (const id of ids) {
        this.A.tracks.set(id, tracks.get(id)!);
        const last = tracks.get(id)![N];
        Object.assign(this.w.atoms.get(id)!, { x: last.x, y: last.y });
        this.causalMotion.add(id);
      }
    };
    void secs;
    if (!this.condensationMeet(A, B, oh.id, h.id, { at: { x: press.face + (this.solo ? 76 : 51), y: press.y }, back: { x: -STROKE, y: 0 }, carry })) this.fail(usage);
    p.holds = { wall: B, axle: A };
    this.focusMol(component(this.w, A));
    this.focusMol(component(this.w, B));
  }

  /**
   * repel d.O7 p.P : two of the same charge are knocked toward each other. The nearer they come the harder they
   * push each other off: they slow down, stop short of touching, and are thrown back, the lighter one further.
   */
  repel(a: string[]): void {
    const [ra, rb] = a;
    if (!ra || !rb) this.fail('repel은 이렇게 적어요: repel d.O7 p.P  (서로 마주 볼 두 원자)');
    const [A, B] = [ra, rb].map((r) => (r.includes('.') ? this.atom(r) : this.mol(r)[0]));
    const ca = component(this.w, A), cb = component(this.w, B);
    if (ca.includes(B)) this.fail('repel에는 서로 다른 두 분자의 원자를 적어요.');
    if (!(componentCharge(this.w, ca) * componentCharge(this.w, cb) > 0)) this.fail(`${formulaOf(this.w, ca)}와(과) ${formulaOf(this.w, cb)}은(는) 같은 부호의 전하를 띠지 않아요. repel은 둘 다 +이거나 둘 다 −일 때 써요.`);
    this.detach(ca);
    this.detach(cb);
    const W = (id: string) => this.w.atoms.get(id)!;
    // The side each turns to the other: where the named atom is; for one in the middle, where its charge is.
    const side = (id: string, comp: string[]): number | null => {
      const c = centroid(comp.map(W)), d = sub(W(id), c);
      if (Math.hypot(d.x, d.y) > 12) return angleOf(d);
      const ends = neighbors(this.w, id).map((n) => W(n.id)).filter((x) => x.lp > 0 && neighbors(this.w, x.id).length === 1);
      const v = ends.reduce((s, x) => add(s, norm(sub(x, W(id)))), { x: 0, y: 0 });
      return ends.length && Math.hypot(v.x, v.y) > 0.3 ? angleOf(v) : null;
    };
    const c0 = [centroid(ca.map(W)), centroid(cb.map(W))];
    const e = norm(sub(c0[1], c0[0]));
    // (A molecule that is named as a whole does not turn.)
    const rot = [ra.includes('.') ? side(A, ca) : null, rb.includes('.') ? side(B, cb) : null].map((s, i) => (s === null ? 0 : signedAng(s, angleOf(scale(e, i ? -1 : 1)))));
    const first = [ca, cb].map((ids, i) => new Map(ids.map((id) => [id, sub(W(id), c0[i])])));
    const reach = [ca, cb].map((ids, i) => Math.max(...ids.map((id) => {
      const q = rotate(first[i].get(id)!, rot[i]);
      return (q.x * e.x + q.y * e.y) * (i ? -1 : 1) + element(W(id).el).r;
    })));
    const heavy = [ca, cb].map((ids) => ids.reduce((s, id) => s + weightOf(W(id).el), 0));
    const secs = this.secs;
    const far = Math.max(60, dist(c0[0], c0[1]) - reach[0] - reach[1]);
    // As two bodies go that push each other off by their charge: slower and slower, and off again as fast as they came.
    // (even: the push reaches further, so that it is seen to slow them down, stop them and throw them back, without time running slower.)
    const NEAR = this.even ? 20 : 24, SOFT = this.even ? 46 : 16, COME = this.even ? 0.8 : 0.95, MEET = 1.9, TAU = this.even ? 0.6 : 0.42;
    const speed = Math.sqrt((far - NEAR + SOFT) ** 2 - SOFT ** 2) / (MEET - COME);
    // (magnet: they turn as they are knocked together, and not before.)
    const TURN = 1.45;
    const gap = (s: number): number => {
      const x = s < MEET ? speed * Math.min(MEET - COME, MEET - s) : speed * TAU * (1 - Math.exp(-(s - MEET) / TAU));
      return NEAR + Math.sqrt(SOFT * SOFT + x * x) - SOFT;
    };
    const now = dist(c0[0], c0[1]) - reach[0] - reach[1];
    // (magnet: the push does not go through the middle of them: as it throws them back it turns them, each the other way.)
    const back = [ca, cb].map((ids, i) => {
      if (!this.magnet || ids.length < 2) return 0;
      const arm = ids.reduce((s, id) => {
        const q = rotate(first[i].get(id)!, rot[i]), front = (q.x * e.x + q.y * e.y) * (i ? -1 : 1) + element(W(id).el).r;
        return front > reach[i] - 8 ? { sum: s.sum + (q.x * e.y - q.y * e.x), n: s.n + 1 } : s;
      }, { sum: 0, n: 0 }), wide = this.breadth(ids), by = ((arm.sum / Math.max(1, arm.n)) * (i ? 1 : -1) * 26) / (wide * wide);
      return Math.sign(by || (i ? 1 : -1)) * clamp(Math.abs(by), 0.16, 0.5) * Math.min(1, 40 / wide);
    });
    const N = 300;
    [ca, cb].forEach((ids, i) => {
      const share = heavy[1 - i] / (heavy[0] + heavy[1]);
      const at = (t: number): Map<string, Vec> => {
        const s = t * secs;
        const c = add(c0[i], scale(e, (i ? -1 : 1) * share * (now - lerp(now, gap(s), smooth(clamp(s / COME, 0, 1))))));
        const turn = this.magnet ? rot[i] * smooth(clamp(s / TURN, 0, 1)) + back[i] * carried(s - MEET + 0.12, 0.45, 0.14) : rot[i] * smooth(clamp(s / COME, 0, 1));
        return new Map(ids.map((id) => [id, add(c, rotate(first[i].get(id)!, turn))]));
      };
      const all = Array.from({ length: N + 1 }, (_, k) => at(k / N));
      for (const id of ids) {
        this.A.tracks.set(id, all.map((S, k) => ({ t: k / N, ...S.get(id)! })));
        Object.assign(W(id), all[N].get(id)!);
        this.causalMotion.add(id);
      }
      this.focusMol(ids);
    });
    this.facePushed(ca, cb);
    if (this.follow && !this.even) this.A.slow = [{ from: (MEET - 0.14) / secs, to: (MEET + 0.1) / secs, seconds: 0.9 }];
  }

  /** osmosis [n] : water moves across toward the side with more dissolved particles. */
  osmosis(a: string[]): void {
    this.needMembrane('osmosis');
    const n = a[0] && /^\d+$/.test(a[0]) ? clamp(parseInt(a[0], 10), 1, 12) : 4;
    const solutes = (side: 'outside' | 'inside') =>
      allComponents(this.w).filter((c) => !this.w.atoms.get(c[0])!.crowd && this.sideOf(centerOf(this.w, c)) === side && formulaOf(this.w, c) !== 'H2O')
        .length;
    const so = solutes('outside');
    const si = solutes('inside');
    if (so === si) this.warn('막 양쪽에 녹아 있는 입자 수가 같아서 물이 어느 한쪽으로 더 건너가지 않아요.');
    const to: 'outside' | 'inside' = si >= so ? 'inside' : 'outside';
    const from = to === 'inside' ? 'outside' : 'inside';
    const aq = this.w.proteins.find((p) => p.kind === 'channel' && p.carries === 'H2O');
    const x = aq?.x ?? 500;
    const movers = this.onSide('H2O', from, x).filter((c) => this.w.atoms.get(c[0])!.crowd).slice(0, n);
    const back = n >= 4 ? this.onSide('H2O', to, x).filter((c) => this.w.atoms.get(c[0])!.crowd).slice(0, Math.floor(n / 4)) : [];
    const all = [...movers.map((c) => [c, to] as const), ...back.map((c) => [c, from] as const)];
    let went = 0;
    all.forEach(([comp, dest], k) => {
      const c = centerOf(this.w, comp);
      const t0 = (k / Math.max(1, all.length)) * 0.55;
      const path = this.crossPath(c, aq ? x + this.rng.range(-6, 6) * (this.magnet ? 0.3 : 1) : c.x, dest, 160);
      if (this.weight) {
        // Each has been wandering all along; one after another they happen on the way through.
        const enter = lerp(0.24, 0.72, k / Math.max(1, all.length - 1));
        if (this.magnet) {
          // Those that wait for their turn stand round the mouth side by side, each on the side from which it comes.
          const line = (dest === to ? movers : back).map((m) => ({ m, x: centerOf(this.w, m).x })).sort((p, q) => p.x - q.x), at = line.findIndex((l) => l.m === comp);
          const far = line.length > 4 && at % 2 ? 142 : 86, slant = line.length > 1 ? lerp(-1.2, 1.2, at / (line.length - 1)) : 0.95 * (dest === to ? Math.sign(c.x - x) || 1 : -went);
          const up = dest === 'inside' ? -1 : 1, place = add(path[1], { x: far * Math.sin(slant), y: up * far * Math.cos(slant) });
          if (dest === to) went = Math.sign(path.at(-1)!.x - x) || 1;
          this.through(comp, c, path[1], path.slice(1), enter, Math.min(1, enter + 0.38), (this.rng.next() < 0.5 ? -1 : 1) * this.rng.range(0.8, 2), all.length > 1 ? place : undefined);
          this.focusMol(comp);
          return;
        }
        const set = Math.max(0, enter - Math.max(0.5, dist(path[0], path[1]) / 270) / this.secs);
        this.jostle(comp, path.slice(0, 2), set, enter, null, this.rng.range(-1, 1), 0.5);
        this.jostle(comp, [path[1], path[3], path[4]], enter, Math.min(1, enter + 0.38), null, this.rng.range(-1, 1), 0.4);
      }
      else this.moveGroup(comp, c, path, this.rng.range(-2, 2), t0, Math.min(1, t0 + 0.45));
      this.focusMol(comp);
    });
  }

  // ------------------------------------------------------------ ops: electrodes (cell stage)

  needElectrode(name: string) {
    const e = this.stage.electrodes?.[name];
    if (!this.stage.electrodes) this.fail('전극 명령은 cell 무대에서 써요. stage cell');
    if (!e) this.fail(`전극 '${name}'이 없어요. left(산화 전극) 또는 right(환원 전극)를 써요.`);
    return e;
  }

  /** electrode left = Zn : a metal plate made of metal atoms. */
  electrode(cmd: Cmd): void {
    const [name, eq, metal] = cmd.args;
    if (eq !== '=' || !name || !metal) this.fail('전극은 이렇게 적어요: electrode left = Zn');
    const e = this.needElectrode(name);
    if (!lookupMolecule(metal) || lookupMolecule(metal)!.atoms.length !== 1 || !METALS.has(lookupMolecule(metal)!.atoms[0].el)) {
      this.fail(`'${metal}'은(는) 전극 금속으로 쓸 수 없어요. Zn, Cu, Ag 같은 금속 원자를 적어 주세요.`);
    }
    const r = element(lookupMolecule(metal)!.atoms[0].el).r;
    const step = r * 2 + 2;
    const ids: string[] = [];
    let k = 0;
    for (let y = e.top + r + 4; y <= e.bottom; y += step) {
      for (const dx of [-step / 2, step / 2]) {
        const got = this.spawn(metal, `${name}${++k}`, false, { x: e.x + dx, y });
        for (const id of got) this.w.atoms.get(id)!.lattice = true;
        ids.push(...got);
      }
    }
    this.w.crystals.set(name, ids);
    this.w.plate[name] = 0;
  }

  /** oxidize left : a surface atom of the plate leaves its electrons in the plate and goes into solution as an ion. */
  oxidize(a: string[]): void {
    const name = a[0] ?? 'left';
    const e = this.needElectrode(name);
    const lattice = this.w.crystals.get(name);
    if (!lattice?.length) this.fail(`${name} 전극에 금속 원자가 없어요. electrode ${name} = Zn 처럼 먼저 만들어 주세요.`);
    const liquidTop = this.region(e.region).y + 10;
    const faceX = (id: string) => this.w.atoms.get(id)!.x * e.face;
    const cands = lattice.filter((id) => this.w.atoms.get(id)!.y > liquidTop + 20);
    if (!cands.length) this.fail('용액에 잠긴 금속 원자가 없어요.');
    const maxFace = Math.max(...cands.map(faceX));
    const surface = cands.filter((id) => faceX(id) > maxFace - 4);
    const midY = (liquidTop + e.bottom) / 2;
    surface.sort((p, q) => Math.abs(this.w.atoms.get(p)!.y - midY) - Math.abs(this.w.atoms.get(q)!.y - midY));
    const pick = surface[0];
    const at = this.w.atoms.get(pick)!;
    const nOut = at.lp * 2 + at.rad;
    if (nOut <= 0) this.fail('이 금속 원자에는 내줄 전자가 없어요.');
    // Electrons step back into the plate.
    const inner = { x: at.x - e.face * 34, y: at.y };
    const mid = this.ensureMid();
    for (let i = 0; i < nOut; i++) {
      const p0 = add(at, { x: e.face * 4, y: (i - (nOut - 1) / 2) * 7 - 14 });
      const c = add(lerpV(p0, inner, 0.5), { x: 0, y: -26 - 10 * i });
      const free = { atom: pick, plate: name, slot: (this.w.plate[name] ?? 0) + i, dir: 'toPlate' as const };
      this.A.arrows.push({ kind: 'single', p0, c, p1: add(inner, { x: 0, y: -10 }), line: this.line, free });
    }
    for (const world of [mid, this.w]) {
      const x = world.atoms.get(pick)!;
      x.lp = 0;
      x.rad = 0;
    }
    this.w.plate[name] = (this.w.plate[name] ?? 0) + nOut;
    at.lattice = false;
    lattice.splice(lattice.indexOf(pick), 1);
    // The new ion drifts out into the solution, picking up a water shell if there is water around.
    const region = this.region(e.region);
    const start = { x: at.x, y: at.y };
    const goal = {
      x: clamp(at.x + e.face * this.rng.range(110, 170), region.x + 50, region.x + region.w - 50),
      y: clamp(at.y + this.rng.range(-60, 60), region.y + 50, region.y + region.h - 50),
    };
    if (this.clack) {
      // It holds in the plate until the last of its electrons has gone; then nothing holds it.
      const [b0, b1] = [0.12, 0.46];
      const off = b0 + ((b1 - b0) * (nOut - 0.2)) / nOut;
      const watery = this.freeSolvent().length > 0;
      const to = this.clearSpot([pick], start, { x: e.face, y: 0 }, lattice, region, watery ? 78 : 30);
      this.moveGroup([pick], start, [start, to], 0, off, 0.78, 1, 'push');
      if (watery) this.hydrate([pick], this.magnet ? 0.42 : this.weight ? 0.54 : 0.62, 1);
      this.A.phase = { b0, b1, c0: b1 };
      this.A.strike = off;
    } else {
      this.moveGroup([pick], start, [start, lerpV(start, goal, 0.5), goal], 0, 0.56, 1);
      if (this.freeSolvent().length) this.hydrate([pick], 0.62, 1);
      this.A.phase = { b0: 0.22, b1: 0.56, c0: 0.56 };
    }
    this.focus([pick]);
  }

  /** wire 2 : electrons run through the wire from the oxidation electrode to the reduction electrode. */
  wireOp(a: string[]): void {
    if (!this.stage.wire) this.fail('wire는 cell 무대에서 써요.');
    const n = a[0] && /^\d+$/.test(a[0]) ? parseInt(a[0], 10) : this.w.plate.left ?? 0;
    if (n <= 0) this.fail('도선으로 보낼 전자가 없어요. 먼저 oxidize left로 전자를 만들어 주세요.');
    if ((this.w.plate.left ?? 0) < n) this.fail(`산화 전극에 전자가 ${this.w.plate.left ?? 0}개뿐이에요. ${n}개를 보낼 수 없어요.`);
    this.w.plate.left -= n;
    this.w.plate.right = (this.w.plate.right ?? 0) + n;
    this.A.wires.push({ path: this.stage.wire, count: n, t0: 0.05, t1: 0.95, from: 'left', to: 'right' });
  }

  /** reduce Cu2+ at right : an ion meets the plate surface and takes electrons from it, joining the metal. */
  reduce(a: string[]): void {
    const at = a.indexOf('at');
    const name = at >= 0 ? a[at + 1] : 'right';
    const e = this.needElectrode(name);
    const ref = a[0];
    if (!ref) this.fail('환원은 이렇게 적어요: reduce Cu2+ at right');
    const region = this.region(e.region);
    const comp = this.mol(ref, (c) => inRegion(region, centerOf(this.w, c)));
    if (comp.length !== 1) this.fail('reduce는 금속 이온 하나(Cu2+, Ag+ 등)에 써요.');
    const ion = this.w.atoms.get(comp[0])!;
    const q = componentCharge(this.w, comp);
    if (q <= 0) this.fail(`${ref}는 양이온이 아니에요.`);
    if ((this.w.plate[name] ?? 0) < q) {
      this.fail(`${name} 전극에 전자가 ${this.w.plate[name] ?? 0}개뿐이에요. ${ref}에는 ${q}개가 필요해요. 먼저 wire로 보내 주세요.`);
    }
    const lattice = this.w.crystals.get(name) ?? [];
    // Spot on the plate's working face, at the row nearest the ion.
    // (Weight: the plate stands in the liquid. An ion behind it settles on the back, it does not go through the metal.)
    const xs = lattice.map((id) => this.w.atoms.get(id)!.x);
    const face = this.weight && xs.length ? Math.sign(ion.x - (Math.min(...xs) + Math.max(...xs)) / 2) || e.face : e.face;
    const faceX = Math.max(...lattice.map((id) => this.w.atoms.get(id)!.x * face)) * face;
    const r = element(ion.el).r;
    const step = r * 2 + 2;
    const rows = lattice.map((id) => this.w.atoms.get(id)!).filter((x) => Math.abs(x.x - faceX) < 4);
    const liquidTop = region.y + 10;
    let spotY = clamp(ion.y, liquidTop + 30, e.bottom);
    const taken = (y: number) => [...this.w.atoms.values()].some((x) => x.lattice && Math.abs(x.x - (faceX + face * step)) < 4 && Math.abs(x.y - y) < step * 0.8);
    const rowYs = rows.map((x) => x.y).filter((y) => y > liquidTop + 20).sort((p, q2) => Math.abs(p - spotY) - Math.abs(q2 - spotY));
    spotY = rowYs.find((y) => !taken(y)) ?? spotY;
    const spot = { x: faceX + face * step, y: spotY };
    const start = { x: ion.x, y: ion.y };
    // Its water shell stays behind.
    if (this.magnet) {
      const hit = this.drawnHome(comp, [start, spot], 0, 0.5, { x: faceX, y: spotY }, [spot]);
      this.knock(lattice, { x: -face, y: 0 }, hit, 1.4);
    } else if (this.clack) {
      const near = add(spot, scale(norm(sub(start, spot)), Math.min(dist(start, spot), 46)));
      this.moveGroup(this.group(comp), start, [start, near], 0, 0, 0.28);
      this.shed(comp, { x: faceX, y: spotY }, 0.28, 0.5, [spot]);
      this.moveGroup(comp, near, [near, spot], 0, 0.28, 0.48, 1, 'pull');
    } else {
      this.detach(comp);
      this.moveGroup(comp, start, [start, lerpV(start, spot, 0.6), spot], 0, 0, 0.48);
    }
    this.ensureMid();
    const plateAtom = { x: faceX, y: spotY };
    for (let i = 0; i < q; i++) {
      const p0 = add(plateAtom, { x: 0, y: -12 + 10 * i });
      const p1 = add(spot, { x: -face * (r + 4), y: -6 + 8 * i });
      const c = add(lerpV(p0, p1, 0.5), { x: 0, y: -24 - 12 * i });
      const free = { atom: ion.id, plate: name, slot: (this.w.plate[name] ?? 0) - 1 - i, dir: 'fromPlate' as const };
      this.A.arrows.push({ kind: 'single', p0, c, p1, line: this.line, free });
    }
    ion.lp += Math.floor(q / 2);
    ion.rad += q % 2;
    ion.lattice = true;
    this.w.plate[name] -= q;
    lattice.push(ion.id);
    this.A.phase = { b0: 0.5, b1: 0.8, c0: 0.8 };
    this.focus(comp);
  }

  /** bridge Cl- K+ [x2] : salt-bridge ions move in to keep each beaker neutral (anion → left, cation → right). */
  bridgeOp(a: string[]): void {
    const br = this.stage.bridge;
    if (!br) this.fail('bridge는 cell 무대에서 써요.');
    const mult = a.find((x) => /^x\d+$/.test(x));
    const n = mult ? parseInt(mult.slice(1), 10) : 1;
    const [anion, cation] = a.filter((x) => !/^x\d+$/.test(x));
    if (!anion || !cation) this.fail('염다리는 이렇게 적어요: bridge Cl- K+ x2 (음이온은 왼쪽, 양이온은 오른쪽으로)');
    if (formulaCharge(anion) >= 0) this.fail(`${anion}은(는) 음이온이 아니에요. 음이온을 앞에 적어 주세요.`);
    if (formulaCharge(cation) <= 0) this.fail(`${cation}은(는) 양이온이 아니에요. 양이온을 뒤에 적어 주세요.`);
    for (let k = 0; k < n; k++) {
      for (const [f, mouth, regionName] of [
        [anion, br.left, 'left'],
        [cation, br.right, 'right'],
      ] as const) {
        // (Weight: they come out of the tube one after the other.)
        const ids = this.spawn(f, this.autoName(normalizeFormula(f)), false, this.weight ? add(mouth, { x: 0, y: -40 * k }) : mouth);
        for (const id of ids) this.A.appear.add(id);
        const region = this.region(regionName);
        const goal = this.magnet ? this.openSpot(add(mouth, { x: 0, y: 40 }), region, 20, 34, formulaCharge(f)) : this.freePoint(region, 40, 60) ?? randomInRegion(region, this.rng);
        const c = centerOf(this.w, ids);
        if (this.weight) {
          const out = add(mouth, { x: 0, y: this.magnet ? 40 : 14 });
          const t = 0.06 + 0.16 * k;
          if (this.magnet) {
            this.jostle(ids, [c, out, goal], t, 1, null, 0, 0.7);
            this.focusMol(ids);
            continue;
          }
          this.moveGroup(ids, c, [c, out], 0, t, t + 0.12, 1, 'even');
          this.jostle(ids, [out, goal], t + 0.12, 1, region, 0, 0.7);
        }
        else this.moveGroup(ids, c, this.wander(c, goal, region, 0.4), 0, 0.05, 1);
        this.focusMol(ids);
      }
    }
  }

  temperature(op: string, a: string[]): void {
    const r = this.region(a[0] ?? this.stage.defaultRegion);
    this.w.temp[r.name] = op === 'heat' ? 2.6 : 0.4;
  }

  // ------------------------------------------------------------ end of step

  /** 남아 있는 결합으로 연결된 조각을 보존하고 새 결합점만 맞춘다. */
  /**
   * How near two atoms that are about to bond come before they do. Plainly: as near as `plain`.
   * One event (CompileOptions.instant): they stop further off, at 1.4 bond lengths, where each
   * holds against the pull; the bond then closes that gap in the instant, as a magnet takes a piece of iron.
   */
  contact(a: string, b: string, plain: number): number {
    if (!this.instant || ((METALS.has(a) || METALS.has(b)) && !this.magnet)) return plain;
    // (magnet: nothing bonds outward: a metal waits further off than its bond is long too.)
    if (METALS.has(a) || METALS.has(b)) return this.script.steps.some((s) => s.cmds.some((c) => c.op === 'ligand')) ? Math.max(plain, bondLength(a, b, 1) * 1.32) : plain;
    return Math.max(plain, bondLength(a, b, 1) * 1.4);
  }

  /**
   * CompileOptions.follow. Pairs keep as far from each other as they can. An atom with two others in line
   * with it (the C of CO2) that gets a third is no longer in line: what was there is pushed back by the
   * new pair, until the three are evenly spread. When the third goes, the two are in line again.
   */
  openUp(before: World): void {
    for (const id of new Set(this.touched)) {
      const Z = this.w.atoms.get(id);
      if (!Z || !before.atoms.has(id) || METALS.has(Z.el) || Z.lp + Z.rad > 0) continue;
      const was = neighbors(before, id).map((n) => n.id), now = neighbors(this.w, id).map((n) => n.id);
      const kept = now.filter((x) => was.includes(x));
      if (kept.length !== 2) continue;
      const [p, q] = kept;
      const at = (x: string) => angleOf(sub(this.w.atoms.get(x)!, Z));
      const apart = signedAng(at(p), at(q));
      let by: number;
      if (was.length === 2 && now.length === 3 && Math.abs(apart) > (150 * Math.PI) / 180) {
        const inner = Math.abs(signedAng(at(p), at(now.find((x) => !was.includes(x))!)));
        const third = at(now.find((x) => !was.includes(x))!);
        if (Math.min(inner, Math.abs(signedAng(at(q), third))) < Math.PI / 4) continue;
        by = (Math.PI / 6) * -Math.sign(signedAng(at(p), third));
      } else if (was.length === 3 && now.length === 2 && kept.reduce((sum, x) => sum + getBond(this.w, id, x)!.order, 0) >= 4 && Math.abs(apart) < (170 * Math.PI) / 180) {
        by = -Math.sign(apart) * (Math.PI - Math.abs(apart)) / 2;
      } else continue;
      for (const [root, turn] of [[p, by], [q, -by]] as const) {
        const side = [root];
        for (const x of side) for (const n of neighbors(this.w, x)) if (n.id !== id && !side.includes(n.id) && !!getBond(before, x, n.id)) side.push(n.id);
        if (side.includes(root === p ? q : p) || side.some((x) => !before.atoms.has(x))) break;
        for (const x of side) Object.assign(this.w.atoms.get(x)!, add(Z, rotate(sub(this.w.atoms.get(x)!, Z), turn)));
      }
    }
  }

  /**
   * An atom with four bonds has lost one of them and got a new one that comes in between two others (a
   * phosphate that is joined to, or cut from, another): those it keeps go round it, in the order in which
   * they stand, until all four are as far from each other as they can be.
   */
  evenOut(before: World): void {
    for (const id of this.touched) {
      const Z = this.w.atoms.get(id);
      if (!Z || !before.atoms.has(id) || METALS.has(Z.el) || Z.lp + Z.rad > 0) continue;
      const was = neighbors(before, id).map((n) => n.id), now = neighbors(this.w, id).map((n) => n.id);
      const kept = now.filter((x) => was.includes(x)), come = now.find((x) => !was.includes(x));
      if (was.length !== 4 || now.length !== 4 || kept.length !== 3 || !come) continue;
      const at = (x: string) => angleOf(sub(this.w.atoms.get(x)!, Z));
      const round = (x: string) => (at(x) - at(come) + 4 * Math.PI) % (2 * Math.PI);
      const round4 = [0, ...kept.map(round).sort((p, q) => p - q), 2 * Math.PI];
      const wide = this.solo && round4.some((x, i) => i > 0 && x - round4[i - 1] > (130 * Math.PI) / 180);
      if (!this.fifth.has(id) && !wide && kept.every((x) => round(x) > Math.PI / 3 && round(x) < (5 * Math.PI) / 3)) continue;
      const sides = kept.map((root) => {
        const side = [root];
        for (const x of side) for (const n of neighbors(this.w, x)) if (n.id !== id && !side.includes(n.id) && !!getBond(before, x, n.id)) side.push(n.id);
        return side;
      });
      // (Only what is small goes round: a long chain stays, and what comes to it is turned instead.)
      if (sides.some((s, i) => s.length > 3 || s.some((x) => !before.atoms.has(x)) || sides.some((o, j) => j !== i && o.includes(s[0])))) continue;
      kept.map((x, i) => ({ side: sides[i], a: round(x) })).sort((p, q) => p.a - q.a).forEach(({ side, a }, i) => {
        for (const x of side) Object.assign(this.w.atoms.get(x)!, add(Z, rotate(sub(this.w.atoms.get(x)!, Z), ((i + 1) * Math.PI) / 2 - a)));
        side.forEach((x, k) => this.eased.push({ id: x, on: k ? side[0] : id }));
      });
    }
  }

  tightLayout(before: World): void {
    // One event: a bond whose order has changed has the length of its new order (a double bond is
    // shorter than a single one), so that the two atoms spring to it in the instant. The lighter side moves more.
    if (this.instant) for (const [k, b] of this.w.bonds) {
      const was = before.bonds.get(k);
      if (!was || was.order === b.order) continue;
      const P = this.w.atoms.get(b.a)!, Q = this.w.atoms.get(b.b)!;
      const d = dist(P, Q);
      const by = bondLength(P.el, Q.el, b.order) - d;
      if (Math.abs(by) < 0.5 || d < 1) continue;
      const side = (from: string, block: string): string[] | null => {
        const got = new Set([from]);
        const queue = [from];
        for (const id of queue) for (const n of neighbors(this.w, id)) {
          if (n.id === block) { if (id !== from) return null; continue; }
          if (before.atoms.has(n.id) && !got.has(n.id) && !!getBond(before, id, n.id)) { got.add(n.id); queue.push(n.id); }
        }
        return [...got];
      };
      const sp = side(b.a, b.b), sq = side(b.b, b.a);
      if (!sp || !sq) continue;
      const u = norm(sub(Q, P));
      for (const id of sp) shift(this.w.atoms.get(id)!, scale(u, -by * sq.length / (sp.length + sq.length)));
      for (const id of sq) shift(this.w.atoms.get(id)!, scale(u, by * sp.length / (sp.length + sq.length)));
    }
    if (this.follow) this.openUp(before);
    if (this.follow) this.evenOut(before);
    if (this.follow && this.instant) for (const [k, b] of before.bonds) {
      if (this.w.bonds.has(k) || !this.w.atoms.has(b.a) || !this.w.atoms.has(b.b) || this.w.atoms.get(b.a)!.crowd) continue;
      const [p, q] = [component(this.w, b.a), component(this.w, b.b)];
      const weight = (ids: string[]) => ids.reduce((sum, id) => sum + weightOf(this.w.atoms.get(id)!.el), 0);
      if (!p.includes(b.b) && p.length > 3 && q.length > 3) this.cutOff.push(...(weight(p) < weight(q) ? p : q));
    }
    const retained = cloneWorld(this.w);
    for (const key of retained.bonds.keys()) if (!before.bonds.has(key)) retained.bonds.delete(key);
    const groups = allComponents(retained);
    const groupOf = new Map(groups.flatMap((g) => g.map((id) => [id, g] as const)));
    const heavy = (g: string[]) => g.filter((id) => this.w.atoms.get(id)!.el !== 'H').length;
    const pre = new Map([...this.w.atoms].map(([id, a]) => [id, { x: a.x, y: a.y }]));
    for (const comp of allComponents(this.w)) {
      if (!comp.some((id) => this.touched.has(id))) continue;
      const pieces = [...new Set(comp.map((id) => groupOf.get(id)!))];
      pieces.sort((a, b) => heavy(b) - heavy(a) || b.length - a.length);
      const placed = new Set(pieces[0]);
      while (placed.size < comp.length) {
        const join = [...this.w.bonds.values()].find((b) => comp.includes(b.a) && placed.has(b.a) !== placed.has(b.b));
        if (!join) break;
        const outside = placed.has(join.a) ? join.a : join.b;
        const inside = outside === join.a ? join.b : join.a;
        const g = groupOf.get(inside)!;
        this.dock(g, pre, { inside, outside });
        g.forEach((id) => placed.add(id));
      }
    }
    if (this.magnet && this.oneEvent()) {
      this.shareMoves(before, pre);
      this.partBoth(before, pre);
      this.cutOff = [];
      this.fifth.clear();
      this.shapeWater(before);
      return;
    }
    // 완전히 떨어진 조각만 반응면 바깥으로 보낸다. 결합이 남은 분자는 돌리지 않는다.
    for (const g of groups) {
      if (!g.some((id) => this.touched.has(id)) || g.some((id) => this.drift.some((d) => d.ids.includes(id)))) continue;
      if (g.some((id) => neighbors(this.w, id).some((n) => !g.includes(n.id)))) continue;
      const broken = [...before.bonds.values()].find((b) => g.includes(b.a) !== g.includes(b.b) && !this.w.bonds.has(bondKey(b.a, b.b)));
      // (Follow: a water or an ammonia that has come off is thrown off as well, like a single atom.)
      if (!broken || (g.length > 2 && !(this.follow && heavy(g) === 1 && g.length <= 4))) continue;
      const inside = g.includes(broken.a) ? broken.a : broken.b;
      const outside = inside === broken.a ? broken.b : broken.a;
      // (After a snatch the two are already further apart by the gap the atom crossed.)
      const snatched = this.tangible && neighbors(this.w, outside).length > 0 && !neighbors(this.w, outside).some((n) => !!getBond(before, n.id, outside));
      const delta = scale(norm(sub(pre.get(inside)!, pre.get(outside)!)), snatched ? 38 : 60);
      for (const id of g) shift(this.w.atoms.get(id)!, delta);
    }
    this.cutOff = [];
    this.fifth.clear();
    if (this.follow && this.instant) this.partTwo(before);
    this.shapeWater(before);
  }

  /** Whether nothing holds these atoms where they are: no solid, no wall, no enzyme. */
  loose(ids: string[]): boolean {
    const held = new Set([...[...this.w.crystals.values()].flat(), ...this.seated(), ...this.w.sites.flatMap((s) => (s.occupant ? [s.occupant] : []))]);
    return !ids.some((id) => {
      const a = this.w.atoms.get(id)!;
      return a.lattice || a.sei || a.gone || held.has(id) || this.causalMotion.has(id) || !!this.pieceOf(id) || this.w.proteins.some((p) => p.holds && (p.holds.wall === id || p.holds.axle === id));
    });
  }

  /** What a body weighs: all its atoms together (body.ts, weightOf). */
  weigh(ids: string[]): number {
    return ids.reduce((sum, id) => sum + weightOf(this.w.atoms.get(id)!.el), 0);
  }

  /**
   * CompileOptions.magnet: two that take hold of each other draw each other, and each goes by the weight of the other. (The layout has
   * left the one where it was and brought the other all the way.)
   */
  shareMoves(before: World, pre: Map<string, Vec>): void {
    const done = new Set<string>();
    for (const [k, b] of this.w.bonds) {
      if (before.bonds.has(k) || done.has(b.a) || !before.atoms.has(b.a) || !before.atoms.has(b.b)) continue;
      const comp = component(this.w, b.a);
      comp.forEach((id) => done.add(id));
      if (this.drift.some((d) => d.ids.some((id) => comp.includes(id))) || !comp.every((id) => pre.has(id)) || !this.loose(comp)) continue;
      const W = this.weigh(comp);
      const by = comp.reduce((s, id) => add(s, scale(sub(pre.get(id)!, this.w.atoms.get(id)!), weightOf(this.w.atoms.get(id)!.el) / W)), { x: 0, y: 0 });
      if (Math.hypot(by.x, by.y) > 40) continue;
      for (const id of comp) shift(this.w.atoms.get(id)!, by);
    }
  }

  /**
   * CompileOptions.magnet: two that were bonded and are so no more throw each other off, both of them, each by the weight of the
   * other: by the pair that is now the one's own. Two charges of one kind go further; two unlike ones draw each other back.
   */
  partBoth(before: World, pre: Map<string, Vec>): void {
    const at = (id: string) => this.w.atoms.get(id)!;
    const cuts = [...before.bonds].filter(([k, b]) => !this.w.bonds.has(k) && this.w.atoms.has(b.a) && this.w.atoms.has(b.b)).map(([, b]) => b)
      .sort((p, q) => Number(at(p.a).el === 'H' || at(p.b).el === 'H') - Number(at(q.a).el === 'H' || at(q.b).el === 'H'));
    const seen = new Set<string>(), ways = new Map<string, { ids: string[]; by: Vec; back: number }>();
    for (const b of cuts) {
      const [p, q] = [component(this.w, b.a), component(this.w, b.b)];
      const name = [[...p].sort()[0], [...q].sort()[0]].sort().join(' ');
      if (p.includes(b.b) || seen.has(name) || (at(b.a).crowd && at(b.b).crowd)) continue;
      seen.add(name);
      // (What has been let go to carry something off is thrown by itself: condensation.)
      if ([...p, ...q].some((id) => this.drift.some((d) => d.ids.includes(id)))) continue;
      const [mp, mq] = [this.weigh(p), this.weigh(q)], like = componentCharge(this.w, p) * componentCharge(this.w, q);
      // (Two between which an atom has gone over are further apart by its way already.)
      const passed = [b.a, b.b].some((id) => neighbors(before, id).length === 1 && neighbors(this.w, id).length > 0);
      // (Unlike ones draw each other back only where the charges face each other, not round what lies between.)
      const faces = (id: string, comp: string[], to: string) => comp.some((x) => formalCharge(this.w, at(x)) !== 0 && (x === id || at(id).el === 'H' || dist(at(x), at(to)) < dist(at(id), at(to)) + 14));
      const draws = like < 0 && faces(b.a, p, b.b) && faces(b.b, q, b.a);
      const long = draws ? 12 : 84 - (passed ? 16 : 0) + 40 * Math.sqrt(Math.max(0, like));
      const u = norm(sub(pre.get(b.a) ?? at(b.a), pre.get(b.b) ?? at(b.b)));
      for (const [ids, dir, share] of [[p, 1, mq / (mp + mq)], [q, -1, mp / (mp + mq)]] as const) {
        if (!this.loose(ids)) continue;
        const key = [...ids].sort()[0], had = ways.get(key) ?? { ids: [...ids], by: { x: 0, y: 0 }, back: 0 };
        had.back += draws ? 44 * clamp(share, 0.12, 0.85) : 0;
        had.by = add(had.by, scale(u, dir * long * clamp(share, 0.12, 0.85)));
        ways.set(key, had);
      }
    }
    for (const { ids, by, back } of ways.values()) {
      const far = Math.min(Math.hypot(by.x, by.y), 130);
      if (far + back >= 5) this.drift.push({ ids, from: sub(centerOf(this.w, ids), scale(norm(by), 10)), plain: true, far, light: true, back });
    }
  }

  /** The other H of a water that is being made goes to where the shape of a water has it. */
  shapeWater(before: World): void {
    for (const d of this.drift) {
      if (d.plain) continue;
      const oxygen = d.ids.find((id) => this.w.atoms.get(id)!.el === 'O');
      if (!oxygen) continue;
      const original = neighbors(before, oxygen).find((n) => d.ids.includes(n.id));
      const received = neighbors(this.w, oxygen).find((n) => n.id !== original?.id);
      if (!original || !received) continue;
      const O = this.w.atoms.get(oxygen)!;
      const angle = angleOf(sub(this.w.atoms.get(received.id)!, O));
      const H = this.w.atoms.get(original.id)!;
      // (One event: the water has its shape at once, so its other H goes to the side where there is room for it.)
      const room = (a: number) => {
        const p = add(O, fromAngle(a, dist(H, O)));
        return Math.min(...[...this.w.atoms.values()].filter((x) => !x.crowd && !x.gone && !d.ids.includes(x.id)).map((x) => dist(x, p) - element(x.el).r));
      };
      const bend = 104.5 * Math.PI / 180;
      let targetAngle = this.instant && room(angle + bend) > room(angle - bend) ? angle + bend : angle - bend;
      if (this.solo) {
        // (On the side on which it is already, if there is room: round the other way it would have to pass the pairs that have just come to rest.)
        const off = scale(norm(sub(centerOf(this.w, d.ids), d.from)), d.far ?? 60);
        const roomThere = (a: number) => {
          const p = add(add(O, fromAngle(a, dist(H, O))), off);
          return Math.min(...[...this.w.atoms.values()].filter((x) => !x.crowd && !x.gone && !d.ids.includes(x.id)).map((x) => dist(x, p) - element(x.el).r));
        };
        const near = [angle + bend, angle - bend].sort((p, q) => Math.abs(signedAng(angleOf(sub(H, O)), p)) - Math.abs(signedAng(angleOf(sub(H, O)), q)))[0];
        targetAngle = roomThere(near) > 12 ? near : near === angle + bend ? angle - bend : angle + bend;
      }
      this.waterTurns.push({ oxygen, hydrogen: H.id, angle: signedAng(angleOf(sub(H, O)), targetAngle) });
      Object.assign(H, add(O, fromAngle(targetAngle, dist(H, O))));
    }
  }

  /**
   * A bond that has broken between what are now two molecules (a hydrolysis): the lighter of them is
   * thrown off, like anything a reaction lets go. Left where they were they would look bonded still.
   * It goes straight out from the break, or as near to that as there is room.
   */
  partTwo(before: World): void {
    for (const [k, b] of before.bonds) {
      if (this.w.bonds.has(k) || !this.w.atoms.has(b.a) || !this.w.atoms.has(b.b)) continue;
      const [p, q] = [component(this.w, b.a), component(this.w, b.b)];
      const at = (id: string) => this.w.atoms.get(id)!;
      const gap = (x: Vec & { el: string }, y: Vec & { el: string }) => dist(x, y) - element(x.el).r - element(y.el).r;
      if (p.includes(b.b) || at(b.a).crowd || at(b.b).crowd || gap(at(b.a), at(b.b)) > 24) continue;
      if ([...p, ...q].some((id) => at(id).lattice || this.drift.some((d) => d.ids.includes(id)))) continue;
      const weight = (ids: string[]) => ids.reduce((sum, id) => sum + (at(id).el === 'H' ? 0.15 : 1), 0);
      const [ids, own, other] = weight(p) < weight(q) ? [p, b.a, b.b] : [q, b.b, b.a];
      const out = angleOf(sub(at(own), at(other)));
      const rest = [...this.w.atoms.values()].filter((x) => !x.crowd && !x.gone && !ids.includes(x.id));
      let best = { cost: Infinity, ang: out };
      for (let i = 0; i < 25; i++) {
        const ang = out + (((i % 2 ? 1 : -1) * Math.ceil(i / 2)) * Math.PI) / 18;
        const by = fromAngle(ang, 60);
        let cost = 12 * Math.abs(ang - out);
        for (const id of ids) {
          const to = add(at(id), by);
          for (const x of rest) cost += Math.max(0, 14 - gap({ ...to, el: at(id).el }, x)) * 3;
          cost += Math.max(0, 30 - Math.min(to.x, this.stage.width - to.x, to.y, this.stage.height - to.y));
        }
        if (cost < best.cost - 1e-6) best = { cost, ang };
      }
      this.drift.push({ ids, from: sub(centerOf(this.w, ids), fromAngle(best.ang, 10)), plain: true, off: other });
    }
  }

  /**
   * CompileOptions.intact. The atoms on one atom that cannot be told apart (its H) end each at the place
   * nearest to where it is when the reaction happens: the one that has just come stays on the side it came
   * from, and the others make room. (Which of them is where makes no difference to the molecule.)
   */
  nearestPlaces(before: World, start: Map<string, Vec>): { id: string; on: string }[] {
    const moved: { id: string; on: string }[] = [];
    const turning = new Set([...this.waterTurns.map((x) => x.hydrogen), ...this.dockTurns.flatMap((d) => d.ids)]);
    for (const P of this.w.atoms.values()) {
      if (P.crowd || P.lattice || !before.atoms.has(P.id) || !this.touched.has(P.id)) continue;
      const now = neighbors(this.w, P.id).map((n) => n.id);
      const come = now.find((x) => !getBond(before, P.id, x) && before.atoms.has(x) && neighbors(this.w, x).length === 1);
      if (!come) continue;
      const same = this.equals(come, P.id).filter((x) => before.atoms.has(x));
      if (same.length < 2 || same.length > 4 || same.some((x) => turning.has(x))) continue;
      const at = (x: string) => start.get(x) ?? before.atoms.get(x)!;
      // How far the molecule itself has turned meanwhile, by what else is bonded to P.
      const rest = now.find((x) => !same.includes(x) && !!getBond(before, P.id, x));
      const turn = rest ? signedAng(angleOf(sub(at(rest), at(P.id))), angleOf(sub(this.w.atoms.get(rest)!, P))) : 0;
      const from = same.map((x) => angleOf(sub(at(x), at(P.id))) + turn);
      const places = same.map((x) => ({ x: this.w.atoms.get(x)!.x, y: this.w.atoms.get(x)!.y }));
      let best = { cost: Infinity, order: [] as number[] };
      const go = (order: number[], cost: number) => {
        if (cost >= best.cost - 1e-6) return;
        if (order.length === same.length) best = { cost, order };
        else places.forEach((p, i) => order.includes(i) || go([...order, i], cost + signedAng(from[order.length], angleOf(sub(p, P))) ** 2));
      };
      go([], 0);
      same.forEach((x, i) => Object.assign(this.w.atoms.get(x)!, places[best.order[i]]));
      for (const x of same) if (x !== come) moved.push({ id: x, on: P.id });
    }
    return moved;
  }

  /** Whether pairs change hands in this step, all in one instant (CompileOptions.instant). */
  oneEvent(): boolean {
    const A = this.A;
    return this.instant && !!A.phase && (A.arrows.some((ar) => ar.kind === 'pair' && ar.src && ar.dst) || !!A.shifts?.length
      || A.arrows.some((ar) => ar.kind === 'single' && ar.src && ar.dst && (ar.src.kind === 'bond' || ar.dst.kind === 'bond')));
  }

  /**
   * CompileOptions.even. Each of `parts` of the step gets as many seconds as it says, and the step is so much longer. All that has been
   * laid out in the step keeps its own pace, before and after them. What is on its way right through one of them has nothing to do with
   * what happens there: it goes on, a little slower, and does not wait. Gives back where a moment of the step is now.
   */
  makeTime(parts: { from: number; to: number; seconds: number }[]): (t: number) => number {
    const A = this.A, D = A.duration;
    const more = parts.map((p) => Math.max(0, p.seconds - (p.to - p.from) * D)), all = D + more.reduce((s, x) => s + x, 0);
    const now = (t: number) => (t * D + parts.reduce((s, p, i) => s + more[i] * clamp((t - p.from) / Math.max(1e-9, p.to - p.from), 0, 1), 0)) / all;
    const through = (a: number, b: number) => parts.some((p) => a < p.from - 1e-6 && b > p.to + 1e-6);
    const map = (a: number, b: number) => (through(a, b) ? (t: number) => (t <= a || t >= b ? now(t) : lerp(now(a), now(b), (t - a) / (b - a))) : now);
    const done = new Set<string>();
    for (const id of A.tracks.keys()) {
      if (done.has(id)) continue;
      const ids = (this.w.atoms.has(id) ? component(this.w, id) : [id]).filter((x) => A.tracks.has(x));
      ids.forEach((x) => done.add(x));
      let [a, b] = [1, 0];
      for (const x of ids) {
        const tr = A.tracks.get(x)!;
        for (let i = 1; i < tr.length; i++) if (dist(tr[i - 1], tr[i]) > 1e-3) [a, b] = [Math.min(a, tr[i - 1].t), Math.max(b, tr[i].t)];
      }
      const to = map(a, b);
      for (const x of ids) A.tracks.set(x, A.tracks.get(x)!.map((k) => ({ ...k, t: to(k.t) })));
    }
    const both = <T extends { t0: number; t1: number }>(x: T): void => { const to = map(x.t0, x.t1); [x.t0, x.t1] = [to(x.t0), to(x.t1)]; };
    [...A.photons, ...A.flows, ...A.wires, ...A.bubbles].forEach(both);
    for (const x of [...A.events, ...A.tally, ...this.knocks, ...this.turnsInto]) x.t = now(x.t);
    for (const x of A.stages ?? []) x.from = now(x.from);
    for (const x of A.turns ?? []) x.at = x.at.map(now);
    for (const x of A.left ?? []) Object.assign(x, { from: now(x.from), ...(x.to === undefined ? {} : { to: now(x.to) }), keys: x.keys.map((k) => ({ ...k, t: now(k.t) })) });
    for (const x of this.swims) [x.from, x.to] = [now(x.from), now(x.to)];
    for (const d of this.draws) {
      [d.from, d.to] = [now(d.from), now(d.to)];
      d.waters.forEach(both);
    }
    for (const l of this.leans) {
      const at = l.at;
      const was = (t: number) => { let [lo, hi] = [0, 1]; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (now(m) < t) lo = m; else hi = m; } return (lo + hi) / 2; };
      l.at = (t) => at(was(t));
    }
    for (const l of this.recoil) l.hit = now(l.hit);
    if (A.strike !== undefined) A.strike = now(A.strike);
    if (this.firstHit < 1) this.firstHit = now(this.firstHit);
    if (A.phase) A.phase = { b0: now(A.phase.b0), b1: now(A.phase.b1), c0: now(A.phase.c0), ...(A.phase.c1 === undefined ? {} : { c1: now(A.phase.c1) }) };
    A.duration = all;
    return now;
  }

  /** CompileOptions.even. The one event of this step has the time in which it can be followed: `one` seconds for each pair, and the whole row takes `turns` times as long. Gives back how much of the step the old one is. */
  eventHasTime(one: number, turns: number): number {
    const A = this.A, P = A.phase!, D = A.duration, K = this.reachBy, was = P.b1 - P.b0, long = Math.min(was, 0.27);
    P.b1 = P.b0 + long;
    if (P.c1 !== undefined) P.c1 -= was - long;
    P.c0 = Math.max(P.b1, P.c0 - (was - long));
    const { b0, b1 } = P, at = (f: number) => b0 + long * f;
    const now = this.makeTime([{ from: at(K.snap), to: at(K.hit), seconds: one * turns }]);
    const part = (f: number) => (now(at(f)) - now(b0)) / (now(b1) - now(b0));
    A.even = { start: part(K.start), snap: part(K.snap), hit: part(K.hit), turns };
    return D / A.duration;
  }

  /** CompileOptions.even. The same for single electrons that leap one after another, each on its own: from atom to atom, or between an atom and an electrode. */
  leapsHaveTime(): void {
    const A = this.A, P = A.phase;
    if (!P || this.oneEvent()) return;
    const per = new Map<string, number>();
    for (const ar of A.arrows) if (ar.kind === 'single' && ar.src && ar.dst && ar.src.kind !== 'bond' && ar.dst.kind === 'atom' && ar.dst.a !== ar.src.a) per.set(ar.src.a, (per.get(ar.src.a) ?? 0) + 1);
    const n = per.size ? Math.max(...per.values()) : A.arrows.filter((ar) => ar.free && !(ar.src && ar.dst)).length;
    if (!n) return;
    const long = (P.b1 - P.b0) / n, [wait, land] = [0.8 * HOP_WAIT, 0.8], { b0 } = P;
    const now = this.makeTime(Array.from({ length: n }, (_, i) => ({ from: b0 + long * (i + wait), to: b0 + long * (i + land), seconds: SEEN_LEAP })));
    const part = (f: number) => (now(b0 + long * f) - now(b0)) / (now(b0 + long) - now(b0));
    A.leap = { n, wait: part(wait), land: part(land) };
  }

  /** 접근 경로 뒤에 반응을 잇는다. H 전달과 완성된 물 이동은 서로 다른 구간이다. */
  tightMotion(before: World, start: Map<string, Vec>): void {
    const A = this.A;
    if (this.even) this.leapsHaveTime();
    if (A.phase) {
      A.phase.c0 = Math.max(A.phase.c0, A.phase.b1);
      if (this.drift.some((d) => !d.light)) A.phase.c1 = Math.max(A.phase.c0 + 0.12, 0.70);
    }
    let aside: { id: string; on: string }[] = [];
    // (Two that are both + or both −, once nothing holds them together, throw each other further off.)
    for (const d of this.drift) if (d.off) d.far = 60 + 45 * Math.sqrt(Math.max(0, componentCharge(this.w, component(this.w, d.ids[0])) * componentCharge(this.w, component(this.w, d.off))));
    if (this.intact && A.phase) {
      aside = [...this.eased, ...this.nearestPlaces(before, start)];
      // An atom that is left alone keeps what it got of its last bond on the side where that bond was.
      for (const id of this.touched) {
        const [was, is] = [before.atoms.get(id), this.w.atoms.get(id)];
        const old = was ? neighbors(before, id).map((n) => n.id) : [];
        if (!was || !is || is.crowd || is.lattice || METALS.has(is.el) || old.length !== 1 || neighbors(this.w, id).length || is.lp + is.rad === 0) continue;
        const at = (x: string) => start.get(x) ?? before.atoms.get(x)!;
        // (Two that share out a pair one by one: each electron on its own side of the line between them, or they would lie on each other.)
        const split = is.rad > was.rad ? A.arrows.find((ar) => ar.kind === 'single' && ar.src?.kind === 'bond' && [ar.src.a, ar.src.b].includes(id) && [ar.src.a, ar.src.b].includes(old[0]) && ar.dst?.kind === 'atom') : undefined;
        const aside = split ? 0.32 * (split.dst!.a === [id, old[0]].sort()[0] ? 1 : -1) : 0;
        this.turnElectrons(id, angleOf(sub(at(old[0]), at(id))) + aside, is.rad > was.rad);
      }
    }
    const handed = new Map<string, string>();
    if (A.phase) for (const id of before.atoms.keys()) {
      const was = neighbors(before, id).map((n) => n.id);
      const now = neighbors(this.w, id).map((n) => n.id);
      if (was.length && now.length && !now.some((n) => was.includes(n))) handed.set(id, now[0]);
    }
    // A hand-over by reach is quick: reaching, snapping across and settling take about three
    // quarters of a second, and what it sets off (the ion left behind going its way) follows at once.
    // One event (CompileOptions.instant): the same for every step in which pairs change hands.
    const event = this.oneEvent();
    if (this.instant && A.phase) A.instant = this.reach || 'firm';
    const chained = this.follow && event ? [...A.arrows.flatMap((ar) => (ar.src && ar.dst ? [{ src: ar.src, dst: ar.dst }] : [])), ...(A.shifts ?? [])] : [];
    const row = chainOf(chained, (id) => this.w.atoms.get(id)?.el === 'H');
    const lastInRow = Math.max(0, ...row);
    if (lastInRow > 0) A.chain = row;
    const next = this.solo ? NEXT_SOLO : NEXT_AT;
    if (lastInRow > 0 && this.solo) A.next = next;
    /** (flow) The place in the row of the pair that lets `id` go: the one that leaves its bond to an atom it is no longer bonded to. */
    const letBy = (id: string): number | undefined => {
      const ranks = chained.flatMap((m, i) => (m.src.kind === 'bond' && [m.src.a, m.src.b].includes(id) && !(m.dst.kind === 'bond' ? [m.dst.a, m.dst.b] : [m.dst.a]).includes(id) && !this.w.bonds.has(bondKey(m.src.a, m.src.b!)) ? [row[i]] : []));
      return ranks.length ? Math.max(...ranks) : undefined;
    };
    /** (even) The seconds of the step as it was laid out, over those that it has now. */
    const less = this.even && event ? this.eventHasTime(SEEN_SOLO, 1 + lastInRow * next) : 1;
    /** (flow) When the last bond that breaks in this event has let go, as a part of its window. */
    const parted = this.flow && event ? chained.flatMap((m, i) => (m.src.kind === 'bond' && !this.w.bonds.has(bondKey(m.src.a, m.src.b!)) ? [{ ids: [m.src.a, m.src.b!], f: momentOf(GIVES, this.reachBy, row[i], lastInRow, next) }] : [])) : [];
    const lets = parted.length ? Math.max(...parted.map((x) => x.f)) : undefined;
    if ((this.reach && A.phase && handed.size && !A.shifts?.length && !this.drift.some((d) => !d.light)) || (event && A.phase)) {
      const was = A.phase.b1 - A.phase.b0;
      const now = A.even ? was : Math.min(was, 0.27);
      A.phase.b1 = A.phase.b0 + now;
      // Stiff: what the hand-over sets off starts the moment the atom lands, like something let go under tension.
      // (even: the moment it lands, and not that in which it is let go: until then the way is its own.)
      const lands = lets !== undefined && A.even ? lets + landsAt(this.reachBy, 0, lastInRow, next) - momentOf(GIVES, this.reachBy, 0, lastInRow, next) : lets;
      A.phase.c0 = this.stiff ? A.phase.b0 + now * (lands ?? this.reachBy.hit) : A.phase.b1;
      if (A.phase.c1 !== undefined) A.phase.c1 = Math.max(A.phase.c0 + 0.2 * less, A.phase.c1 - (was - now) - (A.phase.b1 - A.phase.c0));
    }
    // (Weight: where nothing changes hands, room is made when the first thing arrives that needs it, not before.)
    const c0 = A.phase?.c0 ?? (this.weight ? Math.min(A.strike ?? 1, this.firstHit, 0.72) : 0), c1 = A.phase?.c1 ?? 1;
    /** The part of the step in which its time is shown slowly, so that the reaction can be seen. */
    const instant = event ? [{ from: A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * this.reachBy.snap, to: A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * this.reachBy.hit, seconds: (this.solo ? SEEN_SOLO : this.intact ? SEEN_WHOLE : SEEN) * (1 + lastInRow * next) }] : [];
    if (A.even) instant[0].seconds = (instant[0].to - instant[0].from) * A.duration;
    // (magnet: the time, in seconds, by which what is pushed or drawn in the instant goes its way: what is shown slowly has to be seen to move.)
    const clock = this.magnet && event && !this.even ? slowed({ duration: A.duration, slow: instant }) : (t: number) => t * A.duration;
    this.clock = clock;
    this.thrownOff = new Set(this.magnet && event ? this.drift.flatMap((d) => d.ids) : []);
    this.slowEnd = instant.length && !this.even ? instant[0].to + 0.004 : 0;
    const prefix = new Map([...A.tracks].map(([id, tr]) => [id, tr.map((k) => ({ ...k }))]));
    // One event: the atoms of a molecule in which a bond is new, or has changed its order, are at
    // their new places in the instant (they clack to the new distance and ring a little), by the
    // clock of the pairs. Not a molecule that has far to go: that one is moved as before.
    const clack = new Set<string>();
    /** (solo) The place in the row of the pair that brings the atoms of a molecule together: they come with it, not over the whole of the event. */
    const with_ = new Map<string, number>();
    /** (flow) The place in the row of the pair that held them where they were: they come when that lets go. */
    const heldBy = new Map<string, number>();
    if (event) {
      const done = new Set<string>();
      for (const [k, b] of this.w.bonds) {
        if ((before.bonds.get(k)?.order ?? 0) === b.order || done.has(b.a)) continue;
        const comp = component(this.w, b.a);
        comp.forEach((x) => done.add(x));
        if (this.solo && lastInRow) {
          const made = chained.map((m, i) => ({ m, rank: row[i] })).filter(({ m }) => [m.dst, m.src].some((e) => e.kind === 'bond' && comp.includes(e.a) && comp.includes(e.b!)));
          const joins = made.filter(({ m }) => m.dst.kind === 'bond' && comp.includes(m.dst.a) && comp.includes(m.dst.b!));
          const rank = Math.min(...(joins.length ? joins : made).map((x) => x.rank));
          if (Number.isFinite(rank)) comp.forEach((x) => with_.set(x, rank));
          const held = this.flow ? chained.flatMap((m, i) => (m.src.kind === 'bond' && row[i] >= rank && comp.includes(m.src.a) !== comp.includes(m.src.b!) ? [row[i]] : [])) : [];
          if (held.length) comp.forEach((x) => heldBy.set(x, Math.min(...held)));
        }
        const body = comp.filter((x) => before.atoms.has(x) && !handed.has(x) && !this.causalMotion.has(x));
        if (body.every((x) => dist(start.get(x)!, this.w.atoms.get(x)!) < (heldBy.has(x) ? (this.w.atoms.get(x)!.el === 'H' ? 90 : 60) : 30) && !(prefix.get(x) && prefix.get(x)!.at(-1)!.t > A.phase!.b0 + 1e-6))) body.forEach((x) => this.eased.some((e) => e.id === x) || clack.add(x));
      }
    }
    // The moments of the change window (0..1) at which a path is laid down; most of them in the instant, which is shown slowly.
    const K = this.reachBy;
    const evenly = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / n);
    const moments = this.follow ? [...evenly(0, K.snap, 120), ...evenly(K.snap, K.hit, 160), ...evenly(K.hit, 1, 160), 1] : [...evenly(0, 1, 400), 1];
    const clackTrack = (id: string, at: (f: number, t: number) => Vec, end: Vec): void => {
      const { b0, b1 } = A.phase!;
      const old = prefix.get(id);
      const tr: Keyframe[] = old ? old.filter((k) => k.t < b0) : [{ t: 0, x: before.atoms.get(id)!.x, y: before.atoms.get(id)!.y }];
      const rank = with_.get(id), held = heldBy.get(id);
      const gone = (f: number) => (held !== undefined ? freedAt(f, K, held, lastInRow, next) : reachAt(rank === undefined ? f : inTurn(f, K, rank, lastInRow, next), K));
      for (const f of moments) tr.push({ t: b0 + (b1 - b0) * f, ...at(gone(f), b0 + (b1 - b0) * f) });
      if (b1 < 1) tr.push({ t: 1, ...end });
      A.tracks.set(id, tr);
    };
    // (CompileOptions.weight: how far a molecule is set going decides how long the water takes to stop it, the same for all its atoms.)
    const paces = new Map<string, Pace>();
    const setGoing = (id: string): Pace => {
      const known = paces.get(id);
      if (known) return known;
      const comp = component(this.w, id);
      const way = Math.max(...comp.map((x) => (start.has(x) ? dist(start.get(x)!, this.w.atoms.get(x)!) : 0)));
      const f = this.pace('push', way, (c1 - c0) * A.duration);
      comp.forEach((x) => paces.set(x, f));
      return f;
    };
    for (const [id, at] of this.w.atoms) {
      const b = before.atoms.get(id);
      if (!b || handed.has(id)) continue;
      if (this.causalMotion.has(id)) continue;
      const old = prefix.get(id);
      const p = start.get(id)!;
      const end = { x: at.x, y: at.y };
      if (!old && dist(b, end) < 1e-9) continue;
      if (clack.has(id)) {
        // (flow: an H goes round the atom it is bonded to, which comes along at the same moment.)
        const [was, now] = [neighbors(before, id), neighbors(this.w, id)];
        const on = heldBy.has(id) && at.el === 'H' && was.length === 1 && now.length === 1 && was[0].id === now[0].id && clack.has(now[0].id) ? now[0].id : undefined;
        if (on) {
          const [c0, c1] = [start.get(on)!, this.w.atoms.get(on)!];
          const [v0, v1] = [sub(p, c0), sub(end, c1)];
          const turn = signedAng(angleOf(v0), angleOf(v1)), [r0, r1] = [Math.hypot(v0.x, v0.y), Math.hypot(v1.x, v1.y)];
          clackTrack(id, (f) => add(lerpV(c0, c1, f), scale(fromAngle(angleOf(v0) + turn * f), lerp(r0, r1, f))), end);
        } else clackTrack(id, (f) => lerpV(p, end, f), end);
        continue;
      }
      if (old && old.at(-1)!.t > c0 + 1e-6) {
        // 전체 단계 경로를 유지하면서 끝점 보정도 같은 완만한 시간 곡선으로 더한다.
        const correction = sub(end, old.at(-1)!);
        const own = this.weight && dist(p, end) > 0.5 ? setGoing(id) : null;
        const tr = old.map((k) => ({ ...k, ...add(k, scale(correction, own ? own((k.t - c0) / Math.max(1e-9, c1 - c0)) : gentle(k.t / old.at(-1)!.t))) }));
        if (own && tr.at(-1)!.t < 1) for (let t = tr.at(-1)!.t + 0.01; t < 1; t += 0.01) tr.push({ t, ...add(old.at(-1)!, scale(correction, own((t - c0) / Math.max(1e-9, c1 - c0)))) });
        if (tr.at(-1)!.t < 1) tr.push({ t: 1, ...end });
        A.tracks.set(id, tr);
      } else {
        const tr = old ? old.filter((k) => k.t < c0) : [{ t: 0, x: b.x, y: b.y }];
        // With `tangible`: what the change sets moving starts at once and is slowed by the water.
        const settle = this.weight ? setGoing(id) : this.tangible && A.phase ? pushed : gentle;
        for (let i = 0; i <= 80; i++) {
          const q = lerpV(p, end, settle(i / 80));
          tr.push({ t: c0 + (c1 - c0) * i / 80, ...q });
        }
        if (c1 < 1) tr.push({ t: 1, ...end });
        A.tracks.set(id, tr);
      }
    }
    for (const { ids, pivot, angle } of this.dockTurns) {
      const centerAt = (t: number) => A.tracks.has(pivot) ? trackPos(A.tracks.get(pivot)!, t) : this.w.atoms.get(pivot)!;
      for (const id of ids) {
        if (id === pivot) continue;
        const off = sub(start.get(id)!, start.get(pivot)!);
        const initial = before.atoms.get(id)!;
        const end = this.w.atoms.get(id)!;
        if (clack.has(id) && clack.has(pivot)) {
          clackTrack(id, (f, t) => add(centerAt(t), rotate(off, angle * f)), { x: end.x, y: end.y });
          continue;
        }
        const tr = prefix.get(id)?.filter((k) => k.t < c0) ?? [{ t: 0, x: initial.x, y: initial.y }];
        for (let i = 0; i <= 160; i++) {
          const t = c0 + (c1 - c0) * i / 160;
          tr.push({ t, ...add(centerAt(t), rotate(off, angle * gentle(i / 160))) });
        }
        tr.push({ t: 1, x: end.x, y: end.y });
        A.tracks.set(id, tr);
      }
    }
    this.dockTurns = [];
    // (An atom that makes room goes round the atom it is bonded to, at the length of its bond, not straight across.)
    /** (flow) Those that make room on an atom that comes over in the event: they come with it as they stood, and go round once the old bond has let go. */
    const along = new Set<string>();
    for (const { id, on } of aside) {
      if (this.flow && !clack.has(id) && (clack.has(on) || along.has(on)) && A.tracks.has(on) && this.eased.some((e) => e.id === id)) {
        along.add(id);
        const { b0 } = A.phase!, by = A.tracks.get(on)!, end = this.w.atoms.get(id)!;
        const [v0, v1] = [sub(start.get(id)!, start.get(on)!), sub(end, this.w.atoms.get(on)!)];
        const turn = signedAng(angleOf(v0), angleOf(v1)), [r0, r1] = [Math.hypot(v0.x, v0.y), Math.hypot(v1.x, v1.y)];
        const settle = this.weight ? setGoing(id) : this.tangible ? pushed : gentle;
        const old = prefix.get(id);
        const own: Keyframe[] = old ? old.filter((k) => k.t < b0) : [{ t: 0, x: before.atoms.get(id)!.x, y: before.atoms.get(id)!.y }];
        const put = (t: number, u: number) => own.push({ t, ...add(trackPos(by, t), scale(fromAngle(angleOf(v0) + turn * u), lerp(r0, r1, u))) });
        for (const m of moments) { const t = b0 + (A.phase!.b1 - b0) * m; if (t < c0) put(t, 0); }
        for (let i = 0; i <= 160; i++) put(c0 + ((c1 - c0) * i) / 160, settle(i / 160));
        if (c1 < 1) own.push({ t: 1, x: end.x, y: end.y });
        A.tracks.set(id, own);
        continue;
      }
      const tr = A.tracks.get(id);
      if (!tr) continue;
      const at = (t: number) => (A.tracks.has(on) ? trackPos(A.tracks.get(on)!, t) : this.w.atoms.get(on)!);
      const [r0, r1] = [dist(start.get(id)!, start.get(on)!), dist(this.w.atoms.get(id)!, this.w.atoms.get(on)!)];
      const [p, q] = [start.get(id)!, this.w.atoms.get(id)!];
      const way = Math.max(1e-6, dist(p, q));
      A.tracks.set(id, tr.map((k) => {
        if (k.t < A.phase!.b0 || k.t >= 1) return k;
        const c = at(k.t);
        const off = sub(k, c);
        const far = Math.hypot(off.x, off.y);
        return far < 1 ? k : { ...k, ...add(c, scale(off, lerp(r0, r1, clamp(dist(p, k) / way, 0, 1)) / far)) };
      }));
    }
    // (whole: what is let go while the reaction goes on is pushed off then and there, as far as the pair between the two needs room.
    // What it holds, and what is coming to it, goes by it; it is on its way for good once its last bond has let go.)
    const recoils = new Map<string, Vec>();
    const pushedAt = new Map<{ ids: string[] }, number>();
    // (magnet: what is let go while it still has an atom to take is drawn round to that: from when, until when.)
    const drawnRound = new Map<{ ids: string[] }, { go: number; there: number; kick: number }>();
    if (this.whole && event) for (const d of this.drift) {
      const cuts = parted.filter((x) => d.ids.includes(x.ids[0]) !== d.ids.includes(x.ids[1])).sort((p, q) => p.f - q.f);
      const cut = cuts.find((x) => x.ids.every((id) => start.has(id) && !handed.has(id)));
      if (!cut || Math.max(...parted.filter((x) => x.ids.some((id) => d.ids.includes(id))).map((x) => x.f)) - cut.f < 0.002) continue;
      const { b0, b1 } = A.phase!;
      const [own, other] = d.ids.includes(cut.ids[0]) ? cut.ids : [cut.ids[1], cut.ids[0]];
      const go = b0 + (b1 - b0) * cut.f, across = momentOf(GIVES + ACROSS, this.reachBy, 0, lastInRow, next) - momentOf(GIVES, this.reachBy, 0, lastInRow, next);
      const spot = (id: string, t: number): Vec => (A.tracks.has(id) ? trackPos(A.tracks.get(id)!, t) : this.w.atoms.get(id)!);
      const line = sub(spot(own, go), spot(other, go));
      const room = element(this.w.atoms.get(own)!.el).r + element(this.w.atoms.get(other)!.el).r + PAIR_ROOM;
      const off = scale(norm(line), clamp(room - Math.hypot(line.x, line.y), 0, 14));
      const takes = this.magnet ? d.ids.find((id) => handed.has(id) && d.ids.includes(handed.get(id)!) && letBy(id) !== undefined) : undefined;
      if (takes) {
        const there = b0 + (b1 - b0) * landsAt(this.reachBy, letBy(takes)!, lastInRow, next), by = handed.get(takes)!;
        // The push takes it by the atom that was held, off its middle: it is kicked round, until the electrons on its free side are drawn to the atom.
        const own = d.ids.filter((id) => before.atoms.has(id) && !handed.has(id)), W = this.weigh(own), n = norm(line);
        const c = own.reduce((s, id) => add(s, scale(spot(id, go), weightOf(this.w.atoms.get(id)!.el) / W)), { x: 0, y: 0 }), arm = sub(spot(cut.ids.find((id) => d.ids.includes(id))!, go), c);
        drawnRound.set(d, { go, there, kick: (arm.x * n.y - arm.y * n.x < 0 ? -1 : 1) * KICK });
        // It springs off a little further than its pair needs, and is drawn back, round and over to the atom, which comes to it.
        const spring = scale(norm(line), Math.max(9, Math.hypot(off.x, off.y) + 3));
        const to = sub(spot(takes, go), add(spot(by, go), spring)), gap = Math.hypot(to.x, to.y) - dist(this.w.atoms.get(takes)!, this.w.atoms.get(by)!);
        const over = scale(norm(to), clamp(0.4 * gap, 0, 9));
        const [s0, s1] = [clock(go), clock(there)];
        pushedAt.set(d, go);
        for (const id of d.ids) {
          if (!before.atoms.has(id)) continue;
          recoils.set(id, add(spring, over));
          if (handed.has(id)) continue;
          const was = A.tracks.get(id) ?? [{ t: 0, x: before.atoms.get(id)!.x, y: before.atoms.get(id)!.y }];
          const ts = [...new Set([...was.map((k) => k.t), ...moments.map((f) => b0 + (b1 - b0) * f), 1])].filter((t) => t > go).sort((p, q) => p - q);
          const u = (t: number) => carried(clock(t) - s0, 0.075, 0.03), v = (t: number) => Math.pow(clamp((clock(t) - s0) / Math.max(1e-6, s1 - s0), 0, 1), 2.4);
          A.tracks.set(id, [...was.filter((k) => k.t < go), { t: go, ...trackPos(was, go) }, ...ts.map((t) => ({ t, ...add(trackPos(was, t), add(scale(spring, u(t)), scale(over, v(t)))) }))]);
        }
        continue;
      }
      if (Math.hypot(off.x, off.y) < 0.5) continue;
      pushedAt.set(d, go);
      for (const id of d.ids) {
        if (!before.atoms.has(id)) continue;
        recoils.set(id, off);
        if (handed.has(id)) continue;
        const was = A.tracks.get(id) ?? [{ t: 0, x: before.atoms.get(id)!.x, y: before.atoms.get(id)!.y }];
        const ts = [...new Set([...was.map((k) => k.t), ...moments.map((f) => b0 + (b1 - b0) * f), 1])].filter((t) => t > go).sort((p, q) => p - q);
        const u = (t: number) => 1 - Math.pow(1 - clamp((t - go) / Math.max(1e-9, (b1 - b0) * across), 0, 1), 3);
        A.tracks.set(id, [...was.filter((k) => k.t < go), { t: go, ...trackPos(was, go) }, ...ts.map((t) => ({ t, ...add(trackPos(was, t), scale(off, u(t))) }))]);
      }
    }
    for (const l of this.leans.splice(0)) this.sway(l.ids.filter((id) => this.w.atoms.has(id)), l.at);
    for (const l of this.recoil.splice(0)) this.knock(l.ids.filter((id) => this.w.atoms.has(id)), l.dir, l.hit, 1.8);
    // (even: they lean in until the first of the old bonds gives, not only until the first pair sets off.)
    if (this.magnet && event) this.strain(before, chained.filter((_, i) => row[i] === 0), this.even ? Math.min(...parted.map((x) => x.f), momentOf(0.7, this.reachBy, 0, lastInRow, next)) : undefined, momentOf(0.5, this.reachBy, 0, lastInRow, next) - this.reachBy.snap);
    // 상대 원자 경로가 완성된 뒤 전달한다. 앞선 경로가 있어도 빠뜨리지 않는다.
    const jolts: { ids: string[]; at: () => Vec; dir: Vec; hit: number; amp: number; springy: boolean }[] = [];
    const placeAt = (id: string, t: number) => () => (A.tracks.has(id) ? trackPos(A.tracks.get(id)!, t) : this.w.atoms.get(id)!);
    for (const [id, partner] of handed) {
      const old = prefix.get(id);
      const p = start.get(id)!;
      const partnerEnd = this.w.atoms.get(partner)!;
      const at = this.w.atoms.get(id)!;
      const partnerAt = (t: number) => A.tracks.has(partner) ? trackPos(A.tracks.get(partner)!, t) : partnerEnd;
      const off0 = sub(p, partnerAt(c0)), off1 = sub(at, partnerEnd);
      if (this.tangible && A.phase) {
        // Snatched: let go, a short drift, then pulled straight onto the taker while the electrons
        // move (b0..b1), and only afterwards round to its place with the rest of the molecule.
        // In a net reaction of four pairs the drawing gives the pair that takes this atom and the
        // pair that lets it go a part of the window (pairs.ts, `span`): the atom keeps that clock.
        let { b0, b1 } = A.phase;
        const shifts = A.shifts ?? [];
        if (shifts.length === 4 && !event) {
          const taking = shifts.findIndex((sh) => sh.dst.kind === 'bond' && (sh.dst.a === id || sh.dst.b === id));
          const [f0, f1] = taking >= 2 ? [0.3, 1] : taking >= 0 ? [0, 0.62] : [0, 1];
          [b0, b1] = [b0 + (b1 - b0) * f0, b0 + (b1 - b0) * f1];
        }
        const o0 = sub(p, partnerAt(b0));
        const tr = old ? old.filter((k) => k.t < b0) : [{ t: 0, ...before.atoms.get(id)! }];
        const by = this.reachBy;
        // Round to its place with the rest of the molecule once that begins to settle (from c0,
        // which may be before the pairs' window is over).
        const round = (t: number) => swing * pushed(clamp((t - c0) / Math.max(1e-9, c1 - c0), 0, 1));
        // (It comes across with the pair that takes it.)
        const turn = Math.max(0, ...chained.map((m, i) => (m.dst.kind === 'bond' && (m.dst.a === id || m.dst.b === id) && m.src.a !== id && m.src.b !== id ? row[i] : 0)));
        const freed = this.flow ? letBy(id) : undefined;
        // (flow: until it is let go it goes where the one that holds it goes.)
        const holder = freed !== undefined ? neighbors(before, id)[0]?.id : undefined;
        const holderAt = (t: number): Vec => (A.tracks.has(holder!) ? trackPos(A.tracks.get(holder!)!, t) : this.w.atoms.get(holder!)!);
        const from = (t: number): Vec => (holder ? sub(add(p, sub(holderAt(t), holderAt(b0))), partnerAt(t)) : o0);
        // It goes the shortest way onto its taker from where it is let go, turned a little if that would bring it back to what let it go.
        const far = Math.hypot(off1.x, off1.y);
        let land = scale(norm(o0), far);
        if (holder) {
          const go = b0 + (b1 - b0) * momentOf(GIVES, by, freed!, lastInRow, next), there = b0 + (b1 - b0) * landsAt(by, freed!, lastInRow, next);
          const at0 = from(go), hold = holderAt(go);
          const least = dist(add(partnerAt(go), at0), hold) + 3;
          const gap = (v: Vec) => Math.min(dist(add(partnerAt(there), v), holderAt(there)), dist(add(partnerAt(there), lerpV(at0, v, 0.6)), holderAt(there)));
          const ways = [0, 0.12, -0.12, 0.24, -0.24, 0.36, -0.36, 0.48, -0.48].map((x) => scale(rotate(norm(at0), x), far));
          land = ways.find((v) => gap(v) >= least) ?? ways.reduce((m, v) => (gap(v) > gap(m) + 0.5 ? v : m));
        }
        const swing = signedAng(angleOf(land), angleOf(off1));
        // Finely sampled: the crossing may take a hundredth of the step.
        for (const f of moments) {
          const t = b0 + (b1 - b0) * f;
          const u = freed !== undefined ? freedAt(f, by, freed, lastInRow, next) : 0;
          tr.push({ t, ...add(partnerAt(t), rotate(lerpV(from(t), land, freed !== undefined ? u : this.reach ? reachAt(inTurn(f, by, turn, lastInRow, next), by) : snatchAt(f)), round(t))) });
        }
        for (let i = 1; i <= 60; i++) {
          const t = b1 + (Math.max(c1, b1) - b1) * i / 60;
          if (t <= b1) break;
          tr.push({ t, ...add(partnerAt(t), rotate(land, round(t))) });
        }
        tr.push({ t: 1, ...add(at, recoils.get(id) ?? { x: 0, y: 0 }) });
        A.tracks.set(id, tr);
        const was = neighbors(before, id)[0]?.id;
        if (was) (A.handed ??= []).push({ id, from: was, to: partner, t0: b0, t1: b1, ...(this.reach ? { reach: this.reach } : {}) });
        const strike = b0 + (b1 - b0) * (this.reach ? by.hit : SNATCH.hit);
        A.strike = Math.max(A.strike ?? 0, strike);
        // (flow: the blow comes when it lands, and the other one when it is let go.)
        const hit = freed !== undefined ? b0 + (b1 - b0) * landsAt(by, freed, lastInRow, next) : strike;
        // The taker gives a little under the blow and comes back.
        const dir = norm(scale(o0, -1));
        const body = component(before, partner).filter((x) => !handed.has(x));
        const springy = this.stiff;
        jolts.push({ ids: [...this.group(body.filter((x) => this.w.atoms.has(x))), id], at: placeAt(partner, hit), dir, hit, amp: springy ? 4.2 : 3.2, springy });
        // Stiff: the molecule that held it was under tension too, and springs back the other way when it lets go.
        if (springy && was) {
          const held = component(before, was).filter((x) => !handed.has(x) && this.w.atoms.has(x));
          const off = b0 + (b1 - b0) * (freed !== undefined ? momentOf(GIVES, by, freed, lastInRow, next) : by.snap);
          jolts.push({ ids: this.group(held), at: placeAt(was, off), dir: scale(dir, -1), hit: off, amp: 3, springy });
        }
        continue;
      }
      const tr = old ? old.filter((k) => k.t < c0) : [{ t: 0, ...before.atoms.get(id)! }];
      for (let i = 0; i <= 100; i++) {
        const t = c0 + (c1 - c0) * i / 100;
        const u = clamp((t - c0) / ((c1 - c0) * 0.5), 0, 1);
        tr.push({ t, ...add(partnerAt(t), lerpV(off0, off1, 1 - (1 - u) ** 3)) });
      }
      tr.push({ t: 1, x: at.x, y: at.y });
      A.tracks.set(id, tr);
    }
    // (One event: the other H of the water swings to its place from the instant on, quickly, while the water is already thrown off.)
    const swinging = new Map<string, { oxygen: string; off: Vec; angle: number }>();
    /** How far it has gone round to its new shape (as a part of the way), and how far (radians) it has been kicked aside besides. */
    const goesRound = (t: number, oxygen: string, angle: number): number => {
      const s = swung(t, oxygen);
      return typeof s === 'number' ? angle * s : angle * s.round + s.kick;
    };
    const swung = (t: number, oxygen: string): number | { round: number; kick: number } => {
      // (magnet: the electrons on its free side are drawn to the atom it is to take, and turn it round to that. It swings past a little, and is held.)
      const round = [...drawnRound].find(([d]) => d.ids.includes(oxygen))?.[1];
      if (round) {
        const x = (clock(t) - clock(round.go)) / Math.max(1e-6, clock(round.there) - clock(round.go));
        const drawn = x < 1 ? x * x * (2.2 - 1.2 * x) : 1 + 0.13 * Math.exp(-2.4 * (x - 1)) * Math.sin(6 * (x - 1));
        return x <= 0 ? 0 : { round: drawn, kick: round.kick * carried(x, 0.16, 0.07) * (1 - drawn) };
      }
      const from = A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * (this.solo ? this.reachBy.hit : this.reachBy.snap);
      return 1 - Math.pow(1 - clamp((t - from) / Math.max(1e-9, Math.max(A.phase!.b1, c1) + 0.1 - from), 0, 1), 2);
    };
    for (const { oxygen, hydrogen, angle } of this.waterTurns) {
      const O = start.get(oxygen)!;
      const off = sub(start.get(hydrogen)!, O);
      const tr: Keyframe[] = [{ t: 0, ...start.get(hydrogen)! }];
      // (One event: the water has its shape in the instant it is made.)
      const [w0, w1] = event ? [A.phase!.b0, Math.min(1, Math.max(A.phase!.b1, c1) + 0.1)] : [c0, c1];
      const n = event ? 400 : 80;
      const at = Array.from({ length: n + 1 }, (_, i) => w0 + (w1 - w0) * i / n);
      if (this.follow && event) at.push(...moments.filter((f) => f > K.snap && f < K.hit).map((f) => A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * f));
      for (const t of at.sort((p, q) => p - q)) {
        const center = A.tracks.has(oxygen) ? trackPos(A.tracks.get(oxygen)!, t) : this.w.atoms.get(oxygen)!;
        tr.push({ t, ...add(center, rotate(off, event ? goesRound(t, oxygen, angle) : angle * gentle((t - w0) / (w1 - w0)))) });
      }
      if (event) swinging.set(hydrogen, { oxygen, off, angle });
      A.tracks.set(hydrogen, tr);
    }
    this.waterTurns = [];
    if (!this.weight) for (const j of jolts) {
      this.sway(j.ids, (t) => {
        const x = (t - j.hit) / 0.2;
        if (x <= 0 || x >= 1) return { x: 0, y: 0 };
        // Springy: knocked, and rings a turn or two before it is still.
        if (j.springy) return scale(j.dir, j.amp * 1.5 * Math.exp(-4.5 * x) * Math.sin(11 * x) * (1 - x));
        return scale(j.dir, j.amp * (x / 0.18) * Math.exp(1 - x / 0.18) * (1 - x));
      });
    }
    if (!A.phase && !this.tangible) {
      // 짧은 하위 경로가 있어도 단계 전체 시작과 끝은 완만하다. 모든 원자에 같은 시간을 쓴다.
      for (const [id, tr] of A.tracks) if (!this.causalMotion.has(id)) A.tracks.set(id, Array.from({ length: 201 }, (_, i) => ({
        t: i / 200, ...trackPos(tr, gentle(i / 200)),
      })));
    }
    const throwers: { ids: string[]; at: Vec; dir: Vec; t?: number }[] = [];
    for (const d of this.drift) {
      const c = centerOf(this.w, d.ids);
      let delta = scale(norm(sub(c, d.from)), d.far ?? 60);
      // (Not into an enzyme, and not out of the picture: then it goes off as near to that way as it can.)
      const outside = (v: Vec) => Math.max(0, ...d.ids.map((id) => {
        const p = add(this.w.atoms.get(id)!, v), r = element(this.w.atoms.get(id)!.el).r + 8;
        return Math.max(r - p.x, p.x + r - this.stage.width, r - p.y, p.y + r - this.stage.height);
      }));
      const barred = (v: Vec) => (!this.inEnzyme(c, 12) && this.inEnzyme(add(c, v), 12)) || outside(v) > Math.max(0, outside({ x: 0, y: 0 }));
      if (this.solo) {
        // As near to straight out of the break as it can go without passing over anything or coming to rest against it.
        const mine = d.ids.map((id) => this.w.atoms.get(id)!), rest = [...this.w.atoms.values()].filter((x) => !x.crowd && !x.gone && !d.ids.includes(x.id));
        // (Nor in the way of what an enzyme will let go when its pocket opens.)
        const later = this.w.proteins.filter((p) => p.holds && !d.ids.includes(p.holds.wall)).flatMap((p) => {
          const one = component(this.w, p.holds!.wall), way = this.outOf(p, one), at = centerOf(this.w, one);
          return way.slice(1).flatMap((q) => one.map((id) => this.w.atoms.get(id)!).map((a) => ({ el: a.el, ...add(a, sub(q, at)) })));
        });
        const cost = (v: Vec, turn: number, long: number): number => {
          let sum = 30 * Math.abs(turn) + 60 * (long - 1) + (barred(v) ? 1e4 : 0);
          const near = (a: Atom, x: { el: string } & Vec, f: number, room: number) => Math.max(0, element(a.el).r + element(x.el).r + room - Math.hypot(a.x + v.x * f - x.x, a.y + v.y * f - x.y));
          for (const a of mine) {
            for (const x of rest) sum += near(a, x, 0.5, 2) * 6 + near(a, x, 0.75, 2) * 6 + near(a, x, 1, 14) * 2;
            for (const x of later) sum += near(a, x, 1, 6) * 4;
          }
          return sum;
        };
        let least = Infinity;
        const straight = delta;
        for (const long of later.length ? [1, 1.35, 1.7] : [1]) for (let i = 0; i < 24; i++) {
          const turn = ((i % 2 ? -1 : 1) * Math.ceil(i / 2) * Math.PI) / 12, v = scale(rotate(straight, turn), long), c = cost(v, turn, long);
          if (c < least - 1e-6) [least, delta] = [c, v];
        }
        d.far = Math.hypot(delta.x, delta.y);
      } else if (this.weight && barred(delta)) {
        const turned = Array.from({ length: 24 }, (_, i) => rotate(delta, ((i % 2 ? -1 : 1) * (1 + (i >> 1)) * Math.PI) / 12)).find((v) => !barred(v));
        if (turned) delta = turned;
      }
      // (flow: it goes when its own last bond has let go, whatever else is still going on in the step.)
      const mineLet = parted.filter((x) => x.ids.some((id) => d.ids.includes(id))).map((x) => x.f);
      const goes = lets === undefined ? undefined : A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * (mineLet.length ? Math.max(...mineLet) : lets);
      if (this.weight) {
        // What it was thrown off by: the molecule that has the atom its own were bonded to.
        const left = d.ids.flatMap((id) => (before.atoms.has(id) ? neighbors(before, id) : [])).map((n) => n.id).find((id) => !d.ids.includes(id) && this.w.atoms.has(id));
        if (left) throwers.push({ ids: component(this.w, left), at: { ...this.w.atoms.get(left)! }, dir: scale(norm(delta), -1), t: pushedAt.get(d) ?? goes });
      }
      // (One event: what the reaction lets go is thrown off as it happens, not after everything has settled.)
      const t0 = goes !== undefined ? goes : event ? c0 + 0.015 : Math.max(c1, A.phase?.b1 ?? 0);
      if (this.magnet && event) {
        this.throwOff(d.ids, delta, recoils.get(d.ids.find((id) => recoils.has(id)) ?? '') ?? { x: 0, y: 0 }, t0, clock, moments.map((f) => A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * f), before, d.back);
        continue;
      }
      const formedAt = new Map(d.ids.map((id) => [id, { x: this.w.atoms.get(id)!.x, y: this.w.atoms.get(id)!.y }]));
      for (const id of d.ids) {
        const at = this.w.atoms.get(id)!;
        const formed = { x: at.x, y: at.y };
        const tr = (A.tracks.get(id) ?? [{ t: 0, ...formed }]).filter((k) => k.t < t0);
        const leave = this.weight ? flung(d.far ?? 60, (1 - t0) * A.duration) : this.tangible ? pushed : gentle;
        const sw = swinging.get(id);
        // (Its atoms may still be turning, or going round to make room: it is thrown off all the same, and they go on.)
        const own = event && this.weight && !sw ? A.tracks.get(id)?.map((k) => ({ ...k })) : undefined;
        // (whole: it has been pushed off a little already.)
        const off = recoils.get(id) ?? { x: 0, y: 0 };
        const Of = add(sw ? formedAt.get(sw.oxygen) ?? formed : formed, off);
        const n = sw || own ? 240 : 80;
        const when = Array.from({ length: n + 1 }, (_, i) => t0 + (1 - t0) * i / n);
        // (flow: it is thrown off within the instant, which is shown slowly.)
        if (lets !== undefined) {
          when.push(...moments.map((f) => A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * f).filter((t) => t > t0 && t < 1));
          when.sort((p, q) => p - q);
        }
        for (const t of when) {
          tr.push({ t, ...add(sw ? add(Of, rotate(sw.off, goesRound(t, sw.oxygen, sw.angle))) : own ? trackPos(own, t) : add(formed, off), scale(sub(delta, off), leave((t - t0) / (1 - t0)))) });
        }
        shift(at, delta);
        A.tracks.set(id, tr);
      }
    }
    this.drift = [];
    this.eased = [];
    this.rigid = [];
    // The reaction happens when the electrons have arrived, unless something more particular said when.
    // (Single electrons go over one after another: when the last has arrived.)
    if (this.instant && A.phase) {
      // Single electrons that leap from one atom to another, one after another: each landing is an instant.
      const leaps = A.arrows.filter((ar) => ar.kind === 'single' && ar.src && ar.dst && ar.src.kind !== 'bond' && ar.dst.kind === 'atom' && ar.dst.a !== ar.src.a);
      const per = new Map<string, number>();
      for (const ar of leaps) per.set(ar.src!.a, (per.get(ar.src!.a) ?? 0) + 1);
      const seen = new Map<string, number>();
      const at = leaps.map((ar) => {
        const i = seen.get(ar.src!.a) ?? 0;
        seen.set(ar.src!.a, i + 1);
        return A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * Math.min(1, A.leap ? (i + A.leap.land) / A.leap.n : (i + 0.8) / per.get(ar.src!.a)!);
      }).sort((p, q) => p - q);
      if (at.length) {
        A.strikes = at;
        if (A.strike === undefined) A.strike = at[at.length - 1];
      } else if (event && A.strike === undefined) A.strike = A.phase.b0 + (A.phase.b1 - A.phase.b0) * this.reachBy.hit;
    }
    if (this.tangible && A.phase && A.strike === undefined) A.strike = A.phase.b0 + (A.phase.b1 - A.phase.b0) * (A.arrows.some((ar) => ar.kind !== 'pair') ? 1 : 0.62);
    if (this.tangible) this.heat(before);
    if (this.follow && A.phase) {
      const { b0, b1 } = A.phase;
      if (A.leap) {
        // (Each has the time it takes: nothing is slowed down.)
        const { n, wait, land } = A.leap, long = ((b1 - b0) * (land - wait)) / n;
        A.slow = Array.from({ length: n }, (_, i) => b0 + ((b1 - b0) * (i + land)) / n).map((to) => ({ from: to - long, to, seconds: long * A.duration }));
      } else if (A.strikes?.length) {
        // (A leap: what is left of the electron's turn once it has waited, timeline.ts, hopFlight.)
        const per = new Map<string, number>();
        for (const ar of A.arrows) if (ar.kind === 'single' && ar.src && ar.dst && ar.src.kind !== 'bond' && ar.dst.kind === 'atom') per.set(ar.src.a, (per.get(ar.src.a) ?? 0) + 1);
        const turnOf = ((b1 - b0) * 0.8) / Math.max(1, ...per.values());
        const at = A.strikes.filter((s, i, all) => i === 0 || s - all[i - 1] > 1e-6);
        A.slow = at.map((to) => ({ from: to - turnOf * (1 - HOP_WAIT), to, seconds: this.whole ? SEEN_LEAP : SEEN }));
      } else if (this.whole && !event && A.arrows.some((ar) => ar.free && !(ar.src && ar.dst))) {
        // (The same for those that go into an electrode or come out of one, one after another: pairs.ts, plateElectrons.)
        const n = A.arrows.filter((ar) => ar.free && !(ar.src && ar.dst)).length, turnOf = ((b1 - b0) * 0.8) / n;
        A.slow = Array.from({ length: n }, (_, i) => b0 + ((b1 - b0) * (i + 0.8)) / n).map((to) => ({ from: to - turnOf * (1 - HOP_WAIT), to, seconds: SEEN_LEAP }));
      } else if (event) A.slow = instant;
    }
    if (this.weight) {
      // The more heat the reaction gives off, the harder everything is knocked.
      const force = A.heat === undefined ? 1 : A.heat < 0 ? 1 + 0.5 * Math.tanh(-A.heat / 80) : 0.85;
      for (const j of jolts) this.blow(j.ids, j.at(), j.dir, j.hit, force * (j.amp > 4 ? 1 : 0.75));
      const at = lets !== undefined ? A.phase!.b0 + (A.phase!.b1 - A.phase!.b0) * lets : A.strike ?? c0;
      for (const j of throwers) this.blow(j.ids, j.at, j.dir, j.t ?? at, force * 0.8);
      // A bond that breaks between what is now two molecules: each is thrown back from the other.
      if (event && !handed.size) for (const [k, b] of before.bonds) {
        if (this.w.bonds.has(k) || !this.w.atoms.has(b.a) || !this.w.atoms.has(b.b)) continue;
        const [p, q] = [component(this.w, b.a), component(this.w, b.b)];
        if (p.includes(b.b)) continue;
        for (const [side, own, other] of [[p, b.a, b.b], [q, b.b, b.a]] as const) {
          const way = Math.max(...side.map((x) => dist(start.get(x) ?? this.w.atoms.get(x)!, this.w.atoms.get(x)!)));
          if (way > 12 || side.some((x) => this.causalMotion.has(x)) || throwers.some((x) => x.ids.includes(own))) continue;
          this.blow(side, this.w.atoms.get(own)!, norm(sub(before.atoms.get(own)!, before.atoms.get(other)!)), at, force * 0.8);
        }
      }
      if (this.grip) this.meetNew();
      if (this.flow) this.shun();
      const pushedAside = this.giveWay();
      this.followThrough(before, (id) => handed.has(id) || pushedAside.has(id));
    }
    A.after = cloneWorld(this.w);
    if (!this.mid) A.mid = A.before;
  }

  /**
   * CompileOptions.magnet: while the pull between two that are to react grows, both lean into it, harder and harder, each by the
   * weight of the other, as far as their old bonds let them. In the instant that goes over into what they then do.
   */
  strain(before: World, first: { src: ElectronEnd; dst: ElectronEnd }[], gives?: number, over = 0): void {
    const { b0, b1 } = this.A.phase!, K = this.reachBy, done = new Set<string>();
    for (const m of first) {
      if (m.dst.kind !== 'bond' || !m.dst.b) continue;
      const [a, b] = [m.dst.a, m.dst.b];
      if (!before.atoms.has(a) || !before.atoms.has(b)) continue;
      const [p, q] = [component(before, a), component(before, b)].map((ids) => ids.filter((id) => this.w.atoms.has(id)));
      if (p.includes(b) || [...p, ...q].some((id) => done.has(id))) continue;
      [...p, ...q].forEach((id) => done.add(id));
      const [mp, mq] = [this.weigh(p), this.weigh(q)], u = norm(sub(before.atoms.get(b)!, before.atoms.get(a)!));
      for (const [ids, dir, share] of [[p, 1, mq / (mp + mq)], [q, -1, mp / (mp + mq)]] as const) {
        if (!this.loose(ids)) continue;
        const by = scale(u, dir * STRAIN * clamp(share, 0.15, 0.85));
        this.sway(this.group(ids), (t) => {
          const f = (t - b0) / (b1 - b0);
          if (gives !== undefined) return scale(by, 1.5 * (f <= K.start ? 0 : f <= gives ? Math.pow((f - K.start) / (gives - K.start), 2) : 1 - smooth(clamp((f - gives) / over, 0, 1))));
          return scale(by, f <= K.start || f >= K.hit ? 0 : f <= K.snap ? Math.pow((f - K.start) / (K.snap - K.start), 2.6) : 1 - smooth((f - K.snap) / (K.hit - K.snap)));
        });
      }
    }
  }

  /**
   * CompileOptions.magnet: what the reaction has let go is thrown off from `t0` on by what it was bonded to, to `delta` from where
   * it was formed (it has been pushed off by `off` already). The push takes it by the atom that was bonded there: the further that
   * is from its middle, the more it turns.
   */
  throwOff(ids: string[], delta: Vec, off: Vec, t0: number, clock: (t: number) => number, fine: number[], before: World, back = 0): void {
    const A = this.A, at = (id: string) => this.w.atoms.get(id)!;
    const still = new Map([...before.atoms].map(([id, a]) => [id, { x: a.x, y: a.y }]));
    const spot = (id: string, t: number): Vec => (A.tracks.has(id) ? trackPos(A.tracks.get(id)!, t) : still.get(id) ?? at(id));
    const heavy = (P: (id: string) => Vec): Vec => {
      const W = ids.reduce((s, id) => s + weightOf(at(id).el), 0);
      return ids.reduce((s, id) => add(s, scale(P(id), weightOf(at(id).el) / W)), { x: 0, y: 0 });
    };
    const way = sub(delta, off), long = Math.hypot(way.x, way.y), wide = this.breadth(ids);
    // Which of its atoms was held last, and by what (of several: all of them push).
    const held = ids.flatMap((id) => (before.atoms.has(id) ? neighbors(before, id).filter((n) => !ids.includes(n.id) && this.w.atoms.has(n.id)).map((n) => [id, n.id] as const) : []));
    const c = heavy((id) => spot(id, t0));
    let turn = held.reduce((s, [id, by]) => {
      const p = spot(id, t0), n = norm(sub(p, spot(by, t0)));
      return s + ((p.x - c.x) * n.y - (p.y - c.y) * n.x) / held.length;
    }, 0) * (0.4 * long) / (wide * wide);
    if (ids.length > 1) {
      turn += new Rng(`thrown ${[...ids].sort()[0]} ${A.index}`).range(-0.3, 0.3);
      // (Hardly anything is hit so well through its middle that it does not turn at all.)
      turn = clamp(Math.sign(turn || 1) * Math.max(Math.abs(turn), 0.45 * Math.min(1, 26 / wide)), -2.1, 2.1);
    } else turn = 0;
    // (Not so far round that it comes to lie against something.)
    const rest = [...this.w.atoms.values()].filter((x) => !x.crowd && !x.gone && !ids.includes(x.id));
    const c1 = heavy(at), laid = (by: number) => new Map(ids.map((id) => [id, add(add(c1, delta), rotate(sub(at(id), c1), by))]));
    const tight = (by: number) => [...laid(by)].reduce((s, [id, p]) => s + rest.reduce((m, x) => m + Math.max(0, element(at(id).el).r + element(x.el).r + 12 - dist(p, x)), 0) + Math.max(0, 20 - p.x, p.x + 20 - this.stage.width, 20 - p.y, p.y + 20 - this.stage.height), 0);
    const least = Math.min(...[1, 0.7, 0.4, 0, -0.4].map((k) => tight(turn * k)));
    turn *= [1, 0.7, 0.4, 0, -0.4].find((k) => tight(turn * k) <= least + 0.5)!;
    const s0 = clock(t0), all = clock(1) - s0, tau = slowing(long, all), whole = carried(all, tau), spun = carried(all, 1.3 * tau);
    const times = [...new Set([...fine, ...ids.flatMap((id) => (A.tracks.get(id) ?? []).map((k) => k.t)), ...Array.from({ length: 241 }, (_, i) => t0 + ((1 - t0) * i) / 240)])].filter((t) => t > t0 && t <= 1).sort((p, q) => p - q);
    const own = new Map(ids.map((id) => [id, reader(A.tracks.get(id), still.get(id) ?? at(id))]));
    const tracks = new Map(ids.map((id) => [id, [...(A.tracks.get(id) ?? [{ t: 0, ...(still.get(id) ?? at(id)) }]).filter((k) => k.t < t0), { t: t0, ...spot(id, t0) }] as Keyframe[]]));
    for (const t of times) {
      const P = new Map(ids.map((id) => [id, { ...own.get(id)!(t) }]));
      const m = heavy((id) => P.get(id)!), s = clock(t) - s0;
      // (`back`: the push is over at once, and what draws the two to each other goes on: it comes back.)
      const more = back ? back * returned(s * Math.max(1, 0.98 / Math.max(0.1, all))) : 0;
      const go = add(scale(way, carried(s, tau) / whole), scale(norm(way), more)), by = (turn * carried(s, 1.3 * tau)) / spun;
      for (const id of ids) tracks.get(id)!.push({ t, ...add(add(m, go), rotate(sub(P.get(id)!, m), by)) });
    }
    const end = laid(turn);
    for (const id of ids) {
      A.tracks.set(id, tracks.get(id)!);
      Object.assign(at(id), end.get(id)!);
    }
  }

  /**
   * CompileOptions.grip: electrons have gone over one by one, and what gave them is now + and what took
   * them −. The two were only near each other; now they draw each other, and in the next moment they touch.
   */
  meetNew(): void {
    const at = this.A.strike;
    if (at === undefined) return;
    const solid = new Set([...this.w.crystals.values()].flat());
    const seen = new Set<string>();
    for (const ar of this.A.arrows) {
      if (ar.kind !== 'single' || !ar.src || !ar.dst || ar.src.kind === 'bond' || ar.dst.kind !== 'atom') continue;
      const [x, y] = [this.w.atoms.get(ar.src.a), this.w.atoms.get(ar.dst.a)];
      if (!x || !y || x === y || seen.has(x.id) || seen.has(y.id) || solid.has(x.id) || solid.has(y.id)) continue;
      if (formalCharge(this.w, x) <= 0 || formalCharge(this.w, y) >= 0) continue;
      const [p, q] = [component(this.w, x.id), component(this.w, y.id)];
      const way = dist(x, y) - element(x.el).r - element(y.el).r - 7;
      if (p.includes(y.id) || way < 1 || way > 80) continue;
      [...p, ...q].forEach((id) => seen.add(id));
      const [m, n] = [p, q].map((ids) => ids.reduce((sum, id) => sum + weightOf(this.w.atoms.get(id)!.el), 0));
      const u = norm(sub(y, x));
      const end = Math.min(1, at + (this.magnet ? clamp(way / 130, 0.32, 0.6) : 0.2) / this.secs);
      for (const [ids, by] of [[p, scale(u, (way * n) / (m + n))], [q, scale(u, (-way * m) / (m + n))]] as const) {
        const c = centerOf(this.w, ids);
        this.moveGroup(this.group(ids), c, [c, add(c, by)], 0, at, end, 1, 'pull');
      }
    }
  }

  /** Where the heat of the reaction is reckoned from: the world before the first step whose heat is still unknown. */
  heatFrom: World | null = null;

  /**
   * The heat of this step's reaction (StepAnim.heat). What the script states (`energy`) is taken
   * as it is. Otherwise it is worked out from standard enthalpies of formation of what was there
   * before and what is there after. Not every change of the count is heat, so nothing is given:
   *  - when light drives the step (the energy comes with the light, not from around);
   *  - on an electrode (the energy leaves as electrical work);
   *  - when atoms came into the reckoning or left it (a molecule entering, water of the crowd joining in).
   * A step that ends in something the table does not have (a short-lived ion on the way) gives no
   * heat of its own: the heat is reckoned from before that step and shown when a known product is
   * reached. A result the table itself does not vouch for (StepEnthalpy.reliable: it rests on an
   * estimate from bond enthalpies, or is smaller than its own uncertainty) is not shown at all:
   * it can have the wrong sign (HBr adding to ethene once came out as taking heat in).
   */
  heat(before: World): void {
    const A = this.A;
    if (A.energy) {
      this.heatFrom = null;
      if (A.energy.to !== A.energy.from) A.heat = A.energy.to - A.energy.from;
      return;
    }
    const from = this.heatFrom ?? before;
    const counted = (w: World): string => allComponents(w)
      .filter((ids) => ids.some((id) => !w.atoms.get(id)!.crowd) && !ids.some((id) => w.atoms.get(id)!.gone))
      .flat().sort().join(' ');
    if (A.photons.length || this.stage.electrodes || A.appear.size || counted(from) !== counted(this.w)) {
      this.heatFrom = null;
      return;
    }
    const got = stepEnthalpy(from, this.w, this.stage);
    if (got.dH === null) {
      this.heatFrom = from;
      return;
    }
    this.heatFrom = null;
    if (got.reliable && Math.abs(got.dH) >= 0.5 && A.strike !== undefined) A.heat = got.dH;
  }

  finishStep(before: World): void {
    const A = this.A;
    for (const plan of this.afterCommands) plan();
    this.afterCommands = [];
    const start = new Map([...this.w.atoms].map(([id, a]) => [id, { x: a.x, y: a.y }]));
    // Re-draw molecules whose bonds changed, then check electron counts.
    if (this.touched.size) {
      if (this.plannedMotion) this.tightLayout(before);
      const done = new Set<string>();
      for (const id of this.plannedMotion ? [] : this.touched) {
        if (done.has(id) || !this.w.atoms.has(id)) continue;
        const comp = component(this.w, id);
        comp.forEach((x) => done.add(x));
        // The molecule that was there before keeps its place; atoms that came from another
        // molecule (an H passed over, a water joining) move to it, not the other way round.
        const groups = new Map<string, string[]>();
        for (const x of comp) {
          const key = before.atoms.has(x) ? component(before, x).sort()[0] : x;
          groups.set(key, [...(groups.get(key) ?? []), x]);
        }
        const heavy = (g: string[]) => g.filter((x) => this.w.atoms.get(x)!.el !== 'H').length;
        const anchor = [...groups.values()].sort((p, q) => heavy(q) - heavy(p) || q.length - p.length)[0];
        const pre = new Map(comp.map((x) => [x, { x: this.w.atoms.get(x)!.x, y: this.w.atoms.get(x)!.y }]));
        relayout(this.w, comp, anchor.length >= 2 ? anchor : comp);
        // A molecule that joins another keeps its own shape: it is turned and moved as one body to
        // where the new bond wants it, not redrawn atom by atom (which would fold it on the way).
        if (this.tight && anchor.length >= 2) {
          for (const g of groups.values()) if (g !== anchor && g.length >= 2) this.dock(g, pre);
        }
      }
      for (const id of this.touched) {
        const at = this.w.atoms.get(id);
        if (!at) continue;
        const e = electronCount(this.w, at);
        const info = element(at.el);
        const where = A.arrows.find((x) => x.line)?.line ?? A.line;
        if (e > info.softMax) {
          this.errors.push({
            line: where,
            message: `${label(this.w, id)} 둘레의 전자가 ${e}개가 돼요(${info.name}${josa(info.name, '은', '는')} 최대 ${info.maxElectrons}개). 화살표를 다시 확인해 주세요.`,
          });
        } else if (e > info.maxElectrons && at.el !== 'P' && at.el !== 'S') {
          // P and S in phosphates and sulfates are usually drawn with P=O / S=O, so that is not worth a note.
          this.warnings.push({ line: where, message: `${label(this.w, id)} 둘레의 전자가 ${e}개예요(옥텟 확장).` });
        }
      }
      // Molecules that just split apart drift a little away from each other.
      if (!this.plannedMotion) separateComponents(this, [...this.touched]);
    }
    // Released small molecules (water from a condensation) move clearly away from where they formed.
    for (const d of this.plannedMotion ? [] : this.drift) {
      const ids = d.ids.filter((id) => this.w.atoms.has(id));
      if (!ids.length) continue;
      const c = centerOf(this.w, ids);
      let u = norm(sub(c, d.from));
      if (Math.hypot(c.x - d.from.x, c.y - d.from.y) < 1) u = { x: 0, y: -1 };
      for (const id of ids) shift(this.w.atoms.get(id)!, scale(u, 85));
    }
    if (!this.plannedMotion) this.drift = [];
    // A bond is two electrons: one left alone means a hop was forgotten.
    for (const [k, b] of [...this.w.bonds]) {
      if (Math.abs(b.order - Math.round(b.order)) > 1e-6) {
        this.errors.push({
          line: this.lastHopLine || A.line,
          message: `${label(this.w, b.a)}–${label(this.w, b.b)} 결합에 전자가 홀수 개(${Math.round(b.order * 2)}개) 남아요. 결합 하나는 전자 2개이니, 같은 단계에서 나머지 전자도 hop으로 옮겨 주세요.`,
        });
        b.order = Math.round(b.order);
        if (b.order <= 0) this.w.bonds.delete(k);
      }
    }
    this.hopCount.clear();
    this.lastHopLine = 0;
    // A step that only tells (a caption and no command) moves nothing: what needs room is given it by the next step that acts.
    // (Weight: nor does one in which nothing has moved.)
    const stirred = !this.weight || A.tracks.size > 0 || !!A.phase || this.touched.size > 0 || this.drift.length > 0 || A.appear.size > 0;
    if (this.stepCmds.length && stirred) {
      if (!this.plannedMotion || (!A.pulls?.length && !A.phase)) separateSolutes(this);
      resolveOverlaps(this, new Set(A.focus));
      keepInside(this);
    }

    // Light comes first: what it sets off starts only once it has been absorbed.
    if (A.phase && A.photons.length) {
      const hit = Math.max(...A.photons.map((p) => p.t1)) + 0.03;
      if (A.phase.b0 < hit) {
        // Shift the whole sequence after the light, squeezing it to end by 0.95.
        const { b0, b1, c0 } = A.phase;
        const c1 = A.phase.c1 ?? 1;
        const end = Math.max(b1, c1);
        const k = Math.min(1, (0.95 - hit) / Math.max(1e-6, end - b0));
        const at = (x: number) => hit + (x - b0) * k;
        A.phase = { b0: hit, b1: at(b1), c0: Math.max(hit, at(c0)), c1: at(c1) };
      }
    }
    if (this.plannedMotion) {
      this.tightMotion(before, start);
      return;
    }
    // Atoms that moved without an explicit path glide inside the change window, together with the
    // electrons and bonds that make them move.
    const c0 = A.phase ? A.phase.c0 : 0;
    const c1 = A.phase?.c1 ?? 1;
    // Bodies that were turned as a whole travel as a whole: round the atom they hang on, so that
    // no bond in them shortens on the way (a straight line between two positions of a turn would).
    const rigidDone = new Set<string>();
    for (const rec of this.rigid) {
      if (Math.abs(rec.theta) < 0.03 || rec.ids.some((id) => A.tracks.has(id) || !before.atoms.has(id) || !this.w.atoms.has(id))) continue;
      const inG = new Set(rec.ids);
      const cb = centroid(rec.ids.map((id) => before.atoms.get(id)!));
      const cf = centroid(rec.ids.map((id) => this.w.atoms.get(id)!));
      let pivot: Vec = cb;
      for (const id of rec.ids) {
        const out = neighbors(this.w, id).find((n) => !inG.has(n.id) && before.atoms.has(n.id) && !A.tracks.has(n.id));
        if (out) {
          const o = before.atoms.get(out.id)!;
          pivot = { x: o.x, y: o.y };
          break;
        }
      }
      const shiftBy = sub(sub(cf, pivot), rotate(sub(cb, pivot), rec.theta));
      const n = 14;
      for (const id of rec.ids) {
        const b = before.atoms.get(id)!;
        const at = this.w.atoms.get(id)!;
        const kfs: Keyframe[] = [];
        for (let i = 0; i <= n; i++) {
          const s = smooth(i / n);
          const p = add(add(pivot, rotate(sub(b, pivot), rec.theta * s)), scale(shiftBy, s));
          kfs.push({ t: c0 + ((c1 - c0) * i) / n, x: p.x, y: p.y });
        }
        kfs.push({ t: 1, x: at.x, y: at.y });
        A.tracks.set(id, kfs);
        rigidDone.add(id);
      }
    }
    // Atoms handed from one molecule to another (none of its old neighbours is a new one).
    const handed = new Map<string, string>();
    if (this.tight) {
      for (const [id, at] of this.w.atoms) {
        const b = before.atoms.get(id);
        if (!b || A.tracks.has(id) || (Math.abs(b.x - at.x) <= 0.5 && Math.abs(b.y - at.y) <= 0.5)) continue;
        const was = new Set(neighbors(before, id).map((n) => n.id));
        const now = neighbors(this.w, id).map((n) => n.id);
        if (was.size > 0 && now.length > 0 && !now.some((n) => was.has(n))) handed.set(id, now[0]);
      }
    }
    for (const [id, at] of this.w.atoms) {
      const b = before.atoms.get(id);
      const tr = A.tracks.get(id);
      if (tr) {
        const last = tr[tr.length - 1];
        if (Math.abs(last.x - at.x) > 0.5 || Math.abs(last.y - at.y) > 0.5) {
          if (last.t >= 1 - 1e-6) {
            // The path already runs to the end of the step, and where the atom ends was adjusted
            // afterwards (kept clear of a neighbour, kept inside the stage). Bend the whole path
            // to the new end, more and more toward its end, instead of jumping there at the last moment.
            const dx = at.x - last.x;
            const dy = at.y - last.y;
            const t0 = tr[0].t;
            for (const kf of tr) {
              const u = smooth(clamp((kf.t - t0) / Math.max(1e-6, 1 - t0), 0, 1));
              kf.x += dx * u;
              kf.y += dy * u;
            }
          } else {
            // A path that ended before the change began: wait there until it begins.
            if (this.tight && last.t < c0 - 1e-6) tr.push({ t: c0, x: last.x, y: last.y });
            if (this.tight && last.t < c1 - 1e-6) tr.push({ t: c1, x: at.x, y: at.y, ease: true });
            tr.push({ t: 1, x: at.x, y: at.y, ease: !this.tight });
          }
        } else if (last.t < 1) tr.push({ t: 1, x: at.x, y: at.y });
        continue;
      }
      if (rigidDone.has(id) || handed.has(id)) continue;
      if (!b) continue;
      if (Math.abs(b.x - at.x) > 0.5 || Math.abs(b.y - at.y) > 0.5) {
        A.tracks.set(id, [
          { t: c0, x: b.x, y: b.y },
          { t: c1, x: at.x, y: at.y, ease: true },
          { t: 1, x: at.x, y: at.y },
        ]);
      }
    }
    // The atoms handed over: quickly across to the new partner, then with it wherever it goes.
    for (const [id, partner] of handed) {
      const b = before.atoms.get(id)!;
      const at = this.w.atoms.get(id)!;
      const P1 = this.w.atoms.get(partner)!;
      const P0 = before.atoms.get(partner) ?? P1;
      const ptr = A.tracks.get(partner);
      const pAt = (t: number): Vec => (ptr ? trackPos(ptr, t) : t < c0 ? P0 : P1);
      const off0 = sub(b, pAt(c0));
      const off1 = sub(at, P1);
      const quick = Math.min(c1 - c0, 0.17);
      const kfs: Keyframe[] = [{ t: c0, x: b.x, y: b.y }];
      const n = 14;
      for (let i = 1; i <= n; i++) {
        const t = c0 + ((c1 - c0) * i) / n;
        const u = clamp((t - c0) / quick, 0, 1);
        const p = add(pAt(t), lerpV(off0, off1, 1 - Math.pow(1 - u, 3)));
        kfs.push({ t, x: p.x, y: p.y });
      }
      kfs.push({ t: 1, x: at.x, y: at.y });
      A.tracks.set(id, kfs);
    }
    this.rigid = [];
    A.after = cloneWorld(this.w);
    if (!this.mid) A.mid = A.before;
  }
}

// ---------------------------------------------------------------------------

function separateComponents(ctx: Ctx, ids: string[]): void {
  const w = ctx.w;
  const pinned = new Set<string>([...w.crystals.values()].flat());
  const comps: string[][] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id) || !w.atoms.has(id)) continue;
    const c = component(w, id);
    c.forEach((x) => seen.add(x));
    comps.push(c);
  }
  for (let iter = 0; iter < 12; iter++) {
    let moved = false;
    for (let i = 0; i < comps.length; i++) {
      for (let j = i + 1; j < comps.length; j++) {
        let need = 0;
        for (const x of comps[i]) {
          for (const y of comps[j]) {
            const ax = w.atoms.get(x)!;
            const ay = w.atoms.get(y)!;
            const want = element(ax.el).r + element(ay.el).r + 26;
            need = Math.max(need, want - dist(ax, ay));
          }
        }
        if (need > 0) {
          // Ions held in a crystal stay put; the other molecule moves the whole way.
          const pi = comps[i].some((x) => pinned.has(x));
          const pj = comps[j].some((x) => pinned.has(x));
          if (pi && pj) continue;
          const fi = pi ? 0 : pj ? 1 : 0.5;
          const d = norm(sub(centerOf(w, comps[j]), centerOf(w, comps[i])));
          for (const x of comps[i]) shift(w.atoms.get(x)!, scale(d, -(need + 2) * fi));
          for (const y of comps[j]) shift(w.atoms.get(y)!, scale(d, (need + 2) * (1 - fi)));
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

/**
 * Liquid water is a network of hydrogen bonds, but randomly scattered molecules form few of
 * them. Turn the background water so its H atoms point at neighbouring O atoms, and bring a
 * water molecule next to each free O–H of the named molecules. Uses the same test as the
 * renderer (H···acceptor within reach, O–H pointing at the acceptor within 40°).
 */
function arrangeHydrogenBonds(ctx: Ctx): void {
  const w = ctx.w;
  const st = ctx.stage;
  const liquid = st.liquid.map((n) => st.regions[n]).filter(Boolean);
  const inLiquid = (p: Vec) => liquid.some((r) => inRegion(r, p));
  const reach = bondLength('O', 'H') * 1.95;
  const comps = allComponents(w);
  const waters = comps.filter((c) => formulaOf(w, c) === 'H2O');
  const crowdWaters = waters.filter((c) => w.atoms.get(c[0])!.crowd && inLiquid(centerOf(w, c)));
  if (!crowdWaters.length) return;
  const oxygenOf = (c: string[]) => c.map((id) => w.atoms.get(id)!).find((a) => a.el === 'O')!;

  // 1. A water molecule docks onto each O–H of the named (non-background) molecules.
  const used = new Set<string>();
  for (const a of [...w.atoms.values()]) {
    if (a.crowd || a.el !== 'H') continue;
    const ns = neighbors(w, a.id);
    if (ns.length !== 1) continue;
    const d = w.atoms.get(ns[0].id)!;
    if (!['O', 'N', 'F'].includes(d.el)) continue;
    const u = norm(sub(a, d));
    const spot = add(a, scale(u, reach * 0.82));
    if (!inLiquid(spot)) continue;
    const blocked = [...w.atoms.values()].some((o) => !o.crowd && component(w, a.id).indexOf(o.id) < 0 && dist(o, spot) < 40);
    if (blocked) continue;
    let best: string[] | null = null;
    let bestD = Infinity;
    for (const c of crowdWaters) {
      if (used.has(c[0])) continue;
      const dd = dist(oxygenOf(c), spot);
      if (dd < bestD) {
        bestD = dd;
        best = c;
      }
    }
    if (!best || bestD > 260) continue;
    used.add(best[0]);
    const O = oxygenOf(best);
    const shiftBy = sub(spot, O);
    for (const id of best) {
      const at = w.atoms.get(id)!;
      at.x += shiftBy.x;
      at.y += shiftBy.y;
    }
  }

  // 1b. ... and onto each lone pair of their O/N, so the named molecule also accepts bonds.
  for (const a of [...w.atoms.values()]) {
    if (a.crowd || !['O', 'N'].includes(a.el) || a.lp <= 0 || a.skip) continue;
    if (!inLiquid(a)) continue;
    for (const ang of lonePairDirsInWorld(w, a.id, a.lp)) {
      const u = fromAngle(ang);
      const spot = add(a, scale(u, reach * 0.82 + bondLength('O', 'H')));
      if (!inLiquid(spot)) continue;
      const mine = component(w, a.id);
      if ([...w.atoms.values()].some((o) => !o.crowd && !mine.includes(o.id) && dist(o, spot) < 40)) continue;
      let best: string[] | null = null;
      let bestD = Infinity;
      for (const c of crowdWaters) {
        if (used.has(c[0])) continue;
        const dd = dist(oxygenOf(c), spot);
        if (dd < bestD) {
          bestD = dd;
          best = c;
        }
      }
      if (!best || bestD > 260) continue;
      used.add(best[0]);
      const O = oxygenOf(best);
      const by = sub(spot, O);
      for (const id of best) {
        const at = w.atoms.get(id)!;
        at.x += by.x;
        at.y += by.y;
      }
    }
  }

  // 2. Each background water turns about its O to donate as many hydrogen bonds as it can.
  orientWaters(w, crowdWaters, 2);
}

/** Turn each water molecule about its O so its H atoms point at nearby acceptors (O/N/F with lone pairs). */
function orientWaters(w: World, waters: string[][], passes: number): void {
  const reach = bondLength('O', 'H') * 1.95;
  const acc = [...w.atoms.values()].filter((a) => ['O', 'N', 'F'].includes(a.el) && a.lp > 0);
  const oxygenOf = (c: string[]) => c.map((id) => w.atoms.get(id)!).find((a) => a.el === 'O')!;
  const hsOf = (c: string[]) => c.map((id) => w.atoms.get(id)!).filter((a) => a.el === 'H');
  for (let pass = 0; pass < passes; pass++) {
    for (const c of waters) {
      const O = oxygenOf(c);
      const Hs = hsOf(c);
      const rel = Hs.map((h) => sub(h, O));
      const score = (ang: number) => {
        let n = 0;
        let near = 0;
        for (const r of rel) {
          const hp = add(O, rotate(r, ang));
          const along = norm(rotate(r, ang));
          let bestHere = Infinity;
          for (const m of acc) {
            if (c.includes(m.id)) continue;
            const dd = dist(hp, m);
            if (dd > reach || dd < 4) continue;
            const u = norm(sub(m, hp));
            if (along.x * u.x + along.y * u.y < Math.cos((40 * Math.PI) / 180)) continue;
            bestHere = Math.min(bestHere, dd);
          }
          if (bestHere < Infinity) {
            n++;
            near += bestHere;
          }
          for (const o of w.atoms.values()) {
            if (c.includes(o.id)) continue;
            if (dist(hp, o) < element('H').r + element(o.el).r + 4) n -= 2;
          }
        }
        return n * 1000 - near;
      };
      let bestAng = 0;
      let bestScore = score(0);
      for (let k = 1; k < 36; k++) {
        const ang = (k * Math.PI) / 18;
        const sc = score(ang);
        if (sc > bestScore) {
          bestScore = sc;
          bestAng = ang;
        }
      }
      if (bestAng !== 0) {
        Hs.forEach((h, i) => {
          const q = add(O, rotate(rel[i], bestAng));
          h.x = q.x;
          h.y = q.y;
        });
      }
    }
  }
}

/** Free solutes (with their water shells) must not sit on top of each other. */
function separateSolutes(ctx: Ctx): void {
  const w = ctx.w;
  const pinned = new Set<string>([...w.crystals.values()].flat());
  for (const id of ctx.causalMotion) pinned.add(id);
  for (const id of ctx.seated()) pinned.add(id);
  for (const s of w.sites) if (s.occupant) component(w, s.occupant).forEach((x) => pinned.add(x));
  for (const a of w.atoms.values()) if (a.sei) pinned.add(a.id);
  if (ctx.layoutMovable) for (const c of allComponents(w)) if (!ctx.canLayout(c)) c.forEach((id) => pinned.add(id));
  const groups = allComponents(w)
    .filter((c) => !w.atoms.get(c[0])!.crowd && !c.some((x) => pinned.has(x)))
    .map((c) => ctx.group(c));
  const all = allComponents(w)
    .filter((c) => !w.atoms.get(c[0])!.crowd && c.some((x) => pinned.has(x)))
    .flat();
  for (let iter = 0; iter < 14; iter++) {
    let moved = false;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        let need = 0;
        for (const x of groups[i]) {
          for (const y of groups[j]) {
            const ax = w.atoms.get(x)!;
            const ay = w.atoms.get(y)!;
            need = Math.max(need, element(ax.el).r + element(ay.el).r + 8 - dist(ax, ay));
          }
        }
        if (need > 0) {
          const d = norm(sub(centerOf(w, groups[j]), centerOf(w, groups[i])));
          for (const x of groups[i]) shift(w.atoms.get(x)!, scale(d, -need / 2 - 1));
          for (const y of groups[j]) shift(w.atoms.get(y)!, scale(d, need / 2 + 1));
          moved = true;
        }
      }
      // Keep clear of pinned things (crystals, adsorbed ions).
      let push = 0;
      let dir = { x: 0, y: 0 };
      for (const x of groups[i]) {
        for (const y of all) {
          const ax = w.atoms.get(x)!;
          const ay = w.atoms.get(y)!;
          const n = element(ax.el).r + element(ay.el).r + 8 - dist(ax, ay);
          if (n > push) {
            push = n;
            dir = norm(sub(ax, ay));
          }
        }
      }
      if (push > 0) {
        for (const x of groups[i]) shift(w.atoms.get(x)!, scale(dir, push + 1));
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/** Molecules that grew or moved past the stage edge (or into a membrane) come back to where they can be seen. */
function keepInside(ctx: Ctx): void {
  const w = ctx.w;
  const st = ctx.stage;
  const pinned = new Set<string>([...w.crystals.values()].flat());
  for (const s of w.sites) if (s.occupant) pinned.add(s.occupant);
  for (const c of allComponents(w)) {
    if (!ctx.canLayout(c)) continue;
    if (c.some((x) => pinned.has(x) || w.atoms.get(x)!.sei || w.atoms.get(x)!.gone)) continue;
    const ids = ctx.group(c);
    const atoms = ids.map((x) => w.atoms.get(x)!);
    const x0 = Math.min(...atoms.map((a) => a.x - element(a.el).r));
    const x1 = Math.max(...atoms.map((a) => a.x + element(a.el).r));
    const y0 = Math.min(...atoms.map((a) => a.y - element(a.el).r));
    const y1 = Math.max(...atoms.map((a) => a.y + element(a.el).r));
    const m = 14;
    let dx = x0 < m ? m - x0 : x1 > st.width - m ? st.width - m - x1 : 0;
    let dy = y0 < m ? m - y0 : y1 > st.height - m ? st.height - m - y1 : 0;
    const mb = st.membrane;
    if (mb && !atoms[0].crowd) {
      const cy = (y0 + y1) / 2;
      if (cy > (mb.y0 + mb.y1) / 2 && y0 + dy < mb.y1 + 10) dy = mb.y1 + 10 - y0;
      if (cy <= (mb.y0 + mb.y1) / 2 && y1 + dy > mb.y0 - 10) dy = mb.y0 - 10 - y1;
    }
    // An ion in water keeps its whole water shell under the surface, not poking into the air.
    const S = st.surfaceY;
    if (S !== undefined && ids.length > c.length && centerOf(w, c).y > S && y0 + dy < S + 12) dy = S + 12 - y0;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    for (const a of atoms) shift(a, { x: dx, y: dy });
  }
}

function shift(a: Atom, d: Vec): void {
  a.x += d.x;
  a.y += d.y;
}

/** Push background solvent out of the way of everything else; keep molecules inside the stage. */
function resolveOverlaps(ctx: Ctx, _focus: Set<string>): void {
  const w = ctx.w;
  const stage = ctx.stage;
  const attached = new Set<string>();
  for (const l of w.attached.values()) for (const a of l) if (w.atoms.has(a)) component(w, a).forEach((x) => attached.add(x));
  const comps = allComponents(w);
  const inLattice = new Set([...w.crystals.values()].flat());
  const live = comps.filter((c) => !w.atoms.get(c[0])!.gone);
  const candidates = live.filter((c) => w.atoms.get(c[0])!.crowd && !c.some((x) => attached.has(x) || inLattice.has(x) || w.atoms.get(x)!.sei || ctx.causalMotion.has(x)));
  const active = ctx.layoutMovable ? [...ctx.layoutMovable].map((id) => w.atoms.get(id)).filter((a): a is Atom => !!a) : [];
  // (CompileOptions.weight: in a step, water that no command moves gives way to what comes, when it comes: Ctx.giveWay.)
  const later = new Set(ctx.weight && ctx.anim ? ctx.adrift().map((c) => c[0]) : []);
  const free = ctx.layoutMovable ? candidates.filter((c) => ctx.canLayout(c) || c.some((id) => {
    const a = w.atoms.get(id)!;
    return active.some((b) => !c.includes(b.id) && dist(a, b) < element(a.el).r + element(b.el).r + 18);
  })) : candidates.filter((c) => !later.has(c[0]));
  if (ctx.layoutMovable) for (const c of free) for (const id of c) ctx.layoutMovable.add(id);
  const solid = live.filter((c) => !free.includes(c) && !later.has(c[0])).flat();
  const S = stage.surfaceY;
  for (let iter = 0; iter < 8; iter++) {
    let moved = false;
    for (const c of free) {
      let push = { x: 0, y: 0 };
      for (const id of c) {
        const a = w.atoms.get(id)!;
        for (const s of solid) {
          const b = w.atoms.get(s)!;
          const want = element(a.el).r + element(b.el).r + 18;
          const d = dist(a, b);
          if (d < want) push = add(push, scale(norm(sub(a, b)), want - d));
        }
      }
      for (const o of free) {
        if (o === c) continue;
        for (const id of c) {
          const a = w.atoms.get(id)!;
          for (const s of o) {
            const b = w.atoms.get(s)!;
            const want = element(a.el).r + element(b.el).r + 3;
            const d = dist(a, b);
            if (d < want) push = add(push, scale(norm(sub(a, b)), (want - d) / 2));
          }
        }
      }
      if (Math.hypot(push.x, push.y) > 0.3) {
        const cen = centerOf(w, c);
        let goal = add(cen, push);
        goal = { x: clamp(goal.x, 30, stage.width - 30), y: clamp(goal.y, 30, stage.height - 30) };
        if (S !== undefined) goal.y = cen.y > S ? Math.max(goal.y, S + 18) : Math.min(goal.y, S - 18);
        const mb = stage.membrane;
        // Pushed molecules never get shoved into the membrane: they stay on their own side.
        if (mb) goal.y = cen.y < (mb.y0 + mb.y1) / 2 ? Math.min(goal.y, mb.y0 - 22) : Math.max(goal.y, mb.y1 + 22);
        const d = sub(goal, cen);
        for (const id of c) shift(w.atoms.get(id)!, d);
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/**
 * CompileOptions.weight: before a scene starts, background water that still lies over something (pushed
 * from two sides, it stays where it is) is put into the nearest place, turned as it fits, that is free.
 */
function partWater(ctx: Ctx): void {
  const w = ctx.w, { surfaceY: S, membrane: mb, width, height } = ctx.stage;
  const mid = mb ? (mb.y0 + mb.y1) / 2 : 0;
  for (const c of ctx.adrift()) {
    const mine = c.map((id) => w.atoms.get(id)!);
    const own = new Set(c);
    const from = centerOf(w, c);
    const near = [...w.atoms.values()].filter((a) => !a.gone && !own.has(a.id) && dist(a, from) < 150);
    const over = (at: Vec, turn: number, room: number) => {
      let sum = 0;
      for (const a of mine) {
        const p = add(at, rotate(sub(a, from), turn));
        for (const b of near) sum += Math.max(0, element(a.el).r + element(b.el).r + room - dist(p, b));
      }
      return sum;
    };
    if (over(from, 0, -3) === 0) continue;
    let best = { cost: 6 * over(from, 0, 3), at: from, turn: 0 };
    for (let r = 6; r <= 72; r += 6) for (let k = 0; k < 16; k++) {
      const at = add(from, fromAngle((k * Math.PI) / 8, r));
      if (at.x < 30 || at.x > width - 30 || at.y < 30 || at.y > height - 30) continue;
      if (S !== undefined && (from.y > S ? at.y < S + 18 : at.y > S - 18)) continue;
      if (mb && (from.y < mid ? at.y > mb.y0 - 22 : at.y < mb.y1 + 22)) continue;
      if (ctx.inEnzyme(at, 22)) continue;
      for (const turn of [0, 0.5, -0.5, 1, -1]) {
        const cost = 6 * over(at, turn, 3) + 0.3 * r + 3 * Math.abs(turn);
        if (cost < best.cost - 1e-6) best = { cost, at, turn };
      }
    }
    for (const [a, p] of mine.map((a) => [a, add(best.at, rotate(sub(a, from), best.turn))] as const)) Object.assign(a, p);
  }
}

/**
 * Falls onto water that draws it: faster and faster over the first `part` of the way, to the
 * surface, and under it slowed until it is still. The speed does not jump where it goes in.
 */
function plunged(part: number): Pace {
  const k = 1 - DRAWN_FROM ** 3;
  const into = 0.66;
  const speed = (part * k) / (3 * (1 - DRAWN_FROM) * DRAWN_FROM ** 2 * into);
  const tau = Math.max(0.02, (1 - part) / speed);
  return (u) => {
    const t = clamp(u, 0, 1);
    if (t < into) return (part * (1 - Math.cbrt(1 - (k * t) / into))) / (1 - DRAWN_FROM);
    return part + ((1 - part) * (1 - Math.exp(-(t - into) / tau))) / (1 - Math.exp(-(1 - into) / tau));
  };
}

/** 이동 전체에서 출발·도착 속도와 가속도를 0으로 만드는 진행률이다. */
function gentle(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * u * (10 + u * (-15 + 6 * u));
}

/**
 * What moves a body, which decides how it covers its way (CompileOptions.tangible):
 *  - 'pull': drawn to what it goes to. Slow at first, faster and faster, stopped where the two
 *    meet; it presses in a little and comes back.
 *  - 'push': thrown off. Fastest at the start, slowed by the water until it lies still.
 *  - 'glide': goes by itself. Soon up to speed, then a long slowing down.
 *  - 'even': starts and stops alike (a turn on the spot).
 */
/** What goes on along a path while it is still going from the last knock (jostle): `law` gives how far (px) after so many seconds. */
interface Onward {
  path: Vec[];
  from: number;
  to: number;
  law: (s: number) => number;
  /** How far (radians) it turns on the way. */
  turn?: number;
  /** It turns by `by` until it is so far on its way (`in`, a part of it), goes on like that up to `out`, and only then turns by `turn`. */
  aim?: { by: number; in: number; out: number };
}
/** A way without corners. */
const smoothWay = (path: Vec[]): Vec[] => (path.length < 3 ? path : rounded(resample(path, path.length), 3));
/** (magnet) Out of a wheel that lets it go and on to what draws it: soon under way, slower in the water, and faster again as it comes near. */
const drawnOn: Pace = (() => {
  const v = (u: number) => smooth(clamp(u / 0.16, 0, 1)) * (1 - 0.45 * Math.sin(Math.PI * u)) * (1 + 0.5 * u ** 4);
  const f = [0];
  for (let i = 1; i <= 400; i++) f.push(f[i - 1] + v((i - 0.5) / 400));
  return (u: number) => {
    const x = clamp(u, 0, 1) * 400, i = Math.min(399, Math.floor(x));
    return lerp(f[i], f[i + 1], x - i) / f[400];
  };
})();
/** A molecule of two atoms in a gas (ensemble). */
interface Mol2 { atoms: [string, string]; kind: 'A' | 'B' | 'P'; c: Vec; v: Vec; ang: number; spin: number }
type Feel = 'pull' | 'push' | 'glide' | 'even';
/** The fraction of the way after a fraction of the time. */
type Pace = (u: number) => number;

/** The part of a pull's time after which the two have met. */
const PULL_MEET = 0.8;

function pulled(u: number, give: number): number {
  const t = clamp(u, 0, 1);
  if (t < PULL_MEET) return Math.pow(t / PULL_MEET, 2.2);
  const y = (t - PULL_MEET) / (1 - PULL_MEET);
  return 1 + give * (y / 0.22) * Math.exp(1 - y / 0.22) * (1 - y);
}

/** How far apart (px, beyond what lets each turn freely) two that are going to react start (CompileOptions.encounter). */
const NEAR_GAP = 64;
/** How far (px) the lightest body mills about before a pull takes hold of it. */
const MILL = 5;
/** The most that `cross` takes through at a time: a full turn of the wheel of an ATP synthase. */
const MOST = GROOVES;
/** How long (s) three H+ that go out with a pair of electrons take, and all of n of them; and n that go through an ATP synthase. */
const CARRY_EACH = 2.1;
const CARRY_SECS = (n: number) => Math.ceil(n / 3) * CARRY_EACH + 1.7;
const WHEEL_SECS = (n: number) => 2.6 + 1.15 * n;
/** Between two of the five that are round an atom while a fifth comes in beside its four (besideBond). */
const FIFTH = (2 * Math.PI) / 5;
/** The part of a meeting's time by which the two have turned to face each other (well before they meet). */
const TURNED_BY = PULL_MEET * 0.72;

/** The most (radians) a molecule that could have started any way round is left to turn to face what it meets. */
const FACE_TURN = Math.PI / 3;
/** Where two that are drawn together touch, as a part of how far apart they were when the pull took hold. */
const DRAWN_FROM = 0.31;

/**
 * How two things that attract close the way between them: the fraction closed after the fraction
 * u of the time. The pull grows as the inverse square of the distance and the water drags, so the
 * cube of the distance falls evenly: little at first, then faster and faster (they meet at about
 * five times their mean speed). They meet at PULL_MEET; what they are made of gives a little:
 * they press in (by about 2.4 px of the `way` they came), come back, and are still.
 */
function drawn(way: number): (u: number) => number {
  const give = Math.min(0.06, 2.4 / Math.max(1, way));
  const k = 1 - DRAWN_FROM ** 3;
  return (u) => {
    const t = clamp(u, 0, 1);
    if (t < PULL_MEET) return (1 - Math.cbrt(1 - k * (t / PULL_MEET))) / (1 - DRAWN_FROM);
    const y = (t - PULL_MEET) / (1 - PULL_MEET);
    return 1 + give * Math.exp(-4.5 * y) * Math.sin(10 * y) * (1 - y);
  };
}

/** How far (radians) what is let go is kicked round by the push, before what it is to take draws it back. */
const KICK = 0.62;
/** How far (px) two that are about to react lean into the pull between them while their old bonds still hold. */
const STRAIN = 4;
/**
 * The seconds that have gone by for what is on its way, at each moment of a step whose time is shown slowly here and there: there it
 * goes by SEEN_TO_GO of the time that is seen, and after it, little by little, by all of it again.
 */
function slowed(step: { duration: number; slow: { from: number; to: number; seconds: number }[] }): (t: number) => number {
  const seen = seenTime(step), all = seen.at(1), N = 1600;
  const parts = step.slow.map((s) => [seen.at(s.from), seen.at(s.to)]);
  const rate = (s: number) => Math.min(1, ...parts.map(([a, b]) => (s < a ? 1 - (1 - SEEN_TO_GO) * smooth(clamp((s - a + 0.12) / 0.12, 0, 1)) : s <= b ? SEEN_TO_GO : SEEN_TO_GO + (1 - SEEN_TO_GO) * smooth(clamp((s - b) / 0.5, 0, 1)))));
  const gone = [0];
  for (let i = 1; i <= N; i++) gone.push(gone[i - 1] + (rate(((i - 0.5) / N) * all) * all) / N);
  return (t) => {
    const x = clamp(seen.at(clamp(t, 0, 1)) / all, 0, 1) * N, i = Math.min(N - 1, Math.floor(x));
    return lerp(gone[i], gone[i + 1], x - i);
  };
}

/** What is pushed in the instant that is shown slowly: how much of the time that is given to the eye there its motion has (0: none, 1: all of it). */
const SEEN_TO_GO = 0.5;

/** How far those round an atom have gone to make room for one that has come the part f of its way: only as it comes near. */
const madeRoom = (f: number): number => smooth(clamp((f - 0.4) / 0.6, 0, 1));

function pushed(u: number): number {
  return 1 - Math.pow(1 - clamp(u, 0, 1), 3);
}

function glide(u: number): number {
  const t = clamp(u, 0, 1);
  const v = 1 - t;
  return 1 - v * v * v * (1 + 3 * t);
}

/** Round the corners of a path (Chaikin), keeping its ends. */
function rounded(path: Vec[], passes: number): Vec[] {
  let out = path;
  for (let pass = 0; pass < passes; pass++) {
    if (out.length < 3) break;
    const next: Vec[] = [out[0]];
    for (let i = 0; i + 1 < out.length; i++) next.push(lerpV(out[i], out[i + 1], 0.25), lerpV(out[i], out[i + 1], 0.75));
    next.push(out[out.length - 1]);
    out = next;
  }
  return out;
}

/**
 * A way from `start` to `goal` that arrives along `dir` (the direction from the place approached
 * out to the goal) and keeps `clear` away from the point `around` on the way, going round it the
 * short way. `turnBy`: the fraction of the way after which only the straight run in is left.
 */
function routeIn(start: Vec, goal: Vec, dir: Vec, around: Vec, clear: number): { path: Vec[]; turnBy: number } {
  const lead = Math.min(70, Math.max(0, dist(start, goal) - 8));
  const far = add(goal, scale(dir, lead));
  const pts: Vec[] = [start];
  const segDist = (p: Vec, a: Vec, b: Vec) => {
    const d = sub(b, a);
    const l2 = d.x * d.x + d.y * d.y;
    const u = l2 ? clamp(((p.x - a.x) * d.x + (p.y - a.y) * d.y) / l2, 0, 1) : 0;
    return dist(p, add(a, scale(d, u)));
  };
  if (dist(start, around) > 1 && dist(far, around) > 1 && segDist(around, start, far) < clear) {
    const a0 = angleOf(sub(start, around));
    const turn = signedAng(a0, angleOf(sub(far, around)));
    const n = Math.max(2, Math.ceil(Math.abs(turn) / (Math.PI / 5)));
    for (let i = 1; i < n; i++) {
      const r = Math.max(clear * 1.08, lerp(dist(start, around), dist(far, around), i / n));
      pts.push(add(around, fromAngle(a0 + (turn * i) / n, r)));
    }
  }
  if (lead > 4) pts.push(far);
  pts.push(goal);
  const path = pts.length > 3 ? [...rounded(pts.slice(0, -1), 2), goal] : pts;
  const total = polyLength(path) || 1;
  return { path, turnBy: clamp(1 - lead / total, 0.15, 1) };
}

function resample(path: Vec[], minPts: number): Vec[] {
  if (path.length >= minPts) return path;
  const total = polyLength(path);
  if (total < 1e-6) return [path[0], path[path.length - 1]];
  const out: Vec[] = [];
  const per = Math.max(1, Math.ceil(minPts / Math.max(1, path.length - 1)));
  for (let i = 1; i < path.length; i++) {
    for (let k = 0; k < per; k++) out.push(lerpV(path[i - 1], path[i], k / per));
  }
  out.push(path[path.length - 1]);
  return out;
}

/** Splits a salt into a library cation and anion of the same charge size: CaCO3 → Ca2+ and CO32-. */
function saltIons(f: string): [string, string] | null {
  const s = normalizeFormula(f);
  if (/[+-]$/.test(s)) return null;
  for (let i = 1; i < s.length; i++) {
    const head = s.slice(0, i);
    const tail = s.slice(i);
    for (const q of ['', '2', '3']) {
      const cat = `${head}${q}+`;
      const an = `${tail}${q}-`;
      if (lookupMolecule(cat) && lookupMolecule(an)) return [cat, an];
    }
  }
  return null;
}

/** 은/는, 이/가 … picked by whether the Korean word ends in a final consonant. */
function josa(word: string, withFinal: string, without: string): string {
  const c = word.charCodeAt(word.length - 1);
  if (c < 0xac00 || c > 0xd7a3) return `${withFinal}(${without})`;
  return (c - 0xac00) % 28 ? withFinal : without;
}

function angDiff(a: number, b: number): number {
  const d = Math.abs(wrap(a) - wrap(b));
  return Math.min(d, Math.PI * 2 - d);
}

function signedAng(from: number, to: number): number {
  let d = wrap(to) - wrap(from);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function label(w: World, id: string): string {
  const a = w.atoms.get(id);
  if (!a) return id;
  return a.owner.startsWith('~') ? `${a.el}` : `${a.owner}.${a.label}`;
}

function unknownFormula(f: string | undefined): string {
  return `'${f ?? ''}'은(는) 아직 등록되지 않은 분자예요. 자주 쓰는 분자: H2O, H3O+, OH-, HCl, Cl-, Na+, K+, Ca2+, Mg2+, H+, NH3, NH4+, CO2, CH4, O2, N2, H2, Cl2(전체 목록은 안내서에 있어요). 목록에 없는 분자는 smiles:로 적을 수 있어요.`;
}
