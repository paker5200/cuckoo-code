# Cuckoo Code Flash — 定制改动说明（合并上游必读）

> 本文件记录本项目相对上游 (wangyongpeng90/cuckoo-code) 的**全部定制改动**。
> 当上游更新、需要把定制合并到新版时，**先读本文件**，按"合并指南"操作。

---

## 一、定制版基本信息

| 项 | 值 |
|---|---|
| 定制版名称 | Cuckoo Code Flash |
| 基于上游版本 | 0.9.4（已合并） |
| 起点锚点 tag | flash-v0.8.7（**永远不动**，记录最初从哪个上游版本分叉） |
| 当前基线 tag | flash-v0.9.4（指向 c78f177，不移动） |
| 定制开发分支 | flash-dev |
| 上游仓库 | https://github.com/wangyongpeng90/cuckoo-code |
| 上游最新版本 | 0.9.4（已合并；上游提交 a1e562b4f3713977c10cb76e6e06b8b87dfb9f72） |
| 原作者本地快照 | `F:\deepseek\cuckoo-code-upstream-v0.9.4`（**目录名必须与快照内 `package.json` 的 `version` 一致**，当前 0.9.4） |
| 本 fork 仓库 | https://github.com/paker5200/cuckoo-code |
| 定制目的 | ①新增"自动开启新对话"上下文策略 ②改名为独立应用，与原版并存 ③（已移除）ChatGPT「持续工作」机制 |

> **tag 策略说明**：
> - `flash-v0.8.7` = 起点锚点，永远不动。回答"从哪个版本开始分叉"。
> - `flash-vX.Y.Z` = 当前基线，每次合并上游后新增（不是移动）。回答"当前定制版基于哪个上游版本"。
> - 正式发布时另打 `flash-release-X.Y.Z`，与基线 tag 区分（基线可能在合并后打，发布一定在打包完打）。

> **原作者本地快照维护规则（必须遵守）**：
> - 快照目录名必须与快照内 `package.json` 的 `version` 完全一致（当前 `cuckoo-code-upstream-v0.9.4` ↔ `0.9.4`）。严禁"目录名是旧版本号、内容已是新版本"的状态。
> - 上游出新版本时：先安全备份旧目录（命名为 `cuckoo-code-upstream-vX.Y.Z-backup-YYYYMMDD`，用移动/复制完成，不递归删除）；**目录改名与内容更新必须在同一次操作里完成**。
> - 改名后必须同步更新：两个合并话术模板（`F:\deepseek\合并话术模板.txt` 与 `C:\Users\Administrator\Desktop\合并话术模板.txt`）中的"原作者本地路径"、本表"原作者本地快照"行，以及本文件其他提到该路径的位置。
> - 两个模板内容必须逐字一致，改完用 `sha256sum` 校验两份一致。
> - 本规则只约束"当前路径"，历史记录里作为过去版本名出现的文字不必篡改。

---

## 二、定制功能清单

### 功能 1：新增「自动开启新对话」上下文策略（核心新功能）

原来只有"自动压缩"一个开关。现改为**三选一**：
- 关闭
- 自动压缩（保留摘要，原功能）
- 自动开启新对话（不压缩，靠「项目进度」文件夹承接上下文）

#### 行为 A：保存策略为"自动开启新对话"时（立即发生）

1. **立即检查/创建** 项目目录下的「项目进度」文件夹（缺文件则按 v4 模板补齐，已存在不覆盖）
2. **弹窗告知**文件夹路径和创建结果
3. 此时**不向对话发任何消息**（因为用户往往还没发布任务）

#### 行为 B：用户发布任务后（AI 完成一轮回复时）

4. 系统**注入一次** v4 引导消息：从最早的用户明确任务形成 GOAL 草案/定稿和 STATUS 目标锚点，维护唯一当前任务、具体下一步、有序待办、阻塞 / 挂起及当前里程碑完成短摘要。
5. 引导**每个项目目录只注入一次**：用 localStorage 的 cuckoo-progress-guided-dirs 记录已引导目录；投递失败恢复 pending 标志，成功后才标记 guided。
6. 已注入 RULES 时不得重读；只有确实未注入且引导消息不足以判断规则时才允许本次读取一次。没有明确任务时不写目标、不自行找活。

#### 行为 C：token 超阈值时

7. **先归档再切换**：发送 v4 归档指令，首轮即超阈值也会补 GOAL/锚点；STATUS 常态 ≤70 行、≤1800 字符，RULES+STATUS ≤4800 字符。
8. 归档发送前订阅 task idle，`afterSent` 同步记录 `taskIdleSeq` 并启动 300000ms 计时；只接受其后更大的 idle 序号。观察到新 idle 才传 `archived`，超时/异常传 `stale`。
9. 最多 5 次投递、间隔 10 秒；全部失败仍中止，不导航，并恢复本次清除的 pending guide。归档期间不并发首次引导，也不重复触发压缩/新对话。
10. 归档结束后检查/创建五文件并开新对话；`archived` 明确“本次进度已归档”，`stale` 明确“可能使用上次进度”，不伪报成功。
11. 自动初始化项目时，`extraPrompt` 交给 `buildPrompt()` 统一组装；最后依次是完整性检查、项目进度正文、结构化结束标记，不再由 `sendSystemPrompt()` 末尾重复拼接。

#### 记忆优化：新对话“信任完整注入、从断点继续”

