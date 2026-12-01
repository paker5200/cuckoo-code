# Cuckoo Code Flash v0.9.4：上游合并与项目进度增量架构设计

## 0. 文档信息与设计结论

- 项目路径：`F:\deepseek\cuckoo-code-flash`
- 目标分支：`flash-dev`
- 设计前 HEAD：`deed552`
- 上游合并点：`v0.9.4` / `a1e562b4f3713977c10cb76e6e06b8b87dfb9f72`
- 输入 PRD：`docs/flash-v0.9.4-progress-prd.md`
- 本文只定义增量实现，不要求新建数据库、状态机、进度面板，不恢复自动唤醒或每轮提醒，不自动迁移旧进度文件。

### 0.1 基线核查结论

已执行 `git diff v0.9.3..v0.9.4`：上游共变更 23 个文件，主要是 Cuko 消息队列、插话、默认工作区及启动/聚焦行为。与 Flash 定制直接重叠的上游文件只有：

1. `package.json` / `package-lock.json`：仅版本号从 `0.9.3` 改为 `0.9.4`；合并后保留 Flash 包名，`version` 取 `0.9.4`。
2. `src/app/entry.ts`：接受 Cuko 启动、second-instance、activate 等新逻辑，同时保留 Flash 的 `SESSION_DIR`、窗口标题和关于菜单名称。

以下项目进度核心文件在 `v0.9.3..v0.9.4` 中无上游改动，可在合并后做局部增量修改：

- `src/session/project-progress.ts`
- `src/session/prompt-builder.ts`
- `src/overlay/events.ts`
- `src/app/ipc/session.ts`
- `src/session/compaction.ts`
- `src/bridge/api.ts`

### 0.2 最小默认方案

1. 五文件结构保持为 `RULES.md / STATUS.md / GOAL.md / DECISIONS.md / LOG.md`，当前模板口径统一命名为 **项目进度 v4**。这里 v4 是模板/话术版本，不是恢复旧 v1 文件结构。
2. `buildPrompt()` 继续作为初始化、新对话和显式提示词重建的统一入口；不新增每轮缓存、文件哈希缓存或运行时注入状态机。
3. 默认 RULES 大幅精简；正常注入满足 `STATUS <= 1800 字符且 <= 70 行`、`RULES + STATUS <= 4800 字符`。6000 字符只作为原始单文件异常防御阈值，不再是“从头截断后照常注入”的依据。
4. 超预算时不静默切掉 STATUS 尾部：优先完整保留关键 Markdown 小节，省略非关键小节；仍无法装入预算时显式标记 `read-required`，由 AI 只补读一次 STATUS。
5. 自动新对话以 `archived | stale` 传递本次归档结果。正常结束写“本次进度已归档”；超时或异常写“可能使用上次进度”，不再伪报成功。
6. 归档等待采用单调 `taskIdleSeq` 和“发送前订阅、发送后激活”的等待器，去掉投递后延迟一秒再监听的竞态。
7. 正常接续不固定执行 `git status`，不重读已完整注入的 RULES/STATUS，不复查已完成项。
8. 合入上游后重新生成 `src/ui/shell.html`，不手工合并生成物。

---

# Part A：System Design

## 1. Implementation Approach

### 1.1 核心技术难点与取舍

| 难点 | 当前问题 | 最小实现方案 | 明确不做 |
|---|---|---|---|
| 上游合并与定制共存 | `entry.ts` 同时含上游启动逻辑和 Flash 身份定制 | 接受上游 Cuko 逻辑，逐项恢复 Flash 名称与数据目录 | 不改 Cuko 队列算法 |
| 静态规则重复成本 | RULES 很长，容易把每次 `buildPrompt` 误当每轮提醒 | 只在现有初始化/新对话/显式重建边界注入；精简默认 RULES | 不在 `chat-input.ts` 加每轮提醒，不造缓存层 |
| STATUS 截断丢尾部 | 当前 `readCapped()` 从头保留，可能截掉当前任务、下一步和待办 | 按固定标题提取完整关键小节，显式降级；装不下则一次性补读 | 不自动改写、修复或迁移用户文件 |
| 整条提示词被网页截尾 | 进度后还可能追加 `extraPrompt`，末尾结束标记无法可靠保留 | `extraPrompt` 纳入 `buildPrompt()`，最后依次放“完整性检查提示 + 进度正文 + 结束标记” | 不承诺能直接观测第三方网页内部截断 |
| 归档结果跨页面传递 | 新对话指令统一声称归档成功 | 渲染进程 → preload → IPC → `buildProgressInstruction` 传递最小状态 | 不新增持久化归档数据库 |
| 快速归档漏 idle | 投递后 1 秒才注册等待器，快速完成会等满超时 | 投递前订阅；`afterSent` 同步激活并记录 idle 序号；只接受其后事件 | 不引入复杂状态机 |
| 引导与归档互斥 | 首轮即超阈值时可能跳过目标初始化 | 归档消息自身补全 GOAL/锚点；触发期间不再注入首次引导 | 不并发发送两条系统消息 |
| 文案版本漂移 | v2/v3、80 行、只注入 STATUS、“已挂起”等混杂 | 提取 events 文案纯函数，统一为 v4 五文件口径 | 不用静态源码字符串断言代替行为测试 |

### 1.2 技术栈与架构模式

沿用现有技术栈，无框架替换：

- Electron 主进程：文件创建、IPC、导航和项目初始化。
- TypeScript / ESM：全部新增类型和纯函数。
- 渲染进程覆盖层：token 阈值、归档消息投递、task idle 等待和 Toast。
- React：仅调整现有 Token 页说明，不新增页面。
- Vitest：文件模板、纯渲染函数、文案和等待器时序测试。

架构保持现有分层：

- `session`：进度模板、文件读取、提示词组装；不得反向依赖 `overlay`。
- `overlay`：浏览器事件与发送编排；可调用 `session` 暴露的纯函数/类型。
- `bridge`：仅转发 IPC 参数。
- `app/ipc`：参数校验、文件确保、导航与初始化编排。

### 1.3 项目进度 v4 模板约定

