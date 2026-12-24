/* MK Downloader bubble and panel: Lucide icon shapes, DOM helpers.
   Icons are built with createElementNS, because some pages enforce Trusted Types on innerHTML. */
(function (root) {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';

  const ICONS = {
    download: [['path', { d: 'M12 17V3' }], ['path', { d: 'm6 11 6 6 6-6' }], ['path', { d: 'M19 21H5' }]],
    check: [['path', { d: 'M20 6 9 17l-5-5' }]],
    close: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
    lock: [['rect', { width: 18, height: 11, x: 3, y: 11, rx: 2, ry: 2 }], ['path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' }]],
    alert: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M12 8v4' }], ['path', { d: 'M12 16h.01' }]],
    power: [['path', { d: 'M12 2v10' }], ['path', { d: 'M18.4 6.6a9 9 0 1 1-12.77.04' }]],
    film: [['rect', { width: 18, height: 18, x: 3, y: 3, rx: 2 }], ['path', { d: 'M7 3v18' }], ['path', { d: 'M3 7.5h4' }], ['path', { d: 'M3 12h18' }], ['path', { d: 'M3 16.5h4' }], ['path', { d: 'M17 3v18' }], ['path', { d: 'M17 7.5h4' }], ['path', { d: 'M17 16.5h4' }]],
    video: [['path', { d: 'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5' }], ['rect', { x: 2, y: 6, width: 14, height: 12, rx: 2 }]],
    music: [['path', { d: 'M9 18V5l12-2v13' }], ['circle', { cx: 6, cy: 18, r: 3 }], ['circle', { cx: 18, cy: 16, r: 3 }]],
    play: [['polygon', { points: '6 3 20 12 6 21 6 3' }]],
    folder: [['path', { d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' }]],
    retry: [['path', { d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' }], ['path', { d: 'M3 3v5h5' }]],
    stop: [['rect', { width: 14, height: 14, x: 5, y: 5, rx: 2 }]]
  };

  function icon(name, size = 18) {
    const svg = document.createElementNS(SVG, 'svg');
    const attributes = { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, String(value));
    for (const [tag, shape] of ICONS[name]) {
      const part = document.createElementNS(SVG, tag);
      for (const [key, value] of Object.entries(shape)) part.setAttribute(key, String(value));
      svg.append(part);
    }
    return svg;
  }

  /* Page text only ever enters through text nodes here, never as markup. */
  function h(tag, props, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') element.className = value;
      else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
      else if (value === true) element.setAttribute(key, '');
      else element.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      element.append(child);
    }
    return element;
  }

  const CSS = String.raw`
:host {
  all: initial !important;
  position: fixed !important; inset: 0 !important; display: block !important;
  width: 100vw !important; height: 100vh !important; margin: 0 !important; padding: 0 !important;
  border: 0 !important; background: transparent !important; overflow: hidden !important;
  z-index: 2147483647 !important; pointer-events: none !important; color-scheme: light dark;
  /* Graphite neutrals: the whole palette is these two blocks (light here, dark below). */
  --surface: #fff; --soft: #f6f7f8; --ink: #1c1f24; --muted: #5c636e; --line: #dfe2e6;
  --blue: #205bd8; --blue-hover: #154bbd; --tint: #eaf1ff; --danger: #a42d39; --success: #226443;
  --waiting: #8a5a00;
  --command: #205bd8; --command-hover: #154bbd; --on-command: #fff; --rec: #e5484d;
  --heading: "Segoe UI Variable Display", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
  --body: "Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
}
:host::backdrop { display: none !important; }
@media (prefers-color-scheme: dark) {
  :host {
    --surface: #191b1e; --soft: #141517; --ink: #eceef1; --muted: #a4a9b3; --line: #2c2f35;
    --blue: #8db5ff; --blue-hover: #b0cbff; --tint: #1c2a47; --danger: #ffa9ad; --success: #8dd7ae;
    --waiting: #f0c36a;
    --command: #346de4; --command-hover: #2f62d2; --rec: #ff6369;
  }
}
*, *::before, *::after { box-sizing: border-box; }
button, a { font: inherit; color: inherit; }
button { appearance: none; background: none; border: 0; margin: 0; padding: 0; cursor: pointer; }
svg { display: block; flex: none; }

.bubble {
  position: fixed; left: 0; top: 0; width: 52px; height: 52px; border-radius: 50%;
  display: grid; place-items: center; color: #fff; background: #205bd8;
  border: 2px solid #fff; pointer-events: auto; touch-action: none; user-select: none; -webkit-user-select: none;
  box-shadow: 0 6px 18px rgba(20, 28, 42, .3), 0 1px 3px rgba(20, 28, 42, .28);
  font: 700 13px/1 var(--heading); font-variant-numeric: tabular-nums;
  transition: left .18s ease-out, top .18s ease-out, opacity .35s ease, background-color .15s ease, transform .16s ease;
  animation: mk-pop .16s ease-out;
}
.bubble:hover { background: #154bbd; }
.bubble:focus-visible { outline: 3px solid #fff; outline-offset: 2px; box-shadow: 0 0 0 2px #0b1220, 0 6px 18px rgba(20, 28, 42, .3); }
.bubble.dragging { transition: none; cursor: grabbing; transform: scale(1.04); }
.bubble.faded { opacity: .35; }
.bubble.done { background: #226443; }
.bubble.done:hover { background: #1b5236; }
.bubble.failed { background: #a42d39; }
.bubble.failed:hover { background: #8d2430; }
.bubble.protected, .bubble.offline { background: #53647b; }
.bubble.protected:hover, .bubble.offline:hover { background: #445469; }
.bubble[hidden] { display: none; }
.ring { position: absolute; inset: -2px; width: 52px; height: 52px; transform: rotate(-90deg); pointer-events: none; }
.ring circle { fill: none; stroke-width: 3.5; }
.ring .track { stroke: rgba(255, 255, 255, .28); }
.ring .value { stroke: #fff; stroke-linecap: round; }
.ring.spin { animation: mk-spin 1s linear infinite; }
.percent { font-size: 13px; letter-spacing: -.02em; }
.recording-mark { display: grid; justify-items: center; gap: 4px; }
.recording-mark .dot { width: 10px; height: 10px; border-radius: 50%; background: #ff5a5f; box-shadow: 0 0 0 1.5px #fff; animation: mk-pulse 1.6s ease-in-out infinite; }
.recording-mark .time { font-size: 11px; letter-spacing: -.02em; }
.recording-mark .time.long { font-size: 9.5px; }
.count {
  position: absolute; top: -6px; right: -6px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px;
  display: grid; place-items: center; background: #fff; color: #205bd8; font: 700 11px/1 var(--heading);
  box-shadow: 0 1px 3px rgba(20, 28, 42, .3);
}

.panel {
  position: fixed; left: 0; top: 0; width: 300px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow: hidden auto;
  display: grid; gap: 12px; padding: 14px; pointer-events: auto; color: var(--ink); background: var(--surface);
  border: 1px solid var(--line); border-radius: 14px; font: 400 13px/1.4 var(--body); text-align: start; overscroll-behavior: contain;
  scrollbar-width: thin; animation: mk-rise .14s ease-out;
}
.panel[hidden] { display: none; }
.panel:focus { outline: none; }
.head { display: grid; grid-template-columns: 72px minmax(0, 1fr) 28px; gap: 10px; align-items: start; }
.thumb { position: relative; width: 72px; height: 44px; border-radius: 7px; overflow: hidden; background: var(--soft); display: grid; place-items: center; color: var(--muted); border: 1px solid var(--line); }
.thumb img, .thumb canvas { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.title { font: 700 14px/1.3 var(--heading); letter-spacing: -.01em; color: var(--ink); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.meta { margin-top: 2px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.icon-button { width: 28px; height: 28px; margin-block-start: -3px; margin-inline-end: -3px; display: grid; place-items: center; border-radius: 7px; color: var(--muted); }
.icon-button:hover { background: var(--tint); color: var(--blue); }

.formats, .qualities { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.format {
  min-height: 40px; padding: 0 10px; display: flex; align-items: center; gap: 7px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--surface); color: var(--ink); font-weight: 600; font-size: 13px;
}
.format small { font-size: 12px; font-weight: 400; color: var(--muted); }
.format .tick { margin-inline-start: auto; visibility: hidden; }
.format:hover { border-color: var(--blue); }
.format[aria-pressed="true"] { background: var(--tint); border-color: var(--blue); color: var(--blue); }
.format[aria-pressed="true"] small { color: inherit; }
.format[aria-pressed="true"] .tick { visibility: visible; }
.format:disabled { opacity: .5; cursor: default; border-color: var(--line); }
.chip {
  min-height: 34px; padding: 0 9px; display: flex; align-items: center; justify-content: space-between; gap: 6px; border: 1px solid var(--line); border-radius: 7px;
  background: var(--surface); color: var(--ink); font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap;
}
.chip small { font-size: 12px; font-weight: 400; color: var(--muted); }
.chip:hover { border-color: var(--blue); }
.chip[aria-pressed="true"] { background: var(--tint); border-color: var(--blue); color: var(--blue); }
.chip[aria-pressed="true"] small { color: inherit; }
.chip.wide { grid-column: 1 / -1; cursor: default; }
.chip.wide:hover { border-color: var(--blue); }
.skeleton { height: 34px; border-radius: 7px; background: var(--soft); animation: mk-breathe 1.2s ease-in-out infinite; }
.grow { min-width: 0; }
.checking { grid-column: 1 / -1; }
/* Arabic: the system Arabic font, no letter spacing, and room for the taller script. */
.panel[dir="rtl"] { --heading: "Segoe UI", Tahoma, "SF Arabic", "Geeza Pro", system-ui, sans-serif; --body: "Segoe UI", Tahoma, "SF Arabic", "Geeza Pro", system-ui, sans-serif; }
.title:lang(ar), .title[dir="auto"]:dir(rtl) { letter-spacing: 0; }
.panel[dir="rtl"] * { letter-spacing: 0; line-height: 1.5; text-transform: none; }
bdi.keep { white-space: nowrap; }
.sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
a.primary[aria-disabled="true"] { opacity: .6; pointer-events: none; }

.primary {
  min-height: 42px; width: 100%; padding: 0 16px; display: flex; align-items: center; justify-content: center; gap: 8px; border-radius: 8px; border: 0;
  background: var(--command); color: var(--on-command); font: 700 14px/1 var(--heading); text-decoration: none; cursor: pointer;
}
.primary:hover { background: var(--command-hover); }
.primary:disabled { opacity: .5; cursor: default; background: var(--command); }
.primary.stop, .primary.stop:disabled { background: #a42d39; color: #fff; }
.primary.stop:hover { background: #8d2430; }
.secondary {
  min-height: 40px; padding: 0 12px; display: flex; align-items: center; justify-content: center; gap: 7px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--surface); color: var(--ink); font-size: 13px; font-weight: 600; white-space: nowrap;
}
.secondary:hover { border-color: var(--blue); color: var(--blue); background: var(--tint); }
.pair { display: grid; grid-template-columns: 2fr 3fr; gap: 6px; }
button:focus-visible, a:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }

.status { display: grid; gap: 6px; }
.status-line { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.status-line .value { color: var(--blue); }
.status-sub { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 24px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.track { height: 4px; border-radius: 2px; background: var(--soft); overflow: hidden; box-shadow: inset 0 0 0 1px var(--line); }
.track span { display: block; height: 100%; background: var(--blue); border-radius: 2px; }
.track.waiting span { width: 34%; background: var(--waiting); animation: mk-slide 1.2s ease-in-out infinite; }
.panel[dir="rtl"] .track.waiting span { animation-name: mk-slide-rtl; }
.text-button { padding: 2px; font-size: 12.5px; font-weight: 600; color: var(--blue); border-radius: 4px; }
.text-button:hover { text-decoration: underline; }
.recording-line { display: flex; align-items: center; gap: 8px; font: 700 15px/1.2 var(--heading); font-variant-numeric: tabular-nums; }
.recording-line .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--rec); animation: mk-pulse 1.6s ease-in-out infinite; }
.recording-line small { margin-inline-start: auto; font: 400 12px/1 var(--body); color: var(--muted); }

.note { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 9px; align-items: start; }
.note strong { display: block; font: 700 14px/1.3 var(--heading); color: var(--ink); }
.note p { margin: 2px 0 0; font-size: 13px; line-height: 1.4; color: var(--muted); overflow-wrap: anywhere; }
.note.success svg { color: var(--success); }
.note.danger svg { color: var(--danger); }
.note.quiet svg { color: var(--muted); }
.inline-note { margin: 0; font-size: 12.5px; line-height: 1.35; color: var(--muted); }

.more { display: grid; gap: 4px; }
.more h2 { margin: 0 0 2px; font: 600 12px/1.3 var(--body); color: var(--muted); }
.rows { display: grid; gap: 2px; max-height: 150px; overflow: hidden auto; scrollbar-width: thin; }
.row { width: 100%; min-height: 38px; padding: 4px 8px; display: grid; gap: 1px; border-radius: 7px; text-align: start; border: 1px solid transparent; }
.row:hover { background: var(--soft); }
.row[aria-pressed="true"] { background: var(--tint); border-color: var(--blue); }
.row b { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row small { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.footer { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding-top: 10px; margin-top: -2px; border-top: 1px solid var(--line); }
.footer button { padding: 2px; font-size: 12.5px; font-weight: 600; color: var(--muted); border-radius: 4px; }
.footer button:hover { color: var(--blue); text-decoration: underline; }

@keyframes mk-pop { from { opacity: 0; transform: scale(.82); } to { opacity: 1; transform: none; } }
@keyframes mk-rise { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
@keyframes mk-spin { to { transform: rotate(270deg); } }
@keyframes mk-pulse { 50% { opacity: .35; } }
@keyframes mk-breathe { 50% { opacity: .5; } }
@keyframes mk-slide { from { transform: translateX(-100%); } to { transform: translateX(300%); } }
@keyframes mk-slide-rtl { from { transform: translateX(100%); } to { transform: translateX(-300%); } }
@media print { :host { display: none !important; } }
@media (prefers-reduced-motion: reduce) {
  .bubble, .panel, .ring.spin, .dot, .skeleton, .track.waiting span { animation: none !important; transition: none !important; }
}
`;

  /* Constructable sheets are not subject to the page's style-src, unlike a <style> tag. */
  function applyStyles(shadow) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      shadow.append(h('style', null, CSS));
    }
  }

  function ring() {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'ring');
    svg.setAttribute('viewBox', '0 0 52 52');
    svg.setAttribute('aria-hidden', 'true');
    const radius = 22.25;
    const circumference = 2 * Math.PI * radius;
    const circle = (name) => {
      const part = document.createElementNS(SVG, 'circle');
      part.setAttribute('class', name);
      part.setAttribute('cx', '26');
      part.setAttribute('cy', '26');
      part.setAttribute('r', String(radius));
      svg.append(part);
      return part;
    };
    circle('track');
    const value = circle('value');
    value.style.strokeDasharray = String(circumference);
    return {
      svg,
      set(fraction) {
        const spin = fraction === null;
        svg.classList.toggle('spin', spin);
        value.style.strokeDashoffset = String(circumference * (1 - (spin ? 0.26 : Math.max(0.01, Math.min(1, fraction)))));
      }
    };
  }

  /* In Arabic, every Latin run in the panel's text (a product name, 1080p, 412 MB, 43%) gets its own
     <bdi>, so its numbers and punctuation keep their order. Titles are left alone: they are dir="auto". */
  function isolateIn(node) {
    const strings = globalThis.MKStrings;
    if (!strings || !strings.isRtl()) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const texts = [];
    for (let current = walker.nextNode(); current; current = walker.nextNode()) texts.push(current);
    for (const text of texts) {
      if (text.parentElement?.closest('bdi, [dir="auto"]')) continue;
      const parts = strings.splitLatin(text.data);
      if (!parts.some((part) => part.latin)) continue;
      /* One wrapper, so a flex or grid parent still sees a single item and keeps its spacing. A run with a
         space in it (a product name, "412 MB") stays on one line. */
      text.replaceWith(h('span', null, ...parts.map((part) => (part.latin ? h('bdi', { dir: 'ltr', class: part.text.includes(' ') ? 'keep' : null }, part.text) : part.text))));
    }
  }

  root.MKUI = { h, icon, ring, applyStyles, isolateIn };
})(globalThis);
