import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import { trackAt, type Timeline } from '../../src/engine/timeline';
import { gripsOf } from '../../src/render/pairs';
import { StageView } from '../../src/render/view';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';

/**
 * The pull between two charges (DrawOptions.grip): as many lines as it is strong, there until the
 * instant in which the electrons go over, and gone with it. Read off the real drawing.
 */
const fakeSvg = () => {
  const parts: Record<string, { innerHTML: string }> = { '.bg': { innerHTML: '' }, '.dyn': { innerHTML: '' } };
  return { parts, svg: { innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (sel: string) => parts[sel] } as unknown as SVGSVGElement };
};
const lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
const load = (src: string) => {
  const r = compile(src, { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true, weight: true });
  expect(r.errors).toEqual([]);
  const tl = r.timeline!;
  const { svg, parts } = fakeSvg();
  const view = new StageView(svg);
  view.setTimeline(tl);
  const lines = (k: number, t: number, grip = true) => {
    view.draw(k, t, { lens, clock: 0, motion: false, style: 'pairs', look: 'clear', grip });
    return [...parts['.dyn'].innerHTML.matchAll(/class="pull line"[^>]*opacity="([\d.]+)"/g)].filter((m) => +m[1] >= 0.2).length;
  };
  return { tl, lines };
};
const scene = (id: string) => load(sceneOf(CHAPTERS.find((c) => c.id === id)!.script));
/** The moment of step k at which its electrons go over. */
const instant = (tl: Timeline, k: number) => {
  const { arrows, phase, strike } = tl.steps[k];
  // (Electrons that go one by one: the first leaves.)
  return arrows.length > 1 && arrows.every((a) => a.kind === 'single') ? phase!.b0 + 0.33 * (phase!.b1 - phase!.b0) : strike ?? phase!.b0;
};
/** The first step in which electrons change hands after one has come to the other. */
const reacts = (tl: Timeline) => tl.steps.findIndex((s, k) => k > 0 && !!tl.steps[k - 1].pulls?.length && (s.arrows.length > 0 || !!s.shifts?.length));

describe('the pull between two charges', () => {
  it('holds from the approach to the instant of the reaction, never weaker, and is over after it', { timeout: 60000 }, () => {
    for (const id of ['neutralization', 'acid-hcl', 'base-nh3', 'substitution', 'addition', 'coordination', 'redox']) {
      const { tl, lines } = scene(id);
      const k = reacts(tl);
      expect(k, id).toBeGreaterThan(0);
      let last = 0;
      for (let i = 4; i <= 20; i++) {
        const n = lines(k - 1, i / 20);
        expect(n, `${id} approach ${i / 20}`).toBeGreaterThanOrEqual(last);
        last = n;
      }
      expect(last, id).toBeGreaterThanOrEqual(3);
      const hit = instant(tl, k);
      for (let i = 0; i <= 9; i++) expect(lines(k, (hit * 0.9 * i) / 9), `${id} hold ${i / 9}`).toBeGreaterThanOrEqual(last);
      expect(lines(k, 0.9), `${id} after`).toBe(0);
      // Before this rule there was nothing at all while the two held on.
      expect(lines(k, hit * 0.5, false), id).toBe(0);
    }
  });

  it('is there for a reaction whose script has no approach', () => {
    const { tl, lines } = load('scene "s"\nstage solution\nmol a = H3O+ at 400,330\nmol b = OH- at 500,330\nstep "one"\n  transfer a.H1 to b.O');
    expect(gripsOf(tl)[0].length).toBeGreaterThan(0);
    expect(lines(0, instant(tl, 0) * 0.9)).toBeGreaterThanOrEqual(3);
  });

  it('stays through a step in which nothing happens between the approach and the reaction', () => {
    const { tl } = load('scene "s"\nstage solution\nmol a = H3O+ at 360,330\nmol b = OH- at 560,330\nstep "one"\n  approach b.O a.H1\nstep "two"\nstep "three"\n  transfer a.H1 to b.O');
    expect(gripsOf(tl).map((g) => g.length)).toEqual([1, 1, 1]);
    expect(gripsOf(tl)[1][0].held).toBe(true);
  });

  it('is stronger between ions than between molecules, and shared by several drawn to one', () => {
    const force = (id: string, k: number) => gripsOf(scene(id).tl)[k].map((g) => g.force);
    const ions = scene('neutralization'), mols = scene('substitution');
    expect(gripsOf(ions.tl)[reacts(ions.tl)][0].force).toBeGreaterThan(gripsOf(mols.tl)[reacts(mols.tl)][0].force);
    const c = scene('coordination').tl;
    const four = force('coordination', reacts(c));
    expect(four).toHaveLength(4);
    for (const f of four) expect(f).toBeLessThan(0.6);
  });

  it('two ions that have met in a solid are drawn as the solid, without lines', () => {
    const { tl, lines } = load('scene "s"\nstage solution\nmol a = Ag+ at 360,330\nmol b = Cl- at 560,330\nstep "one"\n  precipitate Ag+ Cl-');
    const hit = tl.steps[0].strike!;
    expect(lines(0, hit * 0.95)).toBeGreaterThanOrEqual(5);
    expect(lines(0, Math.min(1, hit + 0.1 / tl.steps[0].duration))).toBe(0);
  });

  it('comes up between two ions the moment an electron has made them, and they snap together', () => {
    const { tl, lines } = scene('ionic');
    const k = tl.steps.findIndex((s) => s.arrows.length > 0);
    const s = tl.steps[k], hit = s.strike!;
    const gap = (t: number) => {
      const [a, b] = ['n.Na', 'c.Cl'].map((id) => trackAt(s.tracks.get(id)!, t));
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    expect(lines(k, hit * 0.95)).toBe(0);
    expect(lines(k, hit + 0.1 / s.duration)).toBeGreaterThanOrEqual(5);
    expect(gap(hit)).toBeCloseTo(gap(0), 0);
    expect(gap(hit + 0.25 / s.duration)).toBeLessThan(gap(0) - 4);
    expect(gap(hit + 0.25 / s.duration)).toBeCloseTo(gap(1), 0);
    // And it is still there in the step after.
    expect(lines(k + 1, 0.5)).toBeGreaterThanOrEqual(5);
  });
});