#### RULES.md：显著精简为八组规则

默认模板不再保留当前长篇解释和重复示例，建议控制为以下可直接实现的规则体：

1. **接续**：RULES+STATUS 完整注入时不重读；直接执行唯一当前任务的“下一步”；已完成项不复查、不重跑。
2. **完整性**：正文前看到完整性检查、末尾看到结束标记才视为完整；缺结束标记或标记要求补读时，只读一次 STATUS，仍缺失再按需定位 GOAL/DECISIONS/LOG 的特定信息。
3. **工作区检查**：默认不执行 `git status`；仅下一步依赖工作区或记录与实际现象冲突时，做与下一步直接相关的最小检查。
4. **任务台账**：任务号只增不复用；`[建议]` 不自动执行；WIP=1；同一任务只存在于当前、待办、阻塞/挂起或完成记录之一。
5. **STATUS**：整份覆盖，常态 `<=1800` 字符且 `<=70` 行；当前里程碑完成项必须写“任务号 + 短摘要 + 结果”，早期历史可压缩为里程碑/编号范围。
6. **归档**：完成任务、新增用户任务、切换里程碑或收到归档指令时更新 STATUS；LOG 只追加不预读，重要取舍才追加 DECISIONS。
7. **目标**：GOAL 保存原始完整目标，后续零散选择不得覆盖；GOAL 未定稿与全部完成必须区分，无当前任务且无待办时不得自行找活。
8. **边界**：不扫描整个进度目录，不通读 LOG/GOAL/DECISIONS，不主动恢复阻塞/挂起事项，不恢复自动唤醒和每轮持续工作提醒。

RULES 的默认正文预算为 `<=3000` 字符，从而给 STATUS 的 1800 字符留出总预算空间；实现应进一步明显低于 3000，而不是顶格编写。

#### STATUS.md：固定关键标题

```text
# 当前状态 v4（整份覆盖；≤70 行、≤1800 字符）
更新时间：YYYY-MM-DD HH:mm ｜ 下个任务号：T001

## 锚点
- 目标：
- GOAL 状态：未定稿 ｜ 已定稿·验收 N 条全勾
- 完成判据：验收非空且全勾 + 用户确认
- 红线（不做）：

## 里程碑
- [ ] M1（当前）：一句话范围

## 当前里程碑已完成（任务号 + 短摘要 + 结果）
- （暂无；示例：T001 [完成] 完成XX配置｜结果：相关测试通过）

## 较早完成（可压缩为里程碑/编号范围；无则写暂无）
- （暂无）

## 当前任务（WIP=1；任务 / 进度 / 下一步必须齐全）
- （空；有任务时：T002 [用户] 一句话任务）
  - 进度：
  - 下一步：具体文件/函数/命令/交付动作

## 待办（有序；只列当前里程碑）
- （空）

## 阻塞 / 挂起（原因 + 恢复条件）
- （空）

## 已知的坑（≤8 行，过时即删）
- （暂无）

## 项目速查（≤6 行）
- 技术栈：
- 命令：
- 关键文件：
```

`ensureProgressFolder()` 仍只在文件缺失时写入模板，已有文件一律不覆盖。现有 v3/v2 文件不由应用自动重写；归档消息可要求 AI 在本次正常 STATUS 覆盖中补齐当前字段，但不批量转换旧 GOAL/LOG/交接资料。

### 1.4 有界注入与关键状态保护

#### 常量

```ts
const STATUS_BUDGET_CHARS = 1800;
const STATUS_BUDGET_LINES = 70;
const PROGRESS_BUDGET_CHARS = 4800;
const MAX_INJECT_CHARS = 6000; // 仅异常防御，不是常态目标
const PROGRESS_END_MARKER = '【项目进度注入结束】';
```

#### 注入状态

- `complete`：RULES 与 STATUS 均完整注入，禁止重读。
- `degraded`：省略了非关键内容或换用内置精简规则，但现有关键小节完整；是否需补读由 `needsStatusRead` 单独标记。
- `read-required`：关键小节缺失或无法完整装入预算；不伪装成完整状态，只补读一次 STATUS。

#### 渲染算法

新增纯函数 `renderProgressSection()`，文件系统包装仍由 `buildProgressSection()` 负责：

1. 无项目目录或 STATUS 不存在：返回空串，不影响未启用项目。
2. 读取 RULES/STATUS，去 BOM、去首尾空白；**不得再对 STATUS 使用 `slice(0, 6000)` 的头部截断**。
3. 若 STATUS 满足 1800/70、RULES+STATUS 满足 4800，且单文件均未超过 6000：走 `complete`，注入原始全文。
4. 否则进入降级：
   - 保留“更新时间/下个任务号”和以下标题的**完整小节**：`锚点`、`里程碑`、`当前里程碑已完成`、旧版兼容的 `已完成`、`较早完成`、`当前任务`、`待办`、`阻塞 / 挂起`。
   - 可省略 `已知的坑`、`项目速查` 和非关键解释；省略必须写入降级原因。
   - 候选 A：内置精简 RULES + 关键 STATUS；若总正文 `<=4800`，使用 A。
   - 候选 B：只注入关键 STATUS；若 A 超预算而 B `<=4800`，使用 B。
   - 任一候选均缺少 `锚点 / 当前任务 / 待办` 等必要标题时，标记 `needsStatusRead=true`，不得声称完整。
   - 若关键 STATUS 自身仍 `>4800`，不切割当前任务、下一步或待办，改输出短小的 `read-required` 通知、文件路径和缺失/超限原因，由完整性检查提示引导一次补读。
5. 原始单文件超过 6000 时直接进入上述降级流程；6000 不再用于产生“看似成功”的截断文本。
6. 所有分支都在末尾追加结构化结束标记，例如：

```text
【项目进度注入结束｜状态=complete｜补读STATUS=否】
【项目进度注入结束｜状态=degraded｜补读STATUS=否｜原因=自定义RULES超预算】
【项目进度注入结束｜状态=read-required｜补读STATUS=是｜原因=关键小节超预算】
```

