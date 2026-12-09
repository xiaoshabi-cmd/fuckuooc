const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

// ============================================================
// 全局状态
// ============================================================
let mainWindow = null;
let tray = null;
let taskRunner = null;
const logEmitter = new EventEmitter();
const sessionLogs = []; // 本次运行的日志缓存
const APP_NAME = 'FuckUOOC';
const startHidden = process.argv.includes('--hidden');
const gotSingleLock = app.requestSingleInstanceLock();

// 日志文件目录
const LOGS_DIR = path.join(app.getPath('userData'), 'logs');

if (!gotSingleLock) {
  app.quit();
}

// ============================================================
// 配置文件位置
// 开发态沿用项目根 config.txt；打包后写 userData，
// 避免往只读的安装目录（asar / Program Files）里写配置。
// ============================================================
const IS_PACKAGED = app.isPackaged;
const PROJECT_CONFIG_PATH = path.join(__dirname, '..', 'config.txt');
const USER_CONFIG_PATH = path.join(app.getPath('userData'), 'config.txt');
const CONFIG_PATH = IS_PACKAGED ? USER_CONFIG_PATH : PROJECT_CONFIG_PATH;

// utils/config 在首次 require 时读取该路径
process.env.FUCKUOOC_CONFIG_PATH = CONFIG_PATH;

// 打包后首次启动：把旧的位置（安装目录旁）的配置迁移过来
function migrateLegacyConfig() {
  if (!IS_PACKAGED) return;
  try {
    if (fs.existsSync(CONFIG_PATH)) return;
    if (!fs.existsSync(PROJECT_CONFIG_PATH)) return;
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.copyFileSync(PROJECT_CONFIG_PATH, CONFIG_PATH);
  } catch (err) {
    console.warn('迁移旧配置失败:', err.message);
  }
}
migrateLegacyConfig();

// ============================================================
// 配置模块（统一来源：utils/config.js）
// ============================================================
let configModule = null;

function getConfigModule() {
  if (!configModule) {
    configModule = require('../utils/config');
  }
  return configModule;
}

function readConfig() {
  return getConfigModule().readConfig();
}

function writeConfig(values) {
  return getConfigModule().writeConfig(values);
}

// 业务模块在首次 require 时快照了配置常量，重新开始任务前必须清缓存，
// 否则 GUI 里改完配置点“开始”仍然用旧账号 —— 原来就存在这个问题。
function purgeBusinessModuleCache() {
  const utilsDir = path.join(__dirname, '..', 'utils');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(utilsDir)) delete require.cache[key];
  }
  configModule = null;
}

// ============================================================
// 日志管理
// ============================================================
function ensureLogsDir() {
  if (!fs.existsSync(LOGS_DIR)) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
  }
}

// 日志里出现的密钥一律打码，避免截图/导出把凭据带出去
function scrubSecrets(text) {
  let output = String(text == null ? '' : text);
  try {
    const cfg = readConfig();
    const { maskSecret } = getConfigModule();
    for (const key of ['API_KEY', 'PASSWORD']) {
      const value = String(cfg[key] || '');
      if (value.length >= 6) {
        output = output.split(value).join(maskSecret(value));
      }
    }
  } catch {
    // 配置读不到时按原文输出
  }
  return output;
}

function saveLogsToFile() {
  if (sessionLogs.length === 0) return null;
  ensureLogsDir();
  const now = new Date();
  const filename = `log-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}.txt`;
  const filepath = path.join(LOGS_DIR, filename);
  const lines = sessionLogs.map(entry => {
    const time = entry.timestamp
      ? new Date(entry.timestamp).toLocaleString('zh-CN')
      : new Date().toLocaleString('zh-CN');
    const course = entry.courseName ? `[${entry.courseName}] ` : '';
    return `[${time}] [${entry.level.toUpperCase()}] ${course}${entry.message}`;
  });
  fs.writeFileSync(filepath, lines.join('\n'), 'utf-8');
  logEmitter.emit('log', { level: 'info', message: `日志已保存: ${filepath}`, timestamp: Date.now() });
  return filepath;
}

function exportLogs() {
  return sessionLogs.map(entry => {
    const time = entry.timestamp
      ? new Date(entry.timestamp).toLocaleString('zh-CN')
      : new Date().toLocaleString('zh-CN');
    const course = entry.courseName ? `[${entry.courseName}] ` : '';
    return { time, level: entry.level, courseName: entry.courseName || '', message: entry.message, raw: `[${time}] [${entry.level.toUpperCase()}] ${course}${entry.message}` };
  });
}

// ============================================================
// 开机自启动管理
// ============================================================
function getAutoLaunchStatus() {
  const settings = app.getLoginItemSettings();
  return settings.openAtLogin;
}

