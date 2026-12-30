import { describe, expect, it } from 'vitest';
import { element } from '../../src/chem/elements';
import { compile } from '../../src/engine/compile';
import { rateAt, trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
import { bowedPouch } from '../../src/render/pouch';
import { StageView } from '../../src/render/view';
import { CHAPTERS } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';
import { compileOptions } from '../../src/ui/viewer';

/** Nothing stops for a reaction (CompileOptions.even, docs/plan/depiction.md 2.21), in every scene of the app. */
const load = (src: string, more = {}): Timeline => {
  const { timeline, errors } = compile(src, { ...compileOptions('pairs'), ...more });
  expect(errors).toEqual([]);
  return timeline!;
};
const SCENES = [...CHAPTERS.map((c) => ({ key: `t/${c.id}`, src: c.script })), ...EXAMPLES.map((x) => ({ key: `x/${x.id}`, src: x.script }))];
const all = SCENES.map(({ key, src }) => ({ key, tl: load(src) }));
const reacting = all.flatMap(({ key, tl }) => tl.steps.map((s, k) => ({ key: `${key} ${k + 1}`, s })).filter(({ s }) => s.slow?.length));
const at = (s: StepAnim, id: string, t: number) => (s.tracks.get(id)?.length ? trackAt(s.tracks.get(id)!, t) : (s.before.atoms.get(id) ?? s.after.atoms.get(id))!);

describe('time runs evenly', () => {
  it('at every moment of every step, also in the instant of a reaction', () => {
    expect(reacting.length).toBeGreaterThan(20);
    for (const { key, s } of reacting) for (let i = 0; i <= 200; i++) expect(rateAt(s, i / 200) * s.duration, `${key} at ${i / 200}`).toBeCloseTo(1, 6);
  });

  it('and nothing in the picture stands still while electrons change place', () => {
    const lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
    let seen = 0;
    for (const { key, tl } of all) {
      const parts: Record<string, { innerHTML: string }> = { '.bg': { innerHTML: '' }, '.dyn': { innerHTML: '' } };
      const view = new StageView({ innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (q: string) => parts[q] } as unknown as SVGSVGElement);
      view.setTimeline(tl);
      tl.steps.forEach((s, k) => {
        if (!s.slow?.length) return;
        const places = (t: number) => {
          view.draw(k, t, { lens, clock: 3 + t * s.duration, motion: true, style: 'pairs', look: 'clear' });
          // (The water about has no names: by its place in the picture.)
          return new Map([...parts['.dyn'].innerHTML.matchAll(/<circle class="atom[^>]*? cx="([^"]+)" cy="([^"]+)"/g)].map((m, i) => [i, { x: +m[1], y: +m[2] }]));
        };
        const [from, to] = [s.slow[0].from, s.slow.at(-1)!.to], n = Math.max(1, Math.floor(((to - from) * s.duration) / 0.25));
        let was = places(from);
        for (let i = 1; i <= n; i++) {
          const now = places(from + ((to - from) * i) / n), ways = [...now].flatMap(([id, p]) => (was.has(id) ? [Math.hypot(p.x - was.get(id)!.x, p.y - was.get(id)!.y)] : []));
          expect(Math.max(...ways), `${key} ${k + 1} part ${i} of ${n}`).toBeGreaterThan(1);
          was = now;
        }
        seen++;
      });
    }
    expect(seen).toBeGreaterThan(20);
  }, 60000);

  it('a step with a reaction is not seen for longer than it was in slow motion', () => {
    const seen = (s: StepAnim) => { let sum = 0; for (let i = 0; i < 4000; i++) sum += 1 / 4000 / rateAt(s, (i + 0.5) / 4000); return sum; };
    for (const { key, src } of SCENES) {
      const was = load(src, { even: false }).steps, now = all.find((x) => x.key === key)!.tl.steps;
      now.forEach((s, k) => { if (s.slow?.length) expect(seen(s), `${key} ${k + 1}`).toBeLessThan(seen(was[k]) + 0.2); });
    }
  }, 60000);
});

describe('a pair of a double bond that is drawn to another atom', () => {
  const pull = (f: number, x = 0) => ({ f, lines: 3, to: { x, y: 60 }, rim: 12, id: 'p', cls: '', tint: 0, op: 1 });
  const edge = (f: number, x = 0) => bowedPouch({ from: { x: -20, y: 0 }, to: { x: 20, y: 0 }, ang: Math.PI / 2, wide: 12 }, pull(f, x)).fill.match(/ d="M([^"]*)Z"/)![1].split('L').map((p) => p.split(' ').map(Number)).map(([px, y]) => ({ x: px, y }));
  /** Its edge on the side of the other atom, from the one atom to the other. */
  const front = (f: number, x = 0) => edge(f, x).slice(0, 19);

  it('bends as a whole, as a drawn string does: one even curve and no point that sticks out', () => {
    for (const f of [0.2, 0.6, 1]) for (const x of [-30, 0, 30]) {
      const p = front(f, x), slope = p.slice(1).map((q, i) => (q.y - p[i].y) / (q.x - p[i].x));
      expect(Math.max(...p.map((q) => q.y)) - p[0].y).toBeGreaterThan(8 * f);
      // (Its slope only ever falls, and never at one place.)
      for (let i = 1; i < slope.length; i++) {
        expect(slope[i], `${f} ${x} ${i}`).toBeLessThan(slope[i - 1] + 0.06);
        expect(slope[i - 1] - slope[i], `${f} ${x} ${i}`).toBeLessThan(0.35);
      }
      // (As wide at its ends as it always is: it is held there.)
      expect(p[0].y).toBeCloseTo(6, 1);
      expect(p.at(-1)!.y).toBeCloseTo(6, 1);
    }
  });

  it('has as many lines however hard it is drawn', () => {
    const count = (f: number) => bowedPouch({ from: { x: -20, y: 0 }, to: { x: 20, y: 0 }, ang: Math.PI / 2, wide: 12 }, pull(f)).lines.match(/class="speed"/g)?.length;
    expect([0.1, 0.4, 0.7, 1].map(count)).toEqual([3, 3, 3, 3]);
  });
});

describe('water in a bubble', () => {
  it('stands with its H (+) to the O (−) of the next, and none lies on another on the way up', () => {
    for (const k of [2, 3, 4, 5, 6]) {
      const s = load(`scene "x"\nstage interface\ncrowd H2O in water 50\nstep "x"\n  boil ${k}\n`).steps[0], b = s.bubbles[0];
      const inside = [...s.before.atoms.values()].filter((a) => a.crowd && a.el === 'O').map((a) => a.id.split('.')[0]).filter((m) => Math.hypot(at(s, `${m}.O`, b.t1 * 0.98).x - b.p1.x, at(s, `${m}.O`, b.t1 * 0.98).y - b.p1.y) < b.r);
      expect(inside.length).toBe(k);
      for (let i = 0; i <= 20; i++) {
        const t = b.t1 * (0.32 + 0.66 * (i / 20)), atoms = inside.flatMap((m) => ['O', 'H1', 'H2'].map((n) => ({ m, r: element(n[0]).r, ...at(s, `${m}.${n}`, t) })));
        for (const [n, p] of atoms.entries()) for (const q of atoms.slice(n + 1)) if (p.m !== q.m) expect(Math.hypot(p.x - q.x, p.y - q.y) / (p.r + q.r), `${k} at ${t.toFixed(2)}`).toBeGreaterThan(0.9);
      }
    }
  });

  it('holds on to nothing any more: no line of attraction goes into the bubble', () => {
    const tl = load('scene "x"\nstage interface\nlens attract on\ncrowd H2O in water 50\nstep "x"\n  boil 4\n'), s = tl.steps[0], b = s.bubbles[0];
    const parts: Record<string, { innerHTML: string }> = { '.bg': { innerHTML: '' }, '.dyn': { innerHTML: '' } };
    const view = new StageView({ innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (q: string) => parts[q] } as unknown as SVGSVGElement);
    view.setTimeline(tl);
    const lines = (t: number) => {
      view.draw(0, t, { lens: { charge: true, attract: true, numbers: false, oxidation: false, arrows: false }, clock: 0, motion: false, style: 'pairs', look: 'clear' });
      const [, x, y, r] = parts['.dyn'].innerHTML.match(/class="bubble" cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/)!.map(Number);
      const all = [...parts['.dyn'].innerHTML.matchAll(/class="attract" x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)].map((m) => m.slice(1).map(Number));
      return { all: all.length, inside: all.filter(([x1, y1, x2, y2]) => Math.hypot(x1 - x, y1 - y) < r - 12 || Math.hypot(x2 - x, y2 - y) < r - 12).length };
    };
    for (const u of [0.35, 0.5, 0.7, 0.9]) {
      const { all, inside } = lines(b.t1 * u);
      expect(all).toBeGreaterThan(10);
      expect(inside, `${u}`).toBe(0);
    }
  });
});
