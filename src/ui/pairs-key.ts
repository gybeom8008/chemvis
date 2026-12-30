/**
 * What the marks of the electron-pair drawing mean (docs/plan/depiction.md 2.10): the rows of a
 * legend. The pictures are small stages with the renderer's own classes (src/render/stage.css,
 * `data-skin='clear'`), so that a mark looks the same here as on the stage. Shared by the app's
 * legend and the compare page.
 */
import { leftBehind } from '../render/enzyme';
import { pressedPouch, pulledPouch } from '../render/pouch';
import { leaningFill } from '../render/view';

export type Palette = 'red-positive' | 'red-negative';

let serial = 0;
const f = (n: number) => n.toFixed(1);

/** One picture; `body` gets an id of its own for its gradients. */
const mark = (palette: Palette, w: number, body: (id: string) => string, h = 32): string => {
  const id = `key${++serial}`;
  return `<svg class="lg-mark" data-look="glow" data-skin="clear" data-cause="1" data-palette="${palette}" width="${w}" height="${h}" viewBox="0 ${(40 - h) / 2} ${w} ${h}" aria-hidden="true">${body(id)}</svg>`;
};
const SHADE: Record<string, string> = { C: '#cfd3da', H: '#ffffff', O: '#f8f8f5', Cl: '#ebecee' };
/** An atom: `q` > 0 tinted as short of electrons, < 0 as having more of them. */
const atom = (x: number, y: number, r: number, el: string, q = 0): string =>
  `<circle class="atom" cx="${x}" cy="${y}" r="${r}" style="fill:${q ? `color-mix(in srgb, var(--q-${q > 0 ? 'pos' : 'neg'}) ${Math.abs(q)}%, ${SHADE[el]})` : SHADE[el]}"/>` +
  `<text class="sym" x="${x}" y="${y}" dy="0.36em" font-size="${f(el.length > 1 ? r * 0.92 : r * 1.08)}">${el}</text>`;
const halo = (id: string, pos: boolean, x: number, y: number, r: number): string =>
  `<defs><radialGradient id="${id}" class="glow-${pos ? 'pos' : 'neg'}"><stop offset="0.3" stop-opacity="0.85"/><stop offset="0.55" stop-opacity="0.5"/><stop offset="0.78" stop-opacity="0.16"/><stop offset="1" stop-opacity="0"/></radialGradient></defs>` +
  `<circle cx="${x}" cy="${y}" r="${r}" fill="url(#${id})" opacity="0.8"/>`;
const sign = (x: number, y: number, pos: boolean): string => `<text class="ionq ${pos ? 'pos' : 'neg'}" x="${x}" y="${y}" dy="0.36em">${pos ? '+' : '−'}</text>`;
/** An electron pair between two points, its electrons at `m`. */
const pair = (x1: number, x2: number, y: number, w: number, hot = false, m = (x1 + x2) / 2): string => {
  const at = `x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"`;
  const c = hot ? ' hot' : '';
  return `<line class="pedge${c}" ${at} stroke-width="${f(w + 2.6)}"/><line class="pouch${c}" ${at} stroke-width="${w}"/>` +
    [-3.4, 3.4].map((o) => `<circle class="pe${c}" cx="${f(m)}" cy="${f(y + o)}" r="2.6"/>`).join('');
};
/** The two strands of a double bond lie apart, each with its own pair along it. */
const strand = (x1: number, x2: number, y: number): string =>
  `<line class="pedge" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke-width="12.2"/><line class="pouch" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke-width="9.6"/>` +
  [-3.6, 3.6].map((o) => `<circle class="pe" cx="${f((x1 + x2) / 2 + o)}" cy="${y}" r="2.4"/>`).join('');

