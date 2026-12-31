// How the workers move in a project's topology (session-workspace-topology::US-003): what a change is to each of them, and the movements
// that show it. No movement changes the layout. A node slides, pops up, swells or lifts by its own `translate`, `scale` and
// `opacity`; a worker that flies or fades out is a copy of its node in a layer over the lanes.

import { along, cubicBezier, FLIGHT, tween, type Point } from "./motion.ts";

/** What is known of a worker that the topology lists. */
export interface Standing {
  /** The number of the task it holds, null without one, and undefined where the last read of its board does not say. */
  holds: number | null | undefined;
  /** The tmux session it runs in, null while it runs in none. */
  runsIn: string | null;
}

/** The workers that the topology lists, by the key that each one's nodes have as `data-worker`. */
export type Standings = ReadonlyMap<string, Standing>;

export type Change = "goes" | "comes" | "restarts" | "takes" | "returns" | "stays";

/** What a change is to a worker of which `was` is known before it and `now` after it, undefined where it is not listed. */
export function changeOf(was: Standing | undefined, now: Standing | undefined): Change {
  if (!now) return "goes";
  if (!was) return "comes";
  if (was.runsIn !== null && now.runsIn !== null && was.runsIn !== now.runsIn) return "restarts";
  // What it held is not known before the first read of its board, nor after one that failed.
  if (was.holds === undefined || now.holds === undefined || was.holds === now.holds) return "stays";
  return now.holds === null ? "returns" : "takes";
}

/** The easing of every movement but a flight. */
const ease = cubicBezier(0.3, 0.7, 0.2, 1);
const SLIDE = { ms: 220 };
const FADE = { ms: 220, scale: 0.85 };
const POP = { afterMs: 120, ms: 260, scale: 0.68 };
const LIFT = { ms: 450, scale: 1.035 };
const SWELL = { ms: 260, scale: 1.08 };

/** How much of its greatest size a node that lifts or swells has at `t`: it grows, and goes back. */
const bump = (t: number): number => (t < 0.4 ? ease(t / 0.4) : 1 - ease((t - 0.4) / 0.6));

/** The scale at `amount` of the way from 1 to `scale`. */
const scaled = (scale: number, amount: number): string => String(1 + (scale - 1) * amount);

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
/** Whether two places are the same to the eye. */
const near = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= 1;

/** A worker's node. Its place is the left end and the middle of its box, in the window, as if nothing changed its size. */
interface WorkerNode {
  element: HTMLElement;
  /** Where it is seen. */
  seen: Point;
  /** Where it has its place, to which it may still be sliding. */
  stands: Point;
}

/** The nodes of a worker: the one in 工位 and, while it holds a task, the one on the task's node. */
interface WorkerNodes {
  pool?: WorkerNode;
  task?: WorkerNode;
}

/** What is seen of the workers right before a change is drawn. */
export interface Seen {
  changes: ReadonlyMap<string, Change>;
  nodes: ReadonlyMap<string, WorkerNodes>;
  /** The layer's corner, in the window. */
  corner: Point;
  /** Copies of the nodes that fade out, and where these were. */
  leaving: readonly { copy: HTMLElement; at: Point }[];
}

interface Flight {
  /** The node it flies to. */
  to: keyof WorkerNodes;
  copy: HTMLElement;
  /** Where the copy is, in the layer. */
  at: Point;
  /** Takes the copy away before it lands. */
  end: () => void;
}

/** The movements under way in one topology. */
export class WorkerMoves {
  private readonly layer: HTMLElement;
  /** By worker. */
  private readonly flights = new Map<string, Flight>();
  /** By node, each with how far it still is from its place. */
  private readonly slides = new Map<HTMLElement, { by: Point; end: () => void }>();
  /** What pops up, swells, lifts or fades out, by element. */
  private readonly sizings = new Map<HTMLElement, { end: () => void }>();

  /** `layer` lies over the lanes, in the element that holds them, and has nothing in it but the copies. */
  constructor(layer: HTMLElement) {
    this.layer = layer;
  }

