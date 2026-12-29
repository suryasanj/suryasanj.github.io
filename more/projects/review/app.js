'use strict';
/* Reviewing on a phone. Nothing here holds data: the pack (pipeline/phone.py) is opened from Files, its parts stay
   locked in this browser's database, and answers are kept beside them until a newer pack says they were taken in. */
const $ = (i) => document.getElementById(i), fmt = (n) => n.toLocaleString('en');
const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return el; };
const btn = (text, onclick, className = '') => make('button', { type: 'button', textContent: text, onclick, className });
let said; const say = (t) => { const x = $('toast'); x.textContent = t; x.classList.add('on'); clearTimeout(said); said = setTimeout(() => x.classList.remove('on'), 2600); };
const local = (d = new Date()) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);

/* ---- what is kept on the phone */
let db;
const open = () => new Promise((ok, no) => { const r = indexedDB.open('philologica-review', 2); r.onupgradeneeded = () => { for (const s of ['kv', 'parts', 'answers', 'books']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = (s, mode, f) => new Promise((ok, no) => { const t = db.transaction(s, mode); let r = f(t.objectStore(s), t); t.oncomplete = () => ok(r && 'result' in r ? r.result : undefined); t.onerror = t.onabort = () => no(t.error || new Error('not kept')); });
const get = (s, k) => tx(s, 'readonly', (o) => o.get(k)), put = (s, k, v) => tx(s, 'readwrite', (o) => { o.put(v, k); }), drop = (s, k) => tx(s, 'readwrite', (o) => { o.delete(k); });

/* ---- the lock */
const enc = new TextEncoder(), un64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function keysFrom(word, head) {
  const k = await crypto.subtle.importKey('raw', enc.encode(word), 'PBKDF2', false, ['deriveBits']);
  const b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: un64(head.salt), iterations: head.iter }, k, 512);
  return { aes: await crypto.subtle.importKey('raw', b.slice(0, 32), 'AES-CBC', false, ['decrypt']), mac: await crypto.subtle.importKey('raw', b.slice(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']) };
}
async function unseal(k, name, buf) {
  const b = new Uint8Array(buf), body = b.subarray(0, b.length - 32), n = enc.encode(name), msg = new Uint8Array(n.length + 1 + body.length); msg.set(n); msg.set(body, n.length + 1);
  if (!(await crypto.subtle.verify('HMAC', k.mac, b.subarray(b.length - 32), msg))) throw new Error('locked');
  const z = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: body.subarray(0, 16) }, k.aes, body.subarray(16));
  return JSON.parse(await new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate'))).text());
}
let head, keys, L, G, cache = new Map(), answers = new Map(); // answers: place -> {uuid, kind, pack, at, sent, ...}
async function part(name) {
  if (cache.has(name)) return cache.get(name);
  const v = await unseal(keys, name, await get('parts', name)); cache.set(name, v); if (cache.size > 12) cache.delete(cache.keys().next().value); return v;
}
async function openPack(file, told = () => {}) {
  const first = new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer()), nl = first.indexOf(10), end = first.indexOf(10, nl + 1);
  if (new TextDecoder().decode(first.subarray(0, nl)) !== 'PHILOLOGICA' || end < 0) throw new Error('That is not one of the review files. They are called Philologica.pack and Dictionaries.pack.');
  const h = JSON.parse(new TextDecoder().decode(first.subarray(nl + 1, end)));
  if (h.format !== 1) throw new Error('This file needs a newer version of the page.');
  if (h.kind === 'books') { const got = await openBooks(file, h, end + 1, told); return got === true ? 'books' : { got, of: h.piece[1] }; }
  if (head && h.made < head.made && !confirm('This file is older than the one you have. Use it all the same?')) return false;
  const all = Object.values(h.parts), size = all.length ? Math.max(...all.map(([a, n]) => a + n)) : 0;
  if (file.size < end + 1 + size) throw new Error('The file has not all arrived yet. Open it in Files first, then try again.');
  const body = await file.slice(end + 1).arrayBuffer(), same = head && h.salt === head.salt;
  await new Promise((ok, no) => { const t = db.transaction(['parts', 'kv'], 'readwrite'), p = t.objectStore('parts'); p.clear(); for (const [name, [a, n]] of Object.entries(h.parts)) p.put(body.slice(a, a + n), name);
    t.objectStore('kv').put(h, 'head'); if (!same) t.objectStore('kv').delete('keys'); t.oncomplete = ok; t.onerror = t.onabort = () => no(new Error('There was no room for the file on this phone.')); });
  head = h; cache.clear(); if (!same) keys = null;
  const taken = new Set(h.taken); for (const [k, a] of answers) if (taken.has(a.uuid)) { answers.delete(k); await drop('answers', k); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  return true;
}
async function unlock() { L = await part('index/lexicon'); G = await part('index/gloss'); cache.clear(); }

/* ---- answers */
const waiting = () => [...answers.values()].filter((a) => !a.sent).length;
async function keep(place, a) { const x = { uuid: crypto.randomUUID(), pack: head.made, at: local(), ...a }; answers.set(place, x); try { await put('answers', place, x); } catch { say('That could not be kept on the phone. Send your answers now.'); } }
async function undo(place) { answers.delete(place); await drop('answers', place); }
async function send() {
  const all = [...answers.values()].map(({ sent, ...a }) => a); if (!all.length) return say('Nothing to send yet.');
  const name = `philologica-answers-${local().replace(/[:T]/g, '-')}.json`, file = new File([JSON.stringify({ format: 1, answers: all })], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
    else { const u = URL.createObjectURL(file), a = make('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
  } catch (e) { if (e.name !== 'AbortError') say('It could not be sent: ' + e.message); return; }
  for (const [k, a] of answers) { a.sent = local(); await put('answers', k, a); }
  say('Sent. They stay here until a newer file shows they arrived.'); home();
}

/* ---- pages */
let back = null;
function page(title, right, ...kids) {
  $('top').replaceChildren(...(back ? [Object.assign(btn('‹', back, 'x'), { ariaLabel: 'Back' })] : []), make('b', { textContent: title }), right ? make('span', { textContent: right }) : '', keys && L ? btn('Look up', () => look({ q: '' }), 'lk') : '');
  $('main').replaceChildren(...kids.flat().filter(Boolean)); $('bar').hidden = true;
}
const bar = (...b) => { $('bar').replaceChildren(...b); $('bar').hidden = false; };
/* any of the files, in any order, together or one by one; what goes wrong is written under the button */
function picker(text, cls, then) {
  const note = make('p', { className: 'err' }), b = btn(text, () => i.click(), cls), i = make('input', { type: 'file', hidden: true, multiple: true, onchange: async () => {
    const fs = [...i.files], wrong = []; if (!fs.length) return; let any = null, left = ''; b.disabled = true; note.textContent = '';
    for (const [n, f] of fs.entries()) {
      const label = `Opening${fs.length > 1 ? ` ${n + 1} of ${fs.length}` : ''}…`; b.textContent = label;
      try { const got = await openPack(f, (p) => { b.textContent = `${label} ${p}%`; }); if (got && got.of) left = `${got.got} of ${got.of} pieces of the dictionaries are on your phone. Open the others too.`; else if (got) { any = got === 'books' && any !== true ? got : true; if (got === 'books') left = ''; } }
      catch (e) { wrong.push(`${f.name} (${(f.size / 1e6).toFixed(1)} MB): ${e.message || e.name || e}`); }
    }
    b.disabled = false; b.textContent = text; i.value = ''; const t = [...wrong, left].filter(Boolean).join(' ');
    if (any === true || (any && head)) { if (t) alert(t); else say(any === true ? 'Opened.' : 'The dictionaries are on your phone.'); return then && any === 'books' ? then() : start(); }
    note.textContent = t || (any ? 'The dictionaries are on your phone. Now open Philologica.pack.' : 'Nothing was opened.');
  } });
  return make('div', {}, i, b, note);
}
async function start() {
  back = null;
  if (!head) return page('Review', '', make('h1', { textContent: 'Review on your phone' }), make('p', { textContent: 'Tap the button, then Choose Files, and find Philologica.pack where you saved it. Tap it, then tap Open at the top right. You can choose the dictionaries at the same time. This is needed once; after that the page works without a network.' }), picker('Open the review file', 'go'),
    matchMedia('(display-mode: standalone)').matches || navigator.standalone ? null : make('p', { className: 'm', textContent: 'First add this page to your Home Screen (Share, then Add to Home Screen) and open it from there: the file is kept separately for each.' }));
  if (!keys) keys = await get('kv', 'keys');
  if (keys) try { await unlock(); return home(); } catch { keys = null; await drop('kv', 'keys'); }
  const w = make('input', { type: 'password', autocomplete: 'current-password', id: 'pw' }), stay = make('input', { type: 'checkbox' }), err = make('p', { className: 'err' }), b = make('button', { type: 'submit', className: 'go', textContent: 'Unlock' });
  const f = make('form', { onsubmit: async (e) => { e.preventDefault(); b.disabled = true; b.textContent = 'Unlocking…'; err.textContent = '';
    try { keys = await keysFrom(w.value, head); await unlock(); if (stay.checked) await put('kv', 'keys', keys); w.value = ''; home(); } catch (x) { keys = null; err.textContent = x.message === 'locked' ? 'That password does not open the file.' : `The file could not be read: ${x.name} ${x.message}`; b.disabled = false; b.textContent = 'Unlock'; w.select(); } } },
    make('p', {}, make('label', { htmlFor: 'pw', textContent: 'Password' })), w, make('label', { className: 'tick' }, stay, 'Stay unlocked on this phone'), err, b);
  page('Review', '', f); w.focus();
}
const flag = (r, f) => (r[5] & f) > 0, val = (id, f) => answers.get(`l|${id}|${f}`);
const queues = { meaning: () => L.rows.filter((r) => flag(r, 2) && !val(r[0], 'invalid') && !val(r[0], 'no_gloss') && !val(r[0], 'cognates')), todo: () => L.rows.filter((r) => !flag(r, 1) && !val(r[0], 'checked')) };
const glossTodo = () => G.rows.map((r, n) => [r, n]).filter(([r]) => !answers.has(`g|${r[0]}|${r[1]}`));
function home() {
  back = null; const n = waiting(), all = answers.size, card = (t, s, f) => make('button', { className: 'card', type: 'button', onclick: f }, make('b', { textContent: t }), make('small', { textContent: s }));
  page('Review', '', card('Cognate meanings', `${fmt(queues.meaning().length)} entries where DEDR may have the meaning`, () => lexicon('meaning')), card('Tulu Lexicon', `${fmt(queues.todo().length)} entries to go through`, () => lexicon('todo')),
    card('Old Tulu glossing', `${fmt(glossTodo().length)} spellings to gloss`, () => gloss()), card('Find a word', 'in the Tulu Lexicon', find),
    make('h2', { textContent: 'Your answers' }), make('p', { textContent: !all ? 'None yet.' : `${n ? `${fmt(n)} to send` : 'All sent'}${all - n ? `; ${fmt(all - n)} sent, waiting for a newer file to show they arrived` : ''}.` }), all ? Object.assign(btn(n ? 'Send answers' : 'Send again', send, n ? 'go' : '')) : null,
    make('p', { className: 'm', textContent: 'Save them to iCloud Drive, in Philologica Review. Your Mac takes them in.' }),
    make('h2', { textContent: 'The review file' }), make('p', { textContent: `Made ${head.made.slice(0, 16).replace('T', ' at ')}.` }), picker('Open a newer file', ''), make('h2', { textContent: 'The dictionaries' }), make('p', { textContent: bookHead ? `On your phone, made ${bookHead.made.slice(0, 10)}.` : 'Not on your phone yet: open Dictionaries.pack from the same folder.' }), picker(bookHead ? 'Open newer dictionaries' : 'Open the dictionaries', bookHead ? '' : 'go'),  btn('Lock', async () => { keys = L = G = B = null; cache.clear(); kept.clear(); often.clear(); shutLook(); await drop('kv', 'keys'); start(); }, 'bare'));
  scrollTo(0, 0);
}
const sheet = (title, ...kids) => sheetIn('sheet', title, ...kids);
function sheetIn(host, title, ...kids) { const s = $(host), shut = () => { s.hidden = true; s.replaceChildren(); }; s.replaceChildren(make('div', { role: 'dialog', ariaModal: 'true', ariaLabel: title }, make('h3', { textContent: title }), ...kids)); s.hidden = false; s.onclick = (e) => { if (e.target === s) shut(); }; const i = s.querySelector('input, textarea'); if (i) i.focus(); return shut; }
const field = (label, value, tag = 'textarea') => { const i = make(tag, { value: value || '', ...(tag === 'textarea' ? { rows: 1 } : {}), autocapitalize: 'off', autocomplete: 'off', spellcheck: false }); i.setAttribute('autocorrect', 'off'); return [i, [make('label', { textContent: label }), i]]; };

/* ---- the Lexicon */
let partIn = ''; // where the derivation box looks: '' is everywhere
const plain = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f\u0323-\u0331ʰ]/g, '').replace(/ζ/g, 'st').replace(/ə/g, 'u').replace(/ε|ɛ/g, 'e').replace(/ŋ/g, 'n').toLowerCase();
function find() {
  back = home; const i = make('input', { placeholder: 'Tulu or English', type: 'search', autocapitalize: 'off', autocomplete: 'off', spellcheck: false, ariaLabel: 'Find a word' }), out = make('div'); let wait;
  const run = () => { const t = i.value.trim(); if (!t) return out.replaceChildren(); out.replaceChildren(...seek(t, 60).map((r) => hit(r, () => lexicon([r], find)))); if (!out.children.length) out.append(make('p', { className: 'm', textContent: 'Nothing found.' })); };
  i.oninput = () => { clearTimeout(wait); wait = setTimeout(run, 160); }; page('Find a word', '', i, out); i.focus();
}
const hit = (r, onclick) => make('button', { className: 'hit', type: 'button', onclick }, make('b', { textContent: r[2] }), r[1] ? make('sup', { textContent: r[1] }) : null, r[4] ? ` ${r[4]}` : '', make('small', { textContent: r[3] }));
function seek(t, most) { // a form first, then a meaning
  const k = plain(t), w = t.toLowerCase(), got = []; if (!L.keys) L.keys = L.rows.map((r) => plain(r[2]).replace(/^[-=]/, ''));
  L.rows.forEach((r, n) => { const f = L.keys[n], x = r[3].toLowerCase(), s = r[2] === t ? 0 : k && f === k ? 1 : k && f.startsWith(k) ? 2 : new RegExp(`(^|[^a-z])${w.replace(/[^\p{L}\p{N} ]/gu, '.')}([^a-z]|$)`, 'u').test(x) ? 3 : f.length > 3 && k.startsWith(f) && k.length - f.length < 4 ? 4 : null; if (s !== null) got.push([s, f.length, n]); });
  return got.sort((a, b) => a[0] - b[0] || (a[0] === 4 ? b[1] - a[1] : a[1] - b[1])).slice(0, most).map((g) => L.rows[g[2]]);
}
let Q = null; // {what, list, at, from}
async function lexicon(what, from = home) {
  const list = Array.isArray(what) ? what : queues[what](); if (!list.length) return say('Nothing left here.');
  let at = 0; if (typeof what === 'string') { const last = pos().get(await get('kv', 'at-' + what)) ?? -1; at = Math.max(0, list.findIndex((r) => pos().get(r[0]) >= last)); }
  Q = { what, list, at, from }; entry();
}
const pos = () => { if (!L.where) L.where = new Map(L.rows.map((r, n) => [r[0], n])); return L.where; };
async function entry(stay) {
  const r = Q.list[Q.at], n = pos().get(r[0]), e = (await part(`lexicon/${Math.floor(n / L.each)}`))[n % L.each], y = stay ? scrollY : 0; if (r !== Q.list[Q.at]) return;
  if (typeof Q.what === 'string') put('kv', 'at-' + Q.what, r[0]);
  const v = (f) => { const a = val(r[0], f), b = (e.values || {})[f]; return a && a.value !== undefined ? { value: a.value === null ? '' : a.value, by: 'you' } : b || { value: '' }; };
  const set = async (f, value) => { const k = `l|${r[0]}|${f}`, had = answers.get(k); if (value === null && had && !had.sent && !((e.values || {})[f] || {}).by?.includes('you')) await undo(k); else await keep(k, { kind: 'lexicon', id: r[0], field: f, value }); entry(true); };
  const mine = (f) => val(r[0], f), who = (x) => { const a = (x.as || x.by || '').split(':')[0]; return a ? make('span', { className: 'by ' + a, textContent: { you: 'you', claude: 'Claude', lexicon: 'Lexicon', dedr: 'DEDR' }[a] || a }) : null; };
  const takeBack = (f) => (mine(f) ? btn('Undo', () => undo(`l|${r[0]}|${f}`).then(() => entry(true)), 'bare') : null), h2 = (t, f) => make('h2', {}, t, f ? who(v(f)) : null, f ? takeBack(f) : null);
  const bad = v('invalid').value, step = (d) => { if (Q.at + d < 0) return; if (Q.at + d >= Q.list.length) { say('That was the last one.'); return back(); } Q.at += d; entry(); };
  back = Q.from;
  const word = v('sysb').value || r[2], out = [make('h1', {}, bad ? make('s', { textContent: word }) : word, r[1] ? make('sup', { textContent: r[1] }) : null, ' ', make('small', { textContent: e.kn || '' })), e.label ? make('p', { className: 'm', textContent: e.label }) : null, btn(`Look up ${word}`, () => look({ q: word, how: 'word' }), 'bare')];
  if (bad) out.push(make('p', {}, `Not a word: ${bad} `, who({ by: 'you' }), btn('It is a word', () => set('invalid', null), 'bare')));
  /* definitions */
  const defs = JSON.parse(v('defs').value || '[]'), en = defs.filter((d) => d.en), kn = defs.filter((d) => d.kn && !d.en);
  const editDef = (d) => { const [a, fa] = field('English', d.en), [b, fb] = field('Kannada', d.kn), shut = sheet('Definition', fa, fb, make('div', { className: 'chips' }, (d.kn || '').split(/[\s,;]+/).filter(Boolean).slice(0, 8).map((w) => btn(`Look up ${w}`, () => { shut(); look({ q: w, how: 'word' }); }, 'bare'))), make('div', { className: 'acts' }, btn('Save', () => { d.en = a.value.trim(); d.kn = b.value.trim(); delete d.as; shut(); saveDefs(defs); }, 'go'), btn('Remove', () => { shut(); if (defs.some((x) => x.l)) return say('These are lined up by hand: remove it on the Mac.'); saveDefs(defs.filter((x) => x !== d)); }))); };
  const saveDefs = (xs) => set('defs', JSON.stringify(xs.filter((x) => x.en || x.kn)));
  out.push(h2('Definitions', 'defs'), ...[...en, ...kn].map((d) => make('div', { className: 'line' }, make('button', { type: 'button', className: 't', onclick: () => editDef(d) }, d.pos ? make('small', { textContent: d.pos + ' ' }) : null, d.en || '', d.kn ? make('span', { className: 'g', textContent: (d.en ? ' · ' : '') + d.kn }) : null))), btn('Add a definition', () => { const d = { en: '', kn: '' }; defs.push(d); editDef(d); }, 'bare'));
  /* cognates */
  const cogs = JSON.parse(v('cognates').value || '[]'), was = JSON.parse(((e.values || {}).cognates || {}).value || '[]'), same = (a, b) => a.lang === b.lang && a.form === b.form, no = v('no_gloss').value;
  const saveCogs = (xs) => set('cognates', JSON.stringify(xs)), offersOf = (c) => { const k = was.findIndex((x) => same(x, c)); return !no && !c.gloss && k >= 0 && e.meanings ? e.meanings[k] || [] : []; };
  const editCog = (c) => { const [l, fl] = field('Language', c.lang, 'input'), [f, ff] = field('Word', c.form, 'input'), [g, fg] = field('Meaning', c.gloss), shut = sheet('Cognate', fl, ff, fg, make('div', { className: 'chips' }, c.form ? btn(`Look up ${c.form}`, () => { shut(); look({ q: c.form, how: 'word' }); }, 'bare') : null, c.of && c.of.startsWith('dedr:') ? btn(`Open DEDR ${c.of.slice(5)}`, () => { shut(); look({ q: c.of.slice(5), how: 'word', src: 'dedr' }); }, 'bare') : null), make('div', { className: 'acts' }, btn('Save', () => { if (g.value.trim() !== (c.gloss || '')) delete c.of; Object.assign(c, { lang: l.value.trim(), form: f.value.trim(), gloss: g.value.trim() }); delete c.as; shut(); saveCogs(cogs.filter((x) => x.form)); }, 'go'))); };
  const cog = cogs.length || was.length || mine('cognates') ? [h2('Cognates', 'cognates'), ...cogs.flatMap((c) => [make('div', { className: 'line' }, make('button', { type: 'button', className: 't', onclick: () => editCog(c) }, `${c.lang || ''} `, make('b', { textContent: c.form }), c.gloss ? make('span', { className: c.of ? 'd' : 'g', textContent: ` “${c.gloss}”` }) : null, c.of ? make('small', { textContent: ` ${c.of.replace('dedr:', 'DEDR ')}` }) : null), Object.assign(btn('×', () => saveCogs(cogs.filter((x) => x !== c)), 'x'), { ariaLabel: `Remove ${c.form}` })),
      ...offersOf(c).map((o) => make('div', { className: 'offer' }, make('div', {}, make('b', { textContent: o.form }), ` “${o.gloss}” `, btn(`DEDR ${o.no}`, () => look({ q: String(o.no), how: 'word', src: 'dedr' }), 'bare'), make('small', { textContent: o.why })), btn('Use', () => { Object.assign(c, { gloss: o.gloss, of: 'dedr:' + o.no, as: 'dedr:' + o.no }); saveCogs(cogs); })))]),
    ...was.filter((x) => !cogs.some((c) => same(c, x))).map((x) => make('div', { className: 'line gone' }, make('div', { className: 't' }, make('s', { textContent: `${x.lang || ''} ${x.form}` })), btn('Put back', () => saveCogs([...cogs, x]), 'bare'))),
    make('div', { className: 'chips' }, btn('Add', () => { const c = { lang: '', form: '' }; cogs.push(c); editCog(c); }, 'bare'), cogs.length > 1 ? btn(`Remove all ${cogs.length}`, () => saveCogs([]), 'bare') : null, cogs.some((c) => offersOf(c).length) ? btn('None of DEDR’s fits', () => set('no_gloss', '1'), 'bare') : null, no ? btn('Show DEDR’s offers again', () => set('no_gloss', null), 'bare') : null)] : [];
  if (Q.what === 'meaning') out.push(...cog);
  /* part of speech */
  const chips = (f, one) => { const now = (v(f).value || '').split('; ').filter(Boolean), own = v(f).by === 'you'; return make('div', { className: 'chips' }, L.choices[f].map((o) => Object.assign(btn(o, () => set(f, now.includes(o) ? now.filter((x) => x !== o).join('; ') : one ? o : [...now, o].join('; ')), now.includes(o) ? 'on' + (own ? ' you' : '') : ''), { ariaPressed: String(now.includes(o)) }))); };
  out.push(h2('Part of speech', 'pos'), chips('pos'), /Verb/.test(v('pos').value) ? [h2('Verb type', 'verb_type'), chips('verb_type')] : null);
  /* derivation */
  const from = JSON.parse(v('derived_from').value || '[]'), parts = new Map((e.parts || []).map((p) => [p.src + p.id, p])), nameOf = (p) => { const q = (p.id && parts.get(p.src + p.id)) || p, t = p.src === 'tulu' ? L.rows[pos().get(p.id)] : null, x = p.src === 'dedr' ? L.dedr.find((z) => z[0] === p.id) : null; return [make('b', { textContent: t ? t[2] : q.form || p.form }), make('span', { className: 'g', textContent: ` ${t ? t[3] : x ? x[1] : q.gloss ? `“${q.gloss}”` : ''}` }), CITED.includes(p.src) ? make('small', { textContent: ` ${q.label || NAMES[p.src] + (p.src === 'cdial' ? ' ' + p.id : '')}` }) : null]; };
  const derive = (xs) => set('derived_from', xs.length ? JSON.stringify(xs) : '');
  /* the language of a part: its source's, or the one you give it; a word of your own is written here too */
  const HOME = { dedr: 'Dravidian', mw: 'Sanskrit', cdial: 'Indo-Aryan', kittel: 'Kannada', gundert: 'Malayalam', tulu: 'Tulu' }, LANGS = ['Tulu', 'Kannada', 'Tamil', 'Malayalam', 'Telugu', 'Kodava', 'Konkani', 'Marathi', 'Sanskrit', 'Prakrit', 'Hindustani', 'Persian', 'Arabic', 'Portuguese', 'English', 'Ancient Greek'];
  const editPart = (p, save) => {
    const own = p.src === 'text', [w, fw] = field('Word', p.form, 'input'), [g, fg] = field('Meaning', p.gloss, 'input'), [l, fl] = field('Language', p.lang || HOME[p.src], 'input'), pick = make('div', { className: 'chips' });
    const said = [...answers.values()].filter((a) => a.kind === 'lexicon' && a.value && (a.field === 'derived_from' || a.field === 'origin')).flatMap((a) => (a.field === 'origin' ? a.value.split('; ').filter((x) => !L.choices.origin.includes(x)) : JSON.parse(a.value).map((x) => x.lang))).filter(Boolean), all = [...new Set([...said, ...(L.choices.langs || LANGS)])];
    const paint = () => { const t = l.value.trim().toLowerCase(), near = all.filter((x) => x.toLowerCase().startsWith(t)); pick.replaceChildren(...(near.length && !near.some((x) => x.toLowerCase() === t) ? near : all).map((x) => btn(x, () => { l.value = x; paint(); }, x.toLowerCase() === t ? 'on' : ''))); }; l.oninput = paint; paint(); l.autocapitalize = 'words'; l.placeholder = 'Any language';
    const done = () => { const tidy = (i) => i.value.replace(/\s+/g, ' ').trim(), { lang, ...x } = p; if (own) { x.form = tidy(w); if (!x.form) return w.focus(); if (tidy(g)) x.gloss = tidy(g); else delete x.gloss; } let t = tidy(l); t = all.find((y) => y.toLowerCase() === t.toLowerCase()) || t; if (t && t !== HOME[p.src]) x.lang = t; shut(); save(x); };
    for (const i of [w, g, l]) i.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } };
    const shut = sheet(own ? 'A word of your own' : p.form, ...(own ? [fw, fg] : []), fl, pick, make('div', { className: 'acts' }, btn('Save', done, 'go'))); if (own && p.form) g.focus();
  };
  const addPart = () => { const [i, fi] = field('A word, a meaning, or a DEDR or CDIAL number', '', 'input'), o = make('div'), more = make('div'), langs = make('div', { className: 'tabs' }), shut = sheet('Add to the derivation', fi, langs, o, more), add = (p) => { shut(); derive([...from, p]); };
    let turn = 0, wait; const inBooks = async (t) => { // Monier-Williams, CDIAL, Kittel and Gundert, from the dictionaries
      const me = ++turn; const no = /^\d+[a-z]?$/.test(t); if (!t || partIn === 'tulu') return more.replaceChildren();
      if (!bookHead) return more.replaceChildren(btn('Open the dictionaries to find Sanskrit, Indo-Aryan, Kannada and Malayalam words', () => { shut(); needBooks(); }, 'bare'));
      await readyBooks(); const secs = await Promise.all(CITED.filter((x) => (!partIn || partIn === x) && (!no || x === 'cdial') && B.books.some((b) => b[0] === x)).map(async (src) => { const box = make('section'), next = btn('More', () => fill(10), 'bare'); let n = 0;
        const fill = async (k) => { const [xs, all] = await namable(src, t, n, k); n += k; next.hidden = n >= all; next.before(...xs.map((x) => make('button', { className: 'hit', type: 'button', onclick: () => add({ src, id: x.id, form: x.form, ...(x.gloss ? { gloss: x.gloss } : {}), ...(x.lang ? { lang: x.lang } : {}) }) }, make('b', { textContent: x.form }), x.hom ? make('sup', { textContent: x.hom }) : null, make('small', { textContent: `${NAMES[src]} ${x.at}${x.lang ? `, ${x.lang}, under ${x.under}` : ''}${x.gloss ? ' · ' + x.gloss : ''}` })))); return all; };
        box.append(make('div', { className: 'bk', textContent: src === 'mw' ? 'Sanskrit (Monier-Williams)' : src === 'cdial' ? 'Indo-Aryan (CDIAL)' : src === 'kittel' ? 'Kannada (Kittel)' : 'Malayalam (Gundert)' }), next); return await fill(partIn ? 12 : 3) ? box : null; })), got = secs.filter(Boolean);
      if (me === turn) more.replaceChildren(...(got.length || !partIn ? got : [make('p', { className: 'm', textContent: 'No such word there.' })])); };
    i.oninput = () => { const t = i.value.trim(); clearTimeout(wait); wait = setTimeout(() => inBooks(t.replace(/\s*["“].*$/, '')).catch((x) => more.replaceChildren(make('p', { className: 'm', textContent: `The dictionaries could not be read (${x.message}).` }))), 200); if (!t) return o.replaceChildren(); const k = t.toLowerCase(), d = partIn && partIn !== 'tulu' && !/^\d+$/.test(t) ? [] : /^\d+$/.test(t) ? L.dedr.filter((x) => x[0] === t) : k.length > 2 ? L.dedr.filter((x) => x[1].toLowerCase().includes(k)).slice(0, partIn ? 6 : 2) : [], m = t.match(/^(.*?)\s*["“](.*?)["”]?$/);
      o.replaceChildren(...d.map((x) => make('button', { className: 'hit', type: 'button', onclick: () => add({ src: 'dedr', id: x[0], form: 'DEDR ' + x[0] }) }, make('b', { textContent: 'DEDR ' + x[0] }), make('small', { textContent: x[1] }))), ...(partIn && partIn !== 'tulu' ? [] : seek(t, partIn ? 20 : 4)).filter((x) => x[0] !== r[0]).map((x) => hit(x, () => add({ src: 'tulu', id: x[0], form: x[2] }))),
        make('button', { className: 'hit', type: 'button', onclick: () => { shut(); editPart({ src: 'text', form: m ? m[1] : t, ...(m ? { gloss: m[2] } : {}), ...(partIn && partIn !== 'tulu' ? { lang: HOME[partIn] } : {}) }, (x) => derive([...from, x])); } }, 'Your own word: ', make('b', { textContent: m ? m[1] : t }), make('small', { textContent: 'with its meaning and any language' }))); };
    const paint = () => langs.replaceChildren(...[['', 'All'], ['mw', 'Sanskrit'], ['cdial', 'Indo-Aryan'], ['kittel', 'Kannada'], ['gundert', 'Malayalam'], ['tulu', 'Tulu, DEDR']].map(([k, t]) => Object.assign(btn(t, () => { partIn = k; paint(); more.replaceChildren(); i.oninput(); i.focus(); }, partIn === k ? 'on' : ''), { ariaPressed: String(partIn === k) }))); paint(); };
  out.push(h2('Derivation', 'derived_from'), ...from.map((p, k) => make('div', { className: 'line' }, make('button', { type: 'button', className: 't', onclick: () => editPart(p, (x) => derive(from.map((y) => (y === p ? x : y)))) }, k ? '+ ' : '', make('small', { textContent: `${p.lang || HOME[p.src] || 'Which language?'} ` }), nameOf(p)), Object.assign(btn('×', () => derive(from.filter((x) => x !== p)), 'x'), { ariaLabel: 'Remove' }))));
  for (const o of from.length ? [] : (e.offers || {}).derived_from || []) out.push(make('div', { className: 'offer' }, make('div', {}, who({ by: 'claude' }), ' ', make('b', { textContent: o.text }), make('small', { textContent: ` ${o.why || ''}` })), btn('Use', () => set('derived_from', o.value))));
  out.push(make('div', { className: 'chips' }, btn('Add', addPart, 'bare'), from.length ? Object.assign(btn('Questionable', () => set('derived_doubt', v('derived_doubt').value ? null : '?'), v('derived_doubt').value ? 'on you' : ''), { ariaPressed: String(!!v('derived_doubt').value) }) : null));
  const orig = v('origin').value ? v('origin') : (e.values || {}).origin || mine('origin') ? null : ((e.offers || {}).origin || [])[0]; // recorded before the parts had languages: kept in sight
  if (orig) out.push(make('p', { className: 'm' }, orig.by === 'you' ? 'Origin: ' : 'Suggested origin: ', orig.value.replace(/; /g, ', '), ' ', who(orig.by ? orig : { by: 'claude' })));
  if (Q.what !== 'meaning') out.push(...(cog.length ? cog : [h2('Cognates'), btn('Add', () => { const c = { lang: '', form: '' }; cogs.push(c); editCog(c); }, 'bare')]));
  /* quotations: which Tulu word is which Kannada word */
  if (e.quotes) out.push(h2('Quotations'), ...e.quotes.map((q) => quotation(q, v, set, undo, r[0])));
  /* equivalents */
  const eqs = [...(e.same || []).map((x) => ({ ...x, v: v('same:' + x.id).value, own: false })), ...[...answers.values()].filter((a) => a.kind === 'lexicon' && a.id === r[0] && a.field.startsWith('same:') && a.value === 'same' && !(e.same || []).some((x) => 'same:' + x.id === a.field)).map((a) => { const t = L.rows[pos().get(a.field.slice(5))]; return { id: t[0], sysb: t[2], note: t[3], v: 'same', own: true }; })];
  const addEq = () => { const [i, fi] = field('A word or a meaning', '', 'input'), o = make('div'), shut = sheet('Equivalent to', fi, o); i.oninput = () => o.replaceChildren(...(i.value.trim() ? seek(i.value.trim(), 20).filter((x) => x[0] !== r[0]).map((x) => hit(x, () => { shut(); set('same:' + x[0], 'same'); })) : [])); };
  out.push(h2('Equivalent to'), ...eqs.map((x) => make('div', { className: 'line' + (x.v === 'different' ? ' gone' : '') }, make('div', { className: 't' }, make(x.v === 'different' ? 's' : 'b', { textContent: x.sysb }), ' ', make('small', { textContent: x.note || '' })), x.own ? Object.assign(btn('×', () => undo(`l|${r[0]}|same:${x.id}`).then(() => entry(true)), 'x'), { ariaLabel: 'Remove' }) : btn(x.v === 'different' ? 'Equivalent' : 'Not equivalent', () => set('same:' + x.id, x.v === 'different' ? null : 'different'), 'bare'))), btn('Add', addEq, 'bare'));
  if (e.variants) out.push(h2('By dialect'), ...e.variants.map((x) => make('p', {}, make('b', { textContent: x.sysb }), ' ', make('small', { textContent: x.where }))));
  /* a note; not a word */
  out.push(h2('Note', 'note'), make('button', { type: 'button', className: 'card', onclick: () => { const [i, f] = field('Note', v('note').value), shut = sheet('Note', f, make('div', { className: 'acts' }, btn('Save', () => { shut(); set('note', i.value.trim()); }, 'go'))); } }, v('note').value || make('small', { textContent: 'Write a note' })));
  if (!bad) out.push(btn('Not a word…', () => { const [i, f] = field('Why? For example, a misbracketing by the editors', '', 'input'), shut = sheet('Not a word', f, make('div', { className: 'acts' }, btn('Mark as not a word', () => { shut(); set('invalid', i.value.trim() || 'not a word'); }, 'go'))); }, 'bare'));
  page(Q.what === 'meaning' ? 'Cognate meanings' : 'Tulu Lexicon', Q.list.length > 1 ? `${fmt(Q.at + 1)} of ${fmt(Q.list.length)}` : '', out.flat());
  const finish = async () => { if (Q.what === 'meaning') return step(1); await keep(`l|${r[0]}|checked`, { kind: 'lexicon', id: r[0], field: 'checked', value: local().slice(0, 10) }); Q.list.length > 1 ? step(1) : (say('Reviewed.'), Q.from()); };
  bar(Object.assign(btn('‹', () => step(-1)), { disabled: !Q.at, ariaLabel: 'Previous' }), btn(Q.what === 'meaning' ? 'Next' : 'Reviewed, next', finish, 'go'), ...(Q.what === 'meaning' ? [] : [Object.assign(btn('›', () => step(1)), { ariaLabel: 'Next, without marking it reviewed' })]));
  scrollTo(0, y);
}
let pick = null; // {key, side, n}
/* matched words after a quotation was corrected, as on the Mac: what is still there keeps its match, a word put for another takes it over */
function realign(a, old, now) {
  const side = {}, cuts = {};
  for (const [s, c] of [['t', 'cut'], ['k', 'cutk']]) {
    const w = old[s], x = now[s], had = new Map((a[c] || []).map(([n, ...o]) => [n, o])), to = new Map(), m = Array.from({ length: w.length + 1 }, () => new Array(x.length + 1).fill(0));
    for (let i = w.length - 1; i >= 0; i--) for (let j = x.length - 1; j >= 0; j--) m[i][j] = w[i] === x[j] ? m[i + 1][j + 1] + 1 : Math.max(m[i + 1][j], m[i][j + 1]);
    let i = 0, j = 0, i0 = 0, j0 = 0; const gap = () => { if (i - i0 === j - j0) for (let d = 0; d < i - i0; d++) to.set(i0 + d, [j0 + d, false]); };
    while (i < w.length && j < x.length) { if (w[i] === x[j]) { gap(); to.set(i++, [j++, true]); i0 = i; j0 = j; } else if (m[i + 1][j] >= m[i][j + 1]) i++; else j++; } i = w.length; j = x.length; gap();
    cuts[c] = [...had].filter(([n]) => to.has(n) && to.get(n)[1]).map(([n, o]) => [to.get(n)[0], ...o]).sort((p, r) => p[0] - r[0]);
    const first = x.map((_, n) => n + cuts[c].filter(([y]) => y < n).reduce((z, [, ...o]) => z + o.length, 0)); side[s] = new Map(); let part = 0;
    w.forEach((_, n) => { for (let d = 0; d <= (had.get(n) || []).length; d++, part++) if (to.has(n)) side[s].set(part, first[to.get(n)[0]] + (to.get(n)[1] ? d : 0)); });
  }
  const links = [...new Map(a.links.filter(([t, k]) => side.t.has(t) && side.k.has(k)).map(([t, k]) => [side.t.get(t), side.k.get(k)]).map((l) => [l.join(), l])).values()], done = { t: new Set(links.map((l) => l[0])), k: new Set(links.map((l) => l[1])) };
  const none = Object.fromEntries(['t', 'k'].map((s) => [s, [...new Set((a.none[s] || []).filter((n) => side[s].has(n)).map((n) => side[s].get(n)))].filter((n) => !done[s].has(n))]));
  return links.length || none.t.length || none.k.length || cuts.cut.length || cuts.cutk.length ? { links, none, ...cuts } : null;
}
function quotation(q0, v, set, undo1, id) {
  const tf = 'text:' + q0.key, t0 = answers.get(`l|${id}|${tf}`), split = (x) => (x || '').split(/\s+/).filter(Boolean), printed = q0.was ? { t: split(q0.was[0]), k: split(q0.was[1]) } : { t: q0.t, k: q0.k }, x0 = t0 && t0.value ? JSON.parse(t0.value) : null;
  const q = { ...q0, ...(t0 ? (x0 ? { t: split(x0.t), k: split(x0.k) } : printed) : {}) }, own = ['t', 'k'].some((s) => q[s].join(' ') !== printed[s].join(' '));
  const f = q.key, a0 = answers.get(`l|${id}|${f}`), a = a0 ? (a0.value ? JSON.parse(a0.value) : null) : t0 && q0.align ? realign(q0.align, q0, q) : q.align, links = (a && a.links) || [], none = (a && a.none) || { t: [], k: [] };
  const cutw = (ws, cuts) => ws.flatMap((w, n) => { const c = (cuts || []).find((x) => x[0] === n); if (!c) return [w]; const cs = [...w], at = [0, ...c.slice(1), cs.length]; return at.slice(0, -1).map((s, k) => cs.slice(s, at[k + 1]).join('')); }), W = { t: cutw(q.t, a && a.cut), k: cutw(q.k, a && a.cutk) };
  const group = new Map(); let g = 0; for (const [t, k] of links) { const x = group.get('t' + t) ?? group.get('k' + k) ?? g++; group.set('t' + t, x); group.set('k' + k, x); }
  const store = (l, n) => set(f, l.length || n.t.length || n.k.length || (a && (a.cut || a.cutk)) ? JSON.stringify({ links: l, none: n, cut: (a && a.cut) || [], cutk: (a && a.cutk) || [] }) : null), on = pick && pick.key === f ? pick : null;
  const tap = (s, n) => { if (!on) pick = { key: f, side: s, n }; else if (on.side === s) pick = on.n === n ? null : { key: f, side: s, n }; else { const l = s === 'k' ? [on.n, n] : [n, on.n], had = links.some(([x, y]) => x === l[0] && y === l[1]); return store(had ? links.filter(([x, y]) => !(x === l[0] && y === l[1])) : [...links, l], { t: none.t.filter((x) => x !== l[0]), k: none.k.filter((x) => x !== l[1]) }); } entry(true); };
  const change = async (now) => { // the wording, and what was matched with it
    const same = ['t', 'k'].every((s) => now[s].join(' ') === q0[s].join(' ')), back = ['t', 'k'].every((s) => now[s].join(' ') === printed[s].join(' ')); pick = null;
    if (a0 && a) { const b = realign(a, q, now); await keep(`l|${id}|${f}`, { kind: 'lexicon', id, field: f, value: b && JSON.stringify(b) }); } // what the Mac has, the Mac takes along itself
    if (same && t0 && !t0.sent) { await undo(`l|${id}|${tf}`); entry(true); } else await set(tf, back ? null : JSON.stringify({ t: now.t.join(' '), k: now.k.join(' ') }));
  };
  const edit = () => { const [t, ft] = field('Tulu', q.t.join(' ')), [k, fk] = field('Kannada', q.k.join(' ')), shut = sheet('The quotation', ft, fk, make('p', { className: 'm', textContent: 'System B or Kannada letters. The words you leave alone stay matched.' }), make('div', { className: 'acts' }, btn('Save', () => { const now = { t: split(t.value), k: split(k.value) }; if (!now.t.length) return t.focus(); shut(); if (now.t.join(' ') !== q.t.join(' ') || now.k.join(' ') !== q.k.join(' ')) change(now); }, 'go'))); };
  const row = (s) => make('div', { className: 'words' }, W[s].map((w, n) => btn(w, () => tap(s, n), [group.has(s + n) ? 'c' + (group.get(s + n) % 6) : '', none[s].includes(n) ? 'none' : '', on && on.side === s && on.n === n ? 'pick' : ''].join(' '))));
  return make('div', {}, make('small', { textContent: q.src }), btn('Edit', edit, 'bare'), row('t'), row('k'), own ? make('p', { className: 'm' }, make('span', { className: 'by you', textContent: 'you' }), ' ', make('s', { textContent: ['t', 'k'].filter((s) => printed[s].length && printed[s].join(' ') !== q[s].join(' ')).map((s) => printed[s].join(' ')).join(' · ') }), ' ', btn('Put back', () => change(printed), 'bare')) : null, make('div', { className: 'chips' }, on ? [make('small', { textContent: `Tap the ${on.side === 't' ? 'Kannada' : 'Tulu'} for ${W[on.side][on.n]}, or` }), btn('No counterpart', () => { const s = on.side, n = on.n; pick = null; store(links.filter((l) => l[s === 't' ? 0 : 1] !== n), { ...none, [s]: [...none[s].filter((x) => x !== n), n] }); }, 'bare'), btn('Done', () => { pick = null; entry(true); }, 'bare')] : a0 ? btn('Undo', () => undo1(`l|${id}|${f}`).then(() => entry(true)), 'bare') : null));
}

/* ---- glossing */
let W = null; // {list, at, item, cands, on, ticks}
async function gloss() { const list = glossTodo(); if (!list.length) return say('Nothing left here.'); const last = (await get('kv', 'at-gloss')) ?? -1, k = G.rows.findIndex((r) => r[1] === last); W = { list, at: Math.max(0, list.findIndex(([, n]) => n >= k)) }; word(); }
async function word() {
  const [r, n] = W.list[W.at]; put('kv', 'at-gloss', r[1]);
  const it = (await part(`gloss/${Math.floor(n / G.each)}`))[n % G.each]; Object.assign(W, { item: it, cands: JSON.parse(JSON.stringify(it.c)), on: 0, ticks: new Set() }); analysis(); scrollTo(0, 0);
}
function later(d = 1) { if (W.at + d < 0) return; if (W.at + d >= W.list.length) { say('That was the last one.'); return home(); } W.at += d; word(); }
const body = (it, c, skip) => ({ text: G.texts[it.t], textId: it.t, wordId: it.w, index: it.i, word: it.word, skip, chosen: W.on, modelTop: W.on === 0, translation: skip ? '' : c.tr, elems: skip ? [] : c.e.map((e) => ({ mid: e.mid || null, form: e.form || '', meaning: e.meaning || '', affix: !!e.affix, pos: e.pos || '', source: e.mid ? 'morphemicon' : 'new', lex: e.lex || null })), phone: true });
async function accept(skip) {
  const it = W.item, b = body(it, W.cands[W.on], skip); if (!skip && (!b.elems.length || b.elems.some((e) => !e.form))) return say('Every part needs a form.');
  await keep(`g|${it.t}|${it.w}`, { kind: 'gloss', body: b });
  if (!skip) for (const n of W.ticks) { const o = it.o[n]; await keep(`g|${o[0]}|${o[1]}`, { kind: 'gloss', body: { ...b, textId: o[0], text: G.texts[o[0]], wordId: o[1], index: o[2], word: o[3], chosen: null, modelTop: null, sameAs: [it.t, it.w] } }); }
  later();
}
async function divide(op) { const it = W.item; await keep(`g|${it.t}|${it.w}`, { kind: 'divide', body: { textId: it.t, wordId: it.w, ...op } }); say('Kept. It will be analysed afresh on your Mac.'); later(); }
function element(c, e, n) {
  const x = { ...e }, [f, ff] = field('Form', x.form, 'input'), [m, fm] = field('Meaning', x.meaning, 'input'), hits = make('div'), affix = make('input', { type: 'checkbox', checked: !!x.affix }), poss = [...new Set(G.morphs.map((y) => y[3]).filter(Boolean))].sort(), pos1 = make('div', { className: 'chips' });
  let shut; const kinds = () => pos1.replaceChildren(...poss.map((p) => btn(p, () => { x.pos = p; const k = G.morphs.find((y) => y[3] === p); affix.checked = !!k[4]; kinds(); }, x.pos === p ? 'on' : '')));
  const known = () => { const t = plain(f.value.trim()); hits.replaceChildren(...(t ? G.morphs.filter((y) => y[1].some((z) => plain(z) === t)).concat(G.morphs.filter((y) => y[1].some((z) => plain(z).startsWith(t) && plain(z) !== t))).slice(0, 5) : []).flatMap((y) => (y[2].length ? y[2] : ['']).slice(0, 3).map((g) => make('button', { type: 'button', className: 'hit', onclick: () => { c.e[n] = { mid: y[0], form: y[1].find((z) => plain(z) === t) || y[1][0], meaning: g, pos: y[3], affix: !!y[4] }; shut(); analysis(); } }, make('b', { textContent: y[1].join(', ') }), ` “${g}” `, make('small', { textContent: y[3] }))))); };
  f.oninput = known;
  const done = () => { const form = f.value.trim(), meaning = m.value.trim(), old = x.mid && G.morphs.find((y) => y[0] === x.mid), keepId = old && old[1].includes(form) && old[2].includes(meaning) && x.pos === old[3]; c.e[n] = { ...(keepId ? { mid: x.mid } : {}), ...(x.lex ? { lex: x.lex } : {}), form, meaning, pos: x.pos || '', affix: affix.checked }; shut(); analysis(); };
  shut = sheet(e.form ? 'Morpheme' : 'New morpheme', ff, make('div', { className: 'chips' }, btn('Look it up', () => { if (f.value.trim()) look({ q: f.value.trim(), how: 'word' }); }, 'bare')), hits, fm, make('label', { textContent: 'Part of speech' }), pos1, make('div', { className: 'tick' }, make('label', { style: 'margin:0;display:flex;gap:12px;color:inherit;font-size:18px' }, affix, 'An affix')), make('div', { className: 'acts' }, btn('Done', done, 'go'), btn('Remove', () => { c.e.splice(n, 1); shut(); analysis(); }))); kinds(); known();
  const s = $('sheet'), out = s.onclick; s.onclick = (ev) => { if (ev.target === s && !c.e[n]?.form) c.e.splice(n, 1); out(ev); };
}
function analysis() {
  const it = W.item, c = W.cands[W.on], y = scrollY; back = home; const at = [G.texts[it.t], it.at[0] && `p. ${it.at[0]}`, it.at[1] && `l. ${it.at[1]}`, it.at[2] && `v. ${it.at[2]}`, `${it.freq}×`].filter(Boolean).join(' · ');
  const line = (k) => it.ctx.flatMap((x) => [x[3] ? make('mark', { textContent: x[k] }) : x[k], x[2] ? ` ${x[2]} ` : ' ']);
  const more = () => { const [i, f] = field('Spelling', it.word, 'input'), [j, g] = field('Split: put a space where it divides', it.word, 'input'); let shut; const acts = (...b) => make('div', { className: 'acts' }, ...b);
    shut = sheet(it.word, it.before || it.after ? acts(it.before ? btn(`Join to ${it.before}`, () => { shut(); divide({ op: 'join', direction: -1 }); }) : null, it.after ? btn(`Join to ${it.after}`, () => { shut(); divide({ op: 'join', direction: 1 }); }) : null) : null,
      g, acts(btn('Split', () => { const p = j.value.trim().split(/\s+/); if (p.length !== 2 || p.join('') !== it.word) return say('One space, and no other change.'); shut(); divide({ op: 'split', parts: p }); })), f, acts(btn('Correct the spelling', () => { const t = i.value.trim(); if (!t || /\s/.test(t) || t === it.word) return say('Change the spelling, without spaces.'); shut(); divide({ op: 'spell', to: t }); })), acts(btn('Not a word, or skip', () => { shut(); accept(true); }))); };
  page('Old Tulu glossing', `${fmt(W.at + 1)} of ${fmt(W.list.length)}`, make('small', { textContent: at }), make('p', { className: 'ctx' }, line(0)), make('p', { className: 'ctx k', lang: 'tcy-Knda' }, line(1)), btn(`Look up ${it.word}`, () => look({ q: it.word, how: 'word' }), 'bare'),
    ...W.cands.map((x, k) => { const card = make('div', { className: 'an' + (k === W.on ? ' on' : ''), onclick: () => { if (W.on !== k) { W.on = k; analysis(); } } }, make('div', { className: 'top' }, make('i', { textContent: x.tr || '' }), k === W.on ? btn('Translation', (ev) => { ev.stopPropagation(); const [i, f] = field('Translation', x.tr), shut = sheet('Translation', f, make('div', { className: 'acts' }, btn('Done', () => { x.tr = i.value.trim(); shut(); analysis(); }, 'go'))); }, 'bare') : null, make('small', { textContent: x.p ? Math.round(x.p * 100) + '%' : '' })),
      make('div', { className: 'els' }, x.e.map((e, m) => make('button', { type: 'button', className: 'el' + (e.mid ? '' : ' new'), onclick: () => element(x, e, m) }, make('b', { textContent: e.form || '∅' }), make('i', { textContent: e.meaning || '?' }), e.mid ? null : make('small', { textContent: ' new' }))), k === W.on ? Object.assign(btn('+', () => { x.e.push({ form: '', meaning: '', pos: '', affix: false }); element(x, x.e.at(-1), x.e.length - 1); }), { ariaLabel: 'Add a morpheme' }) : null)); return card; }),
    it.o.length ? make('h2', {}, `The same spelling elsewhere (${it.o.length})`, btn(W.ticks.size === it.o.length ? 'None' : 'All', () => { W.ticks = W.ticks.size === it.o.length ? new Set() : new Set(it.o.keys()); analysis(); }, 'bare')) : null, it.o.length ? make('p', { className: 'm', textContent: 'Tick where the same analysis holds.' }) : null,
    ...it.o.map((o, n) => make('label', { className: 'tick' }, make('input', { type: 'checkbox', checked: W.ticks.has(n), onchange: (ev) => { ev.target.checked ? W.ticks.add(n) : W.ticks.delete(n); } }), make('span', {}, `${o[4]} `, make('b', { textContent: o[3] }), ` ${o[5]} `, make('small', { textContent: o[6] })))));
  bar(btn('More', more), btn('Accept', () => accept(false), 'go'), btn('Later', () => later())); scrollTo(0, y);
}

for (const k of ['error', 'unhandledrejection']) addEventListener(k, (e) => { const x = e.reason || e.error || e; $('main').prepend(make('p', { className: 'err', textContent: `Something went wrong: ${x.name || ''} ${x.message || x}` })); });
(async () => {
  try { db = await open(); head = await get('kv', 'head'); bookHead = await get('kv', 'books'); await new Promise((ok, no) => { const r = db.transaction('answers').objectStore('answers').openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return ok(); answers.set(c.key, c.value); c.continue(); }; r.onerror = no; }); await start(); }
  catch (e) { page('Review', '', make('p', { className: 'err', textContent: 'This browser cannot keep the review file: ' + e.message })); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
