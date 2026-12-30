import { describe, expect, it } from 'vitest';
import { element } from '../../src/chem/elements';
import { compile } from '../../src/engine/compile';
import { ACROSS, GIVES, NEXT_AT, PAIR_ROOM, SEEN_LEAP, momentOf, profileOf, trackAt, type StepAnim, type Timeline } from '../../src/engine/timeline';
import { StageView } from '../../src/render/view';
import { CHAPTERS } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';
import { compileOptions } from '../../src/ui/viewer';

/** Pulling, letting go and colour are one thing (docs/plan/depiction.md 2.19), in every scene of the app. */
const lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
const load = (src: string): Timeline => {
  const { timeline, errors } = compile(src, compileOptions('pairs'));
  expect(errors).toEqual([]);
  return timeline!;
};
const all = [...CHAPTERS.map((c) => ({ key: `t/${c.id}`, tl: load(c.script) })), ...EXAMPLES.map((x) => ({ key: `x/${x.id}`, tl: load(x.script) }))];
const drawer = (tl: Timeline) => {
  const parts: Record<string, { innerHTML: string }> = { '.bg': { innerHTML: '' }, '.dyn': { innerHTML: '' } };
  const svg = { innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (s: string) => parts[s] };
  const view = new StageView(svg as unknown as SVGSVGElement);
  view.setTimeline(tl);
  return (k: number, t: number, motion = false, clock = 0): string => {
    view.draw(k, t, { lens, clock, motion, style: 'pairs', look: 'clear' });
    return parts['.dyn'].innerHTML;
  };
};
const at = (s: StepAnim, id: string, t: number) => (s.tracks.has(id) ? trackAt(s.tracks.get(id)!, t) : (s.after.atoms.get(id) ?? s.before.atoms.get(id))!);
const apart = (s: StepAnim, a: string, b: string, t: number) => Math.hypot(at(s, a, t).x - at(s, b, t).x, at(s, a, t).y - at(s, b, t).y);
const moment = (s: StepAnim, rank: number, x: number) => s.phase!.b0 + (s.phase!.b1 - s.phase!.b0) * momentOf(x, profileOf(s, 'firm'), rank, Math.max(0, ...(s.chain ?? [])), s.next ?? NEXT_AT);
/** The pairs that are left behind on one of their two atoms, with the other atom and their place in the row. */
const letGo = (s: StepAnim) =>
  [...s.arrows.filter((a) => a.kind === 'pair' && a.src && a.dst).map((a) => ({ src: a.src!, dst: a.dst! })), ...(s.shifts ?? [])].flatMap(({ src, dst }, i) => {
    if (src.kind !== 'bond' || dst.kind === 'bond' || s.after.bonds.has([src.a, src.b!].sort().join('~'))) return [];
    return [{ keeps: dst.a, other: src.a === dst.a ? src.b! : src.a, rank: s.chain?.[i] ?? 0 }];
  });

