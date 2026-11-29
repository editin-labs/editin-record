// The record pass: replay a script cleanly and record it.
// Output: raw.mp4 (2x, 60 fps, with the drawn cursor) and events.json (what
// happened where and when). render.ts uses events.json to add the zooms.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Capture } from "./capture.js";
import { cursorInitScript } from "./cursor.js";
import { perform, seeded, type ActionEvent, type Actor } from "./actions.js";
import { describeStep, type Script } from "./script.js";

export interface RecordOptions {
  outDir: string;
  scriptPath: string; // for relative upload and auth paths
  scale?: number; // device pixel ratio. Default 1.5 (about 52 fps). 2 is sharper but about 30 fps.
  headed?: boolean;
  keepFrames?: boolean;
  log?: (msg: string) => void;
}

export interface EventsFile {
  version: 1;
  title: string;
  video: string;
  viewport: { width: number; height: number };
  scale: number;
  fps: number;
  duration: number;
  events: ActionEvent[];
}

export async function recordScript(script: Script, opts: RecordOptions): Promise<{ video: string; events: string; data: EventsFile }> {
  const log = opts.log ?? (() => {});
  const scale = opts.scale ?? 1.5;
  const outDir = resolve(opts.outDir);
  const baseDir = dirname(resolve(opts.scriptPath));
  await mkdir(outDir, { recursive: true });
  const { width, height } = script.viewport;

  // The screencast sends frames at CSS size unless the browser itself has this scale.
  const browser = await chromium.launch({ headless: !opts.headed, args: [`--force-device-scale-factor=${scale}`] });
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
      // Some sites (for example GOV.UK) have a Content Security Policy that blocks the style of the drawn cursor.
      bypassCSP: true,
      storageState: script.auth ? resolve(baseDir, script.auth) : undefined,
    });
    await context.addInitScript(cursorInitScript());
    const page = await context.newPage();

    // Load the first page before the recording starts, so the video starts on a ready page.
    log(`Open ${script.url}`);
    await page.goto(script.url, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
    const startMouse = { x: width * 0.62, y: height * 0.58 };
    await page.mouse.move(startMouse.x, startMouse.y);

    const capture = new Capture(page, join(outDir, ".frames"), { width: Math.round(width * scale), height: Math.round(height * scale) });
    const events: ActionEvent[] = [];
    let open: ActionEvent | undefined;
    const actor: Actor = {
      page,
      human: true,
      baseDir,
      mouse: startMouse,
      rand: seeded(11),
      emit: (e, phase) => {
        if (phase === "start") {
          open = { ...e, t: capture.now() };
          events.push(open);
        } else if (open) {
          open.end = capture.now();
          if (e.to) open.to = e.to;
          open = undefined;
        }
      },
    };

    const all = script.steps.filter((s, i) => !(i === 0 && s.action === "goto" && s.url === script.url));
    let lead = 0;
    while (lead < all.length && all[lead]!.setup) lead++;
    if (lead > 0) {
      const fast: Actor = { ...actor, human: false, emit: undefined };
      for (const step of all.slice(0, lead)) {
        log(`Setup: ${describeStep(step)}`);
        await perform(fast, step);
        await page.waitForTimeout(400);
      }
      actor.mouse = fast.mouse;
      await page.mouse.move(startMouse.x, startMouse.y);
      actor.mouse = startMouse;
      await page.waitForTimeout(600);
    }
    const steps = all.slice(lead);

    await capture.start();
    await page.waitForTimeout(1000);
    for (const [i, step] of steps.entries()) {
      log(`Step ${i + 1}/${steps.length}: ${describeStep(step)}`);
      await perform(actor, step);
      await page.waitForTimeout(step.pauseAfter ?? (step.action === "wait" ? 0 : 700));
    }
    await page.waitForTimeout(1500);
    await capture.stop();

    const video = join(outDir, "raw.mp4");
    log("Encode raw.mp4");
    const { duration } = await capture.encode(video);
    if (!opts.keepFrames) await capture.cleanup();

    const data: EventsFile = {
      version: 1,
      title: script.title,
      video: "raw.mp4",
      viewport: { width, height },
      scale,
      fps: 60,
      duration,
      events: events.map((e) => ({ ...e, t: round(e.t), end: e.end === undefined ? undefined : round(e.end) })),
    };
    const eventsPath = join(outDir, "events.json");
    await writeFile(eventsPath, JSON.stringify(data, null, 2) + "\n");
    return { video, events: eventsPath, data };
  } finally {
    await browser.close();
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;
