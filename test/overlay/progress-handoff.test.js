'use strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import assert from 'node:assert';
import {
  joinFsPath,
  normalizeProgressDirKey,
  buildProgressGuideMessage,
  buildProgressArchiveMessage,
  createPostSendIdleWaiter,
} from '../../src/overlay/progress-handoff.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('joinFsPath 去尾部分隔符并统一正斜杠', () => {
  assert.strictEqual(joinFsPath('F:/project/', 'STATUS.md'), 'F:/project/STATUS.md');
  assert.strictEqual(joinFsPath('F:/project\\', '项目进度'), 'F:/project/项目进度');
});

test('已引导目录比较键统一 Windows 反斜杠和尾部分隔符', () => {
  assert.strictEqual(normalizeProgressDirKey('F:\\p\\项目进度'), 'F:/p/项目进度');
  assert.strictEqual(normalizeProgressDirKey('F:/p/项目进度/'), 'F:/p/项目进度');
  assert.strictEqual(normalizeProgressDirKey('F:\\p\\项目进度'), normalizeProgressDirKey('F:/p/项目进度'));
  assert.notStrictEqual(normalizeProgressDirKey('F:\\p\\项目进度A'), normalizeProgressDirKey('F:\\p\\项目进度B'));
});

test('首次引导使用五文件 v4，不要求无条件读取 RULES', () => {
  const text = buildProgressGuideMessage('F:/project/项目进度');
  for (const value of ['项目进度 v4', 'RULES.md', 'STATUS.md', 'GOAL.md', 'DECISIONS.md', 'LOG.md', '唯一当前任务', '阻塞 / 挂起']) {
    assert.ok(text.includes(value), value);
  }
  assert.ok(!text.includes('请先读一遍'));
  assert.ok(text.includes('不得重读'));
  for (const oldName of ['AI_CONTEXT.md', 'PROGRESS.md', 'TODO.md', '交接笔记']) {
    assert.ok(!text.includes(oldName), oldName);
  }
});

test('归档消息补全 GOAL 锚点，统一 70 行和 1800 字符，且无旧文件口径', () => {
  const text = buildProgressArchiveMessage('F:/project');
  for (const value of ['项目进度 v4', '≤70 行', '≤1800 字符', 'GOAL', '目标锚点', '当前里程碑已完成', '唯一当前任务', '具体下一步', '阻塞 / 挂起']) {
    assert.ok(text.includes(value), value);
  }
  for (const oldText of ['≤ 80 行', '只能看到', 'AI_CONTEXT.md', 'PROGRESS.md', 'TODO.md', '交接笔记', '已挂起']) {
    assert.ok(!text.includes(oldText), oldText);
  }
});

test('等待器在 markSent 前的残留 idle 不会完成', async () => {
  const listeners = new Set();
  const waiter = createPostSendIdleWaiter(1000, (fire) => {
    listeners.add(fire);
    return () => listeners.delete(fire);
  });
  let resolved = false;
  waiter.wait.then((value) => { resolved = value; });
  for (const fire of listeners) fire(1);
  await Promise.resolve();
  assert.strictEqual(resolved, false);
  waiter.markSent(1);
  for (const fire of listeners) fire(1);
  await Promise.resolve();
  assert.strictEqual(resolved, false);
  for (const fire of listeners) fire(2);
  const result = await waiter.wait;
  assert.strictEqual(result, true);
});

test('markSent 后快速到达的新 idle 立即完成且退订', async () => {
  const listeners = new Set();
  const waiter = createPostSendIdleWaiter(1000, (fire) => {
    listeners.add(fire);
    return () => listeners.delete(fire);
  });
  waiter.markSent(7);
  for (const fire of [...listeners]) fire(8);
  assert.strictEqual(await waiter.wait, true);
  assert.strictEqual(listeners.size, 0);
});

test('超时返回 false、清理监听，cancel 不伪报成功', async () => {
  const listeners = new Set();
  const waiter = createPostSendIdleWaiter(1000, (fire) => {
    listeners.add(fire);
    return () => listeners.delete(fire);
  });
  waiter.markSent(0);
  const resultPromise = waiter.wait;
  await vi.advanceTimersByTimeAsync(1000);
  assert.strictEqual(await resultPromise, false);
  assert.strictEqual(listeners.size, 0);

  const waiter2 = createPostSendIdleWaiter(1000, (fire) => {
    listeners.add(fire);
    return () => listeners.delete(fire);
  });
  waiter2.markSent(0);
  waiter2.cancel();
  assert.strictEqual(await waiter2.wait, false);
});

test('重试时重复 markSent 不重启计时，超时以首次发送为准', async () => {
  const listeners = new Set();
  const waiter = createPostSendIdleWaiter(1000, (fire) => {
    listeners.add(fire);
    return () => listeners.delete(fire);
  });
  let resolved = null;
  waiter.wait.then((value) => { resolved = value; });
  waiter.markSent(1);
  await vi.advanceTimersByTimeAsync(600);
  waiter.markSent(1); // 第 2 次投递回调：不得把计时重置到 600ms
  await vi.advanceTimersByTimeAsync(400);
  await Promise.resolve();
  assert.strictEqual(resolved, false);
  assert.strictEqual(listeners.size, 0);
});

test('完成后再次 markSent / cancel 不改变结果，退订只发生一次', async () => {
  const listeners = new Set();
  let unsubscribes = 0;
  const waiter = createPostSendIdleWaiter(1000, (fire) => {
    listeners.add(fire);
    return () => { unsubscribes += 1; listeners.delete(fire); };
  });
  waiter.markSent(3);
  for (const fire of [...listeners]) fire(4);
  assert.strictEqual(await waiter.wait, true);
  waiter.markSent(9);
  waiter.cancel();
  assert.strictEqual(await waiter.wait, true);
  assert.strictEqual(unsubscribes, 1);
  assert.strictEqual(listeners.size, 0);
});
