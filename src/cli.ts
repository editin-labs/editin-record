#!/usr/bin/env node
import { parseArgs } from "node:util";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { loadScript } from "./script.js";
import { recordScript } from "./record.js";
import { renderVideo } from "./render.js";

const HELP = `editin-record: clean, zoomed screen recordings of web apps.

Usage:
  editin-record mcp                       Start the MCP server (for Claude Code and other agents).
  editin-record record <script.json>      Replay the script, record it and render final.mp4.
      --out <dir>        Output folder. Default: the script folder.
      --aspect <a,b>     16:9, 9:16, 1:1. Default 16:9. Example: --aspect 16:9,9:16
      --zoom <n>         Largest zoom. Default 1.5. Use 1 for no zoom.
      --scale <n>        Device pixel ratio. Default 1.5 (about 52 fps). 2 is sharper (about 30 fps).
      --headed           Show the browser while it records.
      --no-render        Make only raw.mp4 and events.json.
  editin-record render <dir>              Render final.mp4 again from raw.mp4 and events.json.
      --aspect, --zoom   As above.
  editin-record login <url> [--save auth.json]
                                          Open a browser, sign in, press Enter. Saves the session.
`;

type Aspect = "16:9" | "9:16" | "1:1";
function aspects(v: string | undefined): Aspect[] {
  const list = (v ?? "16:9").split(",").map((s) => s.trim());
  for (const a of list) if (!["16:9", "9:16", "1:1"].includes(a)) throw new Error(`Unknown aspect ${a}`);
  return list as Aspect[];
}

// The first run with npx has no browser. Install Chromium for Playwright once, then go on.
function ensureBrowser(log: (m: string) => void) {
  if (existsSync(chromium.executablePath())) return;
  log("Install Chromium for the first run (about 150 MB, one time)");
  const cli = join(dirname(createRequire(import.meta.url).resolve("playwright/package.json")), "cli.js");
  const r = spawnSync(process.execPath, [cli, "install", "chromium", "chromium-headless-shell"], { stdio: ["ignore", process.stderr, process.stderr] });
  if (r.status !== 0) throw new Error("Could not install Chromium. Run: npx playwright install chromium");
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      aspect: { type: "string" },
      zoom: { type: "string" },
      scale: { type: "string" },
      save: { type: "string" },
      headed: { type: "boolean" },
      "no-render": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (!cmd || values.help || cmd === "help" || cmd === "--help" || cmd === "-h") {
    process.stdout.write(HELP);
    return;
  }
  const log = (m: string) => process.stderr.write(`• ${m}\n`);
  const zoom = values.zoom ? Number(values.zoom) : undefined;

  if (["mcp", "record", "login"].includes(cmd)) ensureBrowser(log);

  if (cmd === "mcp") {
    const { startMcp } = await import("./mcp.js");
    await startMcp();
    return;
  }

  if (cmd === "record") {
    const path = positionals[0];
    if (!path) throw new Error("Give the script path: editin-record record script.json");
    const script = await loadScript(path);
    const outDir = resolve(values.out ?? dirname(resolve(path)));
    const rec = await recordScript(script, {
      outDir, scriptPath: path, headed: values.headed, log,
      scale: values.scale ? Number(values.scale) : undefined,
    });
    log(`Raw video: ${rec.video} (${rec.data.duration.toFixed(1)} s, ${rec.data.events.length} actions)`);
    if (!values["no-render"]) {
      for (const aspect of aspects(values.aspect)) {
        log(`Render ${aspect}`);
        log(`Video: ${await renderVideo(outDir, { aspect, zoom })}`);
      }
    }
    return;
  }

  if (cmd === "render") {
    const dir = positionals[0];
    if (!dir) throw new Error("Give the folder with raw.mp4 and events.json.");
    for (const aspect of aspects(values.aspect)) log(`Video: ${await renderVideo(dir, { aspect, zoom })}`);
    return;
  }

  if (cmd === "login") {
    const url = positionals[0];
    if (!url) throw new Error("Give the URL: editin-record login https://example.com");
    const save = resolve(values.save ?? "auth.json");
    const browser = await chromium.launch({ headless: false });
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    await page.goto(url);
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    await rl.question("Sign in in the browser window. Then press Enter here. ");
    rl.close();
    await context.storageState({ path: save });
    await browser.close();
    log(`Saved ${save}. Put "auth": "${join(".", save.split("/").pop()!)}" in the script, or pass auth to start_session.`);
    return;
  }

  throw new Error(`Unknown command ${cmd}. Run editin-record --help.`);
}

main().catch((e) => {
  process.stderr.write(`editin-record: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
