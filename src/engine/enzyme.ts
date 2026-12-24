/**
 * ATP synthase as the machine it is (docs/plan/depiction.md 2.16). Everything about it follows from one
 * number, how far its wheel has turned: where the grooves of the wheel are, where the bulge of the bent
 * axle is, and how far the pocket is closed.
 *
 * The wheel lies in the membrane and has nine grooves, each with a − in it. The plate over the wheel is
 * open above one groove and the plate under it below the next one, so that nothing falls straight
 * through: an H+ gets from one opening to the other only by turning the wheel one notch. Three notches
 * are a third of a turn. That brings the bulge of the axle round to the pocket, where it presses what
 * lies there together; the next third takes it away again.
 *
 * (Real ones: 8 to 17 grooves, an H+ rides nearly all the way round, and three pockets take turns.
 * One of the three is shown.)
 */
export const GROOVES = 9;
/** One notch, in degrees. */
export const NOTCH = 360 / GROOVES;
export const WHEEL = 78;
const CRANK = 24;
/** Half the width of the bulge. */
export const BULGE = 33;
const rad = (d: number) => (d * Math.PI) / 180;

/** Where a groove stands that is `at` degrees round from the front, seen from the side; and how much of its width is seen. */
export const seenAt = (at: number, r = WHEEL): { x: number; wide: number } => ({ x: r * Math.sin(rad(at)), wide: Math.cos(rad(at)) });
/** The groove under the opening of the upper plate, and the one over the opening of the lower. */
export const IN = -NOTCH / 2;
export const OUT = NOTCH / 2;
/** How far the bulge stands out toward the pocket. */
export const bulgeAt = (turn: number): number => CRANK * Math.cos(rad(turn - 120));
/** How far the pocket is closed: 0 at rest, 1 pressed shut. */
export const shut = (turn: number): number => (bulgeAt(turn) - bulgeAt(0)) / (bulgeAt(120) - bulgeAt(0));
/** By how much what lies against the bulge is moved from pocket at rest to pocket shut. */
export const STROKE = bulgeAt(120) - bulgeAt(0);

/** The room in the pocket when it is shut: an ADP and a phosphate end to end. */
const LENGTH = 308;

export interface Press {
  /** The line along which the two lie. */
  y: number;
  /** The face of the bulge when the pocket is shut, and the wall it presses against. */
  face: number;
  wall: number;
  ceiling: number;
  floor: number;
  /** The whole head: nothing else that is dissolved goes here. */
  box: { x: number; y: number; w: number; h: number };
}

export function pressOf(x: number, m: { y1: number }): Press {
  const top = m.y1 + 46;
  const ceiling = top + 24;
  const face = x + CRANK + BULGE;
  const wall = face + LENGTH;
  return { y: ceiling + 74, face, wall, ceiling, floor: ceiling + 152, box: { x: x - 92, y: top, w: wall + 30 - (x - 92), h: 176 } };
}

/** How long a notch takes (s): it starts heavily, gathers way, and is stopped by the next groove. */
export const NOTCH_SECS = 0.55;
/** How far the wheel has turned at the time `t` of a step that lasts `secs`. */
export function turnAt(turns: { from: number; at: number[] }, t: number, secs: number): number {
  return turns.at.reduce((sum, t0) => {
    const u = Math.max(0, ((t - t0) * secs) / NOTCH_SECS);
    if (u <= 1) return sum + NOTCH * u * u * (3 - 2 * u) * (0.35 + 0.65 * u);
    const y = u - 1;
    return sum + NOTCH * (1 + 0.05 * Math.exp(-5 * y) * Math.sin(11 * y));
  }, turns.from);
}