7. `buildProgressSection()` 只额外记录状态、字符数、行数和降级原因，不记录项目正文；原有字符串返回类型保持不变。

该算法保证：应用生成的 RULES+STATUS 正文总预算不超过 4800；关键内容要么完整出现，要么明确要求一次补读，不会静默保留前半段后冒充完整。

#### 整条提示词顺序

`buildPrompt()` 增加可选 `extraPrompt`，统一在最后组装：

```text
平台模板及其他章节
→ isCompaction 接续短句（如有）
→ extraPrompt（如有）
→ 项目进度完整性检查提示（如有进度）
→ ## 项目进度正文
→ 【项目进度注入结束…】
```

完整性检查提示放在进度正文之前，内容固定为：

- 末尾无结束标记，或结束标记为 `补读STATUS=是`：只读一次 STATUS；之后按需补特定缺失信息，不整读目录。
- 结束标记为完整/降级且 `补读STATUS=否`：不得重读 RULES/STATUS。
- 已完成项不复查；默认不做 git 检查。

`sendSystemPrompt()` 不再自行把 `extraPrompt` 拼到 `built.prompt` 后面，而是传给 `buildPrompt()`。这样自动新对话的归档状态说明和完整性检查会比进度正文更靠近前半部；即使网页从末尾截断，也有较大概率保留“检查结束标记、必要时补读一次”的自救指令。

### 1.5 归档状态透传与新对话文案

定义：

```ts
type ProgressArchiveStatus = 'archived' | 'stale';
```

语义：

- `archived`：归档消息已成功投递，并观察到激活后的下一次 task idle。
- `stale`：等待超时、归档过程异常，或旧调用没有提供状态。默认必须是 `stale`，避免旧调用误报成功。
- 投递彻底失败：不进入新对话，因此没有对应的新对话状态；保留现有有限重试后中止。

`buildProgressInstruction()` 输出：

- `archived`：包含“本次进度已归档”；直接执行当前任务的下一步；不重读已注入 RULES/STATUS；无当前任务且无待办时按 GOAL 状态停止或说明缺信息。
- `stale`：包含“本次归档超时或未确认完成，可能使用上次进度”；先核对**已注入 STATUS** 的更新时间和内容；只在结束标记缺失、关键字段缺失或目标/决策特定信息缺失时做一次定位补读；不得默认通读文件，不宣称本次归档成功。
- 两者统一使用“阻塞 / 挂起”，不使用旧字段“已挂起”；均无固定 `git status`、文件抽查或已完成项复查指令。

### 1.6 归档等待器与互斥

#### 单调序号

`events.ts` 在每次 `onTaskIdle` 入口先执行 `taskIdleSeq += 1`，再把该序号分发给已注册等待器。序号只在本页面生命周期内单调递增，无需持久化。

#### 等待器生命周期

1. `flushProgressThenNewChat()` 在调用 `sendToChat()` **之前**创建并订阅等待器。
2. 初始 `accepting=false`；发送前到达的残留 idle 只被忽略，不会结束等待。
3. `sendToChat` 的 `afterSent` 在 `triggerSend()` 后同步调用；回调内执行 `markSent(taskIdleSeq)`，记录基线并启动约 3 分钟计时。
4. 后续 `onTaskIdle` 只有满足 `seq > sentSeq` 才解析为 `true`。快速归档也能命中，因为订阅早已存在，不再有 1 秒空窗。
5. 所有投递尝试失败、流程异常或导航前清理时调用 `cancel()`，退订并清计时器；`cancel()` 将等待解析为 `false`，但不把取消伪报为正常归档。
6. 每次阈值触发只创建一个等待器。保留现有最多 5 次、间隔 10 秒的投递重试；全部失败仍中止，不无限重试。

#### 与首次引导互斥

- `autoCompactTriggering` 继续作为自动触发防重入锁。
- `onTaskIdle` 分发等待器后，如果仍处于归档/压缩触发流程，直接返回，不再注入首次引导或二次触发。
- 未超阈值时维持 `maybeInjectProgressGuide().finally(checkAutoCompact)` 的串行顺序。
- 归档开始时清除 pending guide；若归档消息最终投递失败并中止，恢复本次清除的 pending guide。
- 归档消息成功投递后可标记该目录已引导，因为归档消息已经覆盖目标初始化职责，避免以后保存阈值时又重复引导。

### 1.7 首次引导、归档和压缩交接口径

#### 首次引导

提取为纯函数 `buildProgressGuideMessage(folder)`：

- 五文件仅为 RULES/STATUS/GOAL/DECISIONS/LOG。
- 要求从当前用户最初明确任务形成 GOAL 草案/定稿和 STATUS 目标锚点。
- STATUS 必须包含当前里程碑完成短摘要、唯一当前任务、具体下一步、有序待办、阻塞/挂起。
- 规则读取只能是有条件兜底：“若当前系统提示词已注入 RULES，不得重读；仅当确实未注入且本消息不足以判断规则时，本次读取一次”。不得再出现无条件“请先读一遍 RULES”。
- 没有明确任务时不写目标，不自行找活。

#### 首轮即超阈值的归档

提取为纯函数 `buildProgressArchiveMessage(projectDir)`：

- 明确 RULES+STATUS 都会在新对话注入，不再写“只能看到 STATUS”。
- STATUS 统一 `<=70 行、<=1800 字符`，RULES+STATUS 常态合计 `<=4800`。
- 写清目标锚点、当前里程碑完成短摘要、唯一当前任务、具体下一步、有序待办、阻塞/挂起。
- 若 GOAL 未定稿或 STATUS 锚点为空，必须根据当前对话最早的用户明确任务先补 GOAL 草案/定稿及 STATUS 锚点，不假定首次引导已执行。
- LOG 只追加，DECISIONS 有取舍才追加；不写交接笔记，不引用 AI_CONTEXT/PROGRESS/TODO。
- 规则已在系统提示词时不得重读 RULES；归档消息自身包含足够字段要求，不把读 RULES 当成首轮前置条件。
- 仍要求真实调用写入工具，口头声称更新不算完成。

#### 自动压缩交接

