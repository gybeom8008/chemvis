import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import { NOTCH, STROKE, bulgeAt, pressOf, shut, turnAt } from '../../src/engine/enzyme';
import { SEAT, WIRE, flapAt, flapOpen, legOf, seatAt, wireOf } from '../../src/engine/relay';
import { trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
import { component, componentCharge, type World } from '../../src/engine/world';
import { element } from '../../src/chem/elements';
import { CHAPTERS } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';
import { compileOptions } from '../../src/ui/viewer';

/** `narrow`: with no room for the O of an electron transport chain, which is said (and nothing else is). */
const run = (src: string, narrow = false): Timeline => {
  const r = compile(src, compileOptions('pairs'));
  expect(r.errors).toEqual([]);
  expect(narrow ? r.warnings.filter((w) => !w.message.includes('산소')) : r.warnings).toEqual([]);
  return r.timeline!;
};
const example = (id: string) => EXAMPLES.find((e) => e.id === id)!.script;
const at = (s: StepAnim, id: string, t: number) => (s.tracks.has(id) ? trackAt(s.tracks.get(id)!, t) : s.after.atoms.get(id)!);
const named = (w: World, name: string, label: string) => [...w.atoms.values()].find((a) => a.id === `${name}.${label}`)!.id;
const times = Array.from({ length: 101 }, (_, i) => i / 100);

describe('ATP synthase: everything follows from the turn of the wheel', { timeout: 60000 }, () => {
  const tl = run(example('mitochondria'));
  const [repel, bind, first, pump, press, join, open, cut] = tl.steps;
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
  it('shows as many − below as + have gone up: it is on the O that the electrons have gone to', () => {
    const charge = (w: World) => ['e.O1', 'e.O2', 'e.O3'].map((id) => componentCharge(w, component(w, id)));
    expect([bind, first, pump, press, open].map((s) => charge(s.after))).toEqual([[0, 0, 0], [-2, 0, 0], [-2, -2, -2], [-2, -1, 0], [0, 0, 0]]);
    expect([first, pump, press, open].map((s) => s.after.left!.filter((l) => !l.with).length)).toEqual([2, 6, 3, 0]);
    // What comes down joins them: three molecules of water.
    for (const id of ['e.O1', 'e.O2', 'e.O3']) expect(component(open.after, id)).toHaveLength(3);
  });
});

describe('an electron transport chain: an O below draws the electrons, and they draw the H+', { timeout: 60000 }, () => {
  const tl = run(example('mitochondria'));
  const m = tl.stage.membrane!, chain = tl.initial.proteins.find((p) => p.relay)!, { side, seats } = chain.relay!;
  const drives = tl.steps.filter((s) => s.carriers?.length);
  const go = (s: StepAnim, c: NonNullable<StepAnim['carriers']>[number], t: number) => trackAt(c.keys, t);

  it('every pair ends on an O of its own, in the place that was empty, in the moment in which that O becomes −', () => {
    expect(drives.map((s) => s.carriers!.length)).toEqual([1, 2]);
    drives.flatMap((s) => s.carriers!.map((c) => ({ s, c }))).forEach(({ s, c }, i) => {
      const O = s.after.atoms.get(seats[i])!, end = go(s, c, c.there!);
      expect(Math.hypot(end.x - O.x, end.y - (O.y - element('O').r - 5.5))).toBeLessThan(1);
      const stage = s.stages!.find((x) => x.world.atoms.get(O.id)!.lp === 4)!;
      expect(stage.from).toBeCloseTo(c.there!, 6);
      expect(s.before.atoms.get(O.id)!.skip).toBe(1);
      expect(O.skip).toBeUndefined();
    });
  });
  it('takes two H+ along on its back, the whole of the way up, and they stay above', () => {
    for (const s of drives) for (const c of s.carriers!) {
      expect(c.takes).toHaveLength(2);
      for (const x of c.takes!) {
        const from = x.from + 0.4 / s.duration;
        for (const t of times.map((u) => from + (x.free - 0.7 / s.duration - from) * u)) {
          const [e, h] = [go(s, c, t), at(s, x.id, t)];
          expect(Math.hypot(e.x - h.x, e.y - h.y), `${x.id} at ${t.toFixed(2)}`).toBeLessThan(24);
        }
        expect(s.after.atoms.get(x.id)!.y).toBeLessThan(m.y0);
      }
    }
  });
  it('goes down where no H+ can: the wire is narrower than one, and none is ever in it', () => {
    expect(WIRE).toBeLessThan(2 * element('H').r);
    const wire = wireOf(chain.x, side);
    for (const s of tl.steps) for (const id of s.after.atoms.keys()) if (id.startsWith('H+')) {
      for (const t of times) { const p = at(s, id, t); expect(Math.abs(p.x - wire) < 20 && p.y > m.y0 - 10 && p.y < m.y1 + 40, `${id} at ${t}`).toBe(false); }
    }
  });
  it('is faster the nearer it comes to the O', () => {
    const [s] = drives, c = s.carriers![0], free = c.takes![0].free, v = (t: number) => { const [p, q] = [go(s, c, t - 0.004), go(s, c, t + 0.004)]; return Math.hypot(p.x - q.x, p.y - q.y); };
    const speeds = [0.2, 0.4, 0.6, 0.8, 0.95].map((u) => v(free + (c.there! - free) * u));
    speeds.slice(1).forEach((x, i) => expect(x).toBeGreaterThan(speeds[i]));
  });
  it('opens its flap for what pushes up from below, and is shut at all other times', () => {
    const x = legOf(chain.x, side), y = flapAt(m);
    expect(flapOpen(chain.x, side, m, [{ x, y: y + 40, r: 10 }])).toBe(0);
    expect(flapOpen(chain.x, side, m, [{ x, y, r: 10 }])).toBeGreaterThan(0.8);
    expect(flapOpen(chain.x, side, m, [{ x, y: y - 50, r: 10 }])).toBe(0);
    expect(flapOpen(chain.x, side, m, [{ x: x + 60, y, r: 10 }])).toBe(0);
  });
  it('stands the other way round where there is no room; and where an O would be missing it is the plain pump, and says so', () => {
    const src = (pump: number, wheel: number) => example('mitochondria').replace('pump at 124', `pump at ${pump}`).replace('synthase at 520', `synthase at ${wheel}`);
    const made = (pump: number, wheel: number) => compile(src(pump, wheel), compileOptions('pairs'));
    const kinds = (pump: number, wheel: number) => { const r = made(pump, wheel).timeline!.initial.proteins.find((p) => p.kind === 'pump')!.relay; return r ? [r.side, r.seats.length] : null; };
    // (As the guide has it: 190 for the first O and 84 for each one more.)
    for (const [pump, wheel] of [[124, 520], [60, 418], [124, 482]]) expect([kinds(pump, wheel), made(pump, wheel).warnings]).toEqual([[1, 3], []]);
    for (const [pump, wheel] of [[124, 440], [170, 440], [124, 340]]) {
      const { errors, warnings, timeline } = made(pump, wheel);
      expect([errors, timeline!.initial.proteins.find((p) => p.kind === 'pump')!.relay]).toEqual([[], undefined]);
      expect(warnings.map((w) => w.message).join()).toContain('산소 3개');
      // (No label for what is not there.)
      expect(timeline!.steps[2].notes).toEqual([]);
    }
    const right = run('stage mito\nprotein e = pump at 880\nplace H+ at 860,380 x3\nplace H+ at 860,430 x3\nstep "x"\n  pump e 6 H+ out by e-\n');
    expect(right.initial.proteins[0].relay).toEqual({ side: -1, seats: ['e.O1', 'e.O2', 'e.O3'] });
    expect(right.steps[0].after.atoms.get('e.O3')!.lp).toBe(4);
    expect(seatAt(100, -1, m, 1).x - seatAt(100, -1, m, 0).x).toBe(-SEAT);
  });
  it('as many − come to be below as H+ have gone up, wherever it stands', () => {
    for (const pump of [124, 170]) {
      const r = compile(`stage mito\nprotein e = pump at ${pump}\nprotein a = synthase at ${pump === 124 ? 520 : 440}\nplace H+ at 44,366 x2\nplace H+ at 44,406 x2\nplace H+ at 44,446 x2\nstep "x"\n  pump e 6 H+ out by e-\nstep "y"\n  cross 6 H+ via a\n`, compileOptions('pairs'));
      expect(r.errors).toEqual([]);
      const [up, down] = r.timeline!.steps.map((s) => s.after);
      expect((up.left ?? []).filter((l) => !l.with)).toHaveLength(6);
      expect((down.left ?? []).filter((l) => !l.with)).toHaveLength(0);
    }
  });
  it('one pair is on its way at a time', () => {
    const go = (tl.steps[3].carriers ?? []).map((c) => [c.from, c.there!]);
    expect(go).toHaveLength(2);
    expect(go[1][0]).toBeGreaterThan(go[0][1]);
  });
  it('may have the name of a molecule: that name then stands for the molecule', () => {
    const lines = ['protein p = pump at 124', 'protein a = synthase at 520', 'place H+ at 44,366 x4', 'place H+ at 44,430 x2', 'mol p = H2PO4- at 400,548', 'mol d = ADP at 780,548'];
    for (const list of [lines, [...lines.slice(4), ...lines.slice(0, 4)]]) {
      const tl = run(`stage mito\n${list.join('\n')}\nstep "1"\n  bind p.P d.O7 to a\nstep "2"\n  pump p 6 H+ out by e-\nstep "3"\n  cross 3 H+ via a\nstep "4"\n  condensation p.P d.O7\n`);
      expect(tl.initial.proteins.find((p) => p.kind === 'pump')!.relay!.seats).toHaveLength(3);
      expect(component(tl.steps[3].after, named(tl.initial, 'p', 'P'))).toContain(named(tl.initial, 'd', 'O7'));
    }
  });
  it('knows where the other proteins really stand', () => {
    for (const other of ['synthase at 700', 'synthase', 'channel H+']) {
      const tl = compile(`stage mito\nprotein e = pump at 300\nprotein a = ${other}\nplace H+ at 44,366 x6\nstep "x"\n  pump e 6 H+ out by e-\n`, compileOptions('pairs')).timeline!;
      const [e, a] = tl.initial.proteins, box = a.kind === 'synthase' ? pressOf(a.x, m).box : { x: a.x - 36, w: 72 };
      for (const id of e.relay?.seats ?? []) { const { x } = tl.initial.atoms.get(id)!; expect(x > box.x - 30 && x < box.x + box.w + 30, `${other}: ${id}`).toBe(false); }
    }
  });
  it('its O are for its own electrons, and it goes in a step of its own', () => {
    const head = 'stage mito\nprotein e = pump at 124\nplace H+ at 44,366 x2\nmol a = H3O+ at 700,450\nmol b = OH- at 780,450\n';
    const says = (steps: string) => compile(head + steps, compileOptions('pairs')).errors.map((x) => x.message).join();
    expect(says('step "x"\n  transfer a.H1 to e.O1\nstep "y"\n  pump e 2 H+ out by e-\n')).toContain('전자 전달계에 딸린 산소');
    expect(says('step "x"\n  approach b.O a.H1\nstep "y"\n  pump e 2 H+ out by e-\n  transfer a.H1 to b.O\n')).toContain('단계를 나누어');
    expect(says('step "x"\n  approach b.O a.H1\nstep "y"\n  pump e 2 H+ out by e-\nstep "z"\n  transfer a.H1 to b.O\n')).toBe('');
  });
  it('an ATP synthase to the left of it does not send H+ to it through its own head', () => {
    const right = run('stage mito\nprotein a = synthase at 300\nprotein e = pump at 900\nplace H+ at 940,360 x4\nstep "x"\n  pump e 4 H+ out by e-\nstep "y"\n  cross 3 H+ via a\n');
    const box = pressOf(300, m).box, s = right.steps[1];
    for (const id of s.tracks.keys()) if (s.before.atoms.get(id)!.el === 'H') for (const t of times) {
      const p = at(s, id, t);
      expect(p.x > box.x - 4 && p.x < box.x + box.w + 4 && p.y > box.y - 4 && p.y < box.y + box.h + 4).toBe(false);
    }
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
    for (const s of [tl.steps[5], tl.steps[7]]) {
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
    const s = tl.steps[7], P = named(tl.initial, 'p', 'P');
    const near = (id: string) => [...s.before.bonds.values()].filter((b) => b.a === id || b.b === id).map((b) => (b.a === id ? b.b : b.a));
    const come = [...s.after.bonds.values()].filter((b) => b.a === P || b.b === P).map((b) => (b.a === P ? b.b : b.a)).find((x) => !near(P).includes(x))!;
    const hit = s.slow![0].from * 0.99, p = at(s, P, hit);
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
    for (const [pump, x] of [[124, 340], [124, 440], [124, 520], [150, 590]]) {
      const tl = run(ex.replace('pump at 124', `pump at ${pump}`).replace('synthase at 520', `synthase at ${x}`), x < 482);
      const box = pressOf(x, tl.stage.membrane!).box;
      for (const s of tl.steps) for (const id of s.after.atoms.keys()) {
        if (!id.startsWith('H+')) continue;
        const through = times.filter((t) => { const p = at(s, id, t); return p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h; });
        expect(through, `${id} at ${x}`).toEqual([]);
      }
    }
  });
  it('wherever it stands and however much water there is, the water that cuts the ATP lies over none of its atoms', () => {
    for (const [from, to] of [['synthase at 520', 'synthase at 450'], ['synthase at 520', 'synthase at 590'], ['H2O in inside 12', 'H2O in inside 18'], ['H2O in inside 12', 'H2O in inside 28']]) {
      expect(ex).toContain(from);
      const tl = run(ex.replace(from, to), to.endsWith(' 450')), s = tl.steps[7], P = named(tl.initial, 'p', 'P');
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
    const tl = run(ex), s = tl.steps[7];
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
