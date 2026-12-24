import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import { element } from '../../src/chem/elements';
import { bodyGoes, freedAt, GIVES, landsAt, momentOf, NEXT_SOLO, REACH_FIRM, reachAt, trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
import { pressedPouch } from '../../src/render/pouch';
import { StageView } from '../../src/render/view';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';
import { compileOptions } from '../../src/ui/viewer';

/**
 * CompileOptions.flow: what lets a bond go is the push of the electrons that come. Charge goes through the atoms with
 * them, presses on the old pair, and the two that were bonded fly apart in the moment that lets go.
 */
const load = (src: string): Timeline => {
  const r = compile(src, compileOptions('pairs'));
  expect(r.errors).toEqual([]);
  return r.timeline!;
};
const SCENES = [...CHAPTERS.map((c) => ({ key: `t/${c.id}`, src: sceneOf(c.script) })), ...EXAMPLES.map((x) => ({ key: `x/${x.id}`, src: x.script }))];
const scene = (key: string): Timeline => load(SCENES.find((s) => s.key === key)!.src);
const all = SCENES.map((s) => ({ key: s.key, tl: load(s.src) }));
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
const K = REACH_FIRM;
const movesOf = (s: StepAnim) => [...s.arrows.flatMap((ar) => (ar.src && ar.dst ? [{ src: ar.src, dst: ar.dst }] : [])), ...(s.shifts ?? [])];
const at = (s: StepAnim, id: string, t: number) => (s.tracks.has(id) ? trackAt(s.tracks.get(id)!, t) : (s.after.atoms.get(id) ?? s.before.atoms.get(id))!);
const apart = (s: StepAnim, a: string, b: string, t: number) => { const [p, q] = [at(s, a, t), at(s, b, t)]; return Math.hypot(p.x - q.x, p.y - q.y); };
/** The moment (0..1 of the step) at which the pair with place `rank` has gone the part `x` of its way. */
const when = (s: StepAnim, rank: number, x: number) => s.phase!.b0 + (s.phase!.b1 - s.phase!.b0) * momentOf(x, K, rank, Math.max(0, ...(s.chain ?? [])), s.next);
/** The bonds that break in a step as a pair (or an electron) of theirs is left with one of the two atoms, the last to go of each. */
const breaks = (s: StepAnim) => movesOf(s).flatMap((m, i) => {
  if (m.src.kind !== 'bond' || m.dst.kind !== 'atom') return [];
  const [a, b] = [m.src.a, m.src.b!];
  return (s.after.bonds.get([a, b].sort().join('|')) ?? [...s.after.bonds.values()].find((x) => [x.a, x.b].includes(a) && [x.a, x.b].includes(b))) ? [] : [{ a, b, keeps: m.dst.a, rank: s.chain?.[i] ?? 0 }];
});
const steps = all.flatMap(({ key, tl }) => tl.steps.map((s, k) => ({ key: `${key} ${k + 1}`, s, tl, k })).filter(({ s }) => s.phase && s.slow?.length && breaks(s).length));

describe('electrons that come push off those that are there', () => {
  it('there is something to look at', () => {
    expect(steps.length).toBeGreaterThan(15);
  });

  it('an atom is held by its old bond until that lets go', () => {
    for (const { key, s } of steps) for (const { a, b, rank } of breaks(s)) {
      const rest = apart(s, a, b, s.phase!.b0);
      for (let i = 0; i <= 20; i++) {
        const t = s.phase!.b0 + ((when(s, rank, GIVES) - s.phase!.b0) * i) / 20;
        expect(apart(s, a, b, t) / rest, `${key} ${a}–${b} at ${t.toFixed(4)}`).toBeLessThan(1.13);
      }
    }
  });

  it('the last bond that breaks: the two fly apart in the moment it lets go, and never come back', () => {
    for (const { key, s } of steps) {
      const last = breaks(s).reduce((p, q) => (q.rank > p.rank ? q : p));
      const go = when(s, last.rank, GIVES), end = s.slow!.at(-1)!.to;
      const n = 12, gaps = Array.from({ length: n + 1 }, (_, i) => apart(s, last.a, last.b, go + ((end - go) * i) / n));
      expect(gaps[n] - gaps[0], key).toBeGreaterThan(1.5);
      for (let i = 1; i <= n; i++) expect(gaps[i] - gaps[i - 1], `${key} ${i}`).toBeGreaterThan(-0.4);
    }
  });

  it('an atom that changes hands is with its taker before the instant is over', () => {
    let seen = 0;
    for (const { key, s } of steps) for (const h of s.handed ?? []) {
      const held = breaks(s).find((x) => [x.a, x.b].includes(h.id) && [x.a, x.b].includes(h.from));
      if (!held) continue;
      seen++;
      const there = apart(s, h.id, h.to, 1), last = Math.max(0, ...(s.chain ?? []));
      const lands = s.phase!.b0 + (s.phase!.b1 - s.phase!.b0) * landsAt(K, held.rank, last, s.next);
      expect(lands, key).toBeLessThan(s.slow!.at(-1)!.to);
      expect(Math.abs(apart(s, h.id, h.to, lands) - there), key).toBeLessThan(2.5);
      expect(apart(s, h.id, h.to, when(s, held.rank, GIVES)) - there, key).toBeGreaterThan(4);
    }
    expect(seen).toBeGreaterThan(10);
  });

  it('the pair holds against the push, and then is off fast at first', () => {
    const go = (x: number) => bodyGoes('leave', K.snap + (K.hit - K.snap) * x, K, true, true);
    expect([go(GIVES).long, go(GIVES).up, go(GIVES).ang, go(GIVES).charge]).toEqual([0, 0, 0, 0]);
    const first = go(GIVES + 0.1).long, second = go(GIVES + 0.2).long - first;
    expect(first).toBeGreaterThan(0.4);
    expect(second).toBeLessThan(first);
    expect([go(1).long, go(1).up, go(1).ang, go(1).charge]).toEqual([1, 1, 1, 1]);
    // (The colour goes with the pair, not after it.)
    expect(go(GIVES + 0.62 * (1 - GIVES)).charge).toBeCloseTo(1, 5);
  });

  it('the way of the atom has no jump in it', () => {
    for (const last of [0, 1, 3]) for (let rank = 0; rank <= last; rank++) {
      let was = freedAt(0, K, rank, last, NEXT_SOLO);
      for (let i = 1; i <= 20000; i++) {
        const now = freedAt(i / 20000, K, rank, last, NEXT_SOLO);
        expect(Math.abs(now - was)).toBeLessThan(0.03);
        was = now;
      }
      expect(freedAt(1, K, rank, last)).toBeCloseTo(reachAt(1, K), 6);
    }
  });
});

/** The colours across an atom, from the one end of its gradient to the other, as (colour name, percent). */
const across = (html: string, id: string): { x: number; y: number; q: number[] } | null => {
  const fill = html.match(new RegExp(`data-id="${id}"[^>]*style="fill:url\\(#([^)]+)\\)"`))?.[1];
  if (!fill) return null;
  const g = html.match(new RegExp(`<linearGradient id="${fill}"([^>]*)>(.*?)</linearGradient>`))!;
  const v = (k: string) => +g[1].match(new RegExp(` ${k}="([^"]+)"`))![1];
  return { x: v('x2') - v('x1'), y: v('y2') - v('y1'), q: [...g[2].matchAll(/stop-color:(?:color-mix\(in srgb, var\(--q-(pos|neg)\) (\d+)%|[^"]*)/g)].map((m) => (m[1] ? (m[1] === 'pos' ? 1 : -1) * +m[2] : 0)) };
};

describe('charge goes through an atom with the electrons', () => {
  const NEUTRAL = scene('t/neutralization'), SUBST = scene('t/substitution');
  const event = (tl: Timeline) => tl.steps.findIndex((s) => s.slow?.length && breaks(s).length);

  it('comes in on the side the electrons come from, and goes out on the side they leave by', () => {
    const k = event(NEUTRAL), s = NEUTRAL.steps[k], draw = drawer(NEUTRAL);
    const [taker, h, keeper] = ['b.O', 'a.H1', 'a.O'];
    // Halfway through the turn of the first pair: H is blue where the taker is and not yet on its other side.
    const come = across(draw(k, when(s, 0, 0.5)), h)!;
    const way = (id: string, t: number) => { const [p, q] = [at(s, h, t), at(s, id, t)]; return { x: q.x - p.x, y: q.y - p.y }; };
    const to = way(taker, when(s, 0, 0.5));
    const facing = come.x * to.x + come.y * to.y > 0 ? come.q : [...come.q].reverse();
    expect(facing.at(-1)!).toBeLessThan(-30);
    expect(facing[0]).toBeGreaterThan(-10);
    // As the old pair goes, H keeps its blue longest on the side it goes by.
    const t = when(s, 1, GIVES + 0.3 * (1 - GIVES));
    const gone = across(draw(k, t), h)!, out = way(keeper, t);
    const side = gone.x * out.x + gone.y * out.y > 0 ? gone.q : [...gone.q].reverse();
    expect(side.at(-1)!).toBeLessThan(side[0] - 15);
    // And the one that keeps the pair turns blue from that side on.
    const kept = across(draw(k, t), keeper)!, from = { x: -out.x, y: -out.y };
    const fill = kept.x * from.x + kept.y * from.y > 0 ? kept.q : [...kept.q].reverse();
    expect(fill.at(-1)!).toBeLessThan(fill[0] - 15);
  });

  it('is of one colour all over again when nothing moves', () => {
    for (const tl of [NEUTRAL, SUBST]) {
      const k = event(tl), s = tl.steps[k], draw = drawer(tl);
      for (const t of [s.phase!.b0 - 0.01, s.phase!.b0 + 0.001, s.phase!.b1 + 0.01, 1]) expect(draw(k, t)).not.toMatch(/-tide\d/);
    }
  });

  it('never jumps from one frame to the next', () => {
    for (const key of ['t/neutralization', 't/substitution', 't/condensation', 'x/limestone', 'x/mitochondria', 't/addition', 't/ionic', 't/redox']) {
      const tl = scene(key), draw = drawer(tl);
      tl.steps.forEach((s, k) => {
        if (!s.slow?.length || s.stages || !(breaks(s).length || s.arrows.some((ar) => ar.kind === 'single' && ar.src?.kind !== 'bond' && ar.dst?.kind === 'atom'))) return;
        for (const { from, to, seconds } of s.slow) {
          const n = Math.round(seconds * 60);
          let last = new Map<string, number[]>();
          for (let i = 0; i <= n; i++) {
            const html = draw(k, from + ((to - from) * i) / n);
            const now = new Map<string, number[]>();
            for (const id of new Set(movesOf(s).flatMap((m) => [m.src.a, m.src.b, m.dst.a, m.dst.b].filter((x): x is string => !!x)))) {
              const g = across(html, id);
              const flat = html.match(new RegExp(`data-id="${id}"[^>]*style="fill:color-mix\\(in srgb, var\\(--q-(pos|neg)\\) (\\d+)%`));
              now.set(id, g ? g.q : [flat ? (flat[1] === 'pos' ? 1 : -1) * +flat[2] : 0]);
              const mean = (q: number[]) => q.reduce((x, y) => x + y, 0) / q.length;
              if (last.has(id)) expect(Math.abs(mean(now.get(id)!) - mean(last.get(id)!)), `${key} ${k + 1} ${id} frame ${i}`).toBeLessThan(16);
            }
            last = now;
          }
        }
      });
    }
  }, 60000);

  it('a bond that is shared out electron by electron makes nothing + or −', () => {
    const tl = scene('t/radical'), draw = drawer(tl);
    tl.steps.forEach((s, k) => {
      if (!s.slow?.length) return;
      for (let i = 1; i < 20; i++) expect(draw(k, s.slow[0].from + ((s.slow[0].to - s.slow[0].from) * i) / 20)).not.toMatch(/-tide\d/);
    });
  });
});

describe('a pouch that is pushed', () => {
  const body = { foot: { x: 0, y: 0 }, ang: 0, long: 20, wide: 14, up: 10 };
  const by = (f: number) => ({ f, at: { x: 40, y: 0 }, rim: 12, id: 'x', cls: '', tint: 0, op: 1 });
  const points = (f: number) => [...pressedPouch(body, by(f)).fill.match(/ d="([^"]+)"/)![1].matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({ x: +m[1], y: +m[2] }));
  it('is as it always is when nothing presses on it', () => {
    expect(Math.max(...points(0).map((p) => p.x))).toBeCloseTo(27, 1);
    expect(Math.max(...points(0).map((p) => p.y))).toBeCloseTo(7, 1);
  });
  it('is pressed off the atom that pushes, along its edge, and wider there', () => {
    const p = points(1);
    for (const q of p) expect(Math.hypot(q.x - 40, q.y)).toBeGreaterThan(12 + 3.3);
    expect(Math.max(...p.map((q) => q.y))).toBeGreaterThan(8.5);
    // (Hollow: its middle stands further back than its sides.)
    const front = p.filter((q) => q.x > 20);
    const middle = front.filter((q) => Math.abs(q.y) < 1).map((q) => q.x), sides = front.filter((q) => Math.abs(q.y) > 4 && Math.abs(q.y) < 7).map((q) => q.x);
    expect(Math.max(...sides)).toBeGreaterThan(Math.max(...middle) + 0.5);
  });

  it('is seen in every reaction in which a pair is driven out of its bond', () => {
    let seen = 0;
    for (const { key, s, tl, k } of steps) {
      const pushed = breaks(s).filter((x) => x.rank > 0 && movesOf(s).some((m, i) => (s.chain?.[i] ?? 0) === x.rank - 1 && s.arrows.every((ar) => ar.kind !== 'single')));
      if (!pushed.length) continue;
      const draw = drawer(tl);
      for (const x of pushed) {
        expect(draw(k, when(s, x.rank, GIVES * 0.8)), `${key} ${x.a}–${x.b}`).toMatch(/class="pouch pressed/);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(15);
  });
});

/** Scripts an AI could write, unlike any scene of the app. */
const HEAD = 'scene "x"\nstage solution\n';
const FREE: Record<string, string> = {
  'two bonds of O2 and two of H2 in one event': 'mol a = H2 at 250,200\nmol b = H2 at 250,400\nmol o = O2 at 420,300\nstep "x"\n  arrow a.H1~a.H2 -> a.H1~o.O1\n  arrow o.O1~o.O2 -> a.H2~o.O1\n  arrow o.O1~o.O2 -> b.H1~o.O2\n  arrow b.H1~b.H2 -> b.H2~o.O2\n',
  'a transfer while the molecule is moved': 'mol a = HCl at 250,300\nmol w = H2O at 500,300\nstep "x"\n  approach w.O a.H\nstep "x"\n  transfer a.H to w.O\n  move a to left\n',
  'hydrolysis of an amide': 'mol m = smiles:CC(=O)NC at 320,300\nmol w = H2O at 600,300\nstep "x"\n  approach w.O m.C2\nstep "x"\n  hydrolysis m.C2~m.N\n',
  'HBr added in one step': 'mol e = C2H4 at 300,300\nmol h = HBr at 525,246\nstep "x"\n  arrow e.C1~e.C2 -> e.C1~h.H\n  arrow h.H~h.Br -> h.Br\n  arrow h.Br:lp -> h.Br~e.C2\n',
  'phosphate and ADP in water': 'mol p = H2PO4- at 250,300\nmol d = ADP at 600,300\nstep "x"\n  approach d.O7 p.P\nstep "x"\n  condensation p.P d.O7\n',
};
const free = Object.entries(FREE).map(([key, src]) => ({ key, tl: load(HEAD + src) }));

describe('in any script', () => {
  it('a bond that stays keeps its length while others are made and broken', () => {
    for (const { key, tl } of [...all, ...free]) tl.steps.forEach((s, k) => {
      if (!s.phase) return;
      for (const [id, b] of s.before.bonds) {
        if (!s.after.bonds.has(id)) continue;
        const [r0, r1] = [apart(s, b.a, b.b, 0), apart(s, b.a, b.b, 1)];
        for (let i = 0; i <= 120; i++) {
          // (Most of them within the change, half of these in the instant.)
          const { b0, b1 } = s.phase!, t = i < 30 ? i / 30 : i < 75 ? b0 + ((b1 - b0) * (i - 30)) / 45 : b0 + (b1 - b0) * (K.snap + ((K.hit - K.snap) * (i - 75)) / 45);
          const now = apart(s, b.a, b.b, t);
          expect(now, `${key} ${k + 1} ${id} at ${t.toFixed(4)}`).toBeGreaterThan(Math.min(r0, r1) * 0.82);
          expect(now, `${key} ${k + 1} ${id} at ${t.toFixed(4)}`).toBeLessThan(Math.max(r0, r1) * 1.22);
        }
      }
    });
  }, 60000);

  it.each(['hydrolysis of an amide', 'HBr added in one step', 'a transfer while the molecule is moved'])('%s: the atom that is let go does not come back to what let it go', (key) => {
    const tl = free.find((x) => x.key === key)!.tl, s = tl.steps.find((x) => x.handed?.length)!;
    for (const h of s.handed!) {
      const x = breaks(s).find((q) => [q.a, q.b].includes(h.id) && [q.a, q.b].includes(h.from))!;
      const go = when(s, x.rank, GIVES), end = s.slow!.at(-1)!.to, first = apart(s, h.id, h.from, go);
      for (let i = 1; i <= 20; i++) expect(apart(s, h.id, h.from, go + ((end - go) * i) / 20), `${i}`).toBeGreaterThan(first - 2.5);
    }
  });

  it('of two reactions in one step each lets go in its own time', () => {
    const s = load(HEAD + 'mol a = HCl at 250,200\nmol w = H2O at 330,200\nmol o = OH- at 250,420\nmol m = smiles:CCBr at 420,420\nstep "x"\n  transfer a.H to w.O\n  arrow o.O:lp -> o.O~m.H1\n  arrow m.C1~m.H1 -> m.C1~m.C2\n  arrow m.C2~m.Br -> m.Br\n').steps[0];
    const cl = breaks(s).find((x) => x.keeps === 'a.Cl')!;
    const go = when(s, cl.rank, GIVES), rest = at(s, 'a.Cl', go), soon = at(s, 'a.Cl', when(s, cl.rank, 1));
    expect(cl.rank).toBeLessThan(Math.max(...s.chain!));
    expect(Math.hypot(soon.x - rest.x, soon.y - rest.y)).toBeGreaterThan(1.5);
  });
});

describe('what swims pushes off what it meets', () => {
  it.each([['t/diffusion', 2], ['t/precipitation', 2], ['t/cell', 5]] as const)('%s: no ion goes through another one, or through a solid', (key, k) => {
    const s = load(CHAPTERS.find((c) => `t/${c.id}` === key)!.script).steps[k];
    const all = [...s.before.atoms.values()].filter((a) => !a.crowd && !a.gone);
    const group = (id: string) => id.replace(/\..*$/, '');
    for (let i = 0; i <= 300; i++) {
      const now = all.map((a) => ({ a, p: at(s, a.id, i / 300) }));
      for (const m of now) if (s.tracks.has(m.a.id)) for (const n of now) {
        if (group(m.a.id) === group(n.a.id)) continue;
        expect(element(m.a.el).r + element(n.a.el).r - Math.hypot(m.p.x - n.p.x, m.p.y - n.p.y), `${m.a.id} on ${n.a.id} at ${(i / 300).toFixed(3)}`).toBeLessThan(6);
      }
    }
  });
});
