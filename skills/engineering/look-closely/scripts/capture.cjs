#!/usr/bin/env node
// look-closely capture helper. CommonJS on purpose: a globally installed Playwright resolves
// through NODE_PATH for require(), not for import.
//
//   node capture.cjs shoot <url> --out <dir> --widths 1440,393 [--selector <css>] [--name <slug>]
//        [--scale 1] [--height 900] [--hide "<css>,<css>"] [--click <css>]... [--hover <css>]
//   node capture.cjs compose <figma.png> <render.png> <out-prefix> [--tile 800]
//   node capture.cjs check
//
// shoot   → <name>-<w>.png (clip of the selector, or full page) + <name>-<w>.json (measurements of
//           every visible element under it, and each ::before/::after that paints something: `size` only, no
//           position); store/theme/status/warnings as JSON on stdout
//           --hover runs after every --click. Without it the pointer leaves the page after the last click, so for
//           something that closes when the pointer leaves, --hover it (or its trigger) to keep it open.
//           Every shot asks for reduced motion and sends a desktop Chrome user agent, whatever the width.
// compose → <prefix>-diff.png (difference overlay: black = identical) and <prefix>-tile-NN.png
//           (Figma left | render right, native resolution); hot bands as JSON on stdout
// check   → exits 0 if this file can find a recent enough Playwright and launch its Chromium

const fs = require('fs');
const net = require('net');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

// Older ones ignore .filter({ visible }) without an error, and shoot a hidden twin of the section.
const { version } = require('playwright/package.json');
const [major, minor] = version.split('.').map(Number);
if (major === 1 && minor < 51) (console.error(`Playwright ${version} is too old: look-closely needs 1.51 or later`), process.exit(1));

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FLAGS = {
  shoot: ['out', 'widths', 'selector', 'name', 'scale', 'height', 'hide', 'click', 'hover'],
  compose: ['tile'],
  check: [],
};
const POSITIONAL = { shoot: 1, compose: 3, check: 0 }; // <url> | <figma.png> <render.png> <out-prefix>

// Strict on purpose: an ignored typo shoots the wrong widths, or the whole page, without saying so.
function args(argv, known, positional) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) {
      out._.push(argv[i]);
      continue;
    }
    const [key, ...inline] = argv[i].slice(2).split('=');
    if (!known.includes(key)) throw new Error(`unknown flag --${key} (known: ${known.map((f) => `--${f}`).join(' ')})`);
    const value = inline.length ? inline.join('=') : argv[++i];
    if (!value || (!inline.length && value.startsWith('--'))) throw new Error(`--${key} needs a value`);
    if (key === 'click') (out.click ??= []).push(value); // one per step, in order
    else if (key in out) throw new Error(`--${key} given twice`);
    else out[key] = value;
  }
  // `-widths 393`, or a selector with a space and no quotes, would otherwise be dropped and the defaults shot.
  if (out._.length > positional) throw new Error(`unexpected argument "${out._[positional]}": flags start with --, and a value with spaces needs quotes`);
  return out;
}

// Checked before launching: a 0 would loop forever, and a NaN would fail halfway through a run.
function positive(v, flag, whole = true) {
  const n = Number(v);
  if (!(n > 0) || (whole && !Number.isInteger(n))) throw new Error(`--${flag} needs a positive ${whole ? 'whole ' : ''}number, got "${v}"`);
  return n;
}

const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(u.hostname);

function reachable(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 1500 }, () => (s.destroy(), resolve(true)));
    s.on('error', () => resolve(false)).on('timeout', () => (s.destroy(), resolve(false)));
  });
}