  /** Right before the change from `was` to `now` is drawn; `after` takes what this gives once it is. */
  before(was: Standings, now: Standings): Seen {
    const nodes = this.nodes();
    const changes = new Map([...was.keys(), ...now.keys()].map((key) => [key, changeOf(was.get(key), now.get(key))]));
    // Copied now, as the change takes the node away or, with a worker that was started again, writes the new session into it.
    const leaving = [...changes].flatMap(([key, change]) => {
      if (change !== "goes" && change !== "restarts") return [];
      const { pool, task } = nodes.get(key) ?? {};
      // A worker that flies onto a task is not seen on the task's node yet.
      return [pool, this.flights.has(key) ? undefined : task].flatMap((node) => (node ? [{ copy: copyOf(node.element), at: node.seen }] : []));
    });
    return { changes, nodes, corner: this.corner(), leaving };
  }

  /** Shows the change that `seen` was taken for, which is drawn now (session-workspace-topology::US-003/AC-02 to AC-06, AC-08). */
  after(seen: Seen): void {
    const nodes = this.nodes();
    const corner = this.corner();
    // How far the change moved the layer in the window, as it does where the lanes are scrolled to their end and get shorter.
    const moved = minus(corner, seen.corner);
    for (const { copy, at } of seen.leaving) this.fadeOut(copy, minus(at, corner));

    for (const [key, change] of seen.changes) {
      const was = seen.nodes.get(key) ?? {};
      const now = nodes.get(key) ?? {};
      const flight = this.flights.get(key);
      const inAir = flight && minus(flight.at, moved);

      if (change === "goes" || change === "restarts") {
        flight?.end();
        if (flight && inAir) this.fadeOut(flight.copy, inAir);
        for (const node of [now.pool, now.task]) if (node) this.popUp(node.element);
        continue;
      }
      if (change === "comes") {
        if (now.pool) this.popUp(now.pool.element);
        if (now.pool && now.task) this.fly(key, "task", now.task.element, minus(now.pool.seen, corner));
        continue;
      }

      this.slide(was.pool, now.pool);
      const to = change === "takes" ? "task" : change === "returns" ? "pool" : flight?.to;
      if (!to) {
        this.slide(was.task, now.task);
        continue;
      }
      const [aim, target] = [was[to], now[to]];
      // A flight whose end stays where it is goes on: one that starts anew bows again, however near its end it is.
      if (change === "stays" && target && target.element === aim?.element && near(minus(target.stands, aim.stands), moved)) continue;
      const stood = was.task ?? was.pool;
      const from = inAir ?? (stood && minus(stood.seen, corner));
      flight?.end();
      if (target && from) this.fly(key, to, target.element, from);
    }
  }

  /** Ends every movement: each worker is where it stands. */
  stop(): void {
    for (const moves of [this.flights, this.slides, this.sizings]) for (const { end } of moves.values()) end();
  }

  private corner(): Point {
    const { left, top } = this.layer.getBoundingClientRect();
    return { x: left, y: top };
  }

  private nodes(): Map<string, WorkerNodes> {
    const nodes = new Map<string, WorkerNodes>();
    for (const element of this.layer.parentElement!.querySelectorAll<HTMLElement>("[data-worker]")) {
      const key = element.dataset.worker!;
      const seen = placeOf(element);
      const slide = this.slides.get(element);
      const node = { element, seen, stands: slide ? minus(seen, slide.by) : seen };
      nodes.set(key, { ...nodes.get(key), [taskOf(element) ? "task" : "pool"]: node });
    }
    return nodes;
  }

  /**
   * Flies the worker `key` from `from`, a place in the layer, to its node `target`, where its copy is when it lands. On a task the node is
   * seen only then, and the task lifts; in 工位 the node swells.
   */
  private fly(key: string, to: Flight["to"], target: HTMLElement, from: Point): void {
    const copy = copyOf(target);
    this.layer.append(copy);
    if (to === "task") target.style.visibility = "hidden";
    const flight: Flight = {
      to,
      copy,
      at: from,
      end: () => {
        run.cancel();
        copy.remove();
        target.style.visibility = "";
        this.flights.delete(key);
      },
    };
    this.flights.set(key, flight);
    const run = tween(FLIGHT.ms, FLIGHT.ease, (progress) => {
      // The node's place can change on the way: the lane's tasks are scrolled, or the node slides itself.
      flight.at = along(from, minus(placeOf(target), this.corner()), progress);
      put(copy, flight.at);
    });
    void run.done.then((landed) => {
      if (!landed) return;
      flight.end();
      const task = taskOf(target);
      if (task) this.size(task, LIFT.ms, (t) => ({ scale: scaled(LIFT.scale, bump(t)), "z-index": "1", "--lifted": String(bump(t)) }));
      else this.size(target, SWELL.ms, (t) => ({ scale: scaled(SWELL.scale, bump(t)) }));
    });
  }

