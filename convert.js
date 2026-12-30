// PDF -> list of blocks (headings, paragraphs, list items, notes, pictures). Everything runs in the browser.
import * as pdfjs from './vendor/pdf.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
const { OPS } = pdfjs;

// ---------- small helpers ----------
const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const boxOf = (m, x0, y0, x1, y1) => {
  const p = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const X = p.map(q => q[0]), Y = p.map(q => q[1]);
  return { x0: Math.min(...X), y0: Math.min(...Y), x1: Math.max(...X), y1: Math.max(...Y) };
};
const cut = (a, b) => ({ ...a, x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const join = (a, b) => ({ ...a, x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const W = b => b.x1 - b.x0, H = b => b.y1 - b.y0, area = b => Math.max(0, W(b)) * Math.max(0, H(b));
const inside = (s, r, m = 0) => { const x = (s.x0 + s.x1) / 2, y = (s.y0 + s.y1) / 2; return x > r.x0 - m && x < r.x1 + m && y > r.y0 - m && y < r.y1 + m; };
const pct = (a, q) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };
const mode = m => { let b = 0, n = -1; for (const [k, v] of m) if (v > n) { n = v; b = k; } return b; };
export const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CAPTION = /^\s*(fig(ure|\.)?|table|tab\.|abb(ildung|\.)|tabelle|obr(ázok|ázek|\.)?|tabuľka|tabulka|рис(унок|\.)?|табл(ица|\.)?|σχήμα|εικόνα|πίνακας|rys(unek|\.)?|tabela|tableau|figura|tabla|chart|graf|scheme|plate)\s*[\dIVXА-Я]/iu;
const MATHFONT = /CM(MI|SY|EX|BSY)|MSAM|MSBM|EUSM|RSFS|LMMath|STIX.*Math|XITS|Cambria.?Math|MathJax|NewCMMath|Euclid(Symbol|Math|Extra)|MT-?Extra|^Symbol/i;
const BULLET = /^\s*([•◦▪■●○◆◇►▶➢➤✓✔☐☑□‣∙·–—*-]|[oO](?=\s\s))\s+/u, NUMBER = /^\s*(\(?\d{1,3}[.)、]|\(?[a-zа-я]\)|\(?[ivx]{1,5}\))\s+/iu;

// old TeX fonts give their own codes instead of letters
const TEX = { 11: 'ff', 12: 'fi', 13: 'fl', 14: 'ffi', 15: 'ffl', 16: '“', 17: '”', 18: '„', 19: '«', 20: '»', 21: '–', 22: '—', 27: 'ff', 28: 'fi', 29: 'fl', 30: 'ffi', 31: 'ffl', 0x88: '•' };
const LIGA = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };
const clean = t => t.replace(/[\x0b-\x16\x1b-\x1f\x88]/g, c => TEX[c.charCodeAt(0)] || c).replace(/[ﬀ-ﬆ]/g, c => LIGA[c]).replace(/[\uF0B7\uF0A7\uF076\uF0D8]/g, '•').replace(/[\u200B\uFEFF]/g, '').replace(/(\d)、\s*/g, '$1. ').normalize('NFC');

// ---------- step 1: text pieces and graphics of a page ----------
async function readPage(page) {
  const vp = page.getViewport({ scale: 1 }), pw = vp.width, ph = vp.height;
  const ops = await page.getOperatorList({ intent: 'print' });
  const tc = await page.getTextContent();
  const fonts = {};
  const fontOf = id => fonts[id] ||= (() => {
    let f = null; try { if (page.commonObjs.has(id)) f = page.commonObjs.get(id); } catch (e) { /* not loaded */ }
    const n = f?.name || tc.styles[id]?.fontFamily || '';
    return { bold: !!(f?.bold || f?.black) || /bold|black|heavy|semibold|demi|CMBX|SFBX/i.test(n), italic: !!f?.italic || /ital|obli|CMTI|CMSL|SFTI/i.test(n), math: MATHFONT.test(n.replace(/^[A-Z]{6}\+/, '')), mono: /mono|courier|consol|CMTT/i.test(n) };
  })();

  // pieces: runs of text on one line without a wide gap
  let segs = [], cur = null, bad = 0, all = 0; const side = [];
  for (const it of tc.items) {
    if (!it.str) continue;
    it.str = clean(it.str);
    const m = mul(vp.transform, it.transform), size = Math.hypot(m[2], m[3]);
    if (size < 1) continue;
    if (Math.abs(m[1]) > Math.abs(m[0]) * .2) {
      if (it.str.trim()) { const k = Math.hypot(m[0], m[1]) || 1, ux = m[0] / k, uy = m[1] / k, L = it.width, x = m[4], y = m[5], X = [x, x + ux * L, x + uy * size, x + ux * L + uy * size], Y = [y, y + uy * L, y - ux * size, y + uy * L - ux * size]; side.push({ x0: Math.min(...X), y0: Math.min(...Y), x1: Math.max(...X), y1: Math.max(...Y), size, n: it.str.length, text: it.str, side: true }); }
      continue;
    }  // turned text belongs to a drawing
    const x = m[4], y = m[5], w = it.width, blank = !it.str.trim();
    for (const c of it.str) { all++; const k = c.codePointAt(0); if (k === 0xFFFD || (k >= 0xE000 && k < 0xF900) || k < 32) bad++; }
    if (blank) { if (cur && Math.abs(y - cur.y) < size * .5) cur.space = true; continue; }
    const f = fontOf(it.fontName), big = Math.max(size, cur ? cur.size : 0);
    const gap = cur ? x - cur.x1 : 0, same = cur && Math.abs(y - cur.y) < big * (Math.abs(size - cur.size) > big * .2 ? .55 : .42) && gap > -big * .6 && gap < big * .95 && Math.max(size, cur.size) / Math.min(size, cur.size) < 2.6;
    if (same) {
      const sp = (cur.space || gap > big * .16) && !/\s$/.test(cur.last) && !/^\s/.test(it.str);
      const up = size < cur.size * .84 && y < cur.y - cur.size * .12;
      const mark = size > cur.size * 1.2 && y > cur.y + size * .1;  // a raised number before the text: a footnote
      if (mark) cur.runs.forEach(r => { r.sup = true; });
      cur.runs.push({ s: (sp || (mark && /\p{L}/u.test(it.str[0]) && /\d\s*$/.test(cur.last)) ? ' ' : '') + it.str, b: f.bold, i: f.italic, sup: up, sub: size < cur.size * .84 && y > cur.y + cur.size * .08 });
      cur.x1 = Math.max(cur.x1, x + w); cur.y0 = Math.min(cur.y0, y - size * .8); cur.y1 = Math.max(cur.y1, y + size * .22);
      if (size > cur.size * 1.05 && !up) { cur.size = size; cur.y = y; }
    } else {
      cur = { x0: x, x1: x + w, y, y0: y - size * .8, y1: y + size * .22, size, runs: [{ s: it.str, b: f.bold, i: f.italic }], n: 0, math: 0, bold: 0 };
      segs.push(cur);
    }
    const n = it.str.trim().length; cur.n += n; if (f.math) cur.math += n; if (f.bold) cur.bold += n;
    cur.last = it.str; cur.space = /\s$/.test(it.str);
  }
  segs = segs.filter(s => s.x1 > 0 && s.x0 < pw && s.y1 > 0 && s.y0 < ph);
  for (const s of segs) s.text = s.runs.map(r => r.s).join('');

  // graphics
  const imgs = [], paths = [], hl = [], vl = [], stack = [], full = { x0: 0, y0: 0, x1: pw, y1: ph };
  let st = { m: vp.transform, clip: full, fill: '#000000', stroke: '#000000' }, pend = false;
  const white = c => typeof c === 'string' && /^#(f[c-f]){3}$/i.test(c);
  const image = m => { const b = cut(boxOf(m, 0, 0, 1, 1), st.clip); if (W(b) > 2 && H(b) > 2) imgs.push(b); };
  const { fnArray: F, argsArray: A } = ops;
  for (let i = 0; i < F.length; i++) {
    const a = A[i];
    switch (F[i]) {
      case OPS.save: stack.push(st); st = { ...st }; break;
      case OPS.restore: st = stack.pop() || st; break;
      case OPS.transform: st = { ...st, m: mul(st.m, a) }; break;
      case OPS.paintFormXObjectBegin: stack.push(st); st = { ...st, m: a[0] ? mul(st.m, a[0]) : st.m };
        if (a[1]) st.clip = cut(boxOf(st.m, ...a[1]), st.clip); break;
      case OPS.paintFormXObjectEnd: st = stack.pop() || st; break;
      case OPS.setFillRGBColor: st.fill = a[0]; break;
      case OPS.setStrokeRGBColor: st.stroke = a[0]; break;
      case OPS.setFillColorN: case OPS.setFillTransparent: st.fill = 'pattern'; break;
      case OPS.clip: case OPS.eoClip: pend = true; break;
      case OPS.shadingFill: if (area(st.clip) < pw * ph * .7) paths.push({ ...st.clip, n: 3 }); break;
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: image(st.m); break;
      case OPS.paintImageXObjectRepeat: { const p = a[3]; for (let k = 0; k < p.length; k += 2) image(mul(st.m, [a[1], 0, 0, a[2], p[k], p[k + 1]])); break; }
      case OPS.paintImageMaskXObjectRepeat: { const p = a[5]; for (let k = 0; k < p.length; k += 2) image(mul(st.m, [a[1], a[2], a[3], a[4], p[k], p[k + 1]])); break; }
      case OPS.paintInlineImageXObjectGroup: for (const e of a[1]) image(mul(st.m, e.transform)); break;
      case OPS.paintImageMaskXObjectGroup: for (const e of a[0]) image(mul(st.m, e.transform)); break;
      case OPS.constructPath: {
        const [op, [d], mm] = a;
        if (!mm) { pend = false; break; }
        const b = boxOf(st.m, mm[0], mm[1], mm[2], mm[3]);
        if (pend) { st = { ...st, clip: cut(b, st.clip) }; pend = false; }
        if (op === OPS.endPath) break;
        const strokes = op === OPS.stroke || op === OPS.closeStroke, fills = op === OPS.fill || op === OPS.eoFill;
        if ((fills && white(st.fill)) || (strokes && white(st.stroke))) break;
        const c = cut(b, st.clip); if (W(c) < -1 || H(c) < -1) break;
        // straight lines along the page are kept apart: they form tables and rules
        let straight = !!d && d.length < 60000, px = 0, py = 0, sx = 0, sy = 0; const ln = [];
        if (d) for (let k = 0; k < d.length && straight;) {
          const t = d[k++];
          if (t === 0) { px = sx = d[k++]; py = sy = d[k++]; }
          else if (t === 1 || t === 4) {
            const nx = t === 1 ? d[k++] : sx, ny = t === 1 ? d[k++] : sy;
            if (nx !== px || ny !== py) { const q = boxOf(st.m, px, py, nx, ny); if (H(q) < .7 || W(q) < .7) ln.push(q); else straight = false; }
            px = nx; py = ny;
          } else straight = false;
        }
        if (fills && straight) {  // a thin filled bar is a line, a larger one an area
          if (H(c) < 2.2) hl.push(c); else if (W(c) < 2.2) vl.push(c); else paths.push({ ...c, n: 1, area: true });
        } else if (straight) for (const q0 of ln) { const q = cut(q0, st.clip); if (W(q) < -1 || H(q) < -1) continue; (H(q) < .7 ? hl : vl).push(q); }
        else paths.push({ ...c, n: d && d.length > 60 ? 4 : 2 });
        break;
      }
    }
  }
  // bullets drawn as small shapes
  for (const b of paths) if (W(b) > 1.2 && H(b) > 1.2 && W(b) < 8 && Math.abs(W(b) - H(b)) < 1.5) {
    const y = (b.y0 + b.y1) / 2, s = segs.filter(s => s.x0 > b.x1 && s.x0 - b.x1 < s.size * 2 && y > s.y0 && y < s.y1 && W(b) < s.size * .7).sort((p, q) => p.x0 - q.x0)[0];
    if (s && !BULLET.test(s.text) && !segs.some(q => q !== s && q.x1 <= b.x0 && b.x0 - q.x1 < 40 && y > q.y0 && y < q.y1)) { s.runs.unshift({ s: '• ' }); s.text = '• ' + s.text; b.used = true; }
  }
  return { pw, ph, segs, imgs, hl, vl, paths: paths.filter(b => !b.used), garbled: all > 40 && bad / all > .25, side };
}

// ---------- step 2: which areas of a page become pictures ----------
function figureAreas(pg, body, opt) {
  const { pw, ph, segs } = pg, out = [], page = pw * ph;
  const chars = b => segs.reduce((n, s) => n + (inside(s, b) ? s.n : 0), 0);
  const prose = b => segs.filter(s => inside(s, b) && s.size > body * .88 && s.n > 34).length;
  // a scan: one picture under everything
  const bg = pg.imgs.filter(b => area(b) > page * .7);
  if (bg.length && segs.reduce((n, s) => n + s.n, 0) < 60) return { scan: true, out };
  const imgs = pg.imgs.filter(b => area(b) <= page * .7);

  // ruled tables: lines that touch each other
  const L = [...pg.hl.filter(l => W(l) > 14).map(l => ({ ...l, h: 1 })), ...pg.vl.filter(l => H(l) > 6).map(l => ({ ...l, h: 0 }))].slice(0, 4000);
  const par = L.map((_, i) => i), root = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  const T = 2.5, byX = L.map((l, i) => i).sort((a, b) => L[a].x0 - L[b].x0);
  for (let a = 0; a < byX.length; a++) for (let b = a + 1; b < byX.length; b++) {
    const p = L[byX[a]], q = L[byX[b]]; if (q.x0 > p.x1 + T) break;
    if (q.y0 <= p.y1 + T && q.y1 >= p.y0 - T) par[root(byX[a])] = root(byX[b]);
  }
  const comps = new Map(); L.forEach((l, i) => { const r = root(i); comps.set(r, [...(comps.get(r) || []), l]); });
  const used = new Set();
  const levels = (a, k) => { const v = a.map(l => l[k]).sort((x, y) => x - y); return v.filter((x, i) => !i || x - v[i - 1] > 4).length; };
  for (const [, c] of comps) {
    const hs = c.filter(l => l.h), vs = c.filter(l => !l.h), b = c.reduce(join), nh = levels(hs, 'y0'), nv = levels(vs, 'x0');
    const filled = segs.filter(s => inside(s, b)).length;
    if (nh >= 3 && nv >= 3 && filled >= 3 && !(area(b) > page * .8 && prose(b) > 12)) { out.push({ ...b, kind: 'table' }); c.forEach(l => used.add(l)); }
    else if (nh === 2 && nv >= 3 && filled >= 3) { out.push({ ...b, kind: 'table' }); c.forEach(l => used.add(l)); }
  }
  // tables with horizontal rules only
  const rules = L.filter(l => l.h && !used.has(l) && W(l) > 60).sort((a, b) => a.y0 - b.y0), done = new Set();
  for (const r of rules) {
    if (done.has(r)) continue;
    const g = rules.filter(q => !done.has(q) && Math.abs(q.x0 - r.x0) < 5 && Math.abs(q.x1 - r.x1) < 5);
    if (g.length < 3 || levels(g, 'y0') < 3) continue;
    const b = g.reduce(join), ins = segs.filter(s => inside(s, b));
    if (H(b) > ph * .75 || ins.length < 4 || pct(ins.map(W), .6) > W(b) * .6) continue;
    g.forEach(q => { done.add(q); used.add(q); }); out.push({ ...b, kind: 'table' });
  }

  // drawings and photos: everything close together is one figure
  const C = 4, gw = Math.ceil(pw / C), gh = Math.ceil(ph / C), grid = new Uint8Array(gw * gh);
  const items = [...imgs.map(b => ({ ...b, img: 1, n: 4 })), ...pg.paths.filter(b => area(b) < page * .75), ...L.filter(l => !used.has(l)).map(l => ({ ...l, n: 1, line: 1 }))];
  const cell = (v, n) => Math.max(0, Math.min(n - 1, Math.floor(v / C)));
  for (const b of items) for (let y = cell(b.y0 - 5, gh); y <= cell(b.y1 + 5, gh); y++) grid.fill(1, y * gw + cell(b.x0 - 5, gw), y * gw + cell(b.x1 + 5, gw) + 1);
  const id = new Int32Array(gw * gh); let nid = 0; const q = [];
  for (let s = 0; s < grid.length; s++) if (grid[s] && !id[s]) {
    id[s] = ++nid; q.push(s);
    while (q.length) { const i = q.pop(), x = i % gw; for (const j of [i - gw, i + gw, x ? i - 1 : -1, x < gw - 1 ? i + 1 : -1]) if (j >= 0 && j < grid.length && grid[j] && !id[j]) { id[j] = nid; q.push(j); } }
  }
  const cl = new Map();
  for (const b of items) { const k = id[cell((b.y0 + b.y1) / 2, gh) * gw + cell((b.x0 + b.x1) / 2, gw)]; const c = cl.get(k); cl.set(k, c ? { ...join(c, b), n: c.n + b.n, img: c.img || b.img, v: c.v + (b.line ? !b.h : 0), other: c.other + !b.line, ia: c.ia + (b.img ? area(b) : 0) } : { ...b, v: b.line ? +!b.h : 0, other: +!b.line, ia: b.img ? area(b) : 0 }); }
  for (const c of cl.values()) {
    if (W(c) < 14 || H(c) < 14) continue;
    if (out.some(t => t.kind === 'table' && area(cut(c, t)) > area(c) * .6)) continue;
    if (!c.other && !c.v) continue;                                        // only rules and underlines
    const n = chars(c), p = prose(c);
    if (!c.img && p >= 2 && (c.n <= 8 || n / area(c) > .012)) continue;    // a frame or tint behind text
    if (c.img && p >= 5 && c.ia > area(c) * .6) continue;                  // a background picture
    if (area(c) > page * .75 && p > 4) continue;
    if (!c.img && c.n < 3 && n < 2) continue;                              // a lone shape
    if (!c.img && (W(c) < 30 || H(c) < 20)) continue;
    if (c.img && area(c) < 500) continue;                                  // icons
    out.push({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, kind: 'figure', photo: c.ia > area(c) * .5 });
  }
  // labels around a drawing belong to it
  for (const r of out) if (r.kind === 'figure') for (let k = 0; k < 4; k++) {
    let grew = false;
    for (const s of [...segs, ...pg.side]) {
      if (inside(s, r) && s.x0 >= r.x0 - 1 && s.x1 <= r.x1 + 1 && s.y0 >= r.y0 - 1 && s.y1 <= r.y1 + 1) continue;
      const near = s.x1 > r.x0 - 14 && s.x0 < r.x1 + 14 && s.y1 > r.y0 - 9 && s.y0 < r.y1 + 9;
      if (!near || CAPTION.test(s.text) || s.n > 40 || W(s) > Math.max(60, W(r) * .5) || H(s) > H(r) * 1.1 || (r.photo && !inside(s, r))) continue;
      if (s.size > body * 1.3 || (s.size > body * .95 && !inside(s, r, 4) && s.n > 14)) continue;
      const g = join(r, s); Object.assign(r, { x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }); grew = true;
    }
    if (!grew) break;
  }
  // pictures that overlap become one
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const a = area(cut(out[i], out[j]));
    if (W(cut(out[i], out[j])) > 0 && H(cut(out[i], out[j])) > 0 && a > Math.min(area(out[i]), area(out[j])) * .15) {
      out[i] = { ...join(out[i], out[j]), photo: out[i].photo && out[j].photo, kind: area(out[i]) > area(out[j]) ? out[i].kind : out[j].kind }; out.splice(j, 1); j = i;
    }
  }
  if (opt.tables === 'text') return { out: out.filter(r => r.kind !== 'table') };
  return { out };
}

// ---------- step 3: reading order ----------
function order(list, x0, x1, body, depth = 0) {
  if (list.length < 8 || depth > 3) return [list];
  const w = x1 - x0; let best = null;
  for (let x = x0 + w * .22; x <= x0 + w * .78; x += 2) {
    let cross = 0, l = 0, r = 0;
    for (const s of list) if (s.x0 < x - 2 && s.x1 > x + 2) cross += 1; else if (s.x1 <= x + 2) l++; else r++;
    if (l < 5 || r < 5 || cross > list.length * .3) continue;
    const score = cross * 10 - Math.min(l, r) + Math.abs(x - (x0 + w / 2)) / w * 4;
    if (!best || score < best.score) best = { x, score, end: x }; else if (score === best.score) best.end = x;
  }
  if (!best) return [list];
  const X = best.x, wide = s => s.x0 < X - 2 && s.x1 > X + 2;
  const L = list.filter(s => !wide(s) && s.x1 <= X + 2), R = list.filter(s => !wide(s) && s.x1 > X + 2);
  // both sides must hold real columns of text next to each other, not e.g. numbers beside a list
  const full = a => a.filter(s => !s.kind && s.n > 14).length + a.filter(s => s.kind).length * 3;
  const ov = Math.min(Math.max(...L.map(s => s.y1)), Math.max(...R.map(s => s.y1))) - Math.max(Math.min(...L.map(s => s.y0)), Math.min(...R.map(s => s.y0)));
  if (full(L) < 4 || full(R) < 4 || ov < body * 4) return [list];
  const res = [], seps = list.filter(wide).sort((a, b) => a.y0 - b.y0), rows = [];
  for (const s of seps) { const t = rows[rows.length - 1]; if (t && s.y0 < t.y1 + body * 1.5 && !list.some(q => !wide(q) && q.y0 > t.y1 - 2 && q.y1 < s.y0 + 2)) { t.a.push(s); t.y1 = Math.max(t.y1, s.y1); } else rows.push({ a: [s], y0: s.y0, y1: s.y1 }); }
  let from = -1e9;
  for (const row of [...rows, null]) {
    const to = row ? (row.y0 + row.y1) / 2 : 1e9, band = a => a.filter(s => { const y = (s.y0 + s.y1) / 2; return y >= from && y < to; });
    const l = band(L), r = band(R);
    if (l.length) res.push(...order(l, Math.min(...l.map(s => s.x0)), Math.max(...l.map(s => s.x1)), body, depth + 1));
    if (r.length) res.push(...order(r, Math.min(...r.map(s => s.x0)), Math.max(...r.map(s => s.x1)), body, depth + 1));
    if (row) { res.push(row.a); from = to; }
  }
  return res;
}

function toLines(list) {
  const lines = [];
  for (const s of [...list].sort((a, b) => (a.y ?? a.y0) - (b.y ?? b.y0) || a.x0 - b.x0)) {
    if (s.kind) { lines.push({ ...s, y: s.y0, segs: [] }); continue; }
    const l = lines.findLast?.(q => !q.kind && Math.abs(q.y - s.y) < Math.min(q.size, s.size) * .45 && (s.x0 > q.x1 - 2 || s.x1 < q.x0 + 2 || s.size < q.size * .8 || q.size < s.size * .8));
    if (l && lines.length - lines.indexOf(l) < 6) { l.segs.push(s); const g = join(l, s); Object.assign(l, { x0: g.x0, x1: g.x1, y0: g.y0, y1: g.y1 }); if (s.n > l.top) { l.top = s.n; l.size = s.size; l.y = s.y; } }
    else lines.push({ x0: s.x0, x1: s.x1, y0: s.y0, y1: s.y1, y: s.y, size: s.size, segs: [s], top: s.n });
  }
  for (const l of lines) if (!l.kind) {
    l.segs.sort((a, b) => a.x0 - b.x0); l.n = 0; l.math = 0; l.bold = 0; l.runs = [];
    l.segs.forEach((s, i) => { if (i) l.runs.push({ s: ' ' }); l.runs.push(...s.runs); l.n += s.n; l.math += s.math; l.bold += s.bold; });
    l.text = l.runs.map(r => r.s).join('').replace(/\s+/g, ' ').trim();
  }
  return lines.sort((a, b) => a.y - b.y);
}

// formulas on their own line, and columns of short texts without rules, are clearer as pictures
function moreAreas(lines, body, L, R, opt) {
  const out = []; let i = 0;
  const mathy = l => !l.kind && l.math > l.n * .3 && l.x0 > L + body * .9 && W(l) < (R - L) * .97 && !/[\p{L}]{4,}\s+[\p{L}]{3,}\s+[\p{L}]{3,}/u.test(l.text);
  const bits = l => !l.kind && (mathy(l) || (l.n <= 12 && l.x0 > L + body * .9 && (l.math > 0 || /^[()\d\s.,=+−–-]+$/.test(l.text))));
  while (i < lines.length) {
    if (bits(lines[i])) {
      let j = i; while (j + 1 < lines.length && bits(lines[j + 1]) && lines[j + 1].y0 - lines[j].y1 < body * 1.1) j++;
      if (lines.slice(i, j + 1).some(mathy)) { const b = lines.slice(i, j + 1).reduce(join); out.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, kind: 'formula', from: i, to: j }); }
      i = j + 1; continue;
    }
    const row = l => l && !l.kind && l.segs.length >= 3 && !/(\.\s?){4,}/.test(l.text);
    if (opt.tables !== 'text' && row(lines[i])) {
      let j = i, miss = 0, k = i; while (k + 1 < lines.length && miss < 2 && !lines[k + 1].kind && lines[k + 1].y0 - lines[k].y1 < body * 1.6) { k++; if (row(lines[k])) { j = k; miss = 0; } else if (lines[k].n > 60) break; else miss++; }
      const rows = lines.slice(i, j + 1).filter(row), ends = rows.filter(l => /\s\d{1,4}$/.test(l.text) && l.segs.length === 3 && !/\d/.test(l.segs[1].text)).length;
      if (rows.length >= 3 && ends < rows.length * .6) { const b = lines.slice(i, j + 1).reduce(join); out.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, kind: 'table', from: i, to: j }); i = j + 1; continue; }
    }
    i++;
  }
  return out;
}

