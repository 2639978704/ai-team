# 验收自测记录（SELFTEST）

- 执行时间：2026-11-30 23:33（Asia/Shanghai）
- 执行环境：Windows，Node `v24.21.0`，SQLite `3.53.4`（`node:sqlite`）
- 执行命令：`node tools/kb.mjs verify`
- 结论：**4/4 通过**（四条验收标准逐条实跑，不是自述）

## 原始输出

```
验收自测（每条都实跑，测完清理临时数据）

✅ 1. 存入的内容能全文检索到
   唯一标记、中文短语均命中（FTS5 trigram）

✅ 2. 按标签能关联到相关内容
   按标签命中 1 篇；共现标签 验收(1)

✅ 3. 重启后数据还在（索引可删可重建）
   索引删除后从 Markdown 重建 3 篇，条数一致

✅ 4. 能全量导出（开放格式）
   Markdown 3 份 + JSONL 3 行 + manifest + tar.gz

结果: 4/4 通过
```

## 逐条对应关系（验收标准 → 实际验证动作）

| 验收标准 | 自测里到底做了什么 |
|---|---|
| 1. 存入的内容能全文检索到 | 真写入一篇带随机唯一标记 + 中文短语的笔记，再用 `search` 分别查唯一标记、`中文分词`、`验证全文`，三者都命中；测完删掉测试笔记 |
| 2. 按标签能关联到相关内容 | 用 `tag kb-selftest` 查同类，`related kb-selftest` 要求出现共现标签 `验收`，否则判失败 |
| 3. 重启后数据还在 | 把 `.kb\index.db` 挪走（模拟索引丢失/重启），跑 `reindex` 从 Markdown 全量重建，比对重建前后条数必须一致，最后还原原索引 |
| 4. 能全量导出（开放格式） | 真跑 `export`，校验 `notes.jsonl` 行数、Markdown 份数、`manifest.json` 里的 `notes` 三者一致，且 `kb-export.tar.gz` 存在；测完删除导出目录 |

## 另外单独跑过的检查

```
node kb.mjs doctor
笔记文件: 2  索引记录: 2
索引未含: 0  文件缺失: 0  已改动待重建: 0
结论: 索引与文件一致          (exit 0)

node kb.mjs stats
笔记: 2 篇   正文字符: 129   文件数: 2
索引: ...\.kb\index.db (32768 字节)   备份: 1 个

node kb.mjs backup
已备份 2 篇 -> ...\backups\kb-20261130-233236.tar.gz (576 字节)
```

敏感信息闸门实测（应被拒绝，确实被拒绝）：

```
node kb.mjs add --title "测试泄漏" --tags "test" --text "我的密码：Abcd1234，邮箱 test@example.com"
错误: 拒绝入库：疑似敏感信息（明文密码赋值、邮箱地址）。...
exit=1
```

对照：只记存放处的写法可以入库并正常检索：

```
node kb.mjs add --title "微信登录凭据存放处" --tags "kb,secret-ref,wechat" \
  --text "微信登录密码没有记录在知识库里，存放处：本机密码管理器；如需使用请 ZHOU 本人输入。"
已存入: e927ed6449d6
node kb.mjs search 密码管理器   → 命中 1 条
```

## 2026-12-01 复测：发现并修掉一个真缺陷（备份包中文名解不出来）

拿到本机完整写权限后重跑了一遍备份/恢复，**原工具实测是坏的**，已修。

### 缺陷
`tarGz()` 把 UTF-8 文件名直接写进 ustar 的 `name` 字段：

1. `name` 字段限 100 **字节**，原代码 `name.slice(0, 100)` 是按**字符**截的，中文一多就写坏头。
2. ustar 不声明字符集，Windows 自带 `bsdtar 3.8.9` 按本地代码页（GBK）解释，中文名全变乱码；其中一个文件直接
   `Invalid empty pathname: Unknown error`，**根本解不出来**。

证据（修复前，`kb-20261201-133034.tar.gz`）：