- RULES+STATUS 只在初始化、新对话或显式提示词重建时读取注入，不新增每轮缓存或提醒。
- STATUS 常态 ≤1800 字符且 ≤70 行，RULES+STATUS ≤4800；6000 仅是原始单文件异常防御阈值，不再头部截断冒充完整。
- 注入状态为 `complete | degraded | read-required`；关键小节完整保留，无法保留时只要求补读一次 STATUS。
- 完整或无需补读的 degraded 注入不重读 RULES/STATUS，不通读 GOAL/LOG/DECISIONS；已完成项不复查、不重跑。
- 默认不做 git 检查；仅结束标记缺失、关键字段缺失、下一步依赖工作区或记录冲突时做最小定位读取/检查。

「项目进度」v4 五文件结构：
    项目进度/
    ├── RULES.md      精简接续规则
    ├── STATUS.md     目标锚点、里程碑、当前任务、下一步、待办、阻塞 / 挂起
    ├── GOAL.md       原始完整目标 / 交付物 / 验收标准 / 边界
    ├── DECISIONS.md  重要决策（有取舍才追加）
    └── LOG.md        工作流水（只追加，按需定位）

补充说明：
- 不自动覆盖、迁移或删除用户已有进度文件及旧资料。
- `src/overlay/progress-handoff.ts` 提供首次引导/归档纯文案和可测试的 post-send idle 等待器。
- 不恢复自动唤醒、每轮持续工作提醒或强制 AI 不许停止的机制。

### 功能 2：改名 Cuckoo Code Flash（与原版并存）

- 安装目录、用户数据目录、单实例锁全部独立
- 可与原版 Cuckoo Code 同时安装、同时运行
- 自动更新源改为本 fork (paker5200/cuckoo-code)

### 功能 3：~~ChatGPT「持续工作」机制~~（v0.9.3 已移除）

> **2026-11-25 决定移除。** 实测这套机制在 ChatGPT 上"并不好用，还不如原版"：
> 自动唤醒 + 每轮提醒会把 AI 推成"为了不停而不停"，在压缩混淆代码上能连续扫 6 遍全文件
> （真实事故：90 轮工具调用、23 次唤醒不收敛，用户看了一晚上没结果）。
>
> **已删除**（约 1500 行）：
> - `src/infra/framework-driving.ts`（框架驱动时间窗，整文件删除）
> - `src/overlay/events.ts` 的空闲自动唤醒整块（约 355 行）
> - `src/overlay/chat-input.ts` 的「本轮执行提醒」（`buildRoundReminder` 系列）
> - `src/providers/chatgpt.ts` 的两处 `markFrameworkDriving(2000)` 续期
> - `src/prompt/chatgpt.md` 的「持续执行纪律」「空白项目与访问边界」两章
> - 设置页的三个开关（`panels/settings.ts` + `settings-react.tsx`）
> - `continue-prompt-pool.ts` 的 `buildContinueMessage()`（`retry.ts` 改回 `pickContinuePrompt()`）
> - `test/overlay/auto-wake-reminder.test.js`（整文件删除）
>
> **保留的**（与 ChatGPT 无关，属于项目进度体系）：
> - 项目进度 v4（`project-progress.ts`、`buildProgressSection` 有界注入 RULES.md + STATUS.md）
> - 进度引导投递失败的修复（`setPendingProgressGuide` 恢复标志，见下）
> - `flushProgressThenNewChat` 的预订阅 idle 等待器、归档状态透传与 v4 消息体
> - 自动开启新对话（token 阈值触发）
>
> ⚠️ **以后若要重做，别抄 `flash-v0.8.22` 那版**（它是失败品）。真正的教训是：
> 任何"强制 AI 不许停"的机制，必须同时给出**合法的停止通道**
> （任务完成 / 用户本轮没提任务 / 技术受阻且同一方法连续 3 次无进展），
> 并且停止协议要是**运行时状态机也认的字面**，不能只写在提示词里。
> 否则 AI 会用"穷举扫描"来消耗掉那些它无法推进的时间。

---


## 三、逐文件改动清单

（改动的文件如果上游也改了，就是冲突高发区，合并时重点看这里）

### 🟢 新增文件（上游不会有，永不冲突，合并时保留即可）

- **src/session/project-progress.ts**（项目进度 v4）
  新增模块。负责创建「项目进度」五文件、预算控制、结构化降级与接续指令。
  - `ensureProgressFolder(dir)`：只补缺失文件，已有文件不覆盖
  - `renderProgressSection(input)`：纯函数，按关键 Markdown 小节完整保留状态，输出 `complete/degraded/read-required` 和结束标记
  - `buildProgressSection(dir)`：文件系统包装，只记录状态、长度、行数和原因，不记录正文
  - `buildProgressInstruction(dir, archiveStatus='stale')`：区分“本次进度已归档”和“可能使用上次进度”
  - `normalizeProgressArchiveStatus(value)`：旧值和非法值统一为 `stale`
  约定：STATUS 常态 ≤1800 字符且 ≤70 行，RULES+STATUS ≤4800；关键状态不可被头部截断。
- **src/session/prompt-builder.ts / src/session/project-context.ts**
  - `buildPrompt` 接收可选 `extraPrompt`，最后组装完整性检查、进度正文和结束标记
  - `sendSystemPrompt` 签名不变，但不再重复拼接 `extraPrompt`；普通用户轮次不新增提示词重建