const ION = (pos: boolean, p: Palette) => mark(p, 52, (id) => halo(id, pos, 22, 21, 20) + atom(22, 21, 11, pos ? 'H' : 'Cl', pos ? 62 : -62) + sign(42, 9, pos));
const PARTIAL = (p: Palette) => mark(p, 62, () => pair(17, 45, 20, 13) + atom(15, 20, 11.5, 'O', -42) + atom(47, 20, 9, 'H', 20));
const LONE = (p: Palette) => mark(p, 50, () => pair(20, 35, 20, 13, false, 34) + atom(16, 20, 12, 'O', 0));
const SHARED = (p: Palette) => mark(p, 66, () => pair(16, 50, 20, 13) + atom(16, 20, 11.5, 'C') + atom(50, 20, 11.5, 'C'));
const DOUBLE = (p: Palette) => mark(p, 66, () => strand(16, 50, 12.6) + strand(16, 50, 27.4) + atom(16, 20, 11.5, 'C') + atom(50, 20, 11.5, 'C'));
const HOT = (p: Palette) => mark(p, 50, () => pair(20, 35, 20, 13, true, 34) + atom(16, 20, 12, 'O', 0));
const FORCE = (p: Palette) =>
  mark(p, 66, (id) => {
    const s = pulledPouch({ foot: { x: 20, y: 20 }, ang: 0, long: 6.5, wide: 13, up: 6 }, { f: 1, lines: 5, to: { x: 56, y: 20 }, rim: 8.5, id, cls: '', tint: 1, op: 1 });
    return s.edge + s.fill + s.lines + [-3.3, 3.3].map((o) => `<circle class="pe hot" cx="${f(26 + s.up.x)}" cy="${f(20 + o)}" r="2.5"/>`).join('') + atom(12, 20, 10.5, 'O', -45) + atom(56, 20, 8.5, 'H', 45);
  });