```
tar -tzf ... | 显示 "2026-11-30-�ڴ�ռ���Ų�-90-...md"
tar -xzf ...  →  tar: notes/2026-11/...: Invalid empty pathname: Unknown error
                 tar.exe: Error exit delayed from previous errors
解出 3 个文件里只有 2 个，且文件名是乱码
```

### 修法
非 ASCII 或超长的名字加一个 **PAX 扩展头**（typeflag `x`，`path=` 记录）显式声明 UTF-8；名字一律按**字节**截断并退到 UTF-8 字符边界（`truncateBytes`）。

### 修复后实测（`kb-20261201-133256.tar.gz`，5 篇）

```
tar -xzf →  exit 0，无报错
解出 5 个文件，中文名原样：notes\2026-11\2026-11-30-内存占用排查-90-d7415d28cb6c.md ...
与原库逐文件 SHA256 比对：5/5 一致，mismatches: 0
还原副本 KB_ROOT=... node kb.mjs reindex → 5 篇，doctor 一致
还原副本 search 会话瘦身 → 命中
```

`export` 的 `kb-export.tar.gz` 同样实测 `tar -xzf` exit 0、中文名正确。

> 注：`tar -tzf` 的**列表输出**在 Windows 控制台仍可能显示乱码，那是 bsdtar 打印到 GBK 控制台的显示问题；**解包出来的文件名是正确的**，以解包结果和 SHA256 比对为准。

### 修复后四条验收重跑

```
node kb.mjs verify → 结果: 4/4 通过
```

## 2026-12-01 追加：`import` 实跑 + 补 `remove`/`trash`/`restore`

### 1. `import` 第一次真跑（之前只测过 `--dry-run`）

造了 4 个测试文件（正常 md、含密码+邮箱的 md、空白文件、无 frontmatter 的 txt），在临时目录跑真导入：

```
dry-run : [试运行] 导入 2 个，跳过 2 个（未写盘）
          - 含密钥.md: 含明文密码赋值、邮箱地址，未导入
real    : 导入 2 个，跳过 2 个
          - 含密钥.md: 含明文密码赋值、邮箱地址，未导入
```

- 含密钥的**确实被拒**，空白文件跳过，两个干净文件正确入库到 `notes/imported/`
- 导入后 `search 知识管理` 命中、`tag imported` 列出 2 篇、`doctor` 一致
- 无 frontmatter 的 txt 被正确套上 frontmatter 壳（title 取文件名）
- 中文文件名和正文都正常（用 node 读出来验证，PowerShell 控制台显示乱码是显示问题）
- 测完把 2 篇测试导入和临时源目录都清掉了，库回到 6 篇

### 2. 补一个真缺口：原来没有 `remove`，误导入清不掉

`import` 能往里加，但**没有删除命令**——误收编一批资料后只能手工去文件系统里删，很容易删错或漏删索引。补了三个命令：

| 命令 | 行为 |
|---|---|
| `remove <id\|路径> [--yes]` | 移到 `trash/`，**不物理删除**；不加 `--yes` 只预览不动手 |
| `trash` | 列出回收站 |
| `restore <文件名\|id>` | 从回收站还原回 `notes/<年月>/` |

实测（都真跑）：

```
remove 237b62e16676            → 列出将移动的那篇，exit 1「确认请加 --yes」，文件仍在、仍能搜到
remove 237b62e16676 --yes      → 移到 trash/，reindex 后 search 不再命中
trash                          → 回收站：1 篇
restore 237b62e16676           → 还原回 notes/2026-12/，search 重新命中，trash 变空
remove 2026-12                 → 匹配 4 篇，列出后拒绝（一次只移一篇），一篇没动
remove zzzznotexist            → 未找到，exit 1
verify                         → 仍 4/4
```

设计取舍：**永不物理删除**。`remove` 只是挪到 `trash/`，真删由人自己在文件系统里做——符合「不删除数据」的边界。

## 2026-12-01 21:xx 按 Codex 二审（PR #4）修四处 + 补回归测试