- **src/overlay/progress-handoff.ts**
  - 提取 v4 首次引导、归档文案和 `joinFsPath`
  - `createPostSendIdleWaiter` 在发送前订阅，`markSent(sentSeq)` 后仅接受更大的 idle 序号，支持超时与取消清理
- **src/app/ipc/session.ts**
  - 顶部新增 import：ensureProgressFolder, buildProgressInstruction from '../../session/project-progress.js'
  - 新增 IPC handler：'new-conversation-with-progress'（token 超阈值时用）
  - 新增 IPC handler：'ensure-progress-folder'（保存 new-chat 时仅建文件夹，不导航）
  - `new-conversation-with-progress` 兼容旧 projectDir 字符串和新 `{ projectDir, archiveStatus }` 对象；非法/缺失状态默认 `stale`
  - `context-exhausted-continue` 保留 v4 进度接续和结束标记检查，统一“阻塞 / 挂起”，不恢复旧文件结构
  - 定制点：新增的两个 handler 块 + context-exhausted-continue 里的进度上下文段

- **src/bridge/api.ts**
  - electronAPI 新增方法 newConversationWithProgress（调 IPC 'new-conversation-with-progress'）
  - electronAPI 新增方法 ensureProgressFolder（调 IPC 'ensure-progress-folder'）
  - 定制点：updateProjectDir 之后新增的几行

- **src/bridge/entry.ts**
  - 'cuckoo-save-autocompact' 回调改为 async（因 applyAutoCompactConfig 变 async）
  - 定制点：那一行加 await

- **src/overlay/events.ts**（改动最大，冲突高发）
  - autoCompactEnabled(bool) → contextMode('off'|'compact'|'new-chat')
  - 新增 readContextMode()（含旧配置迁移）
  - loadAutoCompactConfig / saveAutoCompactConfig 改为读写 mode
  - checkAutoCompact() 按 mode 分支：compact 走原 runCompaction，new-chat 走 flushProgressThenNewChat
  - triggerNewChatWithProgress(archiveStatus='stale') 透传归档状态，Toast 区分正常归档和旧进度降级
  - getAutoCompactConfig / applyAutoCompactConfig 返回/接收 mode（兼容旧 enabled 字段）
  - applyAutoCompactConfig 改为 async：保存 new-chat 时调 ensureProgressFolder 建文件夹，
    并 setPendingProgressGuide() 记下"待注入引导"
  - PENDING_PROGRESS_KEY / GUIDED_DIRS_KEY 保持原有一次引导语义；失败恢复 pending，成功才标记 guided
  - onTaskIdle 入口先递增并分发 taskIdleSeq；autoCompactTriggering 期间不注入引导、不二次触发
  - flushProgressThenNewChat() 使用 progress-handoff 的 v4 文案和预订阅等待器；
    正常新 idle 传 archived，超时/异常传 stale，5 次投递失败中止并恢复 pending
  - 定制点：所有含 contextMode / new-chat / 项目进度 / progress-guide / taskIdle 的逻辑
  - **历史修复仍需保留**
    - `maybeInjectProgressGuide()` 投递失败恢复 `setPendingProgressGuide`，`markGuidedDir` 只在成功分支
    - 渲染进程路径拼接使用 `joinFsPath()`，不能 import `node:path`
    - v0.9.4 起归档消息包含 GOAL/锚点补全，首次引导与归档互斥，markGuidedDir 只在确认归档后执行

- **src/overlay/panels/settings.ts**（修复上游遗留 bug）
  - applySettingsData()：goalMaxIterations 缺失时不再报错拦截，改为沿用当前存储值（默认 50）。
    原因：壳页面设置页不提供该字段，上游却强制校验，导致壳页面保存任何设置都被拦截。
  - 上游 0.8.10 已自行修复此 bug（goalMax: number | null，缺失时保留原值）。
    ✅ 合并 0.8.10 时已接受上游版本，本定制点不再需要，后续冲突直接取上游即可。

- **src/ui/shell/scripts/pages/token-react.tsx**（★v0.8.18 起的主战场）
  - 上游已把 Token 页从 HTML+TS 重构为 React 组件（`registerPage('token', TokenPage)`）。
  - 我们的定制已迁移进此文件：`auto` 状态由 `{ enabled: boolean }` 改为 `{ mode: 'off'|'compact'|'new-chat' }`；
  - UI 从"自动压缩开关"（ck-switch）改为"上下文策略"三选一单选（ck-radio-group）；
  - `loadAuto` 读 `r.data.mode`；`onSaveAuto` 提交 `{ mode, threshold }`，
    且 mode==='new-chat' 成功后弹窗反馈 progressFolder / progressCreated / progressHint。
  - ⚠️ 下次合并若上游再改此文件，重点保住 mode 三态、radio 组、new-chat 弹窗反馈这三块。

- **src/ui/shell/partials/pages/token.html**（v0.8.18 起已废弃）
  - 上游改 React 后此文件不再被加载（`main.ts` 只 import token-react）。
  - 我们在此文件里加的三选一 radio 已迁移到 token-react.tsx；此文件可忽略或删除。

- **src/ui/shell/scripts/pages/token.ts**（v0.8.18 起已废弃）
  - 同上，已被 token-react.tsx 取代，定制逻辑已迁移。不再有引用点。