describe('a pair that has been let go', () => {
  it('pushes the two apart at once, as far as it needs room, while the rest of the reaction goes on', () => {
    let seen = 0;
    for (const { key, tl } of all) tl.steps.forEach((s, k) => {
      if (!s.phase || !s.slow?.length || s.stages) return;
      const last = Math.max(0, ...(s.chain ?? []));
      for (const { keeps, other, rank } of letGo(s)) {
        if (rank >= last || s.handed?.some((h) => h.id === keeps || h.id === other)) continue;
        seen++;
        const room = element(s.before.atoms.get(keeps)!.el).r + element(s.before.atoms.get(other)!.el).r + PAIR_ROOM;
        expect(apart(s, keeps, other, moment(s, rank, GIVES + ACROSS)), `${key} ${k + 1} ${keeps}`).toBeGreaterThan(room - 2);
        expect(apart(s, keeps, other, moment(s, rank, GIVES)), `${key} ${k + 1} ${keeps}`).toBeLessThan(room - 2);
      }
    });
    expect(seen).toBeGreaterThan(3);
  });

  it('never lies over the atom it was shared with', () => {
    let pressed = 0;
    for (const { key, tl } of all) {
      const draw = drawer(tl);
      tl.steps.forEach((s, k) => {
        if (!s.phase || !s.slow?.length || s.stages) return;
        for (const { keeps, other, rank } of letGo(s)) for (let i = 1; i <= 24; i++) {
          const t = moment(s, rank, GIVES + 0.05) + (Math.min(1, s.slow!.at(-1)!.to + 0.03) - moment(s, rank, GIVES + 0.05)) * (i / 24);
          const html = draw(k, t);
          const disc = html.match(new RegExp(`data-id="${other}" cx="([^"]+)" cy="([^"]+)" r="([^"]+)"`));
          const own = html.match(new RegExp(`data-id="${keeps}" cx="([^"]+)" cy="([^"]+)" r="([^"]+)"`));
          if (!disc || !own) continue;
          const [x, y, r] = [+disc[1], +disc[2], +disc[3]];
          for (const m of html.matchAll(/class="pouch pressed[^"]*" data-way="([^"]*)" d="M([^"]*)Z"/g)) {
            const [fx, fy] = m[1].split(' ').map(Number);
            if (Math.hypot(fx - +own[1], fy - +own[2]) > +own[3] + 2) continue;
            pressed++;
            const near = Math.min(...m[2].split('L').map((p) => p.split(' ').map(Number)).map(([px, py]) => Math.hypot(px - x, py - y)));
            expect(near, `${key} ${k + 1} ${keeps} at ${t.toFixed(4)}`).toBeGreaterThan(r - 0.2);
          }
        }
      });
    }
    expect(pressed).toBeGreaterThan(50);
  }, 60000);
});

