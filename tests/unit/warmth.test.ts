import { describe, expect, it } from 'vitest';
import { compile } from '../../src/engine/compile';
import { StageView, trackAt } from '../../src/render/view';
import { CHAPTERS, sceneOf } from '../../src/tutorial/chapters';

/**
 * Thermal motion and the push of the heat (look 'clear') lie over the paths of the atoms. They must
 * run on without a break: within a step, over the border between two steps, and however long the
 * page has been open.
 */
const lens = { charge: true, attract: false, numbers: false, oxidation: false, arrows: false };
const node = () => ({ innerHTML: '' });

describe('what is laid over the paths runs on without a break', () => {
  for (const id of ['evaporation', 'boiling', 'precipitation', 'acid-hcl', 'redox', 'dissolving']) it(id, { timeout: 60000 }, () => {
    const tl = compile(sceneOf(CHAPTERS.find((c) => c.id === id)!.script), { tight: true, tangible: true, reach: 'firm', encounter: true, instant: true, clack: true }).timeline!;
    const dyn = node();
    const parts: Record<string, { innerHTML: string }> = { '.bg': node(), '.dyn': dyn };
    const view = new StageView({ innerHTML: '', dataset: {}, clientWidth: 0, clientHeight: 0, setAttribute() {}, querySelector: (q: string) => parts[q] } as unknown as SVGSVGElement);
    view.setTimeline(tl);
    let clock = 600;
    let prev = new Map<string, [number, number]>();
    let within = 0, border = 0;
    tl.steps.forEach((s, k) => {
      const n = Math.ceil(s.duration * 60);
      for (let i = 0; i <= n; i++) {
        clock += 1 / 60;
        view.draw(k, i / n, { lens, clock, motion: true, dt: 1 / 60, style: 'pairs', look: 'clear', heat: true });
        const now = new Map<string, [number, number]>();
        for (const m of dyn.innerHTML.matchAll(/<circle class="atom[^"]*" data-id="([^"]+)" cx="([-\d.]+)" cy="([-\d.]+)"/g)) {
          const tr = s.tracks.get(m[1]);
          const p = tr ? trackAt(tr, i / n) : s.after.atoms.get(m[1])!;
          now.set(m[1], [+m[2] - p.x, +m[3] - p.y]);
        }
        for (const [a, o] of now) {
          const q = prev.get(a);
          if (!q) continue;
          const d = Math.hypot(o[0] - q[0], o[1] - q[1]);
          if (i === 0) border = Math.max(border, d);
          else within = Math.max(within, d);
        }
        prev = now;
      }
    });
    expect(within).toBeLessThan(5);
    expect(border).toBeLessThan(1.5);
  });
});