// A dev server on the host is reachable from a container only as host.docker.internal, and
// `shopify theme dev` / `app dev` answer 400 unless Host is the address they bound to. Chromium
// refuses to override Host, so a tiny proxy rewrites it.
async function resolveOrigin(url) {
  const u = new URL(url);
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!isLocal(u) || (await reachable(u.hostname, port))) return { url, close: () => {} };
  if (!(await reachable('host.docker.internal', port)))
    throw new Error(`nothing listening on ${u.host} or host.docker.internal:${port} — is the dev server running?`);
  const server = http.createServer((req, res) => {
    const up = http.request(
      { host: 'host.docker.internal', port, path: req.url, method: req.method, headers: { ...req.headers, host: u.host } },
      (r) => (res.writeHead(r.statusCode, r.headers), r.pipe(res)),
    );
    up.on('error', (e) => (res.headersSent || res.writeHead(502), res.end(String(e))));
    // theme dev holds a hot-reload stream open: drop our side when the browser goes, or node never exits.
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const proxied = `http://127.0.0.1:${server.address().port}${u.pathname}${u.search}${u.hash}`;
  return { url: proxied, close: () => server.close() };
}

// Added to every page: which box clips an element, for the measurements and the crop alike.
function addBoxes() {
  const flat = /^(contents|inline)$/; // no box of its own
  window.__lookCloselyBoxes = {
    // The element around this one as drawn: past a shadow root, and through the slot it's shown in.
    parent(n) {
      do n = n.assignedSlot || n.parentNode || n.host; while (n && n.nodeType !== 1);
      return n;
    },
    // The parent, or for an absolute or fixed element its containing block. That can be an ancestor with a transform or
    // containment (forcePaint adds some), positioned or not. null is the page or the viewport.
    container(el, up = (n) => n.parentElement) {
      if (el.matches(':modal, :popover-open')) return null; // drawn over the page, so nothing around it clips it
      const { position } = getComputedStyle(el);
      let box = up(el);
      if (!/^(absolute|fixed)$/.test(position)) return box;
      for (; box; box = up(box)) {
        const cs = getComputedStyle(box);
        if (position === 'absolute' && cs.position !== 'static') break;
        if (flat.test(cs.display)) continue;
        if (['transform', 'translate', 'rotate', 'scale', 'perspective', 'filter', 'backdropFilter'].some((k) => cs[k] !== 'none')) break;
        if (/layout|paint|strict|content/.test(cs.contain) || /transform|translate|rotate|scale|perspective|filter|contain/.test(cs.willChange)) break;
      }
      return box;
    },
    clips(box, axis) {
      const cs = getComputedStyle(box);
      return !flat.test(cs.display) && (cs[`overflow${axis}`] !== 'visible' || /paint|strict|content/.test(cs.contain));
    },
    // Where a clipping box lets things through, as drawn: its client sizes are as written, before any transform.
    inside(box) {
      const r = box.getBoundingClientRect();
      const [sx, sy] = [box.offsetWidth ? r.width / box.offsetWidth : 1, box.offsetHeight ? r.height / box.offsetHeight : 1]; // an <svg> has none
      const [left, top] = [r.left + box.clientLeft * sx, r.top + box.clientTop * sy];
      return { left, top, right: left + box.clientWidth * sx, bottom: top + box.clientHeight * sy };
    },
  };
}

// Added to every page, before its own scripts. A full-page shot makes Chromium resize the page to 1x1 and back, across the
// theme's breakpoints, and themes close menus, modals and accordions on that. These listeners come first, so they can stop it.
function addHold() {
  const stop = (e) => { if (window.__lookCloselyShooting) e.stopImmediatePropagation(); };
  for (const target of [window, window.visualViewport]) target?.addEventListener('resize', stop, true);
  const { matchMedia } = window;
  window.matchMedia = (query) => {
    const list = matchMedia.call(window, query);
    list.addEventListener('change', stop);
    return list;
  };
}

// Runs in the page: visible elements under root, with the values a design spec states, and the fonts they
// name that aren't what the browser painted.
function measure(root) {
  const r0 = root.getBoundingClientRect();
  const px = (v) => Math.round(parseFloat(v) * 10) / 10;
  const x = document.createElement('canvas').getContext('2d');
  // SPEC.md holds hex, so convert here rather than leave the arithmetic to whoever compares them.
  // Translucent ones become #rrggbb/75%, one token, the way Figma states them.
  // color-mix() and relative colours compute to color(srgb 0.07 0.2 0.34 / 0.5): the same channels, as 0–1.
  const byte = (v) => Math.min(255, Math.max(0, Math.round(v * 255) || 0)); // out of gamut is clamped; `none` is 0
  // The canvas turns any other format (oklch, lab, display-p3) into that one, without touching the page.
  const srgb = (c) => {
    x.fillStyle = '#000';
    x.fillStyle = `color(from ${c} srgb r g b / alpha)`; // ignored if it can't be read
    return x.fillStyle.startsWith('color(') ? x.fillStyle : c;
  };
  const hex = (c) =>
    c
      .replace(/(?:ok)?l(?:ab|ch)\([^)]*\)|color\((?!srgb )[^)]*\)/g, srgb)
      .replace(/color\(srgb ([\w.+-]+) ([\w.+-]+) ([\w.+-]+)(?: \/ ([\d.e+-]+))?\)/g, (_, r, g, b, a) => `rgba(${[r, g, b].map(byte).join(', ')}${a === undefined ? '' : `, ${a}`})`)
      .replace(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.e+-]+))?\)/g, (_, r, g, b, a) =>
        '#' + [r, g, b].map((v) => (+v).toString(16).padStart(2, '0')).join('') + (a === undefined ? '' : `/${Math.round(a * 100)}%`));
  const clear = (c) => /^rgba\(.*, 0\)$|\/ 0\)$/.test(c); // alpha 0, however it's written. Not rgb(0, 0, 0): that's black
  const fonts = new Set();
  const generic = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|math|emoji|ui-[a-z-]+)$/; // a keyword, not a font
  // Notes a font the JSON is about to name that isn't what painted the text.
  const checkFont = (cs, text) => {
    const bare = (f) => f.replace(/"/g, '').toLowerCase();
    const first = cs.fontFamily.split(',')[0];
    if (generic.test(first)) return;
    const name = first.replace(/"/g, '');
    const faces = [...document.fonts].filter((f) => bare(f.family) === bare(first));
    const loaded = faces.filter((f) => f.status === 'loaded');
    // Letters and digits as painted: an arrow or a star comes from a fallback in the design too.
    const cased = { uppercase: 'toUpperCase', lowercase: 'toLowerCase' }[cs.textTransform];
    const chars = [...new Set(cased ? text[cased]() : text)].filter((c) => /[\p{L}\p{N}]/u.test(c)).join('');
    const slant = (style) => (style.startsWith('normal') ? '' : ' italic');
    const fits = (f) => {
      const [min, max = min] = f.weight.split(' ').map((w) => ({ normal: 400, bold: 700 })[w] ?? +w); // a range, for a variable font
      return min <= cs.fontWeight && cs.fontWeight <= max && slant(f.style) === slant(cs.fontStyle);
    };
    const width = (behind) => ((x.font = `${cs.fontStyle} ${cs.fontWeight} 72px ${first}, ${behind}`), x.measureText(chars).width);
    if (faces.length && !loaded.length) fonts.add(`${name} (failed to load)`);
    // If it paints every character, the font behind it makes no difference to the width.
    else if (width('monospace') !== width('serif')) fonts.add(loaded.length ? `${name} (didn't paint "${text.slice(0, 20)}")` : `${name} (not installed)`);
    // CSS can ask for 500 with only 400 loaded: the browser paints 400, or fakes a bold or an italic.
    else if (loaded.length && !loaded.some(fits)) fonts.add(`${name} ${cs.fontWeight}${slant(cs.fontStyle)} (loaded: ${loaded.map((f) => f.weight + slant(f.style)).join(', ')})`);
  };
  // What a box paints, and the type in it: an element's own, or a pseudo-element's.
  const paint = (cs) => {
    const p = {};
    if (!clear(cs.backgroundColor)) p.bg = hex(cs.backgroundColor);
    const borders = ['Top', 'Right', 'Bottom', 'Left'].map((s) => (parseFloat(cs[`border${s}Width`]) > 0 ? `${cs[`border${s}Width`]} ${cs[`border${s}Style`]} ${cs[`border${s}Color`]}` : '0'));
    if (borders.some((b) => b !== '0')) p.border = hex(new Set(borders).size === 1 ? borders[0] : borders.join(' | ')); // top | right | bottom | left
    if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) p.outline = hex(`${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}`);
    const images = ['background', 'mask'].filter((k) => cs[`${k}Image`] !== 'none');
    if (images.length) p.image = images.join(' + ');
    // Themes leave shadows switched on at 0% or 0px, on nearly every button and card. Those paint nothing.
    const shadows = cs.boxShadow.split(/, (?![^(]*\))/).filter((s) => {
      const [color] = s.match(/^[^)]*\)/) ?? [];
      return color && !clear(color) && /[1-9]/.test(s.slice(color.length));
    });
    if (shadows.length) p.shadow = hex(shadows.join(', '));
    return p;
  };
  const type = (cs, text, color) => {
    if (text) checkFont(cs, text);
    return {
      text: text.slice(0, 40),
      font: `${cs.fontFamily.split(',')[0].replace(/"/g, '')} ${cs.fontWeight} ${px(cs.fontSize)}/${px(cs.lineHeight) || cs.lineHeight}`,
      ...(cs.letterSpacing !== 'normal' && { tracking: cs.letterSpacing }),
      ...(cs.textTransform !== 'none' && { case: cs.textTransform }),
      color,
      align: cs.textAlign,
    };
  };
  const dim = (opacity) => opacity < 1 && { opacity: `${Math.round(opacity * 100)}%` };
  const round = (cs) => /[1-9]/.test(cs.borderRadius) && { radius: cs.borderRadius };
  const out = [];
  const outside = new Set(); // measured, but not in the crop: a menu that opens below its header
  // The part of the page each element's clipping boxes let through, as left, top, right, bottom. What's in a closed
  // accordion, or a carousel's far cards, keeps its size but can't be seen.
  const windows = new Map();
  const texts = (el) => [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
  // `contents` leaves an element no box, but text directly in it is painted.
  const textBox = (el) => {
    const range = document.createRange();
    const own = texts(el);
    if (own.length) (range.setStartBefore(own[0]), range.setEndAfter(own.at(-1)));
    return range.getBoundingClientRect();
  };
  const boxed = (el) => { while (getComputedStyle(el).display === 'contents') el = el.parentElement; return el; };
  const boxes = window.__lookCloselyBoxes;
  const thin = ([left, top, right, bottom]) => right - left <= 1 || bottom - top <= 1; // how screen-reader-only text is hidden
  let filled = false; // whether anything inside root can be seen
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (out.length >= 400) break;
    const cs = getComputedStyle(el);
    const contents = cs.display === 'contents';
    const r = contents ? textBox(el) : el.getBoundingClientRect();
    const [left, top, right, bottom] = windows.get(boxes.container(el)) ?? [-Infinity, -Infinity, Infinity, Infinity];
    const clips = (axis) => el !== document.body && boxes.clips(el, axis); // the page's own overflow belongs to the viewport
    const own = boxes.inside(el);
    const inner = [
      clips('X') ? Math.max(left, own.left) : left,
      clips('Y') ? Math.max(top, own.top) : top,
      clips('X') ? Math.min(right, own.right) : right,
      clips('Y') ? Math.min(bottom, own.bottom) : bottom,
    ];
    windows.set(el, inner);
    if (thin([left, top, right, bottom]) || Math.min(r.right, right) - Math.max(r.left, left) < 0.5 || Math.min(r.bottom, bottom) - Math.max(r.top, top) < 0.5) continue;
    // checkVisibility also covers a transparent parent and a closed <details>; a 1x1 box is screen-reader-only text.
    if (r.width < 1 || r.height < 1 || (r.width <= 1 && r.height <= 1) || (contents && cs.visibility !== 'visible') || !boxed(el).checkVisibility({ opacityProperty: true, visibilityProperty: !contents })) continue;
    if (el !== root) filled = true;
    // A field's text is its value or placeholder, not a child node.
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/^(checkbox|radio|range|color|file|image)$/.test(el.type);
    const typed = field && (el.type === 'password' && el.value ? '•'.repeat(8) : el.value); // a password never reaches the JSON
    // A floating label hides the placeholder and shows its own text instead.
    const hint = field && !el.value && el.placeholder && getComputedStyle(el, '::placeholder');
    const hinted = hint && hint.opacity !== '0' && !clear(hint.webkitTextFillColor);
    const ownText = thin(inner) ? '' : field ? el.selectedOptions?.[0]?.text || typed || (hinted ? el.placeholder : '') : texts(el).map((n) => n.textContent).join('').trim();
    const media = /^(IMG|SVG|PICTURE|VIDEO|BUTTON|A|INPUT|SELECT|TEXTAREA)$/i.test(el.tagName);
    const painted = contents ? {} : paint(cs);
    // A transparent wrapper still carries the design's gap, padding and margins, which can be negative.
    const spaced = ['rowGap', 'columnGap', ...['Top', 'Right', 'Bottom', 'Left'].flatMap((s) => [`padding${s}`, `margin${s}`])].some((k) => px(cs[k])); // NaN for a `normal` gap
    const name = el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '');
    // Opacity dims everything inside it and isn't in any colour here: Figma states it on the layer.
    let opacity = 1;
    let drawn = new DOMMatrix();
    for (let n = el; n; n = boxes.parent(n)) {
      const ns = getComputedStyle(n);
      opacity *= ns.opacity;
      if (/^(contents|inline)$/.test(ns.display)) continue; // transforms don't apply
      const [sx, sy = sx] = ns.scale === 'none' ? [1] : ns.scale.split(' ').map(Number);
      if (sx !== 1 || sy !== 1 || ns.transform !== 'none') drawn = new DOMMatrix().scale(sx, sy).multiply(new DOMMatrix(ns.transform)).multiply(drawn);
    }
    // The box is as drawn, but the font and every CSS length are as written. Lengths of the axes, so a rotation or a flip is 1.
    const scales = [Math.hypot(drawn.a, drawn.b), Math.hypot(drawn.c, drawn.d)].map((n) => Math.round(n * 100) / 100);
    const scaled = scales.some((n) => Math.abs(n - 1) > 0.01) && { scale: scales[0] === scales[1] ? scales[0] : scales };
    // Buttons and cards often draw their border, fill or shadow here. There's no box to ask for, only the CSS size.
    const pseudos = (thin(inner) ? [] : ['::before', '::after']).flatMap((which) => {
      const ps = getComputedStyle(el, which);
      if (/^(none|normal)$/.test(ps.content) || ps.display === 'none' || ps.visibility !== 'visible' || ps.opacity === '0') return [];
      const text = (ps.content.match(/^"((?:[^"\\]|\\.)*)"/)?.[1] ?? '').trim(); // not the alt text after a slash: "→" / "Next"
      const own = { ...paint(ps), ...(/url\(/.test(ps.content) && { image: 'content' }) };
      const sum = (...keys) => (ps.boxSizing === 'border-box' ? 0 : keys.reduce((n, k) => n + parseFloat(ps[k]), 0));
      const size = [ // NaN for an inline one, whose size is auto
        px(parseFloat(ps.width) + sum('paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth')),
        px(parseFloat(ps.height) + sum('paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth')),
      ];
      if ((!text && !Object.keys(own).length) || size.some((n) => n < 1)) return [];
      return [{ el: name + which, ...scaled, ...(!size.some(Number.isNaN) && { size }), ...(text && type(ps, text, hex(ps.webkitTextFillColor))), ...dim(opacity * ps.opacity), ...own, ...round(ps) }];
    });
    const rounded = round(cs) && (clips('X') || clips('Y')); // the corners show on what it clips
    if (!ownText && !media && !Object.keys(painted).length && !spaced && !rounded && el !== root) {
      out.push(...pseudos);
      continue;
    }
    // By its centre: grids and badges overhang by a few px everywhere. Off the page altogether is a closed drawer.
    if (root !== document.body && (ownText || media || Object.keys(painted).length)) {
      const [cx, cy] = [(Math.max(r.left, left) + Math.min(r.right, right)) / 2, (Math.max(r.top, top) + Math.min(r.bottom, bottom)) / 2];
      const within = (b, x, y) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
      if (!within(r0, cx, cy) && within({ left: 0, top: 0, right: document.documentElement.scrollWidth, bottom: document.documentElement.scrollHeight }, cx + scrollX, cy + scrollY)) outside.add(name);
    }
    const m = {
      el: name,
      box: [r.left - r0.left, r.top - r0.top, r.width, r.height].map(px),
      ...scaled,
    };
    if (ownText || field) {
      let color = hex((hinted ? hint : cs).webkitTextFillColor); // the same as `color` unless a theme sets it
      if (hinted && hint.opacity < 1) color = color.replace(/(?:\/(\d+)%)?$/, (_, a = 100) => `/${Math.round(a * hint.opacity)}%`);
      Object.assign(m, type(hinted ? hint : cs, ownText, color));
    }
    Object.assign(m, dim(opacity));
    if (contents) { // its padding, margin and radius aren't painted
      out.push(m, ...pseudos);
      continue;
    }
    Object.assign(m, painted, round(cs));
    const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(px);
    if (pad.some(Boolean)) m.pad = pad.join(' ');
    const margin = [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].map(px);
    if (margin.some(Boolean)) m.margin = margin.join(' ');
    if (/flex|grid/.test(cs.display) && cs.gap !== 'normal') m.gap = cs.gap;
    out.push(m, ...pseudos);
  }
  return { rows: out, fonts: [...fonts], outside: [...outside], filled };
}