// ---------- step 4: paragraphs ----------
const runsHtml = runs => {
  let h = '', open = '';
  for (const r of runs) {
    const tag = (r.b ? 'b' : '') + (r.i ? 'i' : ''), s = esc(r.s);
    if (r.s.trim() && tag !== open) { h += [...open].reverse().map(c => `</${c}>`).join('') + [...tag].map(c => `<${c}>`).join(''); open = tag; }
    h += r.sup && /^\s*[\d,*†‡–-]+\s*$/.test(r.s) ? `<sup>${s}</sup>` : r.sub && r.s.trim() ? `<sub>${s}</sub>` : s;
  }
  return h + [...open].reverse().map(c => `</${c}>`).join('');
};
const tidy = s => s.replace(/(\s?[.·…_]\s?){5,}/g, ' … ').replace(/\s+/g, ' ').trim();

function paragraphs(lines, doc, pageNo, out, isNote) {
  const body = doc.body, T = lines.filter(l => !l.kind);
  const main = T.filter(l => Math.abs(l.size - body) < body * .12), ref = main.length > 3 ? main : T;
  const L = pct(ref.map(l => l.x0), .15), R = pct(ref.map(l => l.x1), .85);
  const gaps = []; for (let i = 1; i < T.length; i++) { const d = (T[i].y - T[i - 1].y) / T[i].size; if (Math.abs(T[i].size - T[i - 1].size) < .3 && d > .9 && d < 2.4) gaps.push(d); }
  const leading = Math.max(doc.lead, gaps.length > 5 ? Math.min(pct(gaps, .5), doc.lead * 1.35) : 0);
  let p = null, prev = null;
  let pend = [];
  const push = () => { if (p) out.push(p); p = null; out.push(...pend); pend = []; };  // a picture inside a paragraph comes after it
  const toc = l => l && !l.kind && (/(\.\s?){4,}\s*\d*$/.test(l.text) || (l.segs.length > 1 && /^[\divxlc]{1,4}$/i.test(l.segs[l.segs.length - 1].text.trim())));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.kind) { if (l.kind === 'formula') push(); pend.push({ t: 'img', kind: l.kind, page: pageNo, box: l, photo: l.photo }); if (l.kind === 'formula') push(); continue; }
    const lead = leading * l.size, gap = prev ? l.y - prev.y : 1e9, bold = l.bold > l.n * .85, small = l.size < body * .89;
    const larger = l.size > body * 1.13, li = BULLET.test(l.text) || (NUMBER.test(l.text) && l.x1 > l.x0 + 40);
    // a bold line inside running text is not a heading
    const inText = !larger && p && prev && !lines[i - 1]?.kind && prev.x1 > R - body && gap <= lead * 1.28 + 1 && Math.abs(l.size - p.size) < p.size * .08 && !/[.!?:]\W*$/.test(prev.text);
    if (inText && p.headish && p.size <= body * 1.13 && !bold) p.headish = false;
    const headish = inText ? p.headish : larger || (bold && doc.boldRare);
    let fresh = !p || !prev;
    if (!fresh) {
      const runsOn = prev.x1 > R - body && !/[.!?:;]\W*$/.test(prev.text) && gap < lead * 1.7 && Math.abs(prev.x0 - l.x0) < 2;
      const jump = lines[i - 1]?.kind || runsOn ? false : gap > lead * 1.28 + 1, sizeCh = Math.abs(l.size - p.size) > p.size * .08;
      const ended = /[.!?:;…"”»“)]\s*$/.test(prev.text), short = prev.x1 < R - W({ x0: L, x1: R }) * .1;
      const indent = l.x0 > L + l.size * .7 && prev.x0 < l.x0 - l.size * .6 && !p.li;
      fresh = jump || toc(l) || toc(prev) || (isNote && /^[\d*†‡§]/.test(l.text) && l.runs[0]?.sup) || sizeCh || headish !== p.headish || (li && (p.li || ended || short || prev.x0 !== l.x0)) || (indent && !p.headish) || (short && ended && !p.headish && prev.x1 < R - body * 4) || (p.li && l.x0 < p.x0 - 2) || (p.headish && bold !== p.bold);
    }
    if (fresh) { push(); p = { t: 'p', runs: [], text: '', size: l.size, headish, bold, small, li: li && !headish, x0: l.x0, y0: l.y0, page: pageNo, lines: 0, toc: !!toc(l), centred: Math.abs((l.x0 + l.x1) / 2 - (L + R) / 2) < 8 && l.x0 > L + body * 2 }; }
    // join the lines, undoing hyphenation
    if (p.text) {
      const m = p.text.match(/([\p{L}]+)[-\u00AD‐]$/u);
      const next = l.text.match(/^[\p{L}]+/u)?.[0];
      if (m && next && next[0] === next[0].toLowerCase()) {
        if (!doc.hyph.has((m[1] + '-' + next).toLowerCase())) { p.text = p.text.slice(0, -1); const r = p.runs[p.runs.length - 1]; r.s = r.s.replace(/[-\u00AD‐]\s*$/, ''); }
      } else { p.text += ' '; p.runs.push({ s: ' ' }); }
    }
    p.text += l.text; p.runs.push(...l.runs); p.lines++; p.endShort = l.x1 < R - W({ x0: L, x1: R }) * .12; p.y1 = l.y1;
    prev = l;
  }
  push();
}

