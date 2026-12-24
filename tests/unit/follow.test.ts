import { describe, expect, it } from 'vitest';
import { element } from '../../src/chem/elements';
import { compile } from '../../src/engine/compile';
import { chainOf, passed, rateAt, SEEN, trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
import type { World } from '../../src/engine/world';
import { StageView } from '../../src/render/view';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';

/**
 * CompileOptions.follow: a reaction that can be followed by eye. What draws two together is seen to be
 * electrons and a place short of them; the instant is shown slowly, one pair pushing the next; and what
 * has come apart is apart.
 */
const load = (src: string): Timeline => {
  const r = compile(src, { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true, weight: true, follow: true, intact: true });
  expect(r.errors).toEqual([]);
  return r.timeline!;
};
const chapter = (id: string) => load(sceneOf(CHAPTERS.find((c) => c.id === id)!.script));
const example = (id: string) => load(EXAMPLES.find((x) => x.id === id)!.script);
const lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
const drawer = (tl: Timeline) => {
  const parts: Record<string, { innerHTML: string }> = { '.bg': { innerHTML: '' }, '.dyn': { innerHTML: '' } };
  const svg = { innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (sel: string) => parts[sel] } as unknown as SVGSVGElement;
  const view = new StageView(svg);
  view.setTimeline(tl);
  return (k: number, t: number) => {
    view.draw(k, t, { lens, clock: 0, motion: false, style: 'pairs', look: 'clear', grip: true, pull: 'lines' });
    return parts['.dyn'].innerHTML;
  };
};
/** Where each line of the pull starts. */
const roots = (html: string) => [...html.matchAll(/class="pull line"[^>]* d="M([\d.-]+) ([\d.-]+)C[^>]*opacity="([\d.]+)"/g)].filter((m) => +m[3] >= 0.05).map((m) => ({ x: +m[1], y: +m[2] }));
const dots = (html: string) => [...html.matchAll(/<circle class="(?:pe|lp)[^"]*"[^>]*?cx="([\d.-]+)" cy="([\d.-]+)"/g)].map((m) => ({ x: +m[1], y: +m[2] }));
const reacts = (tl: Timeline) => tl.steps.findIndex((s, k) => k > 0 && !!tl.steps[k - 1].pulls?.length && (s.arrows.length > 0 || !!s.shifts?.length));
const gap = (w: World, a: string, b: string) => {
  const [p, q] = [w.atoms.get(a)!, w.atoms.get(b)!];
  return Math.hypot(p.x - q.x, p.y - q.y) - element(p.el).r - element(q.el).r;
};
const seconds = (s: StepAnim, from: number, to: number) => {
  let n = 0;
  for (let t = from; t < to; n++) t = passed(s, t, 0.005);
  return n * 0.005;
};

describe('the pull', () => {
  it('has as many lines from the beginning of the approach to the instant of the reaction', { timeout: 60000 }, () => {
    for (const id of ['neutralization', 'acid-hcl', 'base-nh3', 'substitution', 'addition', 'coordination']) {
      const tl = chapter(id);
      const draw = drawer(tl);
      const k = reacts(tl);
      expect(k, id).toBeGreaterThan(0);
      const counts = new Set<number>();
      for (let i = 4; i <= 20; i++) counts.add(roots(draw(k - 1, i / 20)).length);
      const hold = tl.steps[k].slow![0].from;
      for (let i = 0; i <= 8; i++) counts.add(roots(draw(k, (hold * 0.95 * i) / 8)).length);
      // (Drawn right up against each other there may be no room left for them.)
      counts.delete(0);
      expect([...counts], id).toHaveLength(1);
      expect(roots(draw(k, 0.95)), `${id} after`).toHaveLength(0);
    }
  });

  it('starts at electrons', { timeout: 60000 }, () => {
    for (const [tl, k] of [[example('limestone'), 1], [example('limestone'), 4], [chapter('addition'), 1], [chapter('radical'), 1], [chapter('coordination'), 1]] as const) {
      const html = drawer(tl)(k, 0.2);
      const from = roots(html);
      const e = dots(html);
      expect(from.length).toBeGreaterThan(0);
      for (const p of from) expect(Math.min(...e.map((q) => Math.hypot(p.x - q.x, p.y - q.y))), tl.title + ' ' + (k + 1)).toBeLessThan(9);
    }
  });

  it('has more lines the larger the charges', () => {
    const lines = (a: string, b: string, how: string) =>
      roots(drawer(load(`scene "s"\nstage solution\nmol a = ${a} at 340,330\nmol b = ${b} at 600,330\nstep "one"\n  approach ${how}`))(0, 0.2)).length;
    const partial = lines('H2O', 'HCl', 'a.O b.H');
    const one = lines('H2O', 'H+', 'a.O b.H');
    const both = lines('OH-', 'H+', 'a.O b.H');
    expect(partial).toBeLessThan(one);
    expect(one).toBeLessThan(both);
  });

  it('draws the electron of the one that holds it loosely: Na to Cl, and not Cl to Na', () => {
    const tl = chapter('ionic');
    const k = tl.steps.findIndex((s) => !!s.pulls?.length);
    const html = drawer(tl)(k, 0.3);
    const [na, cl] = [...tl.steps[k].after.atoms.values()].sort((p, q) => (p.el === 'Na' ? -1 : 0) - (q.el === 'Na' ? -1 : 0)).map((a) => trackAt(tl.steps[k].tracks.get(a.id) ?? [{ t: 0, x: a.x, y: a.y }], 0.3));
    for (const p of roots(html)) expect(Math.hypot(p.x - na.x, p.y - na.y)).toBeLessThan(Math.hypot(p.x - cl.x, p.y - cl.y));
  });
});

describe('the instant', () => {
  it('is shown slowly, and everything else at its own speed', () => {
    const s = example('limestone').steps[2];
    const { from, to } = s.slow![0];
    expect(seconds(s, from, to)).toBeGreaterThan(SEEN * 0.9);
    expect((to - from) * s.duration).toBeLessThan(0.1);
    expect(rateAt(s, from / 2)).toBeCloseTo(1 / s.duration, 6);
    expect(rateAt(s, 0.95)).toBeCloseTo(1 / s.duration, 6);
  });

  it('is slow for every electron that leaps by itself', () => {
    const s = chapter('redox').steps.find((x) => x.strikes?.length)!;
    expect(s.slow!.length).toBe(new Set(s.strikes!.map((x) => x.toFixed(6))).size);
    for (const w of s.slow!) expect(seconds(s, w.from, w.to)).toBeGreaterThan(SEEN * 0.9);
  });

  it('has one pair set off by the other', () => {
    const lp = (a: string) => ({ kind: 'lp' as const, a });
    const at = (a: string) => ({ kind: 'atom' as const, a });
    const bond = (a: string, b: string) => ({ kind: 'bond' as const, a, b });
    const isH = (id: string) => id.startsWith('H');
    // O goes for C, and C's bond to the other O gives way.
    expect(chainOf([{ src: lp('O1'), dst: bond('O1', 'C') }, { src: bond('C', 'O2'), dst: at('O2') }], isH)).toEqual([0, 1]);
    // The same, written the other way round.
    expect(chainOf([{ src: bond('C', 'O2'), dst: at('O2') }, { src: lp('O1'), dst: bond('O1', 'C') }], isH)).toEqual([1, 0]);
    // A ring of four (a hydrolysis) starts where a free pair goes for an atom other than H.
    expect(chainOf([
      { src: lp('O'), dst: bond('O', 'C') }, { src: bond('C', 'N'), dst: at('N') },
      { src: lp('N'), dst: bond('N', 'H') }, { src: bond('O', 'H'), dst: at('O') },
    ], isH)).toEqual([0, 1, 2, 3]);
    // Two bonds that have nothing to do with each other form together.
    expect(chainOf([{ src: lp('N1'), dst: bond('N1', 'Cu') }, { src: lp('N2'), dst: bond('N2', 'Zn') }], isH)).toEqual([0, 0]);
  });
});

describe('the atoms', () => {
  it('CO2 opens as a third atom is bound to its C', () => {
    const tl = example('limestone');
    const s = tl.steps[2];
    const c = [...s.after.atoms.values()].find((a) => a.el === 'C' && s.after.atoms.has(a.id) && [...s.after.bonds.values()].filter((b) => b.order > 0 && (b.a === a.id || b.b === a.id)).length === 3)!;
    const around = [...s.after.bonds.values()].filter((b) => b.a === c.id || b.b === c.id).map((b) => s.after.atoms.get(b.a === c.id ? b.b : b.a)!);
    const angs = around.map((o) => Math.atan2(o.y - c.y, o.x - c.x)).sort((p, q) => p - q);
    const between = angs.map((a, i) => ((i + 1 < 3 ? angs[i + 1] : angs[0] + 2 * Math.PI) - a) * (180 / Math.PI));
    for (const b of between) expect(Math.abs(b - 120)).toBeLessThan(12);
  });

  it('an H that goes over within a molecule stands beside the atom that takes it', () => {
    const s = example('limestone').steps[3];
    const h = s.handed![0];
    // (It crosses less than the length of a bond.)
    expect(gap(s.before, h.id, h.to) - gap(s.after, h.id, h.to)).toBeLessThan(26);
  });

  it('two molecules that a reaction has made of one lie apart', { timeout: 60000 }, () => {
    for (const tl of [chapter('condensation'), example('mitochondria'), chapter('substitution'), chapter('base-nh3')]) {
      for (const s of tl.steps) for (const [key, b] of s.before.bonds) {
        const [p, q] = [s.after.atoms.get(b.a), s.after.atoms.get(b.b)];
        if (!b.order || (s.after.bonds.get(key)?.order ?? 0) > 0 || !p || !q || p.gone || q.gone || p.crowd) continue;
        expect(gap(s.after, b.a, b.b), key).toBeGreaterThan(20);
      }
    }
  });
});
