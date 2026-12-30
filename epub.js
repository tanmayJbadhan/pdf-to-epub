// Blocks -> EPUB 3 file (also readable by EPUB 2 readers).
import { esc, html } from './convert.js';
const enc = new TextEncoder();
const T = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc = b => { let c = ~0; for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
const deflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

export async function zip(files) {  // [name, Uint8Array, store?]
  const out = [], dir = []; let off = 0;
  for (const [name, data, store] of files) {
    const n = enc.encode(name), z = store ? data : await deflate(data), h = new DataView(new ArrayBuffer(30)), c = crc(data);
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(8, store ? 0 : 8, true); h.setUint16(12, 0x21, true);
    h.setUint32(14, c, true); h.setUint32(18, z.length, true); h.setUint32(22, data.length, true); h.setUint16(26, n.length, true);
    const d = new DataView(new ArrayBuffer(46)); d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true);
    new Uint8Array(d.buffer).set(new Uint8Array(h.buffer, 4, 26), 6); d.setUint32(42, off, true);
    out.push(new Uint8Array(h.buffer), n, z); dir.push(new Uint8Array(d.buffer), n); off += 30 + n.length + z.length;
  }
  const size = dir.reduce((s, b) => s + b.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...out, ...dir, new Uint8Array(e.buffer)], { type: 'application/epub+zip' });
}

const page = (title, body) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>\n${body}\n</body></html>`;
export const CSS = `body{font-family:serif;line-height:1.4;margin:0 4%}
h1,h2,h3{line-height:1.2;text-align:left;break-after:avoid}h1{font-size:1.5em;margin:1.2em 0 .7em}h2{font-size:1.15em;margin:1.2em 0 .4em}h3{font-size:1em;margin:1em 0 .3em}
p{margin:0;text-indent:1.3em;text-align:justify}h1+p,h2+p,h3+p,.fig+p,.first{text-indent:0}
.li{text-indent:-1.1em;margin:.25em 0 .25em 1.3em;text-align:left}.c{text-align:center;text-indent:0;margin:.4em 0}.cap{font-size:.88em;text-indent:0;text-align:left;margin:.2em 0 1em}
.note{font-size:.85em;text-indent:0;margin:.4em 0;padding-left:.8em;border-left:2px solid #999}
.fig{text-align:center;margin:.9em 0;break-inside:avoid}.fig img{max-width:100%;height:auto}`;

// One block as XHTML. src(picture) gives its address.
const CAP = /^\s*(fig|table|tab\.|abb|tabelle|obr|tabuľka|tabulka|рис|табл|σχήμα|εικόνα|πίνακας|rys|tabela|tableau|figura|tabla|chart|graf|scheme)/i;
export function blockHtml(b, src) {
  if (b.t === 'img') return b.pics.map(p => `<div class="fig"><img src="${src(p)}" alt="${b.kind === 'scan' ? 'Page ' + (b.page + 1) : b.kind}"/></div>`).join('\n');
  const h = html(b); if (!h) return '';
  if (b.t === 'h') { const t = 'h' + (b.level || 2); return `<${t}>${h.replace(/<\/?[bi]>/g, '')}</${t}>`; }
  if (b.t === 'note') return `<p class="note">${h}</p>`;
  const c = CAP.test(b.text) && b.text.length < 700 ? 'cap' : b.li ? 'li' : b.centred && b.lines < 4 ? 'c' : '';
  return `<p${c ? ` class="${c}"` : ''}>${h}</p>`;
}

export async function toEpub(blocks, meta) {
  const files = [['mimetype', enc.encode('application/epub+zip'), true]], man = [], spine = [], toc = [];
  const pics = blocks.flatMap(b => b.pics || []); pics.forEach((p, i) => { p.name = `img/p${String(i + 1).padStart(4, '0')}.${p.ext}`; });
  const chapters = []; let cur = null;
  for (const b of blocks) { if (!cur || (b.t === 'h' && b.level === 1 && cur.b.some(q => q.t !== 'h'))) chapters.push(cur = { b: [], title: '' }); if (b.t === 'h' && b.level === 1 && !cur.title) cur.title = b.text; cur.b.push(b); }
  const put = (n, s) => files.push(['OEBPS/' + n, typeof s === 'string' ? enc.encode(s) : s, false]);
  chapters.forEach((c, i) => { const n = `c${String(i + 1).padStart(3, '0')}`; c.title ||= i ? 'Part ' + (i + 1) : meta.title;
    put(n + '.xhtml', page(c.title, c.b.map(b => blockHtml(b, p => p.name)).filter(Boolean).join('\n')));
    man.push(`<item id="${n}" href="${n}.xhtml" media-type="application/xhtml+xml"/>`); spine.push(`<itemref idref="${n}"/>`); toc.push([c.title, n + '.xhtml']); });
  for (const [i, p] of pics.entries()) { files.push(['OEBPS/' + p.name, new Uint8Array(await p.blob.arrayBuffer()), true]); man.push(`<item id="p${i}" href="${p.name}" media-type="image/${p.ext === 'jpg' ? 'jpeg' : 'png'}"/>`); }
  const uid = 'urn:uuid:' + [...crypto.getRandomValues(new Uint8Array(16))].map((b, i) => (i === 6 ? b & 15 | 64 : i === 8 ? b & 63 | 128 : b).toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  put('style.css', CSS);
  put('nav.xhtml', page('Contents', `<nav epub:type="toc"><h1>Contents</h1><ol>${toc.map(([t, h]) => `<li><a href="${h}">${esc(t)}</a></li>`).join('')}</ol></nav>`));
  put('toc.ncx', `<?xml version="1.0" encoding="UTF-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${uid}"/></head><docTitle><text>${esc(meta.title)}</text></docTitle><navMap>${toc.map(([t, h], i) => `<navPoint id="n${i}" playOrder="${i + 1}"><navLabel><text>${esc(t)}</text></navLabel><content src="${h}"/></navPoint>`).join('')}</navMap></ncx>`);
  put('content.opf', `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${uid}</dc:identifier><dc:title>${esc(meta.title)}</dc:title>${meta.author ? `<dc:creator>${esc(meta.author)}</dc:creator>` : ''}<dc:language>${meta.lang || 'en'}</dc:language><meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="css" href="style.css" media-type="text/css"/>${man.join('')}</manifest><spine toc="ncx">${spine.join('')}</spine></package>`);
  files.splice(1, 0, ['META-INF/container.xml', enc.encode('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'), false]);
  return zip(files);
}
