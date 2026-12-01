/**
 * 项目进度 v4：五文件模板、有界注入和自动新对话接续指令。
 *
 * 已有文件绝不覆盖；RULES.md 与 STATUS.md 只在初始化、新对话或显式提示词重建时注入。
 * 本文件刻意不用模板字符串和反斜杠转义，换行统一用 NL。
 */
import fs from 'node:fs';
import path from 'node:path';

export const PROGRESS_FOLDER_NAME = '项目进度';

const NL = String.fromCharCode(10);
const STATUS_BUDGET_CHARS = 1800;
const STATUS_BUDGET_LINES = 70;
const PROGRESS_BUDGET_CHARS = 4800;
const MAX_INJECT_CHARS = 6000;
const PROGRESS_END_MARKER = '【项目进度注入结束';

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

/** RULES.md 默认模板：只保留八组可执行规则，避免静态规则反复占用上下文。 */
const RULES_TEMPLATE = [
  '# 项目进度规则 v4（仅在初始化、新对话或显式重建时注入）',
  '',
  '## 一、接续',
  '- RULES+STATUS 完整注入时不重读，直接执行唯一当前任务的“下一步”；已完成项不复查、不重跑。',
  '',
  '## 二、完整性',
  '- 正文前有完整性检查且末尾有结束标记才视为已注入。缺结束标记或标记为“补读STATUS=是”时，只读一次 STATUS；仍缺特定目标、决策或历史信息，再按需定位 GOAL、DECISIONS、LOG，不整读。',
  '',
  '## 三、工作区检查',
  '- 默认不执行 git 检查；仅下一步依赖工作区状态或记录与实际现象冲突时，做与下一步直接相关的最小检查。',
  '',
  '## 四、任务台账',
  '- 任务号只增不复用；[建议] 不自动执行；WIP=1；同一任务只存在于当前、待办、阻塞 / 挂起或完成记录之一。',
  '',
  '## 五、STATUS',
  '- 整份覆盖，常态 ≤1800 字符且 ≤70 行；当前里程碑完成项写“任务号 + 短摘要 + 结果”，早期历史可压缩为里程碑或编号范围。',
  '',
  '## 六、归档',
  '- 完成任务、新增用户任务、切换里程碑或收到归档指令时更新 STATUS；LOG 只追加不预读，重要取舍才追加 DECISIONS。',
  '',
  '## 七、目标',
  '- GOAL 保存原始完整目标，后续零散选择不得覆盖；GOAL 未定稿与全部完成必须区分，无当前任务且无待办时不得自行找活。',
  '',
  '## 八、边界',
  '- 不扫描整个进度目录，不通读 LOG、GOAL、DECISIONS，不主动恢复阻塞 / 挂起事项，不恢复自动唤醒和每轮持续工作提醒。',
].join(NL);

/** STATUS.md 默认模板：固定标题供渲染器完整提取关键小节。 */
const STATUS_TEMPLATE = [
  '# 当前状态 v4（整份覆盖；≤70 行、≤1800 字符）',
  '更新时间：YYYY-MM-DD HH:mm ｜ 下个任务号：T001',
  '',
  '## 锚点',
  '- 目标：',
  '- GOAL 状态：未定稿 ｜ 已定稿·验收 N 条全勾',
  '- 完成判据：验收非空且全勾 + 用户确认',
  '- 红线（不做）：',
  '',
  '## 里程碑',
  '- [ ] M1（当前）：一句话范围',
  '',
  '## 当前里程碑已完成（任务号 + 短摘要 + 结果）',
  '- （暂无；示例：T001 [完成] 完成XX配置｜结果：相关测试通过）',
  '',
  '## 较早完成（可压缩为里程碑/编号范围；无则写暂无）',
  '- （暂无）',
  '',
  '## 当前任务（WIP=1；任务 / 进度 / 下一步必须齐全）',
  '- （空；有任务时：T002 [用户] 一句话任务）',
  '  - 进度：',
  '  - 下一步：具体文件/函数/命令/交付动作',
  '',
  '## 待办（有序；只列当前里程碑）',
  '- （空）',
  '',
  '## 阻塞 / 挂起（原因 + 恢复条件）',
  '- （空）',
  '',
  '## 已知的坑（≤8 行，过时即删）',
  '- （暂无）',
  '',
  '## 项目速查（≤6 行）',
  '- 技术栈：',
  '- 命令：',
  '- 关键文件：',
].join(NL);