- **src/ui/shell/styles/pages.css**
  - 新增 .ck-radio-group / .ck-radio-item 样式（v0.8.18 合并时已保留）

- **src/ui/shell/scripts/pages/about-react.tsx**（★v0.8.18 起）
  - 上游 about 页也 React 化了，且链接被改回 wangyongpeng90。
  - 需改回 paker5200：`openExternal('https://github.com/paker5200/cuckoo-code')` + 显示文本。

### 🔵 改名相关改动（机械性，冲突时按"保留 Flash 名"原则处理）

- **package.json**
  - name: cuckoo-code → cuckoo-code-flash
  - build.appId: com.cuckoo.cuckoo-code → com.cuckoo.cuckoo-code-flash
  - build.productName: Cuckoo-Code → Cuckoo Code Flash
  - build.publish.owner: wangyongpeng90 → paker5200
  - artifactName（win/mac/nsis）: cuckoo-code-* → cuckoo-code-flash-*
  - build.files 新增 "!**/*.log"（★关键，见第八节"打包注意事项"）
  - build.publish 新增 "releaseType": "release"（★关键：electron-builder 默认发草稿，
    而 electron-updater 看不到草稿；必须设为 release 正式发布，已装旧版才能检测到更新）
  - ⚠️ version 字段每次上游更新必冲突，合并时**取上游的新版本号**（如 0.8.9），不要保留旧版

- **src/app/entry.ts**
  - SESSION_DIR: 'cuckoo-ai-pro-session' → 'cuckoo-code-flash-session'（★关键，决定数据隔离+单实例锁）
  - 窗口标题 'Cuckoo Code Pro' → 'Cuckoo Code Flash'（2 处）
  - 关于菜单 label 'Cuckoo Code' → 'Cuckoo Code Flash'

- **src/app/ipc/renderer.ts**
  - 通知窗口名 'Cuckoo Code' → 'Cuckoo Code Flash'

- **src/ui/shell/scripts/pages/about-react.tsx**
  - github 链接 wangyongpeng90 → paker5200（2 处：openExternal 的 URL + 显示文本）
  - ⚠️ v0.8.18 起 about 页已 React 化，旧的 partials/pages/about.html 与 scripts/pages/about.ts 不再加载

- **src/ui/shell/scripts/pages/token-react.tsx**
  - 上下文策略三选一（见上"功能相关改动"），上游每次重做 Token 页都要重新迁移

- **src/app/ipc/session.ts**（v0.8.18 补充）
  - 二进制文件冲突（编码/行尾差异），合并时**不要依赖 git 自动合并**。
  - 正确做法：`git checkout master -- src/app/ipc/session.ts` 取上游版本，
    再手工加回 3 个 handler（export-session-log / new-conversation-with-progress / ensure-progress-folder）
    和顶部 import（project-progress.js）+ `const { ipcMain, dialog, app } = require('electron')`。

- **src/overlay/events.ts**（v0.8.18 补充）
  - 上游 v0.8.18 已把 onTaskIdle 简化为 `hooks.onTaskIdle?.(() => checkAutoCompact())`。
  - 合并后必须把定制逻辑补回：先 `dispatchTaskIdle()`，触发期间直接返回，再按 willNewChat 分支执行
    `checkAutoCompact()` 或 `maybeInjectProgressGuide().finally(checkAutoCompact)`。
  - 这一段 git 不会报冲突（上游删改后自动合并），必须人工核查。

### ⚫ 生成物（不要手动合并！）

- **src/ui/shell.html**
  - 这是由 node scripts/build-shell.mjs 从 src/ui/shell/ 源码生成的。
  - 合并时：**随便选一边，然后重新跑 node scripts/build-shell.mjs 覆盖即可。**
  - 永远以 src/ui/shell/ 下的源码为准。

---

## 四、合并上游的完整流程

