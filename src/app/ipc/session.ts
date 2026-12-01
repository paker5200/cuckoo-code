/**
 * IPC：会话列表与导航
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as windowState from '../window.js';
import { getProviderByUrl, getProvider } from '../../providers/registry.js';
import { initProject } from '../../session/project-context.js';
import {
  ensureProgressFolder,
  buildProgressInstruction,
  normalizeProgressArchiveStatus,
} from '../../session/project-progress.js';

const require = createRequire(import.meta.url);
const { ipcMain, dialog, app } = require('electron');

// [022] 依赖注入（app 层注入给 IPC 层，用于按 profile_id 拉起窗口）
let injects: { createWindow?: any; profileManager?: any } = {};
function injectSessionDeps(deps: { createWindow?: any; profileManager?: any }): void {
  injects = { ...injects, ...deps };
}

// 文件树：忽略的目录 + 节点上限（防超大项目）
const TREE_IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'coverage', '.cuckooCode', '.playwright-mcp', '.idea', '.vscode', 'wyp', 'release', 'dist-verify']);
const TREE_MAX_NODES = 50000;
const TREE_MAX_DEPTH = 12;

/** 递归构建文件树（目录在前、各自按名排序） */
function buildFileTree(root: string, rel: string, depth: number, counter: { n: number }): any[] {
  if (depth > TREE_MAX_DEPTH || counter.n > TREE_MAX_NODES) return [];
  let entries: any[];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (_) { return []; }
  const dirs: any[] = [];
  const files: any[] = [];
  for (const e of entries) {
    if (counter.n > TREE_MAX_NODES) break;
    if (e.isDirectory() && TREE_IGNORE_DIRS.has(e.name)) continue;
    const childRel = rel ? rel + '/' + e.name : e.name;
    counter.n++;
    if (e.isDirectory()) {
      dirs.push({ name: e.name, path: childRel, type: 'dir', children: buildFileTree(root, childRel, depth + 1, counter) });
    } else {
      files.push({ name: e.name, path: childRel, type: 'file' });
    }
  }
  // 自然排序：让 v0.8.10 排在 v0.8.9 之后（而非按字符串排在 v0.8.1 后）
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return dirs.concat(files);
}

