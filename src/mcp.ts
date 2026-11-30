// The MCP server. Claude (or another agent) plans a recording with it: open a
// page, look at it, act on it. Each action that works becomes a script step.
// Then `record` replays the script cleanly and makes the video.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { join, resolve } from "node:path";
import { Session } from "./session.js";
import { loadScript } from "./script.js";
import { recordScript } from "./record.js";
import { renderVideo } from "./render.js";

const INSTRUCTIONS = `editin-record makes clean screen recordings of a web app from plain words.
Flow:
1. start_session with the URL and a title. A browser opens. Use the same viewport as the final video (default 1920x1080).
2. Look at the page with snapshot (a list of elements with refs) or screenshot (a picture). Use screenshot for canvases, timelines and drag targets.
3. Do the demo one action at a time: click, type, drag, upload, press, scroll, hover, wait. Give an element by its ref, or by x and y in CSS pixels. Each action that works is saved as a step in script.json.
4. If an action was wrong, call undo_step and fix the page by hand with more actions (these also become steps, so prefer to get it right: look first).
5. Mark pop-ups and other preparation at the start with setup: true, so the video starts on the real demo. Keep only the actions that a viewer must see. Add a short caption to each important step, for example "Click Text".
6. end_session, then record. record replays the script slowly and cleanly at 60 fps with a drawn cursor, then renders final.mp4 with zooms on each action. aspect 9:16 makes a vertical video.
7. Give the user the paths of final.mp4 and script.json. To change the video, edit script.json and call record again.`;

let session: Session | undefined;
let lastScript: string | undefined;

