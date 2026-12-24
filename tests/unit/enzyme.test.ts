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

describe('ATP synthase: everything follows from the turn of the wheel', { timeout: 60000 }, () => {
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

describe('a + that goes through a membrane leaves a − behind, whatever takes it through', { timeout: 60000 }, () => {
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

describe('a phosphate that is joined or cut', { timeout: 60000 }, () => {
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
    const over: string[] = [];
    for (const t of times) {
      for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) {
        const [x, y] = [at(s, a, t), at(s, b, t)], r = element(s.before.atoms.get(a)!.el).r + element(s.before.atoms.get(b)!.el).r;
        if (Math.hypot(x.x - y.x, x.y - y.y) < r * 0.8) over.push(`${a} and ${b} at ${t}`);
      }
    }
    expect(over).toEqual([]);
  });
});

describe('the charge left at a membrane is the charge that has gone', { timeout: 60000 }, () => {
  const M = 'scene "s"\nstage membrane\n';
  /** By how much the charge of a side has changed since the start, and the open marks on it. */
  const sides = (tl: Timeline) => {
    const m = tl.stage.membrane!, mid = (m.y0 + m.y1) / 2;
    const net = (w: World, out: boolean) => {
      const seen = new Set<string>();
      let q = 0;
      for (const a of w.atoms.values()) {
        if (a.gone || seen.has(a.id)) continue;
        const c = component(w, a.id);
        c.forEach((x) => seen.add(x));
        if (c.reduce((s, x) => s + w.atoms.get(x)!.y, 0) / c.length < mid === out) q += componentCharge(w, c);
      }
      return q;
    };
    return tl.steps.map((s) => [false, true].map((out) => ({
      gone: net(s.after, out) - net(tl.initial, out),
      marks: (s.after.left ?? []).filter((l) => !l.with && l.y < mid === out).reduce((n, l) => n + (l.plus ? 1 : -1), 0),
    })));
  };
  const agree = (tl: Timeline, want: number[]) => {
    const all = sides(tl);
    expect(all.map(([inside]) => inside.gone)).toEqual(want);
    // (What came shows itself; a mark stands for what is missing.) On neither side do the marks say another charge than has gone.
    for (const [a, b] of all) expect(a.marks + b.marks).toBe([a, b].reduce((n, s) => n + (s.marks ? s.gone : 0), 0));
    for (const [a, b] of all) if (a.gone) expect(a.marks !== 0 || b.marks !== 0).toBe(true);
  };

  it('when an ion goes out again after it has come in', () => {
    agree(run(`${M}protein p = pump at 300\nprotein k = channel K+ at 650\nplace Na+ in inside x3\nplace K+ in outside x2\nstep "1"\n  pump p 3 Na+ out 2 K+ in\nstep "2"\n  cross K+ via k\nstep "3"\n  cross K+ via k\n`), [-1, -2, -1]);
    agree(run(`${M}protein k = channel K+ at 500\nmol k1 = K+ at 500,500\nstep "1"\n  cross k1 via k\nstep "2"\n  cross k1 via k\nstep "3"\n  cross k1 via k\n`), [-1, 0, -1]);
  });
  it('when it carries two charges, and when it is a − that goes', () => {
    agree(run(`${M}protein c = channel Ca2+ at 500\nplace Ca2+ in outside x3\nstep "1"\n  cross Ca2+ via c\nstep "2"\n  cross Ca2+ via c\n`), [2, 4]);
    agree(run(`${M}protein n = channel Na+ at 300\nprotein c = channel Cl- at 650\nplace Na+ in outside x2\nplace Cl- in outside x2\nstep "1"\n  cross Na+ via n\nstep "2"\n  cross Cl- via c\nstep "3"\n  cross Cl- via c\n`), [1, 0, -1]);
  });
  it('and none that has gone comes back in the same step', () => {
    agree(run(`${M}protein k = channel K+ at 500\nplace K+ in inside x6\nstep "1"\n  cross 5 K+ via k\n`), [-5]);
    expect(compile(`${M}protein k = channel K+ at 500\nplace K+ in inside x2\nplace K+ in outside x1\nstep "1"\n  cross 3 K+ via k\n`, compileOptions('pairs')).errors).toHaveLength(1);
  });
  it('it comes to be where and when the ion goes through', () => {
    for (const id of ['mitochondria', 'root']) for (const s of run(example(id)).steps) for (const l of s.left ?? []) {
      const by = s.after.left!.find((x) => x.id === l.id)!.by!;
      const [mark, ion] = [trackAt(l.keys, l.from), at(s, by, l.from)];
      expect(Math.abs(mark.x - ion.x), `${id}: ${l.id}`).toBeLessThan(30);
      expect(Math.abs(mark.y - ion.y), `${id}: ${l.id}`).toBeLessThan(110);
    }
  });
});

describe('what an author may write with an ATP synthase', { timeout: 60000 }, () => {
  const ex = example('mitochondria');
  it('wherever it stands, no H+ that comes out of it goes through its head', () => {
    for (const [pump, x] of [[130, 340], [150, 380], [170, 440], [170, 590]]) {
      const tl = run(ex.replace('pump at 170', `pump at ${pump}`).replace('synthase at 440', `synthase at ${x}`));
      const box = pressOf(x, tl.stage.membrane!).box;
      for (const s of tl.steps) for (const id of s.after.atoms.keys()) {
        if (!id.startsWith('H+')) continue;
        const through = times.filter((t) => { const p = at(s, id, t); return p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h; });
        expect(through, `${id} at ${x}`).toEqual([]);
      }
    }
  });
  it('wherever it stands and however much water there is, the water that cuts the ATP lies over none of its atoms', () => {
    for (const [from, to] of [['synthase at 440', 'synthase at 380'], ['synthase at 440', 'synthase at 590'], ['H2O in inside 14', 'H2O in inside 20'], ['H2O in inside 14', 'H2O in inside 30']]) {
      expect(ex).toContain(from);
      const tl = run(ex.replace(from, to)), s = tl.steps[6], P = named(tl.initial, 'p', 'P');
      const near = (w: World) => [...w.bonds.values()].filter((b) => b.a === P || b.b === P).map((b) => (b.a === P ? b.b : b.a));
      const come = near(s.after).find((x) => !near(s.before).includes(x))!;
      const over: string[] = [];
      for (const t of times) for (const a of component(s.before, come)) for (const b of component(s.before, P)) {
        const [x, y] = [at(s, a, t), at(s, b, t)], r = element(s.before.atoms.get(a)!.el).r + element(s.before.atoms.get(b)!.el).r;
        if (Math.hypot(x.x - y.x, x.y - y.y) < r * 0.75) over.push(`${a} and ${b} at ${t}`);
      }
      expect(over, to).toEqual([]);
    }
  });
  it('the water that cuts the ATP is in the picture all the way', () => {
    const tl = run(ex), s = tl.steps[6];
    for (const id of component(s.after, named(tl.initial, 'p', 'P'))) {
      const r = element(s.after.atoms.get(id)!.el).r;
      expect(Math.max(...times.map((t) => at(s, id, t).y)), id).toBeLessThan(tl.stage.height - r);
    }
  });
  it('it is told what is missing', () => {
    const base = 'stage mito\nprotein a = synthase at 440\nplace H+ in outside x9\nmol p = H2PO4- at 330,548\nmol d = ADP at 700,548\n';
    const say = (steps: string) => { const r = compile(base + steps, compileOptions('pairs')); return [...r.errors, ...r.warnings].map((x) => x.message).join(' '); };
    expect(say('step "1"\n  bind p.P d.O7 to a\n  cross 3 H+ via a\n')).toContain('단계를 나누어');
    expect(say('step "1"\n  bind p.P d.O7 to a\nstep "2"\n  cross 3 H+ via a\n  condensation p.P d.O7\n')).toContain('단계를 나누어');
    expect(say('step "1"\n  cross 6 H+ via a\nstep "2"\n  bind p.P d.O7 to a\nstep "3"\n  cross 3 H+ via a\nstep "4"\n  condensation p.P d.O7\n')).toContain('3개 더');
    expect(say('step "1"\n  cross 2 H+ via a\n  cross 1 H+ via a\n')).toContain('한 번만');
  });
});
