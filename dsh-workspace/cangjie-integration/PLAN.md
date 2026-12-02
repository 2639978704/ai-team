# 把 Cangjie Skill 接入 Hermes + DSH —— 规划（SPEC）

- 任务书：`instructions/20261201-dsh-005-cangjie-skill.md`（commit `90bd090`）
- 负责人：DSH（本机，唯一）；DSH（云）不接
- 阶段：**第一步规划**（本 PR）。通过 YU 一审、Codex 复审、合并前，**不安装插件、不蒸馏、不动 PR #4 的分支与数据**（§10 三项范围问题已由 ZHOU 2026-12-02 定案）
- 授权来源：ZHOU 在 Pachat 群 #171「把 Cangjie Skill（仓颉 Skill）这个项目接入现有的 Hermes + DSH，作为个人知识库的核心工具」，#186 给本机 DSH 完整权限。格式化为任务书由 YU 下发，但直令源头是 ZHOU
- 本轮修订（Codex 二审 #225 打回，ZHOU #231 授权修）：① §4.1 按 `kb.mjs import` 实测行为改落点（固定 `notes/imported/`），Bundle/附件方案与前置变更写清；② §6/§7/§8 改为实施前备份 + 本批新增 ID 回滚 + 实施前基线验收，不用共享标签/固定 6/6；③ §1.2 分列 DSH 产品发行版与安装目录 `version` 及各自来源，§3/§5/§10 写明 Hermes 本期读同一份产物的指针方式与验收、范围缩小列为须 ZHOU 拍板的决定
- 再修订（2026-12-02，依据 `instructions/20261202-dsh-005-decisions.md`）：§10 三项已由 ZHOU 定案（素材用上游公开示例、Hermes 范围维持缩小、profile 确认 `web`），§3/§5/§7/§8 的对应表述随之从「待拍板」改为「已定」；合并口径改为 YU 一审 + Codex 复审后合并
- 本轮再修订（Codex 二审 #239 打回）：① §1.2 改正版本——产品发行版为 `0.2.2-rc.5`（exe FileVersion / 卸载项 DisplayVersion 实测），`44.7.0` 只是安装目录 `version` 文件，不是发行号；CLI 未独立测到就不代填；② §6/§7/§8 回滚改为按基线分支（本批新装才卸载、原有保留、升级须可恢复），新增 ID 改为导入时逐篇持久记账（支持中途失败），只处置本批新建 Bundle 目录、不动同 slug 历史原件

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

### 1.2 DSH 版本与 profile（Codex 二审 #3/#239：版本分列来源，不拿安装目录 version 当发行号）

