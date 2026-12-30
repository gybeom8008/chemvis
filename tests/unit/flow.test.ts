import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import { element } from '../../src/chem/elements';
import { bodyGoes, freedAt, GIVES, landsAt, momentOf, NEXT_SOLO, profileOf, REACH_FIRM, reachAt, trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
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
const when = (s: StepAnim, rank: number, x: number) => s.phase!.b0 + (s.phase!.b1 - s.phase!.b0) * momentOf(x, profileOf(s, 'firm'), rank, Math.max(0, ...(s.chain ?? [])), s.next);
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

  it('the last bond that breaks: the two fly apart in the moment it lets go, and never come back to one another', () => {
    for (const { key, s } of steps) {
      const last = breaks(s).reduce((p, q) => (q.rank > p.rank ? q : p));
      const go = when(s, last.rank, GIVES), end = s.slow!.at(-1)!.to;
      const n = 12, gaps = Array.from({ length: n + 1 }, (_, i) => apart(s, last.a, last.b, go + ((end - go) * i) / n));
      expect(gaps[n] - gaps[0], key).toBeGreaterThan(1.5);
      // While the change goes on they only part. When what was handed over is with its taker, a + and a − left behind may draw
      // nearer again (H3O+ and Cl−), but never to where they let go.
      const row = Math.max(0, ...(s.chain ?? [])), lands = s.phase!.b0 + (s.phase!.b1 - s.phase!.b0) * landsAt(profileOf(s, 'firm'), last.rank, row, s.next);
      for (let i = 0; i <= 20; i++) expect(apart(s, last.a, last.b, Math.min(end, lands) + ((1 - Math.min(end, lands)) * i) / 20), `${key} after`).toBeGreaterThan(gaps[0] + 1.5);
      // (But for the trembling of the atom on the bond that has caught it.)
      for (let i = 1; i <= n; i++) if (go + ((end - go) * i) / n <= lands) expect(gaps[i] - gaps[i - 1], `${key} ${i}`).toBeGreaterThan(-0.8);
    }
  });

  it('an atom that changes hands is with its taker before the instant is over', () => {
    let seen = 0;
    for (const { key, s } of steps) for (const h of s.handed ?? []) {
      const held = breaks(s).find((x) => [x.a, x.b].includes(h.id) && [x.a, x.b].includes(h.from));
      if (!held) continue;
      seen++;
      const there = apart(s, h.id, h.to, 1), last = Math.max(0, ...(s.chain ?? []));
      const lands = s.phase!.b0 + (s.phase!.b1 - s.phase!.b0) * landsAt(profileOf(s, 'firm'), held.rank, last, s.next);
      expect(lands, key).toBeLessThan(s.slow!.at(-1)!.to);
      expect(Math.abs(apart(s, h.id, h.to, lands) - there), key).toBeLessThan(3);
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
    // (Also where the instant has its own time in the step: StepAnim.even.)
    const even = profileOf({ even: { start: 0.04, snap: 0.25, hit: 0.85, turns: 2 } }, 'firm');
    for (const k of [K, even]) for (const last of [0, 1, 3]) for (let rank = 0; rank <= last; rank++) {
      let was = freedAt(0, k, rank, last, NEXT_SOLO);
      for (let i = 1; i <= 20000; i++) {
        const now = freedAt(i / 20000, k, rank, last, NEXT_SOLO);
        expect(Math.abs(now - was)).toBeLessThan(0.03);
        was = now;
      }
      if (k === K) expect(freedAt(1, k, rank, last)).toBeCloseTo(reachAt(1, k), 6);
      else expect(Math.abs(freedAt(1, k, rank, last) - 1)).toBeLessThan(0.1);
    }
  });
});

