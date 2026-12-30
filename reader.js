// What the reader's own page uses: PDF file in, EPUB out. Also used by app.js.
import { openPdf, convert } from './convert.js';
import { toEpub } from './epub.js';
export { openPdf, convert, toEpub };

const LANG = [['ru', /[ыэъё]/i], ['uk', /[іїєґ]/i], ['bg', /[а-я]/i], ['el', /[α-ω]/i], ['cs', /[řěů]/i], ['sk', /[ľĺŕ]/i], ['pl', /[łąęż]/i], ['hu', /[őű]/i], ['ro', /[ășț]/i], ['de', /[äöüß]/i], ['es', /[ñ¿¡]/i], ['fr', /[çêèœ]/i]];
const langOf = t => { const s = t.slice(0, 60000), L = s.replace(/[^\p{L}]/gu, '').length || 1; for (const [l, r] of LANG) { const n = (s.match(new RegExp(r.source, 'gi')) || []).length; if (n / L > .004) return l; } return 'en'; };

export function metaOf(res, fileName) {
  const t = (res.info.Title || '').trim(), junk = t.length < 8 || !t.includes(' ') || /\.(docx?|pdf|indd|tex|dvi|pptx?|xlsx?|rtf)\b|^microsoft|^untitled|^powerpoint/i.test(t);
  const big = res.blocks.filter(b => b.t === 'h' && b.page === 0 && b.size > res.body * 1.4 && b.text.length > 7 && !/^(contents|inhalt|obsah|содержание|περιεχόμενα)/i.test(b.text)).sort((a, b) => b.size - a.size)[0];
  return { title: !junk ? t : big ? big.text.slice(0, 140) : fileName.replace(/\.pdf$/i, '').replace(/_+/g, ' '),
    author: /\p{L}{2}/u.test(res.info.Author || '') ? res.info.Author.trim() : '', lang: langOf(res.blocks.map(b => b.text || '').join(' ')) };
}
export async function pdfToEpub(file, { say, askPassword, tables = 'picture' } = {}) {
  const doc = await openPdf(new Uint8Array(await file.arrayBuffer()), askPassword || (() => null));
  try {
    const res = await convert(doc, { tables }, say);
    if (!res.blocks.length) throw new Error('No text or pictures found in this PDF.');
    return { epub: await toEpub(res.blocks, metaOf(res, file.name)), scans: res.scans, pages: res.pages };
  } finally { doc.loadingTask?.destroy?.(); }
}
