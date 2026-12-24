import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import { element } from '../../src/chem/elements';
import { inTurn, NEXT_SOLO, onTurn, REACH_FIRM, trackAt, type Timeline } from '../../src/engine/timeline';
import { bondKey, type World } from '../../src/engine/world';
import { StageView } from '../../src/render/view';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';

/**
 * CompileOptions.solo: one electron pair at a time is to be followed. The next one is set off when the one before has
 * all but arrived, everything else steps back meanwhile, and a pair never swings across another.
 */
const load = (src: string): Timeline => {
  const r = compile(src, { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true, weight: true, follow: true, intact: true, solo: true, flow: true });
  expect(r.errors).toEqual([]);
  return r.timeline!;
};
const scene = (key: string): Timeline => load(key.startsWith('x/') ? EXAMPLES.find((x) => x.id === key.slice(2))!.script : sceneOf(CHAPTERS.find((c) => c.id === key.slice(2))!.script));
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
interface Dot { p: string; x: number; y: number; r: number; hot: boolean }
const dotsOf = (html: string): Dot[] => [...html.matchAll(/<circle class="(pe[^"]*)"([^>]*)>/g)].flatMap(([, cls, rest]) => {
  const at = (k: string) => rest.match(new RegExp(` ${k}="([^"]+)"`))?.[1];
  return at('data-p') && +(at('opacity') ?? 1) >= 0.35 ? [{ p: at('data-p')!, x: +at('cx')!, y: +at('cy')!, r: +at('r')!, hot: cls.includes('hot') }] : [];
});
/** The moments of a step in which its electron pairs change their places. */
const instants = (tl: Timeline, k: number, n = 40): number[] => {
  const slow = tl.steps[k].slow?.[0];
  return slow ? Array.from({ length: n + 1 }, (_, i) => slow.from + ((slow.to - slow.from) * i) / n) : [];
};

/** The two atoms without a bond between them that lie deepest in each other. */
const deepest = (w: World): number => {
  const all = [...w.atoms.values()].filter((a) => !a.crowd && !a.gone);
  return Math.max(...all.flatMap((a, i) => all.slice(i + 1).filter((b) => !w.bonds.has(bondKey(a.id, b.id))).map((b) => element(a.el).r + element(b.el).r - Math.hypot(a.x - b.x, a.y - b.y))));
};