/** The colour of an atom as signed percents (+: red, −: blue). `to`: the way from its middle to the pair its electrons are off to; `q`: from that side to the far one; `mean`: over all of its disc. */
const colours = (html: string, id: string): { to: { x: number; y: number }; q: number[]; mean: number } | null => {
  const m = html.match(new RegExp(`data-id="${id}" cx="([^"]+)" cy="([^"]+)" r="([^"]+)" style="fill:([^"]+)"`));
  if (!m) return null;
  const signed = (c: string) => { const p = c.match(/var\(--q-(pos|neg)\) (\d+)%/); return p ? (p[1] === 'pos' ? 1 : -1) * +p[2] : 0; };
  const url = m[4].match(/url\(#([^)]+)\)/)?.[1];
  if (!url) return { to: { x: 0, y: 0 }, q: [signed(m[4])], mean: signed(m[4]) };
  const g = html.match(new RegExp(`<radialGradient id="${url}"([^>]*)>(.*?)</radialGradient>`))!, v = (k: string) => +g[1].match(new RegExp(` ${k}="([^"]+)"`))![1];
  const stops = [...g[2].matchAll(/offset="([^"]+)" style="stop-color:([^"]*)"/g)].map((x) => ({ o: +x[1], q: signed(x[2]) }));
  const [x, y, r] = [+m[1], +m[2], +m[3]], n = 24;
  let [sum, all] = [0, 0];
  for (let i = 0; i < n * n; i++) {
    const [p, q] = [(2 * ((i % n) + 0.5)) / n - 1, (2 * (Math.floor(i / n) + 0.5)) / n - 1];
    if (p * p + q * q > 1) continue;
    const o = Math.hypot(x + p * r - v('cx'), y + q * r - v('cy')) / v('r'), k = Math.max(1, stops.findIndex((s) => s.o >= o));
    const [a, b] = [stops[k - 1], stops[k]];
    sum += a.q + (b.q - a.q) * Math.max(0, Math.min(1, (o - a.o) / (b.o - a.o)));
    all++;
  }
  return { to: { x: v('cx') - x, y: v('cy') - y }, q: stops.map((s) => s.q), mean: sum / all };
};

describe('the electrons of an atom are where the pairs pull or push them', () => {
  const NEUTRAL = scene('t/neutralization'), SUBST = scene('t/substitution');
  const event = (tl: Timeline) => tl.steps.findIndex((s) => s.slow?.length && breaks(s).length);
  const toward = (s: StepAnim, a: string, b: string, t: number) => { const [p, q] = [at(s, a, t), at(s, b, t)], d = Math.hypot(q.x - p.x, q.y - p.y); return { x: (q.x - p.x) / d, y: (q.y - p.y) / d }; };
  const facing = (c: { to: { x: number; y: number } }, u: { x: number; y: number }) => (c.to.x * u.x + c.to.y * u.y) / Math.hypot(c.to.x, c.to.y);

  it('unlike colours face each other where a pair is drawn, like ones where it is pushed off', () => {
    const k = event(NEUTRAL), s = NEUTRAL.steps[k], draw = drawer(NEUTRAL);
    const [taker, h, keeper] = ['b.O', 'a.H1', 'a.O'];
    // As the pair closes on H: the one that gives it has its blue on the side of H.
    const t0 = when(s, 0, 0.55), giver = colours(draw(k, t0), taker)!;
    expect(facing(giver, toward(s, taker, h, t0))).toBeGreaterThan(0.9);
    expect(giver.q[0]).toBeLessThan(giver.q.at(-1)! - 15);
    // While the old bond holds: H is red to the pair that has come and blue to the one that has to go.
    const t1 = when(s, 1, GIVES * 0.8), through = colours(draw(k, t1), h)!;
    expect(facing(through, toward(s, h, keeper, t1))).toBeGreaterThan(0.9);
    expect(through.q[0]).toBeLessThan(-10);
    expect(through.q.at(-1)!).toBeGreaterThan(50);
    // As that goes: the one that keeps it turns blue from its side on.
    const t2 = when(s, 1, GIVES + 0.3 * (1 - GIVES)), kept = colours(draw(k, t2), keeper)!;
    expect(facing(kept, toward(s, keeper, h, t2))).toBeGreaterThan(0.9);
    expect(kept.q[0]).toBeLessThan(kept.q.at(-1)! - 15);
  });

  it('an atom that only passes electrons on is as much + or − all the while, in every reaction', () => {
    let seen = 0;
    for (const { key, s, tl, k } of steps) {
      if (s.arrows.some((ar) => ar.kind === 'single')) continue;
      const draw = drawer(tl);
      for (const x of breaks(s).filter((b) => b.rank > 0)) {
        const id = x.keeps === x.a ? x.b : x.a;
        const mean = (t: number) => colours(draw(k, t), id)?.mean;
        const [q0, q1] = [mean(s.slow![0].from - 1e-4), mean(s.slow!.at(-1)!.to)];
        if (q0 === undefined || q1 === undefined) continue;
        seen++;
        for (let i = 1; i < 24; i++) {
          const q = mean(s.slow![0].from + ((s.slow!.at(-1)!.to - s.slow![0].from) * i) / 24)!;
          expect(q, `${key} ${id} ${i}`).toBeGreaterThan(Math.min(q0, q1) - 2.5);
          expect(q, `${key} ${id} ${i}`).toBeLessThan(Math.max(q0, q1) + 2.5);
        }
      }
    }
    expect(seen).toBeGreaterThan(15);
  }, 60000);

  it('the pull alone draws them to its side, before anything goes over, and only in the two it is between', () => {
    const of = (html: string) => [...html.matchAll(/data-id="([^"]+)"[^>]*style="fill:url\(#[^"]*-lean\d+\)"/g)].map((m) => m[1]).sort();
    for (const [tl, taker, giver] of [[NEUTRAL, 'a.H1', 'b.O'], [SUBST, 'm.C', 'n.N']] as const) {
      const k = event(tl), s = tl.steps[k], draw = drawer(tl);
      for (const t of [s.phase!.b0 - 0.01, s.phase!.b0 + 0.001]) {
        const html = draw(k, t), [g, h] = [colours(html, giver)!, colours(html, taker)!];
        expect(of(html)).toEqual([giver, taker].sort());
        expect(facing(g, toward(s, giver, taker, t))).toBeGreaterThan(0.8);
        expect(g.q[0]).toBeLessThan(g.q.at(-1)!);
        // (Red to the pair: its bluer side is the far one.)
        expect(facing(h, toward(s, taker, giver, t))).toBeLessThan(-0.8);
      }
      expect(of(draw(k, when(s, 0, 0.55)))).toContain(giver);
    }
  });

  it('is of one colour all over again when nothing moves and nothing pulls', () => {
    for (const tl of [NEUTRAL, SUBST]) {
      const k = event(tl), s = tl.steps[k], draw = drawer(tl);
      for (const t of [s.phase!.b1 + 0.01, 1]) expect(draw(k, t)).not.toMatch(/-lean\d/);
    }
  });

  it('never jumps from one frame to the next', () => {
    for (const key of ['t/neutralization', 't/substitution', 't/condensation', 'x/limestone', 'x/mitochondria', 't/addition', 't/ionic', 't/redox']) {
      const tl = scene(key), draw = drawer(tl);
      tl.steps.forEach((s, k) => {
        if (!s.slow?.length || s.stages || !(breaks(s).length || s.arrows.some((ar) => ar.kind === 'single' && ar.src?.kind !== 'bond' && ar.dst?.kind === 'atom'))) return;
        for (const { from, to, seconds } of s.slow) {
          const n = Math.round(seconds * 60);
          let last = new Map<string, number>();
          for (let i = 0; i <= n; i++) {
            const html = draw(k, from + ((to - from) * i) / n), now = new Map<string, number>();
            for (const id of new Set(movesOf(s).flatMap((m) => [m.src.a, m.src.b, m.dst.a, m.dst.b].filter((x): x is string => !!x)))) {
              const c = colours(html, id);
              if (!c) continue;
              now.set(id, c.mean);
              if (last.has(id)) expect(Math.abs(c.mean - last.get(id)!), `${key} ${k + 1} ${id} frame ${i}`).toBeLessThan(16);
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
      if (!s.slow?.length || s.arrows.some((ar) => ar.src?.kind !== 'bond')) return;
      for (let i = 1; i < 20; i++) expect(draw(k, s.slow[0].from + ((s.slow[0].to - s.slow[0].from) * i) / 20)).not.toMatch(/-lean\d/);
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
  }, 60000);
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
          const { b0, b1 } = s.phase!, t = i < 30 ? i / 30 : i < 75 ? b0 + ((b1 - b0) * (i - 30)) / 45 : s.slow?.length ? s.slow[0].from + ((s.slow.at(-1)!.to - s.slow[0].from) * (i - 75)) / 45 : b0 + ((b1 - b0) * (i - 75)) / 45;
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