前提：已配置 upstream 远程（见第六节）。

    # 0.【先做】检查/更新"原作者本地快照"目录
    #    对比上游远程版本与本地快照 package.json 的 version：
    #    - 若快照比上游旧：先安全备份旧目录（cuckoo-code-upstream-vX.Y.Z-backup-YYYYMMDD），
    #      再把目录改名/更新为新版本号；目录名必须与内容 version 一致（同一次操作完成）
    #    - 改名后同步更新：两个合并话术模板的"原作者本地路径"、本文件基本信息表的
    #      "原作者本地快照"行，以及本文件其他提到该路径的位置
    #    - 本文件不得残留旧快照路径（历史备份名 cuckoo-code-upstream-vX.Y.Z-backup-* 除外）

    # 1. 切到 master（master 只跟上游，不含定制）
    git checkout master
    git fetch upstream
    #    若报 schannel CRYPT_E_NO_REVOCATION_CHECK（证书吊销检查失败），改用：
    #    git -c http.sslVerify=false fetch upstream --tags
    git merge upstream/master
    # 若提示 fast-forward，直接过；master 现在 = 上游最新

    # 2. 切到定制分支
    git checkout flash-dev

    # 3. 把上游新版合进定制分支
    git merge master
    #   出现冲突时：对照本文件第三节，逐文件处理

    # 4. 安装依赖（上游几乎每次都会改依赖，必须装）
    npm install
    #    v0.9.3 起：React 19 / Electron 45
    #    ⚠️ 装完务必确认 electron 二进制存在：node_modules/electron/dist/electron.exe
    #       若不存在（postinstall 可能静默失败），手动补：
    #       ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/ node node_modules/electron/install.js
    #       否则跑测试会长时间卡在 "Downloading Electron binary..."

    # 5. 【关键】重新生成全部产物（顺序不能乱）
    node scripts/build-hooks.mjs
    node scripts/build-cuko.mjs          # ← 0.9.3 新增，不跑的话 shell 里会缺 cuko 页面
    npx tsc -p tsconfig.build.json
    node scripts/build-tool-api.mjs
    node scripts/build-shell.mjs
    #    shell.html 约 5.47MB（0.9.3 实测 5,469,441 字节）
    #    注意：`npm run compile` 里的 copy-monaco 在部分环境会被安全策略拦（批量删 151 个文件），
    #    此时跳过它、按上面 5 条手动跑即可（monaco 没变就不需要重拷）

    # 6. 验证
    npm run typecheck                    # 0.9.3 起多一段 tsconfig.cuko.json
    npx vitest run
    #    v0.9.3 基线：114 文件 / 1162 用例，1153 通过
    #    ⚠️ 其中 9 个失败是【上游自带】的，不是合并引入，别去改：
    #      - test/app/clipboard-paste.test.js（5 个）：上游源码输出「已无条件恢复原内容」，
    #        测试却断言「已恢复原内容」，文案对不上
    #      - test/tools/{GoalDone,McpCall,McpQuery}*.test.js（4 个）：「usage 应存在」，
    #        上游新增的工具没写 apiMetas.usage

    # 6.5 本地打包验证
    #    先手动清空 dist/win-unpacked（让 electron-builder 自己删会被 safe-delete 拦：2527 文件 > 阈值 50）
    #    清理方式：用系统删除命令删掉该目录（例如 Remove-Item -Recurse -Force 或 rmdir /s /q）
    #    ⚠️ 必须加 --config.npmRebuild=false：
    #      @parcel/watcher（@tailwindcss/cli 的 dev 依赖）没有 Electron 45 预编译二进制，
    #      会触发 node-gyp 重编译并失败（本机无 VS 构建工具链）。它运行时用不到，跳过无影响。
    npx electron-builder --win --config.win.target=nsis --config.npmRebuild=false --publish never

    # 7. 提交并推送分支
    git add -A
    git commit -m "merge: 合并上游 X.X.X 到 flash-dev"
    git push origin flash-dev

    # 8. 【重要】打当前基线 tag 并推送（不移动旧 tag，每次合并后新增）
    git tag -a flash-vX.Y.Z -m "定制基线：基于上游 vX.X.X（含本次合并修复）"
    git push origin flash-vX.Y.Z

    # 9. 【重要】用户验收通过后，同步更新"合并话术模板"
    #    两个位置（内容必须一致）：
    #    - F:\deepseek\合并话术模板.txt
    #    - C:\Users\Administrator\Desktop\合并话术模板.txt
    #    需要更新的情况（只要出现其一就更新）：
    #      a) tag 策略变化（如新增基线 tag、起点锚点变动）
    #      b) 合并流程有新增步骤（如 npm install、npm run compile）
    #      c) 踩到新坑需要写进"铁律"
    #      d) 常用命令有新增/改动
    #      e) 原作者本地快照的路径/版本号有变化（快照目录改名后，模板里的路径必须同版本）
    #    注意：AI 不会自动扫描这两个文件（它们在 projectDir 之外），
    #    必须由用户明确要求"同步更新合并话术模板"才会执行。

### ⚠️ v0.8.18 合并特别提醒（下次合并务必先看）

1. **Token 页已 React 化**：`token.html` / `token.ts` 废弃，定制迁到 `token-react.tsx`。
   `main.ts` 用 `registerPage('token', TokenPage)` 挂载，只认 React 版。
2. **about 页已 React 化**：`about-react.tsx` 里的 GitHub 链接会被上游改回 wangyongpeng90，需改回 paker5200。
3. **session.ts 是二进制冲突**：git 无法自动合并（报 "Cannot merge binary files"）。
   必须 `git checkout master -- src/app/ipc/session.ts` 取上游版，再手工加 3 个 handler。
4. **events.ts 的 onTaskIdle 会被静默覆盖**：上游删成一行 `hooks.onTaskIdle?.(() => checkAutoCompact())`，
   git 不报冲突，必须人工核对并补回 dispatchTaskIdle / autoCompactTriggering 互斥 / willNewChat 分支 / maybeInjectProgressGuide。
5. **新增依赖**：react / react-dom / @types/react / @types/react-dom，合并后先 `npm install`。

### ⚠️ v0.9.3 合并特别提醒（本次踩到的坑）

1. **`build.files` 是 `**/*`** —— 新增任何文件都会进 asar，**包括 `test/`**
   （现在整个测试目录 745K / 100+ 文件一直被打进包）。想排除要加 `"!test"`，但必须单独验证一次打包+启动。
2. **打包必须加 `--config.npmRebuild=false`**：`@parcel/watcher`（`@tailwindcss/cli` 的 dev 依赖）
   没有 Electron 45 预编译二进制，会触发 node-gyp 重编译并失败。运行时用不到，跳过无影响。
3. **electron 二进制可能没下载**（`npm install` 的 postinstall 静默失败），测试会卡在
   "Downloading Electron binary..."。补下载见第四节第 4 步。
