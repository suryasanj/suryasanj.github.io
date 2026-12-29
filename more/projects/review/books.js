'use strict';
/* The dictionaries, for looking a word up over whatever is being reviewed. They come in a file of their own (Dictionaries.pack). */
const NAMES = { dedr: 'DEDR', kittel: 'Kittel', ksp: 'KSP', gundert: 'Gundert', brown: 'Brown', cdial: 'CDIAL', mw: 'MW', tulu: 'Tulu Lexicon' }, TONGUE = { tulu: 'Tulu', kittel: 'Kannada', ksp: 'Kannada', gundert: 'Malayalam', brown: 'Telugu' };
let B = null, bookHead = null; // B: {each, books: [[src, name, count]]}
const kept = new Map(), often = new Map();
async function bpart(name) {
  if (kept.has(name)) { const v = kept.get(name); kept.delete(name); kept.set(name, v); return v; }
  const raw = await get('books', name), v = raw ? await unseal(keys, name, raw) : null; kept.set(name, v); if (kept.size > 60) kept.delete(kept.keys().next().value); return v;
}
async function openBooks(file, h, start, told) {
  if (head && h.salt !== head.salt) throw new Error('These dictionaries were made with another password than the review file. Open the newer review file first.');
  const all = Object.entries(h.parts), end = Math.max(...all.map(([, [a, n]]) => a + n)); if (file.size < start + end) throw new Error('The file has not all arrived yet. Open it in Files first, then try again.');
  const was = h.piece && await get('kv', 'pieces'), on = was && was.made === h.made ? was : { made: h.made, got: [] }; // large files can come in pieces, in any order
  if (!on.got.length) { await drop('kv', 'books'); bookHead = B = null; kept.clear(); often.clear(); await tx('books', 'readwrite', (o) => { o.clear(); }); }
  for (let n = 0; n < all.length;) { // some megabytes at a time: a phone has little memory
    const from = all[n][1][0]; let to = from, m = n; while (m < all.length && to - from < 6e6) to = all[m][1][0] + all[m++][1][1];
    const b = await file.slice(start + from, start + to).arrayBuffer(); await tx('books', 'readwrite', (o) => { for (const [name, [a, k]] of all.slice(n, m)) o.put(b.slice(a - from, a - from + k), name); }); n = m; told(Math.round(100 * n / all.length));
  }
  if (h.piece) { on.got = [...new Set([...on.got, h.piece[0]])]; await put('kv', 'pieces', on); if (on.got.length < h.piece[1]) return on.got.length; }
  await drop('kv', 'pieces'); const { parts, taken, piece, ...few } = h; await put('kv', 'books', few); bookHead = few; return true;
}
async function readyBooks() { if (!B && bookHead) B = await bpart('about'); return B; }

/* ---- finding */
const bare = (s) => s.toLowerCase().replace(/ζ/g, 'st').replace(/ə/g, 'u').replace(/[εɛ]/g, 'e').replace(/ŋ/g, 'n').replace(/ʰ/g, 'h').normalize('NFD').replace(/[\p{M}·˘]/gu, '');
const shard = (w) => (/^[a-z0-9]/.test(w) ? w[0] : '_');
function span(rows, w) { // the rows that begin with w, by halves: they are sorted by code point
  const less = (a, b) => { const x = [...a], y = [...b]; for (let n = 0; n < x.length && n < y.length; n++) if (x[n] !== y[n]) return x[n].codePointAt(0) < y[n].codePointAt(0); return x.length < y.length; };
  let a = 0, z = rows.length; while (a < z) { const m = (a + z) >> 1; if (less(rows[m][0], w)) a = m + 1; else z = m; } z = a; while (z < rows.length && rows[z][0].startsWith(w)) z++; return rows.slice(a, z);
}
async function byWord(src, t) { // [exact places], [places that begin so]
  const typed = t.trim().toLowerCase().normalize('NFC').replace(/^[-*]+|[-*]+$/g, ''), f = bare(typed), marks = !/^[\x20-\x7e]*$/.test(typed); if (!f) return [[], []];
  const like = marks ? typed.replace(/r̥/g, 'r̩').replace(/ṃ/g, 'ṁ').replace(/ɛ/g, 'ε') : null, one = new Set(), more = new Set(), said = (x) => (src === 'cdial' ? x.normalize('NFD').replace(/\u0301/g, '').normalize('NFC') : x), want = like && said(like); // Turner's accents need not be typed
  for (const [fold, forms] of span((await bpart(`k/${src}/${shard(f)}`)) || [], f)) for (const [form, at] of forms) if (!like || said(form).startsWith(want) || (src === 'mw' && fold === f)) for (const o of at) (like ? said(form) === want || (src === 'mw' && fold === f) : fold === f) ? one.add(o) : more.add(o);
  return [[...one].sort((a, b) => a - b), [...more].filter((o) => !one.has(o)).sort((a, b) => a - b)];
}
async function byMeaning(src, t) { // every word, the last as a beginning
  if (!often.has(src)) often.set(src, new Set((await bpart(`often/${src}`)) || []));
  const ws = bare(t).replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) || []; let got = null, skipped = [];
  for (const [n, w] of ws.entries()) { if (often.get(src).has(w)) { skipped.push(w); continue; }
    const rows = span((await bpart(`m/${src}/${shard(w)}`)) || [], w), exact = rows.filter((r) => r[0] === w), use = exact.length || n < ws.length - 1 ? exact : rows, s = new Set(); for (const [, d] of use) { let o = 0; for (const x of d) s.add(o += x); } got = got ? new Set([...got].filter((o) => s.has(o))) : s; }
  return [got ? [...got].sort((a, b) => a - b) : [], skipped];
}

