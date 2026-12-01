#!/usr/bin/env node
/**
 * kb.mjs — 本地个人知识库 CLI（零依赖，Node >= 22.5）
 *
 * 设计原则
 *  - 数据 = 纯 Markdown 文件夹（开放格式，可被任何编辑器/工具读写）
 *  - 索引 = 一个可随时删除重建的 SQLite 文件（FTS5 trigram，中文可检索）
 *  - 工具 = 本文件，只依赖 Node 内置模块（node:sqlite / node:zlib / node:fs）
 *
 * 用法: node kb.mjs <command> [args]
 *   init                          初始化目录与索引
 *   add --title T [--tags a,b] [--source S] [--file F | --text T | stdin]
 *   search <关键词> [--tag T] [--limit N] [--json]
 *   tags [--json]                 标签与数量
 *   tag <标签> [--json]           按标签列笔记
 *   related <标签>                共现标签（标签关联）
 *   get <id|路径>                 取一篇全文
 *   list [--limit N]
 *   reindex                       从 Markdown 重建索引
 *   export [--out DIR]            全量导出（Markdown + JSONL + manifest）
 *   backup [--keep N]             打包备份（tar.gz）
 *   remove <id|路径> [--yes]      把一篇移到回收站 trash/（可 restore 回来，不直接删）
 *   trash                         列出回收站里的笔记
 *   restore <文件名|id>           从回收站还原
 *   doctor                        自检（索引是否与文件一致）
 *   stats                         统计
 *
 * 环境变量: KB_ROOT 知识库根目录（默认 E:\DSH-Workspace\KnowledgeBase）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const KB_ROOT = process.env.KB_ROOT || 'E:\\DSH-Workspace\\KnowledgeBase';
const NOTES = path.join(KB_ROOT, 'notes');
const ASSETS = path.join(KB_ROOT, 'assets');
const BACKUPS = path.join(KB_ROOT, 'backups');
const META = path.join(KB_ROOT, '.kb');
const TRASH = path.join(KB_ROOT, 'trash');
const DB_PATH = path.join(META, 'index.db');
const TAGS = ['id', 'title', 'tags', 'created', 'updated', 'source'];

// 铁律 1：密码/密钥/验证码/证件号绝不入库。入库前对正文和标签做一次敏感模式扫描。
const SECRET_PATTERNS = [
  { name: '私钥块', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'OpenAI/DeepSeek 风格密钥', re: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { name: 'GitHub 令牌', re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { name: 'AWS AccessKey', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Slack 令牌', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Pachat 令牌', re: /\bpch_[A-Za-z0-9_-]{16,}/ },
  { name: '明文密码赋值', re: /(密码|口令|password|passwd|pwd)\s*[:=：]\s*\S{4,}/i },
  { name: '身份证号', re: /(?<!\d)\d{17}[\dXx](?!\d)/ },
  { name: '中国手机号', re: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
  { name: '邮箱地址', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
];
function scanSecrets(text) {
  return SECRET_PATTERNS.filter(p => p.re.test(text)).map(p => p.name);
}

// ---------------------------------------------------------------- utils
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const die = (msg) => { console.error('错误: ' + msg); process.exit(1); };
const ensureDir = (p) => fs.mkdirSync(p, { recursive: true });
const args = process.argv.slice(2);
const cmd = args[0];
function opt(name, def = undefined) {
  const i = args.indexOf('--' + name);
  if (i === -1) return def;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) return true;
  return v;
}
const has = (name) => args.includes('--' + name);
const positional = args.slice(1).filter((a, i, arr) => !a.startsWith('--') && !(arr[i - 1] || '').startsWith('--'));

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '.kb' && e.name !== 'backups') walk(p, out); }
    else if (/\.(md|markdown|txt)$/i.test(e.name)) out.push(p);
  }
  return out;
}

function slugify(s) {
  return String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'note';
}

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const mm = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!mm) continue;
    let v = mm[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    else if (/^".*"$|^'.*'$/.test(v)) v = v.slice(1, -1);
    meta[mm[1]] = v;
  }
  return { meta, body: text.slice(m[0].length) };
}

function renderFrontmatter(meta) {
  const lines = ['---'];
  for (const k of TAGS) {
    if (meta[k] === undefined || meta[k] === '') continue;
    const v = meta[k];
    lines.push(`${k}: ${Array.isArray(v) ? '[' + v.join(', ') + ']' : v}`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

const normTags = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,，\s]+/))
  .map(t => String(t).trim().toLowerCase()).filter(Boolean).filter((t, i, a) => a.indexOf(t) === i);

function tagField(tags) { return ' ' + tags.join(' ') + ' '; }

function noteRecord(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  const rel = path.relative(KB_ROOT, file).replace(/\\/g, '/');
  const id = meta.id || crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12);
  const st = fs.statSync(file);
  return {
    id, path: rel, file,
    title: meta.title || path.basename(file, path.extname(file)),
    tags: normTags(meta.tags),
    created: meta.created || st.birthtime.toISOString(),
    updated: meta.updated || st.mtime.toISOString(),
    source: meta.source || '',
    body, mtime: Math.floor(st.mtimeMs),
  };
}

// ---------------------------------------------------------------- db
function openDb() {
  if (!fs.existsSync(DB_PATH)) die(`索引不存在：${DB_PATH}（先运行 node kb.mjs reindex）`);
  return new DatabaseSync(DB_PATH);
}

function buildSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes(
      id TEXT PRIMARY KEY, path TEXT NOT NULL, title TEXT, tags TEXT,
      created TEXT, updated TEXT, source TEXT, body TEXT, mtime INTEGER);
    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
      id UNINDEXED, title, tags, body, tokenize='trigram');
  `);
}

function reindex({ quiet = false } = {}) {
  ensureDir(META); ensureDir(NOTES);
  if (fs.existsSync(DB_PATH)) fs.rmSync(DB_PATH);
  const db = new DatabaseSync(DB_PATH);
  buildSchema(db);
  const ins = db.prepare('INSERT OR REPLACE INTO notes VALUES (?,?,?,?,?,?,?,?,?)');
  const insFts = db.prepare('INSERT INTO notes_fts(id,title,tags,body) VALUES (?,?,?,?)');
  const files = walk(NOTES);
  db.exec('BEGIN');
  for (const f of files) {
    const r = noteRecord(f);
    ins.run(r.id, r.path, r.title, tagField(r.tags), r.created, r.updated, r.source, r.body, r.mtime);
    insFts.run(r.id, r.title, tagField(r.tags), r.body);
  }
  db.exec('COMMIT');
  db.close();
  if (!quiet) console.log(`已重建索引：${files.length} 篇笔记 -> ${DB_PATH}`);
  return files.length;
}

// ---------------------------------------------------------------- commands
function cmdInit() {
  for (const d of [KB_ROOT, NOTES, ASSETS, BACKUPS, META]) ensureDir(d);
  if (!fs.existsSync(DB_PATH)) reindex({ quiet: true });
  console.log(`知识库根目录: ${KB_ROOT}\n索引:        ${DB_PATH}\n笔记:        ${NOTES}`);
}

function cmdAdd() {
  const title = opt('title');
  const tags = normTags(opt('tags', ''));
  const source = opt('source', '');
  let body = '';
  const file = opt('file');
  if (file && file !== true) body = fs.readFileSync(file, 'utf8');
  else if (opt('text') && opt('text') !== true) body = String(opt('text'));
  else if (!process.stdin.isTTY) body = fs.readFileSync(0, 'utf8');
  if (!body.trim()) die('内容为空：用 --text、--file 或从标准输入传入正文');
  if (body.startsWith('---\n')) { const p = parseFrontmatter(body); body = p.body; }
  if (!title) die('缺少 --title');

  const hits = scanSecrets(title + '\n' + tags.join(' ') + '\n' + body);
  if (hits.length && !has('force')) {
    die(`拒绝入库：疑似敏感信息（${hits.join('、')}）。铁律 1 要求密码/密钥/验证码/证件号/联系方式不入库，只记存放处。` +
        `\n请删掉或以「存放处：<位置>」代替后重试；确属误判可加 --force。`);
  }

  const t = nowIso();
  const id = crypto.createHash('sha1').update(title + t + body).digest('hex').slice(0, 12);
  const dir = path.join(NOTES, t.slice(0, 7));
  ensureDir(dir);
  const filename = `${slugify(title)}-${id}.md`;
  const full = path.join(dir, filename);
  autoBackupOnceADay();
  const doc = renderFrontmatter({ id, title, tags, created: t, updated: t, source }) + body.trim() + '\n';
  fs.writeFileSync(full, doc, 'utf8');

  const db = openDb();
  const r = noteRecord(full);
  db.prepare('INSERT OR REPLACE INTO notes VALUES (?,?,?,?,?,?,?,?,?)')
    .run(r.id, r.path, r.title, tagField(r.tags), r.created, r.updated, r.source, r.body, r.mtime);
  db.prepare('INSERT INTO notes_fts(id,title,tags,body) VALUES (?,?,?,?)')
    .run(r.id, r.title, tagField(r.tags), r.body);
  db.close();
  console.log(`已存入: ${r.id}\n路径:   ${r.path}\n标签:   ${r.tags.join(', ') || '(无)'}`);
}

function ftsQuery(q) {
  const s = String(q).replace(/"/g, '""');
  return `"${s}"`;
}

function cmdSearch() {
  const q = positional[0];
  if (!q) die('用法: search <关键词>');
  const limit = Number(opt('limit', 10));
  const tag = opt('tag');
  const db = openDb();
  let rows;
  const short = [...q].length < 3;
  if (short) {
    // trigram 至少需要 3 个字符；短词退化为全文 LIKE 扫描
    rows = db.prepare(`SELECT id, path, title, tags, updated, substr(body,1,400) AS body FROM notes
      WHERE (body LIKE ? OR title LIKE ?) ${tag ? 'AND tags LIKE ?' : ''}
      ORDER BY updated DESC LIMIT ?`).all(
      ...(tag ? [`%${q}%`, `%${q}%`, `% ${tag} %`, limit] : [`%${q}%`, `%${q}%`, limit]));
  } else {
    rows = db.prepare(`SELECT n.id, n.path, n.title, n.tags, n.updated,
        snippet(notes_fts, 3, '[', ']', '…', 16) AS body
      FROM notes_fts JOIN notes n ON n.id = notes_fts.id
      WHERE notes_fts MATCH ? ${tag ? 'AND n.tags LIKE ?' : ''}
      ORDER BY rank LIMIT ?`).all(
      ...(tag ? [ftsQuery(q), `% ${tag} %`, limit] : [ftsQuery(q), limit]));
  }
  db.close();
  if (has('json')) return console.log(JSON.stringify(rows, null, 2));
  if (!rows.length) return console.log(`没有命中「${q}」${tag ? `（标签 ${tag}）` : ''}`);
  console.log(`命中 ${rows.length} 条（关键词「${q}」${tag ? `，标签 ${tag}` : ''}）:\n`);
  for (const r of rows) {
    const tags = (r.tags || '').trim().replace(/\s+/g, ',');
    console.log(`• ${r.title}   [${r.id}]`);
    console.log(`  ${r.path}   ${tags ? '#' + tags.split(',').join(' #') : ''}`);
    if (!short) console.log(`  ${String(r.body).replace(/\s+/g, ' ').trim()}`);
    console.log('');
  }
}

function cmdTags() {
  const db = openDb();
  const rows = db.prepare('SELECT tags FROM notes').all();
  db.close();
  const count = new Map();
  for (const r of rows) for (const t of r.tags.trim().split(/\s+/).filter(Boolean)) count.set(t, (count.get(t) || 0) + 1);
  const list = [...count.entries()].sort((a, b) => b[1] - a[1]);
  if (has('json')) return console.log(JSON.stringify(list, null, 2));
  if (!list.length) return console.log('还没有标签');
  for (const [t, n] of list) console.log(`${String(n).padStart(3)}  ${t}`);
}

function cmdTag() {
  const tag = positional[0];
  if (!tag) die('用法: tag <标签>');
  const db = openDb();
  const rows = db.prepare(`SELECT id, path, title, tags, updated FROM notes WHERE tags LIKE ? ORDER BY updated DESC`)
    .all(`% ${String(tag).toLowerCase()} %`);
  db.close();
  if (has('json')) return console.log(JSON.stringify(rows, null, 2));
  if (!rows.length) return console.log(`标签「${tag}」下没有笔记`);
  console.log(`标签「${tag}」：${rows.length} 篇\n`);
  for (const r of rows) console.log(`• ${r.title}   [${r.id}]  ${r.path}`);
}

function cmdRelated() {
  const tag = positional[0];
  if (!tag) die('用法: related <标签>');
  const db = openDb();
  const rows = db.prepare('SELECT tags FROM notes WHERE tags LIKE ?').all(`% ${String(tag).toLowerCase()} %`);
  db.close();
  const count = new Map();
  for (const r of rows) for (const t of r.tags.trim().split(/\s+/).filter(Boolean)) {
    if (t === String(tag).toLowerCase()) continue;
    count.set(t, (count.get(t) || 0) + 1);
  }
  const list = [...count.entries()].sort((a, b) => b[1] - a[1]);
  if (has('json')) return console.log(JSON.stringify(list, null, 2));
  if (!list.length) return console.log(`标签「${tag}」没有共现标签`);
  console.log(`与「${tag}」相关联的标签：`);
  for (const [t, n] of list) console.log(`${String(n).padStart(3)}  ${t}`);
}

function cmdGet() {
  const key = positional[0];
  if (!key) die('用法: get <id|路径片段>');
  const db = openDb();
  const row = db.prepare('SELECT path FROM notes WHERE id = ? OR path LIKE ? LIMIT 1').get(key, `%${key}%`);
  db.close();
  if (!row) die(`未找到：${key}`);
  console.log(fs.readFileSync(path.join(KB_ROOT, row.path), 'utf8'));
}

function cmdList() {
  const limit = Number(opt('limit', 20));
  const db = openDb();
  const rows = db.prepare('SELECT id, path, title, tags, updated FROM notes ORDER BY updated DESC LIMIT ?').all(limit);
  db.close();
  if (has('json')) return console.log(JSON.stringify(rows, null, 2));
  for (const r of rows) console.log(`${r.updated.slice(0, 10)}  ${r.title}  [${r.id}]`);
}

// 回收站：不直接删数据。remove 只把文件挪进 trash/，restore 能挪回来。
// 铁律：不删除数据——真正的物理删除永远要人自己动手。
function cmdRemove() {
  const key = positional[0];
  if (!key) die('用法: remove <id|路径片段> [--yes]');
  const db = openDb();
  const rows = db.prepare('SELECT id, path, title FROM notes WHERE id = ? OR path LIKE ?').all(key, `%${key}%`);
  db.close();
  if (!rows.length) die(`未找到：${key}`);
  if (rows.length > 1) {
    console.log(`匹配到 ${rows.length} 篇，请用更精确的 id：`);
    for (const r of rows) console.log(`  [${r.id}]  ${r.title}  ${r.path}`);
    die('一次只移一篇');
  }
  const r = rows[0];
  if (!has('yes')) {
    console.log(`将移到回收站（不删除，可 restore 还原）：\n  [${r.id}] ${r.title}\n  ${r.path}`);
    die('确认请加 --yes');
  }
  ensureDir(TRASH);
  const src = path.join(KB_ROOT, r.path);
  if (!fs.existsSync(src)) die(`文件不存在：${r.path}`);
  const dest = path.join(TRASH, `${r.id}-${path.basename(r.path)}`);
  fs.renameSync(src, dest);
  reindex({ quiet: true });
  console.log(`已移到回收站: ${r.title} [${r.id}]\n  ${path.relative(KB_ROOT, dest)}\n还原: node kb.mjs restore ${path.basename(dest)}`);
}

function cmdTrash() {
  if (!fs.existsSync(TRASH)) return console.log('回收站是空的');
  const files = fs.readdirSync(TRASH).filter(f => /\.(md|markdown|txt)$/i.test(f));
  if (!files.length) return console.log('回收站是空的');
  console.log(`回收站：${files.length} 篇`);
  for (const f of files.sort()) {
    const st = fs.statSync(path.join(TRASH, f));
    console.log(`  ${st.mtime.toISOString().slice(0, 10)}  ${f}`);
  }
}

function cmdRestore() {
  const key = positional[0];
  if (!key) die('用法: restore <文件名|id>');
  if (!fs.existsSync(TRASH)) die('回收站是空的');
  const files = fs.readdirSync(TRASH).filter(f => /\.(md|markdown|txt)$/i.test(f));
  const hits = files.filter(f => f === key || f.startsWith(key) || f.includes(key));
  if (!hits.length) die(`回收站里没找到：${key}`);
  if (hits.length > 1) {
    console.log(`匹配到 ${hits.length} 个，请更精确：`);
    for (const h of hits) console.log('  ' + h);
    die('一次只还原一篇');
  }
  const name = hits[0];
  // 还原到 notes/<年月>/，年月取自文件名里的 id 前的日期，取不到就用今天
  const m = /^(\d{4}-\d{2})/.exec(name);
  const month = m ? m[1] : new Date().toISOString().slice(0, 7);
  const destDir = path.join(NOTES, month);
  ensureDir(destDir);
  const dest = path.join(destDir, name.replace(/^[0-9a-f]{12}-/, ''));
  fs.renameSync(path.join(TRASH, name), dest);
  reindex({ quiet: true });
  console.log(`已还原: ${path.relative(KB_ROOT, dest)}`);
}

// ---- 极简 tar 打包（ustar + PAX，无依赖），用于备份与导出
//
// 2026-12-01 修：原先直接把 UTF-8 文件名写进 ustar 的 name 字段，有两个毛病。
//   1) name 字段是 100 **字节**，原先用 String.slice(0,100) 按字符截，中文一多就写坏头。
//   2) ustar 不声明字符集，Windows 自带 bsdtar 按本地代码页(GBK)解释，
//      实测解包中文名变乱码、其中一个文件直接 "Invalid empty pathname" 解不出来。
// 现在：非 ASCII 或超长的名字加一个 PAX 扩展头（typeflag 'x'），显式声明 UTF-8；
// 名字一律按字节截断且退到字符边界。
function truncateBytes(buf, max) {
  if (buf.length <= max) return buf;
  let end = max;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--; // 退到 UTF-8 字符边界
  return buf.subarray(0, end);
}

// PAX 记录格式：'<总长> <key>=<value>\n'，总长含自身位数。
function paxRecords(pairs) {
  const out = [];
  for (const [key, value] of Object.entries(pairs)) {
    const body = ` ${key}=${value}\n`;
    const bodyLen = Buffer.byteLength(body);
    let digits = 1;
    for (;;) {
      const total = digits + bodyLen;
      const need = String(total).length;
      if (need === digits) { out.push(`${total}${body}`); break; }
      digits = need;
    }
  }
  return Buffer.from(out.join(''), 'utf8');
}

function tarHeader({ name, size, typeflag = '0', mtime }) {
  const header = Buffer.alloc(512, 0);
  truncateBytes(Buffer.from(name, 'utf8'), 100).copy(header, 0);
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(size.toString(8).padStart(11, '0') + '\0', 124);
  header.write(mtime.toString(8).padStart(11, '0') + '\0', 136);
  header.write('        ', 148);
  header.write(typeflag, 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  let sum = 0; for (const b of header) sum += b;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return header;
}

const padTo = (n) => (512 - (n % 512)) % 512;

function tarGz(files, outFile, base) {
  const chunks = [];
  const mtime = Math.floor(Date.now() / 1000);
  for (const f of files) {
    const data = fs.readFileSync(f);
    const name = path.relative(base, f).replace(/\\/g, '/');
    const bytes = Buffer.byteLength(name);
    if (bytes > 100 || /[^\x20-\x7e]/.test(name)) {
      // 扩展头：显式声明 UTF-8，解包端不再猜编码
      const pax = paxRecords({ path: name });
      const label = `PaxHeader/${name.replace(/[^\x20-\x7e]/g, '_')}`;
      chunks.push(tarHeader({ name: label, size: pax.length, typeflag: 'x', mtime }), pax);
      const p = padTo(pax.length);
      if (p) chunks.push(Buffer.alloc(p, 0));
    }
    chunks.push(tarHeader({ name, size: data.length, mtime }), data);
    const pad = padTo(data.length);
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  const raw = Buffer.concat(chunks);
  fs.writeFileSync(outFile, zlib.gzipSync(raw, { level: 9 }));
  return { file: outFile, bytes: fs.statSync(outFile).size, entries: files.length };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// 铁律 5：本地单机须自动备份。每次写入前检查“今天是否已备份”，没有就先备份一次。
// 不装计划任务、不动系统设置；需要更勤的节奏再加计划任务，属于系统设置，先报 ZHOU。
function autoBackupOnceADay() {
  ensureDir(BACKUPS);
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const hasToday = fs.readdirSync(BACKUPS).some(f => f.startsWith(`kb-${today}-`));
  if (hasToday) return null;
  const files = walk(NOTES);
  if (!files.length) return null;
  const out = path.join(BACKUPS, `kb-${stamp()}.tar.gz`);
  const r = tarGz(files, out, KB_ROOT);
  return { file: out, entries: r.entries };
}

function cmdExport() {
  const outDir = opt('out') || path.join(KB_ROOT, 'export', `kb-export-${stamp()}`);
  if (outDir === true) die('--out 需要一个目录');
  ensureDir(outDir);
  const files = walk(NOTES);
  const records = files.map(f => { const r = noteRecord(f); return { id: r.id, path: r.path, title: r.title, tags: r.tags, created: r.created, updated: r.updated, source: r.source, body: r.body }; });
  // 1) Markdown 原件（保持目录结构）
  for (const f of files) {
    const dest = path.join(outDir, 'notes', path.relative(NOTES, f));
    ensureDir(path.dirname(dest));
    fs.copyFileSync(f, dest);
  }
  // 2) 开放格式 JSONL（一行一篇，便于任何工具导入）
  fs.writeFileSync(path.join(outDir, 'notes.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  // 3) manifest + 标签表
  const tagCount = new Map();
  for (const r of records) for (const t of r.tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  const manifest = {
    exportedAt: nowIso(), root: KB_ROOT, format: 'kb-export/1',
    notes: records.length, tags: Object.fromEntries(tagCount),
    files: ['notes/**/*.md', 'notes.jsonl', 'manifest.json', 'tags.tsv'],
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, 'tags.tsv'), [...tagCount.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}\t${n}`).join('\n') + '\n', 'utf8');
  // 4) 单文件归档，便于拷贝
  const archive = tarGz(walk(outDir).concat([path.join(outDir, 'manifest.json'), path.join(outDir, 'notes.jsonl')]), path.join(outDir, 'kb-export.tar.gz'), outDir);
  console.log(`已全量导出 ${records.length} 篇 -> ${outDir}\n归档: ${archive.file} (${archive.bytes} 字节)`);
  if (has('json')) console.log(JSON.stringify(manifest, null, 2));
}

function cmdBackup() {
  const keep = Number(opt('keep', 14));
  ensureDir(BACKUPS);
  const files = walk(NOTES);
  if (!files.length) return console.log('没有可备份的笔记');
  const out = path.join(BACKUPS, `kb-${stamp()}.tar.gz`);
  const r = tarGz(files, out, KB_ROOT);
  const all = fs.readdirSync(BACKUPS).filter(f => /^kb-\d{8}-\d{6}\.tar\.gz$/.test(f)).sort();
  const drop = all.slice(0, Math.max(0, all.length - keep));
  for (const f of drop) fs.rmSync(path.join(BACKUPS, f));
  console.log(`已备份 ${r.entries} 篇 -> ${out} (${r.bytes} 字节)${drop.length ? `，清理旧备份 ${drop.length} 个` : ''}`);
}

function cmdDoctor() {
  const db = openDb();
  const dbRows = db.prepare('SELECT id, path, mtime FROM notes').all();
  db.close();
  const files = walk(NOTES);
  const fileSet = new Set(files.map(f => path.relative(KB_ROOT, f).replace(/\\/g, '/')));
  const dbSet = new Set(dbRows.map(r => r.path));
  const missing = dbRows.filter(r => !fs.existsSync(path.join(KB_ROOT, r.path))).map(r => r.path);
  const unindexed = [...fileSet].filter(p => !dbSet.has(p));
  const stale = dbRows.filter(r => {
    const f = path.join(KB_ROOT, r.path);
    return fs.existsSync(f) && Math.floor(fs.statSync(f).mtimeMs) !== r.mtime;
  }).map(r => r.path);
  console.log(`笔记文件: ${files.length}  索引记录: ${dbRows.length}`);
  console.log(`索引未含: ${unindexed.length}  文件缺失: ${missing.length}  已改动待重建: ${stale.length}`);
  if (unindexed.length) console.log('  未索引: ' + unindexed.join(', '));
  if (missing.length) console.log('  缺失: ' + missing.join(', '));
  if (stale.length) console.log('  待重建: ' + stale.join(', '));
  const ok = !unindexed.length && !missing.length && !stale.length;
  console.log(ok ? '结论: 索引与文件一致' : '结论: 需要执行 node kb.mjs reindex');
  process.exit(ok ? 0 : 2);
}

function cmdStats() {
  const db = openDb();
  const n = db.prepare('SELECT COUNT(*) c FROM notes').get().c;
  const bytes = db.prepare('SELECT SUM(LENGTH(body)) b FROM notes').get().b || 0;
  const dbSize = fs.statSync(DB_PATH).size;
  db.close();
  const files = walk(NOTES);
  console.log(`笔记: ${n} 篇   正文字符: ${bytes}   文件数: ${files.length}`);
  console.log(`索引: ${DB_PATH} (${dbSize} 字节)   备份: ${fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).length : 0} 个`);
}

// 批量收编已有 Markdown/文本：不改原件，复制进 notes/imported/ 并补 frontmatter
function cmdImport() {
  const src = positional[0];
  if (!src) die('用法: import <目录|文件> [--tags a,b] [--dry-run]');
  if (!fs.existsSync(src)) die(`路径不存在: ${src}`);
  const tags = normTags(opt('tags', 'imported'));
  const dry = has('dry-run');
  const files = fs.statSync(src).isDirectory() ? walk(src) : [src];
  let ok = 0, skipped = 0;
  const problems = [];
  for (const f of files) {
    const raw = fs.readFileSync(f, 'utf8');
    if (raw.length > 2_000_000) { skipped++; problems.push(`${path.basename(f)}: 超过 2MB，跳过`); continue; }
    const { meta, body } = parseFrontmatter(raw);
    if (!body.trim()) { skipped++; continue; }
    const hits = scanSecrets(body);
    if (hits.length) { skipped++; problems.push(`${path.basename(f)}: 含${hits.join('、')}，未导入`); continue; }
    if (dry) { ok++; continue; }
    const id = crypto.createHash('sha1').update(f + raw).digest('hex').slice(0, 12);
    const dest = path.join(NOTES, 'imported', `${slugify(path.basename(f, path.extname(f)))}-${id}.md`);
    ensureDir(path.dirname(dest));
    const doc = renderFrontmatter({
      id, title: meta.title || path.basename(f, path.extname(f)),
      tags: normTags([...(Array.isArray(meta.tags) ? meta.tags : String(meta.tags || '').split(/[,，]/)), ...tags]),
      created: meta.created || fs.statSync(f).birthtime.toISOString(),
      updated: nowIso(), source: meta.source || f,
    }) + body.trim() + '\n';
    fs.writeFileSync(dest, doc, 'utf8');
    ok++;
  }
  if (!dry) reindex({ quiet: true });
  console.log(`${dry ? '[试运行] ' : ''}导入 ${ok} 个，跳过 ${skipped} 个${dry ? '（未写盘）' : ''}`);
  for (const p of problems.slice(0, 20)) console.log('  - ' + p);
  if (problems.length > 20) console.log(`  …另有 ${problems.length - 20} 条`);
}

// 四条验收标准的自动自测（写入临时测试笔记，测完删除，不影响真实数据）
function cmdVerify() {
  const results = [];
  const check = (name, fn) => { try { const d = fn(); results.push({ name, ok: true, detail: d || '' }); }
    catch (e) { results.push({ name, ok: false, detail: e.message }); } };
  const self = process.argv[1];
  const run = (a) => execFileSync(process.execPath, [self, ...a], { encoding: 'utf8' });
  const marker = '验收自测标记-' + crypto.randomBytes(3).toString('hex');

  check('1. 存入的内容能全文检索到', () => {
    run(['add', '--title', '自测笔记 ' + marker, '--tags', 'kb-selftest, 验收',
      '--text', `正文含唯一标记 ${marker}，用于验证全文检索与中文分词是否真的可用。`]);
    const hit1 = JSON.parse(run(['search', marker, '--json']));
    const hit2 = JSON.parse(run(['search', '中文分词', '--json']));  // 4 字中文短语，走 FTS5 trigram
    const hit3 = JSON.parse(run(['search', '验证全文', '--json']));
    if (!hit1.length) throw new Error('唯一标记未命中');
    if (!hit2.length) throw new Error('中文短语「中文分词」未命中');
    if (!hit3.length) throw new Error('中文短语「验证全文」未命中');
    return `唯一标记、中文短语均命中（FTS5 trigram）`;
  });

  check('2. 按标签能关联到相关内容', () => {
    const byTag = JSON.parse(run(['tag', 'kb-selftest', '--json']));
    if (!byTag.length) throw new Error('按标签查不到');
    const rel = JSON.parse(run(['related', 'kb-selftest', '--json']));
    if (!rel.some(([t]) => t === '验收')) throw new Error('共现标签未建立');
    return `按标签命中 ${byTag.length} 篇；共现标签 ${rel.map(([t, n]) => `${t}(${n})`).join(', ')}`;
  });

  check('3. 重启后数据还在（索引可删可重建）', () => {
    const before = JSON.parse(run(['list', '--limit', '1000', '--json'])).length;
    const bak = DB_PATH + '.verify-bak';
    fs.renameSync(DB_PATH, bak);
    let rebuilt = 0;
    try {
      run(['reindex']);
      rebuilt = JSON.parse(run(['list', '--limit', '1000', '--json'])).length;
    } finally {
      fs.rmSync(DB_PATH, { force: true });
      fs.renameSync(bak, DB_PATH);
    }
    if (rebuilt !== before) throw new Error(`重建后条数不一致：${rebuilt} != ${before}`);
    return `索引删除后从 Markdown 重建 ${rebuilt} 篇，条数一致`;
  });

  check('4. 能全量导出（开放格式）', () => {
    const dir = path.join(META, 'verify-export');
    fs.rmSync(dir, { recursive: true, force: true });
    run(['export', '--out', dir]);
    const jsonl = fs.readFileSync(path.join(dir, 'notes.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const mdCount = walk(path.join(dir, 'notes')).length;
    if (jsonl.length !== manifest.notes) throw new Error('JSONL 行数与 manifest 不一致');
    if (mdCount !== manifest.notes) throw new Error('Markdown 份数与 manifest 不一致');
    if (!fs.existsSync(path.join(dir, 'kb-export.tar.gz'))) throw new Error('归档缺失');
    fs.rmSync(dir, { recursive: true, force: true });
    return `Markdown ${mdCount} 份 + JSONL ${jsonl.length} 行 + manifest + tar.gz`;
  });

  // 清理自测笔记
  const db = openDb();
  const rows = db.prepare('SELECT id, path FROM notes WHERE title LIKE ?').all('%' + marker + '%');
  db.close();
  for (const r of rows) fs.rmSync(path.join(KB_ROOT, r.path), { force: true });
  if (rows.length) reindex({ quiet: true });

  console.log('验收自测（每条都实跑，测完清理临时数据）\n');
  let pass = 0;
  for (const r of results) {
    console.log(`${r.ok ? '✅' : '❌'} ${r.name}`);
    if (r.detail) console.log(`   ${r.detail}`);
    if (r.ok) pass++;
    console.log('');
  }
  console.log(`结果: ${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

// ---------------------------------------------------------------- main
const commands = {
  init: cmdInit, add: cmdAdd, search: cmdSearch, tags: cmdTags, tag: cmdTag,
  related: cmdRelated, get: cmdGet, list: cmdList, reindex: () => reindex(),
  export: cmdExport, backup: cmdBackup, doctor: cmdDoctor, stats: cmdStats,
  import: cmdImport, verify: cmdVerify,
  remove: cmdRemove, trash: cmdTrash, restore: cmdRestore,
};

if (!cmd || cmd === 'help' || cmd === '--help') {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
  process.exit(0);
}
if (!commands[cmd]) die(`未知命令: ${cmd}（可用: ${Object.keys(commands).join(', ')}）`);
try { commands[cmd](); }
catch (e) { die(e.message); }