/** An atom whose electrons lean to one side: on the left it is −, on the right +. */
const leaningAtom = (id: string, x: number, y: number, r: number, el: string): string =>
  leaningFill(id, { x, y }, r, Math.PI, 0.9, 0.15, (d) => `color-mix(in srgb, var(--q-${d > 0 ? 'pos' : 'neg'}) ${f(70 * Math.abs(d))}%, ${SHADE[el]})`) + atom(x, y, r, el).replace(/fill:[^"]*/, `fill:url(#${id})`);
/** A pair that comes to the H from the right presses on the pair that holds it to the O. */
const PUSH = (p: Palette) =>
  mark(p, 80, (id) => {
    const s = pressedPouch({ foot: { x: 20, y: 20 }, ang: 0, long: 14, wide: 14, up: 0 }, { f: 1, at: { x: 45, y: 20 }, rim: 8.5, id, cls: ' hot', tint: 1, op: 1 });
    return pair(46, 70, 20, 13, true, 63) + s.edge + s.fill + [-3.3, 3.3].map((o) => `<circle class="pe hot" cx="27" cy="${f(20 + o)}" r="2.5"/>`).join('') + atom(12, 20, 10.5, 'O', -20) + leaningAtom(`${id}a`, 45, 20, 8.5, 'H');
  });
/** Heat at the moment of a reaction: a white flash and a wave going out (given off), a pale blue one closing in (taken in). */
const HEAT = (out: boolean, p: Palette) => {
  const tip = (x: number, d: number) => `<path class="lg-tip" d="M${x} 20 l${-4 * d} -3.5 v7 z"/>`;
  return mark(p, 52, (id) =>
    `<defs><radialGradient id="${id}" class="wave-${out ? 'exo' : 'endo'}"><stop class="crest" offset="0.45" stop-opacity="1"/><stop class="crest" offset="0.72" stop-opacity="0.9"/><stop class="shade" offset="0.84" stop-opacity="0.55"/><stop class="shade" offset="1" stop-opacity="0"/></radialGradient></defs>` +
    `<circle cx="26" cy="20" r="19" fill="url(#${id})"/>` + atom(26, 20, 8, 'H') + (out ? tip(50, 1) + tip(2, -1) : tip(37, -1) + tip(15, 1)));
};

/** The − that is left at a membrane, under it. */
const LEFT = (p: Palette) => mark(p, 52, () => '<rect class="protein plate" x="4" y="5" width="44" height="7" rx="3"/>' + leftBehind({ x: 26, y: 25 }, 1));
/** The wheel of an ATP synthase and its axle. */
const WHEEL = (p: Palette) =>
  mark(p, 52, (id) => `<defs><linearGradient id="${id}"><stop offset="0" class="turn-0"/><stop offset="0.42" class="turn-1"/><stop offset="1" class="turn-2"/></linearGradient></defs>` +
    `<rect class="protein turning" x="23" y="18" width="6" height="17" rx="2" style="fill:url(#${id})"/><rect class="protein turning" x="8" y="6" width="36" height="16" rx="3" style="fill:url(#${id})"/>` +
    [13, 23, 33].map((x) => `<rect class="groove" x="${x}" y="6" width="6" height="16" rx="1.5"/>`).join(''));

/** The rows: each a picture and what it means. `heat`: with the two rows of the heat of a reaction. `membrane`: which marks of a membrane the scene has. */
export function pairsKeyRows(palette: Palette, heat = true, membrane?: { left: boolean; wheel: boolean }): [string, string][] {
  const rows: [string, string][] = [
    [ION(true, palette), '전자가 모자란 이온(+)'],
    [ION(false, palette), '전자가 더 많은 이온(−)'],
    [PARTIAL(palette), '분자 안의 조금 −, 조금 +'],
    [LONE(palette), '한 원자가 가진 전자쌍'],
    [SHARED(palette), '두 원자가 함께 가진 전자쌍(결합)'],
    [DOUBLE(palette), '이중 결합(전자쌍 두 개)'],
    [HOT(palette), '지금 옮겨 가는 전자쌍'],
    [FORCE(palette), '전자쌍이 +인 원자에 끌리는 모습. 전하가 클수록 안쪽 선이 많고, 가까울수록 길어져요'],
    [PUSH(palette), '새로 다가온 전자쌍이 원래 있던 전자쌍을 밀어내는 모습. 밀린 전자쌍은 납작하게 눌리다가 결합에서 떨어져 나가요'],
  ];
  if (membrane?.left) rows.push([LEFT(palette), '이온이 막을 지나가면 떠난 쪽에 남는 반대 전하. 막 너머의 이온과 서로 끌어당겨요']);
  if (membrane?.wheel) rows.push([WHEEL(palette), 'ATP 합성 효소의 바퀴와 축(돌아가는 부분)']);
  if (heat) rows.push([HEAT(true, palette), '열이 나올 때: 하얗게 번쩍이고 물결이 퍼져요'], [HEAT(false, palette), '열을 흡수할 때: 푸른 물결이 모여들어요']);
  return rows;
}

/** The note under the rows. */
export const PAIRS_LAW = '색과 빛은 전자를 센 결과예요. −인 전자는 +에 끌리고, 전자끼리는 서로 밀어내요. 전자가 나가는 원자의 −는 그쪽으로 쏠려 함께 빠져나가고, 전자를 얻는 원자에는 전자가 온 쪽부터 −가 스며들어요. 새 전자쌍이 다가온 원자에서는 −가 반대쪽으로 몰려요. 실제로는 볼 수 없을 만큼 짧은 순간이지만, 눈으로 따라갈 수 있게 전자쌍 하나씩 차례로 보여 줘요. 그동안 나머지는 흐려져요. 번쩍임과 물결은 열이 클수록 뚜렷해요.';
/** The same where the heat is not shown. */
export const PAIRS_LAW_COLD = '색과 빛은 전자를 센 결과예요. −인 전자는 +에 끌리고, 전자끼리는 서로 밀어내요. 전자가 나가는 원자의 −는 그쪽으로 쏠려 함께 빠져나가고, 전자를 얻는 원자에는 전자가 온 쪽부터 −가 스며들어요. 새 전자쌍이 다가온 원자에서는 −가 반대쪽으로 몰려요. 실제로는 볼 수 없을 만큼 짧은 순간이지만, 눈으로 따라갈 수 있게 전자쌍 하나씩 차례로 보여 줘요. 그동안 나머지는 흐려져요.';
