// @ts-expect-error (Node's own module: the project has no type definitions for Node.)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHAPTERS } from '../../src/tutorial/chapters';
import { EXAMPLES } from '../../src/tutorial/examples';

/** Every step is watched by itself, again and again, so its caption has to make sense with the ones around it covered (public/ai-guide.md). */
const captions = (src: string) => [...src.matchAll(/^\s*step "([^"]*)"/gm)].map((m) => m[1]);
const LEANS = /^(그래서|그러|그런|그렇게|그만큼|이어서|이렇게|이처럼|이때|이제|이 (?!앱)|이것|남은|나머지|다시|반대로|반면|한편|결국|또 |또한|떨어져 나온|같은 )/;

describe('a caption can be understood by itself', () => {
  it('does not begin with a word that points back to the step before it', () => {
    const all = [...CHAPTERS.map((c) => ({ id: `t/${c.id}`, src: c.script })), ...EXAMPLES.map((x) => ({ id: `x/${x.id}`, src: x.script })), { id: 'ai-guide', src: readFileSync('public/ai-guide.md', 'utf8') }];
    const leaning = all.flatMap(({ id, src }) => captions(src).filter((c) => LEANS.test(c)).map((c) => `${id}: ${c.slice(0, 40)}`));
    expect(all.flatMap(({ src }) => captions(src)).length).toBeGreaterThan(150);
    expect(leaning).toEqual([]);
  });
});