4. **上游自带 9 个红测试**（clipboard 文案 5 个 + apiMetas.usage 4 个），不是合并引入，**别去改**。
5. **ChatGPT 不下发 token 是上游事实**（`accumulatedTokens` 恒为 null），
   `checkAutoCompact()` 在 ChatGPT 上不触发是**预期行为**，不要当 bug 修。
6. **设置页在壳页面 React（`settings-react.tsx`）**，不在 overlay。改完必须 `build-shell`。
   `src/ui/shell/partials/pages/settings.html` 已废弃、不再被加载，别改错文件。
7. **`framework-driving.ts` 与自动唤醒相关代码已于 v0.9.3 全部移除**。
   若在旧分支看到它们，不要去"恢复"，见第二节功能 3 的移除说明。

### ⚠️ v0.9.4 合并特别提醒

1. 上游合并点为 `a1e562b4f3713977c10cb76e6e06b8b87dfb9f72`，flash-dev 合并提交为 `603064f`；不要推到 master。
2. 上游 23 个文件主要集中在 Cuko 队列、默认工作区、启动/聚焦行为；保留这些新逻辑，同时保住 Flash 身份字段和独立 SESSION_DIR。
3. 本次 package.json / package-lock 冲突只取 `version=0.9.4`，保留 Flash name/appId/productName/artifactName/publish.owner/releaseType。
4. 项目进度升级为 v4；不恢复旧文件结构、固定 git 抽查、自动唤醒或每轮提醒。验证结果只在实际执行后记录。
5. 最终验收（QA 独立执行，验收 HEAD `61139db`）：专项 4 文件 45/45，关键 Cuko 11 文件 174/174；全量 120 文件 / 1233 用例中 1224 通过、9 失败，均与纯上游 v0.9.4 相同，新增失败 0；五步编译链、类型检查、NSIS 打包、asar 校验和启动冒烟均通过。
6. P3 修复：`64da23e` 统一已引导目录比较键（正反斜杠与尾分隔符等价），`0dd8efa` 补充不同目录不相等测试；QA 已复核闭环。
7. Windows 安装包：`cuckoo-code-flash-win-v0.9.4.exe`，254,668,038 字节，SHA512 `ReczM3ruAwLTb+rDW+G3L1rhou0msBKm6w/VaYkiLAk2QihjZWKRlMXKEzjLi32U5zIou28lqy+P9PO+8ZQPdQ==`，与 `latest.yml` 一致；blockmap 266,942 字节；基于 `c78f177` 树构建并已包含 `0dd8efa` 测试，asar 已含 P3 修复。未创建 GitHub Release，本次仅完成本地打包验证。
8. 基线：`flash-v0.9.4` annotated tag 保持指向 `c78f177`，不移动。其后 `ae0ca95`（QA 最终报告）与本次安装包元数据修正均仅文档变更，应用源码和安装包仍对应 `c78f177`；`flash-v0.8.7` 与旧基线不变。
9. 打包时若 Electron 发行包镜像返回 502，可仅在 `node_modules/electron/dist` 已存在且 Electron 版本匹配时复用本地二进制：`npx electron-builder --win --config.win.target=nsis --config.npmRebuild=false --config.electronDist=node_modules/electron/dist --publish never`。仍须保留 `npmRebuild=false`，不要删除本地版本校验。

---


## 五、冲突处理原则（重要）

遇到冲突时，按下面的优先级判断：

1. **功能保留**：你的"自动开启新对话"和"项目进度"相关改动（events.ts、project-progress.ts、session.ts 的 handler、token-react.tsx 的三选一）一律保留。
2. **改名保留**：Flash 的名字、appId、SESSION_DIR、publish 指向 paker5200，一律保留。
3. **上游新功能**：上游新增的功能代码，尽量接受。
4. **version**：取上游的新版本号，不要卡在旧版（当前应为 0.9.4；若上游发新版则跟随）。
5. **shell.html**：不对抗，合并后重新生成。

不确定时，把冲突片段和本文件一起给 AI，让 AI 判断"这段是你的定制还是上游的更新"。

---

## 五-补、血泪教训：设置面板被原生视图遮挡的终极修复（v0.8.18 合并后排查）

> ⚠️ **这是 v0.8.18 升级后最坑的一个 Bug。设置面板弹出来后，右侧被 AI 聊天窗完美覆盖，左侧无法点击，或者根本看不见。**

### 1. 为什么会被遮挡？
v0.8.18 中，上游将整个 UI 重构为 React，并使用了 Electron 的底层 API `BrowserWindow` + `WebContentsView` 组合（以前是 `BrowserView`）。
- **原生视图层级最高**：在 Electron 中，原生的 `WebContentsView`（即 AI 聊天页面）永远浮在 DOM 之上，CSS 的 `z-index: 9999` 对它完全无效。
- **上下文丢失**：以前隐藏视图靠 `getContextByWebContents` 找窗口，但在新架构下，壳页面本身也是个 View，传进来的 `sender` 经常匹配不到，导致隐藏逻辑直接 `return` 了。
- **弹窗竞态**：如果打开设置面板时，后台刚好有关闭的提示框（如 `ckAlert`），它退出时会触发 `setAiViewVisible(true)`，瞬间把刚隐藏的 AI 视图又放出来。

### 2. 终极修复方案（最终版，务必保留）

