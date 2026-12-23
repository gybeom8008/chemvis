import { describe, expect, it } from 'vitest';
import { flung, jostled, yielded } from '../../src/engine/body';
import { compile } from '../../src/engine/compile';
import { trackAt, type StepAnim } from '../../src/engine/timeline';
import { component } from '../../src/engine/world';
import { element } from '../../src/chem/elements';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';

/**
 * CompileOptions.weight: things have weight. What is thrown off is stopped by the water in seconds,
 * what wanders is knocked on, the water about gives way only to what comes, the heavier gives less,
 * and what hangs on a molecule swings without its bond giving.
 */
const app = { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true, weight: true } as const;
const scene = (id: string) => {
  const c = CHAPTERS.find((x) => x.id === id);
  const r = compile(c ? sceneOf(c.script) : EXAMPLES.find((x) => x.id === id)!.script, app);
  expect(r.errors, id).toEqual([]);
  return r.timeline!;
};
const at = (s: StepAnim, id: string, t: number) => (s.tracks.has(id) ? trackAt(s.tracks.get(id)!, t) : s.after.atoms.get(id)!);

describe('flung: thrown off, and stopped by the water', () => {
  it('is quick at once, whatever the length of the step, and has all but stopped in about a second', () => {
    for (const secs of [1.8, 2.6, 5]) {
      const f = flung(60, secs);
      expect(f(0)).toBe(0);
      expect(f(1)).toBeCloseTo(1, 6);
      expect((60 * f(0.02 / secs)) / 0.02).toBeGreaterThan(300);
      expect(f(0.45 / secs)).toBeGreaterThan(0.9);
    }
  });
  it('does not start faster the farther it goes, beyond what is believed', () => {
    for (const way of [60, 150, 300]) expect((way * flung(way, 3)(0.01 / 3)) / 0.01).toBeLessThan(520);
  });
});

describe('jostled: knocked on again and again', () => {
  const path = [{ x: 0, y: 0 }, { x: 60, y: 20 }, { x: 100, y: -30 }, { x: 180, y: 0 }];
  const { at: f, knocks } = jostled(path);
  it('covers the whole way, never backwards', () => {
    let last = 0;
    for (let i = 0; i <= 400; i++) {
      expect(f(i / 400)).toBeGreaterThanOrEqual(last - 1e-9);
      last = f(i / 400);
    }
    expect(f(0)).toBeCloseTo(0, 9);
    expect(last).toBeCloseTo(1, 9);
  });
  it('is slow before each knock and quick after it', () => {
    expect(knocks).toHaveLength(3);
    for (const { u } of knocks.slice(1)) expect(f(u + 0.01) - f(u)).toBeGreaterThan(3 * (f(u) - f(u - 0.01)));
  });
});

describe('yielded: the water about gives way to what comes through it', () => {
  const water = (id: string, x: number, y: number) => [{ id: `${id}.O`, el: 'O', x, y }, { id: `${id}.H1`, el: 'H', x: x + 22, y: y + 17 }, { id: `${id}.H2`, el: 'H', x: x - 22, y: y + 17 }];
  const got = yielded({
    water: [water('near', 300, 210), water('far', 300, 420)],
    others: [{ disc: { id: 'ion', el: 'Na', x: 100, y: 200 }, track: [{ t: 0, x: 100, y: 200 }, { t: 1, x: 500, y: 200 }] }],
    secs: 2, knocks: [], box: () => ({ x0: 0, x1: 1000, y0: 0, y1: 1000 }),
  });
  const near = got.find((g) => g.ids[0] === 'near.O')!;
  it('leaves alone what nothing comes near', () => expect(got.some((g) => g.ids[0] === 'far.O')).toBe(false));
  it('stands still until the ion is there, is out of its way as it passes, and comes back behind it', () => {
    const O = near.tracks.get('near.O')!;
    const moved = (t: number) => Math.hypot(trackAt(O, t).x - 300, trackAt(O, t).y - 210);
    expect(moved(0.3)).toBeLessThan(0.5);
    expect(Math.max(...Array.from({ length: 101 }, (_, i) => moved(i / 100)))).toBeGreaterThan(15);
    for (let i = 0; i <= 200; i++) for (const [id, tr] of near.tracks) {
      const p = trackAt(tr, i / 200);
      expect(Math.hypot(p.x - (100 + 2 * i), p.y - 200), `${id} at ${i / 200}`).toBeGreaterThan(0.75 * (element('Na').r + element(id.endsWith('O') ? 'O' : 'H').r));
    }
  });
});

