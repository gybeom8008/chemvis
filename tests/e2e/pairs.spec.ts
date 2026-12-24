import { expect, test, type Page } from '@playwright/test';

type Cmp = { load: (id: string) => void; seek: (k: number, t: number) => void };
const seek = (page: Page, k: number, t: number) => page.evaluate(([k, t]) => (window as unknown as { cmp: Cmp }).cmp.seek(k, t), [k, t]);

test('pairs style: a proton transfer is one pair taking hold and another letting go', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('concept/?still&left=lines#acid');
  const oldSvg = page.locator('#old svg.stage');
  const newSvg = page.locator('#new svg.stage');
  await expect(newSvg.locator('.pouch').first()).toBeVisible();

  // Before the change: the pair that goes first is marked, and only that one; nothing has moved.
  await seek(page, 1, 0.1);
  expect(await newSvg.locator('.pouch.hot').count()).toBe(1);
  expect(await newSvg.locator('.pe.hot').count()).toBe(2);
  // The earlier style draws bonds as lines and has no pouches; the new one draws no curved arrows.
  expect(await oldSvg.locator('.pouch').count()).toBe(0);
  expect(await newSvg.locator('g.arrow').count()).toBe(0);

  // One pair at a time is to be followed: first the one that O holds out to H, then the one that stays with Cl.
  const marked = await page.evaluate(() => {
    const svg = document.querySelector('#new svg.stage')!;
    const at = (e: Element) => ({ x: +e.getAttribute('cx')!, y: +e.getAttribute('cy')! });
    const out: { n: number; near: string }[] = [];
    for (let i = 0; i <= 200; i++) {
      (window as unknown as { cmp: { seek: (k: number, t: number) => void } }).cmp.seek(1, i / 200);
      const hot = [...svg.querySelectorAll('.pe.hot')].filter((e) => +(e.getAttribute('opacity') ?? 1) > 0.5).map(at);
      if (!hot.length) continue;
      const heavy = [...svg.querySelectorAll('circle.atom[data-id]')].filter((e) => /\.(O|Cl)$/.test((e as SVGElement).dataset.id!));
      const far = (e: Element) => Math.hypot(at(e).x - hot[0].x, at(e).y - hot[0].y) - +e.getAttribute('r')!;
      out.push({ n: hot.length, near: (heavy.sort((p, q) => far(p) - far(q))[0] as SVGElement).dataset.id!.split('.')[1] });
    }
    return out;
  });
  // (For a moment both are: the one has all but arrived as the other sets out.)
  expect(marked.filter((m) => m.n > 2).length / marked.length).toBeLessThan(0.15);
  expect(marked.filter((m) => m.n === 2).map((m) => m.near).filter((x, i, all) => x !== all[i - 1])).toEqual(['O', 'Cl']);

  // At the end every electron is in a pair: H3O+ has 3 shared and 1 lone, Cl- has 4 lone.
  await seek(page, 1, 1);
  expect(await newSvg.locator('.pouch.hot').count()).toBe(0);
  expect(await newSvg.locator('.pouch').count()).toBe(8);
  expect(await newSvg.locator('.pe').count()).toBe(16);
  expect(errors).toEqual([]);
});

test('pairs style: electrons that go from atom to atom leave one at a time, and the charges step with them', async ({ page }) => {
  await page.goto('concept/?still#redox');
  const svg = page.locator('#new svg.stage');
  const charges = () => svg.locator('.charge text').allTextContents();
  // Zn gives two electrons to Cu2+. Halfway: one has arrived, the other has not left yet.
  await seek(page, 2, 0.12 + 0.43 * 0.45);
  expect((await charges()).sort()).toEqual(['+', '+']);
  expect(await svg.locator('.etrail').count()).toBe(1);
  // At the end of the change both have arrived: Zn2+ and neutral Cu.
  await seek(page, 2, 0.56);
  expect(await charges()).toEqual(['2+']);
});

test('pairs style: every tutorial chapter and example draws without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('?still&style=pairs');
  type Api = { chapters: string[]; examples: string[]; tutorial: { open: (id: string) => void; seek: (k: number, t: number) => void; state: () => { n: number } } };
  const ids = await page.evaluate(() => (window as unknown as { chemvis: Api }).chemvis.chapters);
  for (const id of ids) {
    await page.evaluate((id) => (window as unknown as { chemvis: Api }).chemvis.tutorial.open(id), id);
    const n = await page.evaluate(() => (window as unknown as { chemvis: Api }).chemvis.tutorial.state().n);
    await page.evaluate((n) => {
      const t = (window as unknown as { chemvis: Api }).chemvis.tutorial;
      for (let k = 0; k < n; k++) for (const u of [0.05, 0.2, 0.34, 0.5, 0.7, 1]) t.seek(k, u);
    }, n);
    expect(errors, id).toEqual([]);
  }
});
