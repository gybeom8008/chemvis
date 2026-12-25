import { describe, expect, it } from 'vitest';
import { element } from '../../src/chem/elements';
import { compile } from '../../src/engine/compile';
import { passed, trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
import type { World } from '../../src/engine/world';
import { CHAPTERS } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';
import { compileOptions } from '../../src/ui/viewer';
import type { Vec } from '../../src/util/math';

/** Molecules answer to charge like magnet blocks, and travel by forces (docs/plan/depiction.md 2.20), in every scene of the app. */
const load = (src: string, magnet = true): Timeline => {
  const { timeline, errors } = compile(src, { ...compileOptions('pairs'), magnet });
  expect(errors).toEqual([]);
  return timeline!;
};
const scripts = [...CHAPTERS.map((c) => ({ key: `t/${c.id}`, src: c.script })), ...EXAMPLES.map((x) => ({ key: `x/${x.id}`, src: x.script }))];
const script = (key: string) => scripts.find((s) => s.key === key)!.src;
const at = (s: StepAnim, id: string, t: number): Vec => (s.tracks.get(id)?.length ? trackAt(s.tracks.get(id)!, t) : (s.after.atoms.get(id) ?? s.before.atoms.get(id))!);
const apart = (s: StepAnim, a: string, b: string, t: number) => Math.hypot(at(s, a, t).x - at(s, b, t).x, at(s, a, t).y - at(s, b, t).y);
/** The moments of a step that are drawn, 60 a second as it is watched. */
const frames = (s: StepAnim): number[] => {
  const ts = [0];
  while (ts[ts.length - 1] < 1) ts.push(Math.min(1, passed(s, ts[ts.length - 1], 1 / 60)));
  return ts;
};
const bodies = (w: World): string[][] => {
  const seen = new Set<string>(), out: string[][] = [];
  for (const id of w.atoms.keys()) {
    if (seen.has(id)) continue;
    const mol = [id];
    for (const x of mol) for (const b of w.bonds.values()) for (const [p, q] of [[b.a, b.b], [b.b, b.a]]) if (p === x && !mol.includes(q)) mol.push(q);
    mol.forEach((x) => seen.add(x));
    out.push(mol);
  }
  return out;
};
const middle = (s: StepAnim, mol: string[], t: number): Vec => {
  const ps = mol.map((id) => at(s, id, t));
  return { x: ps.reduce((m, p) => m + p.x, 0) / ps.length, y: ps.reduce((m, p) => m + p.y, 0) / ps.length };
};
/** How far (rad) a molecule turns from one of the moments to the next, all added up. */
const turned = (s: StepAnim, mol: string[], ts: number[]): number => ts.slice(1).reduce((sum, t, i) => {
  const [c, d] = [middle(s, mol, ts[i]), middle(s, mol, t)];
  let cross = 0, dot = 0;
  for (const id of mol) {
    const [p, q] = [at(s, id, ts[i]), at(s, id, t)];
    cross += (p.x - c.x) * (q.y - d.y) - (p.y - c.y) * (q.x - d.x);
    dot += (p.x - c.x) * (q.x - d.x) + (p.y - c.y) * (q.y - d.y);
  }
  return sum + Math.atan2(cross, dot);
}, 0);

describe('what a reaction lets go', () => {
  it('ATP is made: the HO is thrown off the phosphorus, turns, takes the H and goes on as water, without coming back', () => {
    const s = load(script('x/mitochondria')).steps[5];
    const ts = frames(s), water = ['p.O1', 'd.H1', ...[...s.after.bonds.values()].filter((b) => [b.a, b.b].includes('p.O1')).map((b) => (b.a === 'p.O1' ? b.b : b.a))].filter((x, i, l) => l.indexOf(x) === i);
    expect(water).toHaveLength(3);
    const go = ts.findIndex((t) => apart(s, 'p.P', 'p.O1', t) > 55);
    expect(go).toBeGreaterThan(0);
    let far = 0;
    for (const t of ts.slice(go)) {
      const d = apart(s, 'p.P', 'p.O1', t);
      expect(d).toBeGreaterThan(far - 2);
      far = Math.max(far, d);
    }
    expect(far).toBeGreaterThan(110);
    // (The push is on one end of it, so it turns; before this it only slid.)
    expect(Math.abs(turned(s, water, ts.slice(go)))).toBeGreaterThan(0.6);
    expect(Math.abs(turned(load(script('x/mitochondria'), false).steps[5], water, ts.slice(go)))).toBeLessThan(0.4);
  });

  it('unlike charges are pushed apart by the pair, and drawn back near each other', () => {
    const s = load(script('t/weak-acid')).steps[3], far = Math.max(...frames(s).map((t) => apart(s, 'w.O', 'a.O2', t)));
    expect(far).toBeGreaterThan(apart(s, 'w.O', 'a.O2', 1) + 15);
    expect(apart(s, 'w.O', 'a.O2', 1)).toBeLessThan(apart(s, 'w.O', 'a.O2', 0) + 25);
  });
});

describe('all that travels', () => {
  it.each(scripts)('is never too fast to follow, and never jumps: $key', ({ src }) => {
    const top: string[] = [];
    load(src).steps.forEach((s, k) => {
      const ts = frames(s);
      for (const mol of bodies(s.after)) {
        if (!mol.some((id) => s.tracks.get(id)?.length) || !mol.every((id) => s.before.atoms.has(id)) || mol.some((id) => s.after.atoms.get(id)!.gone)) continue;
        let was = middle(s, mol, 0), most = 0, when = 0;
        for (const t of ts.slice(1)) {
          const now = middle(s, mol, t), v = Math.hypot(now.x - was.x, now.y - was.y) * 60;
          if (v > most) [most, when] = [v, t];
          was = now;
        }
        if (most > 600) top.push(`step ${k + 1}: ${mol[0]} ${most.toFixed(0)} px/s at ${when.toFixed(2)}`);
      }
    });
    expect(top).toEqual([]);
  });

  it.each(scripts)('nothing lies over another molecule for long, and every way ends where the next step begins: $key', ({ src }) => {
    const wrong: string[] = [];
    load(src).steps.forEach((s, k) => {
      const atoms = [...s.after.atoms.values()].filter((a) => !a.gone && !s.before.atoms.get(a.id)?.gone && (s.before.atoms.has(a.id) || s.tracks.get(a.id)?.length));
      for (const a of atoms) if (s.tracks.get(a.id)?.length) {
        const end = at(s, a.id, 1);
        if (Math.hypot(end.x - a.x, end.y - a.y) > 2) wrong.push(`step ${k + 1}: ${a.id} ends elsewhere`);
      }
      const of = new Map<string, number[]>();
      for (const w of [s.before, s.after]) bodies(w).forEach((mol, i) => mol.forEach((id) => of.set(id, [...(of.get(id) ?? []), i + (w === s.after ? 1e4 : 0)])));
      const r = atoms.map((a) => element(a.el).r), n = Math.ceil(s.duration * 10), over = new Map<string, number>();
      for (let i = 0; i <= n; i++) {
        const p = atoms.map((a) => at(s, a.id, i / n)), hit = new Set<string>();
        for (let x = 0; x < p.length; x++) for (let y = x + 1; y < p.length; y++) {
          const near = 0.45 * (r[x] + r[y]), dx = p[x].x - p[y].x;
          if (dx > near || dx < -near || Math.hypot(dx, p[x].y - p[y].y) > near) continue;
          const [m, o] = [of.get(atoms[x].id)!, of.get(atoms[y].id)!];
          if (!m.some((g) => o.includes(g))) hit.add(`${m.at(-1)} ${o.at(-1)}`);
        }
        for (const h of hit) over.set(h, (over.get(h) ?? 0) + s.duration / n);
      }
      for (const [h, secs] of over) if (secs > 1) wrong.push(`step ${k + 1}: ${h.split(' ').map((g) => bodies(s.after)[+g - 1e4]?.[0]).join(' on ')} for ${secs.toFixed(1)} s`);
    });
    expect(wrong).toEqual([]);
  });

  it('a gas is knocked about in the water, then goes out of it in one go, slowing down until it rests', () => {
    const s = load(script('x/stalactite')).steps[5];
    const gas = bodies(s.after).find((m) => m.includes('b2.C'))!, ts = frames(s);
    const v = ts.slice(1).map((t, i) => { const [p, q] = [middle(s, gas, ts[i]), middle(s, gas, t)]; return Math.hypot(q.x - p.x, q.y - p.y) * 60; });
    const top = v.indexOf(Math.max(...v));
    expect(v[top]).toBeGreaterThan(200);
    // (Before that it slows down and is knocked on again, more than once; after it, no more.)
    expect(v.slice(1, top).filter((x, i) => x > 5 && x < v[i] && x < v[i + 2]).length).toBeGreaterThan(1);
    for (let i = top + 1; i < v.length; i++) expect(v[i]).toBeLessThan(v[i - 1] + 3);
    expect(v[v.length - 1]).toBeLessThan(5);
    expect(Math.abs(turned(s, gas, ts))).toBeGreaterThan(0.5);
  });
});