// ---------- the whole document ----------
export async function openPdf(data, askPassword) {
  const task = pdfjs.getDocument({ data, wasmUrl: new URL('./vendor/', import.meta.url).href, useSystemFonts: true, isEvalSupported: false, enableXfa: false, verbosity: 0 });
  let gave = false;
  task.onPassword = (cb, why) => { const p = askPassword(why === 2); if (p === null) { gave = true; task.destroy(); } else cb(p); };
  try { return await task.promise; } catch (e) { throw new Error(gave ? 'This PDF is locked.' : /invalid pdf/i.test(e.message) ? 'This file is not a readable PDF.' : e.message); }
}

export async function convert(doc, opt = {}, say = () => {}) {
  const N = doc.numPages, pages = [];
  for (let n = 1; n <= N; n++) { say('Reading page', n, N); const p = await doc.getPage(n); pages.push(await readPage(p)); p.cleanup(); }

  // sizes: the body text is what most letters are set in
  const cnt = new Map(), boldN = [0, 0];
  for (const g of pages) for (const s of g.segs) { const k = Math.round(s.size * 2) / 2; cnt.set(k, (cnt.get(k) || 0) + s.n); boldN[0] += s.bold; boldN[1] += s.n; }
  const D = { body: mode(cnt) || 10, boldRare: boldN[0] < boldN[1] * .3, lead: 1.2, hyph: new Set() }, body = D.body, leads = [];
  for (const g of pages) {
    const s = g.segs.filter(s => Math.abs(s.size - body) < body * .06 && s.n > 20).sort((a, b) => a.y - b.y);
    for (let i = 1; i < s.length; i++) { const d = s[i].y - s[i - 1].y; if (Math.abs(s[i].x0 - s[i - 1].x0) < 3 && d > body * .9 && d < body * 2.6) leads.push(d / body); }
    for (const q of g.segs) for (const m of q.text.matchAll(/[\p{L}]+-[\p{L}]+/gu)) D.hyph.add(m[0].toLowerCase());
  }
  if (leads.length > 5) D.lead = pct(leads, .5);

  // running headers, footers and page numbers
  const rowsOf = g => { const r = []; for (const s of [...g.segs].sort((a, b) => a.y - b.y || a.x0 - b.x0)) { const t = r[r.length - 1]; if (t && Math.abs(t.y - s.y) < 3) { t.a.push(s); t.y0 = Math.min(t.y0, s.y0); t.y1 = Math.max(t.y1, s.y1); } else r.push({ y: s.y, y0: s.y0, y1: s.y1, a: [s] }); } return r; };
  const keyOf = r => r.a.map(s => s.text).join(' ').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase(), seen = new Map(), marg = [];
  pages.forEach((g, i) => { const r = rowsOf(g), top = r.filter(q => q.y1 < g.ph * .14).slice(0, 3), bot = r.filter(q => q.y0 > g.ph * .85).slice(-3);
    if (r.length) { r[0].edge = true; r[r.length - 1].edge = true; }
    marg[i] = [...top, ...bot]; for (const q of marg[i]) { const k = keyOf(q) + '|' + Math.round(q.y / 8); seen.set(k, (seen.get(k) || 0) + 1); } });
  const nums = q => { const t = q.a.map(s => s.text).join(' ').trim(), a = t.match(/^\d{1,4}(?=\s|$)/), b = t.match(/(^|\s)(\d{1,4})$/); return [a && +a[0], b && +b[2]].filter(v => v !== null); };
  const offs = new Map(); marg.forEach((m, i) => { for (const q of m) if (q.edge) for (const v of new Set(nums(q))) offs.set(v - i, (offs.get(v - i) || 0) + 1); });
  const off = mode(offs), offOk = (offs.get(off) || 0) >= Math.max(2, N * .3);  // printed page numbers follow the pages
  const need = N < 3 ? 99 : N < 6 ? 2 : 3;
  pages.forEach((g, i) => { const drop = new Set(); for (const q of marg[i]) { const t = q.a.map(s => s.text).join('').trim(), k = keyOf(q), y = Math.round(q.y / 8);
    const times = (seen.get(k + '|' + y) || 0) + (seen.get(k + '|' + (y - 1)) || 0) + (seen.get(k + '|' + (y + 1)) || 0);
    if (times >= need || (q.edge && offOk && nums(q).includes(i + off) && t.length < 110) || q.edge && /^[-–—\s|]*(p(age|\.)?\s*)?(\d{1,4}|[ivxlc]{1,7})([\s/]*(of|von|z|из)?\s*\d{0,4})?[-–—\s|]*$/i.test(t)) q.a.forEach(s => drop.add(s)); }
    g.segs = g.segs.filter(s => !drop.has(s)); });
  const pic = new Map(), pk = b => [b.x0, b.y0, b.x1, b.y1].map(v => Math.round(v / 5)).join();  // logos in the header
  for (const g of pages) for (const b of [...g.imgs, ...g.paths]) if (b.y1 < g.ph * .15 || b.y0 > g.ph * .87) pic.set(pk(b), (pic.get(pk(b)) || 0) + 1);
  for (const g of pages) for (const k of ['imgs', 'paths']) g[k] = g[k].filter(b => !(pic.get(pk(b)) >= need));

  // page by page into one list of blocks
  let blocks = [], figs = 0;
  for (let n = 0; n < N; n++) {
    const g = pages[n];
    if (g.garbled) { blocks.push({ t: 'img', kind: 'scan', page: n, box: { x0: 0, y0: 0, x1: g.pw, y1: g.ph } }); continue; }
    const f = figureAreas(g, body, opt);
    if (f.scan) { blocks.push({ t: 'img', kind: 'scan', page: n, box: { x0: 0, y0: 0, x1: g.pw, y1: g.ph } }); continue; }
    let segs = g.segs.filter(s => !f.out.some(r => inside(s, r, 1)));
    for (const s of [...segs]) if (/^[\p{Lu}„“"«]{1,2}$/u.test(s.text.trim()) && s.size > body * 1.8) {  // drop cap
      const t = segs.filter(q => q !== s && q.x0 >= s.x1 - 2 && q.x0 < s.x1 + body * 1.5 && q.y1 > s.y0 && q.y0 < s.y1).sort((a, b) => a.y - b.y);
      if (t.length) { t[0].runs = [{ s: s.text.trim() }, ...t[0].runs]; t[0].text = s.text.trim() + t[0].text; const x = Math.min(s.x0, ...segs.filter(q => q.y0 > s.y1).map(q => q.x0)); t.forEach(q => { q.x0 = x; }); segs = segs.filter(q => q !== s); }
    }
    const all = [...segs, ...f.out]; if (!all.length) continue;
    const page = [], notes = [];
    for (const col of order(all, Math.min(...all.map(s => s.x0)), Math.max(...all.map(s => s.x1)), body)) {
      let lines = toLines(col); const T = lines.filter(l => !l.kind);
      const more = moreAreas(lines, body, pct(T.map(l => l.x0), .15), pct(T.map(l => l.x1), .85), opt);
      for (const m of more.reverse()) lines.splice(m.from, m.to - m.from + 1, { ...m, y: m.y0, segs: [] });
      // footnotes: small text below the body text, starting with a number or a mark
      for (let k = 1; k < lines.length; k++) {
        const sm = l => l && !l.kind && l.size < body * .91;
        if (!sm(lines[k]) || lines[k - 1].kind || sm(lines[k - 1]) || lines[k].y0 < g.ph * .35 || !/^[\d*†‡§]/.test(lines[k].text)) continue;
        let e = k; while (sm(lines[e]) && !CAPTION.test(lines[e].text)) e++;
        paragraphs(lines.splice(k, e - k), D, n, notes, true); k--;
      }
      paragraphs(lines, D, n, page);
    }
    for (const b of notes) if (b.t === 'p') b.t = 'note';
    // text that runs on from the page before
    const flow = b => b.t === 'p' && !CAPTION.test(b.text), lastI = blocks.findLastIndex(flow), last = blocks[lastI], first = page.findIndex(flow);
    const tryJoin = (a, b) => a && b && !a.toc && !b.toc && !a.headish && !b.headish && !b.li && Math.abs(a.size - b.size) < .6 && !/[.!?:…"”»]\s*$/.test(a.text) && /^[\p{Ll}\d(„“"«]/u.test(b.text) && a.text.length > 30;
    const glue = (a, b) => { const m = a.text.match(/([\p{L}]+)[-\u00AD‐]$/u), nx = b.text.match(/^\p{L}+/u)?.[0];
      if (m && nx && !D.hyph.has((m[1] + '-' + nx).toLowerCase())) { a.text = a.text.slice(0, -1); a.runs[a.runs.length - 1].s = a.runs[a.runs.length - 1].s.replace(/[-\u00AD‐]\s*$/, ''); } else if (!m) { a.text += ' '; a.runs.push({ s: ' ' }); }
      a.text += b.text; a.runs.push(...b.runs); a.lines += b.lines; };
    if (first >= 0 && tryJoin(last, page[first])) { glue(last, page[first]); page.splice(first, 1); }
    for (let i = page.length - 1; i > 0; i--) if (flow(page[i])) { let j = i - 1; while (j >= 0 && !flow(page[j]) && page[j].kind !== 'formula') j--; if (j >= 0 && page[j].t === 'p' && tryJoin(page[j], page[i])) { glue(page[j], page[i]); page.splice(i, 1); } }
    blocks.push(...page, ...notes);
  }

  // headings
  for (let i = 0, j; i < blocks.length; i = j + 1) {  // many bold lines in a row are a list, not headings
    const bh = b => b && b.t === 'p' && b.headish && b.size <= body * 1.13; j = i; while (bh(blocks[i]) && bh(blocks[j + 1])) j++;
    if (j - i >= 3) for (let k = i; k <= j; k++) blocks[k].headish = false;
  }
  const heads = blocks.filter(b => b.t === 'p' && b.headish && !b.toc && !/(\.\s?){4,}/.test(b.text) && b.lines <= 4 && b.text.length < 180 && /\p{L}/u.test(b.text) && !CAPTION.test(b.text) && !(b.size <= body * 1.13 && /[.,;]$/.test(b.text) && b.text.length > 60));
  const sizes = [...new Set(heads.map(b => Math.round(b.size)))].sort((a, b) => b - a);
  for (const b of heads) {
    b.t = 'h'; const num = b.text.match(/^\s*(\d+(?:\.\d+)*)\.?\s*\p{L}/u);
    b.level = num ? Math.min(3, num[1].split('.').length) : b.size <= body * 1.13 ? 3 : sizes.indexOf(Math.round(b.size)) <= (sizes.length > 3 ? 1 : 0) ? 1 : 2;
  }
  // the PDF's own table of contents knows the chapters best
  const at = async d => { try { if (typeof d === 'string') d = await doc.getDestination(d); return !d ? -1 : typeof d[0] === 'object' ? await doc.getPageIndex(d[0]) : d[0] | 0; } catch (e) { return -1; } };
  let ol = (await doc.getOutline().catch(() => null)) || []; while (ol.length === 1 && ol[0].items?.length) ol = ol[0].items;
  const norm = s => s.toLowerCase().replace(/[^\p{L}\d]/gu, '');
  if (ol.length > 1) {
    const found = [];
    for (const o of ol.slice(0, 500)) {
      const p = await at(o.dest), t = norm(o.title || ''); if (p < 0 || !t) continue;
      const h = blocks.find(b => (b.t === 'h' || (b.t === 'p' && b.text.length < 160)) && b.page >= p && b.page <= p + 1 && !found.includes(b) && (norm(b.text) === t || (t.length > 5 && (norm(b.text).endsWith(t) || t.endsWith(norm(b.text)) && norm(b.text).length > 5))));
      if (h) { h.t = 'h'; found.push(h); }
      else { const i = blocks.findIndex(b => b.page >= p), b = { t: 'h', text: o.title, runs: [{ s: o.title }], page: p }; blocks.splice(i < 0 ? blocks.length : i, 0, b); found.push(b); }
    }
    const numbered = found.filter(b => /^\s*\d+\s*\p{L}/u.test(b.text)).length > 1;
    if (found.length) for (const b of blocks) if (b.t === 'h') { const m = b.text.match(/^\s*(\d+(?:\.\d+)*)\s*\p{L}/u); b.level = m && numbered ? Math.min(3, m[1].split('.').length) : found.includes(b) ? 1 : Math.max(2, b.level || 2); }
  }
  // a heading set in two lines
  for (let i = blocks.length - 1; i > 0; i--) { const a = blocks[i - 1], b = blocks[i]; if (a.t === 'h' && b.t === 'h' && a.level === b.level && a.page === b.page && a.size === b.size && b.y0 - a.y1 < a.size * .9 && !/^\d/.test(b.text)) { a.text += ' ' + b.text; a.runs.push({ s: ' ' }, ...b.runs); blocks.splice(i, 1); } }

  for (let i = blocks.length - 1; i > 0; i--) { const a = blocks[i - 1], b = blocks[i]; if (b.t === 'h' && b.level === 1 && a.page === b.page && a.t !== 'img' && /^(chapter|kapitel|kapitola|глава|розділ|часть|part|teil|část|časť|rozdział|κεφάλαιο|chapitre|capítulo|capitolo|fejezet)\s*\S{1,8}$/iu.test(a.text)) { b.text = a.text + ': ' + b.text; b.runs = [{ s: b.text }]; blocks.splice(--i, 1); } }

  // draw the pictures
  const need2 = new Map(); for (const b of blocks) if (b.t === 'img') need2.set(b.page, [...(need2.get(b.page) || []), b]);
  let k = 0; const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  for (const [n, list] of need2) {
    say('Drawing pictures', ++k, need2.size);
    const p = await doc.getPage(n + 1), g = pages[n], S = Math.min(3.2, Math.sqrt(14e6 / (g.pw * g.ph)));
    cv.width = Math.ceil(g.pw * S); cv.height = Math.ceil(g.ph * S); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
    await p.render({ canvas: null, canvasContext: cx, viewport: p.getViewport({ scale: S }), intent: 'print', background: '#fff' }).promise; p.cleanup();
    for (const b of list) { b.pics = await crop(cv, cx, b, S, g.segs); figs += b.pics.length; }
  }
  blocks = blocks.filter(b => b.t !== 'img' || b.pics.length);
  const info = (await doc.getMetadata().catch(() => ({}))).info || {};
  return { blocks, info, body, figs, scans: blocks.filter(b => b.kind === 'scan').length, pages: N };
}

// Cuts an area out of the drawn page, without empty margins; tall tables and scans in several parts so that they stay readable.
async function crop(cv, cx, b, S, segs) {
  const m = b.kind === 'scan' ? 0 : 3; let top = b.box.y0 - m, bot = b.box.y1 + m;
  if (m) for (const s of segs) if (s.x1 > b.box.x0 && s.x0 < b.box.x1 && !inside(s, b.box)) {  // keep the lines next to it out
    if (s.y1 < b.box.y0 + s.size && s.y1 > top) top = Math.min(b.box.y0 - .6, s.y1); if (s.y0 > b.box.y1 - s.size && s.y0 < bot) bot = Math.max(b.box.y1 + .6, s.y0);
  }
  const X0 = Math.max(0, Math.floor((b.box.x0 - m) * S)), Y0 = Math.max(0, Math.floor(top * S));
  const w = Math.min(cv.width, Math.ceil((b.box.x1 + m) * S)) - X0, h = Math.min(cv.height, Math.ceil(bot * S)) - Y0;
  if (w < 8 || h < 8) return [];
  const d = cx.getImageData(X0, Y0, w, h).data, row = new Uint32Array(h), col = new Uint32Array(w); let photo = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, v = d[i] + d[i + 1] + d[i + 2]; if (v < 690) { row[y]++; col[x]++; } if (v > 120 && v < 600) photo++; }
  let x0 = 0, x1 = w - 1, y0 = 0, y1 = h - 1; while (x0 < x1 && col[x0] < 1) x0++; while (x1 > x0 && col[x1] < 1) x1--; while (y0 < y1 && row[y0] < 1) y0++; while (y1 > y0 && row[y1] < 1) y1--;
  if (x1 - x0 < 6 || y1 - y0 < 6) return [];
  const P = 6; x0 = Math.max(0, x0 - P); y0 = Math.max(0, y0 - P); x1 = Math.min(w - 1, x1 + P); y1 = Math.min(h - 1, y1 + P);
  const cuts = [y0], cw = x1 - x0 + 1, max = cw * .62;
  if ((b.kind === 'table' || b.kind === 'scan') && y1 - y0 > cw * .8) while (y1 - cuts[cuts.length - 1] > max * 1.25) {
    const a = cuts[cuts.length - 1]; let best = Math.round(a + max), v = 1e9;
    for (let y = Math.round(a + max * .7); y < Math.min(y1, a + max * 1.15); y++) { let s = 0; for (let k = -3; k <= 3; k++) s += row[Math.min(h - 1, y + k)]; s += Math.abs(y - a - max) * .02; if (s < v) { v = s; best = y; } }
    cuts.push(best);
  }
  cuts.push(y1 + 1); const out = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const c = document.createElement('canvas'), k = Math.min(1, 1600 / cw); c.width = Math.round(cw * k); c.height = Math.max(1, Math.round((cuts[i + 1] - cuts[i]) * k));
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(cv, X0 + x0, Y0 + cuts[i], cw, cuts[i + 1] - cuts[i], 0, 0, c.width, c.height);
    const jpg = b.photo || (b.kind === 'scan' && photo > w * h * .12), blob = await new Promise(r => c.toBlob(r, jpg ? 'image/jpeg' : 'image/png', .88));
    out.push({ blob, w: c.width, h: c.height, ext: jpg ? 'jpg' : 'png', pt: Math.round(cw / S) });
  }
  return out;
}
export const html = b => tidy(runsHtml(b.runs).replace(/\u00AD/g, ''));
