import { LEG, SEAT, WIRE, flapAt, legOf, relayBox, seatAt, wallOf, wireOf, type Relay } from '../engine/relay';
import { BULGE, GROOVES, IN, NOTCH, OUT, WHEEL, bulgeAt, pressOf, seenAt } from '../engine/enzyme';

/**
 * The proteins of a membrane. Stone and ink only: on the stage colour is charge. What moves is darker
 * than what stands still.
 */
const f = (v: number) => v.toFixed(1);
const rect = (cls: string, x: number, y: number, w: number, h: number, rx: number, style = '') =>
  `<rect class="${cls}" x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${f(rx)}"${style ? ` style="${style}"` : ''}/>`;
/** A charge that belongs to the protein: − in the grooves of the wheel, + in the pocket. */
const fixed = (sign: '−' | '+', x: number, y: number, wide = 1) =>
  `<g class="held ${sign === '+' ? 'pos' : 'neg'}" transform="translate(${f(x)} ${f(y)}) scale(${wide.toFixed(2)} 1)"><circle r="7"/><path d="M-3.4 0H3.4${sign === '+' ? 'M0 -3.4V3.4' : ''}"/></g>`;

/** ATP synthase, its wheel turned by `turn` degrees (src/engine/enzyme.ts). */
export function synthase(name: string, x: number, m: { y0: number; y1: number }, turn: number): string {
  const p = pressOf(x, m);
  const out: string[] = [];
  const mid = (m.y0 + m.y1) / 2;
  const round = `url(#round-${name})`;
  out.push(`<defs><linearGradient id="round-${name}"><stop offset="0" class="turn-0"/><stop offset="0.42" class="turn-1"/><stop offset="1" class="turn-2"/></linearGradient></defs>`);
  // The head: a frame that is open below.
  const { x: hx, y: hy, w: hw, h: hh } = p.box;
  const [l, r, b] = [x - 62, p.wall, hy + hh];
  out.push(
    `<path class="protein frame" d="M${f(hx)} ${f(hy + 22)}Q${f(hx)} ${f(hy)} ${f(hx + 22)} ${f(hy)}H${f(hx + hw - 22)}Q${f(hx + hw)} ${f(hy)} ${f(hx + hw)} ${f(hy + 22)}V${f(b - 8)}Q${f(hx + hw)} ${f(b)} ${f(hx + hw - 8)} ${f(b)}H${f(r + 8)}Q${f(r)} ${f(b)} ${f(r)} ${f(b - 8)}V${f(p.ceiling + 14)}Q${f(r)} ${f(p.ceiling)} ${f(r - 14)} ${f(p.ceiling)}H${f(l + 14)}Q${f(l)} ${f(p.ceiling)} ${f(l)} ${f(p.ceiling + 14)}V${f(b - 24)}H${f(x + 26)}V${f(b)}H${f(hx + 8)}Q${f(hx)} ${f(b)} ${f(hx)} ${f(b - 8)}Z"/>`,
  );
  for (const at of [57, 151, 230]) out.push(fixed('+', p.face + at, p.ceiling - 11));
  // The axle, bent where it passes the pocket.
  const mark = (r0: number, from: number, y0: number, y1: number, cx = x) => {
    const s = seenAt(from + turn, r0);
    return s.wide > 0.05 ? `<path class="turnmark" d="M${f(cx + s.x)} ${f(y0)}V${f(y1)}" opacity="${s.wide.toFixed(2)}"/>` : '';
  };
  out.push(rect('protein turning', x - 9, m.y1 - 4, 18, b - m.y1 - 6, 4, `fill:${round}`), mark(9, 60, m.y1 + 12, p.y - 36), mark(9, 60, p.y + 36, b - 14));
  const cx = x + bulgeAt(turn);
  out.push(rect('protein turning', cx - BULGE, p.y - 34, 2 * BULGE, 68, 11, `fill:${round}`));
  for (let i = 0; i < 4; i++) out.push(mark(BULGE, i * 90 + 60, p.y - 27, p.y + 27, cx));
  // The wheel.
  out.push(rect('protein turning', x - WHEEL, m.y0 - 2, 2 * WHEEL, m.y1 - m.y0 + 4, 7, `fill:${round}`));
  for (let i = 0; i < GROOVES; i++) {
    const s = seenAt(IN + i * NOTCH + turn);
    if (s.wide < 0.12) continue;
    out.push(rect('groove', x + s.x - 13 * s.wide, m.y0 - 2, 26 * s.wide, m.y1 - m.y0 + 4, 5 * s.wide), fixed('−', x + s.x, mid, s.wide));
  }
  // The two plates, each with its one opening.
  for (const [at, y] of [[IN, m.y0 - 14], [OUT, m.y1 - 4]] as const) {
    const gap = x + seenAt(at).x;
    out.push(rect('protein plate', x - WHEEL - 13, y, gap - 15 - (x - WHEEL - 13), 18, 6), rect('protein plate', gap + 15, y, x + WHEEL + 13 - gap - 15, 18, 6));
  }
  return out.join('');
}

/** A channel: two halves with a pore between them. */
export function channel(x: number, m: { y0: number; y1: number }): string {
  const [y, h] = [m.y0 - 22, m.y1 - m.y0 + 44];
  return rect('protein plate', x - 36, y, 26, h, 11) + rect('protein plate', x + 10, y, 26, h, 11);
}