const GOAL_TEMPLATE = [
  '# 总目标（目标 / 验收 / 边界不清时才定位读取；平时看 STATUS 的「锚点」）',
  '',
  '> 记最开始那个完整目标，别用后续零散的确认去覆盖它；取舍进 DECISIONS.md，总目标真变了追加到文末。',
  '',
  '## 当前想法 / 草案（还没定稿；定了就挪进下面的「原始需求」，本节清空回「暂无」）',
  '- （暂无）',
  '',
  '## 原始需求（定稿后尽量一字不差）',
  '',
  '## 交付物（可验收的产物清单）',
  '- ',
  '',
  '## 验收标准（每条都能看 / 能跑，尽量带命令）',
  '- [ ] ',
  '',
  '## 不做什么（范围边界，防跑偏）',
  '- ',
  '',
  '## 依赖 / 外部约束（接口、账号、版本、环境）',
  '- ',
  '',
  '## 目标变更（只在总目标真的变了时追加一行，不动上面的原文）',
  '- （暂无）',
].join(NL);

const DECISIONS_TEMPLATE = [
  '# 重要决策（只定位关键词，不整读；一条一行）',
  '',
  '格式（[决策号] 处填 D01 这类递增号）：- YYYY-MM-DD [决策号] 标题 ｜ 选 X 不选 Y ｜ 因为… ｜ 影响：模块/文件',
  '',
  '规则：定了就不反复推翻；确要改，先看旧行的“因为”，再新写一行并在正文注明“取代 D0x”，说明旧决策为何失效。',
].join(NL);

const LOG_TEMPLATE = [
  '# 工作流水（只追加、按需定位，不整读）',
  '',
  '格式（一条一行，任务号必带）：[任务号] 处填 T001 这类递增号。',
  '- YYYY-MM-DD [任务号] [完成] 关键词：做了什么（涉及文件）',
  '- YYYY-MM-DD [任务号] [挂起] 原因；恢复条件',
  '- YYYY-MM-DD [坑] 现象 → 结论（试过没用的方案）',
].join(NL);

/** 内置精简规则仅在自定义 RULES 超预算时用于降级，不回写用户文件。 */
const COMPACT_RULES = [
  '# 项目进度规则 v4（内置精简版）',
  '- 关键 STATUS 完整时直接执行唯一当前任务的下一步；不重读 RULES/STATUS，不复查或重跑已完成项。',
  '- 缺结束标记或标记要求补读时只读一次 STATUS；其他信息仅按需定位，不整读目录或 GOAL/DECISIONS/LOG。',
  '- 默认不做 git 检查；仅下一步依赖工作区或记录冲突时做最小相关检查。',
  '- WIP=1；[建议] 不自动执行；阻塞 / 挂起事项不主动恢复；无当前任务且无待办时不自行找活。',
].join(NL);

const KEY_SECTION_NAMES = [
  '锚点',
  '里程碑',
  '当前里程碑已完成',
  '已完成',
  '较早完成',
  '当前任务',
  '待办',
  '阻塞/挂起',
] as const;

interface StatusSection {
  name: string;
  text: string;
}

interface KeyStatus {
  text: string;
  sections: StatusSection[];
  missing: string[];
}

function normalizeText(text: string): string {
  const value = String(text || '');
  return (value.charCodeAt(0) === 0xfeff ? value.slice(1) : value).trim();
}