只改 `CONTEXT_HANDOFF_INSTRUCTION` 中有项目进度时的分支：

- 信任已注入 STATUS，核对结束标记。
- 完整时直接执行下一步，不重读 RULES/STATUS，不通读 GOAL/LOG/DECISIONS。
- 只有结束标记缺失、关键字段缺失、下一步依赖工作区或记录冲突时，才做一次最小定位读取/检查。
- 删除固定 `git status --short`、`git diff --stat` 和“抽查 1~2 个文件”。
- 无项目进度时保留上游原有压缩摘要补上下文逻辑，不改压缩算法。

---

## 2. File List

### 2.1 上游 v0.9.4 合并文件

以下文件接受上游变化；带“保留定制”的文件需人工复核：

| 路径 | 处理 |
|---|---|
| `CHANGELOG.md` | 接受上游 |
| `docs/requirements/261126-q7mxk2-cuko-message-queue.md` | 新增，接受上游 |
| `docs/requirements/261127-w3pd8n-cuko-default-workspace.md` | 新增，接受上游 |
| `docs/requirements/INDEX.md` | 接受上游 |
| `release-notes/v0.9.4.md` | 新增，接受上游 |
| `package.json` | `version=0.9.4`；保留 Flash name/appId/productName/artifactName/publish owner |
| `package-lock.json` | 版本与包名随合并后的 `package.json` 一致 |
| `src/app/cuko-default-workspace.ts` | 新增，接受上游 |
| `src/app/cuko-preload.ts` | 接受上游 |
| `src/app/cuko-queue.ts` | 新增，接受上游 |
| `src/app/cuko-runner.ts` | 接受上游，保留现有进度提示集成 |
| `src/app/entry.ts` | 接受 Cuko 新逻辑；保留 Flash SESSION_DIR、窗口名、关于菜单 |
| `src/app/ipc/cuko.ts` | 接受上游，保留现有 `buildPrompt` 集成 |
| `src/components/assistant-ui/elements/thread.aui.tsx` | 接受上游 |
| `src/ui/cuko/app.tsx` | 接受上游 |
| `src/ui/cuko/model-required-dialog.tsx` | 新增，接受上游 |
| `src/ui/cuko/queue-dock.tsx` | 新增，接受上游 |
| `src/ui/cuko/workspace-prompt-dialog.tsx` | 新增，接受上游 |
| `test/cuko-default-workspace.test.js` | 新增，接受上游 |
| `test/cuko-queue.test.js` | 新增，接受上游 |
| `test/cuko-runner-default-workspace.test.js` | 新增，接受上游 |
| `test/cuko-runner-openai.test.js` | 接受上游 |
| `test/cuko-runner-queue.test.js` | 新增，接受上游 |

### 2.2 项目进度与归档增量文件

| 路径 | 类型 | 修改内容 |
|---|---|---|
| `src/session/project-progress.ts` | 修改 | v4 模板、预算、结构化降级、结束标记、归档状态与正常/异常接续指令 |
| `src/session/prompt-builder.ts` | 修改 | `buildPrompt` 接收可选 `extraPrompt`；进度正文与结束标记最后组装；不加每轮缓存 |
| `src/session/project-context.ts` | 修改 | `sendSystemPrompt` 将 `extraPrompt` 交给 `buildPrompt`，避免重复追加 |
| `src/overlay/progress-handoff.ts` | 新增 | 无 DOM 的归档/首次引导文案函数、路径拼接、可测试的 post-send idle 等待器 |
| `src/overlay/events.ts` | 修改 | 使用纯文案函数；传递归档状态；idle 序号、预订阅等待器、互斥和失败恢复 |
| `src/bridge/api.ts` | 修改 | `newConversationWithProgress(projectDir, archiveStatus?)` 转发可选状态 |
| `src/app/ipc/session.ts` | 修改 | IPC 接收/规范化状态；生成诚实的新对话指令；统一耗尽续接的“阻塞 / 挂起”口径 |
| `src/session/compaction.ts` | 修改 | 删除有进度时固定 git/文件抽查，增加结束标记和最小补读规则 |
| `src/ui/shell/scripts/pages/token-react.tsx` | 修改 | 简要说明“先更新进度再接续；异常可能使用上次进度” |
| `src/ui/shell.html` | 生成 | 由 `node scripts/build-shell.mjs` 重新生成，不手改 |
| `test/session/project-progress.test.js` | 新增 | 五文件、预算、完成摘要、结构化降级、正常/异常指令测试 |
| `test/session/prompt-builder.test.js` | 修改 | `extraPrompt` 顺序、单一进度章节、结束标记最后等测试 |
| `test/overlay/progress-handoff.test.js` | 新增 | v4 文案、预订阅、残留 idle 过滤、快速 idle、超时/取消测试 |
| `test/session/compaction.test.js` | 修改 | 压缩交接无固定 git 检查、无 RULES/STATUS 重读要求 |
| `CUSTOM_CHANGES.md` | 修改 | 更新到 v0.9.4 与实际 v4；记录合并点，清理旧文件结构和每轮提醒说明 |
| `docs/flash-v0.9.4-progress-design.md` | 新增 | 本设计文档 |

### 2.3 用户明确要求后同步的仓库外文件

| 路径 | 修改内容 |
|---|---|
| `F:\deepseek\合并话术模板.txt` | 与桌面版同步相同内容 |
| `C:\Users\Administrator\Desktop\合并话术模板.txt` | 与 `F:\deepseek` 版逐字一致 |

同步要求：

- 定制项目路径统一为 `F:\deepseek\cuckoo-code-flash`。
- 原作者本地上游快照路径为 `F:\deepseek\cuckoo-code-upstream-v0.9.4`（快照目录名必须与 `package.json` 的 `version` 一致；目录改名/内容更新后须同步更新两个合并话术模板与本文件中的该路径）。
- 铁律新增：“远程上游版本比本地快照新时先更新快照”。
- 所有旧命令中的项目路径同步修正，不只修改说明文字。
- 仅按用户明确要求执行，不主动扫描或修改其他仓库外文件。

---

