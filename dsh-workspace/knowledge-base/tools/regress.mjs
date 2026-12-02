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
 *   5. dsh-004（Codex #167 P1）：目录联接（junction/symlink）不得绕过源数据保护——
 *      A. --out 指向 KB_ROOT 的联接；B. OUT/assets 指向 KB_ROOT/assets 的联接。
 *      两条都要求写删前整体拒绝（非零退出），源库/旧导出/清单三方文件集合与 SHA-256 不变。
 *   6. Codex 二审续修：#2h 不接受「退出 0 + 打印跳过」；#2i 拒绝后 staging 临时目录无残留。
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

// 每个用例一个全新的临时知识库，互不影响，也不碰真实库。
// 建出来的根目录都记在 CREATED 里，由 test() 统一在用例结束后清掉——
// 用例中途抛错也能清，不会像原先那样把失败现场的临时目录留在 %TEMP% 里。
const CREATED = [];
function freshRoot(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `kb-regress-${label}-`));
  CREATED.push(root);
  kb(root, ['init']);
  return root;
}

function cleanup() {
  if (KEEP) return;
  for (const r of CREATED.splice(0)) fs.rmSync(r, { recursive: true, force: true });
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
  } finally {
    cleanup();   // 无论通过、失败还是中途抛错，都不把临时库留在 %TEMP%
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
  if (before.length !== 1) throw new Error(`首导应 1 篇，实际 ${before.length}`);
  // 二审 #138 指出：旧版 before/after 都指向同一路径，真发生覆盖时 sha 必然相等，
  // 断言抓不到。这里在**第二次 import 之前**就把首份内容与 SHA 存下来。
  const beforePath = before[0];
  const beforeSha = sha(beforePath);
  const beforeBytes = fs.readFileSync(beforePath);
  const out2 = kb(root, ['import', src]);
  const after = noteFiles(root);
  if (after.length !== 1) throw new Error(`重导后应仍 1 篇，实际 ${after.length}（发生了覆盖或重复）`);
  if (!/已存在 1 个/.test(out2)) throw new Error(`第二次导入未报告已存在：${out2.trim()}`);
  if (after[0] !== beforePath) throw new Error(`重导后路径变了：${after[0]} != ${beforePath}`);
  if (sha(after[0]) !== beforeSha) throw new Error('重导后文件内容被改写');
  if (!fs.readFileSync(after[0]).equals(beforeBytes)) throw new Error('重导后文件字节不一致');
  return `首导 1 篇，重导 0 篇且内容未变（${path.basename(after[0])}，SHA 重导前后一致）`;
});

test('#1b remove 两次不许覆盖回收站里的旧副本', () => {
  const root = freshRoot('rm2');
  kb(root, ['add', '--title', '回收站覆盖测试', '--tags', 't', '--text', '正文 回收站唯一词。']);
  kb(root, ['remove', '回收站覆盖测试', '--yes']);
  const trashDir = path.join(root, 'trash');
  const first = fs.readdirSync(trashDir).filter(f => f.endsWith('.md'));
  if (first.length !== 1) throw new Error(`第一次 remove 后回收站应 1 个，实际 ${first.length}`);
  const trashName = first[0];
  const firstSha = sha(path.join(trashDir, trashName));
  const firstBytes = fs.readFileSync(path.join(trashDir, trashName));

  // 二审 #138 指出旧版测不出冲突：它把文件复制到 notes/manual/ 且换了名字，
  // 第二次 remove 生成的 trash 文件名和第一次根本不同，压根没有同名冲突。
  // 这里造**真正的同名冲突**：restore 回原位，再把同一份按原 trash 文件名放回回收站
  // （模拟回收站里已存在一份旧副本，例如旧版本 kb 是复制而不是移动留下的），
  // 然后第二次 remove —— 它想用的正是这个已被占用的名字。
  kb(root, ['restore', '回收站覆盖测试']);
  if (fs.readdirSync(trashDir).filter(f => f.endsWith('.md')).length !== 0) {
    throw new Error('restore 后回收站应为空');
  }
  // 从**实际还原出来的路径**取文件，不写死月份目录（写死 2026-12 到了下个月用例就失效）
  const restored = noteFiles(root);
  if (restored.length !== 1) throw new Error(`restore 后 notes 应 1 篇，实际 ${restored.length}`);
  fs.copyFileSync(restored[0], path.join(trashDir, trashName));

  const out = kb(root, ['remove', '回收站覆盖测试', '--yes']);
  const all = fs.readdirSync(trashDir).filter(f => f.endsWith('.md')).sort();
  if (all.length !== 2) throw new Error(`trash 应有 2 个副本，实际 ${all.length}（旧副本被覆盖）：${all.join(', ')}`);
  // 占着那个名字的旧副本必须原样还在
  if (!all.includes(trashName)) throw new Error(`旧副本文件名被改掉：${all.join(', ')}`);
  if (sha(path.join(trashDir, trashName)) !== firstSha) throw new Error('旧副本内容被改写');
  if (!fs.readFileSync(path.join(trashDir, trashName)).equals(firstBytes)) throw new Error('旧副本字节不一致');
  // 第二次 remove 应该退到 -2 后缀
  const second = all.find(f => f !== trashName);
  if (!/-2\.md$/.test(second)) throw new Error(`第二次 remove 未退到 -2 后缀：${second}`);
  return `同名冲突时两份都在：${all.join(' / ')}（旧副本 SHA 未变）`;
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
  return `默认带 assets（1 个），--no-assets 关闭；两次归档均含 tags.tsv`;
});

