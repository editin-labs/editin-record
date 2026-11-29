// Find elements on the page, give them short refs for Claude, and turn a ref
// into a Target that the replay can find again later.
import type { Locator, Page } from "playwright";
import type { Point, Target } from "./script.js";

export interface SnapshotItem {
  ref: string;
  role: string;
  name: string;
  tag: string;
  box: { x: number; y: number; w: number; h: number };
}

// This code runs in the page. It is a string (not a function) so that the
// TypeScript build does not add helpers that do not exist in the page.
const SNAPSHOT_JS = String.raw`(() => {
  const vw = innerWidth, vh = innerHeight;
  document.querySelectorAll('[data-er-ref]').forEach(e => e.removeAttribute('data-er-ref'));
  const implicitRole = (el) => {
    const t = el.tagName.toLowerCase();
    if (el.getAttribute('role')) return el.getAttribute('role');
    if (t === 'a' && el.hasAttribute('href')) return 'link';
    if (t === 'button' || t === 'summary') return 'button';
    if (t === 'select') return 'combobox';
    if (t === 'textarea') return 'textbox';
    if (t === 'img') return 'img';
    if (t === 'canvas') return 'canvas';
    if (t === 'video') return 'video';
    if (/^h[1-6]$/.test(t)) return 'heading';
    if (t === 'input') {
      const ty = (el.getAttribute('type') || 'text').toLowerCase();
      if (['button','submit','reset'].includes(ty)) return 'button';
      if (ty === 'checkbox') return 'checkbox';
      if (ty === 'radio') return 'radio';
      if (ty === 'range') return 'slider';
      if (ty === 'file') return 'file';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return '';
  };
  const nameOf = (el) => {
    const lb = el.getAttribute('aria-labelledby');
    const byId = lb ? lb.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ') : '';
    const n = el.getAttribute('aria-label') || byId || el.getAttribute('alt') || el.getAttribute('title') ||
      el.getAttribute('placeholder') || (el.labels && el.labels[0] && el.labels[0].innerText) ||
      (el.innerText || '').trim() || el.value || '';
    if (!String(n).trim()) {
      const icon = el.querySelector('svg[class*="lucide-"], svg[class*="icon-"], i[class*="icon"], [data-icon]');
      const m = icon && ((icon.getAttribute('class') || '').match(/(?:lucide|icon)-([\w-]+)/) || [null, icon.getAttribute('data-icon')]);
      if (m && m[1]) return 'icon:' + m[1];
    }
    return String(n).replace(/\s+/g, ' ').trim().slice(0, 80);
  };
  const interactive = (el) => {
    const t = el.tagName.toLowerCase();
    if (['a','button','input','select','textarea','summary','canvas','video'].includes(t)) return true;
    if (el.getAttribute('role') || el.isContentEditable || el.getAttribute('draggable') === 'true') return true;
    if (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1') return true;
    if (t === 'img') return true;
    return false;
  };
  const out = [];
  let n = 0;
  for (const el of document.querySelectorAll('body *')) {
    const t = el.tagName.toLowerCase();
    if (['script','style','svg','path','noscript','br'].includes(t)) continue;
    const isFile = t === 'input' && el.type === 'file';
    let ok = interactive(el);
    if (!ok) {
      const cs = getComputedStyle(el);
      if (cs.cursor === 'pointer' || cs.cursor === 'grab' || cs.cursor === 'move') {
        const pcs = el.parentElement ? getComputedStyle(el.parentElement) : null;
        ok = !pcs || pcs.cursor !== cs.cursor;
      }
    }
    if (!ok) continue;
    const r = el.getBoundingClientRect();
    if (!isFile) {
      if (r.width < 4 || r.height < 4) continue;
      if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      if (t === 'img' && (r.width < 24 || r.height < 24)) continue;
    }
    const ref = 'e' + (++n);
    el.setAttribute('data-er-ref', ref);
    out.push({ ref, role: implicitRole(el) || 'generic', name: nameOf(el), tag: t,
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } });
    if (out.length >= 400) break;
  }
  return out;
})()`;

// Facts about one element, read in the page, to build its Target.
const DESCRIBE_JS = String.raw`((ref) => {
  const el = document.querySelector('[data-er-ref="' + ref + '"]');
  if (!el) return null;
  const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id') || el.getAttribute('data-test') || '';
  const label = el.labels && el.labels[0] ? el.labels[0].innerText.trim() : (el.getAttribute('aria-label') || '');
  const placeholder = el.getAttribute('placeholder') || '';
  const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
  const cssPath = (node) => {
    const parts = [];
    while (node && node.nodeType === 1 && node !== document.body && parts.length < 6) {
      const tag = node.tagName.toLowerCase();
      if (node.id && /^[a-zA-Z][\w-]{2,}$/.test(node.id) && !/\d{3,}/.test(node.id)) { parts.unshift('#' + CSS.escape(node.id)); break; }
      const p = node.parentElement;
      if (!p) { parts.unshift(tag); break; }
      const same = Array.from(p.children).filter(c => c.tagName === node.tagName);
      parts.unshift(same.length > 1 ? tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : tag);
      node = p;
    }
    return parts.join(' > ');
  };
  // An element with only an icon: find it by the icon class. This is more stable than a path.
  let css = '';
  const icon = text ? null : el.querySelector('svg[class*="lucide-"]');
  const m = icon && (icon.getAttribute('class') || '').match(/lucide-[\w-]+/);
  if (m) {
    const sel = el.tagName.toLowerCase() + ':has(svg.' + m[0] + ')';
    if (document.querySelectorAll(sel).length === 1) css = sel;
  }
  const r = el.getBoundingClientRect();
  return { testId, label, placeholder, text: text.length <= 60 ? text : '', css: css || cssPath(el),
    point: { x: r.x + r.width / 2, y: r.y + r.height / 2 } };
})`;

