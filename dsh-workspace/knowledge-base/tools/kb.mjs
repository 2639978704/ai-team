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
import os from 'node:os';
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

// 铁律 1 的落盘检查：扫的是**最终写进文件的那份文档**，不是只扫正文。
// 二审 #3 指出旧版 import 只扫 body，email/password 藏在 frontmatter 的 title/tags 里照样落盘；
// 现在 add 和 import 都在 renderFrontmatter 之后再调用本函数，title/tags/source/body 全覆盖。
function assertNoSecrets(doc) {
  const hits = scanSecrets(doc);
  if (!hits.length) return;
  if (has('force')) {
    console.error(`警告: 已用 --force 跳过敏感检查（${hits.join('、')}）`);
    return;
  }
  die(`拒绝入库：疑似敏感信息（${hits.join('、')}）。铁律 1 要求密码/密钥/验证码/证件号/联系方式不入库，只记存放处。` +
      `\n请删掉或以「存放处：<位置>」代替后重试；确属误判可加 --force。`);
}

// ---------------------------------------------------------------- utils
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
// Codex 二审 #2（dsh-004 续修）：die 不再直接 process.exit——那会绕过调用栈里的
// finally（例如 cmdExport 的 staging 清理），把含 notes/、notes.jsonl、完整归档的
// 临时副本留在 %TEMP%。改成抛异常，让 finally 先完成清理，再由 main 统一设退出码。
// die 抛的是普通 Error，message 前的「错误: 」前缀在 main 的 catch 里加，避免重复。
const die = (msg) => { throw new Error(msg); };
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

// 所有文件（不限扩展名）。导出打包要用：walk() 只认 .md/.txt，
// 二审 #2 就是因为它漏了 tags.tsv，tar.gz 里才有 3 个文件而不是 4 个。
function walkAll(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkAll(p, out);
    else out.push(p);
  }
  return out;
}

function slugify(s) {
  return String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'note';
}

// 不覆盖任何已有文件：目标存在就退到 `<名字>-2`、`-3`……
// remove 往回收站挪、add 写新笔记都走这里（二审 #1：旧版 renameSync 会静默盖掉同名副本）。
function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const dir = path.dirname(p);
  const ext = path.extname(p);
  const base = path.basename(p, ext);
  for (let i = 2; ; i++) {
    const cand = path.join(dir, `${base}-${i}${ext}`);
    if (!fs.existsSync(cand)) return cand;
  }
}

// 回收站旁路映射：trash 里的文件名 -> 原始相对路径。
// 放在 .kb/（可重建的元数据区），不往笔记正文里塞字段。
// 二审 #1 指出旧版 restore 只会还原到 notes/<当月>/，import 重导就出现同 ID 两份文件。
const TRASH_MAP = path.join(META, 'trash-map.json');
function readTrashMap() {
  try { const o = JSON.parse(fs.readFileSync(TRASH_MAP, 'utf8')); return o && typeof o === 'object' ? o : {}; }
  catch { return {}; }
}
function writeTrashMap(map) {
  ensureDir(META);
  fs.writeFileSync(TRASH_MAP, JSON.stringify(map, null, 2) + '\n', 'utf8');
}

// 现有笔记 id -> 记录，用于 import 查重（不依赖索引，索引可能过期）
function notesById() {
  const m = new Map();
  for (const f of walk(NOTES)) {
    try { const r = noteRecord(f); if (!m.has(r.id)) m.set(r.id, r); } catch { /* 坏文件跳过 */ }
  }
  return m;
}

// 生成一个**库里当前不存在**的 id。
// 二审 #1（c6b2426）指出：旧版 id = sha1(title + 秒级时间戳 + body)，同一秒连续 add
// 同标题同正文必然撞同一个 id，uniquePath 只让文件名变成 -2/-3，id 还是重复的，
// 结果是 5 个文件、1 个索引，doctor exit 2。这里撞了就加盐重算，直到 id 真唯一。
function uniqueId(seed, taken = notesById()) {
  let id = crypto.createHash('sha1').update(seed).digest('hex').slice(0, 12);
  for (let n = 1; taken.has(id); n++) {
    id = crypto.createHash('sha1').update(`${seed}#${n}`).digest('hex').slice(0, 12);
  }
  return id;
}