function normalizeHeading(title: string): string {
  return title.replace(/[（(].*$/, '').replace(/\s+/g, '').trim();
}

function findSection(sections: StatusSection[], name: string): StatusSection | undefined {
  return sections.find((section) => section.name === name);
}

/** 按 Markdown 二级标题提取完整关键小节，不按字符切割任务或下一步。 */
function extractKeyStatus(status: string): KeyStatus {
  const lines = status.split(/\r?\n/);
  const headings: Array<{ index: number; title: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^##\s+(.+?)\s*$/);
    if (match) headings.push({ index: i, title: match[1] });
  }

  const preambleEnd = headings.length > 0 ? headings[0].index : lines.length;
  const preamble = lines.slice(0, preambleEnd).join(NL).trim();
  const sections: StatusSection[] = [];
  const wanted = new Set<string>(KEY_SECTION_NAMES);
  for (let i = 0; i < headings.length; i++) {
    const start = headings[i].index;
    const end = i + 1 < headings.length ? headings[i + 1].index : lines.length;
    const name = normalizeHeading(headings[i].title);
    if (!wanted.has(name)) continue;
    const text = lines.slice(start, end).join(NL).trim();
    if (text) sections.push({ name, text });
  }

  const missing: string[] = [];
  for (const required of ['锚点', '里程碑', '当前任务', '待办', '阻塞/挂起']) {
    if (!findSection(sections, required)) missing.push(required);
  }
  if (!findSection(sections, '当前里程碑已完成') && !findSection(sections, '已完成')) {
    missing.push('当前里程碑已完成/已完成');
  }
  const current = findSection(sections, '当前任务');
  if (current && !/(?:^|\n)\s*-?\s*下一步\s*[：:]/.test(current.text)) missing.push('当前任务·下一步');

  const text = [preamble, ...sections.map((section) => section.text)].filter(Boolean).join(NL + NL).trim();
  return { text, sections, missing };
}

function makeEndMarker(state: ProgressInjectionState, needsStatusRead: boolean, reasons: string[]): string {
  const reason = Array.from(new Set(reasons)).join('；').replace(/[|\r\n]+/g, '；');
  return PROGRESS_END_MARKER + '｜状态=' + state + '｜补读STATUS=' + (needsStatusRead ? '是' : '否') +
    (reason ? '｜原因=' + reason : '') + '】';
}

function assembleSection(
  folder: string,
  rules: string,
  status: string,
  rulesLabel: string,
  state: ProgressInjectionState,
  needsStatusRead: boolean,
  reasons: string[],
): string {
  const parts: string[] = [
    '---',
    '## 项目进度（自动注入，按结束标记判断完整性）',
    '',
    '进度文件夹：' + folder,
    '',
  ];
  if (rules) parts.push('### ' + rulesLabel, '', rules, '');
  if (status) parts.push('### 当前状态（来自 STATUS.md）', '', status, '');
  parts.push(makeEndMarker(state, needsStatusRead, reasons));
  return parts.join(NL);
}

function readRequiredSection(folder: string, reasons: string[], includeStatus: string = ''): string {
  const notice = [
    '项目进度无法完整保留关键状态；不要依据残缺内容继续执行。',
    '只补读一次 STATUS.md：' + path.join(folder, 'STATUS.md'),
    '不得用头部截断内容代替完整状态；仍缺目标或决策时只定位读取特定信息。',
  ].join(NL);
  const status = includeStatus ? notice + NL + NL + includeStatus : notice;
  return assembleSection(folder, '', status, '', 'read-required', true, reasons);
}

/**
 * 纯函数：渲染有界项目进度章节。关键小节要么完整保留，要么明确一次补读。
 */
function renderProgressSection(input: ProgressSectionInput): ProgressSectionResult {
  const folder = String(input.folder || '');
  const rules = normalizeText(input.rules);
  const status = normalizeText(input.status);
  const statusLines = status ? status.split(/\r?\n/).length : 0;
  const base = {
    rulesChars: rules.length,
    statusChars: status.length,
    statusLines,
  };
  if (!status) {
    return {
      ...base,
      text: readRequiredSection(folder, ['STATUS为空或未读取']),
      state: 'read-required',
      needsStatusRead: true,
      reason: 'STATUS为空或未读取',
    };
  }

  const keyStatus = extractKeyStatus(status);
  const missingRules = !rules;
  const withinNormalBudget = !missingRules && status.length <= STATUS_BUDGET_CHARS &&
    statusLines <= STATUS_BUDGET_LINES &&
    rules.length + status.length <= PROGRESS_BUDGET_CHARS &&
    rules.length <= MAX_INJECT_CHARS && status.length <= MAX_INJECT_CHARS;
  if (withinNormalBudget && keyStatus.missing.length === 0) {
    return {
      ...base,
      text: assembleSection(folder, rules, status, '进度规则（来自 RULES.md）', 'complete', false, []),
      state: 'complete',
      needsStatusRead: false,
    };
  }

  const reasons: string[] = [];
  if (missingRules) reasons.push('RULES缺失或无法读取');
  if (rules.length + status.length > PROGRESS_BUDGET_CHARS || rules.length > MAX_INJECT_CHARS) {
    reasons.push('自定义RULES超预算');
  }
  if (status.length > STATUS_BUDGET_CHARS || statusLines > STATUS_BUDGET_LINES || status.length > MAX_INJECT_CHARS) {
    reasons.push('STATUS超常态预算');
  }
  if (keyStatus.missing.length > 0) reasons.push('STATUS缺少关键小节：' + keyStatus.missing.join('、'));

  if (!keyStatus.text) {
    const reason = '关键小节缺失或为空';
    return {
      ...base,
      text: readRequiredSection(folder, [...reasons, reason]),
      state: 'read-required',
      needsStatusRead: true,
      reason: reason,
    };
  }
  if (keyStatus.text.length > PROGRESS_BUDGET_CHARS) {
    const reason = '关键小节超预算，未切割当前任务、下一步或待办';
    return {
      ...base,
      text: readRequiredSection(folder, [...reasons, reason]),
      state: 'read-required',
      needsStatusRead: true,
      reason: reason,
    };
  }

  if (keyStatus.text.length < status.length) reasons.push('省略非关键STATUS小节');
  const needsStatusRead = keyStatus.missing.length > 0;
  const state: ProgressInjectionState = needsStatusRead ? 'read-required' : 'degraded';
  if (COMPACT_RULES.length + keyStatus.text.length <= PROGRESS_BUDGET_CHARS) {
    return {
      ...base,
      text: assembleSection(folder, COMPACT_RULES, keyStatus.text, '进度规则（内置精简版）', state, needsStatusRead, reasons),
      state,
      needsStatusRead,
      reason: Array.from(new Set(reasons)).join('；'),
    };
  }
  reasons.push('精简RULES与关键STATUS仍超预算，仅保留关键STATUS');
  return {
    ...base,
    text: assembleSection(folder, '', keyStatus.text, '', state, needsStatusRead, reasons),
    state,
    needsStatusRead,
    reason: Array.from(new Set(reasons)).join('；'),
  };
}

/** 确保五文件存在，已有文件一律不覆盖。 */
function ensureProgressFolder(projectDir: string): EnsureResult {
  if (!projectDir || !projectDir.trim()) {
    throw new Error('项目目录为空，无法创建「项目进度」文件夹');
  }
  const folder = path.join(projectDir, PROGRESS_FOLDER_NAME);
  const createdFiles: string[] = [];
  let created = false;
  if (!fs.existsSync(folder)) {
    fs.mkdirSync(folder, { recursive: true });
    created = true;
  }

  const files: Array<{ name: string; content: string }> = [
    { name: 'RULES.md', content: RULES_TEMPLATE },
    { name: 'STATUS.md', content: STATUS_TEMPLATE },
    { name: 'GOAL.md', content: GOAL_TEMPLATE },
    { name: 'DECISIONS.md', content: DECISIONS_TEMPLATE },
    { name: 'LOG.md', content: LOG_TEMPLATE },
  ];
  for (const file of files) {
    const filePath = path.join(folder, file.name);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, file.content, 'utf-8');
      createdFiles.push(file.name);
      created = true;
    }
  }
  return { folder, created, createdFiles };
}

