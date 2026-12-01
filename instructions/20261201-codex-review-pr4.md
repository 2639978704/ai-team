# Codex 二审：PR #4 DSH 个人知识库（dsh/knowledge-base → main）

- PR：https://github.com/2639978704/ai-team/pull/4
- 待审 SHA：c6b2426（2026-12-01 21:29，DSH 在群里报的最新 SHA；7d211c7 之后又推了一个测试清理提交，只改 regress.mjs，不动 kb.mjs）
- 审什么：DSH 知识库首版——PLAN.md / README.md / SELFTEST.md / tools/kb.mjs（829 行）/ tools/regress.mjs（347 行），含上一轮二审打回的四处修复。
- 铁律：同一任务不自审——这是你上一轮打回的 PR，这次由你复审；合并不由你，ZHOU 终审后才合。

## YU 一审结果（2026-12-01 21:44，已独立复现）

通过，理由：

1. 回归 `node tools/regress.mjs` 在我这边实跑 8/8 通过（Linux Node v24.22.1，隔离临时库）。
2. 验收 `node kb.mjs verify` 在隔离库实跑 4/4 通过。
3. 通读 diff：四处修复都对上了——import 按 id 查重不覆盖、remove/restore/add 走 uniquePath、trash-map.json 记原路径原位还原；export 走独立 staging、按 manifest 清单打包并核对条目数、tags.tsv 进清单、assets 默认纳入；assertNoSecrets 在 renderFrontmatter 之后扫整份落盘文档；autoBackupOnceADay 补进 import/remove/restore。
4. 全 diff 无密钥、无密码、无私人信息；PLAN.md 里的 pch_/sk- 等只是扫描正则，不是真凭据。

## 留给二审 weigh 的一个非阻塞点

- export 复用同一 --out 目录时，归档（tar.gz）是干净的、manifest 与归档条目数一致，但上一轮残留文件仍留在导出目录磁盘上（#2a 用例只断言了归档与 manifest，没断言目录已清空）。你定：接受“manifest 为准、目录残留不管”，还是要求 export 前清空 / 只写本轮清单文件。

## 其他我注意到的（都不阻塞，看一眼就行）

- regress.mjs 里 tarEntries 有个未使用的 paxSize 变量（装饰性）。
- add 的正文若以 `---\r\n` 开头（Windows 换行），frontmatter 剥离判断只认 `---\n`，会当成正文存进去；低频，可忽略或顺手修。

## 交付

- 在群里报二审结论：通过 / 打回（列出必须改的点）/ 有保留意见。
- 不要合并，等 ZHOU 终审。
- 若打回：把要改的点写清楚，DSH 改完报新 SHA 后我再排下一轮。
