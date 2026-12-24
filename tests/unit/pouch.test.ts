import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import type { Timeline } from '../../src/engine/timeline';
import { gripsOf } from '../../src/render/pairs';
import { pulledPouch, type Pull } from '../../src/render/pouch';
import { StageView } from '../../src/render/view';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';

/**
 * A pull is told by the pouch of the electrons alone (src/render/pouch.ts): nothing is drawn between the two, the
 * pouch is sucked toward the atom that is short of electrons, the further the nearer they are, and the
 * number of its lines says how large the charges are and nothing else.
 */
const load = (id: string): Timeline => {
  const src = id.startsWith('x/') ? EXAMPLES.find((x) => `x/${x.id}` === id)!.script : sceneOf(CHAPTERS.find((c) => c.id === id)!.script);
  const r = compile(src, { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true, weight: true, follow: true, intact: true });
  expect(r.errors).toEqual([]);
  return r.timeline!;
};
const lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
const drawer = (tl: Timeline) => {
  const parts: Record<string, { innerHTML: string }> = { '.bg': { innerHTML: '' }, '.dyn': { innerHTML: '' } };
  const svg = { innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (sel: string) => parts[sel] } as unknown as SVGSVGElement;
  const view = new StageView(svg);
  view.setTimeline(tl);
  return (k: number, t: number) => {
    view.draw(k, t, { lens, clock: 0, motion: false, style: 'pairs', look: 'clear' });
    return parts['.dyn'].innerHTML;
  };
};
/** The pouches that are drawn on: where each stands, how far its end is from there and which way, and how many lines it has. */
const sucked = (html: string) =>
  [...html.matchAll(/class="pouch sucked[^"]*" data-lines="(\d+)" d="M([^"]*)Z"/g)].map((m) => {
    const p = m[2].split('L').map((q) => q.split(' ').map(Number));
    const n = p.length;
    const [x, y] = [(p[0][0] + p[n - 1][0]) / 2, (p[0][1] + p[n - 1][1]) / 2];
    const [ex, ey] = [(p[n / 2 - 1][0] + p[n / 2][0]) / 2, (p[n / 2 - 1][1] + p[n / 2][1]) / 2];
    return { x, y, far: Math.hypot(ex - x, ey - y), ang: Math.atan2(ey - y, ex - x), lines: +m[1] };
  });
const scenes = ['neutralization', 'acid-hcl', 'base-nh3', 'substitution', 'addition', 'coordination', 'radical', 'ionic', 'condensation', 'x/limestone'];

describe('a pull is told by the pouch alone', () => {
  it('nothing is drawn between two that attract each other', { timeout: 60000 }, () => {
    for (const id of scenes) {
      const tl = load(id);
      const draw = drawer(tl);
      tl.steps.forEach((_, k) => {
        for (const t of [0, 0.2, 0.5, 1]) expect(draw(k, t), `${id} ${k + 1}`).not.toMatch(/class="pull|class="pq/);
      });
    }
  });

  it('there is a pouch drawn on from the beginning of every approach, further and further, with the same lines all along', { timeout: 60000 }, () => {
    for (const id of scenes) {
      const tl = load(id);
      const draw = drawer(tl);
      let seen = 0;
      tl.steps.forEach((s, k) => {
        if (!s.pulls?.length || s.phase || gripsOf(tl)[k].some((g) => g.held)) return;
        const at = (t: number) => sucked(draw(k, t));
        const early = at(Math.min(0.5, 0.35 / s.duration));
        const last = at(1);
        expect(early.length, `${id} ${k + 1}`).toBeGreaterThan(0);
        expect(last.length, `${id} ${k + 1}`).toBe(early.length);
        const [far, lines] = [(l: typeof early) => Math.max(...l.map((x) => x.far)), (l: typeof early) => l.map((x) => x.lines).sort().join()];
        expect(far(last), `${id} ${k + 1}`).toBeGreaterThanOrEqual(far(early) - 2); // (Up against the other atom there is less room.)
        for (let i = 2; i <= 10; i++) expect(lines(at(i / 10)), `${id} ${k + 1}`).toBe(lines(last));
        seen++;
      });
      expect(seen, id).toBeGreaterThan(0);
    }
  });

  it('the larger the charges, the more lines', () => {
    const lines = (id: string, k: number) => Math.max(...sucked(drawer(load(id))(k, 0.9)).map((x) => x.lines));
    // Two molecules, then an ion and a molecule, then two ions.
    const [mol, one, two] = [lines('acid-hcl', 0), lines('base-nh3', 0), lines('neutralization', 1)];
    expect(one).toBeGreaterThanOrEqual(mol);
    expect(two).toBeGreaterThan(mol);
  });

  it('it points at the atom that draws it, and does not shrink back as one step gives way to the next', { timeout: 60000 }, () => {
    for (const id of scenes) {
      const tl = load(id);
      const draw = drawer(tl);
      tl.steps.forEach((s, k) => {
        if (!s.pulls?.length || s.phase || k + 1 >= tl.steps.length) return;
        const [a, b] = [sucked(draw(k, 1)), sucked(draw(k + 1, 0))];
        const targets = gripsOf(tl)[k].map((g) => s.after.atoms.get(g.sign < 0 ? g.b : g.a)!);
        for (const x of a) {
          expect(Math.min(...targets.map((t) => Math.abs(Math.atan2(Math.sin(Math.atan2(t.y - x.y, t.x - x.x) - x.ang), Math.cos(Math.atan2(t.y - x.y, t.x - x.x) - x.ang))))), `${id} ${k + 1}`).toBeLessThan(0.45);
        }
        if (gripsOf(tl)[k].every((g) => gripsOf(tl)[k + 1].some((h) => h.a === g.a && h.b === g.b))) for (const x of a) {
          const same = b.filter((y) => Math.hypot(y.x - x.x, y.y - x.y) < 6);
          if (id !== 'radical' && id !== 'ionic') expect(Math.min(99, ...same.map((y) => Math.abs(y.far - x.far))), `${id} ${k + 1}`).toBeLessThan(1.5);
        }
      });
    }
  });
});

describe('the shape of a pouch that is drawn on', () => {
  const rest = { foot: { x: 0, y: 0 }, ang: 0, long: 7.5, wide: 13, up: 7.5 };
  const pull = (f: number, more: Partial<Pull> = {}): Pull => ({ f, lines: 4, to: { x: 60, y: 0 }, rim: 11, clock: 0, id: 'x', cls: '', tint: f, op: 1, ...more });
  const end = (f: number, more: Partial<Pull> = {}) => sucked(pulledPouch(rest, pull(f, more)).fill)[0];

  it('gives a little and no more, and is the pouch at rest when nothing pulls', () => {
    expect(end(0).far).toBeCloseTo(14, 0);
    let last = 0;
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      expect(end(f).far).toBeGreaterThan(last);
      last = end(f).far;
    }
    expect(last).toBeLessThan(2 * end(0).far);
  });

  it('never comes over the atom that draws it, and bends over to one that is not straight ahead', () => {
    expect(end(1, { to: { x: 32, y: 0 } }).far).toBeLessThan(32 - 11);
    expect(end(1, { to: { x: 40, y: 30 } }).ang).toBeGreaterThan(0.15);
  });

  it('its lines run on past its open end, but stay short of the other atom', () => {
    const { lines } = pulledPouch(rest, pull(1));
    const xs = [...lines.matchAll(/d="M([^"]*)Z"/g)].flatMap((m) => m[1].split('L').map((q) => +q.split(' ')[0]));
    expect(Math.max(...xs)).toBeGreaterThan(end(1).far + 3);
    expect(Math.max(...xs)).toBeLessThan(60 - 11);
  });
});