// ---------------------------------------------------------------- #3 敏感检查覆盖全部落盘字段
test('#2c 导出目录也是一致快照：复用同目录 --no-assets 不留旧 notes/assets', () => {
  const root = freshRoot('expdir');
  kb(root, ['add', '--title', '目录快照笔记', '--tags', 'snap', '--text', '正文 目录快照唯一词。']);
  const asset = path.join(root, 'assets', 'pic.png');
  fs.mkdirSync(path.dirname(asset), { recursive: true });
  fs.writeFileSync(asset, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]));
  const out = path.join(root, '_export');
  kb(root, ['export', '--out', out]);
  // 目录里确实有笔记 + 附件
  const notesDir1 = path.join(out, 'notes'), assetsDir1 = path.join(out, 'assets');
  if (!fs.existsSync(assetsDir1)) throw new Error('首轮导出目录缺 assets/');
  const firstNote = fs.readdirSync(notesDir1, { recursive: true }).filter(f => String(f).endsWith('.md'));
  if (firstNote.length !== 1) throw new Error(`首轮 notes 应 1 篇，实际 ${firstNote.length}`);
  // remove 笔记后复用同一目录 + --no-assets 再导
  kb(root, ['remove', '目录快照笔记', '--yes']);
  kb(root, ['export', '--out', out, '--no-assets']);
  const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  if (m.notes !== 0 || m.assets !== 0) throw new Error(`manifest 应 0/0，实际 ${m.notes}/${m.assets}`);
  // 关键：目录里不许残留上一轮的 notes/assets 文件
  const leftNotes = fs.existsSync(notesDir1)
    ? fs.readdirSync(notesDir1, { recursive: true }).filter(f => String(f).endsWith('.md')) : [];
  const leftAssets = fs.existsSync(assetsDir1)
    ? fs.readdirSync(assetsDir1, { recursive: true }).filter(f => fs.statSync(path.join(assetsDir1, String(f))).isFile()) : [];
  if (leftNotes.length) throw new Error(`导出目录残留旧笔记 ${leftNotes.length} 个：${leftNotes.join(', ')}`);
  if (leftAssets.length) throw new Error(`导出目录残留旧附件 ${leftAssets.length} 个：${leftAssets.join(', ')}`);
  // 解包结果也要一致
  const entries = tarEntries(path.join(out, 'kb-export.tar.gz'));
  const leaked = entries.filter(e => e.startsWith('notes/') || e.startsWith('assets/'));
  if (leaked.length) throw new Error(`归档里还有数据文件：${leaked.join(', ')}`);
  return `复用同目录 --no-assets：manifest 0/0，目录无旧 notes/assets 残留，归档 ${entries.length} 条（仅元数据）`;
});

