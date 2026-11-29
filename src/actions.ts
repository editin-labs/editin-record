// Do one step on the page. The plan pass does it fast. The record pass does
// it like a person: the cursor moves on a smooth curve, waits a little before
// a click, and types one key at a time. Both passes use this one file, so a
// step that works in the plan pass works the same way in the record pass.
import type { Page } from "playwright";
import { resolve as resolvePath } from "node:path";
import type { Point, Step, Target } from "./script.js";
import { resolveTarget } from "./targets.js";

export interface ActionEvent {
  kind: "click" | "hover" | "type" | "press" | "drag" | "upload" | "scroll" | "goto";
  t: number; // seconds, set by the caller's clock
  end?: number;
  x?: number;
  y?: number;
  to?: Point;
  box?: { x: number; y: number; w: number; h: number };
  caption?: string;
  zoom?: boolean;
}

export interface Actor {
  page: Page;
  human: boolean;
  // The folder that relative upload paths start from.
  baseDir: string;
  // Called with each event. The record pass adds the time.
  emit?: (e: Omit<ActionEvent, "t" | "end">, phase: "start" | "end") => void;
  mouse: Point;
  rand: () => number;
}

export function seeded(seed = 7): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

// Move the mouse to `to`. In human mode the path is a soft curve at about 60 events a second.
export async function moveTo(a: Actor, to: Point, opts: { durationMs?: number } = {}): Promise<void> {
  const from = a.mouse;
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  if (!a.human) {
    await a.page.mouse.move(to.x, to.y, { steps: Math.max(2, Math.round(dist / 40)) });
    a.mouse = { ...to };
    return;
  }
  if (dist < 1) return;
  const duration = opts.durationMs ?? Math.min(1100, Math.max(380, 300 + dist * 0.45));
  // One control point to the side of the straight line makes a gentle arc.
  const side = a.rand() < 0.5 ? -1 : 1;
  const bend = Math.min(80, dist * 0.08) * side;
  const nx = -(to.y - from.y) / dist;
  const ny = (to.x - from.x) / dist;
  const cx = (from.x + to.x) / 2 + nx * bend;
  const cy = (from.y + to.y) / 2 + ny * bend;
  const t0 = performance.now();
  for (;;) {
    const p = Math.min(1, (performance.now() - t0) / duration);
    const e = easeInOut(p);
    const x = (1 - e) * (1 - e) * from.x + 2 * (1 - e) * e * cx + e * e * to.x;
    const y = (1 - e) * (1 - e) * from.y + 2 * (1 - e) * e * cy + e * e * to.y;
    await a.page.mouse.move(x, y);
    if (p >= 1) break;
    await sleep(14);
  }
  a.mouse = { ...to };
}

async function find(a: Actor, t: Target) {
  return resolveTarget(a.page, t, { timeoutMs: a.human ? 20000 : 8000 });
}

async function pressAt(a: Actor, p: Point, double = false) {
  await moveTo(a, p);
  if (a.human) await sleep(140 + a.rand() * 80);
  await a.page.mouse.down();
  if (a.human) await sleep(70);
  await a.page.mouse.up();
  if (double) {
    await sleep(a.human ? 90 : 40);
    await a.page.mouse.down();
    await a.page.mouse.up();
  }
}