// What hide() in the capture marks: things its inline styles can't reach.
const HIDDEN =
  '[data-look-closely-hidden]::backdrop{display:none!important}' +
  '[data-look-closely-no-before]::before,[data-look-closely-no-after]::after{opacity:0!important;transition:none!important}';

// Runs in the page: where each carousel sits, root included, whether it moves by scroll or by transform.
function rails(root) {
  return [root, ...root.querySelectorAll('*')]
    .filter((e) => e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX !== 'visible')
    .map((e) => [e.scrollLeft, e.firstElementChild?.getBoundingClientRect().left].map(Math.round))
    .join();
}

// Runs in the page: a shot reaches past the viewport, where content-visibility:auto blocks skip
// painting. Force them (only `auto`: `hidden`/until-found must stay hidden), but keep the containment
// `auto` gave them, or an absolute badge leaves its card and clipped overflow shows.
function forcePaint(root) {
  // Ancestors too: a click can scroll the target off screen, and an `auto` box around it then stops painting it.
  const around = [];
  for (let n = root; (n = window.__lookCloselyBoxes.parent(n)); ) around.push(n);
  for (const el of [...around, root, ...root.querySelectorAll('*')]) {
    const { contentVisibility, contain } = getComputedStyle(el);
    if (contentVisibility !== 'auto') continue;
    const tokens = contain.split(' ').filter((t) => t !== 'none');
    // `strict` and `content` already include all three, and can't be combined with other tokens.
    const kept = /^(strict|content)$/.test(contain) ? contain : [...new Set([...tokens, 'layout', 'style', 'paint'])].join(' ');
    el.style.setProperty('contain', kept, 'important');
    el.style.setProperty('content-visibility', 'visible', 'important');
  }
}