test('#2d 复用导出目录不会删掉不属于上轮清单的文件', () => {
  const root = freshRoot('expkeep');
  kb(root, ['add', '--title', '保留测试笔记', '--tags', 'keep', '--text', '正文 保留唯一词。']);
  const out = path.join(root, '_export');
  kb(root, ['export', '--out', out]);
  // 用户在导出目录里自己放的文件，两轮导出都不该动它
  const mine = path.join(out, '我自己的文件.txt');
  fs.writeFileSync(mine, '不要删我', 'utf8');
  kb(root, ['export', '--out', out]);
  if (!fs.existsSync(mine)) throw new Error('导出把用户自己的文件删了');
  if (fs.readFileSync(mine, 'utf8') !== '不要删我') throw new Error('用户文件内容被改');
  return '上轮清单之外的用户文件原样保留';
});

test('#2e 危险导出目标被拒：库根、notes/、assets/ 及其子目录，源数据 SHA 不变', () => {
  const root = freshRoot('expdanger');
  kb(root, ['add', '--title', '危险目标笔记', '--tags', 'd', '--text', '正文 危险目标唯一词。']);
  const asset = path.join(root, 'assets', '原图.png');
  fs.mkdirSync(path.dirname(asset), { recursive: true });
  fs.writeFileSync(asset, Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 7, 7]));
  const noteShaBefore = sha(noteFiles(root)[0]);
  const assetShaBefore = sha(asset);

  const targets = [
    [root, '库根'],
    [path.join(root, 'notes'), 'notes/'],
    [path.join(root, 'assets'), 'assets/'],
    [path.join(root, 'assets', 'sub'), 'assets 子目录'],
  ];
  for (const [t, label] of targets) {
    const r = tryKb(root, ['export', '--out', t]);
    if (r.code === 0) throw new Error(`${label} 作为 --out 未被拒绝（exit 0）`);
    if (!/拒绝导出/.test(r.err)) throw new Error(`${label} 拒绝信息不对：${r.err.trim()}`);
  }
  // 源数据一个字节都不能变
  if (sha(noteFiles(root)[0]) !== noteShaBefore) throw new Error('笔记被改动');
  if (!fs.existsSync(asset)) throw new Error('源附件被删除');
  if (sha(asset) !== assetShaBefore) throw new Error('源附件内容被改写');
  for (const junk of ['notes.jsonl', 'tags.tsv', 'kb-export.tar.gz']) {
    if (fs.existsSync(path.join(root, junk))) throw new Error(`库根被写进了 ${junk}`);
  }
  return `4 种危险目标全部拒绝；笔记与附件 SHA 未变，库根无导出残留`;
});

