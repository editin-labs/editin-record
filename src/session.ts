// The plan pass. Claude controls a live browser one action at a time. Each
// action that works becomes a step in the script. Nothing is recorded here.
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { dirname, resolve } from "node:path";
import { perform, seeded, type Actor } from "./actions.js";
import { saveScript, describeStep, type Script, type Step, type Target } from "./script.js";
import { formatSnapshot, snapshot, targetFromPoint, targetFromRef, type SnapshotItem } from "./targets.js";

export interface SessionOptions {
  url: string;
  title?: string;
  scriptPath: string;
  viewport?: { width: number; height: number };
  auth?: string;
  headed?: boolean;
}

export type Pick = { ref?: string; x?: number; y?: number };

export class Session {
  private browser!: Browser;
  private context!: BrowserContext;
  page!: Page;
  script: Script;
  private items: SnapshotItem[] = [];
  private actor!: Actor;

  private constructor(private opts: SessionOptions) {
    this.script = {
      version: 1,
      title: opts.title ?? "Untitled recording",
      url: opts.url,
      viewport: opts.viewport ?? { width: 1920, height: 1080 },
      auth: opts.auth,
      steps: [],
    };
  }

  static async start(opts: SessionOptions): Promise<Session> {
    const s = new Session(opts);
    const { width, height } = s.script.viewport;
    s.browser = await chromium.launch({ headless: !opts.headed });
    s.context = await s.browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      storageState: opts.auth ? resolve(dirname(resolve(opts.scriptPath)), opts.auth) : undefined,
    });
    s.page = await s.context.newPage();
    s.actor = { page: s.page, human: false, baseDir: dirname(resolve(opts.scriptPath)), mouse: { x: width / 2, y: height / 2 }, rand: seeded(3) };
    await s.page.goto(opts.url, { waitUntil: "domcontentloaded" });
    await s.page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    await s.save();
    return s;
  }

  async save(): Promise<void> {
    await saveScript(this.opts.scriptPath, this.script);
  }

  async snapshotText(): Promise<string> {
    // An action can start a page load (for example Enter in a search box). Wait for it and try again.
    for (let i = 0; ; i++) {
      try {
        await this.page.waitForLoadState("domcontentloaded");
        this.items = await snapshot(this.page);
        break;
      } catch (e) {
        if (i >= 4 || !/context was destroyed|navigat/i.test(String(e))) throw e;
        await this.page.waitForTimeout(400);
      }
    }
    return formatSnapshot(this.items, this.page.url(), await this.page.title());
  }

  async screenshot(): Promise<Buffer> {
    return this.page.screenshot({ type: "jpeg", quality: 70 });
  }

  async target(p: Pick, what = "target"): Promise<Target> {
    if (p.ref) return targetFromRef(this.page, p.ref, this.items);
    if (p.x !== undefined && p.y !== undefined) return targetFromPoint({ x: p.x, y: p.y });
    throw new Error(`Give a ref or x and y for the ${what}.`);
  }

  // Do the step now. If it works, add it to the script and save the file.
  async run(step: Step): Promise<string> {
    await perform(this.actor, step);
    await this.page.waitForTimeout(400);
    await this.page.waitForLoadState("domcontentloaded").catch(() => {});
    await this.page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    this.script.steps.push(step);
    await this.save();
    return `Step ${this.script.steps.length} saved: ${describeStep(step)}`;
  }

  async removeLast(): Promise<string> {
    const s = this.script.steps.pop();
    await this.save();
    return s
      ? `Removed step ${this.script.steps.length + 1}: ${describeStep(s)}. The page did not change back; undo it in the page if you need to.`
      : "The script has no steps.";
  }

  listSteps(): string {
    if (this.script.steps.length === 0) return "No steps yet.";
    return this.script.steps.map((s, i) => `${i + 1}. ${describeStep(s)}${s.caption ? `  [caption: ${s.caption}]` : ""}`).join("\n");
  }

  get scriptPath(): string {
    return resolve(this.opts.scriptPath);
  }

  async close(): Promise<void> {
    await this.save();
    await this.browser.close();
  }
}
