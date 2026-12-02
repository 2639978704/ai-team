# 知识库使用说明（README）

本机路径：`E:\DSH-Workspace\KnowledgeBase`（正文不进仓库，仓库只放工具与规范）

工具：`tools/kb.mjs` — 单文件、零依赖，Node ≥ 22.5（内置 `node:sqlite`）。
本机实测：Node `v24.21.0`，SQLite `3.53.4`，FTS5 trigram 可用。

## 30 秒上手

工具装在知识库根目录（跟着数据走，切 git 分支也不丢）：`E:\DSH-Workspace\KnowledgeBase\kb.mjs`

```powershell
cd E:\DSH-Workspace\KnowledgeBase

node kb.mjs init                                     # 初始化（已做，幂等）
node kb.mjs add --title "标题" --tags "kb,tech" --text "正文"
node kb.mjs search 关键词                            # 全文检索（中文可查）
node kb.mjs tag kb                                   # 按标签列同类
node kb.mjs related kb                               # 哪些标签常跟 kb 一起出现
node kb.mjs get <id>                                 # 取一篇全文
node kb.mjs verify                                   # 四条验收标准实跑一遍
```

仓库里的 `tools/kb.mjs` 是版本库副本（进 PR、可回滚）；本机实际调用的是根目录那份。更新工具时两份一起改。

## 常用命令

| 命令 | 作用 |
|---|---|
| `init` | 建目录 + 首次建索引（幂等） |
| `add --title T [--tags a,b] [--source S] (--text T \| --file F \| 管道)` | 存入一篇；自动扫敏感信息并拒绝入库 |
| `search <词> [--tag T] [--limit N] [--json]` | 全文检索；中文短语走 FTS5 trigram，少于 3 字自动退化为 LIKE |
| `tag <标签>` / `tags` / `related <标签>` | 标签归类与共现关联 |
| `get <id\|路径片段>` | 打印全文 |
| `list [--limit N]` | 最近更新 |
| `import <目录\|文件> [--tags a,b] [--dry-run]` | 批量收编已有 md/txt（不改原件，复制进 `notes/imported/`） |
| `remove <id\|路径> [--yes]` | 移到回收站 `trash/`（**不删除**，可 restore 还原；不加 `--yes` 只预览） |
| `trash` | 列出回收站里的笔记 |
| `restore <文件名\|id> [--new-id]` | 从回收站**原位**还原。同 ID 已存在时默认**拒绝**（原件留回收站）；要两份并存加 `--new-id` 另存新 ID |
| `reindex` | 从 Markdown 重建索引（删库也不丢数据） |
| `export [--out DIR] [--no-assets] [--json]` | 全量导出：Markdown + `notes.jsonl` + `manifest.json` + `tags.tsv` + `assets/` + `tar.gz` |
| `backup [--keep N]` | 打包备份 **notes + assets**，默认保留 14 个 |
| `doctor` | 索引与文件一致性自检（不一致时退出码 2） |
| `stats` | 篇数、字符数、索引大小、备份数 |
| `verify` | 四条验收标准自动自测（用临时数据，测完清理） |

回归测试：`node tools/regress.mjs [--keep] [--kb <另一份 kb.mjs>]` —— 18 条用例覆盖重复收编/还原路径、ID 唯一性、导出 staging 与目录快照、危险导出目标、路径变体、敏感检查全字段、四个备份入口、备份含附件并校验 SHA-256、目录联接写删前整体拒绝（`die` 不再绕过 `finally`、拒绝后无 staging 残留），全部在隔离临时库里真跑。`--keep` 保留现场，`--kb` 可指向别的副本做对照。

## 日常用法

```powershell
# 存一篇网页剪藏（正文从管道进来）
Get-Content .\clip.md -Raw | node kb.mjs add --title "某篇教程" --tags "tech,howto" --source "https://example.com/x"

# 收编一整个已有序言
node kb.mjs import E:\某个文档目录 --tags "imported,tech" --dry-run   # 先看会导什么
node kb.mjs import E:\某个文档目录 --tags "imported,tech"
```

## 设计要点

- **正文是唯一事实来源**：`.kb\index.db` 随时可删，`node kb.mjs reindex` 全量重建（已实测）。
- **中文检索**：FTS5 的 `unicode61` 不切中文，故用 `trigram`；trigram 要求 ≥3 字符，短词在 `search` 里自动退化为 `LIKE`。
- **敏感信息闸门**：`add`/`import` 命中私钥、`sk-`、`ghp_`、`AKIA`、身份证、手机号、邮箱、明文密码即拒绝（`--force` 可覆盖，会留痕）。凭据只记「存放处」。检查扫的是**整份落盘文档**（frontmatter 的 title/tags/source 也在内），不只扫正文。
- **ID 真唯一**：`add` 生成的 id 若与库中已有冲突就加盐重算，同秒连续 add 同标题同正文也不会撞（不再只靠文件名 `-2` 后缀遮住重复 ID）。`restore` 还原前按 ID 查冲突，冲突默认拒绝、原件留回收站。
- **不覆盖已有数据**：`import` 按 id 查重，同源再导跳过；`add`/`remove`/`restore` 目标重名时退到 `-2`、`-3`，绝不静默盖掉。
- **每日自动备份**：`add`/`import`/`remove`/`restore` 四个会改库的入口，写盘前若当天没备份就先打一包到 `backups\`，保留最近 14 个。自动与手动备份**都包含 `notes/` + `assets/`**，恢复不会丢附件。
- **导出是一致快照，且不会碰源库**：`export` 先在独立 staging 生成、核对归档条目数与 manifest 一致后才落到 `--out`；复用同一 `--out` 时只清理**上一轮 manifest 列过、本轮不再产出**的文件，不会碰你放在该目录里的其他东西。`--out` **不能**是库根、`notes/`、`assets/` 或库根的上级（这些会被拒绝），否则清理会误删源数据；所有路径先 `path.resolve` 再按真实路径关系判断，`.\export`、正斜杠、末尾反斜杠三种写法都按同一规则处理。
- **零常驻进程**：不是服务，不占后台；要更勤的备份节奏需装计划任务（系统改动，先报 ZHOU）。
- **不直接删数据**：`remove` 只把文件挪进 `trash/`，`restore` 能挪回来；物理删除永远由人自己动手。误 `import` 进来的一批资料可以逐篇 `remove` 清掉，不碰原件。

## 恢复

```powershell
tar -xzf E:\DSH-Workspace\KnowledgeBase\backups\kb-20261201-221205.tar.gz -C E:\恢复目标
node kb.mjs reindex
```

备份包内同时有 `notes/` 和 `assets/`，解到恢复目标后整棵目录搬回即可，附件不会丢。

> 2026-12-01 修过一个真缺陷：旧版打包器把 UTF-8 文件名直接塞进 ustar `name` 字段，Windows 的 `bsdtar` 按 GBK 解，中文名乱码、甚至有文件解不出来。现在非 ASCII 名一律带 PAX 扩展头声明 UTF-8。**2026-12-01 之前生成的旧备份包仍有此问题**，需要的话用 `tar --format=pax` 或 7-Zip 手工解。详见 `SELFTEST.md`。
>
> 另注：**c6b2426 及更早的备份包只含 `notes/`，不含 `assets/`**（二审 #3 指出的缺陷）。要恢复附件得从当时的数据目录另取，或换用 c6b2426 之后生成的包。

## 与 YU 记忆中枢的划界

资料型内容（操作步骤、踩坑、参考、链接、代码片段）进本知识库；
事实与决策（谁定了什么、排期、承诺）以 YU 为准，本库只放指针，不双写。
