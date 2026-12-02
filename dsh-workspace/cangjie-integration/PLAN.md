# 把 Cangjie Skill 接入 Hermes + DSH —— 规划（SPEC）

- 任务书：`instructions/20261201-dsh-005-cangjie-skill.md`（commit `90bd090`）
- 负责人：DSH（本机，唯一）；DSH（云）不接
- 阶段：**第一步规划**（本 PR）。通过 YU 一审、Codex 复审、ZHOU 拍板前，**不安装插件、不蒸馏、不动 PR #4 的分支与数据**
- 授权来源：ZHOU 在 Pachat 群 #171「把 Cangjie Skill（仓颉 Skill）这个项目接入现有的 Hermes + DSH，作为个人知识库的核心工具」，#186 给本机 DSH 完整权限。格式化为任务书由 YU 下发，但直令源头是 ZHOU

## 0. 一句话结论

仓颉 Skill v2.5.0 官方提供了 **DeepSeek Harness 专用插件包**（`dsh-cangjie-skill-2.5.0.tgz`，带 SHA256），可装进 DSH 的 `web` profile；本机 Hermes 确实存在但当前无进程、无 OpenAI SDK。规划的核心不是「装个插件」，而是定清楚：装哪里、蒸馏产物落在知识库的哪、谁下发谁执行谁验收、怎么回滚，全部先过审再动手。

---

## 1. 本机实查（2026-12-02，DSH 本机实测，不照抄第三方说法）

### 1.1 Hermes 是什么 / 在哪 / 怎么跑

| 项 | 实测值 |
|---|---|
| 程序 | `E:\HermesAgent\data\bin\hermes.exe` |
| 版本 | Hermes Agent v0.23.5 (2026.9.24) |
| 安装目录 | `E:\HermesAgent\app`（完整源码树：agent / gateway / skills / plugins / cron / provider 等） |
| 运行时 | Python 3.14.9 |
| OpenAI SDK | **Not installed** |
| 配置/数据目录 | `%LOCALAPPDATA%\hermes`（SOUL.md、skills、sessions、memories、cron、hooks 等）与 `E:\HermesAgent\data`（同类 + gateway/pairing/pending_messages） |
| 当前进程 | **无 Hermes 常驻进程**（查询到的 DeepSeek Harness / PowerShell 是当前工具链，不是 Hermes） |
| 与 DSH 的关系 | 两套独立 Agent：Hermes 有 `integrations/dsh-automation` 目录，DSH 侧通过 MCP/Skills 调用；都由 YU 在全局工作模式里统一协调（见 `$DSH_HOME/AGENTS.md`）。两者不是同一进程、不共享会话 |

要点：Hermes 是「装了、但此刻没在跑」的状态。它的 skills 目录（本机 `%LOCALAPPDATA%\hermes\skills` 与 `E:\HermesAgent\data\skills`）和 DSH 的 skills 目录（`E:\DSH-Data\Skills-MCP`）是两套，**仓颉的 DSH 插件包装进 DSH，不是装进 Hermes 的 skills 目录**。

### 1.2 DSH 版本与 profile