> ⚠️ **重要警告：曾经尝试过的 `removeChildView` 物理拔除方案已被废弃！**
> 该方案会导致取消选目录时网页彻底白屏（视图从 contentView 拔除后无法正确恢复），
> 且会破坏 Electron 内部的焦点和尺寸计算。**绝对不要再用 `removeChildView`！**

**最终采用方案**：
- **纯 setVisible 控制**：主进程的 `shell-set-ai-view-visible` 只调用原作者的 `win.__ckSetAiViewVisible(visible)`，
  由它内部处理 `__ckAiViewVisible` 标志位 + `layoutView()` 重排，不自己动 `contentView`。
- **前端互斥锁**：`shell-frame.tsx` 用 `__ckModalOpen` 标记设置面板打开状态，
  `shared.ts` 的 `ckAlert`/`ckConfirm` 关闭时检查该锁，防止误恢复视图。
- **独立的 `shell-hide-native-views` / `shell-show-native-views` 接口**：给设置面板专用，
  内部同样只调用 `__ckSetAiViewVisible`，不做任何 `contentView` 操作。

### 3. 涉及改动点（下次合并务必人工核查）
- `src/app/ipc/shell.ts`：`shell-set-ai-view-visible` / `shell-hide-native-views` / `shell-show-native-views` 三个 handler，**只能调 `__ckSetAiViewVisible`**。
- `src/app/shell-preload.ts`：暴露 `setAiViewVisible` / `hideNativeViews` / `showNativeViews`。
- `src/ui/shell/scripts/shell-api.ts`：对应类型定义。
- `src/ui/shell/scripts/shell-frame.tsx`：`onSettingsClick` / `closeSettings` / `useEffect`。
- `src/ui/shell/scripts/shared.ts`：`aiViewLeave` 里检查 `__ckModalOpen`。
- ⚠️ **绝对禁止**：`win.contentView.removeChildView(...)`（会导致白屏）。

### 4. ⚠️ 打包必死坑（非常重要）
> 在修改了 `.ts` 或 `.tsx` 源码后，**绝对不要直接跑 `npx electron-builder`！**
> 必须先跑 **`npm run compile`**，把最新的 TypeScript 源码编译到 `out/` 目录，否则 electron-builder 打包进去的依然是上一次的旧代码，导致“改了代码却毫无效果”的灵异现象！

### 5. 初始化弹窗"发送按钮无响应"的终极修复（v0.8.18 合并后）

> ⚠️ **症状**：点击"开启新对话"选好目录后，点"发送"按钮毫无反应（不弹窗、不关闭、不报错）。

**根因分析**：
1. 弹窗打开时调用了 `setAiViewVisible(false)` 隐藏了原生 AI 视图。当视图被隐藏时，DOM 渲染进程会被系统挂起（尺寸坍缩为 0），导致 `sendToChat` 找不到有宽度的输入框，静默失败。
2. 更关键的是：React 化后壳页面的 DOM 会被重新排列，传统 `onclick` 绑定在节点上的监听器可能在弹窗渲染时已经失效。

**修复方案**：
- **前端 `init-prompt.ts`**：改用**事件委托（Event Delegation）**绑定到 `document`，确保无论 DOM 怎么变，点击始终生效。点击瞬间立刻 `alert` 确认，然后隐藏弹窗、唤醒 AI 视图、`setTimeout` 300ms 后发起 IPC 发送，完全非阻塞。
- **主进程 `harness.ts`**：发送前强制调用 `win.__ckSetAiViewVisible(true)` 兜底唤醒视图。
- **接收端 `harness-bridge.ts`**：加入最多 20 次、间隔 500ms 的自动重试机制，确保视图从隐藏恢复后 DOM 渲染完成，再执行 `sendToChat`。
- **前端防空**：如果用户未填内容，自动填入"请开始分析该项目。"，绝不静默退出。

**涉及文件（下次合并务必人工核查）**：
- `src/ui/shell/scripts/init-prompt.ts`（全量重写为事件委托）
- `src/app/ipc/harness.ts`（send-init-message 强制唤醒视图）
- `src/bridge/harness-bridge.ts`（接收端加重试）

### 6. 偶发"工具调用被中断"提示说明

> 如果偶尔看到 AI 后面跟着 `<system>该工具调用被中断或未被处理。请为工具调用提供有效输入。</system>`，**这是 DeepSeek 页面原生的提示，不是 Cuckoo Code 的 BUG**。

**原因**：AI 生成 cuckoo 代码块时，流式输出被中断（可能是网络波动或服务端限流），导致输出的代码块不完整（如少了闭合的 ``````），DeepSeek 检测到后会自动插入这条提示，要求 AI 重新发送。

**处理方式**：偶发不需要处理，AI 会自动重试。如频繁出现，请检查网络稳定性或 DeepSeek 服务状态。

---

## 六、upstream 远程配置（若还没配）

    git remote add upstream https://github.com/wangyongpeng90/cuckoo-code.git
    git fetch upstream
    #    若报 schannel CRYPT_E_NO_REVOCATION_CHECK（证书吊销检查失败），改用：
    #    git -c http.sslVerify=false fetch upstream --tags

验证：

    git remote -v
    # 应看到 origin(你的fork) 和 upstream(上游) 两个

---

## 七、分支策略

- **master**：只用来同步上游，保持"干净"（不含定制）。定期 git fetch upstream && git merge upstream/master。
- **flash-dev**：所有定制改动都在这里开发。日常工作和发布都用这个分支。
- **tag flash-v0.8.7**：定制基线，方便日后定位"从哪个版本开始定制"。