二审打回四处，全在 `tools/kb.mjs`，逐条修完并补了 `tools/regress.mjs`（零依赖，每条都在**隔离临时库**里真跑，不碰真实库）。

| 二审意见 | 修法 | 回归用例 |
|---|---|---|
| #1 重复收编覆盖已有内容、还原路径不对 | `import` 用 `notesById()` 按 id 查重，同源再导跳过不覆盖；`remove`/`restore`/`add` 一律走 `uniquePath()`，同名退 `-2`；`remove` 把原相对路径记进 `.kb/trash-map.json`，`restore` 按记录**原位**还原 | `#1a` `#1b` `#1c` |
| #2 导出复用目录混入残留、包缺 `tags.tsv` | `export` 改为先在 `mkdtempSync` 独立 staging 生成，按 manifest 清单打包，核对归档条目数后再落到 `--out`；`tags.tsv` 进清单；新增 `assets/` 默认纳入（`--no-assets` 关闭） | `#2a` `#2b` |
| #3 敏感检查只扫正文，frontmatter 漏检 | 新增 `assertNoSecrets(doc)`，`add`/`import` 都在 `renderFrontmatter()` **之后**对整份落盘文档扫描，title/tags/source/body 全覆盖；`--force` 放行留痕 | `#3a` `#3b` |
| #4 备份入口不全 | `autoBackupOnceADay()` 补进 `import`/`remove`/`restore`（原先只有 `add`） | `#4` |

### 回归测试输出

```
node tools/regress.mjs

✅ #1a import 同一来源两次：第二次跳过，不覆盖、不新增同 ID 文件
   首导 1 篇，重导 0 篇且内容未变（同源笔记-11c8c85535e2.md）
✅ #1b remove 两次不许覆盖回收站里的旧副本
   trash 里两份都在：ccd1102fbc9b-回收站覆盖测试-ccd1102fbc9b.md / ccd1102fbc9b-回收站覆盖测试.md
✅ #1c restore 回原相对路径，且 restore→重导 后 doctor exit 0
   notes/imported/还原路径笔记-6358fca32af3.md → remove → restore 原位；重导被拒；doctor exit 0
✅ #2a 复用同一 --out 目录：只含本轮笔记，不复用残留
   两轮导出写入同一目录：manifest.notes=2、归档 5 条、含 tags.tsv、无残留
✅ #2b assets/ 默认纳入全量导出，--no-assets 可关闭
   默认带 assets（1 个），--no-assets 关闭；两次归档均含 tags.tsv
✅ #3a import：敏感值只在 frontmatter（title/tags/source）也必须整篇拒绝
   全部拒绝并留痕：title/邮箱、title/密码、tags/邮箱、tags/密码、source/邮箱、source/密码
✅ #3b add：敏感值只在 title/tags/source 也必须拒绝（含 --force 留痕放行）
   title/tags/source 三处均拒绝；--force 放行并留痕
✅ #4 add/import/remove/restore 每个入口都触发当天首次备份
   add=1、import=1、remove=1、restore=1、同日不重复

结果: 8/8 通过
```

**这套测试本身有区分度**（不是写完就绿的摆设）：同一套用例指向**修复前**那份 `kb.mjs`（本机库根目录的旧版），结果是 **1/8 通过**——`#1a` `#1c` `#2a` `#2b` `#3a` `#3b` `#4` 全红，只有 `#1b` 侥幸通过（旧版 `renameSync` 恰好没撞名）。

### 真实库（副本）上的验收

拿本机真实知识库 `E:\DSH-Workspace\KnowledgeBase`（6 篇）复制到临时目录，用新版工具跑：