## 3. Data Structures and Interfaces

### 3.1 函数签名

```ts
// src/session/project-progress.ts
type ProgressArchiveStatus = 'archived' | 'stale';
type ProgressInjectionState = 'complete' | 'degraded' | 'read-required';

interface EnsureResult {
  folder: string;
  created: boolean;
  createdFiles: string[];
}

interface ProgressSectionInput {
  folder: string;
  rules: string;
  status: string;
}

interface ProgressSectionResult {
  text: string;
  state: ProgressInjectionState;
  needsStatusRead: boolean;
  rulesChars: number;
  statusChars: number;
  statusLines: number;
  reason?: string;
}

function ensureProgressFolder(projectDir: string): EnsureResult;
function renderProgressSection(input: ProgressSectionInput): ProgressSectionResult;
function buildProgressSection(projectDir: string | null | undefined): string;
function buildProgressInstruction(
  projectDir: string,
  archiveStatus?: ProgressArchiveStatus // 默认 stale，防旧调用伪报成功
): string;
function normalizeProgressArchiveStatus(value: unknown): ProgressArchiveStatus;

// src/session/prompt-builder.ts
interface BuildPromptOptions {
  providerId: string;
  selectedDir: string;
  isCompaction?: boolean;
  extraPrompt?: string;
}
function buildPrompt(opts: BuildPromptOptions): { prompt: string; error?: string };

// src/session/project-context.ts，签名保持不变
function sendSystemPrompt(
  windowContext?: any,
  selectedDir?: string,
  isCompaction?: boolean,
  extraPrompt?: string
): Promise<{ success: boolean; message: string }>;

// src/overlay/progress-handoff.ts
type IdleFire = (seq: number) => void;
interface PostSendIdleWaiter {
  wait: Promise<boolean>;
  markSent: (sentSeq: number) => void;
  cancel: () => void;
}
function joinFsPath(dir: string, name: string): string;
function buildProgressGuideMessage(folder: string): string;
function buildProgressArchiveMessage(projectDir: string): string;
function createPostSendIdleWaiter(
  timeoutMs: number,
  subscribe: (fire: IdleFire) => () => void
): PostSendIdleWaiter;

// src/bridge/api.ts
newConversationWithProgress(
  projectDir: any,
  archiveStatus?: ProgressArchiveStatus
): Promise<any>;

// IPC payload
interface NewConversationWithProgressPayload {
  projectDir: string;
  archiveStatus?: ProgressArchiveStatus;
}

// src/overlay/events.ts
async function flushProgressThenNewChat(): Promise<void>;
async function triggerNewChatWithProgress(
  archiveStatus?: ProgressArchiveStatus // 默认 stale
): Promise<void>;
```

`renderProgressSection()` 是无 I/O 纯函数；`buildProgressSection()` 负责读取文件和日志。`createPostSendIdleWaiter()` 不访问 DOM、localStorage 或 Electron，可通过注入 `subscribe` 和 Vitest fake timers 独立测试。

### 3.2 Mermaid classDiagram

```mermaid
classDiagram
    class ProgressArchiveStatus {
        <<union>>
        archived
        stale
    }

    class ProgressInjectionState {
        <<union>>
        complete
        degraded
        read_required
    }

    class EnsureResult {
        +string folder
        +boolean created
        +string[] createdFiles
    }

    class ProgressSectionResult {
        +string text
        +ProgressInjectionState state
        +boolean needsStatusRead
        +number rulesChars
        +number statusChars
        +number statusLines
        +string reason
    }

    class ProjectProgress {
        <<service>>
        +ensureProgressFolder(projectDir) EnsureResult
        +renderProgressSection(input) ProgressSectionResult
        +buildProgressSection(projectDir) string
        +buildProgressInstruction(projectDir, archiveStatus) string
        +normalizeProgressArchiveStatus(value) ProgressArchiveStatus
    }

    class PromptBuilder {
        <<service>>
        +buildPrompt(options) PromptResult
    }

    class ProjectContext {
        <<service>>
        +sendSystemPrompt(ctx, dir, isCompaction, extraPrompt) Promise
        +initProject(skipPrompt, ctx, dir, isCompaction, extraPrompt) Promise
    }

    class ProgressHandoff {
        <<pure module>>
        +buildProgressGuideMessage(folder) string
        +buildProgressArchiveMessage(projectDir) string
        +createPostSendIdleWaiter(timeoutMs, subscribe) PostSendIdleWaiter
    }

    class PostSendIdleWaiter {
        +Promise~boolean~ wait
        +markSent(sentSeq) void
        +cancel() void
    }

    class Events {
        <<renderer orchestration>>
        +flushProgressThenNewChat() Promise
        +triggerNewChatWithProgress(archiveStatus) Promise
        +maybeInjectProgressGuide() Promise
        +checkAutoCompact() void
    }

    class BridgeApi {
        <<preload adapter>>
        +newConversationWithProgress(projectDir, archiveStatus) Promise
    }

    class SessionIpc {
        <<main process>>
        +new_conversation_with_progress(payload) Promise
        +ensure_progress_folder(projectDir) Promise
        +context_exhausted_continue(payload) Promise
    }

    class Compaction {
        <<service>>
        +runCompaction(projectDir) Promise
        +checkPendingInit() void
    }

    PromptBuilder --> ProjectProgress : 构建并附加进度章节
    ProjectContext --> PromptBuilder : 传入 extraPrompt
    SessionIpc --> ProjectProgress : 确保文件并生成接续指令
    SessionIpc --> ProjectContext : 导航后初始化
    Events --> ProgressHandoff : 生成文案并等待新 idle
    Events --> ProgressArchiveStatus : 传递归档结果
    Events --> BridgeApi : 请求自动新对话
    BridgeApi --> SessionIpc : IPC invoke
    Compaction --> BridgeApi : 初始化压缩后新会话
    ProjectProgress ..> ProgressArchiveStatus : 定义与消费
    ProjectProgress ..> ProgressInjectionState : 输出注入状态
    ProjectProgress ..> EnsureResult : 返回创建结果
    ProjectProgress ..> ProgressSectionResult : 返回渲染元数据
    ProgressHandoff ..> PostSendIdleWaiter : 创建
```

