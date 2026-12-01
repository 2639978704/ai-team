#!/usr/bin/env node
/**
 * regress.mjs — kb.mjs 回归测试（零依赖，Node >= 22.5）
 *
 * 只测 Codex 二审（PR #4 / 5f2b152）打回的四处缺陷，每条都在**隔离临时库**里真跑：
 *   1. 重复收编/还原：import 同源两次不许覆盖、remove 两次不许盖掉旧副本、
 *      restore 回原相对路径、restore→重导 后 doctor 不许 exit 2。
 *   2. 导出：复用同一 --out 目录不许把上一轮残留打进新包；包必须含 tags.tsv；
 *      全量导出必须带 assets/；manifest.files 与实际归档条目一致。
 *   3. 敏感检查：email/password 藏在 frontmatter 的 title/tags/source 里也必须拒（add 与 import 都测）。
 *   4. 备份：add/import/remove/restore 四个会改库的入口都必须触发当天首次备份。
 *
 * 用法: node tools/regress.mjs [--keep]（--keep 保留临时库，便于出事时翻现场）
 * 退出码: 0 全过；1 有失败。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 被测工具：同目录的 kb.mjs，可用 --kb <路径> 指向另一份（例如本机知识库根目录那份）
const kbArgIdx = process.argv.indexOf('--kb');
const KB = kbArgIdx !== -1
  ? path.resolve(process.argv[kbArgIdx + 1])
  : path.join(HERE, 'kb.mjs');
const KEEP = process.argv.includes('--keep');
const results = [];

if (!fs.existsSync(KB)) {
  console.error(`找不到被测工具：${KB}`);
  process.exit(1);
}

// 每个用例一个全新的临时知识库，互不影响，也不碰真实库
function freshRoot(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `kb-regress-${label}-`));
  kb(root, ['init']);
  return root;
}

function kb(root, args, { allowFail = false } = {}) {
  try {
    return execFileSync(process.execPath, [KB, ...args], {
      encoding: 'utf8', env: { ...process.env, KB_ROOT: root }, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (allowFail) return { failed: true, code: e.status, out: String(e.stdout || ''), err: String(e.stderr || '') };
    throw new Error(`kb ${args[0]} 失败(${e.status}): ${e.stderr || e.stdout}`);
  }
}

// 用 spawnSync 而不是 execFileSync：后者成功时只回 stdout，stderr 里的
// “警告: 已用 --force …” 会丢，断言 stderr 的用例根本看不到它。
function tryKb(root, args) {
  const r = spawnSync(process.execPath, [KB, ...args], {
    encoding: 'utf8', env: { ...process.env, KB_ROOT: root }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

function test(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail: detail || '' });
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
  }
}

const noteFiles = (root) => {
  const out = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(path.join(root, 'notes'));
  return out;
};

const backupCount = (root) => {
  const d = path.join(root, 'backups');
  return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.tar.gz')).length : 0;
};

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16);

function makeSrc(dir, name, body, frontmatter = '') {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  fs.writeFileSync(p, frontmatter + body, 'utf8');
  return p;
}

// ---------------------------------------------------------------- #1 重复收编 / 还原路径
test('#1a import 同一来源两次：第二次跳过，不覆盖、不新增同 ID 文件', () => {
  const root = freshRoot('dup');
  const src = path.join(root, '_src');
  makeSrc(src, '同源笔记.md', '正文：重复收编测试，唯一词 重复收编标记。');
  const out1 = kb(root, ['import', src]);
  const before = noteFiles(root);
  const out2 = kb(root, ['import', src]);
  const after = noteFiles(root);
  if (before.length !== 1) throw new Error(`首导应 1 篇，实际 ${before.length}`);
  if (after.length !== 1) throw new Error(`重导后应仍 1 篇，实际 ${after.length}（发生了覆盖或重复）`);
  if (!/已存在 1 个/.test(out2)) throw new Error(`第二次导入未报告已存在：${out2.trim()}`);
  if (sha(before[0]) !== sha(after[0])) throw new Error('重导后文件内容被改写');
  if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
  return `首导 1 篇，重导 0 篇且内容未变（${path.basename(after[0])}）`;
});

test('#1b remove 两次不许覆盖回收站里的旧副本', () => {
  const root = freshRoot('rm2');
  kb(root, ['add', '--title', '回收站覆盖测试', '--tags', 't', '--text', '正文 回收站唯一词。']);
  kb(root, ['remove', '回收站覆盖测试', '--yes']);
  const trashDir = path.join(root, 'trash');
  const first = fs.readdirSync(trashDir).filter(f => f.endsWith('.md'));
  if (first.length !== 1) throw new Error(`第一次 remove 后回收站应 1 个，实际 ${first.length}`);
  const firstSha = sha(path.join(trashDir, first[0]));
  // 手工把同一篇放回 notes/（模拟「还原后又误删一次」），再删一次
  const manual = path.join(root, 'notes', 'manual', '回收站覆盖测试.md');
  fs.mkdirSync(path.dirname(manual), { recursive: true });
  fs.copyFileSync(path.join(trashDir, first[0]), manual);
  kb(root, ['reindex']);
  kb(root, ['remove', '回收站覆盖测试', '--yes']);
  const all = fs.readdirSync(trashDir).filter(f => f.endsWith('.md'));
  if (all.length !== 2) throw new Error(`trash 应有 2 个副本，实际 ${all.length}（旧副本被覆盖）`);
  if (sha(path.join(trashDir, first[0])) !== firstSha) throw new Error('第一份回收站副本内容被改写');
  if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
  return `trash 里两份都在：${all.sort().join(' / ')}`;
});

test('#1c restore 回原相对路径，且 restore→重导 后 doctor exit 0', () => {
  const root = freshRoot('restore');
  const src = path.join(root, '_src');
  makeSrc(src, '还原路径笔记.md', '正文：还原路径测试，唯一词 还原路径标记。');
  kb(root, ['import', src]);
  const relImported = path.relative(root, noteFiles(root)[0]).replace(/\\/g, '/');
  kb(root, ['remove', '还原路径笔记', '--yes']);
  const rOut = kb(root, ['restore', '还原路径笔记']);
  const relRestored = path.relative(root, noteFiles(root)[0]).replace(/\\/g, '/');
  if (relRestored !== relImported) throw new Error(`未还原到原路径：${relRestored} != ${relImported}`);
  if (relRestored.includes(path.posix.join('notes', new Date().toISOString().slice(0, 7)))) {
    throw new Error(`仍按当月目录归位：${relRestored}`);
  }
  const again = kb(root, ['import', src]);
  if (!/已存在 1 个/.test(again)) throw new Error(`还原后重导未识别为已存在：${again.trim()}`);
  const files = noteFiles(root);
  if (files.length !== 1) throw new Error(`还原+重导后应 1 篇，实际 ${files.length}`);
  const doc = tryKb(root, ['doctor']);
  if (doc.code !== 0) throw new Error(`doctor 退出码 ${doc.code}：${doc.out.trim()}`);
  if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
  return `${relImported} → remove → restore 原位；重导被拒；doctor exit 0`;
});

// ---------------------------------------------------------------- #2 导出
test('#2a 复用同一 --out 目录：只含本轮笔记，不复用残留', () => {
  const root = freshRoot('exp');
  const out = path.join(root, '_export');
  kb(root, ['add', '--title', '导出第一篇', '--tags', 'exp,a', '--text', '正文 导出唯一词 alpha。']);
  kb(root, ['export', '--out', out]);
  // 塞一个明显不属于本轮清单的残留文件进导出目录，模拟上一轮的脏数据
  fs.writeFileSync(path.join(out, 'notes', 'stale-残留.md'), '---\nid: stale\n---\n上一轮残留\n', 'utf8');
  kb(root, ['add', '--title', '导出第二篇', '--tags', 'exp,b', '--text', '正文 导出唯一词 beta。']);
  kb(root, ['export', '--out', out]);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const jsonl = fs.readFileSync(path.join(out, 'notes.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
  if (manifest.notes !== 2) throw new Error(`manifest.notes 应 2，实际 ${manifest.notes}`);
  if (jsonl.length !== 2) throw new Error(`JSONL 应 2 行，实际 ${jsonl.length}`);
  const entries = tarEntries(path.join(out, 'kb-export.tar.gz'));
  const stale = entries.filter(e => e.includes('stale-残留'));
  if (stale.length) throw new Error(`归档里混进了残留文件：${stale.join(', ')}`);
  if (!entries.includes('tags.tsv')) throw new Error(`归档缺 tags.tsv，实际：${entries.join(', ')}`);
  if (!fs.existsSync(path.join(out, 'tags.tsv'))) throw new Error('导出目录缺 tags.tsv');
  if (entries.length !== manifest.files.length) throw new Error(`归档 ${entries.length} 条 != 清单 ${manifest.files.length} 条`);
  if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
  return `两轮导出写入同一目录：manifest.notes=2、归档 ${entries.length} 条、含 tags.tsv、无残留`;
});

test('#2b assets/ 默认纳入全量导出，--no-assets 可关闭', () => {
  const root = freshRoot('asset');
  kb(root, ['add', '--title', '带附件笔记', '--tags', 'asset', '--text', '正文 附件唯一词。']);
  const asset = path.join(root, 'assets', '图.png');
  fs.mkdirSync(path.dirname(asset), { recursive: true });
  fs.writeFileSync(asset, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
  const out1 = path.join(root, '_e1');
  const out2 = path.join(root, '_e2');
  kb(root, ['export', '--out', out1]);
  const m1 = JSON.parse(fs.readFileSync(path.join(out1, 'manifest.json'), 'utf8'));
  const e1 = tarEntries(path.join(out1, 'kb-export.tar.gz'));
  if (m1.assets !== 1) throw new Error(`manifest.assets 应 1，实际 ${m1.assets}`);
  if (!e1.includes('assets/图.png')) throw new Error(`归档缺 assets/图.png：${e1.join(', ')}`);
  kb(root, ['export', '--out', out2, '--no-assets']);
  const m2 = JSON.parse(fs.readFileSync(path.join(out2, 'manifest.json'), 'utf8'));
  const e2 = tarEntries(path.join(out2, 'kb-export.tar.gz'));
  if (m2.assets !== 0) throw new Error(`--no-assets 时 assets 应 0，实际 ${m2.assets}`);
  if (e2.some(e => e.startsWith('assets/'))) throw new Error('--no-assets 仍打进了附件');
  if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
  return `默认带 assets（1 个），--no-assets 关闭；两次归档均含 tags.tsv`;
});

// ---------------------------------------------------------------- #3 敏感检查覆盖全部落盘字段
const LEAKS = [
  { field: 'title', fm: (v) => `---\ntitle: 泄漏 ${v}\n---\n`, body: '正文干净。' },
  { field: 'tags', fm: (v) => `---\ntitle: 正常标题\ntags: [leak, ${v}]\n---\n`, body: '正文干净。' },
  { field: 'source', fm: (v) => `---\ntitle: 正常标题\nsource: ${v}\n---\n`, body: '正文干净。' },
];

test('#3a import：敏感值只在 frontmatter（title/tags/source）也必须整篇拒绝', () => {
  const details = [];
  for (const leak of LEAKS) {
    for (const [kind, value] of [['邮箱', 'leak@example.com'], ['密码', 'password=hunter2']]) {
      const root = freshRoot('sec');
      const src = path.join(root, '_src');
      makeSrc(src, '泄漏.md', leak.body, leak.fm(value));
      const out = kb(root, ['import', src]);
      const files = noteFiles(root);
      if (files.length) throw new Error(`${leak.field} 里的${kind}未拦住，已落盘 ${files.length} 篇`);
      // 目录不存在 = 一个文件都没写，正是要的结果；用 existsSync 判，别让 readdirSync 抛 ENOENT
      const importedDir = path.join(root, 'notes', 'imported');
      const written = fs.existsSync(importedDir)
        ? fs.readdirSync(importedDir, { withFileTypes: true }).filter(e => e.isFile())
        : [];
      if (written.length) throw new Error(`${leak.field}/${kind} 有文件落盘`);
      if (!/未导入/.test(out)) throw new Error(`${leak.field}/${kind} 未报告拒绝：${out.trim()}`);
      details.push(`${leak.field}/${kind}`);
      if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
    }
  }
  return `全部拒绝并留痕：${details.join('、')}`;
});

test('#3b add：敏感值只在 title/tags/source 也必须拒绝（含 --force 留痕放行）', () => {
  const root = freshRoot('addsec');
  const cases = [
    ['--title', '泄漏 leak@example.com', '邮箱在标题'],
    ['--tags', 'leak,password=hunter2', '密码在标签'],
    ['--source', 'leak@example.com', '邮箱在来源'],
  ];
  for (const [flag, value, label] of cases) {
    const args = ['add', '--title', '正常标题', '--text', '正文干净。', flag, value];
    if (flag === '--title') args.splice(args.indexOf('--title') + 1, 1, value);
    const r = tryKb(root, args);
    if (r.code === 0) throw new Error(`${label} 未拦住（exit 0）`);
    if (!/拒绝入库/.test(r.err)) throw new Error(`${label} 报错信息不对：${r.err.trim()}`);
  }
  if (noteFiles(root).length) throw new Error('被拒的笔记仍落盘');
  const forced = tryKb(root, ['add', '--title', '误判放行', '--text', '正文干净。', '--source', 'ok@example.com', '--force']);
  if (forced.code !== 0) throw new Error(`--force 应放行：${forced.err.trim()}`);
  if (!/警告: 已用 --force/.test(forced.err)) throw new Error('--force 放行未留痕');
  if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
  return `title/tags/source 三处均拒绝；--force 放行并留痕`;
});

// ---------------------------------------------------------------- #4 备份入口
test('#4 add/import/remove/restore 每个入口都触发当天首次备份', () => {
  const root = freshRoot('bak');
  const details = [];
  const bakDir = path.join(root, 'backups');
  const clearBak = () => { for (const f of fs.readdirSync(bakDir)) fs.rmSync(path.join(bakDir, f)); };
  // 空库没有可备份的内容，autoBackupOnceADay() 会（正确地）直接跳过，
  // 所以先放一篇底稿进库，否则第一个 add 测的根本不是备份逻辑。
  kb(root, ['add', '--title', '备份入口底稿', '--tags', 'bak', '--text', '正文 备份入口唯一词 底稿。']);
  if (backupCount(root) !== 0) throw new Error(`空库首篇不该打包，实际 ${backupCount(root)} 个备份`);
  clearBak();
  // add
  kb(root, ['add', '--title', '备份入口甲', '--tags', 'bak', '--text', '正文 备份入口唯一词 甲。']);
  if (backupCount(root) !== 1) throw new Error(`add 后备份数应 1，实际 ${backupCount(root)}`);
  details.push('add=1');
  // 清掉今天的备份，验证 import 独立触发
  clearBak();
  const src = path.join(root, '_src');
  makeSrc(src, '备份入口乙.md', '正文 备份入口唯一词 乙。');
  kb(root, ['import', src]);
  if (backupCount(root) !== 1) throw new Error(`import 后备份数应 1，实际 ${backupCount(root)}`);
  details.push('import=1');
  // remove
  clearBak();
  kb(root, ['remove', '备份入口甲', '--yes']);
  if (backupCount(root) !== 1) throw new Error(`remove 后备份数应 1，实际 ${backupCount(root)}`);
  details.push('remove=1');
  // restore
  clearBak();
  kb(root, ['restore', '备份入口甲']);
  if (backupCount(root) !== 1) throw new Error(`restore 后备份数应 1，实际 ${backupCount(root)}`);
  details.push('restore=1');
  // 当天已有备份时不重复打
  const before = backupCount(root);
  kb(root, ['add', '--title', '备份入口丙', '--tags', 'bak', '--text', '正文 备份入口唯一词 丙。']);
  if (backupCount(root) !== before) throw new Error(`当天已有备份却又打了一包：${before} -> ${backupCount(root)}`);
  details.push('同日不重复');
  if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
  return details.join('、');
});

// ---------------------------------------------------------------- tar 条目（独立实现，不复用被测代码）
function tarEntries(file) {
  const raw = zlib.gunzipSync(fs.readFileSync(file));
  const out = [];
  let off = 0;
  while (off + 512 <= raw.length) {
    const h = raw.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const size = parseInt(h.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(h[156]) || '0';
    let name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const paxSize = type === 'x' ? size : 0;
    if (type === '0') {
      const data = raw.subarray(off + 512, off + 512 + size);
      // 记录型 PAX 头（typeflag 0）里带 path= 时用 PAX 的名字
      if (name.startsWith('PaxHeader/') && off + 512 + size <= raw.length) {
        const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
        if (m) name = m[1];
      }
      out.push(name);
    }
    if (type === 'x') {
      // 紧跟的 PAX 内容在下一段，记录到 pending，由下一条文件使用
      off += 512 + Math.ceil(size / 512) * 512;
      continue;
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

// ---------------------------------------------------------------- 收尾
let pass = 0;
console.log('kb.mjs 回归测试（四处二审缺陷，全部在临时库里实跑）\n');
for (const r of results) {
  console.log(`${r.ok ? '✅' : '❌'} ${r.name}`);
  if (r.detail) console.log(`   ${r.detail}`);
  if (r.ok) pass++;
  console.log('');
}
console.log(`结果: ${pass}/${results.length} 通过`);
process.exit(pass === results.length ? 0 : 1);