function setAutoLaunch(enable) {
  app.setLoginItemSettings({
    openAtLogin: enable,
    path: process.execPath,
    args: ['--hidden']
  });
  logEmitter.emit('log', {
    level: 'info',
    message: `开机自启动已${enable ? '开启' : '关闭'}`
  });
}

// ============================================================
// 任务运行器（封装现有业务逻辑）
// ============================================================
class TaskRunner extends EventEmitter {
  constructor() {
    super();
    this.running = false;
    this.abortController = null;
    this.stats = {
      totalCourses: 0,
      completedCourses: 0,
      failedCourses: 0,
      runningCourses: 0,
      currentCourse: null,
      startTime: null
    };
  }

  async start(options = {}) {
    if (this.running) return;

    // 校验必要配置
    const cfg = readConfig();
    const validation = getConfigModule().validateConfig(cfg);
    if (validation.errors.length > 0) {
      for (const message of validation.errors) {
        logEmitter.emit('log', { level: 'error', message: `配置缺失：${message}`, timestamp: Date.now() });
      }
      this.emit('status', { running: false, stats: this.stats, error: validation.errors.join('；') });
      return;
    }
    for (const message of validation.warnings) {
      logEmitter.emit('log', { level: 'warn', message, timestamp: Date.now() });
    }

    this.running = true;
    this.abortController = new AbortController();
    this.stats = {
      totalCourses: 0,
      completedCourses: 0,
      failedCourses: 0,
      runningCourses: 0,
      currentCourse: null,
      startTime: Date.now()
    };
    this.emit('status', { running: true, stats: this.stats });

    let browserWasClosed = false;
    const originalLog = console.log;
    const originalError = console.error;

    try {
      // 重定向 console 到日志发射器（密钥打码后再进 UI / 日志文件）
      console.log = (...args) => {
        originalLog(...args);
        const message = scrubSecrets(args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' '));
        logEmitter.emit('log', { level: 'info', message, timestamp: Date.now() });
      };
      console.error = (...args) => {
        originalError(...args);
        const message = scrubSecrets(args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' '));
        logEmitter.emit('log', { level: 'error', message, timestamp: Date.now() });
      };

      // 让 GUI 修改后的配置生效，再加载业务逻辑
      purgeBusinessModuleCache();
      const { run } = require('../utils/login');

      const result = await run({
        ...options,
        signal: this.abortController.signal,
        onStats: (update) => {
          this.updateStats(update);
        }
      });

      browserWasClosed = result && result.browserDisconnected === true;

      if (browserWasClosed) {
        this.emit('status', { running: false, stats: this.stats, stopped: true, reason: 'browser_closed' });
      } else if (result && result.stopped === true) {
        this.emit('status', { running: false, stats: this.stats, stopped: true, reason: 'user_stopped' });
      } else {
        this.stats.completedCourses = this.stats.totalCourses;
        this.emit('status', { running: false, stats: this.stats, completed: true });
      }
    } catch (err) {
      logEmitter.emit('log', { level: 'error', message: `任务执行失败: ${err.message}`, timestamp: Date.now() });
      this.emit('status', { running: false, stats: this.stats, error: err.message });
    } finally {
      console.log = originalLog;
      console.error = originalError;
      this.running = false;
      this.abortController = null;

      // 任务结束后按设置执行清理
      const cfgAfter = readConfig();
      if (cfgAfter.AUTO_SAVE_LOG === 'true') {
        saveLogsToFile();
      }
      if (cfgAfter.CLOSE_BROWSER_ON_FINISH === 'true') {
        logEmitter.emit('log', { level: 'info', message: '任务结束，浏览器已由业务逻辑关闭', timestamp: Date.now() });
      }
      if (cfgAfter.CLOSE_APP_ON_FINISH === 'true') {
        logEmitter.emit('log', { level: 'info', message: '任务结束，即将关闭应用...', timestamp: Date.now() });
        setTimeout(() => app.quit(), 1500);
      }
    }
  }

  // 真正把“停止”传到业务层：signal 被 abort 后，学习循环会在下一个检查点退出
  stop() {
    if (!this.running) return;
    if (this.abortController) {
      this.abortController.abort();
    }
    logEmitter.emit('log', { level: 'warn', message: '正在停止任务（当前课程结束后退出）...', timestamp: Date.now() });
    this.emit('status', { running: false, stats: this.stats, stopped: true });
  }

  updateStats(update) {
    Object.assign(this.stats, update);
    this.emit('status', { running: this.running, stats: this.stats });
  }
}

// ============================================================
// 窗口管理
// ============================================================
function createMainWindow() {
  const iconPath = path.join(__dirname, 'renderer', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    backgroundColor: '#1A1D23',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 渲染进程只通过 preload 暴露的白名单 API 通信，无需 node 集成
      sandbox: true,
      webviewTag: false
    },
    show: false
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    const cfg = readConfig();
    const startMinimized = cfg.START_MINIMIZED === 'true';
    if (!startHidden && !startMinimized) {
      mainWindow.show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // 开发模式打开 DevTools
  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools();
  }

  return mainWindow;
}