/** A pump: a body with a way through it. */
export function pumpBody(x: number, m: { y0: number; y1: number }): string {
  const [y, h] = [m.y0 - 24, m.y1 - m.y0 + 48];
  return rect('protein plate', x - 50, y, 100, h, 20) + rect('groove way', x - 35, y + 6, 70, h - 12, 14);
}

/** A closed outline through these points, its corners rounded. */
function outline(pts: [number, number][], r: number): string {
  const all = pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5; });
  let d = '';
  all.forEach((p, i) => {
    const [a, b] = [all[(i + all.length - 1) % all.length], all[(i + 1) % all.length]];
    const to = (q: [number, number]) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]), k = Math.min(r, l / 2) / l; return `${f(p[0] + (q[0] - p[0]) * k)} ${f(p[1] + (q[1] - p[1]) * k)}`; };
    d += `${i ? 'L' : 'M'}${to(a)}Q${f(p[0])} ${f(p[1])} ${to(b)}`;
  });
  return `${d}Z`;
}

/**
 * An electron transport chain (src/engine/relay.ts): a wide way up through the membrane with a flap at its top, and
 * from there a wire down again and along an arm to the O atoms. `open`: how far the flap stands open.
 */
export function relayBody(x: number, r: Relay, m: { y0: number; y1: number }, open: number): string {
  const b = relayBox(x, r.side, m, r.seats.length), [l, w, s] = [legOf(x, r.side), wireOf(x, r.side), r.side];
  const [far, near] = s > 0 ? [b.x0, b.x1] : [b.x1, b.x0];
  const line = m.y1 + 34, foot = b.under + 1.5, wall = wallOf(x, s, m);
  const wires = r.seats.map((_, i) => {
    const at = seatAt(x, s, m, i).x;
    return i === 0 ? `M${f(w)} ${f(b.top - 1.5)}V${f(foot)}` : `M${f(at - s * SEAT)} ${f(line)}H${f(at - s * 9)}Q${f(at)} ${f(line)} ${f(at)} ${f(line + 9)}V${f(foot)}`;
  });
  const y = flapAt(m), a = rad(8 + 74 * open), long = LEG - 1.5;
  const leaf = (side: 1 | -1) => `M${f(l - side * LEG)} ${f(y)}l${f(side * long * Math.cos(a))} ${f(-long * Math.sin(a))}`;
  return `<path class="protein plate" d="${outline([[far, b.top], [near, b.top], [near, b.low], [b.end, b.low], [b.end, b.under], [wall.far, b.under], [wall.far, wall.y], [wall.near, wall.y], [wall.near, b.low], [far, b.low]], 13)}"/>` +
    `<path class="relay way" d="M${f(l)} ${f(b.top - 1.5)}V${f(b.low + 1.5)}" stroke-width="${2 * LEG}"/>` +
    wires.map((d) => `<path class="relay way" d="${d}" stroke-width="${WIRE}"/>`).join('') +
    `<path class="relay flap" d="${leaf(1)}${leaf(-1)}"/>`;
}
const rad = (d: number) => (d * Math.PI) / 180;

/** What was left behind at the membrane when a charged particle went through: a −, or a + if that was a −. */
export const leftBehind = (p: { x: number; y: number }, op: number, plus = false): string =>
  op < 0.02 ? '' : `<g class="left${plus ? ' pos' : ''}" transform="translate(${f(p.x)} ${f(p.y)})" opacity="${op.toFixed(2)}"><circle r="10"/><path d="M-5 0H5${plus ? 'M0 -5V5' : ''}"/></g>`;

/**
 * A pair of electrons on its way to an O (relay.ts), side by side as they will be there, in a pouch that goes along with
 * them. `dock`: how near it is to its place; `rest`: how far it is a pair like any other again. (The electrons are written
 * where they are in the picture, with the name of their pair, so that it can be measured how they go: tools/pairs.cjs.)
 */
export const pairOnWay = (name: string, p: { x: number; y: number }, go: number, op: number, dock: number, rest: number): { pouch: string; dots: string } => {
  if (op < 0.02 || rest > 0.98) return { pouch: '', dots: '' };
  const [a, b, big] = [-3.2 * (1 - dock), 3.2 + 4.3 * dock, 1.24 - 0.24 * rest];
  const d = `M${f(a)} 0H${f(b)}`;
  const seen = `opacity="${(op * (1 - rest)).toFixed(2)}"`;
  const dot = (side: 1 | -1) => `<circle class="pe hot" data-p="${name}" cx="${f(p.x - Math.sin(go) * 3.3 * big * side)}" cy="${f(p.y + Math.cos(go) * 3.3 * big * side)}" r="${f(2.5 * big)}" ${seen}/>`;
  return {
    pouch: `<g class="carrier" transform="translate(${f(p.x)} ${f(p.y)}) rotate(${f((go * 180) / Math.PI)})" ${seen}><path class="pedge hot" d="${d}" stroke-width="16.4"/><path class="pouch hot" d="${d}" stroke-width="13.8"/></g>`,
    dots: dot(-1) + dot(1),
  };
};

/** Two electrons on their way through a pump. */
export const electronPair = (p: { x: number; y: number }, op: number): string =>
  op < 0.02 ? '' : `<g class="carrier" transform="translate(${f(p.x)} ${f(p.y)})" opacity="${op.toFixed(2)}"><path class="pedge hot" d="M-6 0H6" stroke-width="16.6"/><path class="pouch hot" d="M-6 0H6" stroke-width="14"/><circle class="pe hot" cx="-5" r="3"/><circle class="pe hot" cx="5" r="3"/></g>`;