/** 文件系统包装：只记录注入元数据，不记录项目正文。 */
function buildProgressSection(projectDir: string | null | undefined): string {
  if (!projectDir || !String(projectDir).trim()) return '';
  const folder = path.join(String(projectDir), PROGRESS_FOLDER_NAME);
  const statusPath = path.join(folder, 'STATUS.md');
  if (!fs.existsSync(statusPath)) return '';
  let rules = '';
  let status = '';
  try { rules = fs.readFileSync(path.join(folder, 'RULES.md'), 'utf-8'); } catch (_) { /* 降级处理 */ }
  try { status = fs.readFileSync(statusPath, 'utf-8'); } catch (_) { /* 降级处理 */ }
  const rendered = renderProgressSection({ folder, rules, status });
  console.log('[Cuckoo Progress] 注入状态=' + rendered.state +
    '｜RULES字符=' + rendered.rulesChars +
    '｜STATUS字符=' + rendered.statusChars +
    '｜STATUS行=' + rendered.statusLines +
    '｜补读STATUS=' + (rendered.needsStatusRead ? '是' : '否') +
    (rendered.reason ? '｜原因=' + rendered.reason : ''));
  return rendered.text;
}

function normalizeProgressArchiveStatus(value: unknown): ProgressArchiveStatus {
  return value === 'archived' ? 'archived' : 'stale';
}