// Runs in the page: the shot is taken with the page scrolled, so a sticky child would be caught at its stuck
// offset, not its place in the layout. `isolation` keeps the stacking context sticky gave it.
function unstick(root) {
  for (const el of [root, ...root.querySelectorAll('*')])
    if (getComputedStyle(el).position === 'sticky')
      for (const [k, v] of [['position', 'relative'], ['inset', 'auto'], ['isolation', 'isolate']]) el.style.setProperty(k, v, 'important');
}

// Runs in the page: false if fonts are still loading after 10s. The two frames let the browser request a
// font that a state has only just put on the page.
async function fontsReady() {
  for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
  return Promise.race([document.fonts.ready.then(() => true), new Promise((r) => setTimeout(r, 10000, false))]);
}

// Runs in the page: waits up to 5s for each image under root, CSS backgrounds and masks included, and returns the
// ones that never painted.
async function missingImages(root) {
  const seen = (i) => i.checkVisibility({ visibilityProperty: true }) && // not opacity: themes fade images in on load
    (i.currentSrc || i.src);
  const imgs = [root, ...root.querySelectorAll('img')].filter((i) => i.tagName === 'IMG' && seen(i));
  await Promise.all(imgs.filter((i) => !i.complete).map((i) => new Promise((r) => {
    i.addEventListener('load', r);
    i.addEventListener('error', r);
    setTimeout(r, 5000);
    i.loading = 'eager';
  })));
  const painted = (ps) => !/^(none|normal)$/.test(ps.content) && ps.display !== 'none' && ps.visibility === 'visible';
  const styles = [root, ...root.querySelectorAll('*')].filter((e) => e.checkVisibility({ visibilityProperty: true }))
    .flatMap((e) => [getComputedStyle(e), ...['::before', '::after'].map((which) => getComputedStyle(e, which)).filter(painted)]);
  // data: can't fail to arrive, and neither can an SVG mask in the page itself (#id). One in another file can (masks.svg#id).
  const bare = (u) => u.split('#')[0];
  const urls = new Set(styles.flatMap((cs) => [...`${cs.backgroundImage} ${cs.maskImage} ${cs.content}`.matchAll(/url\("((?!data:|#)[^"]+)"\)/g)].map((m) => m[1])).filter((u) => bare(u) !== bare(location.href)));
  for (const v of [root, ...root.querySelectorAll('video')]) if (v.poster && v.checkVisibility({ visibilityProperty: true })) urls.add(v.poster);
  const lost = await Promise.all([...urls].map((src) => new Promise((r) => {
    Object.assign(new Image(), { onload: () => r(), onerror: () => r(src), src });
    setTimeout(r, 5000, src);
  })));
  return [...imgs.filter((i) => !i.complete || !i.naturalWidth).map((i) => i.currentSrc || i.src), ...lost.filter(Boolean)]
    .map((u) => u.split('/').pop().split('?')[0].slice(0, 60));
}

async function shoot(o) {
  const [url] = o._;
  if (!url || !o.out || !o.widths) throw new Error('shoot needs <url>, --out <dir> and --widths <px>[,<px>]');
  fs.mkdirSync(o.out, { recursive: true });
  const widths = o.widths.split(',').map((w) => positive(w, 'widths'));
  const height = positive(o.height ?? 900, 'height');
  const scale = positive(o.scale ?? 1, 'scale', false);
  const name = o.name || 'capture';
  if (/[\\/]/.test(name)) throw new Error(`--name is a file name, not a path: ${name}`); // or the cleanup below deletes outside --out
  // A retry into the same dir must never report the last run's files as this run's.
  const discard = (shot, w) => {
    for (const ext of ['png', 'json']) fs.rmSync(path.join(o.out, `${name}-${w}.${ext}`), { force: true });
    delete shot.png;
  };
  for (const w of widths) discard({}, w);
  const origin = await resolveOrigin(url);
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  const meta = { url, widths, scale, shots: [] };
  try {
    const capture = async (page, shot, width) => {
      // What the page fetches (recommendations on scroll, a cart drawer on click) isn't there until it arrives. Not
      // other origins, or the pixels Shopify runs in iframes: analytics and chat widgets never go quiet.
      const [pending, late, loading] = [new Set(), new Set(), new Set()]; // `loading` is what holds up the load event
      page.on('request', (r) => /^(fetch|xhr)$/.test(r.resourceType()) && r.frame() === page.mainFrame() && pending.add(r));
      page.on('request', (r) => /^(document|stylesheet|script|image|font|media)$/.test(r.resourceType()) && loading.add(r));
      for (const done of ['requestfinished', 'requestfailed']) page.on(done, (r) => [pending, late, loading].forEach((set) => set.delete(r)));
      const quiet = async (seconds) => {
        const own = () => [...pending].filter((r) => new URL(r.url()).origin === new URL(page.url()).origin);
        for (let i = 0; i < seconds * 4 && own().length && (await stayed(page)); i++) await page.waitForTimeout(250);
        for (const r of own()) (pending.delete(r), late.add(r)); // or the next wait repeats this one for a long poll
      };
      const res = await page.goto(origin.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      // One image or third-party script that never answers holds up `load` for good: carry on, and name it below.
      await page.waitForLoadState('load', { timeout: 30000 }).catch(() => loading.forEach((r) => late.add(r)));
      shot.status = res && res.status();
      await page.evaluate(() => { window.__lookClosely = true; }); // gone if the page reloads, or a click loads a new one
      Object.assign(shot, await page.evaluate(() => ({ shop: window.Shopify?.shop, theme: window.Shopify?.theme && `${Shopify.theme.name} (${Shopify.theme.id})` })));
      const [asked, landed] = [new URL(origin.url), new URL(page.url())];
      const gate = (u) => /\/password\/?$/.test(u.pathname);
      const locked = gate(landed) && !gate(asked); // asked for, it's the password template: a design like any other
      if (shot.status >= 400) shot.warnings.push(`HTTP ${shot.status}`);
      if (locked) shot.warnings.push('landed on the store password page, not the page you asked for');
      const place = (u) => u.pathname.replace(/\/$/, ''); // not the origin: myshopify.com redirects to the store's own domain
      // Off a local server is different: the hosted store doesn't have your edits.
      const moved = !locked && (place(asked) !== place(landed) || (isLocal(asked) && !isLocal(landed)));
      if (moved) shot.warnings.push(`redirected to ${landed.origin === asked.origin ? landed.pathname : landed.href}, not the page you asked for`);
      // Shopify adds parameters of its own, so only the ones asked for count: ?view= picks the template.
      // Not preview_theme_id: Shopify may swap it for a cookie, and `theme` above is the check that it took.
      const dropped = [...asked.searchParams].filter(([k, v]) => k !== 'preview_theme_id' && !landed.searchParams.getAll(k).includes(v)).map(([k]) => k);
      if (!locked && !moved && dropped.length) shot.warnings.push(`the page dropped ?${dropped.join(', ?')} from the URL (a redirect or a script): it may not be the page you asked for`);
      const themeId = await page.evaluate(() => window.Shopify?.theme?.id);
      const wanted = asked.searchParams.get('preview_theme_id');
      const swapped = Boolean(wanted && (themeId || shot.shop) && String(themeId) !== wanted);
      if (swapped) shot.warnings.push(`asked for theme ${wanted}, but ${themeId ? `the store served ${themeId}: deleted, or a wrong id?` : "the page doesn't say which theme it is"}`);
      // A myshopify.com address names its store, and `shop` is always one, even on the store's own domain.
      const elsewhere = Boolean(shot.shop && /\.myshopify\.com$/.test(asked.hostname) && shot.shop.toLowerCase() !== asked.hostname);
      if (elsewhere) shot.warnings.push(`asked for ${asked.hostname}, but ${shot.shop} answered: a different store, or a renamed one. If it's the right one, use that address`);
      if (!shot.shop) shot.warnings.push('no Shopify.shop on the page: error or password page?');
      // Nothing worth shooting, and a click would time out or press the wrong button. A 404 can be the design.
      if (locked || (shot.status >= 400 && shot.status !== 404)) {
        return;
      }
      const steps = [...(o.click || []).map((sel) => ['click', sel]), ...(o.hover ? [['hover', o.hover]] : [])];
      // The same selector can press a different control there, on a store with live data.
      if (steps.length && (moved || dropped.length || swapped || elsewhere || !shot.shop)) {
        shot.warnings.push('no --click or --hover was run, because this looks like the wrong page: nothing captured or measured');
        return;
      }
      // Applied to the pop-up and all its children: a child can undo an inherited value, then paint or take the click.
      const gone = 'visibility:hidden!important;pointer-events:none!important;';
      const css =
        '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;caret-color:transparent!important}' +
        'html{scrollbar-width:none!important}::-webkit-scrollbar{display:none!important}' + HIDDEN;
      // One bad selector would void the whole CSS rule and leave every pop-up in the shot.
      if (o.hide) await page.evaluate((s) => void document.querySelector(s), o.hide).catch(() => { throw new Error(`--hide is not a valid selector list: ${o.hide}`); });
      await page.addStyleTag({ content: css + (o.hide ? `${o.hide}{opacity:0!important;${gone}& *{${gone}}}` : '') });
      // Scroll the page through so lazy images and content-visibility:auto sections paint.
      // Infinite scroll grows as we go, so stop after 60 steps (about 12s, 43,000px at the default height).
      const endless = await page.evaluate(async () => {
        const step = innerHeight * 0.8;
        let left = 60;
        for (let y = 0; y < document.body.scrollHeight && left; y += step, left--) (scrollTo(0, y), await new Promise((r) => setTimeout(r, 200)));
        scrollTo(0, 0);
        await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 5000))]);
        await Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => (i.addEventListener('load', r), i.addEventListener('error', r), setTimeout(r, 5000)))));
        return !left;
      });
      await quiet(5);
      const target = o.selector ? page.locator(o.selector).filter({ visible: true }).first() : page.locator('body');
      // Moves the page, so it runs before the pointer does: any later and a hover is lost, or lands on a neighbour.
      const prepare = async (scroll) => {
        if (!(await target.count())) return false;
        await target.evaluate(forcePaint);
        await target.evaluate(unstick);
        if (scroll && o.selector) await target.scrollIntoViewIfNeeded();
        return true;
      };
      const prepared = await prepare(true);
      // States: real pointer events, in order (a synthetic element.click() under-reports effects).
      // A modal <dialog> keeps the rest of the page inert however well it's hidden: every step would time out.
      if (steps.length && o.hide && (await page.evaluate((s) => {
        const open = (n) => n.matches?.(':modal') || (n.shadowRoot && open(n.shadowRoot)) || [...n.children].some(open);
        return [...document.querySelectorAll(s)].some(open);
      }, o.hide))) {
        shot.warnings.push('--hide covers an open modal <dialog>, which blocks clicks on the page behind it even when hidden. Take it out of --hide and close it with a --click step first: nothing captured or measured');
        return;
      }
      // A locator that's still waiting when another page loads finds its match there, and clicks it. An element can't leave its page.
      const perform = async (act, sel) => {
        for (const until = Date.now() + 30000; await stayed(page); ) {
          const el = await page.locator(sel).filter({ visible: true }).first().elementHandle({ timeout: Math.max(1000, until - Date.now()) });
          if (!(await el.evaluate(() => window.__lookClosely === true))) return;
          // The page may redraw or hide this one while we wait, so look it up again. A trial doesn't click: nothing is clicked twice.
          const ready = await el[act]({ trial: true, timeout: 5000 }).then(() => true, (e) => { if (Date.now() > until) throw e; });
          if (ready) return el[act]();
        }
      };
      for (const [act, sel] of steps) {
        // Once a click has left the page, the next step would act on the wrong page, or time out looking for its target.
        if (!(await stayed(page))) break;
        await perform(act, sel).catch(async (e) => { if (await stayed(page)) throw e; });
      }
      if (steps.length) {
        if (!o.hover) await page.mouse.move(-1, -1); // or whatever was clicked is shot in its hover style
        if (await stayed(page)) await page.waitForTimeout(800);
        await quiet(10);
        if (!(await stayed(page))) return;
        await prepare(!prepared && !o.hover); // for what the state revealed, such as a modal
      }
      if (endless) shot.warnings.push('stopped scrolling after 60 steps (infinite scroll or a very long page): anything lower may be unpainted');
      const file = path.join(o.out, `${name}-${width}.png`);
      let missing;
      // The wait, a late image and a finished transition can each bring in more text, and with it a new font.
      const settle = async () => {
        if (!(await page.evaluate(fontsReady))) return false;
        await page.waitForTimeout(o.selector ? 1500 : 1000);
        // The CSS above stops CSS animations. Finish script-driven ones, or cancel them if endless, and transitions:
        // that fires transitionend, which a script may be waiting for before it shows the next panel, or adds an image.
        const finish = () => page.evaluate(async () => {
          for (const a of document.getAnimations()) try { a.finish(); } catch { a.cancel(); }
          for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame); // for those scripts to run
        });
        await finish();
        await quiet(5); // scrolling to the target, or a transition's end, can fetch what goes in it
        missing = await target.evaluate(missingImages);
        await finish(); // an image that has just loaded may be fading in
        // From here a slideshow that moves on jumps to its next slide: nothing is shot halfway through a fade.
        await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important}' });
        return page.evaluate(fontsReady);
      };
      const found = await target.count();
      const boxless = found && (await target.evaluate((t) => getComputedStyle(t).display === 'contents'));
      const settled = found && !boxless && (await settle());
      if (late.size) shot.warnings.push(`still loading: ${[...late].slice(0, 3).map((r) => new URL(r.url())).map((u) => (u.origin === new URL(page.url()).origin ? '' : u.host) + u.pathname).join(', ')}. The shot may show a placeholder`);
      if (!found) {
        const shown = await page.locator(o.selector).evaluateAll((all) => all.map((e) => e.checkVisibility({ visibilityProperty: true })));
        const why = !shown.length ? `nothing on the page matches ${o.selector}` : `${o.selector} is on the page but ${shown.some(Boolean) ? '0px tall or wide' : 'hidden'}`;
        shot.warnings.push(`${why}: nothing captured or measured`);
      } else if (boxless) shot.warnings.push(`${o.selector || 'body'} is display: contents, so it has no box of its own: nothing captured or measured. Point --selector at the element inside it`);
      else if (!settled) shot.warnings.push('web fonts still loading after 10s: nothing captured or measured');
      else {
        if (missing.length) shot.warnings.push(`${missing.length} image(s) not loaded: ${missing.slice(0, 5).join(', ')}`);
        // Measure before the screenshot: taking it fires a resize, and some carousels re-scroll on resize.
        const { rows, fonts, outside, filled } = await target.evaluate(measure);
        if (!rows.length) shot.warnings.push('nothing visible in the target (transparent?): the PNG is blank');
        if (rows.length >= 400) shot.warnings.push('measurements capped at 400 elements: narrow --selector');
        // The target's own box always measures, so an empty one never shows up as zero rows.
        // A 1x1 child is a label for screen readers, on an icon button say: not content that failed to show.
        const hollow = !filled && (await target.evaluate((t) => ![...t.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && [...t.querySelectorAll('*')].some((e) => {
          const { width, height } = e.getBoundingClientRect();
          return !(width && height && width <= 1 && height <= 1);
        })));
        // An app block with nothing to show can leave only a padded wrapper, with no children to look at.
        const bare = rows.length === 1 && !['bg', 'image', 'border', 'outline', 'shadow'].some((k) => k in rows[0]) &&
          (await target.evaluate((t) => !t.childElementCount && !t.shadowRoot && !t.textContent.trim() && !/^(img|svg|picture|video|canvas|iframe|embed|object|input|select|textarea|button)$/i.test(t.tagName)));
        // querySelectorAll stops at a shadow root, so a web component's content is painted but never measured. Nor is an iframe's (reviews, video).
        const shadowed = await target.evaluate((t) => [...new Set([t, ...t.querySelectorAll('*')]
          .filter((e) => (e.shadowRoot?.childElementCount || (e.tagName === 'IFRAME' && e.clientWidth > 1 && e.clientHeight > 1)) && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
          .map((e) => e.tagName.toLowerCase()))]);
        if (shadowed.length) shot.warnings.push(`content inside a shadow root or iframe is in the PNG but not in the JSON: ${shadowed.slice(0, 5).join(', ')}. Numbers can't check it, so the reader's word stands there`);
        if ((hollow && !rows.slice(1).some((r) => r.text)) || bare) shot.warnings.push('nothing inside the target is visible (hidden, transparent or 0px): a reveal that never ran? The PNG shows an empty box');
        fs.writeFileSync(path.join(o.out, `${name}-${width}.json`), JSON.stringify(rows, null, 1));
        if (fonts.length) shot.warnings.push(`font not painted as the JSON names it: ${fonts.slice(0, 5).join(', ')}. Trust the PNG for that text`);
        if (outside.length) shot.warnings.push(`outside the target's box, so in the JSON but not in the PNG: ${outside.slice(0, 5).join(', ')}. If the design shows it, shoot it with a --selector of its own`);
        const before = await target.evaluate(rails);
        // Clip from the page instead of an element screenshot: element screenshots scroll
        // inner rails/carousels. Fixed/sticky chrome outside the target is hidden so it can't
        // land on top of the crop.
        const clip = o.selector && (await target.evaluate((t, css) => {
          // contains() stops at a shadow root, and the target can be inside one, or slotted into one.
          const up = (n) => n.assignedSlot || n.parentNode || n.host;
          const within = (a, b) => { for (let n = b; n; n = up(n)) if (n === a) return true; return false; };
          const hide = (root) => {
            const mark = (el, name) => {
              el.setAttribute(`data-look-closely-${name}`, '');
              // The page's own CSS doesn't reach into a shadow root.
              if (root.host) root.append(Object.assign(document.createElement('style'), { textContent: css }));
            };
            for (const el of root.querySelectorAll('*')) {
              if (within(t, el)) continue;
              if (el.shadowRoot) hide(el.shadowRoot); // chat widgets live in one, and so can the target
              for (const which of ['before', 'after']) { // a scrim is often one, on <body> or a wrapper of the target
                const ps = getComputedStyle(el, `::${which}`);
                if (/^(fixed|sticky)$/.test(ps.position) && !/^(none|normal)$/.test(ps.content)) mark(el, `no-${which}`);
              }
              if (within(el, t)) continue;
              const pos = getComputedStyle(el).position;
              const above = el.matches(':modal, :popover-open'); // over the whole page, whatever its position
              // Opacity, because a child can undo visibility. The transition: a shadow root's own CSS would fade it out slowly.
              if (above || pos === 'fixed' || pos === 'sticky') for (const [k, v] of [['transition', 'none'], ['opacity', '0']]) el.style.setProperty(k, v, 'important');
              if (above) mark(el, 'hidden'); // its ::backdrop ignores the opacity
            }
          };
          hide(document);
          const r = t.getBoundingClientRect();
          // A scroller or clipping box above the target shows only part of it, and the PNG is the full size either way.
          let cut;
          const boxes = window.__lookCloselyBoxes;
          for (let p = boxes.container(t, boxes.parent); p && !cut && p !== document.body && p !== document.documentElement; p = boxes.container(p, boxes.parent)) {
            const b = boxes.inside(p);
            const overX = boxes.clips(p, 'X') && (r.left < b.left - 1 || r.right > b.right + 1);
            const overY = boxes.clips(p, 'Y') && (r.top < b.top - 1 || r.bottom > b.bottom + 1);
            if (overX || overY) cut = `${p.tagName.toLowerCase()}${p.id ? '#' + p.id : p.classList.length ? '.' + p.classList[0] : ''} (${p.clientWidth}x${p.clientHeight})`;
          }
          const [x, y, page] = [r.left + scrollX, r.top + scrollY, document.documentElement];
          const off = x + r.width <= 0 || y + r.height <= 0 || x >= page.scrollWidth || y >= page.scrollHeight;
          const fits = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
          return { x, y, left: r.left, top: r.top, width: r.width, height: r.height, cut, off, fits };
        }, HIDDEN));
        if (clip?.cut) shot.warnings.push(`part of the element is clipped or scrolled out of view by ${clip.cut}: the PNG shows whatever is on the page there instead. Point --selector at that box, or at something that fits in it`);
        if (clip && (clip.height < 2 || clip.width < 2)) shot.warnings.push(`element is ${Math.round(clip.width)}px wide and ${Math.round(clip.height)}px tall: unpainted or collapsed, not necessarily missing`);
        else if (clip?.off) shot.warnings.push(`element sits off the page at x ${Math.round(clip.x)}, y ${Math.round(clip.y)} (a closed drawer or off-canvas menu?): measured, but there is nothing to shoot`);
        else {
          // In view, it needs no full-page shot, and so no resize (see addHold), which can also move a carousel.
          const area = clip && { width: clip.width, height: clip.height, ...(clip.fits ? { x: clip.left, y: clip.top } : { x: clip.x, y: clip.y }) };
          await page.evaluate(() => { window.__lookCloselyShooting = true; });
          const png = await page.screenshot({ path: file, fullPage: !clip?.fits, ...(area && { clip: area }) });
          const [w, h] = [16, 20].map((at) => png.readUInt32BE(at)); // from the PNG header
          if (clip && (w < Math.floor(clip.width * scale) - 1 || h < Math.floor(clip.height * scale) - 1))
            shot.warnings.push(`shot cut off at ${w}x${h}, the element is ${Math.round(clip.width * scale)}x${Math.round(clip.height * scale)}: it runs past the page`);
          shot.png = file;
          // It can still close by itself: on a timer, or because the pointer left.
          const height = clip && (await target.count()) && (await target.evaluate((t) => t.getBoundingClientRect().height));
          if (clip && (!height || Math.abs(height - clip.height) > 1)) {
            discard(shot, width);
            shot.warnings.push(`the target ${height ? `went from ${Math.round(clip.height)}px to ${Math.round(height)}px tall` : 'closed'} while it was being shot: nothing captured or measured`);
          }
        }
        if (shot.png && (await target.evaluate(rails)) !== before) shot.warnings.push("a carousel moved during the screenshot: don't trust its x positions in the PNG, use the JSON's");
      }
    };
    const stayed = (page) => page.evaluate(() => window.__lookClosely === true).catch(() => false); // false while a new page loads, too
    for (const width of widths) {
      // Fresh context per width: no stylesheet cache carried between captures. Touch below 768 so
      // hover/pointer media queries match a phone. (Scrollbar gutters are removed by the CSS in `capture`;
      // a gutter makes a 393 capture render at 383.)
      const mobile = width < 768;
      const ctx = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: scale,
        hasTouch: mobile,
        userAgent: UA,
        reducedMotion: 'reduce',
      });
      const page = await ctx.newPage();
      await page.addInitScript(addBoxes);
      await page.addInitScript(addHold);
      const shot = { width, status: null, warnings: [] };
      meta.shots.push(shot);
      // An error because the page reloaded is reported below. A page that never loaded, or crashed, stops the run.
      await capture(page, shot, width).catch(async (e) => { if (shot.status === null || /crashed|closed/.test(e.message) || (await stayed(page))) throw e; });
      // `theme dev` reloads the page when a file syncs, which undoes --hide and everything else done to the page.
      if (!(await stayed(page))) {
        discard(shot, width);
        const now = new URL(page.url());
        shot.warnings.push(`the page reloaded, or left for another, during the capture (now at ${now.origin === new URL(origin.url).origin ? now.pathname : now.href}): nothing captured or measured. If a click did it, shoot that URL directly; if not, recapture`);
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    origin.close();
  }
  console.log(JSON.stringify(meta, null, 2));
}

