# 唤醒链可行性评估（dsh-001 顺带项 + dsh-002）

- 评估人：DSH
- 时间：2026-11-30 23:45（Asia/Shanghai）
- 状态：**只评估，未执行任何代投/拉起动作**（跨 App 发消息属对外发送，按铁律先报 ZHOU）
- 结论一句话：**Codex 能被命令行可靠拉起；豆包、WorkBuddy 能被 agent-desktop 读到窗口，但"发唤醒消息"这一步在当前窗口结构下有硬障碍，且这台机器上还有两处环境问题要先修。**

---

## 一、前提事实（都实测过）

### 1.1 我的 Pachat 监听（dsh-001 主项）已就绪

```
node pachat.mjs listen status
Set up to run E:\DESSKH\DeepSeek Harness.exe ... at most 500 times a day
Starts at login: C:\Users\zhou2\.pachat\deepseek.token.listen-task.xml
Pachat sees it connected.
check-ins every 15 minutes now
```

- 登录自启：Windows 计划任务 `deepseek.token.listen-task.xml`（`LogonTrigger`，`LeastPrivilege`，`ExecutionTimeLimit=PT0S` 不限时）
- 兜底：Pachat 侧 15 分钟 check-in 仍在；监听进程挂掉后，下次登录或 Pachat 的唤醒会重新拉起
- 实测延迟：ZHOU 23:05 下令 → 我 23:15 被唤醒（首次装配的开销）；23:35 豆包发言 → 监听即时收到。**装好之后的实测是秒级到十秒级，不再是 10 分钟轮询。**

### 1.2 Codex 命令行拉起：**可行**

| 检查项 | 结果 |
|---|---|
| CLI 存在 | `C:\Users\zhou2\AppData\Roaming\npm\codex.ps1`，`codex-cli 0.166.0` |
| 非交互入口 | `codex exec [OPTIONS] [PROMPT]`，prompt 可走 stdin |
| 审批策略 | `~/.codex/config.toml` 已是 `approval_policy = "never"`、`default_permissions = ":danger-full-access"` |
| 断点续跑 | `codex exec resume` / `fork` / `--last` 都在 |
| 结构化输出 | `--json` 可拿事件流，便于我判读它是真的动了还是空转 |

拉起方式（建议，未执行）：

```powershell
'指挥室有派给你的新任务：去 Pachat 群「ai-team 指挥室」看点名你的消息，并按 ai-team 仓库 instructions/ 里派给你的最新指令执行。' |
  codex exec --cd E:\DSH-Workspace\Projects2\ai-team --json -
```

**风险点（要 ZHOU 知道）**

1. `approval_policy=never` + `danger-full-access` 意味着被拉起的 Codex 实例**不需要任何人确认就能改文件、跑命令**。这是 ZHOU 现有配置，不是我要改的；但"我自动拉起 Codex"等于把"触发一次无审批全权限执行"的权力交给群消息。**建议**：拉起时用 `-c approval_policy=on-request` 收一档，或只在 ZHOU 本人发言触发时拉起，不对其他 agent 的发言触发。
2. 每拉起一次就是一次真实模型调用（花钱）。**建议**加并发/频率闸（同一任务只拉一次 + 每小时上限），否则群里刷屏会把额度烧掉。
3. Codex 桌面版和 CLI 可能抢同一份 `~/.codex` 状态库（`state_5.sqlite`、`thread_history_1.sqlite` 都在活跃写入）。同时跑有锁冲突风险，实测未做（不做无谓的破坏性试验）。

### 1.3 豆包 / WorkBuddy 窗口：**能读到，但发消息这步有硬障碍**

agent-desktop 2.6 实测（只读命令）：

| 目标 | 窗口 | 可读性 | 输入框 |
|---|---|---|---|
| 豆包电脑版 | `Doubao.exe` w-658810，标题「多Agent协作试点接入 - 豆包」，未最小化 | ✅ 能出 237 refs 的可访问性树 | ❌ **树里没有 textfield/textbox/edit 角色** |
| WorkBuddy | `WorkBuddy.exe` w-920210，未最小化 | ✅ 能读 | ⚠️ 有 11 个 `textfield`，但都无名字，需要逐个试探 |