function need(): Session {
  if (!session) throw new Error("No session. Call start_session first.");
  return session;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

async function after(msg: string, withSnapshot: boolean) {
  const s = need();
  return text(withSnapshot ? `${msg}\n\n${await s.snapshotText()}` : msg);
}

const pick = {
  ref: z.string().optional().describe("Element ref from the last snapshot, for example e12."),
  x: z.number().optional().describe("X in CSS pixels, if no ref."),
  y: z.number().optional().describe("Y in CSS pixels, if no ref."),
};
const common = {
  caption: z.string().optional().describe("Short caption for this step, for an explainer."),
  pause_after: z.number().optional().describe("Milliseconds to wait after this step in the recording. Default 700."),
  zoom: z.boolean().optional().describe("Set false to keep the camera wide for this step."),
  snapshot: z.boolean().optional().describe("Return a new snapshot after the action. Default true."),
  setup: z.boolean().optional().describe("A setup step (for example, close a pop-up). Setup steps at the start of the script run before the recording starts."),
};
const extra = (a: { caption?: string; pause_after?: number; zoom?: boolean; setup?: boolean }) => ({
  ...(a.setup ? { setup: true } : {}),
  ...(a.caption ? { caption: a.caption } : {}),
  ...(a.pause_after !== undefined ? { pauseAfter: a.pause_after } : {}),
  ...(a.zoom !== undefined ? { zoom: a.zoom } : {}),
});

export async function startMcp(): Promise<void> {
  const server = new McpServer({ name: "editin-record", version: "0.1.1" }, { instructions: INSTRUCTIONS });

  server.registerTool("start_session", {
    description: "Open a browser at a URL to plan a recording. Starts a new script.json.",
    inputSchema: {
      url: z.string(),
      title: z.string().optional(),
      script_path: z.string().optional().describe("Where to save the script. Default ./recordings/<title>/script.json"),
      width: z.number().optional().describe("Viewport width in CSS px. Default 1920."),
      height: z.number().optional().describe("Viewport height in CSS px. Default 1080."),
      auth: z.string().optional().describe("A storage state file from `editin-record login`, relative to the script."),
      headed: z.boolean().optional().describe("Show the browser window. Default true."),
    },
  }, async (a) => {
    if (session) await session.close().catch(() => {});
    const title = a.title ?? "recording";
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "recording";
    const scriptPath = resolve(a.script_path ?? join("recordings", slug, "script.json"));
    session = await Session.start({
      url: a.url,
      title,
      scriptPath,
      viewport: { width: a.width ?? 1920, height: a.height ?? 1080 },
      auth: a.auth,
      headed: a.headed ?? true,
    });
    return after(`Session open. Script: ${scriptPath}`, true);
  });

  server.registerTool("snapshot", { description: "List the visible elements with refs, roles, names and boxes.", inputSchema: {} },
    async () => text(await need().snapshotText()));

  server.registerTool("screenshot", { description: "Get a picture of the page now (CSS pixel coordinates match the snapshot).", inputSchema: {} },
    async () => ({ content: [{ type: "image" as const, data: (await need().screenshot()).toString("base64"), mimeType: "image/jpeg" }] }));

  server.registerTool("click", { description: "Click an element or a point.", inputSchema: { ...pick, double: z.boolean().optional(), ...common } },
    async (a) => {
      const s = need();
      const target = await s.target(a);
      return after(await s.run({ action: "click", target, ...(a.double ? { double: true } : {}), ...extra(a) }), a.snapshot !== false);
    });

  server.registerTool("hover", { description: "Move the cursor over an element or a point.", inputSchema: { ...pick, ...common } },
    async (a) => {
      const s = need();
      return after(await s.run({ action: "hover", target: await s.target(a), ...extra(a) }), a.snapshot !== false);
    });

  server.registerTool("type", {
    description: "Type text. With a ref or x/y it clicks there first. clear selects all and deletes first.",
    inputSchema: { text: z.string(), ...pick, clear: z.boolean().optional(), ...common },
  }, async (a) => {
    const s = need();
    const target = a.ref || a.x !== undefined ? await s.target(a) : undefined;
    return after(await s.run({ action: "type", text: a.text, ...(target ? { target } : {}), ...(a.clear ? { clear: true } : {}), ...extra(a) }), a.snapshot !== false);
  });

  server.registerTool("press", { description: "Press a key, for example Enter, Escape, Backspace, ControlOrMeta+z.", inputSchema: { key: z.string(), ...common } },
    async (a) => after(await need().run({ action: "press", key: a.key, ...extra(a) }), a.snapshot !== false));

  server.registerTool("drag", {
    description: "Drag from an element or point to an element or point (mouse down, move, up).",
    inputSchema: {
      from_ref: z.string().optional(), from_x: z.number().optional(), from_y: z.number().optional(),
      to_ref: z.string().optional(), to_x: z.number().optional(), to_y: z.number().optional(),
      ...common,
    },
  }, async (a) => {
    const s = need();
    const from = await s.target({ ref: a.from_ref, x: a.from_x, y: a.from_y }, "drag start");
    const to = await s.target({ ref: a.to_ref, x: a.to_x, y: a.to_y }, "drop point");
    return after(await s.run({ action: "drag", from, to, ...extra(a) }), a.snapshot !== false);
  });

  server.registerTool("upload", {
    description: "Upload local files with a file input or the button that opens the file chooser. Paths are relative to the script folder or absolute.",
    inputSchema: { ...pick, files: z.array(z.string()), ...common },
  }, async (a) => {
    const s = need();
    return after(await s.run({ action: "upload", target: await s.target(a), files: a.files.map((f) => resolve(f)), ...extra(a) }), a.snapshot !== false);
  });

  server.registerTool("scroll", { description: "Scroll with the mouse wheel, at a point if given.", inputSchema: { dy: z.number(), dx: z.number().optional(), x: z.number().optional(), y: z.number().optional(), ...common } },
    async (a) => after(await need().run({
      action: "scroll", dy: a.dy, dx: a.dx ?? 0,
      ...(a.x !== undefined && a.y !== undefined ? { at: { x: a.x, y: a.y } } : {}), ...extra(a),
    }), a.snapshot !== false));

  server.registerTool("wait", { description: "Wait. Use it in the script for a render or an animation the viewer must see.", inputSchema: { ms: z.number(), ...common } },
    async (a) => after(await need().run({ action: "wait", ms: a.ms, ...extra(a) }), a.snapshot !== false));

  server.registerTool("goto", { description: "Open a URL in the session.", inputSchema: { url: z.string(), ...common } },
    async (a) => after(await need().run({ action: "goto", url: a.url, ...extra(a) }), a.snapshot !== false));

  server.registerTool("undo_step", { description: "Remove the last step from the script. The page does not change back.", inputSchema: {} },
    async () => text(await need().removeLast()));

  server.registerTool("list_steps", { description: "List the steps in the script.", inputSchema: {} },
    async () => text(`${need().scriptPath}\n${need().listSteps()}`));

  server.registerTool("end_session", { description: "Save the script and close the browser.", inputSchema: {} },
    async () => {
      const s = need();
      const path = s.scriptPath;
      const steps = s.listSteps();
      await s.close();
      session = undefined;
      lastScript = path;
      return text(`Saved ${path}\n${steps}`);
    });

  server.registerTool("record", {
    description: "Replay a script cleanly, record it at 60 fps, and render the zoomed video. Takes about as long as the demo plus some encode time.",
    inputSchema: {
      script_path: z.string().optional().describe("Default: the script of the last session."),
      out_dir: z.string().optional().describe("Default: the script folder."),
      aspect: z.array(z.enum(["16:9", "9:16", "1:1"])).optional().describe('Videos to render. Default ["16:9"].'),
      zoom: z.number().optional().describe("Largest zoom. Default 1.5. Use 1 for no zoom."),
    },
  }, async (a, extraArgs) => {
    if (session) { await session.close().catch(() => {}); }
    const scriptPath = resolve(a.script_path ?? session?.scriptPath ?? lastScript ?? "");
    if (!a.script_path && !session && !lastScript) throw new Error("Give script_path.");
    session = undefined;
    const script = await loadScript(scriptPath);
    const outDir = resolve(a.out_dir ?? join(scriptPath, ".."));
    const log: string[] = [];
    const progress = extraArgs._meta?.progressToken;
    let n = 0;
    const rec = await recordScript(script, {
      outDir, scriptPath,
      log: (m) => {
        log.push(m);
        if (progress !== undefined) extraArgs.sendNotification({ method: "notifications/progress", params: { progressToken: progress, progress: ++n, message: m } }).catch(() => {});
      },
    });
    const outs: string[] = [];
    for (const aspect of a.aspect ?? ["16:9"]) outs.push(await renderVideo(outDir, { aspect, zoom: a.zoom }));
    return text([
      `Recorded ${rec.data.duration.toFixed(1)} s, ${rec.data.events.length} actions.`,
      `Raw (no zoom): ${rec.video}`,
      `Events: ${rec.events}`,
      ...outs.map((o) => `Video: ${o}`),
    ].join("\n"));
  });

  server.registerTool("render", {
    description: "Render the zoomed video again from raw.mp4 and events.json (no new recording).",
    inputSchema: { out_dir: z.string(), aspect: z.enum(["16:9", "9:16", "1:1"]).optional(), zoom: z.number().optional() },
  }, async (a) => text(`Video: ${await renderVideo(a.out_dir, { aspect: a.aspect, zoom: a.zoom })}`));

  await server.connect(new StdioServerTransport());
}

