import { describe, expect, it } from 'vitest';
import { compile, type CompileOptions } from '../../src/engine/compile';
import { bodyGoes, reachOf, type StepAnim, type Timeline } from '../../src/engine/timeline';
import { aimOf } from '../../src/render/pairs';
import { StageView } from '../../src/render/view';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';

/**
 * CompileOptions.intact: an electron pair is one body from start to end. In a reaction none of the electrons is
 * ever anywhere but on its way, whatever the script; a pair that leaves a bond goes to the side that is free, and
 * those that stay make room.
 */
const APP: CompileOptions = { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true, weight: true, follow: true, intact: true };
const load = (src: string, more: CompileOptions = {}): Timeline => {
  const r = compile(src, { ...APP, ...more });
  expect(r.errors).toEqual([]);
  return r.timeline!;
};
const script = (id: string) => (id.startsWith('x/') ? EXAMPLES.find((x) => `x/${x.id}` === id)!.script : sceneOf(CHAPTERS.find((c) => c.id === id)!.script));
const lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
const drawer = (tl: Timeline) => {
  const parts: Record<string, { innerHTML: string }> = { '.bg': { innerHTML: '' }, '.dyn': { innerHTML: '' } };
  const svg = { innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (sel: string) => parts[sel] } as unknown as SVGSVGElement;
  const view = new StageView(svg);
  view.setTimeline(tl);
  return (k: number, t: number) => {
    view.draw(k, t, { lens, clock: 0, motion: false, style: 'pairs', look: 'clear', grip: true });
    return parts['.dyn'].innerHTML;
  };
};
interface P { x: number; y: number }
const electrons = (html: string, least: number): P[] =>
  [...html.matchAll(/<circle class="pe[^"]*"[^>]*?cx="([\d.-]+)" cy="([\d.-]+)"[^>]*opacity="([\d.]+)"/g)].filter((m) => +m[3] >= least).map((m) => ({ x: +m[1], y: +m[2] }));
const reacts = (s: StepAnim) => !!s.phase && (s.arrows.some((a) => a.src && a.dst) || !!s.shifts?.length);
/** The farthest that any electron is from where one was a moment before, over the whole of a reaction in the finest steps. */
const worstJump = (tl: Timeline, k: number): number => {
  const s = tl.steps[k];
  const draw = drawer(tl);
  const parts: [number, number, number][] = [[s.phase!.b0 - 0.001, s.phase!.b0 + 0.001, 6], [s.phase!.b1 - 0.001, s.phase!.b1 + 0.001, 6]];
  for (const w of s.slow ?? []) parts.push([w.from - 0.0002, w.to + 0.0002, 700]);
  let worst = 0;
  for (const [from, to, n] of parts) {
    let html = draw(k, from);
    for (let i = 1; i <= n; i++) {
      const next = draw(k, from + ((to - from) * i) / n);
      for (const [p, q] of [[html, next], [next, html]]) {
        const there = electrons(q, 0.2);
        for (const e of electrons(p, 0.7)) worst = Math.max(worst, Math.min(99, ...there.map((o) => Math.hypot(e.x - o.x, e.y - o.y))));
      }
      html = next;
    }
  }
  return worst;
};

describe('no electron jumps', () => {
  for (const id of ['x/limestone', 'x/stalactite', 'x/mitochondria', 'addition', 'substitution', 'condensation', 'radical', 'ionic', 'acid-hcl', 'coordination'])
    it(id, { timeout: 120000 }, () => {
      const tl = load(script(id));
      const steps = tl.steps.map((s, k) => (reacts(s) ? k : -1)).filter((k) => k >= 0);
      expect(steps.length).toBeGreaterThan(0);
      for (const k of steps) expect(worstJump(tl, k), `step ${k + 1}`).toBeLessThan(1.4);
    });

  it('(as they did where a double bond gave way, before pairs were kept whole)', { timeout: 60000 }, () => {
    expect(worstJump(load(script('x/limestone'), { intact: false }), 2)).toBeGreaterThan(4);
  });
});

describe('a pair that leaves a bond', () => {
  const k = reachOf('firm');
  const at = (how: 'leave' | 'take' | 'swing', x: number) => bodyGoes(how, k.snap + (k.hit - k.snap) * x, k);

  it('draws back first, then lets go, then turns', () => {
    const early = at('leave', 0.25);
    expect(early.up).toBeGreaterThan(early.long);
    expect(early.long).toBeGreaterThan(early.ang);
    for (const how of ['leave', 'take', 'swing'] as const) {
      for (const key of ['ang', 'long', 'up', 'line', 'room'] as const) {
        expect(at(how, 1)[key], `${how} ${key}`).toBeCloseTo(1, 6);
        let last = -1;
        for (let i = 0; i <= 40; i++) {
          const v = at(how, i / 40)[key];
          expect(v).toBeGreaterThanOrEqual(last - 1e-9);
          last = v;
        }
      }
    }
    // It holds until the instant: a pair that leaves has not moved at all.
    expect(at('leave', 0)).toMatchObject({ ang: 0, long: 0, up: 0, line: 0 });
  });

  it('goes to the side away from what drives it out', () => {
    const tl = load(script('x/limestone'));
    const s = tl.steps[2];
    const [w, c] = [s.arrows.find((a) => a.dst?.kind === 'bond')!, s.arrows.find((a) => a.src?.kind === 'bond')!];
    const [from, to] = [s.after.atoms.get(w.src!.a)!, s.after.atoms.get(c.dst!.a)!];
    const hot = [...drawer(tl)(2, s.phase!.b1 + 0.002).matchAll(/<circle class="pe hot"[^>]*?cx="([\d.-]+)" cy="([\d.-]+)"/g)].map((m) => ({ x: +m[1], y: +m[2] }));
    const near = hot.filter((e) => Math.hypot(e.x - to.x, e.y - to.y) < 40);
    expect(near.length).toBeGreaterThanOrEqual(2);
    for (const e of near) expect(Math.hypot(e.x - from.x, e.y - from.y)).toBeGreaterThan(Math.hypot(to.x - from.x, to.y - from.y));
  });
});

describe('what stays makes room', () => {
  it('an H that has just come stays on the side it came from', () => {
    const tl = load(script('addition'));
    const s = tl.steps[2];
    const H = s.handed![0];
    const P = s.after.atoms.get(H.to)!;
    const other = [...s.after.bonds.values()].filter((b) => b.a === P.id || b.b === P.id).map((b) => (b.a === P.id ? b.b : b.a)).filter((x) => x !== H.id && s.after.atoms.get(x)!.el === 'H');
    const dir = (w: typeof s.after, id: string) => Math.atan2(w.atoms.get(id)!.y - w.atoms.get(P.id)!.y, w.atoms.get(id)!.x - w.atoms.get(P.id)!.x);
    const turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
    expect(other.length).toBeGreaterThan(0);
    // (Of all of them it is the one nearest to where the HBr is thrown off to.)
    const gone = dir(s.after, H.from);
    for (const x of other) expect(turn(dir(s.after, H.id), gone)).toBeLessThan(turn(dir(s.after, x), gone));
  });

  it('a lone pair keeps its share of the room between its two bonds', () => {
    const w = load('scene "s"\nstage solution\nmol a = H2O at 400,300\nmol b = H2O at 700,300\nstep "one"\n  approach a.O b.H1').initial;
    const O = [...w.atoms.values()].find((a) => a.el === 'O')!;
    const [p, q] = [...w.bonds.values()].filter((b) => b.a === O.id || b.b === O.id).map((b) => w.atoms.get(b.a === O.id ? b.b : b.a)!);
    const dir = (a: P) => Math.atan2(a.y - O.y, a.x - O.x);
    const wide = (a: number, b: number) => ((b - a) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const pos = new Map([...w.atoms.values()].map((a) => [a.id, { x: a.x, y: a.y }]));
    const ang = dir(p) + wide(dir(p), dir(q)) / 2;
    expect(aimOf(w, O.id, ang, pos)).toBeCloseTo(ang, 6);
    // One of the bonds swings by half a radian: what lies half-way between them goes along by half of that.
    const r = Math.hypot(q.x - O.x, q.y - O.y);
    pos.set(q.id, { x: O.x + r * Math.cos(dir(q) + 0.5), y: O.y + r * Math.sin(dir(q) + 0.5) });
    expect(aimOf(w, O.id, ang, pos)).toBeCloseTo(ang + 0.25, 6);
  });
});