```
node tools/kb.mjs verify   → 结果: 4/4 通过
node tools/kb.mjs doctor   → 笔记文件: 6  索引记录: 6
                             索引未含: 0  文件缺失: 0  已改动待重建: 0
                             结论: 索引与文件一致 (exit 0)
node tools/kb.mjs backup   → 已备份 6 篇 (4592 字节)
node tools/kb.mjs export   → 已全量导出 6 篇，归档 9 条
manifest.notes=6 assets=0 files=9，与 tar 条目 9 条一致
tar -xzf → exit 0
逐文件 SHA256 比对：源 6 个 vs 解出 6 个，mismatches: 0
```

> 同上一条注：`tar -tzf` 列表在 Windows 控制台显示乱码是 bsdtar 打印到 GBK 控制台的显示问题；从文件系统读出的解包文件名是正确中文，以解包结果 + SHA256 为准。

### 写测试时踩到的两个坑（记下来免得下次再踩）

1. `execFileSync` 成功时**只返回 stdout**，stderr 丢掉——`--force` 的「警告: 已用 --force…」写在 stderr，用它断言会永远失败。改用 `spawnSync` 同时拿 stdout/stderr。
2. 空库里 `autoBackupOnceADay()` 会（正确地）跳过——没有笔记可备份。备份用例必须先放一篇底稿进库，否则测的第一个 `add` 测的根本不是备份逻辑。

## 2026-12-01 22:xx 按 Codex 对 c6b2426 的复审再修三处 + 补强测试

二审（#138）复审 c6b2426 打回三项，并指出两处测试太弱。逐条修：

| 复审意见 | 修法 | 回归用例 |
|---|---|---|
| #1 `uniquePath` 只让文件名不同、ID 仍重复（同秒 5 次 add 得 5 文件/1 ID，doctor exit 2） | 新增 `uniqueId(seed, taken)`：id 撞了就加盐重算直到真唯一；`add` 改用它。`restore` 先按 **ID** 查冲突，冲突**默认拒绝**且回收站原件不动（不再只加 `-2` 后缀造出 2 文件/1 索引）；确要两份并存才用 `restore --new-id` 另存新 ID | `#1d` `#1e` |
| #2 导出目录仍残留（tar.gz 对了，但复用 `--out` 时 `OUT/notes`、`OUT/assets` 旧文件还在） | 读**上一轮 manifest.files**，只删「上轮列过、本轮不再产出」的文件，绝不递归删任意 `--out`；随后清掉变空的子目录。用户自己放进导出目录、不在上轮清单里的文件原样保留 | `#2c` `#2d` |
| #3 自动/手动备份都只打 `notes/`，漏 `assets/`，恢复丢附件 | 新增 `dataFiles()`（notes + assets），`autoBackupOnceADay()` 与 `cmdBackup()` 共用同一份清单，不再各写各的 | `#4b` |
| 测试 #1a 太弱：before/after 指向同一路径，真覆盖也测不出 | 在**第二次 import 之前**存下路径、SHA 与字节，重导后三者都比 | `#1a` |
| 测试 #1b 太弱：手工 copy 到 `notes/manual/` 且换了名，没构成同名冲突 | 造**真正的同名冲突**：restore 回原位后把同一份按原 trash 文件名放回回收站，再 remove，断言旧副本文件名/内容/SHA 不变且新的退到 `-2` | `#1b` |

### 回归测试输出