describe('weight in whole scenes', () => {
  it('no water lies over another when a scene starts', { timeout: 60000 }, () => {
    for (const id of ['limestone', 'boiling', 'acid-hcl', 'membrane']) {
      const w = scene(id).initial;
      const water = [...w.atoms.values()].filter((a) => a.crowd && !a.gone);
      for (const a of water) for (const b of water) {
        if (a.id >= b.id || component(w, a.id).includes(b.id)) continue;
        expect(Math.hypot(a.x - b.x, a.y - b.y), `${id} ${a.id} ${b.id}`).toBeGreaterThan(0.8 * (element(a.el).r + element(b.el).r));
      }
    }
  });

  it('what swings on a molecule keeps its bond, and every step starts where the last one ended', { timeout: 60000 }, () => {
    for (const id of ['acid-hcl', 'substitution', 'condensation', 'coordination', 'limestone', 'ice', 'membrane']) {
      const tl = scene(id);
      tl.steps.forEach((s, k) => {
        const D = Math.round(s.duration * 60);
        const len = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
        for (const [key, b] of s.after.bonds) {
          if (!s.before.bonds.has(key) || !s.tracks.has(b.a)) continue;
          const ends = [s.before, s.after].map((w) => len(w.atoms.get(b.a)!, w.atoms.get(b.b)!));
          const ls = Array.from({ length: D + 1 }, (_, i) => len(at(s, b.a, i / D), at(s, b.b, i / D)));
          expect(Math.min(...ls), `${id} ${k + 1} ${key}`).toBeGreaterThan(Math.min(...ends) - 2.5);
          expect(Math.max(...ls), `${id} ${k + 1} ${key}`).toBeLessThan(Math.max(...ends) + 2.5);
        }
        const prev = tl.steps[k - 1];
        if (prev) for (const [a, p] of prev.after.atoms) if (s.after.atoms.has(a) && !p.gone) expect(len(p, at(s, a, 0)), `${id} ${k + 1} ${a}`).toBeLessThan(0.7);
      });
    }
  });

  it('water let go by a condensation is thrown off at once and does not glide to the end of the step', () => {
    const s = scene('condensation').steps[2];
    const O = [...s.after.atoms.values()].find((a) => a.el === 'O' && !a.crowd && component(s.after, a.id).length === 3)!;
    const end = at(s, O.id, 1), hit = s.strike!;
    const left = (secs: number) => { const p = at(s, O.id, Math.min(1, hit + secs / s.duration)); return Math.hypot(p.x - end.x, p.y - end.y); };
    expect(left(0)).toBeGreaterThan(40);
    expect(left(0.6)).toBeLessThan(6);
  });

  it('a pump takes its ions across in one instant, all of a kind together', () => {
    const tl = scene('membrane');
    const s = tl.steps[2], m = tl.stage.membrane!, mid = (m.y0 + m.y1) / 2;
    const passes = (el: string) => [...s.after.atoms.values()].filter((a) => a.el === el && Math.sign(s.before.atoms.get(a.id)!.y - mid) !== Math.sign(a.y - mid)).map((a) => {
      for (let i = 0; i <= 1000; i++) if (Math.sign(at(s, a.id, i / 1000).y - mid) === Math.sign(a.y - mid)) return (i / 1000) * s.duration;
      return NaN;
    });
    const [na, k] = [passes('Na'), passes('K')];
    expect(na).toHaveLength(3);
    expect(k).toHaveLength(2);
    for (const x of [na, k]) expect(Math.max(...x) - Math.min(...x)).toBeLessThan(0.15);
    expect(Math.min(...k)).toBeGreaterThan(Math.max(...na) + 0.5);
  });

  it('an ion that is reduced settles on the side of the plate it comes from: it does not go through the metal', () => {
    const s = scene('cell').steps[3];
    const ion = [...s.after.atoms.values()].find((a) => a.lattice && !s.before.atoms.get(a.id)!.lattice)!;
    const plate = [...s.after.atoms.values()].filter((a) => a.lattice && a.id !== ion.id && a.el === ion.el);
    for (let i = 0; i <= 200; i++) {
      const p = at(s, ion.id, i / 200);
      for (const a of plate) expect(Math.hypot(a.x - p.x, a.y - p.y), `${a.id} at ${i / 200}`).toBeGreaterThan(1.7 * element(ion.el).r);
    }
  });

  it('ice grows from the middle, and every molecule comes from near its place', () => {
    const s = scene('ice').steps[1];
    const O = [...s.after.atoms.values()].filter((a) => a.el === 'O' && s.tracks.has(a.id));
    const c = { x: O.reduce((q, a) => q + a.x, 0) / O.length, y: O.reduce((q, a) => q + a.y, 0) / O.length };
    const rows = O.map((a) => {
      let t = 1000;
      while (t > 0) { const p = at(s, a.id, t / 1000); if (Math.hypot(p.x - a.x, p.y - a.y) > 6) break; t--; }
      return { far: Math.hypot(a.x - c.x, a.y - c.y), set: t / 1000, way: Math.hypot(a.x - s.before.atoms.get(a.id)!.x, a.y - s.before.atoms.get(a.id)!.y) };
    }).sort((p, q) => p.far - q.far);
    const mean = (r: typeof rows) => r.reduce((q, x) => q + x.set, 0) / r.length;
    const third = Math.floor(rows.length / 3);
    expect(mean(rows.slice(0, third))).toBeLessThan(mean(rows.slice(-third)) - 0.2);
    expect(Math.max(...rows.map((r) => r.way))).toBeLessThan(260);
  });
});
