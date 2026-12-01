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

## 还没做 / 需要 ZHOU 拍板的

1. **备份节奏**：现在是「每次写入前检查当天是否已备份」，够日常用。若要严格定时（如每天 03:00 自动跑，即使当天没写），需要装 Windows 计划任务——属于改系统设置，按铁律 3 先报 ZHOU，未擅自执行。
2. **正文未做历史版本**（只有整包备份）。若需要「每篇改动可回滚」，可加 per-note 版本目录，但会增加体积；当前按「避免复杂化」未做。
3. **图形界面/手机访问**：未做（不在本任务范围）。
4. **收编已有资料**：`import` 工具已就绪并测过 dry-run，但具体收编哪些目录属于内容决策，等 ZHOU 指范围再做，没有自行扫描全盘拉数据进来。