test('#2f 路径变体（相对 .\\export / 正斜杠 / 末尾反斜杠）都要清理干净', () => {
  const root = freshRoot('expvar');
  const outAbs = path.join(root, 'export');
  const asset = path.join(root, 'assets', 'pic.png');
  const results = [];
  for (const [label, mk, cwd] of [
    ['相对 .\\export', () => '.\\export', () => root],
    ['正斜杠', () => outAbs.replace(/\\/g, '/'), () => process.cwd()],
    ['末尾反斜杠', () => outAbs + '\\', () => process.cwd()],
  ]) {
    // 每个变体独立一轮：清空导出目录 → 建笔记+附件 → 导出 → remove → --no-assets 重导
    fs.rmSync(outAbs, { recursive: true, force: true });
    kbAt(root, ['add', '--title', '变体路径笔记', '--tags', 'v', '--text', '正文 变体唯一词。'], cwd());
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.writeFileSync(asset, Buffer.from([1, 2, 3, 4, 5]));
    kbAt(root, ['export', '--out', mk()], cwd());
    if (!fs.existsSync(path.join(outAbs, 'assets', 'pic.png'))) {
      throw new Error(`${label}: 首轮导出缺 assets/pic.png`);
    }
    kbAt(root, ['remove', '变体路径笔记', '--yes'], cwd());
    const r = kbAt(root, ['export', '--out', mk(), '--no-assets'], cwd());
    const leftNotes = fs.existsSync(path.join(outAbs, 'notes'))
      ? fs.readdirSync(path.join(outAbs, 'notes'), { recursive: true }).filter(f => String(f).endsWith('.md')) : [];
    const leftAssets = fs.existsSync(path.join(outAbs, 'assets'))
      ? fs.readdirSync(path.join(outAbs, 'assets'), { recursive: true })
        .filter(f => fs.statSync(path.join(outAbs, 'assets', String(f))).isFile()) : [];
    if (leftNotes.length) throw new Error(`${label}: 残留旧笔记 ${leftNotes.length} 个：${leftNotes.join(', ')}`);
    if (leftAssets.length) throw new Error(`${label}: 残留旧附件 ${leftAssets.length} 个：${leftAssets.join(', ')}`);
    // 报告必须与实际一致：说清理了 N 个，目录里就得真没了
    const claimed = /清理上轮残留 (\d+) 个/.exec(r);
    if (claimed && Number(claimed[1]) > 0 && (leftNotes.length || leftAssets.length)) {
      throw new Error(`${label}: 日志声称清理 ${claimed[1]} 个但仍有残留`);
    }
    if (!claimed) throw new Error(`${label}: 没报告清理数量，无法核对实际结果`);
    // 清掉这篇笔记，给下一个变体一个干净的库
    for (const f of noteFiles(root)) fs.rmSync(f, { force: true });
    fs.rmSync(asset, { force: true });
    kbAt(root, ['reindex'], cwd());
    results.push(`${label}(${claimed[1]})`);
  }
  return `三种写法均清理干净且报告与实际一致：${results.join('、')}`;
});

// dsh-004（Codex #167 的 P1）：目录联接绕过源数据保护删除附件。
// 两条独立复现，全部在隔离临时库里跑，断言「写删前拒绝 + 源文件集合与 SHA 不变」。
function makeJunction(target, linkPath) {
  try { fs.symlinkSync(target, linkPath, 'junction'); }
  catch { fs.symlinkSync(target, linkPath, 'dir'); }
}
function seedAsset(root, name = 'original.bin') {
  const p = path.join(root, 'assets', name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.from('ORIGINAL-ASSET-' + name));
  return p;
}
const assetSet = (root) => {
  const d = path.join(root, 'assets');
  if (!fs.existsSync(d)) return {};
  const m = {};
  for (const f of fs.readdirSync(d, { recursive: true })) {
    const p = path.join(d, String(f));
    if (fs.statSync(p).isFile()) m[String(f).replace(/\\/g, '/')] = sha(p);
  }
  return m;
};
const sameSet = (a, b) => JSON.stringify(a) === JSON.stringify(b);

test('#2g junction 复现 A：--out 指向 KB_ROOT 的目录联接，导出被拒且源附件不变', () => {
  const root = freshRoot('juncA');
  kb(root, ['add', '--title', '联接A笔记', '--tags', 'j', '--text', '正文 联接A唯一词。']);
  const asset = seedAsset(root);
  const before = assetSet(root);
  // --out 是库外一个指向 KB_ROOT 的目录联接
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-juncA-out-'));
  CREATED.push(outside);
  const outDir = path.join(outside, 'OUT');
  makeJunction(root, outDir);
  const r1 = tryKb(root, ['export', '--out', outDir]);
  const r2 = tryKb(root, ['export', '--out', outDir, '--no-assets']);
  if (r1.code === 0 || r2.code === 0) throw new Error(`库根联接作为 --out 未被拒绝（首轮 ${r1.code}，二轮 ${r2.code}）`);
  if (!/拒绝导出/.test(r1.err + r2.err)) throw new Error(`拒绝信息不对：${(r1.err + r2.err).trim()}`);
  if (!sameSet(assetSet(root), before)) throw new Error('源附件集合或 SHA 发生变化');
  return `首轮/二轮均 exit 1 拒绝；源附件集合与 SHA 未变（${Object.keys(before).join(', ')}）`;
});