/** 生成自动新对话的接续指令；旧调用与非法状态均按 stale 处理。 */
function buildProgressInstruction(
  projectDir: string,
  archiveStatus: ProgressArchiveStatus = 'stale',
): string {
  const folder = path.join(projectDir, PROGRESS_FOLDER_NAME);
  const status = normalizeProgressArchiveStatus(archiveStatus);
  const archiveText = status === 'archived'
    ? '【自动开启的新对话】本次进度已归档到「项目进度」文件夹：' + folder + '。'
    : '【自动开启的新对话】本次归档超时或未确认完成，可能使用上次进度。项目进度文件夹：' + folder +
      '。先核对已注入 STATUS 的更新时间和内容，不得宣称本次归档成功。';
  const integrityText = status === 'archived'
    ? '若结束标记为 complete 或 degraded 且补读STATUS=否，不要重读 RULES.md / STATUS.md。'
    : '只在结束标记缺失、标记要求补读或关键字段缺失时，只补读一次 STATUS；目标或决策的特定信息仍缺失时再定位读取，不通读文件或目录。';
  return archiveText +
    integrityText +
    '请直接从唯一当前任务的具体“下一步”继续，不等待用户确认；已完成项不重做、不复查，阻塞 / 挂起事项不主动恢复。' +
    '默认不执行 git 检查；仅下一步依赖工作区或记录冲突时做最小相关检查。' +
    '若当前任务和待办都为空：GOAL 已定稿、验收非空全勾且用户确认时，停止并给出交付摘要；GOAL 未定稿时说明缺少的目标或验收信息，不得误报完成或自行找活。' +
    '若用户在当前对话发布了新任务，先登记新任务并保留被中断任务的进展和下一步。';
}

export {
  ensureProgressFolder,
  renderProgressSection,
  buildProgressInstruction,
  buildProgressSection,
  normalizeProgressArchiveStatus,
};
export type {
  EnsureResult,
  ProgressArchiveStatus,
  ProgressInjectionState,
  ProgressSectionInput,
  ProgressSectionResult,
};
