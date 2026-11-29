// A drawn cursor for the record pass. A headless browser shows no cursor, so
// this script adds one to every page. It follows the real mouse events, so it
// is always where the click goes. The press effect is small and quiet.
export function cursorInitScript(opts: { size?: number; color?: string } = {}): string {
  const size = opts.size ?? 30;
  const color = opts.color ?? "#111111";
  return String.raw`(() => {
  if (window.top !== window) return;
  const SIZE = ${size};
  const KEY = '__editinRecordCursor';
  const saved = (() => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } })();
  let x = saved ? saved.x : innerWidth / 2, y = saved ? saved.y : innerHeight / 2;
  let host, cur, ring;
  const mount = () => {
    if (host && host.isConnected) return;
    host = document.createElement('editin-record-cursor');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<style>' +
      '.c{position:absolute;left:0;top:0;width:' + SIZE + 'px;height:' + SIZE + 'px;transform-origin:3px 2px;transition:scale 120ms ease-out;will-change:transform;}' +
      '.c.down{scale:0.88}' +
      '.r{position:absolute;left:0;top:0;width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;' +
      'background:${color};opacity:0;scale:0.4;pointer-events:none;}' +
      '.r.on{animation:p 420ms ease-out forwards}' +
      '@keyframes p{0%{opacity:0.18;scale:0.4}100%{opacity:0;scale:1.3}}' +
      '</style>' +
      '<div class="r"></div>' +
      '<svg class="c" viewBox="0 0 32 32"><path d="M5 3 L5 25 L10.5 19.8 L14.2 28.2 L18 26.6 L14.4 18.4 L22 18.4 Z" ' +
      'fill="${color}" stroke="#fff" stroke-width="2" stroke-linejoin="round" ' +
      'style="filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))"/></svg>';
    ring = root.querySelector('.r');
    cur = root.querySelector('.c');
    (document.documentElement || document).appendChild(host);
    place();
  };
  const place = () => {
    if (!cur) return;
    cur.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)';
  };
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify({ x, y })); } catch {} };
  addEventListener('mousemove', (e) => { x = e.clientX; y = e.clientY; mount(); place(); }, true);
  addEventListener('pointermove', (e) => { x = e.clientX; y = e.clientY; mount(); place(); }, true);
  addEventListener('dragover', (e) => { x = e.clientX; y = e.clientY; mount(); place(); }, true);
  addEventListener('mousedown', (e) => {
    mount(); cur.classList.add('down');
    ring.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)';
    ring.classList.remove('on'); void ring.offsetWidth; ring.classList.add('on');
  }, true);
  addEventListener('mouseup', () => { if (cur) cur.classList.remove('down'); save(); }, true);
  addEventListener('beforeunload', save);
  const start = () => { mount(); setInterval(mount, 500); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();`;
}