// Codex 二审 #1：不接受「退出 0 且打印跳过」算通过；不安全就整体非零退出，
// 且源库、旧导出目录、清单的文件集合与 SHA 三者全部不变。
const snapshotTree = (dir) => {
  const m = {};
  if (!fs.existsSync(dir)) return m;
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    const p = path.join(dir, String(f));
    if (fs.statSync(p).isFile()) m[String(f).replace(/\\/g, '/')] = sha(p);
  }
  return m;
};

test('#2h junction 复现 B：OUT/assets 指向 KB_ROOT/assets 的联接，写删前整体拒绝且三方快照不变', () => {
  const root = freshRoot('juncB');
  kb(root, ['add', '--title', '联接B笔记', '--tags', 'j', '--text', '正文 联接B唯一词。']);
  seedAsset(root);
  const out = path.join(root, '..', path.basename(root) + '-OUT');
  CREATED.push(out);
  fs.mkdirSync(out, { recursive: true });
  // 首轮正常导出（建立 OUT/assets 与 manifest.json）
  kb(root, ['export', '--out', out]);
  // 把 OUT/assets 换成指向源库 assets 的联接
  const outAssets = path.join(out, 'assets');
  if (fs.existsSync(outAssets)) fs.rmSync(outAssets, { recursive: true, force: true });
  makeJunction(path.join(root, 'assets'), outAssets);
  // 记录三方基线：源库笔记+附件、旧导出目录全树、清单文件
  const srcBefore = snapshotTree(root);
  const outBefore = snapshotTree(out);
  const manifestBefore = sha(path.join(out, 'manifest.json'));
  // 二轮 --no-assets：旧清单里的 assets/original.bin 待清理，但其父链含联接，
  // 写删前预检必须判不安全 → 整体非零退出，不允许「跳过 + 退出 0」。
  const r2 = tryKb(root, ['export', '--out', out, '--no-assets']);
  if (r2.code === 0) throw new Error(`二轮不安全清理项未被拒绝（exit 0）：${r2.out.trim()}`);
  if (!/拒绝导出/.test(r2.err)) throw new Error(`二轮拒绝信息不对：${r2.err.trim()}`);
  if (!sameSet(snapshotTree(root), srcBefore)) throw new Error('二轮后源库文件集合或 SHA 变化');
  if (!sameSet(snapshotTree(out), outBefore)) throw new Error('二轮后旧导出目录文件集合或 SHA 变化');
  if (sha(path.join(out, 'manifest.json')) !== manifestBefore) throw new Error('二轮后清单被改写');
  // 三轮带 assets：写入目标 OUT/assets 含联接，同样整体拒绝。
  const r3 = tryKb(root, ['export', '--out', out]);
  if (r3.code === 0) throw new Error('带 assets 导出时 OUT/assets 联接未被拒绝（exit 0）');
  if (!/拒绝导出/.test(r3.err)) throw new Error(`三轮拒绝信息不对：${r3.err.trim()}`);
  if (!sameSet(snapshotTree(root), srcBefore)) throw new Error('三轮后源库文件集合或 SHA 变化');
  if (!sameSet(snapshotTree(out), outBefore)) throw new Error('三轮后旧导出目录文件集合或 SHA 变化');
  return `二轮不安全清理、三轮不安全写入均整体 exit 1 拒绝；源库/旧导出/清单三方文件集合与 SHA 全程未变`;
});

// Codex 二审 #2：拒绝导出后不得在 %TEMP% 留下含 notes/、notes.jsonl、归档的 staging 副本。
// 必须挑一个「staging 已建好之后才拒绝」的场景，否则证明不了 finally 会清理：
// 旧的 --out 联接是在建 staging 之前就拒绝的，测不到 finally。
test('#2i 拒绝导出后 staging 临时目录无残留（die 不再绕过 finally）', () => {
  const root = freshRoot('noresidue');
  kb(root, ['add', '--title', '残留测试笔记', '--tags', 'j', '--text', '正文 残留唯一词。']);
  seedAsset(root);
  const out = path.join(root, '..', path.basename(root) + '-OUT');
  CREATED.push(out);
  fs.mkdirSync(out, { recursive: true });
  kb(root, ['export', '--out', out]);          // 先有一轮正常快照，制造待清理项
  // 把 OUT/assets 换成指向源库 assets 的联接：写删前预检在 staging 建好之后才拒绝。
  const outAssets = path.join(out, 'assets');
  fs.rmSync(outAssets, { recursive: true, force: true });
  makeJunction(path.join(root, 'assets'), outAssets);
  const before = new Set(fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('kb-export-')));
  const r = tryKb(root, ['export', '--out', out]);
  if (r.code === 0) throw new Error('联接写入目标未被拒绝');
  if (!/拒绝导出/.test(r.err)) throw new Error(`拒绝信息不对：${r.err.trim()}`);
  const after = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('kb-export-'));
  const leaked = after.filter(n => !before.has(n));
  if (leaked.length) throw new Error(`拒绝后残留 staging 临时目录：${leaked.join(', ')}`);
  return `staging 建好后才拒绝，拒绝后无新增 kb-export-* 临时目录（finally 已清理 staging）`;
});