```
node tools/regress.mjs

✅ #1a import 同一来源两次：第二次跳过，不覆盖、不新增同 ID 文件
   首导 1 篇，重导 0 篇且内容未变（同源笔记-0962827ef425.md，SHA 重导前后一致）
✅ #1b remove 两次不许覆盖回收站里的旧副本
   同名冲突时两份都在：…（旧副本 SHA 未变）
✅ #1c restore 回原相对路径，且 restore→重导 后 doctor exit 0
✅ #2a 复用同一 --out 目录：只含本轮笔记，不复用残留
✅ #2b assets/ 默认纳入全量导出，--no-assets 可关闭
✅ #2c 导出目录也是一致快照：复用同目录 --no-assets 不留旧 notes/assets
   复用同目录 --no-assets：manifest 0/0，目录无旧 notes/assets 残留，归档 3 条（仅元数据）
✅ #2d 复用导出目录不会删掉不属于上轮清单的文件
   上轮清单之外的用户文件原样保留
✅ #3a import：敏感值只在 frontmatter（title/tags/source）也必须整篇拒绝
✅ #3b add：敏感值只在 title/tags/source 也必须拒绝（含 --force 留痕放行）
✅ #1d 同一秒连续 add 同标题同正文 5 次：5 个不同 ID，doctor exit 0
   5 次 add 得到 5 个不同 ID（0794853cf668 / 6a4ab1c3178b …），doctor exit 0
✅ #1e restore 遇到同 ID 冲突：默认拒绝且回收站原件不动，--new-id 才另存
   冲突时拒绝且原件不动（doctor exit 0）；--new-id 另存后 2 篇 2 个不同 ID
✅ #4 add/import/remove/restore 每个入口都触发当天首次备份
   add=1、import=1、remove=1、restore=1、同日不重复
✅ #4b 自动与手动备份都含 assets，解包路径与 SHA-256 一致
   手动备份 3 条、自动备份 3 条，均含 2 个附件；解包后 SHA-256 全部一致

结果: 13/13 通过
```

**区分度复核**：同一套 13 条用例指向**修复前**的 c6b2426 那份 `kb.mjs` → **9/13**，
新增的四条（`#1d` ID 唯一、`#1e` restore 冲突、`#2c` 导出目录快照、`#4b` 备份含附件）全红，
报错正是 Codex 指出的现象：

```
❌ #1d ID 仍重复：4ecefe7e3027, 4ecefe7e3027, be564c7f1c31, be564c7f1c31, be564c7f1c31
❌ #1e 同 ID 冲突时 restore 不该成功
❌ #2c 导出目录残留旧笔记 1 个：2026-12\目录快照笔记-32537b933f76.md
❌ #4b 手动备份漏了 assets/图.png：notes/2026-12/带附件备份笔记-457949b249b8.md
```

### 真实库（副本）上的验收

本机真实库 `E:\DSH-Workspace\KnowledgeBase`（6 篇）复制到临时目录后：

```
node tools/kb.mjs verify   → 4/4 通过
node tools/kb.mjs doctor   → 笔记文件: 6  索引记录: 6
                             索引未含: 0  文件缺失: 0  已改动待重建: 0  (exit 0)
node tools/kb.mjs backup   → 已备份 6 篇（共 6 个文件）
```

再往副本里加 2 个附件（一个中文名、一个在子目录）后重跑备份：

```
已备份 6 篇 + 2 个附件（共 8 个文件） -> kb-20261201-221205.tar.gz
tar -xzf → exit 0，解出 8 个文件，assets\测试图.png、assets\子目录\数据.bin 都在
逐文件 SHA-256：assets\测试图.png MATCH、assets\子目录\数据.bin MATCH
```

导出目录一致快照（同一副本、复用同一 `--out`）：

```
第 1 轮 export            → 6 篇 + 2 附件，目录 12 个文件
remove 一篇后 --no-assets → 5 篇，manifest 5/0
  清理上轮残留 3 个: notes/2026-11/…内存占用排查….md, assets/子目录/数据.bin, assets/测试图.png
第 2 轮目录实际内容       → 只剩 4 个元数据文件 + 5 篇 notes，无任何 assets/ 残留
```

## 2026-12-01 22:xx 按 Codex 复审（b432007）修导出两处 + 去写死日期

复审打回两项导出缺陷，另要求改掉测试里写死的月份：

