import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import { NOTCH, STROKE, bulgeAt, pressOf, shut, turnAt } from '../../src/engine/enzyme';
import { trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
import { component, componentCharge, type World } from '../../src/engine/world';
import { element } from '../../src/chem/elements';
import { CHAPTERS } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';
import { compileOptions } from '../../src/ui/viewer';

const run = (src: string): Timeline => {
  const r = compile(src, compileOptions('pairs'));
  expect(r.errors).toEqual([]);
  expect(r.warnings).toEqual([]);
  return r.timeline!;
};
const example = (id: string) => EXAMPLES.find((e) => e.id === id)!.script;
const at = (s: StepAnim, id: string, t: number) => (s.tracks.has(id) ? trackAt(s.tracks.get(id)!, t) : s.after.atoms.get(id)!);
const named = (w: World, name: string, label: string) => [...w.atoms.values()].find((a) => a.id === `${name}.${label}`)!.id;
const times = Array.from({ length: 101 }, (_, i) => i / 100);

describe('ATP synthase: everything follows from the turn of the wheel', () => {
  const tl = run(example('mitochondria'));
  const [repel, bind, pump, press, join, open, cut] = tl.steps;
  const m = tl.stage.membrane!;
  const enzyme = press.after.proteins.find((p) => p.kind === 'synthase')!;
  const P = named(tl.initial, 'p', 'P'), O7 = named(tl.initial, 'd', 'O7');

  it('turns by one notch for each H+ that goes through', () => {
    expect(press.turns![0].at).toHaveLength(3);
    expect(enzyme.turn).toBe(3 * NOTCH);
    expect(open.after.proteins.find((p) => p.kind === 'synthase')!.turn).toBe(6 * NOTCH);
  });
  it('moves the phosphate exactly as the bulge of the axle moves, and nothing else in the pocket', () => {
    const face = (t: number) => bulgeAt(turnAt(press.turns![0], t, press.duration));
    const x0 = at(press, P, 0).x - face(0);
    for (const t of times) {
      expect(at(press, P, t).x - face(t)).toBeCloseTo(x0, 1);
      expect(at(press, O7, t).x).toBeCloseTo(at(press, O7, 0).x, 6);
    }
    expect(at(press, P, 1).x - at(press, P, 0).x).toBeCloseTo(STROKE, 1);
    expect(shut(enzyme.turn!)).toBeCloseTo(1, 6);
  });
  it('joins the two only when they are pressed, and lets the ATP go when the axle has turned away', () => {
    const box = pressOf(enzyme.x, m).box;
    const atp = component(join.after, P);
    expect(atp).toContain(O7);
    expect(Math.min(...atp.map((id) => open.after.atoms.get(id)!.y))).toBeGreaterThan(box.y + box.h);
    // (It is still in the pocket for as long as the axle presses on it.)
    const t = times.find((x) => shut(turnAt(open.turns![0], x, open.duration)) < 0.6)!;
    for (const id of atp) expect(at(open, id, t).y).toBeCloseTo(at(open, id, 0).y, 6);
    const early = compile(example('mitochondria').replace('cross 3 H+ via a', 'cross 1 H+ via a'), compileOptions('pairs'));
    expect(early.warnings.map((w) => w.message).join()).toContain('주머니');
  });
  it('brings two of the same charge near, without touching, and throws them back', () => {
    const gap = (s: StepAnim, t: number, w = s.before) => {
      const [p, q] = [component(w, P), component(w, O7)];
      return Math.min(...p.flatMap((x) => q.map((y) => Math.hypot(at(s, x, t).x - at(s, y, t).x, at(s, x, t).y - at(s, y, t).y) - element(s.before.atoms.get(x)!.el).r - element(s.before.atoms.get(y)!.el).r)));
    };
    const all = times.map((t) => gap(repel, t));
    const nearest = all.indexOf(Math.min(...all));
    expect(all[nearest]).toBeGreaterThan(18);
    expect(all[100]).toBeGreaterThan(all[nearest] + 40);
    expect(repel.pushes!.length).toBeGreaterThan(0);
    // The two pieces of a cut ATP are both − as well.
    expect(gap(cut, 1, cut.after)).toBeGreaterThan(70);
    const r = compile('stage solution\nmol a = Na+ at left\nmol b = Cl- at right\nstep "x"\n  repel a b\n', compileOptions('pairs'));
    expect(r.errors[0].message).toContain('부호');
  });
  // (Water may lie against the frame.)
  it('keeps everything that is not in the pocket out of the head', () => {
    const { box } = pressOf(enzyme.x, m);
    const held = new Set([...component(bind.after, P), ...component(bind.after, O7)]);
    for (const s of tl.steps) for (const a of s.after.atoms.values()) {
      if (held.has(a.id) || a.gone) continue;
      expect(a.x > box.x + 12 && a.x < box.x + box.w - 12 && a.y > m.y1 + 12 && a.y < box.y + box.h - 12, `${tl.steps.indexOf(s) + 1} ${a.id} ${a.x.toFixed(0)},${a.y.toFixed(0)}`).toBe(false);
    }
  });
  it('shows as many − below as + have gone up, and each + that comes down lies beside one', () => {
    expect(pump.after.left).toHaveLength(6);
    expect(press.after.left!.filter((l) => l.with)).toHaveLength(3);
    expect(open.after.left!.filter((l) => l.with)).toHaveLength(6);
    for (const l of open.after.left!) {
      const h = open.after.atoms.get(l.with!)!;
      expect(Math.hypot(h.x - l.x, h.y - l.y)).toBeLessThan(40);
    }
    expect(pump.carriers).toHaveLength(2);
  });
});

describe('a + that goes through a membrane leaves a − behind, whatever takes it through', () => {
  const across = (w: World) => (w.left ?? []).filter((l) => !l.with).length;
  it('the resting cell: more + go out than come in', () => {
    const tl = run(CHAPTERS.find((c) => c.id === 'membrane')!.script);
    expect(tl.steps.map((s) => across(s.after))).toEqual([0, 0, 0, 1, 2]);
  });
  it('the root hair: K+ goes to the − that H+ has left', () => {
    const tl = run(example('root'));
    const last = tl.steps.at(-1)!.after;
    const k = [...last.atoms.values()].find((a) => a.el === 'K')!;
    expect(last.left!.some((l) => l.with === k.id)).toBe(true);
    expect(across(last)).toBe(1);
  });
  it('and nothing is left behind by what has no charge', () => {
    const tl = run(CHAPTERS.find((c) => c.id === 'osmosis')!.script);
    expect(tl.steps.at(-1)!.after.left ?? []).toEqual([]);
  });
});

describe('a phosphate that is joined or cut', () => {
  it('keeps its four bonds as far apart as they can be', () => {
    const tl = run(example('mitochondria'));
    for (const s of [tl.steps[4], tl.steps[6]]) {
      const w = s.after;
      const P = w.atoms.get(named(tl.initial, 'p', 'P'))!;
      const angs = [...w.bonds.values()].filter((b) => b.a === P.id || b.b === P.id).map((b) => w.atoms.get(b.a === P.id ? b.b : b.a)!).map((x) => (Math.atan2(x.y - P.y, x.x - P.x) * 180) / Math.PI).sort((p, q) => p - q);
      expect(angs).toHaveLength(4);
      angs.forEach((a, i) => expect(i ? a - angs[i - 1] : a + 360 - angs[3]).toBeGreaterThan(75));
      expect(componentCharge(w, component(w, P.id))).toBeLessThan(0);
    }
  });
  it('makes room for the water that cuts it: five stand evenly round P, and nothing lies over anything', () => {
    const tl = run(example('mitochondria'));
    const s = tl.steps[6], P = named(tl.initial, 'p', 'P');
    const near = (id: string) => [...s.before.bonds.values()].filter((b) => b.a === id || b.b === id).map((b) => (b.a === id ? b.b : b.a));
    const come = [...s.after.bonds.values()].filter((b) => b.a === P || b.b === P).map((b) => (b.a === P ? b.b : b.a)).find((x) => !near(P).includes(x))!;
    const hit = s.strike! * 0.98, p = at(s, P, hit);
    const angs = [...near(P), come].map((x) => at(s, x, hit)).map((x) => (Math.atan2(x.y - p.y, x.x - p.x) * 180) / Math.PI).sort((a, b) => a - b);
    expect(angs).toHaveLength(5);
    angs.forEach((a, i) => expect(Math.abs((i ? a - angs[i - 1] : a + 360 - angs[4]) - 72)).toBeLessThan(4));
    const all = [...component(s.before, P), ...component(s.before, come)];
    for (const t of times) {
      if (t < 0.36) continue;
      for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) {
        const [x, y] = [at(s, a, t), at(s, b, t)], r = element(s.before.atoms.get(a)!.el).r + element(s.before.atoms.get(b)!.el).r;
        expect(Math.hypot(x.x - y.x, x.y - y.y), `${a} and ${b} at ${t}`).toBeGreaterThan(r * 0.8);
      }
    }
  });
});
