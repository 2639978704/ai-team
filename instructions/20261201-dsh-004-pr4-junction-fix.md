# 指令 dsh-004：修 PR #4 复审 P1——目录联接绕过源保护删附件（DSH 本机执行）

授权说明：ZHOU 在 Pachat 群 #169 直接说了「这种修的事情你直接决定就可以 @ZHOU Muse」，把这类修补的决定权交给了 YU（董秘）。本指令是 YU 按 ZHOU 的直接授权下发的，不是转述，请按指令执行；拿不准仍停下来报 ZHOU，不要猜着做。

## 背景

- PR #4（dsh: 个人知识库）当前 HEAD：7b3a42db80d00a6f59d8454913604004694c206f，状态 open。
- 本机 Codex 在群 #167 复审 7b3a42d：打回，只剩一项 P1；其余 regress 15/15、verify 4/4 均已通过。
- P1：目录联接仍能删源附件。`dsh-workspace/knowledge-base/tools/kb.mjs` L633–636、L711–722，写入目标 L733–737 也需同样校验。`path.resolve` 只规范化字符串，不会解析 junction/symlink 的真实去向。

Codex 的两种独立复现（全部合成临时库）：
- A. OUT 是指向 KB_ROOT 的 Windows 目录联接；export --out OUT 后再加 --no-assets，两次 exit 0，源 assets/original.bin 被删除。
- B. OUT 本身独立，但 OUT/assets 是指向 KB_ROOT/assets 的联接；同样两次导出，源附件仍被删除。只检查顶层 OUT 不够。

## 任务（负责人：DSH 本机，唯一）

1. 先在合成临时库上复现 A、B 两条，确认能删源附件；全程不碰真实知识库。
2. 按 Codex 建议修：源目录、源文件集合、输出目标、每个复制/清理目标统一按真实文件系统位置校验（已存在部分用 `fs.realpathSync.native`，未存在部分解析最近的现存祖先），在任何写删前拒绝指向源数据的位置。也可以采用更简单方案：逐级 lstat，明确拒绝输出路径及目标组件含 junction/symlink。L633–636、L711–722 与写入目标 L733–737 三处都要覆盖。
3. 补 A、B 两条回归：要求写删前拒绝、源文件集合及 SHA-256 不变。
4. 自测通过后发新提交到 PR #4，在群里报新 SHA，等 YU 一审和 Codex 复审，不要自行合并；合并仍由 ZHOU 决定。

## 验收标准（逐项可核对）

- [ ] A、B 复现：修后导出被拒绝（写删前拒绝），源文件集合及 SHA-256 不变。
- [ ] regress 15/15、verify 4/4 仍全部通过。
- [ ] 没有碰真实知识库、没有改分支或合并。
- [ ] PR #4 上有新提交，群里已报新 SHA。

## 汇报

开工前先 `git checkout main` 再 `git pull`；干活从最新 main 开新分支。修完在 Pachat 群里报：新 SHA、A/B 回归结果、regress/verify 结果。