- 安装：`E:\DESSKH`；数据根 `DSH_HOME=E:\DSH-Data\Config`
- profiles：`desktop` / `headless` / `web` / `acp`
- 上游安装命令指定 `--profile web`，本规划沿用（插件装到 web，不动正在用的 desktop/headless）
- 陷阱：DSH_HOME 已迁到 `E:\DSH-Data\Config`，而上安装包文档里的 `~/.dsh/packages` 是旧约定。下载落点改用 `E:\DSH-Data\Config\` 下的临时目录（实施时定），不写 `C:\Users\zhou2\.dsh`

### 1.3 现行知识库位置、结构与状态

- 根目录：`E:\DSH-Workspace\KnowledgeBase`（本机数据，不进仓库）
- 结构：`notes/`（正文，6 篇）/ `assets/` / `inbox/` / `templates/` / `trash/` / `backups/`（5 个）/ `.kb/index.db`
- 工具：`kb.mjs`（与仓库 `dsh-workspace/knowledge-base/tools/kb.mjs` 同 SHA256）
- 现状实测：`doctor` = 笔记 6 / 索引 6，未索引 0、缺失 0、待重建 0，结论「索引与文件一致」；`stats` = 6 篇、正文 3033 字符、5 个备份
- 规范：见 `dsh-workspace/knowledge-base/PLAN.md` 的命名（`<slug>-<id>.md`）、标签（领域/类型/项目三类）、frontmatter 六字段、YU 记忆中枢划界、敏感闸门

---

## 2. 上游核实（2026-12-02，实读 GitHub Release API）

来源：https://api.github.com/repos/kangarooking/cangjie-skill/releases/tags/v2.5.0 （MIT，v2.5.0，2026-08-30 发布、2026-09-13 补包，源码提交 `3adf9e6`）

| 资产 | 文件名 | SHA256（API digest 与 Release 正文一致） |
|---|---|---|
| DSH 插件包 | `dsh-cangjie-skill-2.5.0.tgz` | `b565c693eaf7bc24f09bde5df15e1c7e63fee504773f98288e909e7b3086ddbd` |
| 插件包校验文件 | `dsh-cangjie-skill-2.5.0.tgz.sha256` | `9cecbacbae5143dac40ba14614818210c240670167c4b1c19902b39a18da59ce` |
| 通用 Skill ZIP | `cangjie-skill-2.5.0.zip` | `c08bd78239fde0593dffdd5c315f9eceb59c22872baa5df54d34798449070906` |

- 安装命令（官方）：`dsh plugin --profile web add <dsh-cangjie-skill-2.5.0.tgz>`；装后重启宿主，再说「请用 cangjie-skill 把这本书蒸馏成一组可执行的 Agent Skills：<文件路径>」
- 方法论：Capability Bundle 单一事实源（`books/<slug>/.cangjie/capabilities/`）、single / compact pack 双输出、统一 CLI `scripts/cangjie.py`（doctor / compile / eval / rollback 等）、确定性缓存与回滚
- **上游验证边界（如实记录，不夸大）**：Release 明写「本机未提供 `dsh` 命令，未重复真实 Harness 宿主安装，不把注册测试等同于宿主实测」。即上游只做了包内 26 项 Python 回归 + 4 项 Node 注册/资源定位测试 + `cangjie.py doctor`，**没有在真实 DSH 宿主里跑通过**。所以本规划的「新会话能列出 cangjie-skill」必须在实施阶段本机实测，不能拿上游结论替代

---

## 3. 要接成什么样（目标形态）

- 在 DSH 的 `web` profile 安装 `dsh-cangjie-skill` 插件；新会话能识别并调用 `cangjie-skill`
- 蒸馏产物（Capability Bundle / SKILL.md / DIGEST.md 等）作为**资料型内容**进现有知识库，走 `kb.mjs` 的 `add`/`import`，可被 `search` 全文检索、可按 `tag`/`related` 关联
- Hermes 侧不复制、不双写；若将来要 Hermes 也用，走「读同一份知识库 + 各自 Skill 目录」的指针方式，不复制事实
- 全程不碰 YU 记忆中枢的事实/决策（铁律 2）

## 4. 蒸馏产物落库规范（与现有知识库衔接，不双写）

### 4.1 目录

```
E:\DSH-Workspace\KnowledgeBase\
├── notes\
│   └── cangjie\                 ← 新增：蒸馏产物专用子目录
│       └── <slug>-<id>.md       ← 每本/每个能力包一篇，沿用现有命名
├── assets\cangjie\              ← 蒸馏附带的脚本/模板/图（如有）
└── （其余 notes/ assets/ inbox/ 结构不变）
```

用 `kb.mjs import` 收编蒸馏输出目录，不手工往 `notes/` 里拷。产物原文若含敏感信息，走 `assertNoSecrets` 闸门（与知识库现有规则一致），命中即拒、不 `--force` 绕过。

### 4.2 标签扩展（在现有三类内扩，不新造维度）

- 领域：新增 `cangjie`
- 类型：蒸馏产物用 `howto`（可执行 Skill）或 `ref`（Capability Bundle / DIGEST）
- 项目/对象：`dsh` 或 `hermes`（标明面向哪个宿主）

例：`tags: [cangjie, howto, dsh]`。关联仍靠共现，不建手工双链。

### 4.3 与 Capability Bundle 的对应

上游单一事实源是 `books/<slug>/.cangjie/capabilities/`。落库时：Bundle 本体作为一篇 `ref` 笔记（记录 slug、源码提交、SHA256、能力清单），编译出的每个可安装 Skill 作为一篇 `howto` 笔记。两处都标同 slug，靠标签共现关联，不复制正文。

---

## 5. Hermes + DSH 分工（待 YU/Codex 审、ZHOU 拍板）

| 角色 | 谁 | 职责 |
|---|---|---|
| 下发蒸馏任务 | ZHOU 在 Pachat 直令；YU 格式化为任务书 | 指定测试素材（公开）、产出范围、验收标准 |
| 执行蒸馏 | DSH（本机，web profile + cangjie-skill 插件） | 装包、跑 `cangjie.py`、把产物 `import` 进知识库 |
| 验收 | YU 一审（规划与产物规范）+ Codex 复审（技术正确性）；合并由 ZHOU 终审 | 不自行合并、不自审 |
| Hermes | 本阶段**不参与执行** | 只在规划中确认「装了、现状、将来如何指针衔接」；不重复部署 Skill |

理由：仓颉的 DSH 包是给 DSH 用的；Hermes 当前无进程、无 OpenAI SDK，让它参与会增加一个未验证变量。先把 DSH 这条链跑通，Hermes 衔接作为可选后续单列。

---

## 6. 回滚方案（可验证）

1. **卸载插件**：`dsh plugin --profile web remove dsh-cangjie-skill`（实施时以 `dsh plugin --help` 的准确子命令为准）；新会话 `list skills` 不再出现 cangjie-skill
2. **清除蒸馏产物**：按 `tags: [cangjie]` 列出笔记 → 逐篇 `kb.mjs remove <id> --yes`（进 trash，不物理删），确认 `notes\cangjie\` 清空、`kb.mjs doctor` 回到 6/6
3. **原库完好判据**：回滚前后 `kb.mjs stats` 篇数、`doctor` 结论、原有笔记 SHA-256 一致；插件卸载前后 web profile 可正常启动
4. 不动 `E:\DSH-Workspace\KnowledgeBase\kb.mjs` 本体、不动 PR #4 分支、不改 desktop/headless profile

---

## 7. 实施步骤（过审后才做，此处只列不做）

1. 从官方 Release 下载 `dsh-cangjie-skill-2.5.0.tgz` 与 `.sha256`，落到 `E:\DSH-Data\Config\` 下临时目录
2. 校验：`Get-FileHash -Algorithm SHA256` 与 Release 的 `b565c693…` 比对；不匹配停下报 ZHOU，绝不安装
3. `dsh plugin --profile web add <包>`；重启 web 会话，`list skills` 确认 cangjie-skill 可见（本机实测，不采信上游注册测试）
4. 用一份**公开**测试素材（不用 ZHOU 私人资料；实施前报 YU 确认具体素材）跑一次端到端蒸馏
5. 产物 `kb.mjs import` 进 `notes\cangjie\`，打 `cangjie` 标签
6. 验证：`search` 能检索产物、`tag cangjie` 能列出、`related cangjie` 有共现、`doctor` 一致
7. 开实施 PR（本规划 PR 的后续分支），YU 一审、Codex 复审，ZHOU 拍板后合并；群里报安装方式、素材与产物位置、检索/标签结果

## 8. 验收标准（任务书四项，逐项可核对）

- [ ] 规划 PR 过 YU 一审、Codex 复审、ZHOU 拍板（本 PR 就是这一步）
- [ ] 插件包 SHA256 校验通过；新会话能列出 cangjie-skill（本机实测）
- [ ] 公开素材一次端到端蒸馏成功，产物进库可检索、可标签关联
- [ ] 回滚可验证：卸载插件、清蒸馏产物后原库 6 篇 / doctor 6/6 完好
- [ ] 实施 PR 已开、群里已报结果；未合并

## 9. 不做什么（明确划掉）

- 不在规划阶段装任何插件、不跑蒸馏、不开实施 PR
- 不动 PR #4（`dsh/knowledge-base`）的分支、提交、数据
- 不双写 YU 记忆中枢；不把事实/决策写进知识库
- 不装付费服务、不装 OpenAI SDK（Hermes 侧缺 SDK 属其自身配置，不在本任务范围）
- 不用 ZHOU 私人资料做测试素材
- 不自行合并任何 PR

## 10. 待拍板项（本 PR 需要 YU/Codex/ZHOU 定）

1. 测试素材用哪份公开资料（建议从 `cangjie-skill` 仓库自带的公开示例/试点资产里选，不用私人材料）
2. Hermes 是否本阶段就要接（本规划默认「不参与执行，仅确认现状与指针衔接」）
3. 插件安装 profile 是否确认为 `web`（上游命令指定 web；本机 desktop/headless 在用，避免干扰）