async function compose(o) {
  const [figma, render, prefix] = o._;
  if (!prefix) throw new Error('compose needs <figma.png> <render.png> <out-prefix>');
  const tile = positive(o.tile ?? 800, 'tile');
  const dir = path.dirname(path.resolve(prefix));
  fs.mkdirSync(dir, { recursive: true });
  const uri = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
  const [figmaUri, renderUri] = [figma, render].map(uri); // before the cleanup: a wrong path mustn't cost the last run's files
  // A shorter recapture makes fewer tiles: drop the last run's so none are left over.
  const stale = (f) => f.startsWith(path.basename(prefix)) && /^-(diff|tile-\d+)\.png$/.test(f.slice(path.basename(prefix).length));
  for (const f of [figma, render]) if (path.dirname(path.resolve(f)) === dir && stale(path.basename(f))) throw new Error(`${f} has the name of a file this run writes: rename it, or use another <out-prefix>`);
  for (const f of fs.readdirSync(dir).filter(stale)) fs.rmSync(path.join(dir, f));
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage();
    await page.setContent(`<body style="margin:0"><img id=a src="${figmaUri}"><img id=b src="${renderUri}"></body>`);
    const result = await page.evaluate(async (T) => {
      const [a, b] = [document.getElementById('a'), document.getElementById('b')];
      await Promise.all([a, b].map((i) => i.decode()));
      // Both at native size from the top-left. A size difference is itself a finding, and scaling
      // the render to the Figma width would hide it.
      const W = Math.max(a.naturalWidth, b.naturalWidth);
      const H = Math.max(a.naturalHeight, b.naturalHeight);
      const canvas = (w, h, draw) => {
        const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
        const x = c.getContext('2d');
        x.fillStyle = '#fff';
        x.fillRect(0, 0, w, h);
        draw(x);
        return c;
      };
      const ca = canvas(W, H, (x) => x.drawImage(a, 0, 0));
      const cb = canvas(W, H, (x) => x.drawImage(b, 0, 0));
      const A = ca.getContext('2d').getImageData(0, 0, W, H).data;
      const B = cb.getContext('2d').getImageData(0, 0, W, H).data;
      const cd = canvas(W, H, () => {});
      const dx = cd.getContext('2d');
      const D = dx.createImageData(W, H);
      const rows = new Float64Array(H);
      for (let i = 0; i < A.length; i += 4) {
        const d = (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2])) / 3;
        D.data[i] = D.data[i + 1] = D.data[i + 2] = Math.min(255, d * 3);
        D.data[i + 3] = 255;
        rows[(i / 4 / W) | 0] += d > 24 ? 1 : 0;
      }
      dx.putImageData(D, 0, 0);
      // Hot bands: runs of rows where >2% of pixels disagree, merged across small gaps.
      const bands = [];
      for (let y = 0; y < H; y++) {
        if (rows[y] / W <= 0.02) continue;
        const last = bands[bands.length - 1];
        if (last && y - last[1] <= 8) last[1] = y;
        else bands.push([y, y]);
      }
      // Tiles: the same region of both images side by side at native resolution, so a reader
      // never has to judge detail from a downscaled overview.
      const tiles = [];
      for (let y = 0; y < H; y += T)
        for (let x = 0; x < W; x += T) {
          const w = Math.min(T, W - x), h = Math.min(T, H - y);
          const c = canvas(w * 2 + 12, h, (t) => {
            t.drawImage(ca, x, y, w, h, 0, 0, w, h);
            t.fillStyle = '#f0f';
            t.fillRect(w, 0, 12, h);
            t.drawImage(cb, x, y, w, h, w + 12, 0, w, h);
          });
          tiles.push({ x, y, w, h, png: c.toDataURL('image/png') });
        }
      return {
        diff: cd.toDataURL('image/png'),
        tiles,
        figma: [a.naturalWidth, a.naturalHeight],
        render: [b.naturalWidth, b.naturalHeight],
        widthRatio: +(b.naturalWidth / a.naturalWidth).toFixed(3),
        widthDelta: b.naturalWidth - a.naturalWidth,
        heightDelta: b.naturalHeight - a.naturalHeight,
        // One or two rows are usually antialiasing, unless much of the width differs: that's a divider.
        bands: bands
          .map(([s, e]) => ({ y: [s, e], share: +(rows.slice(s, e + 1).reduce((p, n) => p + n, 0) / ((e - s + 1) * W)).toFixed(3) }))
          .filter(({ y: [s, e], share }) => e - s >= 2 || share >= 0.2),
      };
    }, tile);
    const write = (file, data) => (fs.writeFileSync(file, Buffer.from(data.split(',')[1], 'base64')), file);
    const out = { diff: write(`${prefix}-diff.png`, result.diff) };
    out.tiles = result.tiles.map((t, i) => ({ file: write(`${prefix}-tile-${String(i + 1).padStart(2, '0')}.png`, t.png), x: t.x, y: t.y, w: t.w, h: t.h }));
    for (const k of ['figma', 'render', 'widthRatio', 'widthDelta', 'heightDelta', 'bands']) out[k] = result[k];
    if (Math.abs(out.widthDelta) > 1) out.warning = 'render width ≠ Figma width: wrong crop, wrong scale, Figma export padding, or a real width bug. Resolve before reading bands';
    console.log(JSON.stringify(out, null, 2));
  } finally {
    await browser.close();
  }
}

async function check() {
  await (await chromium.launch({ args: ['--disable-dev-shm-usage'] })).close();
  console.log(`ok: Playwright ${version} and its Chromium`);
}

const [cmd, ...rest] = process.argv.slice(2);
if (!FLAGS[cmd]) (console.error('usage: capture.cjs shoot|compose|check …  (see header)'), process.exit(2));
(async () => ({ shoot, compose, check })[cmd](args(rest, FLAGS[cmd], POSITIONAL[cmd])))().catch((e) => (console.error(e.message), process.exit(1)));