function registerSessionIpc(): void {
  // 列出当前项目的文件树（只读浏览；忽略 node_modules/.git 等）
  ipcMain.handle('list-project-tree', async (event: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    const dir = (store && store.state && store.state.selectedProjectDir) || null;
    if (!dir) return { success: false, error: '未选择项目目录' };
    try {
      const counter = { n: 0 };
      const tree = buildFileTree(dir, '', 0, counter);
      return { success: true, root: dir, tree, truncated: counter.n > TREE_MAX_NODES };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 读取项目文件内容（只读查看；带大小/二进制保护）
  ipcMain.handle('read-project-file', async (event: any, { relPath }: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    const rootDir = (store && store.state && store.state.selectedProjectDir) || null;
    if (!rootDir) return { success: false, error: '未选择项目目录' };
    if (!relPath || typeof relPath !== 'string') return { success: false, error: '缺少文件路径' };
    // 防目录穿越：拼接后必须在 rootDir 内
    const abs = path.resolve(rootDir, relPath);
    const rootAbs = path.resolve(rootDir);
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
      return { success: false, error: '非法路径' };
    }
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) return { success: false, error: '不是文件' };
      const MAX = 2 * 1024 * 1024; // 2MB 上限
      if (st.size > MAX) return { success: false, error: '文件过大（>' + Math.round(MAX / 1024 / 1024) + 'MB），请用系统程序打开' };
      // 二进制检测：读前 4KB 看是否含 \0
      const fd = fs.openSync(abs, 'r');
      const buf = Buffer.alloc(Math.min(4096, st.size));
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      if (buf.includes(0)) return { success: false, error: '二进制文件，无法文本预览' };
      const content = fs.readFileSync(abs, 'utf-8');
      return { success: true, content, size: st.size };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 用系统默认程序打开文件
  ipcMain.handle('open-project-file-external', async (event: any, { relPath }: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    const rootDir = (store && store.state && store.state.selectedProjectDir) || null;
    if (!rootDir || !relPath) return { success: false, error: '缺少参数' };
    const abs = path.resolve(rootDir, relPath);
    const rootAbs = path.resolve(rootDir);
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return { success: false, error: '非法路径' };
    try {
      const { shell } = require('electron');
      await shell.openPath(abs);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 列出会话（返回 { sessionId, projectDir, title, createdAt, updatedAt }）
  ipcMain.handle('list-sessions', async (event: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    if (!store || !store.state.selectedProjectDir) {
      return { success: true, sessions: [] };
    }
    const all = store.readSessionStore();
    const sessions = Object.keys(all)
      .map((id) => {
        const meta = store.getSessionMeta(id);
        return { sessionId: id, projectDir: meta.projectDir, title: meta.title, createdAt: meta.createdAt, updatedAt: meta.updatedAt };
      })
      .filter((s: any) => s.projectDir === store.state.selectedProjectDir);
    // 兼容旧调用（原本返回 string[]）：附纯 ID 列表
    return { success: true, sessions, sessionIds: sessions.map((s: any) => s.sessionId) };
  });

  // 列出所有会话（供壳页面侧边栏按项目目录分组显示）
  ipcMain.handle('list-all-sessions', async (event: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    if (!store) return { success: true, sessions: [] };
    const all = store.readSessionStore();
    const sessions = Object.keys(all).map((id) => {
      const meta = store.getSessionMeta(id);
      return {
        sessionId: id, projectDir: meta.projectDir, title: meta.title,
        createdAt: meta.createdAt, updatedAt: meta.updatedAt, archived: meta.archived === true,
        // 血缘：子代理/压缩来源
        parentId: meta.parentId || null, kind: meta.kind || null,
        agentName: meta.agentName || null, superseded: meta.superseded === true,
      };
    });
    // [022] 不再过滤无 projectDir 的会话——DSH 语义下"无 cwd 会话"合法存在，
    // 前端会把它们归到「未指定工作区」分组。详见 docs/dsh-compat-decisions.md 9.1。
    return { success: true, sessions, currentSessionId: store.state.currentSessionId || null, archivedProjects: store.getArchivedProjects() };
  });

  // 导出对话日志：弹保存对话框（默认桌面），把渲染进程传来的 JSON 写入文件
  ipcMain.handle('export-session-log', async (event: any, { sessionId, title, json }: any) => {
    if (typeof json !== 'string' || !json) return { success: false, error: '没有可导出的内容' };
    const win = (() => {
      try {
        const ctx = windowState.getContextByWebContents(event.sender);
        return ctx && ctx.win && !ctx.win.isDestroyed() ? ctx.win : null;
      } catch (_) { return null; }
    })();
    // 文件名：标题（去非法字符）+ 会话ID前8位 + 时间
    const safeTitle = String(title || '对话').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').trim().slice(0, 40) || '对话';
    const shortId = String(sessionId || '').slice(0, 8);
    const d = new Date();
    const pad = (n: number) => (n < 10 ? '0' + n : String(n));
    const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    const defaultName = safeTitle + (shortId ? '_' + shortId : '') + '_' + stamp + '.json';
    // 默认目录：桌面
    let defaultDir = '';
    try { defaultDir = app.getPath('desktop'); } catch (_) { /* ignore */ }
    const defaultPath = defaultDir ? path.join(defaultDir, defaultName) : defaultName;

    const saveOpts: any = {
      title: '导出对话日志',
      defaultPath,
      filters: [{ name: 'JSON 文件', extensions: ['json'] }, { name: '所有文件', extensions: ['*'] }],
    };
    const res = win ? dialog.showSaveDialogSync(win, saveOpts) : dialog.showSaveDialogSync(saveOpts);
    if (!res) return { success: false, canceled: true };
    try {
      fs.writeFileSync(res, json, 'utf-8');
      console.log('[Cuckoo Code] 对话日志已导出: ' + res);
      return { success: true, path: res };
    } catch (err: any) {
      console.error('[Cuckoo Code] 导出对话日志失败: ' + err.message);
      return { success: false, error: err.message };
    }
  });

  // 设置会话标题（用户手动重命名）
  ipcMain.handle('set-session-title', async (event: any, { sessionId, title }: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    const t = String(title || '').trim();
    if (!store || !sessionId || !t) return { success: false, error: 'no-store-or-args' };
    store.updateSessionTitle(sessionId, t);
    return { success: true };
  });

  // 归档/取消归档项目
  ipcMain.handle('set-project-archived', async (event: any, { dir, archived }: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    if (!store || !dir) return { success: false, error: 'no-store-or-dir' };
    store.setProjectArchived(dir, archived === true);
    return { success: true };
  });

  // 归档/取消归档会话
  ipcMain.handle('set-session-archived', async (event: any, { sessionId, archived }: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    const store = ctx ? ctx.sessionStore : null;
    if (!store || !sessionId) return { success: false, error: 'no-store-or-id' };
    store.setSessionArchived(sessionId, archived === true);
    return { success: true };
  });

  // 取项目目录信息（全路径 + 创建时间），供侧边栏悬停卡片
  ipcMain.handle('get-dir-info', async (_event: any, { dir }: any) => {
    if (!dir) return { success: false, error: 'no-dir' };
    try {
      const st = fs.statSync(dir);
      const bt = st.birthtime && st.birthtime.getTime() > 0 ? st.birthtime.toISOString() : null;
      return { success: true, dir, createdAt: bt };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // 用指定项目新建对话：拼参数 + 导航到首页。其余全部交给 handleUrlChange。
  ipcMain.handle('new-conversation-for-project', async (event: any, { projectDir }: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    if (!ctx || !ctx.view || ctx.view.webContents.isDestroyed()) return { success: false, error: 'no-view' };
    const provider = ctx.providerId ? getProvider(ctx.providerId) : null;
    const homeUrl = provider && provider.homeUrl ? provider.homeUrl : null;
    if (!homeUrl) return { success: false, error: '当前平台无首页地址' };
    const wc = ctx.view.webContents;
    console.log('[Cuckoo Code] 工作区新建对话 → ' + homeUrl);
    
    // [022] 工作区新建：带项目目录参数导航。不含任何内存状态重置，由 handleUrlChange 消费参数。
    let targetUrl = homeUrl;
    if (projectDir) {
      try {
        const u = new URL(homeUrl);
        u.searchParams.set('cuckoo-project-dir', projectDir);
        targetUrl = u.toString();
      } catch (_) {
        targetUrl = homeUrl + (homeUrl.includes('?') ? '&' : '?') + 'cuckoo-project-dir=' + encodeURIComponent(projectDir);
      }
    }
    
    try { await wc.loadURL(targetUrl); } catch (err: any) { return { success: false, error: err.message }; }
    return { success: true };
  });

  // 用「项目进度」开新对话：确保进度文件夹 → 开新对话 → 初始化项目 → 自动发送"读进度"指令
  // 与 new-conversation-for-project 的区别：不做压缩，靠项目进度文件夹承接上下文；
  // 初始化时 isCompaction=true（末尾追加"请继续你之前的工作"），并追加读进度指令。
  ipcMain.handle('new-conversation-with-progress', async (event: any, payload: any) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    if (!ctx || !ctx.view || ctx.view.webContents.isDestroyed()) return { success: false, error: 'no-view' };
    // 向后兼容旧 projectDir 字符串；旧调用和非法状态一律按 stale，避免伪报归档成功。
    const projectDir = typeof payload === 'string' ? payload : payload && payload.projectDir;
    const archiveStatus = normalizeProgressArchiveStatus(payload && typeof payload === 'object' ? payload.archiveStatus : undefined);
    if (!projectDir || !String(projectDir).trim()) return { success: false, error: '项目目录为空' };

    // 1) 确保「项目进度」文件夹及文件存在（已存在的不覆盖）
    let progressInfo: any = null;
    try {
      progressInfo = ensureProgressFolder(projectDir);
      console.log('[Cuckoo Code] 项目进度文件夹已就绪: ' + progressInfo.folder +
        '（本次新建文件: ' + (progressInfo.createdFiles.join(', ') || '无') + '）');
    } catch (err: any) {
      console.error('[Cuckoo Code] 创建项目进度文件夹失败: ' + err.message);
      return { success: false, error: '创建项目进度文件夹失败: ' + err.message };
    }

    const provider = ctx.providerId ? getProvider(ctx.providerId) : null;
    const homeUrl = provider && provider.homeUrl ? provider.homeUrl : null;
    if (!homeUrl) return { success: false, error: '当前平台无首页地址' };

    const wc = ctx.view.webContents;
    const progressInstruction = buildProgressInstruction(projectDir, archiveStatus);
    console.log('[Cuckoo Code] 用项目进度开新对话 → ' + projectDir + '｜归档状态=' + archiveStatus);

    // 页面加载完成后再初始化（等输入框就绪）
    const onLoad = () => {
      try { wc.off('did-finish-load', onLoad); } catch (_) { /* ignore */ }
      setTimeout(async () => {
        try {
          await initProject(false, ctx, projectDir, true, progressInstruction, false);
        } catch (err: any) {
          console.log('[Cuckoo Code] 新对话初始化项目失败: ' + (err && err.message));
        }
      }, 2000);
    };
    try { wc.on('did-finish-load', onLoad); } catch (_) { /* ignore */ }
    // [定制] URL 带 cuckoo-project-dir：让 handleUrlChange 保住 selectedProjectDir，
    // 避免 loadURL 瞬间被判"未初始化"而弹出网页覆盖层的 first-time-dialog 提示。
    let targetUrl = homeUrl;
    try {
      const u = new URL(homeUrl);
      u.searchParams.set('cuckoo-project-dir', String(projectDir));
      targetUrl = u.toString();
    } catch (_) {
      targetUrl = homeUrl + (homeUrl.includes('?') ? '&' : '?') + 'cuckoo-project-dir=' + encodeURIComponent(String(projectDir));
    }
    try { await wc.loadURL(targetUrl); } catch (err: any) { return { success: false, error: err.message }; }
    return {
      success: true,
      folder: progressInfo.folder,
      created: progressInfo.created,
      createdFiles: progressInfo.createdFiles,
      archiveStatus,
    };
  });

  // 仅确保「项目进度」文件夹存在（不导航、不开新对话）。
  // 用于保存上下文策略为 new-chat 时立即创建文件夹，使当前对话即可开始维护进度。
  ipcMain.handle('ensure-progress-folder', async (_event: any, { projectDir }: any) => {
    if (!projectDir || !String(projectDir).trim()) return { success: false, error: '项目目录为空' };
    try {
      const info = ensureProgressFolder(projectDir);
      console.log('[Cuckoo Code] 项目进度文件夹已就绪: ' + info.folder +
        '（本次新建文件: ' + (info.createdFiles.join(', ') || '无') + '）');
      return { success: true, folder: info.folder, created: info.created, createdFiles: info.createdFiles };
    } catch (err: any) {
      console.error('[Cuckoo Code] 创建项目进度文件夹失败: ' + err.message);
      return { success: false, error: err.message };
    }
  });

  // 上下文耗尽自动续接：从当前窗口 sessionStore 取 projectDir → 导航首页 + 初始化（保留项目目录）
  // pendingText：耗尽瞬间「刚填入、未及发送」的工具结果，带到新会话补发给 AI
  ipcMain.handle('context-exhausted-continue', async (event: any, payload: any = {}) => {
    const ctx = windowState.getContextByWebContents(event.sender);
    if (!ctx || !ctx.view || ctx.view.webContents.isDestroyed()) return { success: false, error: 'no-view' };
    const store = ctx.sessionStore;
    const projectDir = store && store.state ? store.state.selectedProjectDir : null;
    const provider = ctx.providerId ? getProvider(ctx.providerId) : null;
    const homeUrl = provider && provider.homeUrl ? provider.homeUrl : null;
    if (!homeUrl) return { success: false, error: '当前平台无首页地址' };
    const wc = ctx.view.webContents;
    const pendingText = String((payload && payload.pendingText) || '');
    console.log('[Cuckoo Code] 上下文耗尽 → 自动新会话续接，项目目录=' + (projectDir || '(无)') + '，待补发=' + pendingText.length + ' 字符');
    // 续接说明 + 最近的工具结果（作为 extraPrompt 追加到系统提示词末尾）
    let extraPrompt = '';
    if (pendingText) {
      extraPrompt =
        '【续接说明】上一会话因上下文耗尽中断。中断前最后一个工具调用的执行结果如下，' +
        '请据此继续工作（不要重复执行同一工具；如需更多上下文，请用工具读取项目文件）：\n\n' + pendingText;
    }
    // [定制-flash] 上下文耗尽续接保留必要的 v4 进度接续；完整性由结束标记判断。
    try {
      const progressFolder = projectDir ? path.join(String(projectDir), '项目进度') : '';
      if (projectDir && progressFolder && fs.existsSync(path.join(progressFolder, 'STATUS.md'))) {
        extraPrompt += '\n\n【进度上下文】本任务已有「项目进度」文件夹：' + progressFolder + '\n' +
          '结束标记为 complete 或 degraded 且补读STATUS=否时，不要重读 RULES.md / STATUS.md，直接从唯一当前任务的下一步继续。' +
          '若结束标记缺失、要求补读或关键字段缺失，只补读一次 STATUS；已完成项不要重做，阻塞 / 挂起任务不要主动恢复。';
        console.log('[Cuckoo Code] 续接提示词已追加「项目进度」上下文: ' + progressFolder);
      }
    } catch (err: any) {
      console.log('[Cuckoo Code] 读取「项目进度」文件夹失败（忽略）: ' + (err && err.message));
    }
    const onLoad = () => {
      try { wc.off('did-finish-load', onLoad); } catch (_) { /* ignore */ }
      setTimeout(async () => {
        try {
          await initProject(false, ctx, projectDir, false, extraPrompt, false);
        } catch (err: any) {
          console.log('[Cuckoo Code] 续接初始化项目失败: ' + (err && err.message));
        }
      }, 2000);
    };
    try { wc.on('did-finish-load', onLoad); } catch (_) { /* ignore */ }
    // [定制] 同理：有 projectDir 时带 cuckoo-project-dir，避免触发网页覆盖层 first-time-dialog
    let contTargetUrl = homeUrl;
    if (projectDir) {
      try {
        const u = new URL(homeUrl);
        u.searchParams.set('cuckoo-project-dir', String(projectDir));
        contTargetUrl = u.toString();
      } catch (_) {
        contTargetUrl = homeUrl + (homeUrl.includes('?') ? '&' : '?') + 'cuckoo-project-dir=' + encodeURIComponent(String(projectDir));
      }
    }
    try { await wc.loadURL(contTargetUrl); } catch (err: any) { return { success: false, error: err.message }; }
    return { success: true, projectDir: projectDir || null, pendingTextLen: pendingText.length };
  });

  /**
   * [022] 判断两个 URL 是否指向同一会话（用于 navigate-session 的同 URL 跳过）。
   * 规范化：去 hash、去尾斜杠、忽略大小写（Windows 路径 / 域名不敏感）。
   */
  function sameSessionUrl(a: string, b: string): boolean {
    const norm = (u: string) => {
      try {
        const p = new URL(u);
        return (p.origin + p.pathname.replace(/\/+$/, '') + p.search).toLowerCase();
      } catch {
        return u.toLowerCase();
      }
    };
    return norm(a) === norm(b);
  }

  // 导航到会话（支持跨窗口：按 profile_id 找/拉起目标窗口）
  ipcMain.handle('navigate-session', async (event: any, { sessionId }: any) => {
    if (!sessionId) return { success: false, error: '缺少会话ID' };

    // 1. 查数据库拿 webId + profileId
    let targetWebId = sessionId;
    let profileId: string | null = null;
    const db = (globalThis as any).__globalDb;
    if (db) {
      try {
        const row = db.prepare('SELECT web_id, profile_id FROM sessions WHERE logic_id = ?').get(sessionId) as any;
        if (row) {
          if (row.web_id) targetWebId = row.web_id;
          if (row.profile_id) profileId = row.profile_id;
        }
      } catch (_) { /* ignore */ }
    }

    // 2. 按 profileId 找窗口，找不到则主动拉起
    let ctx: any = null;
    if (profileId) {
      ctx = windowState.getWindowByProfileId(profileId);
      if (!ctx && injects.createWindow && injects.profileManager) {
        const prof = injects.profileManager.getProfileById(profileId);
        if (prof) {
          const wid = injects.createWindow(prof);
          ctx = windowState.getWindowContext(wid);
          console.log('[Cuckoo Code] navigate-session: 目标窗口未打开，已主动拉起 ' + profileId);
        }
      }
    }
    // 兜底：当前窗口
    if (!ctx) ctx = windowState.getContextByWebContents(event.sender);

    const view = ctx ? ctx.view : null;
    if (!view || !view.webContents || view.webContents.isDestroyed()) {
      return { success: false, error: '窗口已关闭' };
    }

    // 3. 按当前 provider 拼会话 URL
    let url = null;
    try {
      const provider = getProviderByUrl(view.webContents.getURL());
      if (provider && typeof provider.sessionUrlBase === 'string' && provider.sessionUrlBase) {
        url = provider.sessionUrlBase + targetWebId;
      }
    } catch (_) { /* provider 未识别 */ }
    if (!url) return { success: false, error: '无法确定会话 URL（当前平台未提供 sessionUrlBase）' };

    // 4. 同 URL 不刷新
    try {
      const cur = view.webContents.getURL();
      if (cur && sameSessionUrl(cur, url)) {
        console.log('[Cuckoo Code] navigate-session: 已在目标会话，跳过刷新 | url=' + url);
        return { success: true, skipped: true };
      }
    } catch { /* ignore */ }

    // 5. 导航
    try {
      await view.webContents.loadURL(url);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });
}

export { registerSessionIpc, injectSessionDeps };