/* ---- an entry as the dictionary has it, with your edits and its links */
const spellings = (t) => { const s = t.replace(/^[-*]+|[-.,;]+$/g, ''), a = [s.replace(/[()]/g, ''), s.replace(/\([^)]*\)/g, '')]; return [...a, ...a.map((x) => x.replace(/-/g, ''))]; }, exactly = (t) => spellings(t.toLowerCase().normalize('NFC')).map((x) => x.trim()).filter(Boolean);
const headOf = (box) => box.querySelector('.hd > b, .hd > .tm b') || box.querySelector('.sn b');
async function drawn(src, o) {
  const r = ((await bpart(`e/${src}/${Math.floor(o / B.each)}`)) || [])[o % B.each]; if (!r) return null; const [id, html, edits, links] = r;
  const e = make('article', { className: 'e ' + src, innerHTML: html }), part1 = (i) => (i === id ? e : [...e.querySelectorAll('.un')].find((x) => x.id === i));
  for (const [i, x] of Object.entries(edits)) { const box = part1(i); if (!box) continue; for (const [f, [v]] of Object.entries(x)) {
    const w = f.startsWith('word:') ? f.slice(5).split('|') : null, b = f === 'form' ? headOf(box) : w ? [...box.querySelectorAll('.ln')].filter((l) => l.querySelector('.lg').title === w[0]).flatMap((l) => [...l.querySelectorAll('b')]).find((y) => y.textContent === w.slice(1).join('|')) : null;
    if (b) { if (b.textContent !== v) b.after(make('small', { textContent: ` was ${b.textContent}` })); b.dataset.was = b.textContent; b.textContent = v; b.classList.add('by-you'); } else if (f === 'gloss' || f === 'note') box.append(make('div', {}, make('span', { className: 'by you', textContent: 'you ' }), v)); } }
  for (const box of [e, ...e.querySelectorAll('.un')]) tie(src, e, box, links[box === e ? id : box.id] || []);
  for (const a of e.querySelectorAll('a.no')) a.removeAttribute('href');
  e.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id')); return e;
}
function tie(src, e, box, xs) { // as on the Mac: a word with an entry of its own elsewhere leads there; what no word stands for hangs on the headword
  if (!xs.length) return; const own = (x) => (x.closest('.un') || e) === box, to = new Map(), lines = src === 'dedr' ? [...box.querySelectorAll('.ln')] : [], top = headOf(box);
  const list = (src === 'dedr' ? lines.flatMap((l) => [...l.querySelectorAll('b')].map((b) => [b, l.querySelector('.lg').title])) : [...box.querySelectorAll('.sn b, .sn i')].filter((b) => own(b) && b !== top).map((b) => [b, ''])).map(([b, lang]) => { const t = b.dataset.was || b.dataset.k || b.textContent, k = exactly(t); return { b, lang, t, k, f: k.map(bare) }; });
  for (const x of xs) { const [s, , form, , , said = [], was] = x, lang = src === 'dedr' ? TONGUE[s] : '';
    let hit = said.flatMap((w) => { const [l, ...r] = w.split('|'), t = r.join('|'), k = exactly(t), same = list.filter((y) => y.lang === l), a = same.filter((y) => y.t === t); return a.length ? a : same.filter((y) => y.k.some((z) => k.includes(z))); });
    if (!hit.length && !said.length && (src !== 'dedr' || lang)) { const k = exactly(was || form), near = list.filter((y) => !lang || y.lang === lang); hit = near.filter((y) => y.k.some((z) => k.includes(z))); if (!hit.length && src === 'dedr') { const f = k.map(bare); hit = near.filter((y) => y.f.some((z) => f.includes(z))); } }
    if (!hit.length && src === 'dedr') hit = lines.filter((l) => l.querySelector('.lg').title === lang).slice(0, 1).map((l) => ({ b: l.querySelector('.lg') }));
    if (!hit.length && top) hit = [{ b: top }]; for (const b of new Set(hit.map((y) => y.b))) to.set(b, [...(to.get(b) || []), x]); }
  for (const [el, ys] of to) { el.classList.add('to'); if (ys.every((y) => y[4])) el.classList.add('q'); el.role = 'link'; el.tabIndex = 0; el.onclick = (ev) => { ev.stopPropagation(); ys.length === 1 ? look({ at: [[ys[0][0], ys[0][1]]] }) : choose(el.textContent, ys); }; el.onkeydown = (ev) => { if (ev.key === 'Enter') el.click(); }; }
}
function choose(word, ys) { const shut = sheetIn('pick', word, ys.map((y) => make('button', { type: 'button', className: 'hit', onclick: () => { shut(); look({ at: [[y[0], y[1]]] }); } }, make('small', { textContent: NAMES[y[0]] || y[0] }), make('b', { textContent: y[2] }), y[4] ? ' ?' : '', make('small', { textContent: y[3] })))); }
async function tuluCard(id) {
  const n = pos().get(id), r = L.rows[n]; if (!r) return null; const e = (await part(`lexicon/${Math.floor(n / L.each)}`))[n % L.each], v = (f) => { const a = val(id, f); return a ? a.value || '' : ((e.values || {})[f] || {}).value || ''; }, defs = JSON.parse(v('defs') || '[]'), cogs = JSON.parse(v('cognates') || '[]');
  return make('article', { className: 'e' }, make('div', { className: 'hd' }, make('b', { textContent: v('sysb') || r[2] }), r[1] ? make('sup', { textContent: r[1] }) : null, make('span', { className: 'pos', textContent: v('pos') }), make('small', { textContent: e.kn || '' })), v('invalid') ? make('p', { textContent: `Not a word: ${v('invalid')}` }) : null,
    make('p', { textContent: defs.map((d) => [d.en, d.kn].filter(Boolean).join(' · ')).join('; ') }), cogs.length ? make('p', {}, cogs.flatMap((c, k) => [k ? '; ' : '', `${c.lang || ''} `, Object.assign(make('b', { className: 'to', role: 'link', tabIndex: 0, textContent: c.form }), { onclick: () => look({ q: c.form, how: 'word' }) }), c.gloss ? ` “${c.gloss}”` : ''])) : null);
}

