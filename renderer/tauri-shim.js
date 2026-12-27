'use strict';

// 将窗口的 todoApi 桥接到 Tauri 后端命令（保持与 renderer.js 原有接口一致）
(function () {
  const tauri = window.__TAURI__ || {};
  const invoke =
    tauri.core && typeof tauri.core.invoke === 'function'
      ? tauri.core.invoke.bind(tauri.core)
      : null;
  const listen =
    tauri.event && typeof tauri.event.listen === 'function'
      ? tauri.event.listen.bind(tauri.event)
      : null;

  function call(cmd, args) {
    if (!invoke) {
      return Promise.resolve({ ok: false, error: 'Tauri 运行环境未就绪' });
    }
    return invoke(cmd, args || {}).then(
      (data) => ({ ok: true, data }),
      (err) => ({
        ok: false,
        error:
          typeof err === 'string'
            ? err
            : (err && err.message) || String(err),
      })
    );
  }

  const FRONTMATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

  function bodyWithoutFrontmatter(markdown) {
    const text = String(markdown == null ? '' : markdown);
    const match = text.match(FRONTMATTER_RE);
    return match ? text.slice(match[0].length) : text;
  }

  function subscribe(eventName, listener) {
    if (!listen) return () => {};
    let unlistenFn = null;
    let disposed = false;
    listen(eventName, (event) => listener(event.payload)).then((un) => {
      if (disposed) un();
      else unlistenFn = un;
    });
    return () => {
      disposed = true;
      if (unlistenFn) unlistenFn();
    };
  }

  window.todoApi = {
    listTodos: () => call('list_todos'),
    listDone: () => call('list_done'),
    createTodo: (content) => call('create_todo', { content }),
    readDroppedFile: (path) => call('read_dropped_file', { path }),
    importTodo: (name, content) => call('import_todo', { name, content }),
    readTodo: (relPath) => call('read_todo', { relPath }),
    writeTodo: (relPath, content) => call('write_todo', { relPath, content }),
    setPriority: (relPath, priority) => call('set_priority', { relPath, priority }),
    completeTodo: (relPath) => call('complete_todo', { relPath }),
    redoTodo: (relPath) => call('redo_todo', { relPath }),
    deleteTodo: (relPath) => call('delete_todo', { relPath }),
    renameTodo: (relPath, newName) => call('rename_todo', { relPath, newName }),
    openDataDir: () => call('open_data_dir'),
    getPrinters: () => call('get_printers'),
    printDetail: (options) => call('print_detail', { options }),
    syncData: () => call('sync_data'),
    syncInfo: () => call('sync_info'),
    getSyncConfig: () =>
      call('get_sync_config').then((res) => {
        if (res.ok && res.data) {
          const d = res.data;
          res.data = {
            configured: Boolean(d.configured),
            remote: d.remote || '',
            branch: d.branch || '',
            remotePath: d.remote_path || d.remotePath || '',
            hasToken: Boolean(d.has_token),
            access_token: d.access_token || '',
          };
        }
        return res;
      }),
    saveSyncConfig: (config) => call('save_sync_config', { config }),
    onSyncProgress: (listener) => subscribe('sync-progress', listener),
    onDataChanged: (listener) => subscribe('data-changed', listener),
    onDragEvent: (eventName, listener) => subscribe(eventName, listener),
    renderMarkdown: (markdown) => {
      try {
        const body = bodyWithoutFrontmatter(markdown);
        const markedLib = window.marked;
        const parse =
          markedLib && typeof markedLib.parse === 'function'
            ? markedLib.parse
            : typeof markedLib === 'function'
              ? markedLib
              : null;
        if (!parse) throw new Error('marked 未加载');
        return { ok: true, html: parse(body) };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  };
})();