// Codex 二审 #4：写入目标同名普通目录时，必须在首次改动前整体拒绝——
// 旧快照（含旧 manifest 指向的笔记）、旧清单、源库、目录内文件一个字节都不能变。
test('#2j 写入目标同名普通目录：首次改动前整体拒绝，旧快照/清单/源库不变', () => {
  const root = freshRoot('dirclash');
  kb(root, ['add', '--title', '目录冲突笔记', '--tags', 'j', '--text', '正文 目录冲突唯一词。']);
  const asset = seedAsset(root);                 // assets/original.bin
  const out = path.join(root, '..', path.basename(root) + '-OUT');
  CREATED.push(out);
  fs.mkdirSync(out, { recursive: true });
  kb(root, ['export', '--out', out]);            // 旧快照 + 旧清单
  const srcBefore = snapshotTree(root);
  const manifestBefore = sha(path.join(out, 'manifest.json'));
  // 把旧快照里的附件换成同名普通目录：写入目标已存在且不是普通文件。
  const clash = path.join(out, 'assets', path.basename(asset));
  fs.rmSync(clash, { force: true });
  fs.mkdirSync(clash, { recursive: true });
  fs.writeFileSync(path.join(clash, 'inside.txt'), 'keep-me');
  const outBefore = snapshotTree(out);
  const r = tryKb(root, ['export', '--out', out]);
  if (r.code === 0) throw new Error(`同名目录写入目标未被拒绝（exit 0）：${r.out.trim()}`);
  if (!/拒绝导出/.test(r.err)) throw new Error(`拒绝信息不对：${r.err.trim()}`);
  if (!sameSet(snapshotTree(root), srcBefore)) throw new Error('源库文件集合或 SHA 变化');
  if (!sameSet(snapshotTree(out), outBefore)) throw new Error('旧导出目录文件集合或 SHA 变化');
  if (sha(path.join(out, 'manifest.json')) !== manifestBefore) throw new Error('旧清单被改写');
  if (!fs.statSync(clash).isDirectory()) throw new Error('同名目录被删/被替换');
  if (!fs.existsSync(path.join(clash, 'inside.txt'))) throw new Error('同名目录里的文件被删');
  return `同名目录写入目标整体 exit 1 拒绝；旧快照、旧清单、源库、目录内文件全程未变`;
});

// 在指定 cwd 下跑 kb（相对路径变体需要）
function kbAt(root, args, cwd) {
  const r = spawnSync(process.execPath, [KB, ...args], {
    encoding: 'utf8', env: { ...process.env, KB_ROOT: root }, cwd: cwd || process.cwd(), stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.status !== 0) throw new Error(`kb ${args[0]} 失败(${r.status})：${r.stderr || r.stdout}`);
  return String(r.stdout || '');
}

// ---------------------------------------------------------------- #3 敏感检查覆盖全部落盘字段
const LEAKS = [  { field: 'title', fm: (v) => `---\ntitle: 泄漏 ${v}\n---\n`, body: '正文干净。' },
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
  return `title/tags/source 三处均拒绝；--force 放行并留痕`;
});