describe('one electron pair at a time', () => {
  it('sets the next pair off only when the one before has all but arrived', () => {
    const K = REACH_FIRM, last = 3;
    for (let i = 0; i <= 400; i++) {
      const f = K.snap + ((K.hit - K.snap) * i) / 400;
      const on = Array.from({ length: last + 1 }, (_, rank) => (inTurn(f, K, rank, last, NEXT_SOLO) - K.snap) / (K.hit - K.snap)).filter((x) => x > 0.001 && x < 0.999);
      expect(on.length).toBeLessThanOrEqual(2);
      if (on.length === 2) expect([Math.min(...on) < 0.13, Math.max(...on) > 0.87]).toEqual([true, true]);
    }
  });

  it('lets the eye rest on one pair at a time, and on none once all is over', () => {
    const K = REACH_FIRM, last = 3;
    for (let rank = 0; rank <= last; rank++) {
      const middle = (rank * NEXT_SOLO + 0.5) / (1 + last * NEXT_SOLO);
      const f = K.snap + (K.hit - K.snap) * middle;
      const on = Array.from({ length: last + 1 }, (_, r) => onTurn(f, K, r, last, NEXT_SOLO));
      expect(on[rank]).toBe(1);
      expect(on.filter((x) => x > 0.05).length).toBe(1);
    }
    expect(Array.from({ length: last + 1 }, (_, r) => onTurn(1, K, r, last, NEXT_SOLO)).every((x) => x < 0.01)).toBe(true);
  });

  it('the first pair stands out by and by, not all at once', () => {
    for (const key of ['t/acid-hcl', 't/condensation']) {
      const tl = scene(key), draw = drawer(tl);
      tl.steps.forEach((s, k) => {
        if (!s.phase || !s.slow?.length) return;
        const size = (t: number) => Math.max(...dotsOf(draw(k, t)).map((d) => d.r));
        expect(size(s.phase.b0 + 1e-4) - size(s.phase.b0 - 1e-4), `${key} ${k + 1}`).toBeLessThan(0.15);
      });
    }
  });

  it('electrons that have come to a piece of metal are as clear as before', () => {
    const tl = scene('t/metal-reactivity'), draw = drawer(tl);
    const op = (k: number, t: number) => [...draw(k, t).matchAll(/<circle class="pe hot"[^>]*>/g)].map((m) => +(m[0].match(/ opacity="([^"]+)"/)?.[1] ?? 1));
    const k = tl.steps.findIndex((s) => s.phase && op(k0(s), s.phase.b1 + 1e-4).length > 0);
    function k0(s: (typeof tl.steps)[number]) { return tl.steps.indexOf(s); }
    expect(k).toBeGreaterThanOrEqual(0);
    expect(Math.min(...op(k, tl.steps[k].phase!.b1 + 1e-4))).toBeGreaterThan(0.9);
  });

  it('a ring that is joined keeps its atoms apart', () => {
    for (const [mol, at] of [['C6H12O6', 'g1.C3 g2.O6'], ['C6H12O6', 'g1.C3 m.O']]) {
      const other = at.includes('m.O') ? 'mol m = CH3OH at 650,300' : 'mol g2 = C6H12O6 at 650,300';
      const [c, o] = at.split(' ');
      const tl = load(`stage solution\nmol g1 = ${mol} at 350,300\n${other}\nstep "x"\n  approach ${o} ${c}\nstep "y"\n  condensation ${c} ${o}\n`);
      expect(deepest(tl.steps[1].after), at).toBeLessThan(3);
    }
  });

  it('of the two H of a water the one that stays with it lies over nothing, wherever the water comes from', () => {
    for (const [mol, bond] of [['smiles:CCBr', 'm.C2~m.Br'], ['smiles:CCOCC', 'm.C2~m.O'], ['smiles:CC(=O)OC', 'm.C2~m.O2']]) for (const w of ['600,300', '150,200', '250,480', '400,470']) {
      const s = load(`stage solution\nmol m = ${mol} at 407,300\nmol w = H2O at ${w}\nstep "x"\n  hydrolysis ${bond}\n`).steps[0];
      const at = (id: string) => trackAt(s.tracks.get(id)!, s.phase!.b0);
      const stays = [...s.after.bonds.values()].filter((b) => b.a === 'w.O' || b.b === 'w.O').map((b) => (b.a === 'w.O' ? b.b : b.a)).find((id) => id.startsWith('w.H'))!;
      const h = at(stays);
      for (const a of s.before.atoms.values()) if (!a.id.startsWith('w.')) {
        const p = s.tracks.has(a.id) ? at(a.id) : a;
        expect(element(a.el).r + element('H').r - Math.hypot(p.x - h.x, p.y - h.y), `${mol} from ${w}: ${stays} and ${a.id}`).toBeLessThan(3);
      }
    }
  });

  it('a large ring is not turned over the -OH that is to leave', () => {
    const tl = load('stage solution\nmol a = C6H12O6 at 300,300\nmol b = C6H12O6 at 700,300\nstep "x"\n  approach b.O4 a.C1\nstep "y"\n  condensation a.C1 b.O4\n');
    expect(deepest(tl.steps[0].after)).toBeLessThan(6);
  });

  it('the sign of an ion goes with the pair that ends it, and comes with the pair that makes it', () => {
    const sign = (draw: (k: number, t: number) => string, k: number, t: number, id: string) => Math.max(0, ...[...draw(k, t).matchAll(/<text class="ionq[^>]*>/g)].filter((m) => m[0].includes(`data-a="${id}"`)).map((m) => +m[0].match(/ opacity="([^"]+)"/)![1]));
    for (const [key, goes, stays, comes] of [['t/neutralization', 'b.O', 'a.O', null], ['t/substitution', null, null, 'm.Br']] as const) {
      const tl = scene(key), draw = drawer(tl), k = tl.steps.findIndex((s) => s.slow?.length), s = tl.steps[k], { b0, b1 } = s.phase!;
      const f = (y: number) => b0 + (b1 - b0) * (REACH_FIRM.snap + (REACH_FIRM.hit - REACH_FIRM.snap) * y);
      // (The first pair has arrived, the second is on its way.)
      const mid = f((1.05) / (1 + NEXT_SOLO)), end = f(1) + 1e-4;
      if (goes) expect([sign(draw, k, f(0), goes) > 0.05, sign(draw, k, mid, goes) > 0.05, sign(draw, k, mid, stays!) > 0.05, sign(draw, k, end, stays!) > 0.05]).toEqual([true, false, true, false]);
      if (comes) expect([sign(draw, k, mid, comes) > 0.05, sign(draw, k, end, comes) > 0.5]).toEqual([false, true]);
    }
  });

  it('a water that takes the place of a halogen does not go through the O that is there', () => {
    for (const X of ['Cl', 'Br', 'F']) {
      const tl = load(`stage solution\nmol m = smiles:CC(=O)${X} at 407,300\nmol w = H2O at 600,300\nstep "x"\n  hydrolysis m.C2~m.${X}\n`);
      const s = tl.steps[0], at = (id: string, t: number) => (s.tracks.has(id) ? trackAt(s.tracks.get(id)!, t) : s.after.atoms.get(id)!);
      const own = [...s.after.atoms.values()].filter((a) => a.el === 'O').map((a) => a.id);
      const near = Math.min(...Array.from({ length: 201 }, (_, i) => { const [p, q] = own.map((id) => at(id, i / 200)); return Math.hypot(p.x - q.x, p.y - q.y); }));
      expect(near, X).toBeGreaterThan(30);
    }
  });

  for (const key of ['x/mitochondria', 'x/limestone', 't/condensation', 't/substitution', 't/neutralization', 't/addition', 't/polymer']) {
    it(`${key}: a pair on its way never lies on another, and never jumps round`, () => {
      const tl = scene(key), draw = drawer(tl);
      let events = 0;
      tl.steps.forEach((_, k) => {
        const at = instants(tl, k);
        if (at.length) events++;
        let was = new Map<string, Dot[]>();
        for (const t of at) {
          const now = new Map<string, Dot[]>();
          for (const d of dotsOf(draw(k, t))) (now.get(d.p) ?? now.set(d.p, []).get(d.p)!).push(d);
          const pairs = [...now.entries()].filter(([, d]) => d.length === 2);
          for (const [p, d] of pairs) if (d[0].hot) for (const [q, e] of pairs) {
            // (The same pair may be drawn twice in one place, the second time in the colour of what moves.)
            const mid = Math.hypot(d[0].x + d[1].x - e[0].x - e[1].x, d[0].y + d[1].y - e[0].y - e[1].y) / 2;
            if (p === q || mid < 0.6) continue;
            for (const a of d) for (const b of e) expect(a.r + b.r - Math.hypot(a.x - b.x, a.y - b.y), `step ${k + 1} at ${t.toFixed(3)}: ${p} on ${q}`).toBeLessThan(1);
          }
          for (const [p, d] of pairs) {
            const o = was.get(p);
            if (!o || !d[0].hot || !o[0].hot || Math.hypot(d[0].x - o[0].x, d[0].y - o[0].y) > 12) continue;
            const line = (x: Dot[]) => Math.atan2(x[1].y - x[0].y, x[1].x - x[0].x);
            const turn = Math.abs(((((line(d) - line(o)) * 180) / Math.PI + 270 + 360) % 180) - 90);
            expect(turn, `step ${k + 1} at ${t.toFixed(3)}: ${p} turned`).toBeLessThan(45);
          }
          was = new Map(pairs);
        }
      });
      expect(events).toBeGreaterThan(0);
    });
  }
});
