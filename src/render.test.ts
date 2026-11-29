import { describe, expect, it } from "vitest";
import { channelExpr, planCamera } from "./render.js";
import type { EventsFile } from "./record.js";

const base: EventsFile = {
  version: 1, title: "t", video: "raw.mp4", viewport: { width: 1920, height: 1080 },
  scale: 1.5, fps: 60, duration: 20, events: [],
};

describe("planCamera", () => {
  it("stays wide with no actions", () => {
    const cam = planCamera(base);
    expect(cam.z).toEqual([{ t: 0, v: 1 }]);
  });

  it("zooms in for close actions and out after them", () => {
    const cam = planCamera({
      ...base,
      events: [
        { kind: "click", t: 2, end: 3, x: 100, y: 100 },
        { kind: "click", t: 4, end: 5, x: 900, y: 500 },
        { kind: "click", t: 12, end: 13, x: 500, y: 500, zoom: false },
      ],
    }, 1.5);
    const zs = cam.z.map((k) => k.v);
    expect(Math.max(...zs)).toBe(1.5);
    expect(zs[zs.length - 1]).toBe(1);
    // One group: zoom in once, zoom out once. The third action asks for no zoom.
    expect(cam.z.filter((k) => k.v === 1.5).length).toBe(2);
    // Keys are in time order.
    for (const ch of [cam.z, cam.cx, cam.cy]) for (let i = 1; i < ch.length; i++) expect(ch[i]!.t).toBeGreaterThan(ch[i - 1]!.t);
  });

  it("fits both ends of a long drag", () => {
    const cam = planCamera({ ...base, events: [{ kind: "drag", t: 1, end: 2, x: 100, y: 500, to: { x: 1800, y: 500 } }] }, 2);
    expect(Math.max(...cam.z.map((k) => k.v))).toBeLessThan(1.1);
  });
});

describe("channelExpr", () => {
  it("evaluates to the key values at the keys", () => {
    const keys = [{ t: 0, v: 1 }, { t: 1, v: 2 }, { t: 3, v: 2 }, { t: 4, v: 1 }];
    const js = channelExpr(keys, "T")
      .replace(/if\(/g, "iff(").replace(/lt\(/g, "lt(").replace(/clip\(/g, "clip(");
    const fn = new Function("T", "iff", "lt", "clip", "pow", `return ${js};`);
    const iff = (c: boolean, a: number, b: number) => (c ? a : b);
    const lt = (a: number, b: number) => a < b;
    const clip = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
    const at = (t: number) => fn(t, iff, lt, clip, Math.pow) as number;
    expect(at(0)).toBeCloseTo(1);
    expect(at(0.5)).toBeCloseTo(1.5);
    expect(at(2)).toBeCloseTo(2);
    expect(at(10)).toBeCloseTo(1);
  });
});