/* ---- entries a derivation can name, as on the Mac: {src, id, form, gloss, at (the page), hom} */
const CITED = ['mw', 'cdial', 'kittel', 'gundert'];
const PLAIN = { H: 'Hindi', M: 'Marathi', P: 'Panjabi', B: 'Bengali', G: 'Gujarati', Or: 'Oriya', N: 'Nepali', S: 'Sindhi', L: 'Lahnda', K: 'Kashmiri', Ko: 'Konkani', Ku: 'Kumauni', Mth: 'Maithili', Bi: 'Bihari', Aw: 'Awadhi', Garh: 'Garhwali', Marw: 'Marwari', Sk: 'Sanskrit', Md: 'Maldivian' };
function turner(box, id, f, exact) { // CDIAL: the headword, or the word under it that was looked for, in its language, spelt as Turner has it
  const h = headOf(box), top = box.querySelector('.sn > div'), said = (n) => { let t = ''; for (let x = n.nextSibling; x && !(x.nodeType === 1 && x.matches('.lg, .s')); x = x.nextSibling) t += x.textContent; return (t.match(/'\*?([^']+)'/) || [])[1] || ''; }, first = ((top ? top.textContent : '').match(/'\*?([^']+)'/) || [])[1] || '';
  const whole = { src: 'cdial', id, form: (/\*\s*$/.test((h && h.previousSibling && h.previousSibling.textContent) || '') ? '*' : '') + ((h && h.textContent) || '').replace(/[\s:,-]+$/, ''), gloss: first, at: id, hom: '' }; if (!exact || !f || bare(whole.form).replace(/^\*/, '') === f) return whole;
  let lang = ''; const hits = []; for (const x of box.querySelectorAll('.sn .lg, .sn i.s')) { if (x.matches('.lg')) { const k = x.textContent.replace(/\.$/, ''); lang = PLAIN[k] || x.title.split(/ \(|[;,:]|\. |Examples/)[0].replace(/^or /, '').trim(); } else if (lang && bare(x.textContent).replace(/[-°]/g, '') === f) hits.push([x, lang]); }
  const near = ['Konkani', 'Marathi', 'Hindi', 'Prakrit', 'Pali', 'Gujarati'], rank = (l) => (near.indexOf(l) + 1 || 9); hits.sort((p, q) => rank(p[1]) - rank(q[1])); // what Tulu is likeliest to have borrowed from
  if (!hits.length) return whole; const [x, l] = hits[0]; return { ...whole, form: x.textContent, lang: l, gloss: said(x) || first, under: whole.form };
}
const flat = (h) => { let t = h.replace(/<[^>]*>/g, ' '); while (/\([^()]*\)/.test(t)) t = t.replace(/\([^()]*\)/g, ' '); return t.replace(/\s+/g, ' '); };
let ranked = ['', []];
async function nearest(src, t, os) { // the entries whose meaning begins with it first
  if (ranked[0] === src + t) return ranked[1]; const w = t.toLowerCase().trim(), out = [];
  for (const o of os.slice(0, 2000)) { const r = ((await bpart(`e/${src}/${Math.floor(o / B.each)}`)) || [])[o % B.each]; if (!r) continue; const s = src === 'cdial' ? (flat(r[1]).match(/'\*?([^']+)'/) || ['', ''])[1].toLowerCase().replace(/^(?:to|an?|the) /, '') : flat(r[1].slice(r[1].indexOf('class="sn') + 10)).toLowerCase().replace(/^[^a-z]*(?:(?:an?|the|to|m|n|f|mfn|s)\b[ .]*)*/, ''), at = s.search(new RegExp('\\b' + w.replace(/[^a-z]+/g, '\\W+') + '\\b')); if (at >= 0 || src !== 'cdial') out.push([at < 0 ? 1e6 : at, s.length, o]); }
  const xs = out.sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2]); ranked = [src + t, xs]; return xs;
}
async function namable(src, t, from, count) { // [entries, how many there are]
  const [a, b] = await byWord(src, t), found = /^[a-z][a-z' -]{2,}$/i.test(t) ? (await byMeaning(src, t))[0] : [], loose = src === 'cdial' && !a.length, m = !found.length || ((a.length || b.length) && !loose) ? found : await nearest(src, t, found), all = [...new Set(loose ? [...m, ...b.slice(0, 40), ...found] : [...a, ...b.slice(0, 40), ...m])], f = bare(t.trim().replace(/^[-*]+/, '')), out = [];
  for (const o of all.slice(from, from + count)) {
    const r = ((await bpart(`e/${src}/${Math.floor(o / B.each)}`)) || [])[o % B.each]; if (!r) continue;
    const box = new DOMParser().parseFromString(`<article>${r[1]}</article>`, 'text/html').querySelector('article'), subs = [...box.querySelectorAll('.un')];
    if (src === 'cdial') { const x = turner(box, r[0], f, a.includes(o)), e = r[2][r[0]] || {}; if (!x.under) { if (e.form) x.form = e.form[0]; if (e.gloss) x.gloss = e.gloss[0]; } out.push(x); continue; }
    const one = (el, id) => { const h = headOf(el), form = ((r[2][id] || {}).form || [])[0] || (h && (h.dataset.k || h.textContent)) || '', own = [...el.querySelectorAll('.sn')].find((x) => (x.closest('.un') || box) === el), d = own ? [...own.children].find((x) => !x.classList.contains('eq')) || own : null, c = d && d.cloneNode(true); if (c) c.querySelectorAll('.a, .l, .x, .nr').forEach((x) => (x.textContent === 'N.' ? x.replaceWith('name') : x.remove()));
      if (c && src === 'gundert') c.querySelectorAll('.s').forEach((x) => x.remove());
      const said = c ? c.textContent.replace(/\s+/g, ' ') : ''; let g = said; while (/\([^()]*\)/.test(g)) g = g.replace(/\([^()]*\)/g, ''); if (!/\p{L}/u.test(g)) g = said;
      g = g.replace(/\bN\. (?=of|pr)/g, 'name ').replace(/\bTbh\./g, 'tadbhava').replace(/\s+/g, ' ').replace(/\s+([,;.])/g, '$1').replace(/^[^\p{L}\p{N}=(]+/u, '').replace(/^(?:\S+ S\. )?(?:(?:[A-Z]{1,2}|Te|Tu|Tdbh|No|aM|v|n|f|[a-z]{3}|\d+)\.,?\s*(?=\S))+/, '').split(/;|\.(?=\s|$)/)[0].replace(/[\s,]+$/, '').trim(); if (g.length > 70) g = g.slice(0, 70).replace(/[ ,]+\S*$/, '');
      const no = el.querySelector('.hd .no'), hom = el.querySelector('.hd sup'); return { src, id, form, gloss: g, at: src === 'kittel' ? String(+id.slice(1, 5)) : no ? no.textContent : '', hom: hom ? hom.textContent : '' }; };
    const whole = one(box, r[0]), inside = m.includes(o) && !a.includes(o) && !b.includes(o) ? [] : subs.map((x) => one(x, x.id)); // a word may be one of the entry's own compounds
    out.push(bare(whole.form).startsWith(f) ? whole : inside.find((x) => bare(x.form) === f) || inside.find((x) => bare(x.form).startsWith(f)) || whole);
  }
  return [out, all.length];
}

/* ---- the look-up, over the page */
let V = [], run = 0; // the views behind this one: {q, how, src} a search, or {at: [[src, place]]} entries
const shutLook = () => { $('look').hidden = true; $('look').replaceChildren(); V = []; run++; document.body.classList.remove('under'); };
const entryOf = async (src, o) => { const e = src === 'tulu' ? await tuluCard(o) : await drawn(src, o); if (e) e.prepend(make('div', { className: 'bk', textContent: NAMES[src] })); return e; };
async function look(v, old) {
  if (!keys) return; if (!bookHead) return needBooks(); if (!old) { const t = V.at(-1); if (t) t.y = $('look').lastChild?.scrollTop; V.push(v); }
  const me = ++run, box = $('look'), fresh = box.hidden, out = make('div', { className: 'out' }); box.hidden = false; document.body.classList.add('under'); await readyBooks();
  const last = [...V].reverse().find((x) => 'q' in x) || {}, i = make('input', { type: 'search', value: v.q ?? last.q ?? '', placeholder: 'Look up', ariaLabel: 'Look up', autocapitalize: 'off', autocomplete: 'off', spellcheck: false, enterKeyHint: 'search' }); i.setAttribute('autocorrect', 'off');
  const state = { how: v.how || last.how || 'word', src: 'q' in v ? v.src || '' : last.src || '' }; let wait; const again = (now) => { clearTimeout(wait); wait = setTimeout(() => { const t = V.at(-1), nv = { q: i.value.trim(), how: state.how, src: state.src }; if ('q' in t) V[V.length - 1] = nv; else V.push(nv); results(nv, out, tabs); }, now ? 0 : 220); };
  i.oninput = () => again(); const hows = make('div', { className: 'seg' }), tabs = make('div', { className: 'tabs' });
  const paint = () => { hows.replaceChildren(...[['word', 'Word'], ['meaning', 'Meaning']].map(([k, t]) => Object.assign(btn(t, () => { state.how = k; paint(); again(true); }, state.how === k ? 'on' : ''), { ariaPressed: String(state.how === k) }))); };
  tabs.onpick = (s) => { state.src = s; again(true); }; paint();
  box.replaceChildren(make('div', { className: 'ltop' }, make('div', { className: 'lrow' }, Object.assign(btn('‹', () => { if (V.length > 1) { V.pop(); look(V.at(-1), true); } else shutLook(); }, 'x'), { ariaLabel: 'Back' }), i, btn('Close', shutLook, 'bare')), hows, tabs), out);
  if (v.at) { const es = []; for (const [s, o] of v.at) es.push(await entryOf(s, o)); if (me === run) out.replaceChildren(...es.filter(Boolean)); } else { await results(v, out, tabs); if (fresh && !v.q) i.focus(); }
  if (old && v.y) out.scrollTop = v.y;
}
async function results(v, out, tabs) {
  const me = ++run, srcs = ['tulu', ...B.books.map((b) => b[0])], found = {}, note = []; if (!v.q) { tabs.replaceChildren(); return out.replaceChildren(make('p', { className: 'm', textContent: `${B.books.map((b) => b[1]).join(', ')}, and the Tulu Lexicon.` })); }
  await Promise.all(srcs.map(async (s) => { if (s === 'tulu') { const all = seek(v.q, 400), k = plain(v.q), w = (r) => { const f = plain(r[2]).replace(/^[-=]/, ''); return k && f.startsWith(k) ? (f === k ? 1 : 2) : 0; }; found[s] = v.how === 'word' ? [all.filter((r) => w(r) === 1).map((r) => r[0]), all.filter((r) => w(r) === 2).map((r) => r[0])] : [all.filter((r) => !w(r)).map((r) => r[0]), []]; }
    else if (v.how === 'word') found[s] = await byWord(s, v.q); else { const [a, skip] = await byMeaning(s, v.q); found[s] = [a, []]; if (skip.length && !a.length) note.push(`${NAMES[s]}: “${skip.join(' ')}” is too common to look for`); } }));
  if (me !== run) return; const count = (s) => found[s][0].length || found[s][1].length, has = srcs.filter(count), sel = has.includes(v.src) ? v.src : '';
  tabs.replaceChildren(...(has.length ? [['', 'All'], ...has.map((s) => [s, `${NAMES[s]} ${fmt(count(s))}`])] : []).map(([s, t]) => Object.assign(btn(t, () => tabs.onpick(s), s === sel ? 'on' : ''), { ariaPressed: String(s === sel) })));
  const kids = []; for (const s of sel ? [sel] : has) { const [a, b] = found[s], xs = a.length ? a : b, grp = make('section'), much = sel ? 20 : 3; let n = 0; if (!a.length && v.how === 'word') grp.append(make('p', { className: 'm', textContent: `${NAMES[s]}: these begin with it.` }));
    const more = btn('', () => add(20), 'bare'), add = async (k) => { const es = []; for (const o of xs.slice(n, n + k)) es.push(await entryOf(s, o)); n += k; more.before(...es.filter(Boolean).map((e) => (sel && xs.length < 4 ? e : clip(e)))); more.textContent = `${fmt(xs.length - n)} more in ${NAMES[s]}`; more.hidden = n >= xs.length; }; grp.append(more); await add(much); if (me !== run) return; kids.push(grp); }
  out.replaceChildren(...kids, ...note.map((t) => make('p', { className: 'm', textContent: t }))); if (!kids.length && !note.length) out.append(make('p', { className: 'm', textContent: v.how === 'word' ? 'No such word. Try its meaning.' : 'Nothing found.' })); out.scrollTop = 0; for (const e of out.querySelectorAll('.clip')) fit(e);
}
const clip = (e) => { e.classList.add('clip'); requestAnimationFrame(() => fit(e)); return e; };
function fit(e) { if (!e.isConnected || !e.classList.contains('clip') || e.querySelector(':scope > .all')) return; if (e.scrollHeight <= e.clientHeight + 40) return e.classList.remove('clip'); e.append(btn('Show all of it', (ev) => { ev.stopPropagation(); e.classList.remove('clip'); e.querySelector(':scope > .all').remove(); }, 'all')); }
function needBooks() { const shut = sheetIn('pick', 'The dictionaries', make('p', { textContent: 'Open Dictionaries.pack from the same folder in iCloud Drive. This is needed once.' }), picker('Open the dictionaries', 'go', () => { shut(); look({ q: '' }); })); }
