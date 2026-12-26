'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const { createStorage, migrateLegacyData } = require('./lib/storage');
const sync = require('./lib/sync');
const { watchDirectories } = require('./lib/watcher');

// 开发时放在项目目录，打包后放在 exe 同级目录（asar 内部只读）
const appDir = app.isPackaged ? path.dirname(process.execPath) : __dirname;
// 数据统一放在应用目录下的 data/ 中；可通过 TODO_LIST_DATA_DIR 指定其他位置
const dataDir = process.env.TODO_LIST_DATA_DIR
  ? path.resolve(process.env.TODO_LIST_DATA_DIR)
  : migrateLegacyData(appDir);
const storage = createStorage(dataDir);

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

handle('todo:list', () => storage.listTodos());
handle('done:list', () => storage.listDone());
handle('todo:create', (content) => storage.createTodo(content));
handle('todo:read', (relPath) => storage.readTodo(relPath));
handle('todo:write', (relPath, content) => storage.writeTodo(relPath, content));
handle('todo:priority', (relPath, priority) => storage.setPriority(relPath, priority));
handle('todo:complete', (relPath) => storage.completeTodo(relPath));
handle('todo:redo', (relPath) => storage.redoTodo(relPath));
handle('todo:delete', (relPath) => storage.deleteTodo(relPath));
handle('todo:rename', (relPath, newName) => storage.renameTodo(relPath, newName));
const syncConfigPath = path.join(app.getPath('userData'), 'sync-config.enc');
const syncStatePath = path.join(app.getPath('userData'), 'sync-state.json');

handle('sync:config:get', () => sync.editableConfig(sync.loadConfig(syncConfigPath)));
handle('sync:config:save', (input) => {
  const existing = sync.loadConfig(syncConfigPath) || {};
  return sync.saveConfig(
    syncConfigPath,
    Object.assign({}, input, {
      access_token: input.access_token || existing.access_token || '',
    })
  );
});
ipcMain.handle('sync:run', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const config = sync.loadConfig(syncConfigPath);
    const data = await sync.sync(
      dataDir,
      config,
      (progress) => {
        if (win && !win.isDestroyed()) win.webContents.send('sync:progress', progress);
      },
      syncStatePath
    );
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});
handle('sync:info', () => sync.inspect(sync.loadConfig(syncConfigPath)));

// 外部增删改 Markdown 文件后，通知界面刷新
watchDirectories([path.join(dataDir, 'todo'), path.join(dataDir, 'done')], () => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('data:changed');
  }
});

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1140,
    height: 740,
    minWidth: 760,
    minHeight: 480,
    title: '待办',
    backgroundColor: '#f5f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