export async function perform(a: Actor, step: Step): Promise<void> {
  const page = a.page;
  const ev = (e: Omit<ActionEvent, "t" | "end">, phase: "start" | "end") => a.emit?.({ ...e, caption: step.caption, zoom: step.zoom }, phase);
  switch (step.action) {
    case "goto": {
      ev({ kind: "goto" }, "start");
      await page.goto(step.url, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
      ev({ kind: "goto" }, "end");
      return;
    }
    case "click": {
      const r = await find(a, step.target);
      ev({ kind: "click", x: r.point.x, y: r.point.y, box: r.box }, "start");
      await pressAt(a, r.point, step.double);
      ev({ kind: "click", x: r.point.x, y: r.point.y, box: r.box }, "end");
      return;
    }
    case "hover": {
      const r = await find(a, step.target);
      ev({ kind: "hover", x: r.point.x, y: r.point.y, box: r.box }, "start");
      await moveTo(a, r.point);
      ev({ kind: "hover", x: r.point.x, y: r.point.y, box: r.box }, "end");
      return;
    }
    case "type": {
      let at: Point = a.mouse;
      let box: ActionEvent["box"];
      if (step.target) {
        const r = await find(a, step.target);
        at = r.point;
        box = r.box;
        ev({ kind: "type", x: at.x, y: at.y, box }, "start");
        await pressAt(a, r.point);
      } else {
        ev({ kind: "type", x: at.x, y: at.y }, "start");
      }
      if (step.clear) {
        await page.keyboard.press("ControlOrMeta+a");
        if (a.human) await sleep(180);
        await page.keyboard.press("Backspace");
        if (a.human) await sleep(220);
      }
      if (a.human) {
        for (const ch of step.text) {
          await page.keyboard.type(ch);
          await sleep(45 + a.rand() * 55 + (ch === " " ? 40 : 0));
        }
      } else {
        await page.keyboard.type(step.text);
      }
      ev({ kind: "type", x: at.x, y: at.y, box }, "end");
      return;
    }
    case "press": {
      ev({ kind: "press", x: a.mouse.x, y: a.mouse.y }, "start");
      await page.keyboard.press(step.key);
      ev({ kind: "press", x: a.mouse.x, y: a.mouse.y }, "end");
      return;
    }
    case "drag": {
      const from = await find(a, step.from);
      await moveTo(a, from.point);
      if (a.human) await sleep(160);
      ev({ kind: "drag", x: from.point.x, y: from.point.y, to: step.to.point }, "start");
      await page.mouse.down();
      if (a.human) await sleep(120);
      // Find the drop target after the press. Some apps change the page when a drag starts.
      const to = await find(a, step.to);
      // A small first move starts the drag in apps that wait for a threshold.
      const nudge = { x: from.point.x + Math.sign(to.point.x - from.point.x || 1) * 6, y: from.point.y + Math.sign(to.point.y - from.point.y || 1) * 6 };
      await moveTo(a, nudge, { durationMs: a.human ? 120 : undefined });
      await moveTo(a, to.point, { durationMs: a.human ? Math.min(1500, Math.max(700, Math.hypot(to.point.x - from.point.x, to.point.y - from.point.y) * 0.9)) : undefined });
      if (a.human) await sleep(160);
      await page.mouse.up();
      ev({ kind: "drag", x: from.point.x, y: from.point.y, to: to.point }, "end");
      return;
    }
    case "upload": {
      const files = step.files.map((f) => resolvePath(a.baseDir, f));
      // The target can be the file input or the button that opens the file chooser.
      const hidden = await resolveTarget(page, step.target, { timeoutMs: 1500, allowHidden: true }).catch(() => null);
      const isInput = hidden?.locator
        ? await hidden.locator.evaluate((el) => el instanceof HTMLInputElement && el.type === "file").catch(() => false)
        : false;
      if (isInput && hidden?.locator) {
        ev({ kind: "upload", x: a.mouse.x, y: a.mouse.y }, "start");
        await hidden.locator.setInputFiles(files);
        ev({ kind: "upload", x: a.mouse.x, y: a.mouse.y }, "end");
        return;
      }
      const r = await find(a, step.target);
      ev({ kind: "upload", x: r.point.x, y: r.point.y, box: r.box }, "start");
      const chooser = page.waitForEvent("filechooser", { timeout: 10000 });
      await pressAt(a, r.point);
      await (await chooser).setFiles(files);
      ev({ kind: "upload", x: r.point.x, y: r.point.y, box: r.box }, "end");
      return;
    }
    case "scroll": {
      if (step.at) await moveTo(a, step.at);
      ev({ kind: "scroll", x: a.mouse.x, y: a.mouse.y }, "start");
      if (a.human) {
        const n = Math.max(6, Math.round(Math.hypot(step.dx, step.dy) / 40));
        for (let i = 0; i < n; i++) {
          await page.mouse.wheel(step.dx / n, step.dy / n);
          await sleep(16);
        }
      } else {
        await page.mouse.wheel(step.dx, step.dy);
      }
      ev({ kind: "scroll", x: a.mouse.x, y: a.mouse.y }, "end");
      return;
    }
    case "wait": {
      await sleep(step.ms);
      return;
    }
  }
}
