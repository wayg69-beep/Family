import { File } from 'megajs';
import { registerPlugin } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { FileOpener } from '@capacitor-community/file-opener';
import { DEFAULT_LINK } from './link.js';

const Installer = registerPlugin('Installer');
const DIR = Directory.External;   // папка приложения: Android/data/com.family.files/files
const FOLDER = 'Files';
const $ = (id) => document.getElementById(id);

let cloud = [];       // {name,size,node}
let local = new Map(); // name -> size
let view = 'cloud';
let busy = false;

const MIME = {
  apk: 'application/vnd.android.package-archive',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mkv: 'video/x-matroska', '3gp': 'video/3gpp', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav',
  pdf: 'application/pdf', txt: 'text/plain', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const ext = (n) => (n.split('.').pop() || '').toLowerCase();
const mime = (n) => MIME[ext(n)] || '*/*';
function icon(n) {
  const e = ext(n), m = mime(n);
  if (e === 'apk') return '📦';
  if (m.startsWith('image')) return '🖼️';
  if (m.startsWith('video')) return '🎬';
  if (m.startsWith('audio')) return '🎵';
  if (e === 'pdf') return '📕';
  return '📄';
}
const safe = (n) => n.replace(/[\\/:*?"<>|]/g, '_');
const mb = (b) => (b / 1048576).toFixed(1) + ' МБ';
const say = (t, err) => { $('status').textContent = t || ''; $('status').className = err ? 'err' : ''; };
const progress = (p) => { $('bar').style.display = p == null ? 'none' : 'block'; if (p != null) $('bar').firstChild.style.width = Math.min(100, p) + '%'; };
const withTimeout = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('Долго нет ответа')), ms))]);

// Ссылка хранится в трёх местах + вшита в приложение
async function getLink() {
  let v = '';
  try { v = (await Preferences.get({ key: 'link' })).value || ''; } catch (e) {}
  if (!v) { try { v = localStorage.getItem('link') || ''; } catch (e) {} }
  if (!v) v = DEFAULT_LINK || '';
  if (v) await setLink(v);
  return v;
}
async function setLink(v) {
  try { await Preferences.set({ key: 'link', value: v }); } catch (e) {}
  try { localStorage.setItem('link', v); } catch (e) {}
}

function setBusy(v) {
  busy = v;
  ['bRefresh', 'bAll', 'bView'].forEach((id) => ($(id).disabled = v));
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
    items = cloud.map((c) => ({ name: c.name, size: c.size, done: local.get(safe(c.name)) === c.size, node: c }));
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
    t.className = 'tile' + (it.done ? ' ok' : '');
    t.innerHTML = '<div class="ico"></div><div class="nm"></div><div class="st"></div>';
    t.children[0].textContent = icon(it.name);
    t.children[1].textContent = it.name;
    t.children[2].textContent = it.done ? '✓ Нажми, чтобы открыть' : 'Нажми, чтобы скачать · ' + mb(it.size);
    t.onclick = () => tap(it);
    grid.appendChild(t);
  }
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

async function downloadOne(c, label) {
  progress(0);
  const buf = await fetchNode(c, (got) => {
    const pct = c.size ? (got / c.size) * 100 : 0;
    say(`${label}${Math.round(pct)}%`);
    progress(pct);
  });
  say('Сохраняю: ' + c.name);
  await save(c.name, buf);
  local.set(safe(c.name), c.size);
  progress(null);
}

async function tap(it) {
  if (busy) return;
  if (it.done) return openFile(it.name);
  setBusy(true);
  try {
    await downloadOne(it.node, 'Скачиваю ' + it.name + ': ');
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
  if (!link) { say('Не указана ссылка', true); showDlg(); return; }
  setBusy(true);
  try {
    say('Обновляю список…');
    const root = File.fromURL(link.trim());
    await withTimeout(root.loadAttributes(), 30000);
    const out = [];
    (function walk(n) {
      for (const c of n.children || []) {
        if (c.directory) walk(c); else out.push({ name: c.name, size: c.size, node: c });
      }
    })(root);
    cloud = out;
    await readLocal();
    say(out.length ? 'Файлов: ' + out.length : 'В папке пусто');
  } catch (e) {
    say('Нет связи или неверная ссылка: ' + (e.message || e), true);
  }
  render();
  setBusy(false);
}

async function downloadAll() {
  const todo = cloud.filter((c) => local.get(safe(c.name)) !== c.size);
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
  const v = $('link').value.trim();
  if (v) await setLink(v);   // пустое значение ссылку не затирает
  $('dlg').style.display = 'none';
  refresh();
};

$('bRefresh').onclick = refresh;
$('bAll').onclick = downloadAll;
$('bView').onclick = async () => {
  view = view === 'cloud' ? 'local' : 'cloud';
  await readLocal();
  render();
};

window.addEventListener('error', (e) => say('Сбой: ' + e.message, true));
window.addEventListener('unhandledrejection', (e) => { say('Сбой: ' + ((e.reason && e.reason.message) || e.reason), true); setBusy(false); });

(async () => {
  try { await Filesystem.requestPermissions(); } catch (e) {}   // спросит разрешение на файлы, если нужно
  await readLocal(); render(); await refresh();
})();
