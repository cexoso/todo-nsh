'use strict';

const api = window.todoApi;
const $ = (selector) => document.querySelector(selector);

const els = {
  quickInput: $('#quick-input'),
  tabs: Array.from(document.querySelectorAll('.tab')),
  list: $('#todo-list'),
  emptyDetail: $('#detail-empty'),
  detail: $('#detail-view'),
  title: $('#detail-title'),
  meta: $('#detail-meta'),
  saveStatus: $('#save-status'),
  preview: $('#preview'),
  editor: $('#editor'),
  toggleMode: $('#toggle-mode-btn'),
  printBtn: $('#print-btn'),
  priority: $('#priority-select'),
  redo: $('#redo-btn'),
  remove: $('#delete-btn'),
  openDataBtn: $('#open-data-btn'),
  dropOverlay: $('#drop-overlay'),
  printLoading: $('#print-loading'),
  printModal: $('#print-modal'),
  printModalTitle: $('#print-modal-title'),
  printPreview: $('#print-preview'),
  printPrinter: $('#print-printer'),
  printDuplex: $('#print-duplex'),
  printCopies: $('#print-copies'),
  printCancel: $('#print-cancel'),
  printConfirm: $('#print-confirm'),
  sync: $('#sync-btn'),
  configBtn: $('#config-btn'),
  configModal: $('#config-modal'),
  configRemote: $('#cfg-remote'),
  configBranch: $('#cfg-branch'),
  configRemotePath: $('#cfg-remote-path'),
  configToken: $('#cfg-token'),
  configCancel: $('#config-cancel'),
  configSave: $('#config-save'),
  focusBtn: $('#focus-btn'),
  focusOverlay: $('#focus-overlay'),
  focusCard: document.querySelector('.focus-card'),
  focusTimer: $('#focus-timer'),
  focusTitle: $('#focus-title'),
  focusContent: $('#focus-content'),
  focusTaskBtn: $('#focus-task-btn'),
  focusStop: $('#focus-stop-btn'),
  syncModal: $('#sync-modal'),
  syncModalTitle: $('#sync-modal-title'),
  syncSteps: $('#sync-steps'),
  syncModalDesc: $('#sync-modal-desc'),
  syncModalCmd: $('#sync-modal-cmd'),
  syncModalActions: $('#sync-modal-actions'),
  syncModalClose: $('#sync-modal-close'),
  confirmModal: $('#confirm-modal'),
  confirmMessage: $('#confirm-message'),
  confirmCancel: $('#confirm-cancel'),
  confirmOk: $('#confirm-ok'),
  toast: $('#toast'),
};

const SYNC_STEPS = [
  { key: 'check', label: '校验 Gitee 配置与仓库' },
  { key: 'download', label: '下载服务器更新' },
  { key: 'merge', label: '自动合并冲突文件' },
  { key: 'upload', label: '上传本地变更' },
  { key: 'finish', label: '完成同步' },
];

const state = {
  view: 'todo',
  items: [],
  selected: null,
  content: '',
  draft: '',
  mode: 'preview',
  syncStatuses: {},
};

let toastTimer = null;
let statusTimer = null;
let saveTimer = null;
let pendingText = null;
let saveChain = Promise.resolve();
let previewSourceMap = new Map();
let confirmResolver = null;
let titleInput = null;
let renaming = false;

const FRONTMATTER_RE = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

function unwrap(res) {
  if (!res || !res.ok) throw new Error((res && res.error) || '操作失败');
  return res.data;
}