// 完整数据清单：笔记 + 附件。备份/恢复必须用它，否则恢复会丢正文引用的附件
// （二审 #3 实测：assets/ 有文件时 backup 只打了 notes/）。
function dataFiles() {
  return [...walk(NOTES), ...walkAll(ASSETS)];
}

function copyTree(from, to) {
  ensureDir(to);
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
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

  const t = nowIso();
  // id 必须真唯一：同秒同标题同正文重复 add 也不能撞（见 uniqueId 注释）
  const id = uniqueId(title + t + body);
  const dir = path.join(NOTES, t.slice(0, 7));
  ensureDir(dir);
  const filename = `${slugify(title)}-${id}.md`;
  const full = uniquePath(path.join(dir, filename));
  // 先渲染成最终文档，再对**整份落盘内容**做敏感检查（title/tags/source/body 全覆盖）
  const doc = renderFrontmatter({ id, title, tags, created: t, updated: t, source }) + body.trim() + '\n';
  assertNoSecrets(doc);
  autoBackupOnceADay();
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
  autoBackupOnceADay();
  // 不覆盖：同一篇被 remove 两次时，旧副本不能被后一次盖掉（二审 #1 的真数据丢失点）
  const dest = uniquePath(path.join(TRASH, `${r.id}-${path.basename(r.path)}`));
  fs.renameSync(src, dest);
  const map = readTrashMap();
  map[path.basename(dest)] = r.path;   // 记下原相对路径，restore 才能原位还原
  writeTrashMap(map);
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
  // 还原到 remove 时记下的原相对路径；没有记录（旧版回收站里的文件）才退到 notes/<年月>/
  const map = readTrashMap();
  const recorded = map[name];
  let rel = recorded;
  if (!rel) {
    const m = /^(\d{4}-\d{2})/.exec(name);
    const month = m ? m[1] : new Date().toISOString().slice(0, 7);
    rel = path.posix.join('notes', month, name.replace(/^[0-9a-f]{12}-/, ''));
  }

  // 二审 #1：还原前先按 **ID** 查冲突，不能只看文件名。
  // 库里已经有同 ID 的另一份时，光把文件名加成 -2 会造出「2 个文件、1 个索引」，
  // doctor exit 2。这里默认拒绝，回收站里的原件保持不动，交给人来决定；
  // 明确要两份并存才用 --new-id（给还原出来的那份换一个新 ID）。
  const trashFile = path.join(TRASH, name);
  const trashRec = noteRecord(trashFile);
  const clash = [...notesById().values()].filter(r => r.id === trashRec.id);
  if (clash.length && !has('new-id')) {
    console.log(`库里已有同 ID 的笔记，还原会造成重复 ID：`);
    for (const c of clash) console.log(`  [${c.id}] ${c.title}  ${c.path}`);
    die(`拒绝还原（回收站原件未动）：${name}\n` +
        `同 ID 已存在。确认要两份并存的话，用 restore ${name} --new-id 另存一个新 ID。`);
  }

  // 文件名层面仍不覆盖：原位已有别的文件时另存为 -2 后缀
  const dest = uniquePath(path.join(KB_ROOT, ...rel.split('/')));
  autoBackupOnceADay();
  ensureDir(path.dirname(dest));
  if (clash.length) {
    // --new-id：换掉正文里的 id 字段，让这份成为独立的一篇
    const newId = uniqueId(trashRec.id + ':' + name + ':' + Date.now());
    const doc = fs.readFileSync(trashFile, 'utf8').replace(/^id:\s*\S+\s*$/m, `id: ${newId}`);
    fs.writeFileSync(dest, doc, 'utf8');
    fs.rmSync(trashFile, { force: true });
    console.log(`注意: 已用 --new-id 另存为新 ID [${newId}]（原 ID ${trashRec.id} 已存在）`);
  } else {
    fs.renameSync(trashFile, dest);
  }
  delete map[name];
  writeTrashMap(map);
  reindex({ quiet: true });
  console.log(`已还原: ${path.relative(KB_ROOT, dest)}${recorded ? '' : '（无原路径记录，按年月归位）'}`);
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
//
// 二审 #4：旧版只有 add 调它，import/remove/restore 改了库却没备份。现在所有会改动
// notes/ 的入口（add、import、remove、restore）写盘前统一调用本函数。
// 二审 #3：旧版只打包 notes/，assets/ 整个漏掉，恢复后正文引用的附件就没了。
// 现在自动和手动备份共用 dataFiles()（notes + assets），两处不会再各写各的。
function autoBackupOnceADay() {
  ensureDir(BACKUPS);
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const hasToday = fs.readdirSync(BACKUPS).some(f => f.startsWith(`kb-${today}-`));
  if (hasToday) return null;
  const files = dataFiles();
  if (!files.length) return null;
  const out = path.join(BACKUPS, `kb-${stamp()}.tar.gz`);
  const r = tarGz(files, out, KB_ROOT);
  return { file: out, entries: r.entries };
}

// 判断 a 是否在 b 之内（同一路径关系，已 resolve）。两者相等也算「在里面」，
// 由调用方决定要不要单独拒绝「相等」这一种。
function isInside(a, b) {
  const rel = path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// dsh-004：path.resolve 只做字符串规范化，不解析 junction/symlink 的真实去向，
// 目录联接能绕过下面所有基于字符串的边界判断，把“上轮残留清理”打到源库 assets/ 上。
// realPath()：已存在部分用 realpathSync.native；未存在部分向上找最近的现存祖先
// realpath 后再拼回剩余段，保证与真实文件系统位置同一坐标系。
function realPath(p) {
  const abs = path.resolve(p);
  try { return fs.realpathSync.native(abs); } catch { /* 不存在，逐段向上 */ }
  const parent = path.dirname(abs);
  if (parent === abs) return abs;
  let base;
  try { base = fs.realpathSync.native(parent); }
  catch { base = realPath(parent); }
  return path.join(base, path.basename(abs));
}

// 逐级 lstat：返回路径里第一个 junction/symlink 组件；没有则返回 null。
// Windows 目录联接在 Node 的 lstat 里 isSymbolicLink() === true。
function firstLinkInPath(p) {
  const abs = path.resolve(p);
  const root = path.parse(abs).root;
  let cur = root;
  for (const part of abs.slice(root.length).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    let st;
    try { st = fs.lstatSync(cur); } catch { break; }  // 后面的组件还不存在，无需再查
    if (st.isSymbolicLink()) return cur;
  }
  return null;
}

// Codex 二审 #2（cb7e511 之后）：写入目标本身与父链必须能当普通文件写。
// 只查联接和真实位置还不够——OUT/assets 里若有一个与待写附件同名的普通目录，
// 预检会放行，删除阶段先把旧快照删了，copyFileSync 才在目录上报错，旧快照就毁了。
// 这里在首次改动前把「现有类型 + 父链」一次确认完；确认不了返回原因，由调用方整体拒绝。
function checkWritableFileShape(d, outDir) {
  let st = null;
  try { st = fs.statSync(d); } catch (e) {
    if (e.code !== 'ENOENT') return `无法 stat（${e.code}）`;
  }
  if (st && !st.isFile()) return '已存在且不是普通文件（同名目录/设备等），无法安全覆盖';
  // 父链：从 d 的父目录一路查到 outDir（含）。已存在的每一级必须是目录。
  let cur = path.dirname(path.resolve(d));
  const stop = path.resolve(outDir);
  while (isInside(cur, stop)) {
    let pst = null;
    try { pst = fs.statSync(cur); } catch (e) {
      if (e.code !== 'ENOENT') return `父路径 ${cur} 无法 stat（${e.code}）`;
    }
    if (pst && !pst.isDirectory()) return `父路径 ${cur} 不是目录`;
    if (cur === stop) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

// 二审 P1/P2（b432007）修：
//  - P1：export --out <KB_ROOT> 时，第二轮 --no-assets 会把源库 assets/ 里的原始附件
//    当成「上轮残留」物理删掉，是真实数据丢失。
//  - P2：path.join 规范化了目标路径，而边界判断用原始 outDir 字符串 startsWith，
//    .\export、C:/.../export、末尾带反斜杠这些写法全都判不中，日志说「已清理」其实没删。
// 这里统一：先把所有路径 resolve 成真实绝对路径，再做边界判断和删除，并逐项核对
// 待清理目标确实不指向活跃源文件。
function cmdExport() {
  const requested = opt('out');
  if (requested === true) die('--out 需要一个目录');
  // 二审 #2：旧版直接往 --out 里写并 walk(outDir) 打包，复用目录时会把上一轮的残留文件打进新包，
  // manifest 与实际归档不一致。现在一律先在本轮独立 staging 里生成，校验通过后再落到 --out。
  const outDir = path.resolve(requested || path.join(KB_ROOT, 'export', `kb-export-${stamp()}`));
  const kbRootAbs = path.resolve(KB_ROOT);
  const notesAbs = path.resolve(NOTES);
  const assetsAbs = path.resolve(ASSETS);
  const includeAssets = !has('no-assets');   // assets/ 默认纳入全量导出，可用 --no-assets 关掉

  // dsh-004：--out 路径本身（含现存祖先）不得含 junction/symlink。
  // 复现 A 就是 --out 直接指向 KB_ROOT 的目录联接——字符串看着独立，真实位置就是源库。
  const outLink = firstLinkInPath(outDir);
  if (outLink) {
    die(`拒绝导出：--out 路径含目录联接/符号链接（${outLink}），其真实去向可能指向源数据。`);
  }
  // 用真实文件系统位置比较，而不是纯字符串 resolve。
  const outReal = realPath(outDir);
  const kbRootReal = realPath(kbRootAbs);
  const notesReal = realPath(notesAbs);
  const assetsReal = realPath(assetsAbs);

  // P1：写任何东西之前先校验输出与源目录的关系。导出目录一旦落在库内数据目录上，
  // 后面「清理上轮残留」就会误删源文件，所以这些目标直接拒绝。
  if (outReal === kbRootReal) {
    die(`拒绝导出：--out 不能是知识库根目录本身（${outDir}）。\n` +
        `那会让导出文件混进源库，复用时还会误删 notes/、assets/ 里的原始数据。请给一个独立目录。`);
  }
  for (const [label, real] of [['notes', notesReal], ['assets', assetsReal]]) {
    if (outReal === real || isInside(outReal, real)) {
      die(`拒绝导出：--out 不能是库内的 ${label}/ 目录或其子目录（${outDir}）。\n` +
          `导出与源数据必须分开存放。请给一个独立目录。`);
    }
  }
  // 反向：--out 是库的上级目录（例如整个工作区），清理同样可能波及源库
  if (isInside(kbRootReal, outReal)) {
    die(`拒绝导出：--out（${outDir}）是知识库根目录的上级，清理残留可能波及源库。请给一个独立目录。`);
  }

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-export-'));
  let manifest, listed;
  try {
    const files = walk(NOTES);
    const records = files.map(f => { const r = noteRecord(f); return { id: r.id, path: r.path, title: r.title, tags: r.tags, created: r.created, updated: r.updated, source: r.source, body: r.body }; });
    // 1) Markdown 原件（保持目录结构）
    for (const f of files) {
      const dest = path.join(staging, 'notes', path.relative(NOTES, f));
      ensureDir(path.dirname(dest));
      fs.copyFileSync(f, dest);
    }
    // 2) 开放格式 JSONL（一行一篇，便于任何工具导入）
    fs.writeFileSync(path.join(staging, 'notes.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    // 3) 标签表
    const tagCount = new Map();
    for (const r of records) for (const t of r.tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
    fs.writeFileSync(path.join(staging, 'tags.tsv'), [...tagCount.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}\t${n}`).join('\n') + '\n', 'utf8');
    // 4) assets/（二进制附件，单独目录，不影响 notes 计数）
    const assetFiles = includeAssets ? walkAll(ASSETS) : [];
    if (assetFiles.length) copyTree(ASSETS, path.join(staging, 'assets'));
    // 5) manifest —— files 就是本轮实际要打包的清单，后面按它打包并核对
    listed = [
      ...files.map(f => path.posix.join('notes', path.relative(NOTES, f).replace(/\\/g, '/'))),
      ...assetFiles.map(f => path.posix.join('assets', path.relative(ASSETS, f).replace(/\\/g, '/'))),
      'notes.jsonl', 'manifest.json', 'tags.tsv',
    ];
    manifest = {
      exportedAt: nowIso(), root: KB_ROOT, format: 'kb-export/1',
      notes: records.length, assets: assetFiles.length, assetsIncluded: includeAssets,
      tags: Object.fromEntries(tagCount), files: listed,
    };
    fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    // 6) 单文件归档：只打本轮清单里的文件，绝不 walk 目录（否则复活残留文件/漏掉 tsv）
    const archive = tarGz(listed.map(rel => path.join(staging, ...rel.split('/'))), path.join(staging, 'kb-export.tar.gz'), staging);
    // 7) 核对：归档里实际有几条，必须和清单条数一致
    const entries = countTarEntries(archive.file);
    if (entries !== listed.length) {
      die(`归档条目 ${entries} 与清单 ${listed.length} 不一致，导出中止`);
    }
    fs.mkdirSync(outDir, { recursive: true });
    // 8) 目录交付也要是一致快照（二审 #2：tar.gz 修好了，但复用同一 --out 时
    //    OUT/notes、OUT/assets 里上一轮的旧文件还留着，和 manifest 对不上）。
    //    做法：只删「上一轮 manifest 清单里列过、本轮不再产出」的文件——绝不递归
    //    删除任意 --out 里的东西（那目录可能是用户自己的，里面还有别的东西）。
    //    P2 修：一律用 resolve 后的绝对路径比较与删除，并逐项核对目标不是活跃源文件。
    const prevManifestPath = path.join(outDir, 'manifest.json');
    let stale = [];
    if (fs.existsSync(prevManifestPath)) {
      let prev = null;
      try { prev = JSON.parse(fs.readFileSync(prevManifestPath, 'utf8')); } catch { /* 坏的当没有 */ }
      if (prev && Array.isArray(prev.files)) {
        const keep = new Set([...listed, 'kb-export.tar.gz']);
        stale = prev.files.filter(rel => !keep.has(rel));
      }
    }
    const active = new Set([...files, ...walkAll(ASSETS)].map(f => realPath(f)));
    // Codex 二审 #1（dsh-004 续修）：写删前预检**全部**清理项与写入目标，任一不安全
    // 或无法确认就整体非零退出——绝不能「跳过一项、删掉别人、退出 0 还发布新清单」。
    // 预检阶段只读不写；只有全部通过才进入下面的删除/写入阶段。
    const cleanPlan = [];   // { rel, p, action: 'delete' | 'absent' }
    const unsafe = [];
    for (const rel of stale) {
      const p = path.resolve(outDir, ...rel.split('/'));
      // 三重保险：① 在 outDir 之内 ② 不落进源库的 notes/ 或 assets/ ③ 不是任何活跃源文件
      // 注意：outDir 本身可以在 KB_ROOT 里（默认导出目录就在 KB_ROOT/export/），
      // 所以这里只对 notes/、assets/ 这两个数据目录做排除，不能对 KB_ROOT 一刀切。
      if (!isInside(p, outDir) || p === outDir) { unsafe.push(`${rel}（不在导出目录内，无法确认安全）`); continue; }
      // dsh-004：待删目标本身（含其父链）不得含 junction/symlink——复现 B 就是
      // OUT/assets 是指向 KB_ROOT/assets 的联接，字符串判断全过、真实删的是源附件。
      if (firstLinkInPath(p)) { unsafe.push(`${rel}（路径含目录联接/符号链接）`); continue; }
      // 用真实文件系统位置做边界判断，绕不过联接。
      const pReal = realPath(p);
      if (isInside(pReal, notesReal) || isInside(pReal, assetsReal)) {
        unsafe.push(`${rel}（真实位置指向知识库数据目录）`); continue;
      }
      if (active.has(pReal)) { unsafe.push(`${rel}（是活跃源文件）`); continue; }
      // 目标不是普通文件（目录、设备、无法 stat）一律视为无法确认，拒绝。
      let st = null;
      try { st = fs.statSync(p); } catch (e) { if (e.code !== 'ENOENT') { unsafe.push(`${rel}（无法 stat：${e.code}）`); continue; } }
      if (st && !st.isFile()) { unsafe.push(`${rel}（目标不是普通文件）`); continue; }
      cleanPlan.push({ rel, p, action: st ? 'delete' : 'absent' });
    }
    // 写入目标预检：OUT/assets 是联接时 copyFileSync 会把导出文件写进源库 assets/。
    const writePlan = [];   // { rel, s, d }
    for (const rel of [...listed, 'kb-export.tar.gz']) {
      const s = path.join(staging, ...rel.split('/'));
      const d = path.join(outDir, ...rel.split('/'));
      const outLink = firstLinkInPath(d);
      if (outLink) { unsafe.push(`写入目标 ${rel} 含目录联接/符号链接（${outLink}）`); continue; }
      const dReal = realPath(d);
      if (isInside(dReal, notesReal) || isInside(dReal, assetsReal)) {
        unsafe.push(`写入目标 ${rel} 真实位置落进知识库数据目录`); continue;
      }
      // Codex 二审 #2：目标现有类型与父链也要在首次改动前确认；同名目录会让
      // 「先删旧快照、后复制」的写入在复制时失败，旧快照无法回滚。
      const shape = checkWritableFileShape(d, outDir);
      if (shape) { unsafe.push(`写入目标 ${rel} ${shape}`); continue; }
      writePlan.push({ rel, s, d });
    }
    // 任一清理/写入目标不安全或无法确认：整体拒绝，零改动、非零退出。
    if (unsafe.length) {
      die(`拒绝导出：写删前预检发现 ${unsafe.length} 个不安全/无法确认的目标，未改动导出目录：\n  ` + unsafe.join('\n  '));
    }

    // ---- 预检全部通过，才开始真正改动 ----
    const removed = [];
    for (const { rel, p, action } of cleanPlan) {
      if (action === 'absent') continue;   // 本来就没有，不算删了
      fs.rmSync(p, { force: true });
      removed.push(rel);
    }
    // 清掉因此变空的目录（同样只限 outDir 之内，且不删 outDir 本身）
    for (const rel of removed) {
      let d = path.dirname(path.resolve(outDir, ...rel.split('/')));
      while (isInside(d, outDir) && d !== outDir && fs.existsSync(d) && fs.readdirSync(d).length === 0) {
        fs.rmdirSync(d);
        d = path.dirname(d);
      }
    }
    for (const { s, d } of writePlan) {
      ensureDir(path.dirname(d));
      fs.copyFileSync(s, d);
    }
    // 预检全部通过、无任何跳过；报告实际清理数量
    const cleanMsg = removed.length ? `\n清理上轮残留 ${removed.length} 个: ${removed.join(', ')}` : '';
    console.log(`已全量导出 ${records.length} 篇${assetFiles.length ? ` + ${assetFiles.length} 个附件` : '（不含附件）'} -> ${outDir}\n归档: ${path.join(outDir, 'kb-export.tar.gz')} (${fs.statSync(path.join(outDir, 'kb-export.tar.gz')).size} 字节，${entries} 条)${cleanMsg}`);
    if (has('json')) console.log(JSON.stringify(manifest, null, 2));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

// 数 tar 里真正的文件条目（跳过 PAX 扩展头和目录），用来核对打包结果
function countTarEntries(file) {
  const raw = zlib.gunzipSync(fs.readFileSync(file));
  let n = 0, off = 0;
  while (off + 512 <= raw.length) {
    const header = raw.subarray(off, off + 512);
    if (header.every(b => b === 0)) break;              // 结束标记
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(header[156]) || '0';
    if (type === '0') n++;
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return n;
}

function cmdBackup() {
  const keep = Number(opt('keep', 14));
  ensureDir(BACKUPS);
  const files = dataFiles();   // notes + assets，和自动备份同一份清单
  if (!files.length) return console.log('没有可备份的笔记');
  const out = path.join(BACKUPS, `kb-${stamp()}.tar.gz`);
  const r = tarGz(files, out, KB_ROOT);
  const all = fs.readdirSync(BACKUPS).filter(f => /^kb-\d{8}-\d{6}\.tar\.gz$/.test(f)).sort();
  const drop = all.slice(0, Math.max(0, all.length - keep));
  for (const f of drop) fs.rmSync(path.join(BACKUPS, f));
  const nNotes = walk(NOTES).length, nAssets = files.length - nNotes;
  console.log(`已备份 ${nNotes} 篇${nAssets ? ` + ${nAssets} 个附件` : ''}（共 ${r.entries} 个文件）-> ${out} (${r.bytes} 字节)${drop.length ? `，清理旧备份 ${drop.length} 个` : ''}`);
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
  const existing = notesById();          // 已入库的 id，用于查重（二审 #1：重复收编不许覆盖）
  let ok = 0, skipped = 0, dup = 0;
  const problems = [];
  if (!dry && files.length) autoBackupOnceADay();   // 二审 #4：import 也要触发每日备份
  for (const f of files) {
    const raw = fs.readFileSync(f, 'utf8');
    if (raw.length > 2_000_000) { skipped++; problems.push(`${path.basename(f)}: 超过 2MB，跳过`); continue; }
    const { meta, body } = parseFrontmatter(raw);
    if (!body.trim()) { skipped++; continue; }
    const id = crypto.createHash('sha1').update(f + raw).digest('hex').slice(0, 12);
    const prev = existing.get(id);
    if (prev) { dup++; problems.push(`${path.basename(f)}: 同来源已在库里（[${id}] ${prev.path}），跳过不覆盖`); continue; }
    // 渲染成最终文档后整份检查：title/tags/source/body 全落盘字段都扫（二审 #3）
    const doc = renderFrontmatter({
      id, title: meta.title || path.basename(f, path.extname(f)),
      tags: normTags([...(Array.isArray(meta.tags) ? meta.tags : String(meta.tags || '').split(/[,，]/)), ...tags]),
      created: meta.created || fs.statSync(f).birthtime.toISOString(),
      updated: nowIso(), source: meta.source || f,
    }) + body.trim() + '\n';
    const hits = scanSecrets(doc);
    if (hits.length) {
      if (!has('force')) { skipped++; problems.push(`${path.basename(f)}: 含${hits.join('、')}，未导入`); continue; }
      console.error(`警告: ${path.basename(f)} 已用 --force 跳过敏感检查（${hits.join('、')}）`);
    }
    if (dry) { ok++; continue; }
    const dest = uniquePath(path.join(NOTES, 'imported', `${slugify(path.basename(f, path.extname(f)))}-${id}.md`));
    ensureDir(path.dirname(dest));
    fs.writeFileSync(dest, doc, 'utf8');
    existing.set(id, { id, path: path.relative(KB_ROOT, dest).replace(/\\/g, '/') });
    ok++;
  }
  if (!dry) reindex({ quiet: true });
  console.log(`${dry ? '[试运行] ' : ''}导入 ${ok} 个，跳过 ${skipped} 个${dup ? `，已存在 ${dup} 个` : ''}${dry ? '（未写盘）' : ''}`);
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
  process.exitCode = 0;
} else {
  try {
    if (!commands[cmd]) die(`未知命令: ${cmd}（可用: ${Object.keys(commands).join(', ')}）`);
    commands[cmd]();
  } catch (e) {
    // Codex 二审 #2：这里只设退出码，绝不 process.exit——异常展开时 cmdExport 的
    // finally 已先把 staging 临时目录删干净，进程正常退出，退出码由 exitCode 决定。
    console.error('错误: ' + e.message);
    process.exitCode = 1;
  }
}
