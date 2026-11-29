// The recording script: the list of steps that the record pass replays.
// The plan pass (Claude through MCP) writes it. A person can also edit it.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

export const Point = z.object({ x: z.number(), y: z.number() });
export type Point = z.infer<typeof Point>;

// A target tells the replay how to find an element again.
// The replay tries the strategies in this order: testId, role + name, label,
// placeholder, text, css. If none finds one visible element, it uses `point`.
export const Target = z.object({
  testId: z.string().optional(),
  role: z.string().optional(),
  name: z.string().optional(),
  label: z.string().optional(),
  placeholder: z.string().optional(),
  text: z.string().optional(),
  css: z.string().optional(),
  // The position of the element centre in viewport CSS pixels when the plan pass saw it.
  point: Point.optional(),
  // Where to press inside the element, as a fraction of its box. Default: the centre.
  offset: Point.optional(),
  // A short human name for logs, for example 'button "Add text"'.
  describe: z.string().optional(),
});
export type Target = z.infer<typeof Target>;

const Common = {
  // Text for an explainer caption or a note. The record pass copies it into events.json.
  caption: z.string().optional(),
  // Milliseconds to wait after the step. Default: 700 in the record pass.
  pauseAfter: z.number().optional(),
  // Set to false to keep the camera wide for this step.
  zoom: z.boolean().optional(),
  // Setup steps at the start of the script run before the recording starts,
  // for example to close a welcome pop-up. The video does not show them.
  setup: z.boolean().optional(),
};

export const Step = z.discriminatedUnion("action", [
  z.object({ action: z.literal("goto"), url: z.string(), ...Common }),
  z.object({ action: z.literal("click"), target: Target, double: z.boolean().optional(), ...Common }),
  z.object({ action: z.literal("hover"), target: Target, ...Common }),
  z.object({
    action: z.literal("type"),
    target: Target.optional(),
    text: z.string(),
    clear: z.boolean().optional(),
    ...Common,
  }),
  z.object({ action: z.literal("press"), key: z.string(), ...Common }),
  z.object({
    action: z.literal("drag"),
    from: Target,
    to: Target,
    ...Common,
  }),
  z.object({ action: z.literal("upload"), target: Target, files: z.array(z.string()), ...Common }),
  z.object({ action: z.literal("scroll"), dx: z.number().default(0), dy: z.number(), at: Point.optional(), ...Common }),
  z.object({ action: z.literal("wait"), ms: z.number(), ...Common }),
]);
export type Step = z.infer<typeof Step>;

export const Script = z.object({
  version: z.literal(1).default(1),
  title: z.string().default("Untitled recording"),
  url: z.string(),
  viewport: z.object({ width: z.number(), height: z.number() }).default({ width: 1920, height: 1080 }),
  // A Playwright storage state file (cookies and local storage) for a signed-in session.
  auth: z.string().optional(),
  steps: z.array(Step).default([]),
});
export type Script = z.infer<typeof Script>;

export async function loadScript(path: string): Promise<Script> {
  const raw = JSON.parse(await readFile(path, "utf8"));
  return Script.parse(raw);
}

export async function saveScript(path: string, script: Script): Promise<void> {
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(path, JSON.stringify(script, null, 2) + "\n");
}

export function describeStep(step: Step): string {
  switch (step.action) {
    case "goto": return `goto ${step.url}`;
    case "click": return `${step.double ? "double-click" : "click"} ${step.target.describe ?? ""}`.trim();
    case "hover": return `hover ${step.target.describe ?? ""}`.trim();
    case "type": return `type "${step.text}"${step.target ? ` into ${step.target.describe ?? "target"}` : ""}`;
    case "press": return `press ${step.key}`;
    case "drag": return `drag ${step.from.describe ?? "point"} to ${step.to.describe ?? "point"}`;
    case "upload": return `upload ${step.files.join(", ")} with ${step.target.describe ?? "target"}`;
    case "scroll": return `scroll ${step.dx},${step.dy}`;
    case "wait": return `wait ${step.ms} ms`;
  }
}
