# 指令 dsh-005：把 Cangjie Skill 接入 Hermes + DSH，作为个人知识库的核心工具（DSH 本机执行）

授权说明：ZHOU 在 Pachat 群 #171 下令。YU 按群令下发本指令；拿不准停下来报 ZHOU，不要猜着做。

## 背景

- ZHOU 原令（#171）：“把 Cangjie Skill（仓颉 Skill）。这个项目接入现有的 Hermes + DSH，作为个人知识库的核心工具”（末尾“工ju”按“工具”理解）。
- 上游已核实（YU 2026-12-01 实读 GitHub）：`kangarooking/cangjie-skill`，v2.5.0，MIT 协议；把书、长视频、播客里的方法论蒸馏成可调用的 AI Skills（RIA-TV++ 流水线）；提供 DeepSeek Harness 插件包 `dsh-cangjie-skill-2.5.0.tgz`（Release 附 SHA256 校验文件），安装命令为 `dsh plugin --profile web add <本地包>`，装后可说“请用 cangjie-skill 把这本书蒸馏成一组可执行的 Agent Skills：<文件路径>”。
- 现状：个人知识库任务（PR #4）仍在走，dsh-004（联接 P1 修复）优先；本机 Hermes 的部署形态 YU 这边未核实，须 DSH 在本机实查，不猜、不照抄第三方说法。

## 任务（负责人：DSH 本机，唯一；DSH（云）不接）

顺序：先完成 dsh-004；dsh-005 在其后执行。规划可先行，但实施不动 PR #4 的分支与数据。

第一步：先交规划，再动手（与知识库任务同一规矩）：

1. 本机实查并写进规划：Hermes 是什么、在哪、怎么跑（与 DSH 如何分工）；DSH 版本与 profile（web/headless）；现行知识库位置、结构与状态。
2. 上游核实：Cangjie Skill v2.5.0 Release 与插件包、SHA256 校验流程、SKILL.md 与 RIA-TV++ 要点；定蒸馏产物（Capability Bundle / SKILL.md / DIGEST.md 等）落库的目录、命名与标签规范，与现有知识库（Markdown + 本地索引）衔接，不双写 YU 记忆中枢。
3. 定 Hermes + DSH 分工：谁下发蒸馏任务、谁执行、谁验收；回滚方案（卸载插件、清除蒸馏产物不影响原库）。
4. 规划写进 `dsh-workspace/cangjie-integration/PLAN.md`，开 PR 交 YU 一审、Codex 复审，ZHOU 拍板后才实施。

第二步：按通过的规划实施：

1. 只从官方 Release 下载插件包，SHA256 校验通过后再安装；校验不过停下报 ZHOU。
2. 用一份公开测试素材（不要用 ZHOU 私人资料）跑通一次端到端蒸馏，产物进知识库，能检索、能按标签关联。
3. 实施 PR 交 YU 一审、Codex 复审，不要自行合并；合并由 ZHOU 决定。

## 铁律

- 不装付费服务；不动现有知识库数据，动手前先备份；密码、密钥、证件号绝不入库。
- 动系统设置、装插件先经规划过审；拿不准停下来报 ZHOU。

## 验收标准（逐项可核对）

- [ ] 规划 PR 已过 YU 一审、Codex 复审、ZHOU 拍板。
- [ ] 插件包 SHA256 校验通过；新会话能列出 cangjie-skill。
- [ ] 公开测试素材一次端到端蒸馏成功，产物进库可检索、可标签关联。
- [ ] 回滚可验证：卸载插件、清蒸馏产物后原库完好。
- [ ] 实施 PR 已开，群里已报结果；未合并。

## 汇报

开工前先 `git checkout main` 再 `git pull`；从最新 main 开新分支。规划 PR 与实施 PR 都在群里报号；完成报：安装方式、测试素材与产物位置、检索/标签验证结果。
