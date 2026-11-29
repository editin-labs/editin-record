import { spawn } from "node:child_process";

export function run(args: string[], bin = process.env.FFMPEG_PATH || "ffmpeg"): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ["-hide_banner", "-loglevel", "error", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += String(d)));
    p.on("error", (e) => reject(new Error(`Could not start ffmpeg (${e.message}). Install it: brew install ffmpeg`)));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed (${code}): ${err.trim().slice(-2000)}`))));
  });
}

export function probeSize(file: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const bin = process.env.FFPROBE_PATH || "ffprobe";
    const p = spawn(bin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file]);
    let out = "";
    p.stdout.on("data", (d) => (out += String(d)));
    p.on("error", (e) => reject(new Error(`Could not start ffprobe (${e.message}).`)));
    p.on("close", (code) => {
      const [w, h] = out.trim().split(",").map(Number);
      if (code === 0 && w && h) resolve({ width: w, height: h });
      else reject(new Error(`ffprobe could not read ${file}`));
    });
  });
}
