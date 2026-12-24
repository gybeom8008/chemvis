// Follows every electron pair of the app's scenes, moment by moment as they are seen, and reports where the eye loses it.
//
// The two electrons of a pair carry the number of their pouch (data-p). In every moment this checks:
//   - flip:   the line through the two electrons turns by more than FLIP degrees from one moment to the next
//             (two dots side by side that are one above the other in the next moment)
//   - over:   an electron lies on an electron of another pair, so that the two pairs are one heap of dots
//   - hidden: an electron of a pair that is on its way lies over an atom that does not hold it
// `flicker.cjs` measures the direction of each electron as seen from its atom, and is blind to these.
// Thermal motion is off, so the same script always gives the same report.
//
//   npm run build && npx vite preview --port 4173 &
//   node tools/pairs.cjs [base url] [x/<example> | t/<chapter> ...]      e.g.  node tools/pairs.cjs x/mitochondria t/redox
//   PART=1/3 does a third of all scenes. VERBOSE=1 lists every finding.
const { chromium } = require('playwright');
const args = process.argv.slice(2);
const base = args[0] && args[0].startsWith('http') ? args.shift() : 'http://localhost:4173/';
const FLIP = 20;
const EVERY = 1 / 30;
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await page.goto(`${base}?still#/`);
  await page.waitForTimeout(900);
  let scenes = args.length ? args : await page.evaluate(() => [...window.chemvis.examples.map((x) => `x/${x}`), ...window.chemvis.chapters.map((x) => `t/${x}`)]);
  if (process.env.PART) { const [i, n] = process.env.PART.split('/').map(Number); scenes = scenes.filter((_, j) => j % n === i - 1); }
  const sum = { flip: 0, over: 0, hidden: 0 };
  for (const scene of scenes) {
    await page.goto(`${base}?still#/${scene}`);
    await page.waitForTimeout(350);
    const found = await page.evaluate(([FLIP, EVERY]) => {
      const api = location.hash.includes('/t/') ? window.chemvis.tutorial : window.chemvis.main;
      const svg = document.querySelector('#main-viewer svg.stage') ?? document.querySelector('svg.stage');
      const out = [];
      const n = api.state().n;
      for (let k = 0; k < n; k++) {
        let was = [];
        const hits = new Map();
        const hit = (kind, who, s, size) => { const key = `${kind}|${who}`; const h = hits.get(key) ?? { kind, who, from: s, n: 0, worst: 0 }; h.n++; h.to = s; h.worst = Math.max(h.worst, size); hits.set(key, h); };
        for (let s = 0; s < 40; s += EVERY) {
          const t = api.seen(k, s);
          api.seek(k, t);
          const atoms = [...svg.querySelectorAll('circle.atom[data-id]')].map((c) => ({ id: c.dataset.id, x: +c.getAttribute('cx'), y: +c.getAttribute('cy'), r: +c.getAttribute('r') }));
          const by = new Map();
          for (const c of svg.querySelectorAll('circle.pe[data-p]')) {
            const op = +(c.getAttribute('opacity') ?? 1);
            if (op < 0.35) continue;
            const e = { x: +c.getAttribute('cx'), y: +c.getAttribute('cy'), r: +c.getAttribute('r'), hot: c.classList.contains('hot') };
            (by.get(c.dataset.p) ?? by.set(c.dataset.p, []).get(c.dataset.p)).push(e);
          }
          const pairs = [...by.values()].filter((d) => d.length === 2).map(([p, q]) => {
            const c = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
            const near = atoms.map((a) => [Math.hypot(a.x - c.x, a.y - c.y) - a.r, a]).sort((x, y) => x[0] - y[0]);
            return { p, q, ...c, hot: p.hot, line: (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI, on: near[0]?.[1], next: near[1]?.[1] };
          });
          const name = (p) => p.on?.id ?? '?';
          for (const p of pairs) {
            // (The same pair may be drawn twice in one place, the second time in the colour of what moves.)
            const off = (x) => Math.hypot(x.x - x.on.x - p.x + p.on.x, x.y - x.on.y - p.y + p.on.y);
            const o = was.filter((x) => x.on && p.on && x.on.id === p.on.id && off(x) < 8).sort((x, y) => off(x) - off(y))[0];
            if (o) { const d = Math.abs(((p.line - o.line) % 180 + 270) % 180 - 90); if (d > FLIP) hit('flip', name(p), s, d); }
            if (p.hot && t > 0 && t < 1) for (const e of [p.p, p.q]) for (const a of atoms) { const under = a.r - Math.hypot(a.x - e.x, a.y - e.y); if (under > 1) hit('hidden', `${name(p)} by ${a.id}`, s, under); }
          }
          for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
            const [a, b] = [pairs[i], pairs[j]];
            if (Math.hypot(a.x - b.x, a.y - b.y) > 14 || Math.hypot(a.x - b.x, a.y - b.y) < 0.6) continue;
            let deep = 0;
            for (const e of [a.p, a.q]) for (const f of [b.p, b.q]) deep = Math.max(deep, e.r + f.r - Math.hypot(e.x - f.x, e.y - f.y));
            if (deep > 0.8) hit('over', [name(a), name(b)].sort().join(' and '), s, deep);
          }
          was = pairs;
          if (t >= 1) break;
        }
        for (const h of hits.values()) if (h.kind === 'flip' || h.n * EVERY > 0.06) out.push({ step: k + 1, kind: h.kind, who: h.who, from: +h.from.toFixed(2), secs: +(h.n * EVERY).toFixed(2), worst: +h.worst.toFixed(1), n: h.n });
      }
      return out;
    }, [FLIP, EVERY]);
    const steps = new Map();
    for (const f of found) { sum[f.kind] += f.kind === 'flip' ? f.n : f.secs; const key = f.step; (steps.get(key) ?? steps.set(key, []).get(key)).push(f); }
    const line = [...steps].map(([k, fs]) => `step ${k}: ${process.env.VERBOSE ? fs.map((f) => `${f.kind} ${f.who} ×${f.n} (${f.from}s, ${f.worst})`).join('; ') : ['flip', 'over', 'hidden'].map((kind) => { const g = fs.filter((f) => f.kind === kind); return g.length ? `${kind} ${kind === 'flip' ? g.reduce((x, f) => x + f.n, 0) + '×' : g.reduce((x, f) => x + f.secs, 0).toFixed(1) + 's'}` : ''; }).filter(Boolean).join(', ')}`);
    console.log(`${scene}  ${line.length ? line.join('  |  ') : 'clear'}`);
  }
  await browser.close();
  console.log(`\nflips ${sum.flip}, heaps of dots ${sum.over.toFixed(1)} s, hidden ${sum.hidden.toFixed(1)} s`);
  process.exit(sum.flip || sum.over || sum.hidden ? 1 : 0);
})();