export async function snapshot(page: Page): Promise<SnapshotItem[]> {
  return (await page.evaluate(SNAPSHOT_JS)) as SnapshotItem[];
}

export function formatSnapshot(items: SnapshotItem[], url: string, title: string): string {
  const lines = items.map((i) => {
    const name = i.name ? ` "${i.name}"` : "";
    return `${i.ref} ${i.role}${name} [${i.box.x},${i.box.y} ${i.box.w}x${i.box.h}]`;
  });
  return [`Page: ${title}`, `URL: ${url}`, `Elements (ref role "name" [x,y wxh] in CSS px):`, ...lines].join("\n");
}

function strategies(page: Page, t: Target): { key: keyof Target; loc: Locator }[] {
  const s: { key: keyof Target; loc: Locator }[] = [];
  if (t.testId) s.push({ key: "testId", loc: page.getByTestId(t.testId) });
  if (t.role && t.name) s.push({ key: "role", loc: page.getByRole(t.role as Parameters<Page["getByRole"]>[0], { name: t.name, exact: true }) });
  if (t.label) s.push({ key: "label", loc: page.getByLabel(t.label, { exact: true }) });
  if (t.placeholder) s.push({ key: "placeholder", loc: page.getByPlaceholder(t.placeholder, { exact: true }) });
  if (t.text) s.push({ key: "text", loc: page.getByText(t.text, { exact: true }) });
  if (t.css) s.push({ key: "css", loc: page.locator(t.css) });
  return s;
}

async function isUnique(loc: Locator, allowHidden = false): Promise<boolean> {
  try {
    if ((await loc.count()) !== 1) return false;
    return allowHidden || (await loc.isVisible());
  } catch {
    return false;
  }
}

const ROLES = new Set([
  "button", "link", "textbox", "checkbox", "radio", "combobox", "slider", "tab", "menuitem",
  "option", "switch", "heading", "img", "listitem", "treeitem", "gridcell", "row", "dialog",
]);

// Turn a snapshot ref into a Target. Keep only the strategies that find exactly this element now.
export async function targetFromRef(page: Page, ref: string, items: SnapshotItem[]): Promise<Target> {
  const item = items.find((i) => i.ref === ref);
  if (!item) throw new Error(`Unknown ref ${ref}. Call snapshot to get new refs.`);
  const facts = (await page.evaluate(`${DESCRIBE_JS}(${JSON.stringify(ref)})`)) as
    | { testId: string; label: string; placeholder: string; text: string; css: string; point: Point }
    | null;
  if (!facts) throw new Error(`The element ${ref} is not on the page now. Call snapshot again.`);
  const draft: Target = {
    testId: facts.testId || undefined,
    role: ROLES.has(item.role) ? item.role : undefined,
    name: ROLES.has(item.role) && item.name ? item.name : undefined,
    label: facts.label || undefined,
    placeholder: facts.placeholder || undefined,
    text: facts.text || undefined,
    css: facts.css || undefined,
  };
  const allowHidden = item.role === "file";
  const kept: Target = {};
  for (const { key, loc } of strategies(page, draft)) {
    if (!(await isUnique(loc, allowHidden))) continue;
    // Make sure the strategy finds this element, not a different one.
    const same = await loc.evaluate((el, r) => el.getAttribute("data-er-ref") === r, ref).catch(() => false);
    if (!same) continue;
    if (key === "role") { kept.role = draft.role; kept.name = draft.name; }
    else (kept as Record<string, unknown>)[key] = draft[key];
  }
  kept.point = { x: Math.round(facts.point.x), y: Math.round(facts.point.y) };
  kept.describe = `${item.role}${item.name ? ` "${item.name}"` : ""}`;
  return kept;
}

export function targetFromPoint(p: Point, describe?: string): Target {
  return { point: { x: Math.round(p.x), y: Math.round(p.y) }, describe: describe ?? `point ${Math.round(p.x)},${Math.round(p.y)}` };
}

// Find the Target on the page now. Return a locator if a strategy works, and always a point.
export async function resolveTarget(
  page: Page,
  t: Target,
  opts: { timeoutMs?: number; allowHidden?: boolean } = {},
): Promise<{ locator?: Locator; point: Point; box?: { x: number; y: number; w: number; h: number } }> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const list = strategies(page, t);
  const deadline = Date.now() + timeoutMs;
  if (list.length > 0) {
    while (Date.now() < deadline) {
      for (const { loc } of list) {
        if (await isUnique(loc, opts.allowHidden)) {
          if (opts.allowHidden) return { locator: loc, point: t.point ?? { x: 0, y: 0 } };
          await loc.scrollIntoViewIfNeeded().catch(() => {});
          const b = await loc.boundingBox();
          if (b) {
            const ox = t.offset?.x ?? 0.5;
            const oy = t.offset?.y ?? 0.5;
            return {
              locator: loc,
              point: { x: b.x + b.width * ox, y: b.y + b.height * oy },
              box: { x: b.x, y: b.y, w: b.width, h: b.height },
            };
          }
        }
      }
      await page.waitForTimeout(150);
    }
  }
  if (t.point) return { point: t.point };
  throw new Error(`Could not find ${t.describe ?? JSON.stringify(t)} on the page.`);
}
