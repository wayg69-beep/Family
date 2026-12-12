import { File } from 'megajs';
import { registerPlugin, CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { Clipboard } from '@capacitor/clipboard';
import { FileOpener } from '@capacitor-community/file-opener';
import { DEFAULT_LINK } from './link.js';
import { VERSION } from './version.js';

const Installer = registerPlugin('Installer');
const DIR = Directory.External;   // Android/data/com.family.files/files
const FOLDER = 'Files';
const $ = (id) => document.getElementById(id);

let cloud = [];        // {kind:'mega'|'yandex', name, size, ...}
let local = new Map(); // имя -> размер
let view = 'cloud';
let busy = false;
let progCb = null;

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
function icon(n) {
  const e = ext(n), m = mime(n);
  if (isText(n)) return '📋';
  if (e === 'apk') return '📦';
  if (m.startsWith('image')) return '🖼️';
  if (m.startsWith('video')) return '🎬';
  if (m.startsWith('audio')) return '🎵';
  if (e === 'pdf') return '📕';
  return '📄';
}
const safe = (n) => n.replace(/[\\/:*?"<>|]/g, '_');
const mb = (b) => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' КБ' : (b / 1048576).toFixed(1) + ' МБ';
const say = (t, err) => { $('status').textContent = t || ''; $('status').className = err ? 'err' : ''; };
const progress = (p) => { $('bar').style.display = p == null ? 'none' : 'block'; if (p != null) $('bar').firstChild.style.width = Math.min(100, p) + '%'; };
const withTimeout = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('Долго нет ответа')), ms))]);

// Ссылки: вшитые в приложение + сохранённые на телефоне (объединяются, поэтому не теряются)
const lines = (t) => (t || '').split(/\s+/).filter(Boolean);
async function getLink() {
  let v = '';
  try { v = (await Preferences.get({ key: 'link' })).value || ''; } catch (e) {}
  if (!v) { try { v = localStorage.getItem('link') || ''; } catch (e) {} }
  const all = [...new Set([...lines(DEFAULT_LINK), ...lines(v)])].join('\n');
  if (all) await setLink(all);
  return all;
}
async function setLink(v) {
  try { await Preferences.set({ key: 'link', value: v }); } catch (e) {}
  try { localStorage.setItem('link', v); } catch (e) {}
}

function setBusy(v) {
  busy = v;
  ['bRefresh', 'bAll', 'bView', 'bClear'].forEach((id) => ($(id).disabled = v));
}

async function readLocal() {
  local = new Map();
  try {
    const r = await Filesystem.readdir({ path: FOLDER, directory: DIR });
    for (const f of r.files) if (f.type !== 'directory') local.set(f.name, f.size);
  } catch (e) { /* папки ещё нет */ }
}

function render() {
  const grid = $('grid');
  grid.innerHTML = '';
  let items;
  if (view === 'cloud') {
    items = cloud.map((c) => ({
      name: c.name, size: c.size, src: c, text: isText(c.name),
      done: !isText(c.name) && local.get(safe(c.name)) === c.size
    }));
  } else {
    items = [...local.entries()].map(([name, size]) => ({ name, size, done: true }));
  }
  if (!items.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = view === 'cloud' ? 'Пока файлов нет' : 'Скачанных файлов нет';
    grid.appendChild(d);
  }
  for (const it of items) {
    const t = document.createElement('div');
    t.className = 'tile' + (it.text ? ' txt' : it.done ? ' ok' : '');
    t.innerHTML = '<div class="ico"></div><div class="nm"></div><div class="st"></div>';
    t.children[0].textContent = icon(it.name);
    t.children[1].textContent = it.text ? it.name.replace(/\.txt$/i, '') : it.name;
    t.children[2].textContent = it.text ? 'Нажми — текст скопируется'
      : it.done ? '✓ Нажми, чтобы открыть' : 'Нажми, чтобы скачать · ' + mb(it.size);
    t.onclick = () => tap(it);
    grid.appendChild(t);
  }
  $('title').textContent = view === 'cloud' ? 'Все файлы' : 'Скачанные';
  $('bView').className = view === 'cloud' ? 'orange' : 'pink';
  $('bView').innerHTML = view === 'cloud' ? '📁<br>Скачанные' : '☁️<br>Все файлы';
}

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
          if (confirm('Нужно разрешение на установку программ. Нажми ОК, включи переключатель и вернись назад в приложение.')) await Installer.openSettings();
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
      if (c.directory) walk(c); else out.push({ kind: 'mega', name: c.name, size: c.size, node: c });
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
async function yget(url) {
  const r = await withTimeout(CapacitorHttp.get({ url }), 30000);
  if (r.status !== 200) throw new Error('Яндекс Диск: код ' + r.status);
  return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
}
async function listYandex(link) {
  const out = [];
  async function walk(path) {
    const d = await yget(`${YAPI}?public_key=${encodeURIComponent(link)}&limit=1000` + (path ? `&path=${encodeURIComponent(path)}` : ''));
    if (d.type === 'file') { out.push({ kind: 'yandex', key: link, path: '', name: d.name, size: d.size || 0 }); return; }
    for (const i of (d._embedded && d._embedded.items) || []) {
      if (i.type === 'dir') await walk(i.path);
      else out.push({ kind: 'yandex', key: link, path: i.path, name: i.name, size: i.size || 0 });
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

/* ---------- общее ---------- */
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
  const links = link.split(/\s+/).filter(Boolean);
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
    cloud = all;
    say(bad ? `Часть папок не открылась (${bad}): ${lastErr}` : (all.length ? 'Файлов: ' + all.length : 'В папке пусто'), !!bad);
  }
  await readLocal();
  render();
  setBusy(false);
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
  if (!confirm('Удалить все скачанные файлы с телефона? (В облаке они останутся)')) return;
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

// настройки: долгое нажатие на заголовок
function showDlg() {
  getLink().then((v) => { $('link').value = v; });
  $('dlg').style.display = 'flex';
}
let pressTimer;
$('title').addEventListener('touchstart', () => { pressTimer = setTimeout(showDlg, 3000); });
['touchend', 'touchmove', 'touchcancel'].forEach((ev) => $('title').addEventListener(ev, () => clearTimeout(pressTimer)));
$('bCancel').onclick = () => { $('dlg').style.display = 'none'; };
$('bSave').onclick = async () => {
  const v = $('link').value.trim().split(/\s+/).filter(Boolean).join('\n');
  if (v) await setLink(v);   // пустое значение ссылку не затирает
  $('dlg').style.display = 'none';
  refresh();
};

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
  $('ver').textContent = 'сборка ' + VERSION;
  try { Filesystem.addListener('progress', (p) => { if (progCb) progCb(p.bytes, p.contentLength); }); } catch (e) {}
  try { await Filesystem.requestPermissions(); } catch (e) {}
  await readLocal(); render(); await refresh();
})();