function toast(message, isError) {
  els.toast.textContent = message;
  els.toast.classList.toggle('error', Boolean(isError));
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

function setSaveStatus(text) {
  els.saveStatus.textContent = text;
  clearTimeout(statusTimer);
  if (text) {
    statusTimer = setTimeout(() => {
      els.saveStatus.textContent = '';
    }, 1800);
  }
}

async function loadList() {
  try {
    const res = state.view === 'todo' ? await api.listTodos() : await api.listDone();
    state.items = unwrap(res);
    renderList();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderList() {
  els.list.innerHTML = '';

  if (!state.items.length) {
    const empty = document.createElement('div');
    empty.className = 'list-empty';
    empty.textContent =
      state.view === 'todo' ? '暂无待办，在上方输入内容快速创建' : '暂无已完成的待办';
    els.list.appendChild(empty);
    return;
  }

  let currentGroup = null;
  for (const item of state.items) {
    if (state.view === 'done' && item.date && item.date !== currentGroup) {
      currentGroup = item.date;
      const header = document.createElement('div');
      header.className = 'group-header';
      header.textContent = item.date;
      els.list.appendChild(header);
    }

    const row = document.createElement('div');
    row.className = 'list-item';
    if (state.selected && state.selected.relPath === item.relPath) {
      row.classList.add('selected');
    }

    const badge = document.createElement('span');
    const level = item.priority >= 5 ? 'high' : item.priority >= 3 ? 'mid' : 'low';
    badge.className = `priority-badge ${level}`;
    badge.textContent = `P${item.priority}`;
    row.appendChild(badge);

    const text = document.createElement('div');
    text.className = 'item-text';

    const title = document.createElement('div');
    title.className = 'item-title';
    title.textContent = item.title;

    const excerpt = document.createElement('div');
    excerpt.className = 'item-excerpt';
    excerpt.textContent = item.excerpt || '（无更多内容）';

    text.append(title, excerpt);
    row.appendChild(text);

    if (state.view === 'todo') {
      const done = document.createElement('button');
      done.type = 'button';
      done.className = 'item-complete';
      done.title = '标记完成';
      done.textContent = '✓';
      done.addEventListener('click', (event) => {
        event.stopPropagation();
        completeItem(item);
      });
      row.appendChild(done);
    }

    row.addEventListener('click', () => selectItem(item));
    els.list.appendChild(row);
  }
}

function scheduleSave() {
  pendingText = els.editor.value;
  state.draft = pendingText;
  setSaveStatus('保存中…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistDraft, 250);
}

function persistDraft() {
  clearTimeout(saveTimer);
  if (pendingText === null || !state.selected) return;
  const text = pendingText;
  const relPath = state.selected.relPath;
  pendingText = null;

  // 串行写入，避免连续输入时旧内容覆盖新内容
  saveChain = saveChain
    .then(async () => {
      const updated = unwrap(await api.writeTodo(relPath, text));
      if (state.selected && state.selected.relPath === relPath) {
        state.content = text;
        state.selected = Object.assign({}, state.selected, {
          title: updated.title,
          excerpt: updated.excerpt,
        });
        const index = state.items.findIndex((item) => item.relPath === relPath);
        if (index !== -1) state.items[index] = state.selected;
        renderList();
      }
      setSaveStatus('已自动保存');
    })
    .catch((err) => {
      pendingText = text;
      setSaveStatus('保存失败');
      toast(err.message, true);
    });
  return saveChain;
}

async function flushDraft() {
  persistDraft();
  await saveChain;
}

// 目录内文件发生外部增删改时刷新列表与当前详情
async function handleDataChanged() {
  if (renaming) return;
  const previous = state.selected ? state.selected.relPath : null;
  await loadList();

  if (!previous) return;
  const current = state.items.find((item) => item.relPath === previous);
  if (!current) {
    state.selected = null;
    state.content = '';
    state.draft = '';
    state.mode = 'preview';
    setSaveStatus('');
    renderDetail();
    return;
  }

  // 编辑中不覆盖文本域，避免打断正在输入的内容
  if (state.mode === 'edit') return;

  try {
    const content = unwrap(await api.readTodo(current.relPath));
    state.content = content;
    state.draft = content;
    state.selected = current;
    renderDetail();
  } catch (_) {
    /* 文件可能刚被移除，后续事件会清理选中项 */
  }
}

async function selectItem(item) {
  await flushDraft();
  try {
    const content = unwrap(await api.readTodo(item.relPath));
    state.selected = item;
    state.content = content;
    state.draft = content;
    state.mode = 'preview';
    setSaveStatus('');
    renderDetail();
    renderList();
  } catch (err) {
    toast(err.message, true);
  }
}

// 将预览区的文本节点映射回 Markdown 源码偏移，供双击定位光标使用
function buildPreviewSourceMap(source) {
  const match = source.match(FRONTMATTER_RE);
  const map = new Map();
  const walker = document.createTreeWalker(els.preview, NodeFilter.SHOW_TEXT);
  let cursor = match ? match[0].length : 0;
  let node;

  while ((node = walker.nextNode())) {
    const text = node.nodeValue;
    if (!text) continue;
    const offsets = new Array(text.length);
    const direct = source.indexOf(text, cursor);
    if (direct !== -1 && direct <= cursor + text.length + 200) {
      for (let i = 0; i < text.length; i += 1) offsets[i] = direct + i;
      cursor = direct + text.length;
    } else {
      // 文本经过转义或实体转换时逐字符容错对齐，跳过 Markdown 语法字符
      let src = cursor;
      const searchEnd = Math.min(source.length, cursor + text.length * 3 + 200);
      for (let i = 0; i < text.length; i += 1) {
        const found = source.indexOf(text[i], src);
        if (found !== -1 && found <= searchEnd) {
          offsets[i] = found;
          src = found + 1;
        } else {
          offsets[i] = src;
        }
      }
      cursor = src;
    }
    map.set(node, offsets);
  }
  return map;
}

function sourceOffsetFromPoint(clientX, clientY) {
  let node = null;
  let offset = 0;
  const position = document.caretPositionFromPoint
    ? document.caretPositionFromPoint(clientX, clientY)
    : null;
  if (position) {
    node = position.offsetNode;
    offset = position.offset;
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(clientX, clientY);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const offsets = previewSourceMap.get(node);
  if (!offsets || !offsets.length) return null;
  if (offset >= offsets.length) return offsets[offsets.length - 1] + 1;
  return offsets[Math.max(0, offset)];
}

function renderPreview() {
  const res = api.renderMarkdown(state.content);
  if (res && res.ok) {
    els.preview.innerHTML = res.html;
  } else {
    els.preview.textContent = state.content;
    if (res && res.error) toast(res.error, true);
  }
  previewSourceMap = buildPreviewSourceMap(state.content);
}

function renderDetail() {
  if (!state.selected) {
    els.detail.classList.add('hidden');
    els.emptyDetail.classList.remove('hidden');
    return;
  }

  const isDone = state.selected.status === 'done';
  if (isDone) state.mode = 'preview';

  els.emptyDetail.classList.add('hidden');
  els.detail.classList.remove('hidden');
  els.title.textContent = state.selected.title;
  els.meta.textContent = isDone
    ? `已完成 · ${state.selected.date}`
    : `待办 · ${state.selected.name}`;

  const editing = state.mode === 'edit';
  els.preview.classList.toggle('hidden', editing);
  els.editor.classList.toggle('hidden', !editing);
  els.toggleMode.textContent = editing ? '完成' : '编辑';
  els.toggleMode.title = editing ? '完成编辑（Esc）' : '双击预览内容可直接编辑';
  els.toggleMode.classList.toggle('active', editing);
  els.toggleMode.classList.toggle('hidden', isDone);
  els.priority.classList.toggle('hidden', isDone);
  els.priority.value = String(state.selected.priority || 0);
  els.redo.classList.toggle('hidden', !isDone);

  if (editing) {
    els.editor.value = state.draft;
    els.editor.focus();
  } else {
    renderPreview();
  }
}

function enterEdit(caretOffset) {
  if (!state.selected || state.selected.status === 'done') return;
  const selection = window.getSelection();
  if (selection) selection.removeAllRanges();
  state.draft = state.content;
  state.mode = 'edit';
  renderDetail();
  if (Number.isFinite(caretOffset)) {
    const pos = Math.max(0, Math.min(caretOffset, els.editor.value.length));
    els.editor.setSelectionRange(pos, pos);
    const line = els.editor.value.slice(0, pos).split('\n').length - 1;
    const lineHeight = parseFloat(getComputedStyle(els.editor).lineHeight) || 23;
    els.editor.scrollTop = Math.max(0, line * lineHeight - els.editor.clientHeight / 2);
  }
}

async function finishEdit() {
  if (state.mode !== 'edit') return;
  await flushDraft();
  state.mode = 'preview';
  setSaveStatus('');
  renderDetail();
}

function startRename() {
  if (!state.selected || titleInput) return;
  const original = state.selected.title;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'title-input';
  input.value = original;
  input.setAttribute('aria-label', '重命名待办');
  els.title.textContent = '';
  els.title.appendChild(input);
  titleInput = input;
  input.focus();
  input.select();

  let settled = false;
  const finish = async (commit) => {
    if (settled) return;
    settled = true;
    const next = input.value.trim();
    input.remove();
    titleInput = null;
    els.title.textContent = state.selected ? state.selected.title : '';
    if (!commit || !state.selected || next === original) return;
    await commitRename(next);
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

async function commitRename(newName) {
  if (!state.selected || renaming) return;
  const oldRelPath = state.selected.relPath;
  renaming = true;
  try {
    await flushDraft();
    const updated = unwrap(await api.renameTodo(oldRelPath, newName));
    state.selected = Object.assign({}, state.selected, updated);
    await loadList();
    const current = state.items.find((item) => item.relPath === updated.relPath);
    if (current) state.selected = current;
    els.title.textContent = state.selected.title;
    renderList();
    toast('已重命名');
  } catch (err) {
    toast(err.message, true);
  } finally {
    renaming = false;
  }
}

async function quickCreate() {
  await flushDraft();
  const value = els.quickInput.value.trim();
  if (!value) {
    toast('请输入待办内容');
    els.quickInput.focus();
    return;
  }
  try {
    const created = unwrap(await api.createTodo(value));
    els.quickInput.value = '';
    if (state.view !== 'todo') {
      state.view = 'todo';
      updateTabs();
    }
    await loadList();
    const item = state.items.find((entry) => entry.relPath === created.relPath) || created;
    await selectItem(item);
    toast('已创建待办');
  } catch (err) {
    toast(err.message, true);
  }
}

let printing = false;

async function loadPrinters() {
  els.printPrinter.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '正在获取打印机…';
  els.printPrinter.appendChild(placeholder);
  els.printConfirm.disabled = true;
  try {
    const printers = unwrap(await api.getPrinters());
    els.printPrinter.innerHTML = '';
    if (!printers.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '系统默认打印机';
      els.printPrinter.appendChild(opt);
    } else {
      // 倒序展示打印机列表，仍默认选中系统默认打印机
      const ordered = printers.slice().reverse();
      let defaultIndex = ordered.findIndex((printer) => printer.isDefault);
      if (defaultIndex < 0) defaultIndex = 0;
      ordered.forEach((printer, index) => {
        const opt = document.createElement('option');
        opt.value = printer.name;
        opt.textContent = printer.displayName || printer.name;
        if (index === defaultIndex) opt.selected = true;
        els.printPrinter.appendChild(opt);
      });
    }
  } catch (_) {
    els.printPrinter.innerHTML = '';
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '系统默认打印机';
    els.printPrinter.appendChild(opt);
  } finally {
    els.printConfirm.disabled = false;
  }
}

async function printDetail() {
  if (!state.selected) {
    toast('请先选择一个待办', true);
    return;
  }
  if (state.mode === 'edit') await finishEdit();
  els.printModalTitle.textContent = `打印 - ${state.selected.title}`;
  els.printPreview.innerHTML = els.preview.innerHTML;
  els.printDuplex.value = 'simplex';
  els.printCopies.value = '1';
  els.printModal.classList.remove('hidden');
  await loadPrinters();
}

function closePrintModal() {
  els.printModal.classList.add('hidden');
}

async function confirmPrint() {
  const deviceName = els.printPrinter.value || '';
  const duplex = els.printDuplex.value || 'simplex';
  const copies = Math.max(1, Math.min(99, Number(els.printCopies.value) || 1));
  const title = state.selected ? state.selected.title : '';
  const markdown = state.content || '';
  closePrintModal();
  if (printing) return;
  printing = true;
  els.printBtn.disabled = true;
  els.printLoading.classList.remove('hidden');
  // 先让 loading 渲染出来，再触发可能阻塞主进程的打印调用
  await new Promise((resolve) =>
    requestAnimationFrame(() => setTimeout(resolve, 80))
  );
  try {
    const result = unwrap(
      await api.printDetail({ deviceName, copies, duplex, title, markdown })
    );
    const reason = (result && result.failureReason) || '';
    if (result && result.success === false && reason && !/cancel|取消/i.test(reason)) {
      toast(`打印失败：${reason}`, true);
    } else if (result && result.success) {
      toast('已发送到打印机');
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    els.printLoading.classList.add('hidden');
    els.printBtn.disabled = false;
    printing = false;
  }
}

async function openDataDir() {
  try {
    unwrap(await api.openDataDir());
  } catch (err) {
    toast(err.message, true);
  }
}

async function importDroppedPaths(paths) {
  const list = Array.isArray(paths) ? paths.filter((p) => /\.(md|txt)$/i.test(p)) : [];
  if (!list.length) {
    toast('仅支持拖入 .md 或 .txt 文件', true);
    return;
  }
  await flushDraft();
  let added = 0;
  let lastItem = null;
  for (const filePath of list) {
    try {
      const file = unwrap(await api.readDroppedFile(filePath));
      const created = unwrap(await api.importTodo(file.name, file.content));
      lastItem = created;
      added += 1;
    } catch (err) {
      toast(`${filePath} 导入失败：${err.message}`, true);
    }
  }
  if (!added) return;
  if (state.view !== 'todo') {
    state.view = 'todo';
    updateTabs();
  }
  await loadList();
  if (lastItem) {
    const item = state.items.find((entry) => entry.relPath === lastItem.relPath) || lastItem;
    await selectItem(item);
  }
  toast(`已添加 ${added} 个待办`);
}

async function completeItem(item) {
  await flushDraft();
  try {
    unwrap(await api.completeTodo(item.relPath));
    if (state.selected && state.selected.relPath === item.relPath) {
      state.selected = null;
      state.content = '';
      state.draft = '';
      state.mode = 'preview';
      setSaveStatus('');
      renderDetail();
    }
    await loadList();
    toast('已完成，已移入 done 目录');
  } catch (err) {
    toast(err.message, true);
  }
}

async function changePriority() {
  if (!state.selected || state.selected.status === 'done') return;
  await flushDraft();
  const relPath = state.selected.relPath;
  try {
    const updated = unwrap(await api.setPriority(relPath, Number(els.priority.value)));
    const content = unwrap(await api.readTodo(relPath));
    state.content = content;
    state.draft = content;
    state.selected = Object.assign({}, state.selected, updated);
    if (state.mode === 'edit') els.editor.value = content;
    const index = state.items.findIndex((item) => item.relPath === relPath);
    if (index !== -1) state.items[index] = state.selected;
    renderDetail();
    renderList();
    toast('优先级已更新');
  } catch (err) {
    toast(err.message, true);
  }
}

async function redoSelected() {
  if (!state.selected) return;
  await flushDraft();
  try {
    const copy = unwrap(await api.redoTodo(state.selected.relPath));
    state.view = 'todo';
    state.selected = null;
    state.content = '';
    state.draft = '';
    state.mode = 'preview';
    setSaveStatus('');
    updateTabs();
    await loadList();
    const item = state.items.find((entry) => entry.relPath === copy.relPath) || copy;
    await selectItem(item);
    toast('已复制到待办列表');
  } catch (err) {
    toast(err.message, true);
  }
}

function askConfirm(message) {
  els.confirmMessage.textContent = message;
  els.confirmModal.classList.remove('hidden');
  els.confirmOk.focus();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function closeConfirm(result) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  els.confirmModal.classList.add('hidden');
  resolve(result);
}

async function removeSelected() {
  if (!state.selected) return;
  const relPath = state.selected.relPath;
  if (!(await askConfirm('确定删除这个待办项吗？此操作不可撤销。'))) return;
  await flushDraft();
  try {
    unwrap(await api.deleteTodo(relPath));
    if (state.selected && state.selected.relPath === relPath) {
      state.selected = null;
      state.content = '';
      state.draft = '';
      state.mode = 'preview';
      setSaveStatus('');
      renderDetail();
    }
    await loadList();
    toast('已删除');
  } catch (err) {
    toast(err.message, true);
  }
}

function renderSyncSteps() {
  els.syncSteps.innerHTML = '';
  for (const step of SYNC_STEPS) {
    const status = state.syncStatuses[step.key] || 'pending';
    const row = document.createElement('div');
    row.className = `sync-step ${status}`;

    const icon = document.createElement('span');
    icon.className = 'sync-step-icon';
    icon.textContent =
      status === 'done' ? '✓' : status === 'failed' ? '!' : status === 'running' ? '·' : '';

    const label = document.createElement('span');
    label.className = 'sync-step-label';
    label.textContent = step.label;
    row.append(icon, label);

    const message = state.syncStatuses[`${step.key}Message`];
    if (message) {
      const text = document.createElement('span');
      text.className = 'sync-step-message';
      text.textContent = message;
      row.appendChild(text);
    }

    els.syncSteps.appendChild(row);
  }
}

function setSyncStep(progress) {
  state.syncStatuses[progress.key] = progress.status;
  state.syncStatuses[`${progress.key}Message`] = progress.message || '';
  renderSyncSteps();
}

function showSyncModal(title, desc, command, closable) {
  els.syncModalTitle.textContent = title;
  els.syncModalDesc.textContent = desc || '';
  els.syncModalDesc.classList.toggle('hidden', !desc);
  els.syncModalCmd.textContent = command || '';
  els.syncModalCmd.classList.toggle('hidden', !command);
  els.syncModalActions.classList.toggle('hidden', !closable);
  els.syncModal.classList.remove('hidden');
}

function hideSyncModal() {
  els.syncModal.classList.add('hidden');
}

async function openConfigModal() {
  try {
    const cfg = unwrap(await api.getSyncConfig());
    els.configRemote.value = (cfg && cfg.remote) || '';
    els.configBranch.value = (cfg && cfg.branch) || '';
    els.configRemotePath.value = (cfg && cfg.remotePath) || '';
    els.configToken.value = (cfg && cfg.access_token) || '';
  } catch (err) {
    toast(err.message, true);
  }
  els.configModal.classList.remove('hidden');
  els.configRemote.focus();
}

function hideConfigModal() {
  els.configModal.classList.add('hidden');
}

async function saveConfigSettings() {
  try {
    unwrap(
      await api.saveSyncConfig({
        remote: els.configRemote.value,
        branch: els.configBranch.value,
        remotePath: els.configRemotePath.value,
        access_token: els.configToken.value,
      })
    );
    hideConfigModal();
    toast('Gitee 同步设置已保存');
  } catch (err) {
    toast(err.message, true);
  }
}

async function runSync() {
  await flushDraft();
  try {
    const cfg = unwrap(await api.getSyncConfig());
    if (!cfg || !cfg.configured) {
      await openConfigModal();
      return;
    }
  } catch (err) {
    toast(err.message, true);
    return;
  }

  state.syncStatuses = {};
  renderSyncSteps();
  showSyncModal('正在同步', '', '', false);
  els.sync.disabled = true;

  const unsubscribe = api.onSyncProgress(setSyncStep);
  try {
    const result = unwrap(await api.syncData());
    if (result.state === 'ok') {
      const parts = [
        `下载 ${result.downloaded} 个`,
        `上传 ${result.uploaded} 个`,
        `自动合并 ${result.merged} 个`,
      ];
      if (result.deletedLocal) parts.push(`删除本地 ${result.deletedLocal} 个`);
      if (result.deletedRemote) parts.push(`删除远端 ${result.deletedRemote} 个`);
      if (result.conflicts.length) {
        parts.push(`已合并冲突文件：${result.conflicts.join('、')}`);
      }
      showSyncModal('同步完成', parts.join('；'), '', true);
    } else if (result.state === 'unconfigured') {
      showSyncModal(
        '同步信息不完整',
        '配置文件中的 Gitee 仓库地址或私人令牌不完整，请点击「设置」重新配置。',
        '',
        true
      );
    } else if (result.state === 'error') {
      showSyncModal(
        '同步失败',
        `失败步骤：${result.step}。${result.message || '未知错误'}`,
        '',
        true
      );
    }
  } catch (err) {
    showSyncModal('同步失败', err.message, '', true);
  } finally {
    unsubscribe();
    els.sync.disabled = false;
  }
}

function updateTabs() {
  els.tabs.forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === state.view);
  });
}

async function switchView(view) {
  await flushDraft();
  state.view = view;
  state.selected = null;
  state.content = '';
  state.draft = '';
  state.mode = 'preview';
  setSaveStatus('');
  updateTabs();
  renderDetail();
  await loadList();
}

// 专注计时仅在内存中运行，不写文件、不做记录
const FOCUS_SECONDS = 25 * 60;
let focusInterval = null;
let focusEndAt = 0;

function formatCountdown(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

function tickFocus() {
  const remaining = (focusEndAt - Date.now()) / 1000;
  if (remaining <= 0) {
    stopFocus(true);
    return;
  }
  els.focusTimer.textContent = formatCountdown(remaining);
}

function startFocus(options) {
  if (focusInterval) return;
  const opts = options || {};
  focusEndAt = Date.now() + FOCUS_SECONDS * 1000;
  els.focusTimer.textContent = formatCountdown(FOCUS_SECONDS);
  els.focusTitle.textContent = opts.title || '';
  els.focusTitle.classList.toggle('hidden', !opts.title);
  els.focusContent.innerHTML = opts.html || '';
  els.focusContent.classList.toggle('hidden', !opts.html);
  els.focusCard.classList.toggle('has-content', Boolean(opts.html));
  els.focusBtn.classList.add('hidden');
  els.focusOverlay.classList.remove('hidden');
  focusInterval = setInterval(tickFocus, 250);
}

function stopFocus(completed) {
  clearInterval(focusInterval);
  focusInterval = null;
  els.focusOverlay.classList.add('hidden');
  els.focusContent.innerHTML = '';
  els.focusContent.classList.add('hidden');
  els.focusCard.classList.remove('has-content');
  els.focusTitle.textContent = '';
  els.focusTitle.classList.add('hidden');
  els.focusBtn.classList.remove('hidden');
  if (completed) toast('专注完成');
}

function startTaskFocus() {
  if (!state.selected) {
    toast('请先选择一个待办', true);
    return;
  }
  if (state.mode === 'edit') return;
  const res = api.renderMarkdown(state.content);
  const html = res && res.ok ? res.html : `<pre>${state.content}</pre>`;
  startFocus({ title: state.selected.title, html });
}

els.quickInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') quickCreate();
});

els.tabs.forEach((tab) => {
  tab.addEventListener('click', () => switchView(tab.dataset.view));
});

els.title.addEventListener('dblclick', startRename);
els.toggleMode.addEventListener('click', () => {
  if (state.mode === 'edit') {
    finishEdit();
  } else {
    enterEdit();
  }
});

els.preview.addEventListener('dblclick', (event) => {
  if (!state.selected || state.selected.status === 'done') return;
  const offset = sourceOffsetFromPoint(event.clientX, event.clientY);
  enterEdit(offset === null ? state.content.length : offset);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || titleInput) return;
  if (confirmResolver) {
    event.preventDefault();
    closeConfirm(false);
    return;
  }
  if (!els.printModal.classList.contains('hidden')) {
    event.preventDefault();
    closePrintModal();
    return;
  }
  if (!els.configModal.classList.contains('hidden')) {
    event.preventDefault();
    hideConfigModal();
    return;
  }
  if (state.mode !== 'edit') return;
  if (
    !els.syncModal.classList.contains('hidden') ||
    !els.focusOverlay.classList.contains('hidden')
  ) {
    return;
  }
  event.preventDefault();
  finishEdit();
});
els.confirmOk.addEventListener('click', () => closeConfirm(true));
els.confirmCancel.addEventListener('click', () => closeConfirm(false));
els.confirmModal.addEventListener('click', (event) => {
  if (event.target === els.confirmModal) closeConfirm(false);
});
els.redo.addEventListener('click', redoSelected);
els.remove.addEventListener('click', removeSelected);
els.printBtn.addEventListener('click', printDetail);
els.printConfirm.addEventListener('click', confirmPrint);
els.printCancel.addEventListener('click', closePrintModal);
els.openDataBtn.addEventListener('click', openDataDir);

// Tauri 在 Windows WebView2 下通过原生事件传递拖入的文件路径
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('drop', (event) => event.preventDefault());
api.onDragEvent('tauri://drag-enter', () => els.dropOverlay.classList.remove('hidden'));
api.onDragEvent('tauri://drag-over', () => els.dropOverlay.classList.remove('hidden'));
api.onDragEvent('tauri://drag-leave', () => els.dropOverlay.classList.add('hidden'));
api.onDragEvent('tauri://drag-drop', (payload) => {
  els.dropOverlay.classList.add('hidden');
  importDroppedPaths(payload && payload.paths);
});
els.priority.addEventListener('change', changePriority);
els.editor.addEventListener('input', scheduleSave);
els.sync.addEventListener('click', runSync);
els.syncModalClose.addEventListener('click', hideSyncModal);
els.configBtn.addEventListener('click', openConfigModal);
els.configCancel.addEventListener('click', hideConfigModal);
els.configSave.addEventListener('click', saveConfigSettings);
els.configModal.addEventListener('click', (event) => {
  if (event.target === els.configModal) hideConfigModal();
});
els.focusBtn.addEventListener('click', startFocus);
els.focusTaskBtn.addEventListener('click', startTaskFocus);
els.focusStop.addEventListener('click', () => stopFocus(false));

api.onDataChanged(handleDataChanged);

updateTabs();
loadList().finally(() => {
  // 通知主窗口首次渲染已完成，可以显示界面
  if (window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.emit) {
    window.__TAURI__.event.emit('ui-ready');
  }
});