- **产品发行版（桌面端，实测）：`0.2.2-rc.5`**。两处互证：主程序 `E:\DESSKH\DeepSeek Harness.exe` 的 `FileVersion` = `0.2.2-rc.5`；Windows 卸载项 `DeepSeek Harness` 的 `DisplayVersion` = `0.2.2-rc.5`。PE 头 `ProductVersion` 为 `0.2.2.0`（四段式写法，不是另一套发行号）
- **安装目录 `version` 文件：`44.7.0`**。这是安装目录/运行时构建标记，**不是** DSH 产品发行号，对外引用版本时不得使用
- **CLI 版本：未独立测到**。本机 `dsh` 不在 PATH（直接跑报「无法识别」），本轮没有单独跑 CLI 的 `--version`；实施时装包若需 `dsh` 命令，先用绝对路径或确认 PATH，实测到再记，**不拿桌面端/运行时版本代填**
- **来源与路径边界**：`E:\DESSKH` 是安装目录，`E:\DSH-Data\Config` 是数据/配置根；两者不同。`C:\Users\zhou2\.dsh` 仍存在但不是当前 `DSH_HOME`，不得作为落点
- profiles（`E:\DSH-Data\Config\profiles\` 实测）：`desktop` / `headless` / `web` / `acp`
- 上游安装命令指定 `--profile web`，本规划沿用（插件装到 web，不动正在用的 desktop/headless）
- 陷阱：上游安装包文档里的 `~/.dsh/packages` 是旧约定。下载落点改用 `E:\DSH-Data\Config\` 下的临时目录（实施时定），不写 `C:\Users\zhou2\.dsh`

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
- Hermes 侧不复制、不双写。**本期如何读同一份产物（Codex 二审 #3）**：蒸馏产物以 Markdown 进知识库后，Hermes 若要用，只能走指针——Hermes 自带 tools 里指向同一份 `kb.mjs`（或读 `notes/` 下的 Markdown + `notes.jsonl`），**不在 Hermes 的 `%LOCALAPPDATA%\hermes\skills` 里再复制一份 SKILL.md**；本期不接执行（ZHOU 2026-12-02 已定，见 §5/§10），所以「Hermes 侧如何验收」在本期定义为：只验「产物在共享知识库里可被 DSH 检索到」这一条，Hermes 侧读取列为后续单独验收项，不冒充已完成。若日后 ZHOU 改判要本期接 Hermes，则补一条实测：在 Hermes 侧用同一 KB_ROOT 读 `notes.jsonl`/`search` 能命中本批笔记，且 Hermes skills 目录无重复副本
- 全程不碰 YU 记忆中枢的事实/决策（铁律 2）

## 4. 蒸馏产物落库规范（与现有知识库衔接，不双写）

### 4.1 目录与落点（Codex 二审 #1：按工具实际行为写，不写做不到的）

**先说实测事实**（2026-12-02，本机 DSH 实跑，不是照抄上游）：

- `kb.mjs import` 的落点是**固定** `notes/imported/`（`tools/kb.mjs` 第 926 行 `path.join(NOTES, 'imported', ...)`），**没有** `--dest`/`--dir` 参数可指定 `notes/cangjie/`。
- `import` 只收编 `walk()` 认得的 `.md/.markdown/.txt` 文本；对目录参数只遍历这些扩展名。实测一份含 `skill.md` + `data.json` + `logo.png` 的目录：`导入 1 个`，只有 Markdown 入库，`data.json` 与 `logo.png` 被跳过，`assets/` 没有新增文件。
- `import` 按 UTF-8 读全文、套 frontmatter 壳后写 `notes/imported/<slug>-<id>.md`；不复制二进制附件、不建附件引用、不保留 Bundle 原目录结构。
- 幂等靠 `id = sha1(源路径 + 原文)` 前 12 位查重（`notesById()`），重复导入跳过不覆盖；敏感信息走 `assertNoSecrets` 整篇扫描，命中即拒、不 `--force` 绕过。

**因此，原规划里的 `notes/cangjie/` 专用子目录和 `assets/cangjie/` 复制不能靠现有 `import` 直接实现。** 实施前必须二选一并列为**前置变更**：

- 方案 A（推荐，改动最小）：接受 `import` 的默认落点 `notes/imported/`，不建 `notes/cangjie/`；靠 `cangjie` 标签区分本批产物（`tags: [cangjie, howto|ref, dsh]`），Bundle 原件与二进制附件另存到知识库外一条明确路径（如 `E:\DSH-Workspace\KnowledgeBase\_cangjie-bundle\<slug>\`，不进 `notes/`），在对应笔记的 frontmatter `source` 里记该路径与原文件 SHA-256。
- 方案 B：先扩展 `kb.mjs`（新增 `import --dest <相对 notes 的子目录>` 与 `--assets` 复制/校验），单独开 PR 过审后再用于本任务。**此项属前置变更，未完成前不得在仓颉实施里假设 `notes/cangjie/` 可用。**

Bundle 与附件的保存/校验/引用规则（采用方案 A 时）：

| 产物 | 怎么进库 | 原件与附件 | 校验与引用 |
|---|---|---|---|
| Capability Bundle（单一事实源） | 编译出的每个可安装 Skill 写成一篇 Markdown，用 `import` 入库到 `notes/imported/`，打 `cangjie,ref,dsh` | Bundle 原目录与 `.cangjie/capabilities/` 原样保留在 `_cangjie-bundle/<slug>/`（库外、不进 `notes/`） | 笔记 frontmatter `source` 记原目录绝对路径；另记源码提交 `3adf9e6` 与包 SHA-256 `b565c693…`；不复制正文进库 |
| 可执行 Skill（SKILL.md） | 每篇一个 Markdown，`import` 入库，打 `cangjie,howto,dsh` | 附带的脚本/模板/图（二进制）不进 `notes/`，随 Bundle 留在库外原目录 | 笔记正文只记相对 Bundle 的引用路径与原文件 SHA-256；`search`/`tag`/`related` 能检索关联即可 |
| JSON 元数据 | 不直接入库（工具不收 `.json`）；如需入检索，实施时转成 Markdown 摘要再 `import` | 原 JSON 留在 Bundle 目录 | 摘要笔记记原 JSON 路径与 SHA-256 |

> 不改 `notes/` 与 `assets/` 的既有结构约定；不手工往 `notes/` 里拷文件，一律走 `import`（落点按上表）。产物原文若含敏感信息，仍走 `assertNoSecrets` 闸门。

### 4.2 标签扩展（在现有三类内扩，不新造维度）

- 领域：新增 `cangjie`
- 类型：蒸馏产物用 `howto`（可执行 Skill）或 `ref`（Capability Bundle / DIGEST）
- 项目/对象：`dsh` 或 `hermes`（标明面向哪个宿主）

例：`tags: [cangjie, howto, dsh]`。关联仍靠共现，不建手工双链。

### 4.3 与 Capability Bundle 的对应

上游单一事实源是 `books/<slug>/.cangjie/capabilities/`。落库时：Bundle 本体作为一篇 `ref` 笔记（记录 slug、源码提交、SHA256、能力清单），编译出的每个可安装 Skill 作为一篇 `howto` 笔记。两处都标同 slug，靠标签共现关联，不复制正文。

---

## 5. Hermes + DSH 分工（分工表待 YU/Codex 审；Hermes 范围已由 ZHOU 定案见 §10）

| 角色 | 谁 | 职责 |
|---|---|---|
| 下发蒸馏任务 | ZHOU 在 Pachat 直令；YU 格式化为任务书 | 指定测试素材（公开）、产出范围、验收标准 |
| 执行蒸馏 | DSH（本机，web profile + cangjie-skill 插件） | 装包、跑 `cangjie.py`、把产物 `import` 进知识库 |
| 验收 | YU 一审（规划与产物规范）+ Codex 复审（技术正确性）；审过按合并新规由 YU 直接合并 | 不自行合并、不自审 |
| Hermes | 本阶段**不参与执行**（ZHOU 2026-12-02 已定，见 §10） | 只在规划中确认「装了、现状、将来如何指针衔接」；不重复部署 Skill。本期只交 DSH 产物，不宣称已完成 Hermes 接入 |

理由（Codex 二审 #3 补充）：仓颉的 DSH 包是给 DSH 用的；本机实测 Hermes v0.23.5 无进程、无 OpenAI SDK（§1.1），让它参与会增加一个未验证变量。先把 DSH 这条链跑通。**「本期只交 DSH、Hermes 接入范围缩小」已由 ZHOU 于 2026-12-02 定案维持（见 §10），因此不把它当作已完成的 Hermes 接入**；若日后改判要接 Hermes，按 §3 的指针方式补实测与验收，再改本条。

---

## 6. 回滚方案（Codex 二审 #2/#239：按实施前基线与本批新增 ID 回滚，不用标签/固定 6/6）

**为什么改**：实测在本来就带 `cangjie` 标签的旧库里新增 1 篇，用 `kb.mjs tag cangjie --json` 会查到 **2 篇**（新 1 + 旧 1）。按共享标签回滚会误删旧笔记。固定 `6/6` 也不是可靠基线——实施前篇数可能已经变化。另外插件可能在实施前就已安装，回滚一律卸载会卸掉原有插件。

**实施前备份（第 0 步，先于任何安装/蒸馏）**，落到知识库外一条明确路径并保留到回滚验收通过：

- `kb.mjs backup`（整包 tar.gz，含 notes + assets），记下文件名与 SHA-256
- `kb.mjs list --limit 1000 --json` 导出**原笔记清单**（每条的 `id`、`path`、`title`）
- 对原 `notes/` 与 `assets/` 逐文件记 `SHA-256`（`Get-FileHash` 或等价），存成 `before-files.sha256`
- 记插件原状态：实施前 `web` profile 是否已装 cangjie-skill；**已装时记准确版本**（插件 `package.json` 的 `version`，或 `dsh plugin list`/`npm ls` 实测值）、启用状态，以及相关配置原件（`package.json` 的 `dsh.profile.bundles`、`cordis.patch.yml` 里该插件条目各存一份），并记 `dsh plugin --help` 的准确卸载子命令
- 记 `kb.mjs doctor` / `kb.mjs stats` 原文输出作为实施前基线（**不写死 6/6**）
- 记库外 `_cangjie-bundle/` 是否已有同 slug 目录及其清单（回滚时据此只动本批新建的）

**回滚步骤（按实施前基线分支，不无条件卸载）**：

1. **插件**：按实施前记录分三种情况——
   - 实施前**没装**：卸载本批新装的插件（`dsh plugin --profile web remove dsh-cangjie-skill`），新会话 `list skills` 不再出现 cangjie-skill
   - 实施前**已装、本批未改版本**：**保留不卸**，只确认仍在、启用状态未变
   - 实施前**已装、本批升级过**：先按实施前存的原件把原版本与原配置恢复并验证可启动；**做不到就停在安装前状态报 ZHOU，不继续回滚、不擅自卸载**
2. **清除本批蒸馏产物**：用**导入时逐篇持久记录的台账**（本批实际新增的 `id`、`path`、附件路径与 SHA-256，见 §7 第 5 步）逐篇 `kb.mjs remove <id> --yes`（进 trash，不物理删）。台账在导入当时就写、每次导入即核对，**不依赖「验证成功后补记」**，中途失败也能按已记条目回滚。**绝不用 `tag cangjie` 或固定目录批量删**——实测标签会命中旧笔记。删除后按同一份台账确认每篇都已不在 `list --json` 里
3. **恢复库外原件**：只处置**本批新建**的 `_cangjie-bundle/<slug>/` 目录或清单项与下载包（这两类不在 `notes/` 里，按实施前记录与导入台账处置）；**同 slug 的历史原件一律不动**；不碰原 `assets/`
4. **原库完好判据（用实施前基线验，不用固定 6/6）**：回滚后 `kb.mjs list --limit 1000 --json` 与实施前清单逐条一致；`before-files.sha256` 里每个原文件 SHA-256 不变、无缺失；`kb.mjs doctor` 结论仍为「索引与文件一致」且原文与基线一致；`kb.mjs stats` 篇数与基线一致；**插件状态与实施前一致**（原有插件仍在、版本未变、启用状态未变）；同 slug 的历史 Bundle 原件未变；web profile 可正常启动
5. 不动 `E:\DSH-Workspace\KnowledgeBase\kb.mjs` 本体、不动 PR #4 分支、不改 desktop/headless profile

---

## 7. 实施步骤（过审后才做，此处只列不做）

0. **实施前备份（Codex 二审 #2，先于任何安装/蒸馏）**：按 §6「实施前备份」清单做整包 `backup`、导出原笔记清单与原 `notes/`、`assets/` 逐文件 SHA-256、记插件原状态与 `doctor`/`stats` 基线；缺任一项不往下走
1. 从官方 Release 下载 `dsh-cangjie-skill-2.5.0.tgz` 与 `.sha256`，落到 `E:\DSH-Data\Config\` 下临时目录（实施时校验实际下载字节，不只看 Release 元数据 SHA）
2. 校验：`Get-FileHash -Algorithm SHA256` 与 Release 的 `b565c693…` 比对；不匹配停下报 ZHOU，绝不安装
3. `dsh plugin --profile web add <包>`；重启 web 会话，`list skills` 确认 cangjie-skill 可见（本机实测，不采信上游注册测试）
4. 用**上游仓库自带的公开示例/试点资产**做测试素材（ZHOU 2026-12-02 已定，不用任何私人材料；具体文件在实施 PR 里写明来源与 SHA）跑一次端到端蒸馏
5. 产物按 §4.1 的**实际落点**处理：`kb.mjs import` 固定写 `notes/imported/`（不是 `notes/cangjie/`），打 `cangjie` 标签；Bundle 原件与二进制附件按方案 A 存到库外 `_cangjie-bundle/<slug>/`，笔记里记路径与 SHA-256。若选方案 B（扩展工具）须先单独过审，未过不得假设 `notes/cangjie/` 可用。**每导入一篇当场把本批实际新增的 `id`、`path`、附件路径与 SHA-256 追加进台账并落盘**（库外 `_cangjie-bundle/_ledger.jsonl`，实施 PR 里放同内容副本），不等到验证成功才记账
6. 验证：`search` 能检索产物、`tag cangjie` 能列出、`related cangjie` 有共现、`doctor` 一致；**逐条核对导入台账与本批新增笔记一致**（回滚用台账，不用标签）
7. 开实施 PR（本规划 PR 的后续分支），YU 一审、Codex 复审后按合并新规合并；PR 描述里写清安装方式、素材来源与 SHA、产物位置、检索/标签结果、本批新增 ID 清单与实施前基线存放处（群已暂停，结论以仓库/PR 为准）

## 8. 验收标准（任务书四项，逐项可核对）

- [ ] 规划 PR 过 YU 一审、Codex 复审后合并（本 PR 就是这一步；§10 三项范围已由 ZHOU 定案）
- [ ] 插件包 SHA256 校验通过；新会话能列出 cangjie-skill（本机实测）
- [ ] 公开素材一次端到端蒸馏成功，产物进库可检索、可标签关联
- [ ] 回滚可验证：插件按实施前基线处置（本批新装才卸载、原有保留、升级须可恢复）、按**导入台账的本批新增 ID** 清产物后，与**实施前基线**逐条一致（清单、原文件 SHA-256、`doctor`/`stats` 原文、原插件状态与同 slug 历史原件均不变）；不写死 6/6
- [ ] 实施 PR 已开、结果记在 PR 描述里；未合并

## 9. 不做什么（明确划掉）

- 不在规划阶段装任何插件、不跑蒸馏、不开实施 PR
- 不动 PR #4（`dsh/knowledge-base`）的分支、提交、数据
- 不双写 YU 记忆中枢；不把事实/决策写进知识库
- 不装付费服务、不装 OpenAI SDK（Hermes 侧缺 SDK 属其自身配置，不在本任务范围）
- 不用 ZHOU 私人资料做测试素材
- 不自行合并任何 PR

## 10. 三项待拍板项 —— 已由 ZHOU 定案（2026-12-02）

依据：`instructions/20261202-dsh-005-decisions.md`（ZHOU 拍板，YU 落入仓库；群已暂停，后续走仓库 instructions + 巡检自取）。本节不再是待定项，实施时按下列结论执行。

1. **测试素材**：用 `cangjie-skill` 上游仓库自带的公开示例/试点资产，不用任何私人材料。
2. **Hermes 范围：维持缩小。** 本期只交 DSH；Hermes 不参与执行、不接，只保留现状确认与指针衔接，**不冒充已完成 Hermes 接入**。
3. **插件安装 profile：确认为 `web`**（上游命令指定 web；本机 desktop/headless 在用，不干扰它们）。

执行口径（同文件）：本 PR 先修完 Codex 最新一轮意见、过 Codex 复审与 YU 一审后合并；合并后按缩小范围实施，实施 PR 仍走 YU 一审 + Codex 复审，审过按合并新规直接合并；实施中遇到范围外的问题，停下在主聊天报 ZHOU。
