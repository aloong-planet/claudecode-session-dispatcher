// What the task board's movements and the topology's are made of: the timing and the path of a flight, a run of animation
// frames, which the test build gives a hidden window from a timer (desktop/e2e/README.md), and whether the system asks for
// reduced motion.

/** The CSS timing function `cubic-bezier(x1, y1, x2, y2)`: the eased progress at progress `t`. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  const slope = (a: number, b: number, s: number) => 3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i += 1) {
      const error = at(x1, x2, s) - t;
      const d = slope(x1, x2, s);
      if (Math.abs(error) < 1e-7 || d === 0) break;
      s -= error / d;
    }
    // Bisection where Newton's steps left the curve's range.
    if (!(s >= 0 && s <= 1) || Math.abs(at(x1, x2, s) - t) > 1e-5) {
      let low = 0;
      let high = 1;
      s = t;
      for (let i = 0; i < 40; i += 1) {
        if (at(x1, x2, s) < t) low = s; else high = s;
        s = (low + high) / 2;
      }
    }
    return at(y1, y2, s);
  };
}

/** The timing of a flight. */
export const FLIGHT = { ms: 400, ease: cubicBezier(0.2, 0.7, 0.3, 1) };

export type Point = { x: number; y: number };

/** The point at `t` of the curve from `a` to `z`, which bows upward, or leftward for a vertical flight. */
export function along(a: Point, z: Point, t: number): Point {
  const dx = z.x - a.x;
  const dy = z.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  let nx = dy / length;
  let ny = -dx / length;
  if (Math.abs(ny) < 0.2 ? nx > 0 : ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const bow = Math.min(Math.max(length * 0.22, 24), 110);
  const cx = (a.x + z.x) / 2 + nx * bow;
  const cy = (a.y + z.y) / 2 + ny * bow;
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * z.x, y: u * u * a.y + 2 * u * t * cy + t * t * z.y };
}

/** A run of animation frames for `ms`, handing `frame` the eased progress; `done` settles when it ends or is cancelled. */
export function tween(ms: number, ease: (t: number) => number, frame: (progress: number) => void): { done: Promise<boolean>; cancel: () => void } {
  let id = 0;
  let finish: (ended: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => { finish = resolve; });
  let start: number | undefined;
  const step = (now: number) => {
    start ??= now;
    const t = Math.min(1, (now - start) / ms);
    frame(ease(t));
    if (t < 1) id = requestAnimationFrame(step);
    else finish(true);
  };
  frame(0);
  id = requestAnimationFrame(step);
  return { done, cancel: () => { cancelAnimationFrame(id); finish(false); } };
}

/**
 * Whether the system asks for reduced motion (session-workspace-task-board::US-005/AC-09, session-workspace-topology::US-003/AC-09);
 * asked at each change.
 */
export function motionReduced(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