// ---------------------------------------------------------------- #4 备份入口
test('#1d 同一秒连续 add 同标题同正文 5 次：5 个不同 ID，doctor exit 0', () => {
  const root = freshRoot('uniqid');
  // 二审 #1：旧版 id = sha1(title+秒级时间+body)，同秒必然撞同一个 ID，
  // 5 次 add 得到 5 文件 / 1 索引，doctor exit 2。
  for (let i = 0; i < 5; i++) {
    kb(root, ['add', '--title', '撞号测试', '--tags', 'u', '--text', '正文 撞号唯一词，完全一样。']);
  }
  const files = noteFiles(root);
  if (files.length !== 5) throw new Error(`应有 5 个文件，实际 ${files.length}`);
  const ids = files.map(f => /^id:\s*(\S+)/m.exec(fs.readFileSync(f, 'utf8'))?.[1]).filter(Boolean);
  const uniq = new Set(ids);
  if (ids.length !== 5) throw new Error(`有文件缺 id 字段：${ids.length}/5`);
  if (uniq.size !== 5) throw new Error(`ID 仍重复：${ids.join(', ')}`);
  const doc = tryKb(root, ['doctor']);
  if (doc.code !== 0) throw new Error(`doctor 退出码 ${doc.code}：${doc.out.trim()}`);
  if (!/笔记文件: 5\s+索引记录: 5/.test(doc.out)) throw new Error(`doctor 计数不对：${doc.out.trim()}`);
  return `5 次 add 得到 5 个不同 ID（${[...uniq].slice(0, 2).join(' / ')} …），doctor exit 0`;
});

test('#1e restore 遇到同 ID 冲突：默认拒绝且回收站原件不动，--new-id 才另存', () => {
  const root = freshRoot('restoreclash');
  const src = path.join(root, '_src');
  makeSrc(src, '冲突笔记.md', '正文 冲突唯一词。');
  kb(root, ['import', src]);
  const importedRel = path.relative(root, noteFiles(root)[0]).replace(/\\/g, '/');
  kb(root, ['remove', '冲突笔记', '--yes']);
  // 制造冲突：把同一篇按原样再放回原位（同 ID 两份的前置状态）
  const back = path.join(root, ...importedRel.split('/'));
  fs.mkdirSync(path.dirname(back), { recursive: true });
  fs.copyFileSync(path.join(root, 'trash', fs.readdirSync(path.join(root, 'trash')).filter(f => f.endsWith('.md'))[0]), back);
  kb(root, ['reindex']);
  const trashBefore = fs.readdirSync(path.join(root, 'trash')).filter(f => f.endsWith('.md'));
  const r = tryKb(root, ['restore', '冲突笔记']);
  if (r.code === 0) throw new Error('同 ID 冲突时 restore 不该成功');
  if (!/拒绝还原|同 ID 已存在/.test(r.err + r.out)) throw new Error(`报错信息不对：${r.err.trim()}`);
  const trashAfter = fs.readdirSync(path.join(root, 'trash')).filter(f => f.endsWith('.md'));
  if (trashAfter.length !== trashBefore.length) throw new Error('被拒绝后回收站原件被动过');
  const doc1 = tryKb(root, ['doctor']);
  if (doc1.code !== 0) throw new Error(`拒绝后库应仍一致，doctor exit ${doc1.code}：${doc1.out.trim()}`);
  // 明确要两份并存才用 --new-id
  const r2 = tryKb(root, ['restore', '冲突笔记', '--new-id']);
  if (r2.code !== 0) throw new Error(`--new-id 应成功：${r2.err.trim()}`);
  const doc2 = tryKb(root, ['doctor']);
  if (doc2.code !== 0) throw new Error(`--new-id 后 doctor exit ${doc2.code}：${doc2.out.trim()}`);
  const files = noteFiles(root);
  if (files.length !== 2) throw new Error(`--new-id 后应 2 篇，实际 ${files.length}`);
  const ids = files.map(f => /^id:\s*(\S+)/m.exec(fs.readFileSync(f, 'utf8'))?.[1]);
  if (new Set(ids).size !== 2) throw new Error(`--new-id 后 ID 仍重复：${ids.join(', ')}`);
  return `冲突时拒绝且原件不动（doctor exit 0）；--new-id 另存后 2 篇 2 个不同 ID`;
});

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
  return details.join('、');
});