---

## 4. Program Call Flow

### 4.1 初始化/新对话提示词组装

```mermaid
sequenceDiagram
    autonumber
    participant Caller as initProject/显式重建
    participant PC as ProjectContext
    participant PB as PromptBuilder
    participant PP as ProjectProgress
    participant FS as 文件系统
    participant View as AI WebContents

    Caller->>PC: sendSystemPrompt(ctx, dir, isCompaction, extraPrompt)
    PC->>PB: buildPrompt({providerId, selectedDir, isCompaction, extraPrompt})
    PB->>PB: 组装平台模板、工具与其他项目章节
    PB->>PB: 追加 isCompaction 与 extraPrompt
    PB->>PP: buildProgressSection(selectedDir)
    PP->>FS: 读取 RULES.md / STATUS.md（不覆盖文件）
    FS-->>PP: 原始文本
    PP->>PP: renderProgressSection(input)
    alt 满足 1800/70/4800 常态预算
        PP-->>PB: complete 全文 + 结束标记
    else 可通过关键小节降级
        PP-->>PB: degraded 完整关键小节 + 结束标记
    else 关键状态无法完整装入
        PP-->>PB: read-required 通知 + 补读标记，不头部截断
    end
    PB->>PB: 完整性检查 → 进度正文 → 结束标记
    PB-->>PC: {prompt}
    PC->>View: initial-prompt(combined)
    View->>View: AI 检查结束标记；完整不重读，异常仅补读一次
```

### 4.2 new-chat 正常归档与新对话

```mermaid
sequenceDiagram
    autonumber
    participant Hook as onTaskIdle
    participant E as Events
    participant W as PostSendIdleWaiter
    participant Chat as sendToChat
    participant API as BridgeApi
    participant IPC as SessionIpc
    participant PP as ProjectProgress
    participant PC as ProjectContext

    Hook->>E: 阈值达到，checkAutoCompact()
    E->>E: autoCompactTriggering=true，清除 pending guide
    E->>W: createPostSendIdleWaiter(300000, subscribe)
    Note over W: 投递前已订阅，accepting=false
    E->>Chat: sendToChat(v4归档消息, afterSent)
    Chat->>Chat: triggerSend()
    Chat->>W: afterSent → markSent(taskIdleSeq)
    Note over W: 启动计时，仅接受 seq > sentSeq
    Chat-->>E: true
    Hook->>E: 归档任务完成，taskIdleSeq+1
    E->>W: fire(newSeq)
    W-->>E: wait=true
    E->>E: archiveStatus=archived，markGuidedDir
    E->>API: newConversationWithProgress(dir, archived)
    API->>IPC: invoke(new-conversation-with-progress, payload)
    IPC->>PP: ensureProgressFolder(dir)（已有文件不覆盖）
    IPC->>PP: buildProgressInstruction(dir, archived)
    PP-->>IPC: “本次进度已归档”指令
    IPC->>IPC: loadURL(home + projectDir)
    IPC->>PC: did-finish-load 后 initProject(..., instruction)
    PC->>PC: buildPrompt(extraPrompt=instruction)
    PC-->>IPC: 新对话从下一步自动继续
```

### 4.3 超时、异常与投递失败

```mermaid
sequenceDiagram
    autonumber
    participant E as Events
    participant W as PostSendIdleWaiter
    participant Chat as sendToChat
    participant API as BridgeApi
    participant IPC as SessionIpc
    participant PP as ProjectProgress

    alt 投递成功但约3分钟无新 idle
        E->>W: 已 markSent，等待超时
        W-->>E: wait=false
        E->>API: newConversationWithProgress(dir, stale)
        API->>IPC: archiveStatus=stale
        IPC->>PP: buildProgressInstruction(dir, stale)
        PP-->>IPC: “可能使用上次进度；先检查已注入STATUS更新时间/内容”
        IPC-->>E: 成功导航，返回 archiveStatus=stale
        E->>E: Toast 明示异常续接，不伪报成功
    else 归档过程抛异常
        E->>W: cancel() 清理订阅/计时器
        E->>API: newConversationWithProgress(dir, stale)
        Note over E,IPC: 与超时同样诚实降级，不无限等待
    else 5次投递均失败
        E->>W: cancel()
        E->>E: 恢复本次清除的 pending guide（如原有）
        E-->>Chat: 中止自动新对话并提示用户
        Note over E,IPC: 不导航、不无限重试、不写成功文案
    end
```

### 4.4 首次引导与归档互斥

```mermaid
sequenceDiagram
    autonumber
    participant Idle as onTaskIdle
    participant E as Events
    participant Chat as sendToChat

    Idle->>E: taskIdleSeq++ 并分发等待器
    alt autoCompactTriggering=true
        E-->>Idle: 返回；不注入引导、不重复触发
    else 本轮将达到 new-chat 阈值
        E->>E: 跳过 maybeInjectProgressGuide
        E->>E: checkAutoCompact → 唯一归档流程
        Note over E,Chat: 归档消息自行补全GOAL与STATUS锚点
    else 普通任务空闲
        E->>Chat: await maybeInjectProgressGuide（若pending）
        alt 引导投递失败
            E->>E: 恢复 pending，不标记 guided
        else 引导成功
            E->>E: markGuidedDir(folder)
        end
        E->>E: finally → checkAutoCompact()
    end
```

---

## 5. Anything UNCLEAR

以下均给出默认处理，不阻塞实现：