function createTray() {
  const iconPath = path.join(__dirname, 'renderer', 'icon.png');
  let trayIcon;
  try {
    if (!fs.existsSync(iconPath)) throw new Error('icon file not found');
    const originalIcon = nativeImage.createFromPath(iconPath);
    if (originalIcon.isEmpty()) throw new Error('icon empty');
    // 托盘图标标准尺寸：16x16
    trayIcon = originalIcon.resize({ width: 16, height: 16 });
  } catch (err) {
    console.warn('托盘图标加载失败:', err.message);
    trayIcon = nativeImage.createEmpty();
  }

  tray = new Tray(trayIcon);
  const contextMenu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
    { type: 'separator' },
    { label: '开机自启动', type: 'checkbox', checked: getAutoLaunchStatus(), click: (item) => { setAutoLaunch(item.checked); } },
    { type: 'separator' },
    { label: '退出', click: () => { app.quit(); } }
  ]);

  tray.setToolTip(APP_NAME);
  tray.setContextMenu(contextMenu);

  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ============================================================
// IPC 通信处理
// ============================================================
const MASK_PATTERN = /\*{2,}/;

// GUI 回传的可能是掩码值（用户没改），此时保留磁盘上的真实值
function isMaskedValue(value) {
  return typeof value === 'string' && MASK_PATTERN.test(value);
}

function mergeMaskedSecrets(incoming, current) {
  const next = { ...incoming };
  for (const key of ['API_KEY', 'PASSWORD']) {
    if (Object.prototype.hasOwnProperty.call(next, key) && isMaskedValue(next[key])) {
      next[key] = current[key] || '';
    }
  }
  return next;
}

function setupIPC() {
  // 窗口控制
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  ipcMain.on('window:close', () => mainWindow?.hide());

  // 配置管理（读：脱敏；写：掩码回填）
  ipcMain.handle('config:read', () => getConfigModule().publicConfig(readConfig()));

  ipcMain.handle('config:write', (event, incoming) => {
    try {
      const current = readConfig();
      const next = mergeMaskedSecrets(incoming || {}, current);
      writeConfig(next);
      const validation = getConfigModule().validateConfig(next);
      return {
        success: true,
        path: CONFIG_PATH,
        errors: validation.errors,
        warnings: validation.warnings
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('config:validate', () => {
    const validation = getConfigModule().validateConfig(readConfig());
    return {
      ...validation,
      path: CONFIG_PATH,
      provider: getConfigModule().detectProvider(getConfigModule().API_BASE_URL)
    };
  });

  // 自启动管理
  ipcMain.handle('autostart:status', () => getAutoLaunchStatus());
  ipcMain.handle('autostart:toggle', (event, enable) => {
    setAutoLaunch(enable);
    return getAutoLaunchStatus();
  });

  // 任务管理
  ipcMain.handle('task:start', async (event, options) => {
    if (!taskRunner) {
      taskRunner = new TaskRunner();
      taskRunner.on('status', (status) => {
        mainWindow?.webContents.send('task:status', status);
      });
    }
    await taskRunner.start(options);
    return { success: true };
  });

  ipcMain.handle('task:stop', () => {
    if (taskRunner) taskRunner.stop();
    return { success: true };
  });

  ipcMain.handle('task:status', () => {
    return {
      running: taskRunner?.running || false,
      stats: taskRunner?.stats || null
    };
  });

  // 日志监听
  ipcMain.on('log:subscribe', (event) => {
    const handler = (log) => {
      // 缓存日志
      sessionLogs.push(log);
      if (sessionLogs.length > 5000) sessionLogs.shift();
      if (!event.sender.isDestroyed()) {
        event.sender.send('log:entry', log);
      }
    };
    logEmitter.on('log', handler);
    event.sender.on('destroyed', () => {
      logEmitter.off('log', handler);
    });
  });

  // 日志导出
  ipcMain.handle('log:export', () => exportLogs());
  ipcMain.handle('log:save', () => saveLogsToFile());

  // 系统信息
  ipcMain.handle('system:info', () => {
    const caps = require('../utils/module').getRuntimeCapabilities();
    return {
      nodeVersion: process.version,
      electronVersion: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      appVersion: app.getVersion(),
      configPath: CONFIG_PATH,
      provider: caps
    };
  });
}

// ============================================================
// 应用生命周期
// ============================================================
app.whenReady().then(() => {
  setupIPC();
  createMainWindow();
  createTray();

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
});

app.on('window-all-closed', () => {
  // 不退出，保持托盘运行
});

app.on('before-quit', () => {
  if (taskRunner?.running) {
    taskRunner.stop();
  }
});
