// The render pass: add a smooth camera to raw.mp4 from events.json.
// The camera zooms in on each action, pans between actions that are close
// together, and zooms out when the actions stop. For 9:16 it also crops a
// tall window that follows the action. ffmpeg does all the work.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ActionEvent } from "./actions.js";
import type { EventsFile } from "./record.js";
import { run, probeSize } from "./ffmpeg.js";

export interface RenderOptions {
  aspect?: "16:9" | "9:16" | "1:1";
  zoom?: number; // the largest zoom. Default 1.5.
  out?: string;
  // Output height in pixels. Default 1080 for 16:9, 1920 for 9:16.
  height?: number;
}

interface Key { t: number; v: number }
export interface Camera { z: Key[]; cx: Key[]; cy: Key[] }

const FOCUS: ActionEvent["kind"][] = ["click", "hover", "type", "drag", "upload"];

// Build the camera keyframes. A channel eases between each pair of keys.
export function planCamera(data: EventsFile, maxZoom = 1.5): Camera {
  const { width: W, height: H } = data.viewport;
  const ev = data.events.filter((e) => FOCUS.includes(e.kind) && e.zoom !== false && e.x !== undefined);
  const z: Key[] = [{ t: 0, v: 1 }];
  const cx: Key[] = [{ t: 0, v: 0.5 }];
  const cy: Key[] = [{ t: 0, v: 0.5 }];
  const push = (ch: Key[], t: number, v: number) => {
    const last = ch[ch.length - 1]!;
    const tt = Math.max(t, last.t + 0.001);
    ch.push({ t: tt, v });
  };
  const hold = (ch: Key[], t: number) => push(ch, t, ch[ch.length - 1]!.v);

  // Where to look and how close, for one event.
  const aim = (e: ActionEvent) => {
    let x = e.x!, y = e.y!, zz = maxZoom;
    if (e.kind === "drag" && e.to) {
      x = (e.x! + e.to.x) / 2;
      y = (e.y! + e.to.y) / 2;
      const span = Math.max(Math.abs(e.to.x - e.x!) / W, Math.abs(e.to.y - e.y!) / H);
      zz = Math.min(maxZoom, 1 / (span + 0.3));
    } else if (e.box) {
      x = e.box.x + e.box.w / 2;
      y = e.box.y + e.box.h / 2;
      // Keep a wide field (a text box, a timeline) inside 80% of the frame.
      zz = Math.min(maxZoom, (0.8 * W) / Math.max(1, e.box.w), (0.8 * H) / Math.max(1, e.box.h));
    }
    return { x: x / W, y: y / H, z: Math.max(1, zz) };
  };

  // Put events that are close in time in one group. The camera stays in for a group.
  const groups: ActionEvent[][] = [];
  for (const e of ev) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    if (g && prev && e.t - (prev.end ?? prev.t) < 2.2) g.push(e);
    else groups.push([e]);
  }

  const IN = 0.75, OUT = 0.85, PAN = 0.6;
  for (const g of groups) {
    const aims = g.map(aim);
    const gz = Math.min(...aims.map((a) => a.z));
    const first = g[0]!, a0 = aims[0]!;
    const t0 = Math.max(0, first.t - 0.1);
    hold(z, t0); hold(cx, t0); hold(cy, t0);
    push(z, t0 + IN, gz); push(cx, t0 + IN, a0.x); push(cy, t0 + IN, a0.y);
    for (let i = 1; i < g.length; i++) {
      const a = aims[i]!, e = g[i]!;
      const ts = Math.max(e.t - 0.1, cx[cx.length - 1]!.t);
      hold(cx, ts); hold(cy, ts);
      push(cx, ts + PAN, a.x); push(cy, ts + PAN, a.y);
    }
    const last = g[g.length - 1]!;
    const te = Math.max((last.end ?? last.t) + 0.9, z[z.length - 1]!.t, cx[cx.length - 1]!.t);
    hold(z, te);
    push(z, te + OUT, 1);
  }
  return { z, cx, cy };
}

const f = (n: number) => (Math.round(n * 10000) / 10000).toString();

// A piecewise expression in the variable T with a smooth ease in each part.
export function channelExpr(keys: Key[], T: string): string {
  if (keys.length === 1) return f(keys[0]!.v);
  let expr = f(keys[keys.length - 1]!.v);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]!, b = keys[i + 1]!;
    let seg: string;
    if (Math.abs(a.v - b.v) < 1e-6) seg = f(a.v);
    else {
      const P = `clip((${T}-${f(a.t)})/${f(b.t - a.t)},0,1)`;
      seg = `(${f(a.v)}+${f(b.v - a.v)}*pow(${P},3)*(${P}*(${P}*6-15)+10))`;
    }
    expr = `if(lt(${T},${f(b.t)}),${seg},${expr})`;
    if (i === 0) expr = `if(lt(${T},${f(a.t)}),${f(a.v)},${expr})`;
  }
  return expr;
}

export async function renderVideo(dir: string, opts: RenderOptions = {}): Promise<string> {
  const root = resolve(dir);
  const data = JSON.parse(await readFile(join(root, "events.json"), "utf8")) as EventsFile;
  const aspect = opts.aspect ?? "16:9";
  const cam = planCamera(data, opts.zoom ?? 1.5);
  const { width: SW, height: SH } = await probeSize(join(root, data.video));
  const fps = data.fps;
  const [aw, ah] = aspect.split(":").map(Number) as [number, number];
  const outH = opts.height ?? (aspect === "9:16" ? 1920 : 1080);
  const outW = Math.round((outH * aw) / ah / 2) * 2;

  const filters: string[] = [];
  let fx: string, fy: string;
  if (aspect === "16:9") {
    fx = channelExpr(cam.cx, "on/" + fps);
    fy = channelExpr(cam.cy, "on/" + fps);
  } else {
    // Crop a window with the output shape from the full frame. It follows the action.
    const CW = Math.round((SH * aw) / ah / 2) * 2;
    const cropX = (T: string) => `clip(${channelExpr(cam.cx, T)}*${SW}-${CW / 2},0,${SW - CW})`;
    filters.push(`crop=w=${CW}:h=${SH}:x='${cropX("n/" + fps)}':y=0`);
    const Tz = "on/" + fps;
    fx = `((${channelExpr(cam.cx, Tz)}*${SW}-${cropX(Tz)})/${CW})`;
    fy = channelExpr(cam.cy, Tz);
  }
  const Z = channelExpr(cam.z, "on/" + fps);
  filters.push(
    `zoompan=z='${Z}':x='clip(${fx}*iw-iw/zoom/2,0,iw-iw/zoom)':y='clip(${fy}*ih-ih/zoom/2,0,ih-ih/zoom)':d=1:s=${outW}x${outH}:fps=${fps}`,
    "format=yuv420p",
  );
  const out = resolve(opts.out ?? join(root, aspect === "16:9" ? "final.mp4" : `final-${aspect.replace(":", "x")}.mp4`));
  await run([
    "-y", "-i", join(root, data.video),
    "-vf", filters.join(","),
    "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-movflags", "+faststart",
    out,
  ]);
  return out;
}
