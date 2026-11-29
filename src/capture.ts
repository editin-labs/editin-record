// Record the page with the Chrome DevTools screencast. Chromium sends a frame
// each time the page paints, at device pixels (2x on the default settings).
// encode() turns the frames into a constant 60 fps H.264 file.
import type { CDPSession, Page } from "playwright";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { run } from "./ffmpeg.js";

export interface Frame { file: string; t: number }

export class Capture {
  private cdp?: CDPSession;
  private frames: Frame[] = [];
  private writes: Promise<void>[] = [];
  private n = 0;
  startedAt = 0; // epoch seconds
  stoppedAt = 0;

  constructor(private page: Page, private dir: string, private size: { width: number; height: number }) {}

  async start(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.cdp.on("Page.screencastFrame", (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
      // Send the ack first so that Chromium does not wait for the disk.
      this.cdp?.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      const t = f.metadata.timestamp ?? Date.now() / 1000;
      const file = join(this.dir, `f${String(++this.n).padStart(6, "0")}.jpg`);
      this.frames.push({ file, t });
      this.writes.push(writeFile(file, Buffer.from(f.data, "base64")));
    });
    this.startedAt = Date.now() / 1000;
    await this.cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 92,
      maxWidth: this.size.width,
      maxHeight: this.size.height,
      everyNthFrame: 1,
    });
  }

  // Seconds since the start, on the same clock as the frame times.
  now(): number {
    return Date.now() / 1000 - this.startedAt;
  }

  async stop(): Promise<Frame[]> {
    await this.cdp?.send("Page.stopScreencast").catch(() => {});
    this.stoppedAt = Date.now() / 1000;
    await Promise.all(this.writes);
    await this.cdp?.detach().catch(() => {});
    return this.frames;
  }

  async encode(out: string, fps = 60): Promise<{ duration: number; frames: number }> {
    const frames = this.frames.filter((f) => f.t >= this.startedAt - 0.5);
    if (frames.length === 0) throw new Error("The screencast sent no frames.");
    const duration = this.stoppedAt - this.startedAt;
    // The concat list gives each frame the time until the next frame.
    // A still page sends no frames, so a long duration holds the last picture.
    const lines: string[] = [];
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]!;
      const start = Math.max(0, f.t - this.startedAt);
      const next = i + 1 < frames.length ? frames[i + 1]!.t - this.startedAt : duration;
      const first = i === 0 ? 0 : start;
      lines.push(`file '${f.file.replace(/'/g, "'\\''")}'`, `duration ${Math.max(0.001, next - first).toFixed(6)}`);
    }
    lines.push(`file '${frames[frames.length - 1]!.file.replace(/'/g, "'\\''")}'`);
    const list = join(this.dir, "frames.txt");
    await writeFile(list, lines.join("\n") + "\n");
    await run([
      "-y", "-f", "concat", "-safe", "0", "-i", list,
      "-vf", `fps=${fps},scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`,
      "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-movflags", "+faststart",
      out,
    ]);
    return { duration, frames: frames.length };
  }

  async cleanup(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true });
  }
}
