import { File } from 'megajs';
import { registerPlugin, CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { Clipboard } from '@capacitor/clipboard';
import { FileOpener } from '@capacitor-community/file-opener';
import { DEFAULT_LINK } from './link.js';
import { BUILD_TIME } from './version.js';

const Installer = registerPlugin('Installer');
const DIR = Directory.External;   // Android/data/com.family.files/files
const FOLDER = 'Files';
const $ = (id) => document.getElementById(id);

let cloud = [];         // {kind:'mega'|'yandex', name, size, ts, ...}
let local = new Map();  // имя -> размер
let localT = new Map(); // имя -> время изменения
let view = 'cloud';
let busy = false;
let progCb = null;
let fresh = new Set();  // новые файлы (мигают пару секунд)

/* ---------- иконки (простые линейные SVG) ---------- */
const P = {
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="m9 13 2 2 4-4"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  pkg: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  video: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  doc: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  clip: '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 13h6"/><path d="M9 17h6"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>'
};
const svg = (n) => `<svg class="svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;

/* ---------- типы файлов ---------- */
const MIME = {
  apk: 'application/vnd.android.package-archive',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mkv: 'video/x-matroska', '3gp': 'video/3gpp', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav',
  pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const ext = (n) => (n.split('.').pop() || '').toLowerCase();
const mime = (n) => MIME[ext(n)] || '*/*';
const isText = (n) => ext(n) === 'txt';   // .txt = текст для копирования
function typeInfo(n) {
  const e = ext(n), m = mime(n);
  if (isText(n)) return { c: 'txt', i: 'clip' };
  if (e === 'apk') return { c: 'apk', i: 'pkg' };
  if (m.startsWith('image')) return { c: 'img', i: 'image' };
  if (m.startsWith('video')) return { c: 'vid', i: 'video' };
  if (m.startsWith('audio')) return { c: 'aud', i: 'music' };
  if (e === 'pdf') return { c: 'pdf', i: 'doc' };
  if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(e)) return { c: 'docx', i: 'doc' };
  return { c: 'oth', i: 'file' };
}
function msOf(t) {
  if (!t) return 0;
  if (t instanceof Date) return t.getTime();
  const n = Number(t);
  return n < 1e12 ? n * 1000 : n;
}
const safe = (n) => n.replace(/[\\/:*?"<>|]/g, '_');
const mb = (b) => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' КБ' : (b / 1048576).toFixed(1) + ' МБ';
const say = (t, err) => { $('status').textContent = t || ''; $('status').className = err ? 'err' : ''; };
const progress = (p) => { $('bar').style.display = p == null ? 'none' : 'block'; if (p != null) $('bar').firstChild.style.width = Math.min(100, p) + '%'; };
const withTimeout = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('Долго нет ответа')), ms))]);

/* ---------- настройки и хранение ---------- */
async function pget(k) {
  let v = '';
  try { v = (await Preferences.get({ key: k })).value || ''; } catch (e) {}
  if (!v) { try { v = localStorage.getItem(k) || ''; } catch (e) {} }
  return v;
}
async function pset(k, v) {
  try { await Preferences.set({ key: k, value: v }); } catch (e) {}
  try { localStorage.setItem(k, v); } catch (e) {}
}
// Ссылки: вшитые в приложение + сохранённые на телефоне (объединяются, поэтому не теряются)
const lines = (t) => (t || '').split(/\s+/).filter(Boolean);
async function getLink() {
  const all = [...new Set([...lines(DEFAULT_LINK), ...lines(await pget('link'))])].join('\n');
  if (all) await pset('link', all);
  return all;
}

/* ---------- окно подтверждения ---------- */
function ask(text, ok, danger = true) {
  return new Promise((res) => {
    $('askText').textContent = text;
    $('askOk').textContent = ok || 'Да';
    $('askOk').className = 'b ' + (danger ? 'red' : 'blue');
    $('ask').style.display = 'flex';
    const done = (v) => { $('ask').style.display = 'none'; $('askOk').onclick = $('askNo').onclick = null; res(v); };
    $('askOk').onclick = () => done(true);
    $('askNo').onclick = () => done(false);
  });
}

function setBusy(v) {
  busy = v;
  ['bRefresh', 'bAll', 'bView', 'bClear'].forEach((id) => ($(id).disabled = v));
}

async function readLocal() {
  local = new Map(); localT = new Map();
  try {
    const r = await Filesystem.readdir({ path: FOLDER, directory: DIR });
    for (const f of r.files) if (f.type !== 'directory') { local.set(f.name, f.size); localT.set(f.name, f.mtime || 0); }
  } catch (e) { /* папки ещё нет */ }
}

/* ---------- экран ---------- */
const keyOf = (c) => `${c.name}|${c.size}|${c.ts || 0}`;

function render() {
  const grid = $('grid');
  grid.innerHTML = '';
  let items;
  if (view === 'cloud') {
    items = cloud.map((c) => ({
      name: c.name, size: c.size, src: c, text: isText(c.name),
      done: !isText(c.name) && local.get(safe(c.name)) === c.size,
      fresh: fresh.has(keyOf(c))
    }));
  } else {
    items = [...local.entries()].map(([name, size]) => ({ name, size, done: true }))
      .sort((a, b) => (localT.get(b.name) || 0) - (localT.get(a.name) || 0));
  }
  if (!items.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = view === 'cloud' ? 'Пока файлов нет' : 'Скачанных файлов нет';
    grid.appendChild(d);
  }
  for (const it of items) {
    const ti = typeInfo(it.name);
    const t = document.createElement('div');
    t.className = `tile k-${ti.c}` + (it.text ? ' txt' : it.done ? ' ok' : '') + (it.fresh ? ' fresh' : '');
    let pill;
    if (it.text) pill = svg('copy') + '<span>Копировать</span>';
    else if (it.done) pill = svg('check') + '<span>Открыть</span>';
    else pill = svg('download') + '<span>Скачать</span>';
    const sz = `<div class="sz">${it.text ? 'Текст' : mb(it.size)}</div>`;
    t.innerHTML = `<div class="badge">${svg(ti.i)}</div><div class="nmw"><div class="nm"></div></div>${sz}<div class="pill">${pill}</div>`;
    t.querySelector('.nm').textContent = it.text ? it.name.replace(/\.txt$/i, '') : it.name;
    t.onclick = () => tap(it);
    grid.appendChild(t);
  }
  fillDel();
  $('title').textContent = view === 'cloud' ? 'Все файлы' : 'Скачанные';
  $('bView').className = 'b ' + (view === 'cloud' ? 'orange' : 'pink');
  $('bView').innerHTML = view === 'cloud' ? svg('folder') + '<span>Скачанные</span>' : svg('cloud') + '<span>Все файлы</span>';
}

async function markFresh(list) {
  let known = null;
  try { known = JSON.parse((await pget('known')) || 'null'); } catch (e) {}
  fresh = new Set();
  if (Array.isArray(known)) {
    const ks = new Set(known);
    for (const c of list) if (!ks.has(keyOf(c))) fresh.add(keyOf(c));
  }
  const merged = [...new Set([...(Array.isArray(known) ? known : []), ...list.map(keyOf)])].slice(-1000);
  await pset('known', JSON.stringify(merged));
  if (fresh.size) setTimeout(() => { fresh.clear(); }, 3500);
}

/* ---------- файлы ---------- */
async function save(name, buf) {
  const path = `${FOLDER}/${safe(name)}`;
  const CH = 3 * 512 * 1024;
  try { await Filesystem.deleteFile({ path, directory: DIR }); } catch (e) {}
  if (!buf.length) { await Filesystem.writeFile({ path, directory: DIR, data: '', recursive: true }); return; }
  for (let i = 0; i < buf.length; i += CH) {
    const b64 = toB64(buf.subarray(i, i + CH));
    if (i === 0) await Filesystem.writeFile({ path, directory: DIR, data: b64, recursive: true });
    else await Filesystem.appendFile({ path, directory: DIR, data: b64 });
  }
}
function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function openFile(name) {
  try {
    if (ext(name) === 'apk') {
      try {
        const r = await Installer.canInstall();
        if (!r.value) {
          if (await ask('Нужно разрешение на установку программ. Нажми «Открыть настройки», включи переключатель и вернись назад в приложение.', 'Открыть настройки', false)) await Installer.openSettings();
          return;
        }
      } catch (e) {}
    }
    const { uri } = await Filesystem.getUri({ path: `${FOLDER}/${safe(name)}`, directory: DIR });
    await FileOpener.open({ filePath: uri, contentType: mime(name), openWithDefault: true });
  } catch (e) {
    say('Не получилось открыть: ' + (e.message || e), true);
  }
}

/* ---------- MEGA ---------- */
async function listMega(link) {
  const root = File.fromURL(link);
  await withTimeout(root.loadAttributes(), 30000);
  const out = [];
  (function walk(n) {
    for (const c of n.children || []) {
      if (c.directory) walk(c);
      else out.push({ kind: 'mega', name: c.name, size: c.size, node: c, ts: msOf(c.timestamp) });
    }
  })(root);
  return out;
}

function fetchNode(c, onProg) {
  return new Promise((resolve, reject) => {
    const chunks = []; let got = 0; let last = Date.now();
    const stream = c.node.download({ maxConnections: 4 });
    const t0 = Date.now();
    const wd = setInterval(() => {
      if (got === 0) say(`Жду ответ MEGA… ${Math.round((Date.now() - t0) / 1000)} с`);
      if (Date.now() - last > 60000) { clearInterval(wd); try { stream.destroy(); } catch (e) {} reject(new Error('Нет данных 60 секунд (получено ' + got + ' байт)')); }
    }, 1000);
    stream.on('data', (ch) => { chunks.push(ch); got += ch.length; last = Date.now(); onProg(got); });
    stream.on('error', (e) => { clearInterval(wd); reject(e); });
    stream.on('end', () => {
      clearInterval(wd);
      const out = new Uint8Array(got); let o = 0;
      for (const ch of chunks) { out.set(ch, o); o += ch.length; }
      resolve(out);
    });
  });
}

/* ---------- Яндекс Диск ---------- */
const YAPI = 'https://cloud-api.yandex.net/v1/disk/public/resources';
const parse = (d) => (typeof d === 'string' ? JSON.parse(d) : d);
async function yget(url) {
  const r = await withTimeout(CapacitorHttp.get({ url }), 30000);
  if (r.status !== 200) throw new Error('Яндекс Диск: код ' + r.status);
  return parse(r.data);
}
async function listYandex(link) {
  const out = [];
  async function walk(path) {
    const d = await yget(`${YAPI}?public_key=${encodeURIComponent(link)}&limit=1000` + (path ? `&path=${encodeURIComponent(path)}` : ''));
    if (d.type === 'file') { out.push({ kind: 'yandex', key: link, path: '', name: d.name, size: d.size || 0, ts: Date.parse(d.modified || d.created) || 0 }); return; }
    for (const i of (d._embedded && d._embedded.items) || []) {
      if (i.type === 'dir') await walk(i.path);
      else out.push({ kind: 'yandex', key: link, path: i.path, name: i.name, size: i.size || 0, ts: Date.parse(i.modified || i.created) || 0 });
    }
  }
  await walk('');
  return out;
}
async function yandexHref(c) {
  const d = await yget(`${YAPI}/download?public_key=${encodeURIComponent(c.key)}` + (c.path ? `&path=${encodeURIComponent(c.path)}` : ''));
  if (!d.href) throw new Error('Нет ссылки на скачивание');
  return d.href;
}
async function yandexDownload(c, label) {
  const href = await yandexHref(c);
  const path = `${FOLDER}/${safe(c.name)}`;
  try { await Filesystem.mkdir({ path: FOLDER, directory: DIR, recursive: true }); } catch (e) {}
  try { await Filesystem.deleteFile({ path, directory: DIR }); } catch (e) {}
  let last = Date.now(), wd;
  progCb = (got, total) => {
    last = Date.now();
    const t = total || c.size;
    const pct = t ? (got / t) * 100 : 0;
    say(`${label}${Math.round(pct)}%`);
    progress(pct);
  };
  const stall = new Promise((_, rej) => {
    wd = setInterval(() => { if (Date.now() - last > 60000) rej(new Error('Нет данных 60 секунд')); }, 2000);
  });
  try {
    await Promise.race([Filesystem.downloadFile({ url: href, path, directory: DIR, recursive: true, progress: true }), stall]);
  } finally { clearInterval(wd); progCb = null; }
}

/* ---------- скачивание и копирование ---------- */
async function downloadOne(c, label) {
  progress(0);
  if (c.kind === 'yandex') {
    await yandexDownload(c, label);
  } else {
    const buf = await fetchNode(c, (got) => {
      const pct = c.size ? (got / c.size) * 100 : 0;
      say(`${label}${Math.round(pct)}%`);
      progress(pct);
    });
    say('Сохраняю: ' + c.name);
    await save(c.name, buf);
  }
  local.set(safe(c.name), c.size);
  progress(null);
}

async function getText(c) {
  if (c.size > 1048576) throw new Error('Текст слишком большой');
  let s;
  if (c.kind === 'yandex') {
    const href = await yandexHref(c);
    const r = await withTimeout(CapacitorHttp.get({ url: href, responseType: 'text' }), 30000);
    s = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  } else {
    const buf = await fetchNode(c, () => {});
    s = new TextDecoder('utf-8').decode(buf);
  }
  return s.replace(/^\uFEFF/, '').replace(/\s+$/, '');
}

async function copyText(c) {
  setBusy(true);
  try {
    say('Копирую…');
    const text = await getText(c);
    try { await Clipboard.write({ string: text }); }
    catch (e) { await navigator.clipboard.writeText(text); }
    say('✓ Скопировано! Теперь можно вставить');
  } catch (e) {
    say('Ошибка: ' + (e.message || e), true);
  }
  setBusy(false);
}

async function tap(it) {
  if (busy) return;
  if (it.text) return copyText(it.src);
  if (it.done) return openFile(it.name);
  setBusy(true);
  try {
    await downloadOne(it.src, 'Скачиваю ' + it.name + ': ');
    say('Готово!');
    render();
  } catch (e) {
    progress(null);
    say('Ошибка: ' + (e.message || e), true);
    setBusy(false);
    return;
  }
  setBusy(false);
  await openFile(it.name);
}

async function refresh() {
  const link = await getLink();
  const links = lines(link);
  if (!links.length) { say('Не указана ссылка', true); showDlg(); return; }
  setBusy(true);
  say('Обновляю список…');
  const all = [];
  let lastErr = '', bad = 0;
  for (const l of links) {
    try {
      if (/mega\.(nz|io|co\.nz)/i.test(l)) all.push(...await listMega(l));
      else if (/disk\.yandex\.|yadi\.sk|disk\.360\./i.test(l)) all.push(...await listYandex(l));
      else throw new Error('Непонятная ссылка');
    } catch (e) { bad++; lastErr = e.message || String(e); }
  }
  if (bad === links.length) {
    say('Нет связи или неверная ссылка: ' + lastErr, true);
  } else {
    all.sort((a, b) => (b.ts || 0) - (a.ts || 0));   // новые сверху
    cloud = all;
    await markFresh(all);
    say(bad ? `Часть папок не открылась (${bad}): ${lastErr}` : (all.length ? 'Файлов: ' + all.length : 'В папке пусто'), !!bad);
  }
  await readLocal();
  render();
  setBusy(false);
  await checkOta();
}

/* ---------- обновление приложения (как OTA) ---------- */
// Если в облаке лежит файл «Обменник.apk» новее установленной версии — предлагаем обновиться
const OTA_NAMES = ['обменник.apk', 'obmennik.apk'];
let otaAsked = false;
async function checkOta() {
  if (otaAsked || busy) return;
  const c = cloud.find((x) => OTA_NAMES.includes(x.name.toLowerCase()));
  if (!c) return;
  const key = keyOf(c);
  if (key === (await pget('ota_done'))) return;
  if (!(c.ts > BUILD_TIME)) { await pset('ota_done', key); return; }   // не новее — не беспокоим
  otaAsked = true;
  if (!(await ask('Вышла новая версия «Обменника». Скачать и установить?', 'Обновить', false))) return;
  setBusy(true);
  try {
    if (local.get(safe(c.name)) !== c.size) await downloadOne(c, 'Скачиваю обновление: ');
    await pset('ota_done', key);
    say('Обновление скачано — подтверди установку');
    render();
  } catch (e) {
    progress(null);
    say('Ошибка обновления: ' + (e.message || e), true);
    setBusy(false);
    return;
  }
  setBusy(false);
  await openFile(c.name);
}

async function downloadAll() {
  const todo = cloud.filter((c) => !isText(c.name) && local.get(safe(c.name)) !== c.size);
  if (!todo.length) { say('Всё уже скачано ✓'); return; }
  setBusy(true);
  try {
    for (let i = 0; i < todo.length; i++) {
      await downloadOne(todo[i], `Файл ${i + 1} из ${todo.length}: `);
      render();
    }
    say('Всё скачано ✓');
  } catch (e) {
    progress(null);
    say('Ошибка: ' + (e.message || e), true);
  }
  setBusy(false);
}

async function clearAll() {
  if (busy) return;
  await readLocal();
  if (!local.size) { say('Удалять нечего'); return; }
  if (!(await ask('Удалить все скачанные файлы с телефона? В облаке они останутся.', 'Удалить'))) return;
  setBusy(true);
  try {
    await Filesystem.rmdir({ path: FOLDER, directory: DIR, recursive: true });
    say('Скачанное удалено ✓');
  } catch (e) {
    say('Не удалось удалить: ' + (e.message || e), true);
  }
  await readLocal();
  render();
  setBusy(false);
}

/* ---------- настройки: отправка и удаление (Яндекс Диск) ---------- */
const dmsg = (t, err) => { $('dmsg').textContent = t || ''; $('dmsg').className = err ? 'err' : ''; };
const idOf = (u) => u.split(/[?#]/)[0].split('/').filter(Boolean).pop();
async function yandexLink() {
  const l = lines(await getLink()).find((x) => /disk\.yandex\.|yadi\.sk|disk\.360\./i.test(x));
  if (!l) throw new Error('Нет ссылки на папку Яндекс Диска');
  return l;
}
const YD = 'https://cloud-api.yandex.net/v1/disk';
async function yauth(method, url) {
  const t = (await pget('ytoken')).trim();
  if (!t) throw new Error('Не указан токен Яндекса');
  return withTimeout(CapacitorHttp.request({ method, url, headers: { Authorization: 'OAuth ' + t } }), 30000);
}
async function yFolder(link) {
  const r = await yauth('GET', `${YD}/resources/public?limit=200`);
  if (r.status !== 200) throw new Error('Яндекс: код ' + r.status + ' (проверь токен)');
  const id = idOf(link);
  const f = (parse(r.data).items || []).find((i) => i.public_url && idOf(i.public_url) === id);
  if (!f) throw new Error('Эта папка не найдена на твоём Яндекс Диске (она должна быть опубликована с твоего аккаунта)');
  return f.path.replace(/\/$/, '');
}
async function yandexUpload(name, text) {
  const folder = await yFolder(await yandexLink());
  const r = await yauth('GET', `${YD}/resources/upload?path=${encodeURIComponent(folder + '/' + name)}&overwrite=true`);
  if (r.status !== 200) throw new Error('Яндекс: код ' + r.status);
  const u = await withTimeout(CapacitorHttp.put({
    url: parse(r.data).href, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    data: toB64(new TextEncoder().encode(text)), dataType: 'file'
  }), 30000);
  if (u.status >= 300) throw new Error('Яндекс: загрузка не удалась, код ' + u.status);
}
async function yandexDelete(c) {
  if (!c.path) throw new Error('Этот файл нельзя удалить (ссылка на один файл)');
  const folder = await yFolder(c.key);
  const r = await yauth('DELETE', `${YD}/resources?path=${encodeURIComponent(folder + c.path)}&permanently=true`);
  if (r.status >= 300) throw new Error('Яндекс: код ' + r.status);
}

function fillDel() {
  const s = $('delSel'); if (!s) return;
  s.innerHTML = '';
  const ys = cloud.filter((c) => c.kind === 'yandex');
  if (!ys.length) {
    const o = document.createElement('option'); o.value = ''; o.textContent = 'Нет файлов на Яндекс Диске'; s.appendChild(o); return;
  }
  for (const c of ys) {
    const o = document.createElement('option');
    o.value = cloud.indexOf(c); o.textContent = c.name;
    s.appendChild(o);
  }
}

async function saveAll() {
  const v = lines($('link').value).join('\n');
  if (v) await pset('link', v);   // пустое значение ссылку не затирает
  await pset('ytoken', $('ytoken').value.trim());
}

async function sendText() {
  const name = safe($('tname').value.trim()), body = $('tbody').value;
  if (!name || !body.trim()) { dmsg('Заполни название и текст', true); return; }
  $('bSend').disabled = true;
  try {
    await saveAll();
    dmsg('Отправляю…');
    await yandexUpload(name + '.txt', body);
    dmsg('✓ Отправлено: ' + name + '.txt');
    $('tbody').value = '';
    await refresh();
  } catch (e) { dmsg('Ошибка: ' + (e.message || e), true); }
  $('bSend').disabled = false;
}

async function deleteCloud() {
  const v = $('delSel').value;
  const c = v === '' ? null : cloud[+v];
  if (!c) { dmsg('Нечего удалять', true); return; }
  if (!(await ask(`Удалить «${c.name}» из Яндекс Диска навсегда?`, 'Удалить'))) return;
  $('bDel').disabled = true;
  try {
    await saveAll();
    dmsg('Удаляю…');
    await yandexDelete(c);
    dmsg('✓ Удалено: ' + c.name);
    await refresh();
  } catch (e) { dmsg('Ошибка: ' + (e.message || e), true); }
  $('bDel').disabled = false;
}

// настройки открываются долгим нажатием на заголовок (3 секунды)
function showDlg() {
  getLink().then((v) => { $('link').value = v; });
  pget('ytoken').then((v) => { $('ytoken').value = v; });
  fillDel(); dmsg('');
  $('dlg').style.display = 'block';
}
let pressTimer;
$('title').addEventListener('touchstart', () => { pressTimer = setTimeout(showDlg, 3000); });
['touchend', 'touchmove', 'touchcancel'].forEach((ev) => $('title').addEventListener(ev, () => clearTimeout(pressTimer)));
$('bCancel').onclick = () => { $('dlg').style.display = 'none'; };
$('bSave').onclick = async () => {
  await saveAll();
  $('dlg').style.display = 'none';
  refresh();
};
$('bSend').onclick = sendText;
$('bDel').onclick = deleteCloud;

$('bRefresh').onclick = refresh;
$('bAll').onclick = downloadAll;
$('bClear').onclick = clearAll;
$('bView').onclick = async () => {
  view = view === 'cloud' ? 'local' : 'cloud';
  await readLocal();
  render();
};

window.addEventListener('error', (e) => say('Сбой: ' + e.message, true));
window.addEventListener('unhandledrejection', (e) => { say('Сбой: ' + ((e.reason && e.reason.message) || e.reason), true); setBusy(false); });

(async () => {
  document.querySelectorAll('[data-i]').forEach((el) => { el.outerHTML = svg(el.dataset.i); });
  try { Filesystem.addListener('progress', (p) => { if (progCb) progCb(p.bytes, p.contentLength); }); } catch (e) {}
  try { await Filesystem.requestPermissions(); } catch (e) {}
  await readLocal(); render(); await refresh();
})();