| 复审意见 | 修法 | 回归用例 |
|---|---|---|
| **P1** 输出与源库重合会删源附件：`export --out <KB_ROOT>` 后再 `--no-assets`，源库 `assets/` 原始附件被当「上轮残留」物理删除 | 写任何东西之前先校验输出与源目录关系：`--out` 等于库根、等于/落在 `notes/`、`assets/` 里、或是库根的上级，一律**拒绝导出**。清理时再加两道闸：目标不得落进 `notes/`、`assets/`，且不得是任何活跃源文件 | `#2e` |
| **P2** 路径变体仍残留：`.\export`、`C:/.../export`、末尾反斜杠三种写法都报「已清理」但旧文件还在。原因是 `path.join` 规范化了目标，`startsWith` 却拿原始 `outDir` 比 | 所有路径先 `path.resolve`，边界判断改用 `path.relative`（`isInside()`）；删除与目录清理用同一规则；报告按**实际删除结果**输出，跳过的也列出来 | `#2f` |
| 测试写死 `2026-12`，下个月失效 | 改成从实际 `restore` 出来的路径取文件 | `#1b` |

> 修的过程中自己踩了一个坑，记下来：第一版把「不在 `KB_ROOT` 内」也当成拒绝条件，
> 结果默认导出目录（本来就在 `KB_ROOT/export/` 下）自己用不了了，`#2c`/`#2f` 立刻变红。
> 排除范围只能是 `notes/` 和 `assets/` 这两个数据目录，不能对 `KB_ROOT` 一刀切。

### 回归测试输出

```
node tools/regress.mjs

✅ #1a import 同一来源两次：第二次跳过，不覆盖、不新增同 ID 文件
✅ #1b remove 两次不许覆盖回收站里的旧副本
✅ #1c restore 回原相对路径，且 restore→重导 后 doctor exit 0
✅ #2a 复用同一 --out 目录：只含本轮笔记，不复用残留
✅ #2b assets/ 默认纳入全量导出，--no-assets 可关闭
✅ #2c 导出目录也是一致快照：复用同目录 --no-assets 不留旧 notes/assets
✅ #2d 复用导出目录不会删掉不属于上轮清单的文件
✅ #2e 危险导出目标被拒：库根、notes/、assets/ 及其子目录，源数据 SHA 不变
   4 种危险目标全部拒绝；笔记与附件 SHA 未变，库根无导出残留
✅ #2f 路径变体（相对 .\export / 正斜杠 / 末尾反斜杠）都要清理干净
   三种写法均清理干净且报告与实际一致：相对 .\export(2)、正斜杠(2)、末尾反斜杠(2)
✅ #3a import：敏感值只在 frontmatter（title/tags/source）也必须整篇拒绝
✅ #3b add：敏感值只在 title/tags/source 也必须拒绝（含 --force 留痕放行）
✅ #1d 同一秒连续 add 同标题同正文 5 次：5 个不同 ID，doctor exit 0
✅ #1e restore 遇到同 ID 冲突：默认拒绝且回收站原件不动，--new-id 才另存
✅ #4 add/import/remove/restore 每个入口都触发当天首次备份
✅ #4b 自动与手动备份都含 assets，解包路径与 SHA-256 一致

结果: 15/15 通过
```

**区分度复核**：同一套 15 条指向**修复前**的 b432007 → **13/15**，恰好只有新增的两条红：

```
❌ #2e 库根 作为 --out 未被拒绝（exit 0）
❌ #2f 相对 .\export: 残留旧笔记 1 个：2026-12\变体路径笔记-b02879004eda.md
```

### P1 现场复现与修复后对照（真实库副本）

修复前，用副本实测（`--out` 直接指库根）：

```
export --out <KB_ROOT>              → 已全量导出 1 篇 + 1 个附件
export --out <KB_ROOT> --no-assets  → 清理上轮残留 1 个: assets/原图.png
结果：!!! 源附件被物理删除 !!!
```

修复后同一操作：

```
export --out <KB_ROOT>  → exit 1
错误: 拒绝导出：--out 不能是知识库根目录本身（…）。
      那会让导出文件混进源库，复用时还会误删 notes/、assets/ 里的原始数据。
源附件仍在，SHA-256 前后一致（CDF3CEFE7EC6253D…）
```

### P2 三种路径形式（真实库副本）