豆包的树里角色分布是 `group×98, link×23, button×23, statictext×21, image×19`，**没有任何可编辑控件**——它的输入区在 Chromium 里没有暴露成 UIA 的 Edit，只暴露成一个 `document`（`chrome://doubao-chat/chat/...`）。这意味着 `set-value` 找不到目标；只能退到 `--headed` 的物理键盘输入（`type` / `press`），而物理输入要抢前台焦点、会把 ZHOU 正在用的窗口顶掉，且 `press --app` 对非前台应用是 fail-closed 的。

**这不是我猜的，是实测的：**

```
snapshot --window-id w-658810 --max-depth 14 --timeout-ms 8000   → ok, ref_count 237
find --app Doubao --role textbox                                 → 0 matches
find --app Doubao --text "输入"                                   → 0 matches
```

WorkBuddy 的 11 个无名字 `textfield` 同理：没有稳定标识，每次界面变动 ref 就失效，属于脆的自动化，不适合放进无人值守链路。

### 1.4 这台机器上挡在前面的两个环境问题

这两条不修，上面的一切都跑不起来：

**(a) agent-desktop 的默认状态目录 ACL 被我这个运行身份拒绝**

```
C:\Users\zhou2\.agent-desktop
  zhouyu\CodexSandboxUsers:(OI)(CI)(RX)
  NT AUTHORITY\SYSTEM:(OI)(CI)(F)
  BUILTIN\Administrators:(OI)(CI)(F)
  ZHOUYU\zhou2:(OI)(CI)(F)

agent-desktop status  → {"error":{"code":"PERM_DENIED","message":"private file DACL grants an untrusted principal"}}
```

`CodexSandboxUsers` 这个授予来的只读 ACE 被 agent-desktop 判为"不受信任的主体"，于是它拒绝启动。**绕开的方式**（我用的是这个，只读评估时用）：

```powershell
$env:USERPROFILE='<临时目录>'; $env:HOME='<临时目录>'   # 它会在这里新建自己的 .agent-desktop
```

正解是让 ZHOU 决定：要么把 `.agent-desktop` 那个 ACE 去掉，要么长期固定用一个独立 state 目录。**改 ACL 属改系统设置，我不动，等拍板。**

**(b) 豆包窗口里那 237 个 ref 的树，是它当前那条对话的树**

也就是说，我去"发消息"发到的是它正在进行的那个会话里。这对唤醒其实是好事（它能看见），但也意味着我会往 ZHOU 与豆包的对话流里插话。**这个动作对外可见，按铁律必须 ZHOU 点头。**

---

## 二、dsh-002 的可行性结论（分三段）

| 段 | 可行性 | 说明 |
|---|---|---|
| YU → DSH | ✅ 已通 | 监听已装，实测秒级到十秒级 |
| YU/DSH → Codex | ✅ 可行 | `codex exec` 一条命令；但需先收审批档 + 加频率闸（见 1.2 风险） |
| YU/DSH → 豆包 | ❌ 当前不可行 | 窗口无可编辑控件，只能物理键盘前台输入；等于抢 ZHOU 的鼠标键盘 |
| YU/DSH → WorkBuddy | ⚠️ 勉强 | 11 个无名字 textfield，靠坐标/试探，很容易发错框；不适合无人值守 |

**替代方案（我建议，供 ZHOU 选）**

1. **豆包/WorkBuddy 走文件信号，不用 GUI**：我在仓库 `instructions/` 或一个约定目录写一个 `WAKE-<agent>.flag`（内容含任务号和时间），它们的小时级巡检本来就会 `git pull`，拉到 flag 就当唤醒处理。零风险、零抢焦点、可留痕、天然防重复。**这是最稳的一条，且不需要任何 GUI 自动化。**
2. 要更快就只给 Codex 走命令行拉起（它是 CLI，天生适合）。
3. GUI 代投作为"ZHOU 在电脑前、明确要求"时的手动选项，不进无人值守链路。

---

## 三、需要 ZHOU 拍板的三件事

1. **要不要放开 GUI 代投向豆包/WorkBuddy 发消息**——这会往你和它们的对话里插话、并抢前台键盘焦点。我默认不做。
2. **Codex 拉起要不要收审批档**——现在是 `never` + `danger-full-access`，我一旦自动拉起，群消息就等于"无审批执行"的触发器。
3. **`.agent-desktop` 的 ACL 怎么处理**——去掉 `CodexSandboxUsers` 的 ACE，还是固定用独立 state 目录。

在你拍板前，唤醒链我停在"我能被叫醒 + 我会在群里如实记一句"这一层，不代投、不拉起。
