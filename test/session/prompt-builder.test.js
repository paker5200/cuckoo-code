'use strict';
import { test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { ensureProgressFolder } from '../../src/session/project-progress.js';

// Electron 是"外部运行时边界"（其 index.js 导出的是可执行文件路径字符串，非模块）。
// 真实 Electron 下 app.getAppPath() 返回项目根；这里用 Module._load 拦截 require('electron')，
// 把 app 指到真实项目根，从而让 paths/prompt-builder 用真实模板与文件跑起来。
// 这不属于"mock 内部模块"，符合测试哲学（只模拟外部边界）。
const origLoad = Module._load;
Module._load = function (request, _parent, _isMain) {
  if (request === 'electron') {
    return {
      app: {
        getAppPath: () => process.cwd(),
        getPath: () => path.join(process.cwd(), 'test', 'tmp', 'prompt-builder-userdata'),
        isPackaged: false,
      },
    };
  }
  return origLoad.apply(this, arguments);
};

let pb;
beforeAll(async () => {
  pb = await import('../../src/session/prompt-builder.js');
});

afterAll(() => {
  Module._load = origLoad;
});

test('PROMPT_DIR 指向 src/prompt', () => {
  assert.ok(pb.PROMPT_DIR.endsWith(path.join('src', 'prompt')), pb.PROMPT_DIR);
});

test('loadTemplate 已知平台返回非空内容', () => {
  const r = pb.loadTemplate('deepseek');
  assert.ok(r.content.length > 0);
  assert.ok(!r.error);
});

test('loadTemplate 未知 providerId 回退 default.md', () => {
  const r = pb.loadTemplate('no-such-provider-xyz');
  assert.ok(r.content.length > 0, '应回退到 default.md');
  assert.ok(r.path.endsWith('default.md'));
  assert.ok(!r.error);
});

test('loadTemplate provider.getPromptTemplate 优先级最高', async () => {
  const { getProvider } = await import('../../src/providers/registry.js');
  const p = getProvider('deepseek');
  const orig = p.getPromptTemplate;
  p.getPromptTemplate = () => '来自 getPromptTemplate 的模板内容 {{TOOLS_LIST}}';
  try {
    const r = pb.loadTemplate('deepseek');
    assert.strictEqual(r.path, '(provider.getPromptTemplate)');
    assert.ok(r.content.includes('来自 getPromptTemplate'));
  } finally {
    if (orig) p.getPromptTemplate = orig; else delete p.getPromptTemplate;
  }
});

test('loadTemplate provider.getPromptTemplate 返回空则回退文件模板', async () => {
  const { getProvider } = await import('../../src/providers/registry.js');
  const p = getProvider('deepseek');
  const orig = p.getPromptTemplate;
  p.getPromptTemplate = () => '   ';
  try {
    const r = pb.loadTemplate('deepseek');
    assert.ok(r.path.endsWith('deepseek.md'));
  } finally {
    if (orig) p.getPromptTemplate = orig; else delete p.getPromptTemplate;
  }
});

test('loadTemplate provider.getPromptTemplate 抛错时回退文件模板', async () => {
  const { getProvider } = await import('../../src/providers/registry.js');
  const p = getProvider('deepseek');
  const orig = p.getPromptTemplate;
  p.getPromptTemplate = () => { throw new Error('模板方法崩溃'); };
  try {
    const r = pb.loadTemplate('deepseek');
    assert.ok(r.content.length > 0);
    assert.ok(!r.error);
  } finally {
    if (orig) p.getPromptTemplate = orig; else delete p.getPromptTemplate;
  }
});

test('buildPrompt 替换核心占位符', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const r = pb.buildPrompt({ providerId: 'deepseek', selectedDir: tmp });
    assert.ok(!r.error, r.error);
    const p = r.prompt;
    // 占位符应已被替换（不再残留）
    assert.ok(!p.includes('{{TOOLS_LIST}}'));
    assert.ok(!p.includes('{{TOOL_SECTIONS}}'));
    assert.ok(!p.includes('{{PLATFORM_INFO}}'));
    assert.ok(!p.includes('{{PROJECT_DIR}}'));
    assert.ok(!p.includes('{{MCP_SECTION}}'));
    assert.ok(!p.includes('{{TOOL_API_TYPES}}'));
    assert.ok(!p.includes('{{PROJECT_INTRO_SECTION}}'));
    // 项目目录被写入
    assert.ok(p.includes(tmp));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPrompt PLATFORM_INFO 含当前平台信息', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const r = pb.buildPrompt({ providerId: 'deepseek', selectedDir: tmp });
    assert.ok(r.prompt.includes('操作系统'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPrompt isCompaction 包含接续短句', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const r = pb.buildPrompt({ providerId: 'deepseek', selectedDir: tmp, isCompaction: true });
    assert.ok(r.prompt.includes('请继续你之前的工作'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPrompt extraPrompt 只出现一次，完整性检查与进度正文在其后，结束标记最后', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const { folder } = ensureProgressFolder(tmp);
    const statusPath = path.join(folder, 'STATUS.md');
    const status = fs.readFileSync(statusPath, 'utf-8');
    fs.writeFileSync(statusPath, status.replace('- 目标：', '- 目标：验证提示词顺序'), 'utf-8');
    const extra = '唯一额外接续说明-7f3a';
    const r = pb.buildPrompt({
      providerId: 'deepseek',
      selectedDir: tmp,
      isCompaction: true,
      extraPrompt: extra,
    });
    assert.ok(!r.error, r.error);
    const prompt = r.prompt;
    assert.strictEqual(prompt.split(extra).length - 1, 1);
    assert.strictEqual((prompt.match(/^## 项目进度/gm) || []).length, 1);
    const compactionAt = prompt.indexOf('请继续你之前的工作');
    const extraAt = prompt.indexOf(extra);
    const guardAt = prompt.indexOf('【项目进度完整性检查】');
    const sectionAt = prompt.indexOf('## 项目进度');
    assert.ok(compactionAt >= 0 && compactionAt < extraAt);
    assert.ok(extraAt < guardAt && guardAt < sectionAt);
    assert.ok(prompt.trimEnd().endsWith('【项目进度注入结束｜状态=complete｜补读STATUS=否】'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPrompt 无 STATUS 时不追加进度守卫或进度章节', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const r = pb.buildPrompt({ providerId: 'deepseek', selectedDir: tmp, extraPrompt: '额外说明' });
    assert.ok(r.prompt.includes('额外说明'));
    assert.ok(!r.prompt.includes('【项目进度完整性检查】'));
    assert.ok(!r.prompt.includes('## 项目进度'));
    assert.ok(!r.prompt.includes('【项目进度注入结束'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPrompt 无 CUCKOO.md 时 PROJECT_INTRO_SECTION 为空', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const r = pb.buildPrompt({ providerId: 'deepseek', selectedDir: tmp });
    // 没有项目介绍章节
    assert.ok(!r.prompt.includes('## 项目介绍'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPrompt 读取 CUCKOO.md 并注入项目介绍', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const dir = path.join(tmp, '.cuckooCode');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'CUCKOO.md'), '这是一个测试项目的介绍内容', 'utf-8');
    const r = pb.buildPrompt({ providerId: 'deepseek', selectedDir: tmp });
    assert.ok(r.prompt.includes('## 项目介绍'));
    assert.ok(r.prompt.includes('这是一个测试项目的介绍内容'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPrompt 不存在的模板文件走 default（未知 provider）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-pb-'));
  try {
    const r = pb.buildPrompt({ providerId: 'nonexistent-xyz', selectedDir: tmp });
    assert.ok(!r.error);
    assert.ok(r.prompt.length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
