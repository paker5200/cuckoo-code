/**
 * 项目进度首次引导、归档文案与 post-send idle 等待器。
 * 本模块不访问 DOM、localStorage 或 Electron，便于独立验证时序。
 */

type IdleFire = (seq: number) => void;

interface PostSendIdleWaiter {
  wait: Promise<boolean>;
  markSent: (sentSeq: number) => void;
  cancel: () => void;
}

const NL = String.fromCharCode(10);

/** 渲染进程路径拼接，统一使用正斜杠（Windows 同样可识别）。 */
function joinFsPath(dir: string, name: string): string {
  return String(dir).replace(/[\\/]+$/, '') + '/' + name;
}

/** 已引导目录的比较键：统一分隔符并去掉尾部分隔符，避免 Windows 路径键不一致。 */
function normalizeProgressDirKey(dir: string): string {
  return String(dir || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 首次维护引导：只在已有明确用户任务时建立目标锚点。 */
function buildProgressGuideMessage(folder: string): string {
  return [
    '【项目进度 v4 维护引导】',
    '项目进度文件夹：' + folder,
    '五文件仅有 RULES.md / STATUS.md / GOAL.md / DECISIONS.md / LOG.md。请根据当前对话最早的用户明确任务开始维护：',
    '1. GOAL.md：形成原始完整目标的草案或定稿，写清交付物、验收标准和边界；后续零散选择不得覆盖原目标。',
    '2. STATUS.md：同步目标锚点，并写清当前里程碑完成事项的“任务号 + 短摘要 + 结果”、唯一当前任务、具体下一步、有序待办、阻塞 / 挂起（原因和恢复条件）。常态 ≤70 行、≤1800 字符。',
    '3. LOG.md：完成事项只追加，不预读；DECISIONS.md 仅在存在重要取舍时追加。',
    '若当前系统提示词已注入 RULES，不得重读；仅当确实未注入且本消息不足以判断规则时，本次读取一次 RULES.md。',
    '没有明确用户任务时不要写目标，不自行找活；[建议] 不自动执行，阻塞 / 挂起事项不主动恢复。',
  ].join(NL);
}

/** 归档指令：即使首轮尚未执行维护引导，也先补 GOAL 与 STATUS 锚点。 */
function buildProgressArchiveMessage(projectDir: string): string {
  const folder = joinFsPath(projectDir, '项目进度');
  return [
    '【自动开启新对话前的项目进度 v4 归档】',
    '当前对话即将因上下文过长而切换。新对话会同时注入 RULES.md + STATUS.md；现在必须真实调用文件写入工具完成归档，口头声称更新不算完成。',
    '1. 若 GOAL.md 未定稿或 STATUS.md 的目标锚点为空，先根据当前对话最早的用户明确任务补 GOAL 草案或定稿，并同步 STATUS 锚点；不得假定首次引导已执行。',
    '2. 整份覆盖 STATUS.md（常态 ≤70 行、≤1800 字符；RULES+STATUS 常态合计 ≤4800 字符），保留固定 v4 标题并写清：',
    '   - 目标锚点、整体进展和当前里程碑；',
    '   - 当前里程碑已完成事项：任务号 + 短摘要 + 结果；早期历史可压缩；',
    '   - 唯一当前任务、当前进度、具体下一步（文件/函数/命令/交付动作）；',
    '   - 有序待办；阻塞 / 挂起事项的原因和恢复条件；同一任务不得重复处于多个状态。',
    '3. LOG.md 只追加本次必要流水，不预读；DECISIONS.md 仅有重要取舍时追加。总目标未变不要改写 GOAL 原文。',
    '4. 五文件仅为 RULES.md / STATUS.md / GOAL.md / DECISIONS.md / LOG.md，不另建其他交接结构。',
    '规则已在系统提示词时不得重读 RULES；本消息已列出必备字段，不把读取 RULES 作为前置条件。',
    '真实写入完成后再简短确认归档结束。项目进度路径：' + folder,
  ].join(NL);
}

/**
 * 创建发送后 idle 等待器：创建时立即订阅，但只在 markSent 后接受更大的序号。
 * 计时从实际发送开始；取消和超时均解析为 false，且只清理一次。
 */
function createPostSendIdleWaiter(
  timeoutMs: number,
  subscribe: (fire: IdleFire) => () => void,
): PostSendIdleWaiter {
  let accepting = false;
  let done = false;
  let sentSeq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: () => void = () => {};
  let resolveWait: (value: boolean) => void = () => {};

  const wait = new Promise<boolean>((resolve) => { resolveWait = resolve; });
  const finish = (value: boolean): void => {
    if (done) return;
    done = true;
    accepting = false;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    try { unsubscribe(); } catch (_) { /* ignore */ }
    unsubscribe = () => {};
    resolveWait(value);
  };
  const fire: IdleFire = (seq: number): void => {
    if (!accepting || done || seq <= sentSeq) return;
    finish(true);
  };

  // 必须在发送前订阅；此时尚未 accepting，残留 idle 会被忽略。
  unsubscribe = subscribe(fire);

  return {
    wait,
    markSent: (seq: number): void => {
      if (done || accepting) return;
      sentSeq = seq;
      accepting = true;
      timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
    },
    cancel: (): void => finish(false),
  };
}

export {
  joinFsPath,
  normalizeProgressDirKey,
  buildProgressGuideMessage,
  buildProgressArchiveMessage,
  createPostSendIdleWaiter,
};
export type { IdleFire, PostSendIdleWaiter };