describe('the lines in a pouch that is drawn on', () => {
  it('do not move: in one moment of the scene they lie where they lie, whatever the clock says', () => {
    const tl = all.find((x) => x.key === 't/neutralization')!.tl, draw = drawer(tl);
    const k = tl.steps.findIndex((s) => s.slow?.length);
    /** Each line as seen from the foot of its pouch, so that the stirring of the water does not count. */
    const lines = (clock: number) => {
      const html = draw(k, tl.steps[k].slow![0].from, true, clock);
      return [...html.matchAll(/data-way="([^"]*)" d="[^"]*"[^>]*\/>(?:<defs>.*?<\/defs>)?((?:<path class="speed[^>]*>)+)/g)].map((m) => {
        const [fx, fy, ex, ey] = m[1].split(' ').map(Number), ang = Math.atan2(ey - fy, ex - fx), far = Math.hypot(ex - fx, ey - fy);
        return [...m[2].matchAll(/ d="M([^"]*)Z"/g)].map((q) => q[1].split('L').map((p) => p.split(' ').map(Number)).map(([x, y]) => ((x - fx) * Math.cos(ang) + (y - fy) * Math.sin(ang)) / far));
      });
    };
    const still = lines(0);
    expect(still.flat().length).toBeGreaterThan(2);
    for (const clock of [0.1, 0.37, 0.8, 5.3]) lines(clock).forEach((pouch, i) => pouch.forEach((line, j) => line.forEach((x, n) => expect(Math.abs(x - still[i][j][n]), `${clock}`).toBeLessThan(0.06))));
  });
});

describe('an atom and its pouch are one body while electrons go from the one into the other', () => {
  it('its edge is open only where its own pair is drawn out or comes in, and closed when that is over', () => {
    const tl = all.find((x) => x.key === 't/neutralization')!.tl, draw = drawer(tl);
    const k = tl.steps.findIndex((s) => s.slow?.length), s = tl.steps[k];
    const { keeps, other } = letGo(s)[0];
    const gives = s.arrows.map((a) => a.src!).find((x) => x.kind !== 'bond')!.a;
    const open = (t: number) => {
      const html = draw(k, t);
      return [...html.matchAll(/data-id="([^"]+)" cx="[^"]*" cy="[^"]*" r="[^"]*"[^>]*\/>((?:<path class="mouth"[^>]*>)+)/g)].filter((m) => [...m[2].matchAll(/opacity="([^"]+)"/g)].some((o) => +o[1] > 0.1)).map((m) => m[1]);
    };
    expect(open(moment(s, 0, 0.55))).toEqual([gives]);
    expect(open(moment(s, 1, GIVES + 0.3 * (1 - GIVES)))).toEqual([keeps]);
    for (let i = 0; i <= 40; i++) expect(open(s.phase!.b0 + ((s.phase!.b1 - s.phase!.b0) * i) / 40)).not.toContain(other);
    expect(open(s.phase!.b0 - 0.01)).toEqual([gives]);
    for (const t of [s.phase!.b1 + 0.01, 1]) expect(open(t)).toEqual([]);
  });

  it('the sign of an ion goes with the colour of its atoms, and never comes back', () => {
    for (const { key, tl } of all) {
      const draw = drawer(tl);
      tl.steps.forEach((s, k) => {
        if (!s.phase || !s.slow?.length || s.stages || s.strikes?.length || s.arrows.some((a) => a.kind === 'single')) return;
        const seen = new Map<string, number[]>();
        for (let i = 0; i <= 40; i++) {
          const html = draw(k, s.slow[0].from + ((s.slow.at(-1)!.to - s.slow[0].from) * i) / 40), now = new Map<string, number>();
          for (const m of html.matchAll(/class="ionq (pos|neg)" data-a="([^"]+)"[^>]*opacity="([^"]+)"/g)) now.set(`${m[2]} ${m[1]}`, Math.max(now.get(`${m[2]} ${m[1]}`) ?? 0, +m[3]));
          for (const [id, op] of now) (seen.get(id) ?? seen.set(id, Array(i).fill(0)).get(id)!).push(op);
          for (const [id, list] of seen) if (!now.has(id)) list.push(0);
        }
        // Once it has gone it stays gone: from strong to weak and back to strong is a flash that means nothing.
        for (const [id, list] of seen) for (let i = 1, top = list[0], low = 1; i < list.length; i++) {
          if (list[i] > top && low === 1) top = list[i];
          if (list[i] < top - 0.35) low = Math.min(low, list[i]);
          expect(low < 1 ? list[i] - low : 0, `${key} ${k + 1} ${id} ${list.map((x) => x.toFixed(1)).join(' ')}`).toBeLessThan(0.35);
        }
      });
    }
  }, 60000);
});

/** The discs and the electrons of a picture. */
const discsOf = (html: string) => [...html.matchAll(/<circle class="atom[^>]*data-id="([^"]+)" cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)].map((m) => ({ id: m[1], x: +m[2], y: +m[3], r: +m[4] }));
const dotsOf = (html: string) => [...html.matchAll(/<circle class="pe[^>]*cx="([^"]+)" cy="([^"]+)" r="([^"]+)" opacity="([^"]+)"/g)].map((m) => ({ x: +m[1], y: +m[2], r: +m[3], op: +m[4] }));

describe('one electron that goes over', () => {
  const leaps = all.flatMap(({ key, tl }) => tl.steps.map((s, k) => ({ key: `${key} ${k + 1}`, tl, s, k })).filter(({ s }) => s.slow?.length && s.strikes?.length && s.arrows.some((a) => a.kind === 'single' && a.src?.kind !== 'bond' && a.dst?.kind === 'atom')));

  it('lies neither on another electron nor on an atom, on the whole of its way', () => {
    expect(leaps.length).toBeGreaterThan(2);
    for (const { key, tl, s, k } of leaps) {
      const draw = drawer(tl);
      for (const { from, to } of [...s.slow!, { from: s.slow!.at(-1)!.to, to: s.phase!.b1 }]) for (let i = 0; i <= 24; i++) {
        const html = draw(k, from + ((to - from) * i) / 24), dots = dotsOf(html).filter((d) => d.op > 0.5), discs = discsOf(html);
        const hot = [...html.matchAll(/<circle class="pe hot[^>]*cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)].map((m) => ({ x: +m[1], y: +m[2], r: +m[3] }));
        for (const d of hot) {
          for (const o of dots) if (o.x !== d.x || o.y !== d.y) expect(Math.hypot(d.x - o.x, d.y - o.y), `${key} frame ${i}`).toBeGreaterThan(d.r + o.r - 0.6);
          for (const a of discs) expect(Math.hypot(d.x - a.x, d.y - a.y), `${key} ${a.id} frame ${i}`).toBeGreaterThan(a.r + 0.6 * d.r);
        }
      }
    }
  }, 60000);

  it('takes the sign of its atoms along: neither is there at once', () => {
    const { tl, s, k } = leaps.find((x) => x.key.startsWith('t/ionic'))!, draw = drawer(tl), { from, to } = s.slow![0];
    const sign = (t: number, q: string) => Math.max(0, ...[...draw(k, t).matchAll(new RegExp(`class="ionq ${q}"[^>]*opacity="([^"]+)"`, 'g'))].map((m) => +m[1]));
    const [first, mid, last] = [from + (to - from) * 0.05, from + (to - from) * 0.6, to].map((t) => ({ plus: sign(t, 'pos'), minus: sign(t, 'neg') }));
    expect(first).toEqual({ plus: 0, minus: 0 });
    expect(mid.plus).toBeGreaterThan(0.7);
    expect(mid.minus).toBeLessThan(0.3);
    expect(Math.min(last.plus, last.minus)).toBeGreaterThan(0.95);
  });
});

describe('electrons that come out of an electrode', () => {
  it('can be followed, and are there once: beside the ion that gets them, not as a pair of its own as well', () => {
    const tl = all.find((x) => x.key === 't/cell')!.tl, draw = drawer(tl);
    let seen = 0;
    tl.steps.forEach((s, k) => {
      const list = s.arrows.filter((ar) => ar.free);
      if (!list.length) return;
      expect(s.slow!.length, `${k + 1}`).toBe(list.length);
      for (const w of s.slow!) expect(w.seconds, `${k + 1}`).toBeCloseTo(SEEN_LEAP, 6);
      if (list[0].free!.dir !== 'fromPlate') return;
      seen++;
      const id = list[0].free!.atom, disc = discsOf(draw(k, s.phase!.b1 - 1e-4)).find((a) => a.id === id)!;
      const near = dotsOf(draw(k, s.phase!.b1 - 1e-4)).filter((d) => Math.hypot(d.x - disc.x, d.y - disc.y) < disc.r + 12);
      expect(near.length, `${k + 1}`).toBe(list.length);
    });
    expect(seen).toBe(1);
  });
});

describe('a pair that has come through the membrane', () => {
  it('lies beside its O, not on it, while the − goes over to that', () => {
    const tl = all.find((x) => x.key === 'x/mitochondria')!.tl, draw = drawer(tl);
    let seen = 0;
    tl.steps.forEach((s, k) => {
      for (const c of s.carriers ?? []) {
        if (!c.on || c.there === undefined) continue;
        seen++;
        for (let i = 0; i <= 12; i++) {
          const html = draw(k, c.there + ((c.to - c.there) * i) / 12), o = discsOf(html).find((a) => a.id === c.on)!;
          for (const d of dotsOf(html)) expect(Math.hypot(d.x - o.x, d.y - o.y), `${k + 1} ${c.on} ${i}`).toBeGreaterThan(o.r + d.r - 0.4);
          if (i === 6) expect(html).toMatch(new RegExp(`data-id="${c.on}"[^>]*style="fill:url\\(#[^"]*lean`));
        }
      }
    });
    expect(seen).toBeGreaterThan(1);
  });
});

describe('a pair that is drawn to an atom', () => {
  it('stays in the gap between the two when that has come right up to it', () => {
    const { tl } = all.find((x) => x.key === 't/ionic')!, draw = drawer(tl);
    const k = tl.steps.findIndex((s) => s.slow?.length), html = draw(k, 1);
    const discs = [...html.matchAll(/<circle class="atom[^>]*data-id="([^"]+)" cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)].map((m) => ({ id: m[1], x: +m[2], y: +m[3], r: +m[4] }));
    const dots = [...html.matchAll(/<circle class="pe[^>]*cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)].map((m) => ({ x: +m[1], y: +m[2], r: +m[3] }));
    expect(discs.length).toBeGreaterThan(1);
    expect(dots.length).toBeGreaterThan(7);
    for (const d of dots) for (const a of discs) expect(Math.hypot(d.x - a.x, d.y - a.y), a.id).toBeGreaterThan(a.r + d.r - 0.4);
  });
});