---

## 八、打包命令（生成 Cuckoo Code Flash 安装包）

    npm run build:win:nsis:local

产物在 dist/ 下：cuckoo-code-flash-win-v{版本号}.exe

### ⚠️ 打包注意事项（血泪教训，务必遵守）

1. **绝对不要在项目目录内写打包日志 / 临时文件。**
   例如不要写 `npm run build:win:nsis:local > build.log 2>&1`。
   原因：package.json 的 build.files 含 "**/*"（打包进所有文件），
   而被持续写入的日志文件大小会中途变化，导致 electron-builder 生成的
   asar 头部偏移与实际数据错位 → 整个 app.asar 损坏 →
   安装后双击**无任何反应**（主进程解析 package.json 失败，退出码 1，无日志）。

   正确做法：日志写到项目外，例如
       npm run build:win:nsis:local > %TEMP%\ccbuild.log 2>&1

2. 已加防护：build.files 含 "!**/*.log"，即使误在项目内产生 .log 也不会打进 asar。
   但"写入中的任意文件"都可能破坏 asar，所以**根因是别在项目内写构建期间的临时文件**，
   "!**/*.log" 只是兜底，不是万能。

3. 若打包后双击无反应，优先检查 asar 是否损坏：
   用 @electron/asar 的 extractFile 读 app.asar 里的 package.json，
   正常应能 JSON.parse 成功且 name=cuckoo-code-flash；若报 JSON 非法，即 asar 已损坏，需清理 dist 重新打包。

### ✅ 打包后必做自检

    # 1) 校验 asar 内 package.json 是否合法
    node -e "import('@electron/asar').then(a=>console.log(a.default.extractFile('dist/win-unpacked/resources/app.asar','package.json').toString().slice(0,80)))"
    # 2) 实测启动（应能保持运行，而非秒退）
    #    双击 dist/win-unpacked/Cuckoo Code Flash.exe 或安装后运行

---

## 九、发布到 GitHub Releases（让自动更新生效）

### 前提

1. package.json 的 version 改成新版本号（如 0.8.9）
2. package.json 的 build.publish 含 "releaseType": "release"
   （★不加则默认发草稿，electron-updater 检测不到）
3. 本机 .git-credentials 里有 GitHub token（ghp_ 开头，需 repo 权限）

### 命令

    # 1) 提交版本改动并推送
    git add package.json && git commit -m "release: X.X.X"
    git push origin flash-dev

    # 2) 设置 token（从 .git-credentials 读取，切勿硬编码/提交）
    set GH_TOKEN=<你的token>

    # 3) 构建并发布（--publish always 会自动创建 Release 并上传）
    npm run build:win:nsis

### 产物（会自动上传到 Release）

- cuckoo-code-flash-win-v{版本}.exe
- cuckoo-code-flash-win-v{版本}.exe.blockmap
- latest.yml   ← 自动更新的"版本清单"，updater 靠它判断有无新版

### 验证发布成功

    # 用 GitHub API 查 Release（draft 必须为 false）
    # GET https://api.github.com/repos/paker5200/cuckoo-code/releases
    # 期望：tag=vX.X.X, draft=false, prerelease=false, assets 三个 state=uploaded

### 常见坑

1. **EPERM: rename win-unpacked.tmp 失败** → dist 被残留进程/杀软占用。
   解决：清理 dist 后重试（Remove-Item dist -Recurse -Force）。
2. **updater 检测不到新版本** → 检查 Release 是不是 draft（草稿）。
   草稿对 updater 不可见，必须 releaseType=release。
3. **私人仓库收不到更新** → 私人仓库的 Release 需 token 才能访问，
   而已装旧版没配 token，故检测不到。要自动更新就得公开发布。
4. 发布是对外公开操作，确认无误再执行；发布后可删除（删 Release + 删远端 tag）。

---

## 项目进度 v4：有界状态、结构化接续与诚实归档
- `project-progress.ts`：五文件 RULES / STATUS / GOAL / DECISIONS / LOG；已有文件不覆盖；新增 `renderProgressSection`、结构化结束标记、1800/70/4800 预算及 archived/stale 接续指令。
- `prompt-builder.ts` / `project-context.ts`：可选 `extraPrompt` 只组装一次；完整性检查、进度正文、结束标记位于最后；不新增每轮缓存。
- `progress-handoff.ts` / `events.ts`：提取首次引导和归档文案；发送前订阅 idle、发送后按序号激活；归档与首次引导互斥；超时/异常使用 stale，5 次投递失败中止并恢复 pending。
- `bridge/api.ts` / `app/ipc/session.ts`：透传并规范化 archiveStatus；兼容旧 projectDir 字符串；context-exhausted-continue 保留必要 v4 接续。
- `compaction.ts`：有项目进度时信任完整注入，删除固定 git status/diff 和文件抽查，只在结束标记、关键字段或工作区依赖需要时最小补读。
- `token-react.tsx`：说明“先更新进度再接续；异常可能使用上次进度”。
- 专项测试覆盖模板与预算、降级/补读、Prompt 顺序、归档文案与等待器、压缩交接；实际验证结果以当次命令输出为准。
- 已移除机制不得恢复：`chat-input.ts` 每轮执行提醒、自动唤醒、持续工作机制，以及旧版进度文件结构。
