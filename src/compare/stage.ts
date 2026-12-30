/**
 * One stage: an SVG the engine draws into, plus an HTML layer on top of it for things that
 * follow atoms (rings to press, handles to drag). Every screen of the app shows scenes through this.
 */
import { element } from '../chem/elements';
import { compile, type CompileResult } from '../engine/compile';
import type { StepAnim, Timeline } from '../engine/timeline';
import type { Atom, Lens, World } from '../engine/world';
import { StageView, trackAt, type Look } from '../render/view';
import { Player } from '../ui/player';
import type { Vec } from '../util/math';

const params = new URLSearchParams(location.search);
export const STILL = params.has('still') || (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

const live = new Set<Stage>();
let last = performance.now();
const start = last;
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const s of live) {
    if (s.host.isConnected) s.tick(dt, (now - start) / 1000);
    else live.delete(s);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

export class Stage {
  readonly host: HTMLElement;
  readonly svg: SVGSVGElement;
  /** HTML layer over the drawing, same size as it. */
  readonly over: HTMLElement;
  readonly view: StageView;
  readonly player = new Player();
  tl: Timeline | null = null;
  src = '';
  lens: Lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
  speed = 1;
  motion = !STILL;
  /** How electrons are drawn: as pairs in pouches, or the earlier way (lines and curved arrows). */
  style: 'lines' | 'pairs' = 'pairs';
  /** How atoms and charge look: element colours and badges, or plain atoms with charge as light. */
  look: Look = 'color';
  /** Things have weight (CompileOptions.weight). Off: as it was before that. */
  weight = true;
  /** The pull is drawn up to the instant of the reaction, with as many lines as it is strong (DrawOptions.grip). */
  grip = true;
  /** The reaction can be followed by eye (CompileOptions.follow). Off: as it was before that. */
  follow = true;
  /** A pair is one body from start to end (CompileOptions.intact). Off: as it was before that. */
  intact = true;
  /** One thing moves at a time and the rest steps back (CompileOptions.solo). Off: as it was before that. */
  solo = true;
  /** Charge goes through the atoms with the electrons, and pushes off what is in its way (CompileOptions.flow). Off: as it was before that. */
  flow = true;
  /** Pulling, letting go and colour are one thing (CompileOptions.whole). Off: as it was before that. */
  whole = true;
  /** Molecules turn and are pushed off like magnet blocks, and travel by forces (CompileOptions.magnet). Off: as it was before that. */
  magnet = true;
  /** Nothing stops for a reaction: time runs evenly (CompileOptions.even). Off: the instant in slow motion, as it was before that. */
  even = true;
  /** How a pull is told: by the sucked pouch of the electrons, or by lines from the one to the other (DrawOptions.pull). */
  pull: 'pouch' | 'lines' = 'pouch';
  /** How far (s) the time of the scene has fallen behind the clock on the wall. */
  private lag = 0;
  /** Which colour means which charge (glow look). */
  palette: 'red-positive' | 'red-negative' = 'red-positive';
  /** Runs after each drawn frame. */
  onFrame: (() => void) | null = null;

  constructor(host: HTMLElement, opts: { live?: boolean } = {}) {
    this.host = host;
    host.classList.add('stg');
    host.innerHTML = '<svg class="stage" role="img" aria-label="장면"></svg><div class="ov"></div>';
    this.svg = host.querySelector('svg') as unknown as SVGSVGElement;
    this.over = host.querySelector('.ov')!;
    this.view = new StageView(this.svg);
    this.player.onStepEnter = (k) => {
      const st = this.tl?.steps[k];
      if (st?.lens) Object.assign(this.lens, st.lens);
    };
    if (opts.live !== false) live.add(this);
  }

  /** Compile and show a script. Keeps the previous scene if the new one has errors. */
  load(src: string): CompileResult {
    // The 'pairs' drawing gets the motion laid out for it (molecules come right up to each other),
    // and the 'tangible' look gets it laid out as bodies moved by forces.
    const pairs = this.style === 'pairs';
    const forced = this.look === 'force' || this.look === 'clear';
    const res = compile(src, {
      tight: pairs,
      tangible: pairs && this.look !== 'color' && this.look !== 'glow' && this.look !== 'cause',
      reach: !pairs ? false : this.look === 'meet' || forced ? 'firm' : this.look === 'snap' ? 'stiff' : this.look === 'reach',
      encounter: pairs && (this.look === 'meet' || forced),
      instant: pairs && forced,
      clack: pairs && this.look === 'clear',
      weight: pairs && this.look === 'clear' && this.weight,
      grip: this.grip,
      follow: pairs && this.look === 'clear' && this.follow,
      intact: pairs && this.look === 'clear' && this.intact,
      solo: pairs && this.look === 'clear' && this.solo,
      flow: pairs && this.look === 'clear' && this.flow,
      whole: pairs && this.look === 'clear' && this.whole,
      magnet: pairs && this.look === 'clear' && this.magnet,
      even: pairs && this.look === 'clear' && this.even,
    });
    if (res.timeline) {
      this.src = src;
      this.tl = res.timeline;
      this.view.setTimeline(res.timeline, { bleed: true, roam: this.look === 'clear' });
      this.lens = { ...this.lens, ...res.timeline.initial.lens };
      this.player.load(res.timeline);
    }
    return res;
  }

  tick(dt: number, clock: number): void {
    this.player.speed = this.speed;
    this.player.tick(dt);
    // (Where the time of the scene runs slowly, so does the stirring of the molecules.)
    this.lag += dt * (1 - this.player.pace);
    if (!this.tl) return;
    this.view.draw(this.player.k, this.player.t, { lens: this.lens, clock: this.motion ? clock - this.lag : 0, motion: this.motion, dt: this.motion ? dt * this.player.pace : 0, style: this.style, look: this.look, palette: this.palette, grip: this.grip, pull: this.pull });
    this.onFrame?.();
  }

  /** Draw one moment and hold it. */
  still(k: number, t: number): void {
    this.player.seek(k, t);
    if (this.tl) this.view.draw(this.player.k, this.player.t, { lens: this.lens, clock: 0, motion: false, style: this.style, look: this.look, palette: this.palette, grip: this.grip, pull: this.pull });
    this.onFrame?.();
  }

  get step(): StepAnim | undefined {
    return this.tl?.steps[this.player.k];
  }

  /** The world as it is at the end of the current step. */
  get world(): World | null {
    return this.step?.after ?? this.tl?.initial ?? null;
  }

  /** Where an atom is right now, in stage units (without thermal jiggle). */
  pos(id: string): Vec | null {
    const w = this.world;
    const a = w?.atoms.get(id);
    if (!a) return null;
    const tr = this.step?.tracks.get(id);
    return tr ? trackAt(tr, this.player.t) : { x: a.x, y: a.y };
  }

  /** Stage units → pixels inside the host. */
  toScreen(p: Vec): Vec {
    const m = this.svg.getScreenCTM();
    const r = this.host.getBoundingClientRect();
    if (!m) return { x: 0, y: 0 };
    return { x: m.a * p.x + m.e - r.left, y: m.d * p.y + m.f - r.top };
  }

  /** Pointer position → stage units. */
  toWorld(clientX: number, clientY: number): Vec {
    const m = this.svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    return { x: (clientX - m.e) / m.a, y: (clientY - m.f) / m.d };
  }

  /** Pixels per stage unit. */
  get scale(): number {
    return this.svg.getScreenCTM()?.a ?? 1;
  }

  /** The atom under the pointer (nearest one whose disc, grown by `slack` px, holds the point). */
  pick(clientX: number, clientY: number, ok: (a: Atom) => boolean = (a) => !a.crowd, slack = 10): Atom | null {
    const w = this.world;
    if (!w) return null;
    const p = this.toWorld(clientX, clientY);
    const k = this.scale;
    let best: Atom | null = null;
    let bd = Infinity;
    for (const a of w.atoms.values()) {
      if (a.gone || !ok(a)) continue;
      const q = this.pos(a.id)!;
      const d = Math.hypot(q.x - p.x, q.y - p.y) - element(a.el).r;
      if (d * k < slack && d < bd) {
        bd = d;
        best = a;
      }
    }
    return best;
  }
}

/** `w.O` → the atom the script named so (atom ids are `owner.label`). */
export function atomByRef(w: World, ref: string): Atom | null {
  return w.atoms.get(ref) ?? null;
}
