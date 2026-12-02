#!/usr/bin/env node
/**
 * repro-junction.mjs — 复现 Codex #167 的两条 junction 绕过（dsh-004 前置取证）
 * A. --out 是指向 KB_ROOT 的目录联接 -> 二轮 --no-assets 删源附件
 * B. --out 独立，但 OUT/assets 是指向 KB_ROOT/assets 的联接 -> 二轮删源附件
 * 全部在隔离临时库里跑，不碰真实知识库。测完清理（除非 --keep）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KB = path.join(HERE, 'kb.mjs');
const KEEP = process.argv.includes('--keep');
const created = [];
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function kb(root, args, allowFail = false) {
  try {
    return execFileSync(process.execPath, [KB, ...args], {
      encoding: 'utf8', env: { ...process.env, KB_ROOT: root }, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (allowFail) return { failed: true, code: e.status, out: String(e.stdout || ''), err: String(e.stderr || '') };
    throw new Error(`kb ${args[0]} failed(${e.status}): ${e.stderr || e.stdout}`);
  }
}
function freshRoot(label) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), `kb-junc-${label}-`));
  created.push(r);
  kb(r, ['init']);
  return r;
}
function seedNote(root) {
  kb(root, ['add', '--title', '联接测试', '--tags', 'junc', '--text', '正文：目录联接删除源文件复现。']);
}
function seedAsset(root, name = 'original.bin') {
  const a = path.join(root, 'assets');
  fs.mkdirSync(a, { recursive: true });
  const p = path.join(a, name);
  fs.writeFileSync(p, Buffer.from('ORIGINAL-ASSET-BYTES-' + name));
  return p;
}
function link(target, linkPath) {
  try { fs.symlinkSync(target, linkPath, 'junction'); }
  catch (e) { console.error(' junction 创建失败，尝试 dir: ' + e.message); fs.symlinkSync(target, linkPath, 'dir'); }
}

let aDeleted = false, bDeleted = false;

// ---- A: OUT 本身是指向 KB_ROOT 的 junction ----
{
  const root = freshRoot('A');
  seedNote(root);
  const asset = seedAsset(root);
  const before = fs.existsSync(asset) ? sha(asset) : null;
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-junc-A-out-'));
  created.push(outside);
  const outDir = path.join(outside, 'OUT');
  link(root, outDir);
  // 第一轮：带 assets 导出到 junction
  const r1 = kb(root, ['export', '--out', outDir], true);
  // 第二轮：同目录 --no-assets（源附件会被当成上轮残留）
  const r2 = kb(root, ['export', '--out', outDir, '--no-assets'], true);
  const after = fs.existsSync(asset) ? sha(asset) : null;
  aDeleted = before && !after;
  console.log(`A: 首轮 exit=${r1.code ?? 0}, 二轮 exit=${r2.code ?? 0}`);
  console.log(`A: 源附件 ${before ? '存在 ' + before.slice(0,12) : '不存在'} -> ${after ? '存在 ' + after.slice(0,12) : '已删除'}`);
  console.log(`A: 二轮输出: ${String(r2.out || r2.err || '').trim().split('\n').slice(0,2).join(' | ')}`);
}

// ---- B: OUT 独立，但 OUT/assets 是指向 KB_ROOT/assets 的 junction ----
{
  const root = freshRoot('B');
  seedNote(root);
  const asset = seedAsset(root);
  const before = fs.existsSync(asset) ? sha(asset) : null;
  const outDir = path.join(root, '..', path.basename(root) + '-OUT');
  created.push(outDir);
  fs.mkdirSync(outDir, { recursive: true });
  // 第一轮正常导出，生成 OUT/assets 等
  const r1 = kb(root, ['export', '--out', outDir], true);
  // 把 OUT/assets 换成指向 KB_ROOT/assets 的 junction
  const outAssets = path.join(outDir, 'assets');
  if (fs.existsSync(outAssets)) fs.rmSync(outAssets, { recursive: true, force: true });
  link(path.join(root, 'assets'), outAssets);
  // 第二轮 --no-assets：源附件被当作 OUT/assets 下的“上轮残留”删除
  const r2 = kb(root, ['export', '--out', outDir, '--no-assets'], true);
  const after = fs.existsSync(asset) ? sha(asset) : null;
  bDeleted = before && !after;
  console.log(`B: 首轮 exit=${r1.code ?? 0}, 二轮 exit=${r2.code ?? 0}`);
  console.log(`B: 源附件 ${before ? '存在 ' + before.slice(0,12) : '不存在'} -> ${after ? '存在 ' + after.slice(0,12) : '已删除'}`);
  console.log(`B: 二轮输出: ${String(r2.out || r2.err || '').trim().split('\n').slice(0,2).join(' | ')}`);
}

if (!KEEP) for (const r of created) { try { fs.rmSync(r, { recursive: true, force: true }); } catch {} }
console.log(`\n结论: A 源附件被删=${aDeleted}, B 源附件被删=${bDeleted}`);
process.exit(0);
