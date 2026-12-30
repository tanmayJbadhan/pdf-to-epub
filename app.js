import { openPdf, convert, toEpub, metaOf } from './reader.js';
import { blockHtml, CSS } from './epub.js';
const $ = id => document.getElementById(id);
$('book').textContent = CSS.replace(/^body\{.*?\}\n/, '').replace(/(^|\})([^{}]+)\{/g, (m, a, s) => a + s.split(',').map(x => '#view ' + x.trim()).join(',') + '{');
let doc = null, res = null, name = '', urls = [], lang = 'en', busy = false;
const say = (t, n, N) => { $('prog').hidden = false; $('msg').className = ''; $('msg').textContent = N ? `${t} ${n} of ${N}` : t; $('bar').firstElementChild.style.width = (N ? n / N * 100 : 0) + '%'; };
const fail = e => { $('prog').hidden = false; $('msg').className = 'err'; $('msg').textContent = e.message || String(e); };

export async function load(file) {
  if (busy) return; busy = true; $('res').hidden = true;
  try {
    say('Opening the PDF'); if (doc) doc.loadingTask?.destroy?.();
    doc = await openPdf(new Uint8Array(await file.arrayBuffer()), wrong => prompt(wrong ? 'Wrong password. Password of this PDF:' : 'This PDF is locked. Its password:'));
    name = file.name.replace(/\.pdf$/i, '').replace(/_+/g, ' ');
    $('title').value = $('author').value = ''; await run();
  } catch (e) { fail(e); } finally { busy = false; }
}
async function run() {
  res = await convert(doc, { tables: $('tables').value }, say);
  if (!res.blocks.length) throw new Error('No text or pictures found in this PDF.');
  const m = metaOf(res, name); lang = m.lang; if (!$('title').value) $('title').value = m.title; if (!$('author').value) $('author').value = m.author;
  urls.forEach(URL.revokeObjectURL); urls = [];
  $('view').innerHTML = res.blocks.map(b => blockHtml(b, p => { const u = URL.createObjectURL(p.blob); urls.push(u); return u; })).join('\n'); $('dev').scrollTop = 0;
  const ch = res.blocks.filter(b => b.t === 'h' && b.level === 1).length;
  $('sum').textContent = `${res.pages} pages, ${ch} ${ch === 1 ? 'chapter' : 'chapters'}, ${res.figs} ${res.figs === 1 ? 'picture' : 'pictures'}.` + (res.scans ? ` ${res.scans} ${res.scans === 1 ? 'page has' : 'pages have'} no readable text (a scan) and ${res.scans === 1 ? 'is' : 'are'} kept as pictures.` : '');
  $('prog').hidden = true; $('res').hidden = false;
}
export const make = () => toEpub(res.blocks, { title: $('title').value.trim() || name, author: $('author').value.trim(), lang });
const fileName = () => ($('title').value.trim() || name).replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 90) + '.epub';

$('drop').onclick = () => $('file').click(); $('drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } };
$('file').onchange = () => { const f = $('file').files[0]; $('file').value = ''; if (f) load(f); };
for (const t of ['dragenter', 'dragover']) addEventListener(t, e => { e.preventDefault(); $('drop').classList.add('over'); });
for (const t of ['dragleave', 'drop']) addEventListener(t, e => { e.preventDefault(); $('drop').classList.remove('over'); });
addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) load(f); });
$('tables').onchange = async () => { if (busy || !doc) return; busy = true; $('res').hidden = true; try { await run(); } catch (e) { fail(e); } finally { busy = false; } };
$('save').onclick = async () => { const a = document.createElement('a'); a.href = URL.createObjectURL(await make()); a.download = fileName(); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
