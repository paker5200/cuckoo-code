'use strict';
import { test } from 'vitest';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureProgressFolder,
  renderProgressSection,
  buildProgressSection,
  buildProgressInstruction,
  normalizeProgressArchiveStatus,
} from '../../src/session/project-progress.js';

const EXPECTED_FILES = ['RULES.md', 'STATUS.md', 'GOAL.md', 'DECISIONS.md', 'LOG.md'];

function makeProject() {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-progress-v4-'));
  return { projectDir, ...ensureProgressFolder(projectDir) };
}

function readTemplates(folder) {
  return {
    rules: fs.readFileSync(path.join(folder, 'RULES.md'), 'utf-8').trim(),
    status: fs.readFileSync(path.join(folder, 'STATUS.md'), 'utf-8').trim(),
  };
}

function typicalStatus() {
  return [
    '# 当前状态 v4',
    '更新时间：2026-11-28 10:00 ｜ 下个任务号：T005',
    '',
    '## 锚点',
    '- 目标：交付多步骤任务并保留可接续状态',
    '- GOAL 状态：已定稿·验收 3 条全勾',
    '- 完成判据：验收非空且全勾 + 用户确认',
    '',
    '## 里程碑',
    '- [ ] M2（当前）：接续与归档',
    '',
    '## 当前里程碑已完成（任务号 + 短摘要 + 结果）',
    '- T002 [完成] 完成状态模板｜结果：五文件创建成功',
    '',
    '## 较早完成',
    '- M1：T001 需求梳理完成',
    '',
    '## 当前任务',
    '- T003 [用户] 实现有界注入',
    '  - 进度：关键小节提取完成',
    '  - 下一步：运行 project-progress 专项测试并修复失败',
    '',
    '## 待办',
    '- [ ] T004 [用户] 验证归档时序',
    '',
    '## 阻塞 / 挂起',
    '- T006 —— 等待外部账号；恢复条件：用户提供账号',
  ].join('\n');
}

