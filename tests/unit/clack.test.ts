import { describe, expect, it } from 'vitest';
import { compile, type CompileOptions } from '../../src/engine/compile';
import type { StepAnim } from '../../src/engine/timeline';
import { trackAt as trackPos } from '../../src/render/view';
import { allComponents, componentCharge, component, type World } from '../../src/engine/world';
import { element } from '../../src/chem/elements';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';

/**
 * CompileOptions.clack: what changes places without a change of bonds is drawn, touches in an
 * instant and rings (docs/plan/depiction.md 2.10). The chemistry must be what it is without it.
 */
const force: CompileOptions = { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true };
const run = (src: string, clack = true) => {
  const r = compile(src, { ...force, clack });
  expect(r.errors).toEqual([]);
  return r.timeline!;
};
const at = (s: StepAnim, id: string, t: number) => {
  const tr = s.tracks.get(id);
  return tr ? trackPos(tr, t) : s.after.atoms.get(id)!;
};
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
/**
 * What there is besides water: every molecule and ion with its formula, charge, bonds and electrons.
 * (Which molecule of the water takes part, and how many fit round an ion, goes by where they are.)
 */
const chemistry = (w: World) => ({
  molecules: allComponents(w).filter((ids) => ids.some((id) => !w.atoms.get(id)!.crowd)).map((ids) => {
    const at = ids.map((id) => w.atoms.get(id)!);
    const orders = [...w.bonds.values()].filter((b) => ids.includes(b.a)).map((b) => [w.atoms.get(b.a)!.el, w.atoms.get(b.b)!.el].sort().join('') + b.order).sort();
    return `${at.map((a) => a.el + a.lp + a.rad + (a.gone ? 'x' : '')).sort().join(' ')} | ${orders.join(' ')} | ${componentCharge(w, ids)}`;
  }).filter((x) => x !== 'H00 H00 O20 | HO1 HO1 | 0').sort(),
  crystals: [...w.crystals].map(([n, ids]) => `${n}: ${[...ids].sort().join(' ')}`).sort(),
  shells: [...w.attached].filter(([k]) => !w.atoms.get(k)!.crowd).map(([k]) => k).sort(),
});