  /** Lets a worker's node slide from where it was seen before the change, unless it is at its place or slides there already. */
  private slide(was: WorkerNode | undefined, now: WorkerNode | undefined): void {
    if (!was || !now || (was.element === now.element && near(was.stands, now.stands))) return;
    const { element } = now;
    this.slides.get(element)?.end();
    const from = minus(was.seen, now.stands);
    if (near(from, { x: 0, y: 0 })) return;
    const by = { ...from };
    const end = animate(
      element,
      SLIDE.ms,
      (t) => {
        by.x = from.x * (1 - ease(t));
        by.y = from.y * (1 - ease(t));
        // The node of a task that lifts scales the way of the worker's node on it, too.
        const lifted = Number(taskOf(element)?.style.scale || 1);
        return { translate: `${by.x / lifted}px ${by.y / lifted}px`, "z-index": "1" };
      },
      () => this.slides.delete(element),
    );
    this.slides.set(element, { by, end });
  }

  private popUp(element: HTMLElement): void {
    this.slides.get(element)?.end();
    this.size(element, POP.afterMs + POP.ms, (t) => {
      const shown = ease((t * (POP.afterMs + POP.ms) - POP.afterMs) / POP.ms);
      return { scale: scaled(POP.scale, 1 - shown), opacity: String(shown) };
    });
  }

  /** Fades out `copy`, a copy of a worker's node, at `at` in the layer. */
  private fadeOut(copy: HTMLElement, at: Point): void {
    this.layer.append(copy);
    put(copy, at);
    this.size(copy, FADE.ms, (t) => ({ scale: scaled(FADE.scale, ease(t)), opacity: String(1 - ease(t)) }), () => copy.remove());
  }

  /** Sizes `element` for `ms` by the styles that `at` gives, in place of what sizes it now. */
  private size(element: HTMLElement, ms: number, at: (t: number) => Styles, ended?: () => void): void {
    this.sizings.get(element)?.end();
    const end = animate(element, ms, at, () => {
      this.sizings.delete(element);
      ended?.();
    });
    this.sizings.set(element, { end });
  }
}

/** Values of CSS properties by their names. */
type Styles = Record<string, string>;

/**
 * Gives `element` for `ms` the styles that `at` gives for each moment, from 0 to 1, and then takes them away again and calls `ended`, as
 * the function it returns does before that time.
 */
function animate(element: HTMLElement, ms: number, at: (t: number) => Styles, ended: () => void): () => void {
  let names: string[] = [];
  const run = tween(ms, (t) => t, (t) => {
    const styles = at(t);
    names = Object.keys(styles);
    for (const name of names) element.style.setProperty(name, styles[name]!);
  });
  const end = () => {
    run.cancel();
    for (const name of names) element.style.removeProperty(name);
    ended();
  };
  void run.done.then((over) => {
    if (over) end();
  });
  return end;
}

/** The node of the task that `element`, a worker's node, stands on; null in 工位. */
const taskOf = (element: HTMLElement): HTMLElement | null => element.closest<HTMLElement>(".swtopo-task");

function placeOf(node: HTMLElement): Point {
  const box = node.getBoundingClientRect();
  // Its own width, whatever scales it: it does so about the middle.
  const width = parseFloat(getComputedStyle(node).width);
  return { x: (box.left + box.right - width) / 2, y: (box.top + box.bottom) / 2 };
}

/** Puts `copy` at `at` in the layer. */
function put(copy: HTMLElement, at: Point): void {
  copy.style.translate = `${at.x}px calc(${at.y}px - 50%)`;
}

/** A copy of a worker's node for the layer, where it has the size it has where it stands, and is nobody's node. */
function copyOf(node: HTMLElement): HTMLElement {
  const copy = node.cloneNode(true) as HTMLElement;
  for (const name of ["style", "title", "data-worker", "aria-current"]) copy.removeAttribute(name);
  const styles = getComputedStyle(node);
  for (const name of ["width", "height", "padding", "font-size", "line-height"]) copy.style.setProperty(name, styles.getPropertyValue(name));
  return copy;
}