```
相对 .\export   → 清理上轮残留 2 个: notes/…内存占用排查….md, assets/原图.png；assets 剩 0
正斜杠 C:/…     → 清理上轮残留 2 个: notes/…dsh-知识库选型记录….md, assets/原图.png；assets 剩 0
末尾反斜杠 …\   → 清理上轮残留 2 个: notes/…pachat-监听器….md, assets/原图.png；assets 剩 0
```

默认导出目录（`KB_ROOT/export/kb-export-<stamp>`）仍正常：`export` → exit 0。
副本上 `verify` 4/4、`doctor` exit 0。

## 2026-12-02 10:xx 按 Codex 二审（7951091）续修两处（dsh-004 收尾）

Codex 对 7951091 二审打回两处（群 #224），ZHOU #231 授权修。逐条修完：

| 二审意见 | 修法 | 回归用例 |
|---|---|---|
| #1 写删前不预检全量目标：第 763 行只跳过不安全清理项，仍可能删别的旧文件、退出 0 并发布新清单 | `export` 改为**先预检全部清理目标与写入目标**：不安全或无法确认（联接、落进源数据目录、活跃源文件、非普通文件、不在导出目录内、无法 stat）一律整体 `die`，**改动前零写入**；预检全过才进入删除/写入阶段，不再打印「跳过」 | `#2h`（三方快照不变） |
| #2 `die` 直接 `process.exit` 绕过 `finally`：拒绝后 %TEMP% 留一份含 notes/、notes.jsonl、完整归档的 staging 副本 | `die` 改为抛 `Error`；main 的 `catch` 统一设 `process.exitCode=1`（不 `process.exit`），异常展开时 `cmdExport` 的 `finally` 先把 staging 删净 | `#2i`（无残留） |

### 回归测试输出（18/18）

```
node tools/regress.mjs

✅ #2h junction 复现 B：写删前整体拒绝且三方快照不变
   二轮不安全清理、三轮不安全写入均整体 exit 1 拒绝；源库/旧导出/清单三方文件集合与 SHA 全程未变
✅ #2i 拒绝导出后 staging 临时目录无残留（die 不再绕过 finally）
   拒绝导出后无新增 kb-export-* 临时目录（finally 已清理 staging）
...（其余 16 条同前）...
结果: 18/18 通过
```

**区分度复核**：同一套 18 条指向**修复前**的 7951091 → **17/18**，只有新增的 `#2h` 红，报错正是 Codex 描述的现象：

```
❌ #2h 二轮不安全清理项未被拒绝（exit 0）：
   已全量导出 1 篇（不含附件） → …OUT
   跳过 1 个未清理: assets/original.bin（路径含目录联接/符号链接，拒绝）
```

另外直接实测 staging 残留数：修复前跑完一轮 regress，%TEMP% 下 `kb-export-*` 从 3 个涨到 4 个（每次拒绝导出漏一份）；修复后跑完仍是 4 个，不再新增。

### 真实库（副本）上的验收

```
node tools/kb.mjs verify → 结果: 4/4 通过
node tools/kb.mjs doctor → 笔记文件: 6  索引记录: 6  结论: 索引与文件一致 (exit 0)
```

本机 `E:\DSH-Workspace\KnowledgeBase\kb.mjs` 已同步同一份修复（SHA256 与 PR 内 tools/kb.mjs 一致），两份都跑 18/18。

## 还没做 / 需要 ZHOU 拍板的

1. **备份节奏**：现在是「每次写入前检查当天是否已备份」，够日常用。若要严格定时（如每天 03:00 自动跑，即使当天没写），需要装 Windows 计划任务——属于改系统设置，按铁律 3 先报 ZHOU，未擅自执行。
2. **正文未做历史版本**（只有整包备份）。若需要「每篇改动可回滚」，可加 per-note 版本目录，但会增加体积；当前按「避免复杂化」未做。
3. **图形界面/手机访问**：未做（不在本任务范围）。
4. **收编已有资料**：`import` 工具已就绪并测过 dry-run，但具体收编哪些目录属于内容决策，等 ZHOU 指范围再做，没有自行扫描全盘拉数据进来。