1. **PRD 中 v2/v3/v4 名称冲突**：以当前五文件结构为准，模板与文档统一称 v4；不得恢复 AI_CONTEXT/PROGRESS/TODO/交接笔记。
2. **“每轮注入”的边界**：不新造缓存。现有 `buildPrompt()` 用于初始化、新对话或显式重建；同一网页普通用户轮次不得从 `chat-input.ts` 额外调用它。显式重建重新读取 RULES/STATUS 是允许且必要的。
3. **第三方网页静默截断无法被主进程直接观测**：采用“小预算 + 完整性检查前置 + 结束标记最后 + 一次补读”降低风险；不宣称能做传输级 ACK。如果连完整性检查提示也被截掉，则无法仅靠现有网页接口绝对保证检测，这是外部平台限制。
4. **归档成功的可观测边界**：`archived` 表示归档消息投递后观察到新的 task idle；本次不新增 git 检查或 STATUS mtime 校验。真实写入要求保留在归档指令中，系统不把“仅发送成功”当作 archived。
5. **旧 STATUS 缺少 v4 标题**：渲染器兼容旧“已完成”标题并标记缺失关键标题；不自动重写用户文件。新对话异常兜底只补读一次，不反复迁移。
6. **自定义 RULES 超预算**：当前注入可使用内置精简规则并显式降级，不覆盖自定义 RULES，也不允许它挤掉 STATUS 关键状态。
7. **超时计时起点**：从实际 `afterSent` 开始约 3 分钟，不包含输入框查找和投递重试等待；五次投递失败仍直接中止。
8. **ChatGPT 无 token 数据**：保持现状，不在本次修复阈值能力，也不恢复自动唤醒。
9. **合并基线 tag**：`flash-v0.9.4` 只能在合并、实现和验证完成后新建；设计阶段不提前宣称已打 tag。
10. **文档中的测试数量**：v0.9.4 实际测试数量由工程师运行后填写，不沿用旧数字、不虚构结果。

---

# Part B：Task Decomposition

## 6. Required Packages

无新增第三方依赖，无依赖升级需求。沿用：

```text
- electron@^45.2.3：桌面运行时
- typescript@^7.0.2：TypeScript 编译与类型检查
- react@^19.0.0 / react-dom@^19.0.0：现有 Token 页
- vitest@^5.0.1：专项测试与 fake timers
```

`package.json` 和 `package-lock.json` 本次仅随上游更新版本到 `0.9.4` 并保留 Flash 定制字段；不要为了文本渲染或等待器引入新包。

## 7. Task List（按依赖排序）

### T01：合并 v0.9.4 项目基础设施与 Cuko 上游变化

- **Source Files**：
  - `package.json`
  - `package-lock.json`
  - `src/app/entry.ts`
  - `src/app/cuko-default-workspace.ts`
  - `src/app/cuko-preload.ts`
  - `src/app/cuko-queue.ts`
  - `src/app/cuko-runner.ts`
  - `src/app/ipc/cuko.ts`
  - `src/components/assistant-ui/elements/thread.aui.tsx`
  - `src/ui/cuko/app.tsx`
  - `src/ui/cuko/model-required-dialog.tsx`
  - `src/ui/cuko/queue-dock.tsx`
  - `src/ui/cuko/workspace-prompt-dialog.tsx`
  - 上游 5 个 `test/cuko-*.test.js`、CHANGELOG、release notes 和需求文档
- **Dependencies**：无
- **Priority**：P0
- **完成要点**：master 合并点为 `a1e562b`；`version=0.9.4`；Flash name/appId/productName/artifactName/publish owner/SESSION_DIR/窗口名全部保留；上游 Cuko 队列和默认工作区行为不被定制覆盖。

### T02：实现项目进度 v4 模板、预算和防静默截断注入

- **Source Files**：
  - `src/session/project-progress.ts`
  - `src/session/prompt-builder.ts`
  - `src/session/project-context.ts`
  - `test/session/project-progress.test.js`
  - `test/session/prompt-builder.test.js`
- **Dependencies**：T01
- **Priority**：P0
- **完成要点**：五文件不覆盖已有内容；RULES 精简；STATUS 含当前里程碑完成短摘要；1800/70/4800 预算；结构化降级与 read-required；结束标记最后；`extraPrompt` 只组装一次；正常/异常 `buildProgressInstruction` 文案可直接单测。

### T03：实现归档时序、状态透传和首次引导互斥

- **Source Files**：
  - `src/overlay/progress-handoff.ts`
  - `src/overlay/events.ts`
  - `src/bridge/api.ts`
  - `src/app/ipc/session.ts`
  - `test/overlay/progress-handoff.test.js`
- **Dependencies**：T02
- **Priority**：P0
- **完成要点**：等待器发送前订阅、发送后按 idle 序号激活；去掉 1 秒监听延迟；约 3 分钟超时走 stale；投递失败中止并恢复 pending；归档与首次引导互斥；IPC/preload 可选状态默认 stale；首轮归档补全 GOAL/锚点；耗尽续接字段统一为“阻塞 / 挂起”。

### T04：统一辅助文案、合并文档、生成物与外部模板

- **Source Files**：
  - `src/session/compaction.ts`
  - `src/ui/shell/scripts/pages/token-react.tsx`
  - `src/ui/shell.html`
  - `test/session/compaction.test.js`
  - `CUSTOM_CHANGES.md`
  - `F:\deepseek\合并话术模板.txt`
  - `C:\Users\Administrator\Desktop\合并话术模板.txt`
- **Dependencies**：T02、T03
- **Priority**：P1
- **完成要点**：压缩交接不再固定 git/文件抽查；Token 说明包含异常旧进度提示；重新生成 shell；CUSTOM_CHANGES 更新到 v0.9.4/v4 并清理旧机制；仅在用户明确要求后同步两个外部模板且内容一致。

## 8. Shared Knowledge