test('ensureProgressFolder 只创建五文件，重复调用不覆盖，缺失时只补缺失文件', () => {
  const { projectDir, folder, createdFiles } = makeProject();
  try {
    assert.deepStrictEqual([...createdFiles].sort(), [...EXPECTED_FILES].sort());
    assert.deepStrictEqual(fs.readdirSync(folder).sort(), [...EXPECTED_FILES].sort());
    const statusPath = path.join(folder, 'STATUS.md');
    fs.writeFileSync(statusPath, '用户已有状态', 'utf-8');
    fs.rmSync(path.join(folder, 'LOG.md'));
    const second = ensureProgressFolder(projectDir);
    assert.deepStrictEqual(second.createdFiles, ['LOG.md']);
    assert.strictEqual(fs.readFileSync(statusPath, 'utf-8'), '用户已有状态');
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('v4 默认模板包含目标、完成摘要、唯一当前任务、下一步、待办和阻塞挂起', () => {
  const { projectDir, folder } = makeProject();
  try {
    const { rules, status } = readTemplates(folder);
    assert.ok(rules.includes('项目进度规则 v4'));
    assert.ok(status.includes('当前状态 v4'));
    for (const field of ['## 锚点', '## 当前里程碑已完成', '## 当前任务', '下一步：', '## 待办', '## 阻塞 / 挂起']) {
      assert.ok(status.includes(field), field);
    }
    for (const oldName of ['AI_CONTEXT.md', 'PROGRESS.md', 'TODO.md', '交接笔记']) {
      assert.ok(!rules.includes(oldName) && !status.includes(oldName), oldName);
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('默认模板满足 1800/70/4800 常态预算且 RULES 明显小于 3000 字符', () => {
  const { projectDir, folder } = makeProject();
  try {
    const { rules, status } = readTemplates(folder);
    assert.ok(status.length <= 1800, String(status.length));
    assert.ok(status.split(/\r?\n/).length <= 70);
    assert.ok(rules.length <= 3000, String(rules.length));
    assert.ok(rules.length + status.length <= 4800, String(rules.length + status.length));
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('正常 buildProgressSection 同时注入 RULES+STATUS，仅一个章节且结束标记在最后', () => {
  const { projectDir, folder } = makeProject();
  try {
    fs.writeFileSync(path.join(folder, 'STATUS.md'), typicalStatus(), 'utf-8');
    const text = buildProgressSection(projectDir);
    assert.strictEqual((text.match(/^## 项目进度/gm) || []).length, 1);
    assert.ok(text.includes('### 进度规则（来自 RULES.md）'));
    assert.ok(text.includes('T003 [用户] 实现有界注入'));
    assert.ok(text.trimEnd().endsWith('【项目进度注入结束｜状态=complete｜补读STATUS=否】'));
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('典型多步骤 STATUS 的完成摘要、当前任务、下一步、有序待办和挂起均完整注入', () => {
  const { projectDir, folder } = makeProject();
  try {
    const { rules } = readTemplates(folder);
    const status = typicalStatus();
    const result = renderProgressSection({ folder, rules, status });
    assert.strictEqual(result.state, 'complete');
    for (const value of [
      'T002 [完成] 完成状态模板｜结果：五文件创建成功',
      'T003 [用户] 实现有界注入',
      '运行 project-progress 专项测试并修复失败',
      'T004 [用户] 验证归档时序',
      '恢复条件：用户提供账号',
    ]) assert.ok(result.text.includes(value), value);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('RULES 缺失时使用内置精简规则并标记降级，不误报完整', () => {
  const result = renderProgressSection({
    folder: '/tmp/project/项目进度',
    rules: '',
    status: typicalStatus(),
  });
  assert.strictEqual(result.state, 'degraded');
  assert.strictEqual(result.needsStatusRead, false);
  assert.ok(result.text.includes('内置精简版'));
  assert.ok(result.text.includes('RULES缺失或无法读取'));
  assert.ok(!result.text.includes('状态=complete'));
});

test('自定义 RULES 超预算时使用精简规则并不挤掉 STATUS 关键字段', () => {
  const result = renderProgressSection({
    folder: '/tmp/project/项目进度',
    rules: 'R'.repeat(7000),
    status: typicalStatus(),
  });
  assert.strictEqual(result.state, 'degraded');
  assert.strictEqual(result.needsStatusRead, false);
  assert.ok(result.text.includes('内置精简版'));
  assert.ok(result.text.includes('运行 project-progress 专项测试并修复失败'));
  assert.ok(result.text.includes('T004 [用户] 验证归档时序'));
  assert.ok(result.text.includes('状态=degraded｜补读STATUS=否'));
});

test('STATUS 非关键内容超预算时省略非关键小节，关键任务和下一步完整保留', () => {
  const status = typicalStatus() + '\n\n## 已知的坑\n- ' + '旧历史'.repeat(1000) + '\n\n## 项目速查\n- ' + '速查'.repeat(500);
  const result = renderProgressSection({
    folder: '/tmp/project/项目进度',
    rules: '# 简短规则\n- 直接继续。',
    status,
  });
  assert.strictEqual(result.state, 'degraded');
  assert.strictEqual(result.needsStatusRead, false);
  assert.ok(result.text.includes('运行 project-progress 专项测试并修复失败'));
  assert.ok(result.text.includes('T004 [用户] 验证归档时序'));
  assert.ok(!result.text.includes('旧历史旧历史'));
  assert.ok(result.text.includes('省略非关键STATUS小节'));
});

test('关键小节自身超预算时明确 read-required，不输出被头部截断的任务正文', () => {
  const status = typicalStatus().replace('- [ ] T004 [用户] 验证归档时序', '- [ ] T004 [用户] ' + '待办正文'.repeat(1600));
  const result = renderProgressSection({
    folder: '/tmp/project/项目进度',
    rules: '# 简短规则',
    status,
  });
  assert.strictEqual(result.state, 'read-required');
  assert.strictEqual(result.needsStatusRead, true);
  assert.ok(result.text.includes('只补读一次 STATUS.md'));
  assert.ok(!result.text.includes('待办正文待办正文'));
  assert.ok(result.text.includes('状态=read-required｜补读STATUS=是'));
});

test('缺少关键标题或下一步字段时不得标记 complete，要求一次定位补读', () => {
  const missingTodo = typicalStatus().replace(/## 待办[\s\S]*?(?=## 阻塞)/, '');
  const result = renderProgressSection({ folder: '/tmp/p/项目进度', rules: '# 规则', status: missingTodo });
  assert.strictEqual(result.state, 'read-required');
  assert.strictEqual(result.needsStatusRead, true);
  assert.ok(result.text.includes('缺少关键小节'));
  assert.ok(result.text.includes('补读STATUS=是'));
});

test('archived 与 stale 接续语义不同，旧调用和非法值默认 stale', () => {
  const archived = buildProgressInstruction('/tmp/project', 'archived');
  const stale = buildProgressInstruction('/tmp/project', 'stale');
  const legacy = buildProgressInstruction('/tmp/project');
  assert.ok(archived.includes('本次进度已归档'));
  assert.ok(!archived.includes('可能使用上次进度'));
  assert.ok(stale.includes('本次归档超时或未确认完成，可能使用上次进度'));
  assert.ok(stale.includes('已注入 STATUS 的更新时间'));
  assert.ok(legacy.includes('可能使用上次进度'));
  assert.strictEqual(normalizeProgressArchiveStatus('archived'), 'archived');
  for (const invalid of ['stale', 'ok', '', null, undefined, 1, {}]) {
    assert.strictEqual(normalizeProgressArchiveStatus(invalid), 'stale');
  }
  for (const text of [archived, stale]) {
    assert.ok(!text.includes('git status'));
    assert.ok(!text.includes('git diff'));
    assert.ok(!text.includes('已挂起'));
    assert.ok(!text.includes('抽查'));
  }
});

test('STATUS 为空时不得注入 complete，改为明确一次补读', () => {
  const result = renderProgressSection({ folder: '/tmp/p/项目进度', rules: '# 规则', status: '   ' });
  assert.strictEqual(result.state, 'read-required');
  assert.strictEqual(result.needsStatusRead, true);
  assert.strictEqual(result.reason, 'STATUS为空或未读取');
  assert.ok(result.text.includes('只补读一次 STATUS.md'));
  assert.ok(result.text.includes('状态=read-required｜补读STATUS=是'));
  assert.ok(!result.text.includes('状态=complete'));
});

test('STATUS.md 不存在时不注入任何进度章节', () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-progress-none-'));
  try {
    assert.strictEqual(buildProgressSection(projectDir), '');
    assert.strictEqual(buildProgressSection(''), '');
    assert.strictEqual(buildProgressSection(null), '');
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('仅行数超 70 行预算时降级但不丢当前任务、下一步与待办', () => {
  const extra = Array.from({ length: 60 }, (_, i) => '- [ ] T1' + String(i).padStart(2, '0') + ' 短待办');
  const status = typicalStatus().replace('## 待办\n', '## 待办\n' + extra.join('\n') + '\n');
  assert.ok(status.split(/\r?\n/).length > 70, '用例需真正超过行数预算');
  assert.ok(status.length <= 1800, String(status.length));
  const result = renderProgressSection({ folder: '/tmp/p/项目进度', rules: '# 简短规则', status });
  assert.strictEqual(result.state, 'degraded');
  assert.strictEqual(result.needsStatusRead, false);
  assert.ok(result.reason.includes('STATUS超常态预算'));
  assert.ok(result.text.includes('T003 [用户] 实现有界注入'));
  assert.ok(result.text.includes('运行 project-progress 专项测试并修复失败'));
  assert.ok(result.text.includes('T159 短待办'));
  assert.ok(result.text.includes('状态=degraded｜补读STATUS=否'));
});

test('项目目录为空或全空白时 ensureProgressFolder 明确报错', () => {
  assert.throws(() => ensureProgressFolder(''), /项目目录为空/);
  assert.throws(() => ensureProgressFolder('   '), /项目目录为空/);
});