describe('clack: ions, solids and surfaces under the same law as reactions', () => {
  for (const c of CHAPTERS) it(`${c.id}: same chemistry, whole paths`, () => {
    const src = sceneOf(c.script);
    const a = run(src), b = run(src, false);
    expect(a.steps.length).toBe(b.steps.length);
    a.steps.forEach((s, k) => {
      // (Where molecules fly about and react as they happen to meet, only what there is of each element is the same.)
      if (!a.steps.some((x) => x.tally.length)) expect(chemistry(s.after)).toEqual(chemistry(b.steps[k].after));
      for (const [id, tr] of s.tracks) {
        for (const p of tr) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
        expect(dist(trackPos(tr, 1), s.after.atoms.get(id)!)).toBeLessThan(1e-3);
        if (s.before.atoms.has(id)) expect(dist(trackPos(tr, 0), s.before.atoms.get(id)!)).toBeLessThan(1e-3);
      }
    });
  });

  const ions = `stage solution
crowd H2O in water 24
mol a1 = Ag+ at 300,250
mol b1 = Cl- at 480,300
mol a2 = Ag+ at 640,420
mol b2 = Cl- at 800,360
step "물"
 solvate all
step "만나요"
 precipitate using a1 b1 as s
step "붙어요"
 precipitate using a2 b2 onto s
`;
  it('ions that make a solid touch at the moment of the strike, and not through each other', () => {
    const tl = run(ions);
    for (const [k, a, b] of [[1, 'a1.Ag', 'b1.Cl'], [2, 'a2.Ag', 'b2.Cl']] as const) {
      const s = tl.steps[k];
      const contact = element('Ag').r + element('Cl').r;
      let least = Infinity;
      for (let i = 0; i <= 400; i++) least = Math.min(least, dist(at(s, a, i / 400), at(s, b, i / 400)));
      expect(least).toBeGreaterThan(contact - 1);
      expect(s.strike).toBeGreaterThan(0.3);
      // Nearly there only at the end: faster and faster.
      const gap = (t: number) => dist(at(s, a, t), at(s, b, t));
      const meet = k === 1 ? s.strike! : 0.34 + 0.16 * 0.8;
      expect(gap(meet - 0.1) - gap(meet)).toBeGreaterThan(gap(meet - 0.2) - gap(meet - 0.1) - 30);
      expect(Math.abs(gap(meet) - gap(1))).toBeLessThan(2);
      expect(s.after.attached.has(a) || s.after.attached.has(b)).toBe(false);
    }
  });

  it('an ion pulled out of a solid holds until its water is round it, and they come out one after another', () => {
    const tl = run(`stage solution\ncrowd H2O in water 26\ncrystal s = NaCl at bottom 4x3\nstep "녹아요"\n dissolve s1 s2 from s`);
    const s = tl.steps[0];
    const [one, two] = ['s1.Na', 's2.Cl'];
    const off = (id: string, t: number) => dist(at(s, id, t), at(s, id, 0));
    expect(off(one, 0.22)).toBeLessThan(0.5);
    expect(off(one, 0.45)).toBeGreaterThan(60);
    expect(off(two, 0.5)).toBeLessThan(0.5);
    expect(off(two, 1)).toBeGreaterThan(80);
    // They end up apart, water and all.
    const shell = (id: string) => [id, ...(s.after.attached.get(id) ?? []).flatMap((x) => component(s.after, x))];
    for (const x of shell(one)) for (const y of shell(two)) {
      const p = s.after.atoms.get(x)!, q = s.after.atoms.get(y)!;
      expect(dist(p, q)).toBeGreaterThan(element(p.el).r + element(q.el).r - 1);
    }
  });

  it('two ions landing on a metal do not pass through each other or the metal', () => {
    const tl = run(`stage solution\ncrowd H2O in water 26\nmetal m = Zn at 420,330 3x2\nmol a1 = Ag+ at 640,200\nmol a2 = Ag+ at 700,330\nstep "닿아요"\n land a1 a2 on m3`);
    const s = tl.steps[0];
    const solid = [...s.before.crystals.get('m')!];
    for (let i = 0; i <= 400; i++) {
      const p = at(s, 'a1.Ag', i / 400), q = at(s, 'a2.Ag', i / 400);
      expect(dist(p, q)).toBeGreaterThan(element('Ag').r * 2 - 1);
      for (const m of solid) for (const x of [p, q]) expect(dist(x, at(s, m, i / 400))).toBeGreaterThan(element('Ag').r + element('Zn').r - 4);
    }
    expect(s.strike).toBeGreaterThan(0.6);
  });

  it('an atom of an electrode leaves only after its electrons have gone, clear of the other ions', () => {
    const tl = run(sceneOf(CHAPTERS.find((c) => c.id === 'cell')!.script));
    const s = tl.steps.find((x) => x.arrows.some((ar) => ar.free?.dir === 'toPlate'))!;
    const id = s.arrows.find((ar) => ar.free)!.free!.atom;
    const { b0, b1 } = s.phase!;
    expect(dist(at(s, id, b0 + (b1 - b0) * 0.85), at(s, id, 0))).toBeLessThan(1);
    expect(dist(at(s, id, 0.8), at(s, id, 0))).toBeGreaterThan(80);
    const ion = s.after.atoms.get(id)!;
    expect(componentCharge(s.after, [id])).toBe(2);
    for (const o of s.after.atoms.values()) if (!o.crowd && o.id !== id && !o.lattice) expect(dist(o, ion)).toBeGreaterThan(element(o.el).r + element(ion.el).r + 20);
  });
});