- 五文件唯一结构：`RULES.md / STATUS.md / GOAL.md / DECISIONS.md / LOG.md`。
- 当前话术与模板版本统一为 v4；禁止新增 AI_CONTEXT/PROGRESS/TODO/交接笔记引用。
- 所有已有进度文件均不可被 `ensureProgressFolder()` 覆盖；不做旧文件自动迁移。
- 常态预算：STATUS `<=1800` 字符且 `<=70` 行；RULES+STATUS `<=4800` 字符；默认 RULES `<=3000` 字符并应明显更小。
- 6000 是原始单文件异常防御阈值，不是 STATUS 常态预算，也不再用于头部静默截断。
- STATUS 必须含目标锚点、当前里程碑完成短摘要、唯一当前任务、具体下一步、有序待办、阻塞/挂起。
- 一个任务同一时刻只能处于一种状态；挂起事项不主动恢复；建议任务未经用户确认不得执行。
- 注入状态只能是 `complete | degraded | read-required`；关键状态要么完整注入，要么明确一次性补读。
- 完整或无需补读的 degraded 注入均禁止重读 RULES/STATUS；不得通读 GOAL/LOG/DECISIONS 或整个进度目录。
- 正常接续不固定执行 git status/diff/文件抽查；只有下一步依赖工作区或记录冲突时才做最小相关检查。
- 已完成事项不因换对话而复查、重跑测试或重新执行。
- 归档状态只能是 `archived | stale`；所有旧调用和非法 IPC 值默认 `stale`。
- `archived` 必须至少满足“成功投递 + 激活后的新 idle”；仅发送成功不能算归档完成。
- 归档超时/异常自动续接并明确可能使用旧进度；投递失败中止，不无限重试。
- `autoCompactTriggering` 继续负责自动触发防重入；归档与首次引导互斥。
- `buildPrompt()` 不新增每轮缓存；普通用户轮次不得新增进度提醒或提示词重建。
- 所有 IPC 状态均走 `events.ts → bridge/api.ts → app/ipc/session.ts`，禁止页面间另建隐藏存储。
- `src/ui/shell.html` 只能由构建脚本生成。
- 日志只记录注入状态、长度、行数、降级原因和归档结果，不记录完整项目内容。
- Flash 的 name/appId/productName/artifactName/publish owner/SESSION_DIR/窗口名在合并中必须保留；version 取 0.9.4。

## 9. Task Dependency Graph

```mermaid
graph TD
    T01["T01 合并v0.9.4基础设施与Cuko变化"] --> T02["T02 v4模板、预算与注入"]
    T02 --> T03["T03 归档时序、状态透传与互斥"]
    T02 --> T04["T04 辅助文案、文档与生成物"]
    T03 --> T04
```

---

## 10. 测试策略与验收映射

### 10.1 项目进度专项测试

`test/session/project-progress.test.js` 使用临时目录和真实文件系统：

1. `ensureProgressFolder` 只创建五个文件；再次调用不覆盖已有内容；缺文件时只补缺失文件。
2. 默认模板为 v4，包含五个关键状态区域和“当前里程碑已完成”短摘要格式，不包含旧文件名。
3. 默认 STATUS `<=1800/70`，默认 RULES `<=3000`，RULES+STATUS `<=4800`。
4. 正常 `buildProgressSection` 同时含 RULES+STATUS、只有一个进度章节、含结束标记，且不要求重读。
5. 构造含当前里程碑摘要、唯一当前任务、具体下一步、有序待办和阻塞/挂起的典型 STATUS，注入后这些内容均完整存在。
6. RULES 超预算：使用内置精简规则或显式降级，STATUS 关键字段不被挤掉。
7. STATUS 超预算但关键小节可装入：当前任务、下一步、待办完整保留，非关键小节可省略，有明确降级标记。
8. 关键小节自身无法装入：输出 `read-required`，不包含被头部切断的“当前任务/下一步”，要求一次补读。
9. 缺关键标题：不得标记 complete；只允许一次定位补读。
10. `buildProgressInstruction(dir, archived)` 含“本次进度已归档”，stale 含“可能使用上次进度”和“更新时间”；两者均无固定 git 检查、无旧“已挂起”、无无条件 RULES/STATUS 重读指令。

### 10.2 Prompt 组装测试

扩充 `test/session/prompt-builder.test.js`：

- 单次构建最多一个 `## 项目进度` 章节。
- `extraPrompt` 只出现一次，位于完整性检查和进度正文之前。
- 结束标记位于最终 prompt 末尾；`isCompaction` 原断言从“必须全文最后”调整为“存在且位于进度之前”。
- 无 STATUS 的项目不追加进度守卫或进度章节。
- 不为“每轮”新增缓存测试或 chat-input 调用；测试边界明确为初始化/新对话/显式重建。

### 10.3 归档文案与等待器测试

`test/overlay/progress-handoff.test.js` 直接导入新纯模块，不导入整个 events：

- 归档消息含 70 行/1800 字符、GOAL/锚点补全、当前里程碑摘要、阻塞/挂起。
- 归档消息不含 80 行、“只能看到 STATUS”、AI_CONTEXT/PROGRESS/TODO/交接笔记、“已挂起”。
- 首次引导不含无条件“请先读 RULES”；已注入时明确禁止重读。
- 等待器在 `markSent` 前收到 idle 不完成。
- `markSent(sentSeq)` 后收到 `sentSeq+1` 立即完成，即使间隔远小于 1 秒。
- 收到等于或小于基线的序号不完成。
- fake timers 推进到超时时返回 false；cancel 后退订、清计时器且不伪报成功。

### 10.4 压缩与合并回归

- `test/session/compaction.test.js`：有进度交接不含固定 `git status`、`git diff --stat`、抽查文件；含结束标记检查和条件性最小补读。
- 上游新增 Cuko 测试全部运行，确认队列/默认工作区合入完整。
- 检查 off/compact/new-chat 三模式仍互斥；未新增自动唤醒或每轮持续工作提醒。
- 检查 package/entry 品牌字段、Flash 独立 SESSION_DIR 和 publish owner。
- `shell.html` 由脚本生成，相关源码修改后再构建。

### 10.5 建议执行命令

```bash
npm install
node scripts/build-hooks.mjs
node scripts/build-cuko.mjs
npx tsc -p tsconfig.build.json
node scripts/build-tool-api.mjs
node scripts/build-shell.mjs
npm run typecheck
npx vitest run test/session/project-progress.test.js test/session/prompt-builder.test.js test/overlay/progress-handoff.test.js test/session/compaction.test.js
npx vitest run
```

若完整测试仍有上游既有失败，应与干净 `master` 的同一版本结果对照并记录，不能把新增项目进度失败归为“既有失败”豁免。最终由后续验证任务执行真实编译、类型检查、专项测试、全量测试和必要的启动/打包验证。
