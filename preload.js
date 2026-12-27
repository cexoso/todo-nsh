'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const { marked } = require('marked');
const { stripFrontmatter } = require('./lib/markdown');

marked.setOptions({ gfm: true, breaks: true });

function call(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('todoApi', {
  listTodos: () => call('todo:list'),
  listDone: () => call('done:list'),
  createTodo: (content) => call('todo:create', content),
  importTodo: (name, content) => call('todo:import', name, content),
  readTodo: (relPath) => call('todo:read', relPath),
  writeTodo: (relPath, content) => call('todo:write', relPath, content),
  setPriority: (relPath, priority) => call('todo:priority', relPath, priority),
  completeTodo: (relPath) => call('todo:complete', relPath),
  redoTodo: (relPath) => call('todo:redo', relPath),
  deleteTodo: (relPath) => call('todo:delete', relPath),
  renameTodo: (relPath, newName) => call('todo:rename', relPath, newName),
  openDataDir: () => call('app:open-data-dir'),
  getPrinters: () => call('print:printers'),
  printDetail: (options) => call('app:print', options),
  syncData: () => call('sync:run'),
  syncInfo: () => call('sync:info'),
  getSyncConfig: () => call('sync:config:get'),
  saveSyncConfig: (config) => call('sync:config:save', config),
  onSyncProgress: (listener) => {
    const subscription = (_event, progress) => listener(progress);
    ipcRenderer.on('sync:progress', subscription);
    return () => ipcRenderer.removeListener('sync:progress', subscription);
  },
  onDataChanged: (listener) => {
    const subscription = () => listener();
    ipcRenderer.on('data:changed', subscription);
    return () => ipcRenderer.removeListener('data:changed', subscription);
  },
  renderMarkdown: (markdown) => {
    try {
      return { ok: true, html: marked.parse(stripFrontmatter(markdown)) };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  },
});
