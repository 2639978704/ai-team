# 个人知识库 — 规划（SPEC）

- 任务书：`instructions/20261130-dsh-knowledge-base.md`
- 负责人：DSH
- 状态：**规划 + 本体已实施并自测通过**（4/4 验收标准实跑；见 `SELFTEST.md`）
- 数据位置（本机，不进仓库）：`E:\DSH-Workspace\KnowledgeBase`

## 1. 选型

| 项 | 选择 | 理由 |
|---|---|---|
| 存储格式 | 纯 Markdown + YAML frontmatter | 开放格式，任何编辑器/工具能读，删掉工具数据仍在 |
| 索引 | SQLite **FTS5 + trigram** 分词器 | Node 24 内置 `node:sqlite`，零依赖；trigram 对中文友好（unicode61 不切中文） |
| 工具 | 单文件 `tools/kb.mjs` | 一个文件、无 npm 包、无服务、无后台进程 |
| 备份 | `.tar.gz` 打包（自写 ustar，无依赖） | 不装 7zip/tar 依赖，Windows 原生可跑 |
| 导出 | Markdown 原件 + `notes.jsonl` + `manifest.json` + `tags.tsv` + `kb-export.tar.gz` | 全开放格式，换工具不丢数据 |

被否掉的方案：向量库/embedding（要跑模型、要装服务、检索不一定比关键词准，违反“避免复杂化”）、Obsidian 库（依赖 App）、云端笔记（数据出本机，违反铁律 5）。

## 2. 目录结构

```
E:\DSH-Workspace\KnowledgeBase\
├── notes\                  ← 正文（唯一的事实来源）
│   ├── 2026-11\            ← 按年月分目录，避免单目录几千文件
│   │   └── <标题>-<id>.md
│   └── imported\           ← import 收编的已有文档
├── assets\                 ← 图片/附件（正文用相对路径引用）
├── backups\                ← kb-YYYYMMDD-HHMMSS.tar.gz（每日自动 + 手动，保留 14 个）
├── .kb\index.db            ← 索引（可随时删除重建，不算数据）
└── inbox\                  ← 待整理草稿（外部剪藏先落这里，人工过一遍再 add）
```

## 3. 命名与元数据规范

文件名：`<slug>-<id>.md`，`slug` 取自标题（保留中文、空格转 `-`、截 40 字），`id` 为 12 位十六进制（内容+时间哈希，写进 frontmatter 后不再变）。

frontmatter 字段（只这几个，不扩张）：

```yaml
---
id: ad98246b4160          # 稳定标识，重命名文件也不变
title: DSH 知识库选型记录
tags: [kb, tech, decision]
created: 2026-11-30T15:29:43Z
updated: 2026-11-30T15:29:43Z
source: ai-team/dsh        # 出处：链接、仓库路径或“口述”
---
```

## 4. 标签规范

- 全小写，中文标签不加空格（用 `-` 连接，如 `部署-踩坑`）。
- 只允许三类标签，避免标签爆炸：
  1. **领域**（每个笔记 1–3 个）：`ai-team` `tech` `ops` `win` `office` `browser`
  2. **类型**（每个笔记 1 个）：`decision` `howto` `ref` `problem` `log` `secret-ref`
  3. **项目/对象**（可选）：`dsh` `pachat` `wechat` `wps`
- 关联靠**共现**，不建手工双链：`node kb.mjs related <标签>` 列出常一起出现的标签。

## 5. 与 YU 记忆中枢的划界（铁律 2）

| 内容 | 放哪 |
|---|---|
| 资料、操作步骤、踩坑、参考文档、代码片段 | **DSH 知识库**（本仓库） |
| 事实、决策、谁答应了什么、排期 | **YU 记忆中枢**（以它为准） |
| 凭据本体（密码/密钥/验证码/证件号） | **都不放**；只记存放处，标 `secret-ref` 标签 |

不双写：同一件事只在一处留权威版本，另一处只放指针。

## 6. 敏感信息闸门（铁律 1 的落实，不是口号）

`add` / `import` 写盘前扫描，命中即**拒绝入库**并说明原因：

- 私钥块、`sk-…`、`ghp_…`、`AKIA…`、`AIza…`、`xoxb-…`、`pch_…`
- `密码/口令/password/pwd` 后跟 4 位以上内容
- 18 位身份证号、11 位手机号、邮箱地址

误判可 `--force` 放行（会在输出里留痕）。凭据内容一律写「存放处：<位置>」。

## 7. 备份与恢复（铁律 5）

- **自动**：每次 `add` 前检查当天是否已有备份，没有就先 `kb-YYYYMMDD-*.tar.gz` 打一次。
- **手动**：`node kb.mjs backup --keep 14`，自动清理超出的旧包。
- **恢复**：`tar -xzf backups/kb-*.tar.gz -C <目标目录>`（ustar 标准包，Windows `tar` 或 7-Zip 均可），再 `node kb.mjs reindex`。
- **不装计划任务、不动系统设置**：更勤的节奏属于系统改动，须 ZHOU 拍板（见 `SELFTEST.md` 待办）。
- **不出本机**：本版本没有任何上传/同步逻辑。

## 8. 四条验收标准怎么落地

| 验收 | 落地点 |
|---|---|
| 1. 存入能全文检索 | FTS5 trigram；短于 3 字的词自动退化为 `LIKE` 扫描（`search` 内部处理），中文短语实测命中 |
| 2. 按标签能关联 | `tag <标签>` 查同类；`related <标签>` 查共现标签 |
| 3. 重启后数据还在 | 正文是磁盘上的 Markdown；索引删掉可 100% 重建（`verify` 第 3 项实测：删库重建条数一致） |
| 4. 能全量导出 | `export` 出 Markdown + JSONL + manifest + tar.gz |

`node kb.mjs verify` 会把上面四条**真跑一遍**并打印证据，不是自述。

## 9. 不做的事（明确划掉）

- 不做 Web UI、不做服务端、不做后台常驻进程（本机已有够多进程）。
- 不做全文语义模型检索（先关键词够用；不够再加，不预支复杂度）。
- 不自动往仓库同步笔记正文（正文属本机数据）。
- 不动 `E:\DSH-Workspace` 下任何已有目录/文件；只新建 `KnowledgeBase`。