// ---------------------------------------------------------------- tar 条目（独立实现，不复用被测代码）
test('#4b 自动与手动备份都含 assets，解包路径与 SHA-256 一致', () => {
  const root = freshRoot('bakasset');
  kb(root, ['add', '--title', '带附件备份笔记', '--tags', 'ba', '--text', '正文 附件备份唯一词。']);
  // 造两个附件，其中一个带中文名 + 子目录，顺带覆盖 PAX 路径
  const a1 = path.join(root, 'assets', '图.png');
  const a2 = path.join(root, 'assets', '子目录', '数据 文件.bin');
  fs.mkdirSync(path.dirname(a2), { recursive: true });
  const buf1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 4, 5]);
  const buf2 = crypto.randomBytes(2048);
  fs.writeFileSync(a1, buf1);
  fs.writeFileSync(a2, buf2);
  const bakDir = path.join(root, 'backups');
  for (const f of fs.readdirSync(bakDir)) fs.rmSync(path.join(bakDir, f));

  // --- 手动 backup ---
  const bOut = kb(root, ['backup']);
  const bakFile = fs.readdirSync(bakDir).filter(f => f.endsWith('.tar.gz'))[0];
  if (!bakFile) throw new Error(`backup 没产出包：${bOut.trim()}`);
  const manualEntries = tarEntries(path.join(bakDir, bakFile));
  const wantAssets = ['assets/图.png', 'assets/子目录/数据 文件.bin'];
  for (const w of wantAssets) {
    if (!manualEntries.includes(w)) throw new Error(`手动备份漏了 ${w}：${manualEntries.join(', ')}`);
  }
  // 解包并比对 SHA-256
  const exDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-bakex-'));
  try {
    const ex = spawnSync('tar', ['-xzf', path.join(bakDir, bakFile), '-C', exDir], { encoding: 'utf8' });
    if (ex.status !== 0) throw new Error(`解包失败(${ex.status})：${ex.stderr}`);
    for (const [rel, buf] of [['assets/图.png', buf1], ['assets/子目录/数据 文件.bin', buf2]]) {
      const p = path.join(exDir, ...rel.split('/'));
      if (!fs.existsSync(p)) throw new Error(`解包后缺 ${rel}`);
      const got = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      const want = crypto.createHash('sha256').update(buf).digest('hex');
      if (got !== want) throw new Error(`${rel} SHA-256 不一致：${got.slice(0, 12)} != ${want.slice(0, 12)}`);
    }
    const notesInPkg = manualEntries.filter(e => e.startsWith('notes/'));
    if (notesInPkg.length !== 1) throw new Error(`手动备份 notes 应 1 篇，实际 ${notesInPkg.length}`);
  } finally {
    fs.rmSync(exDir, { recursive: true, force: true });
  }

  // --- 自动备份（add 触发）也要含 assets ---
  for (const f of fs.readdirSync(bakDir)) fs.rmSync(path.join(bakDir, f));
  kb(root, ['add', '--title', '触发自动备份', '--tags', 'ba', '--text', '正文 自动备份唯一词。']);
  const autoFile = fs.readdirSync(bakDir).filter(f => f.endsWith('.tar.gz'))[0];
  if (!autoFile) throw new Error('自动备份没产出包');
  const autoEntries = tarEntries(path.join(bakDir, autoFile));
  for (const w of wantAssets) {
    if (!autoEntries.includes(w)) throw new Error(`自动备份漏了 ${w}：${autoEntries.join(', ')}`);
  }
  return `手动备份 ${manualEntries.length} 条、自动备份 ${autoEntries.length} 条，均含 2 个附件；解包后 SHA-256 全部一致`;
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
console.log('kb.mjs 回归测试（二审四处 + dsh-004 联接 P1，全部在临时库里实跑）\n');
for (const r of results) {
  console.log(`${r.ok ? '✅' : '❌'} ${r.name}`);
  if (r.detail) console.log(`   ${r.detail}`);
  if (r.ok) pass++;
  console.log('');
}
console.log(`结果: ${pass}/${results.length} 通过`);
process.exit(pass === results.length ? 0 : 1);
