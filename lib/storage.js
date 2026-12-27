'use strict';

const fs = require('fs');
const path = require('path');
const { stripFrontmatter, parsePriority, withPriority } = require('./markdown');

const TODO_DIR = 'todo';
const DONE_DIR = 'done';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function pad(n) {
  return String(n).padStart(2, '0');
}

function dateStamp(date) {
  const d = date || new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function sanitizeFilename(name) {
  return String(name)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .slice(0, 80);
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

// 去掉旧版文件名开头的日期时间前缀，如 20261216-181718-任务.md
function stripTimestamp(name) {
  return String(name)
    .replace(/^\d{8}-\d{6}-/, '')
    .replace(/^\d{4}-\d{2}-\d{2}[-_T ]\d{2}[:.]\d{2}(?:[:.]\d{2})?[-_]?/, '');
}

// 同名文件依次使用 name.md、name-1.md、name-2.md ...
function uniquePath(dir, baseName) {
  const ext = path.extname(baseName) || '.md';
  const stem = baseName.slice(0, -ext.length) || 'todo';
  let candidate = path.join(dir, `${stem}${ext}`);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}-${counter++}${ext}`);
  }
  return candidate;
}

// 把旧版程序根目录下的 todo/、done/ 合并到 data/ 下，同名内容追加后缀，不覆盖
function mergeEntry(src, destDir) {
  const name = path.basename(src);
  let target = path.join(destDir, name);
  const srcIsDir = fs.statSync(src).isDirectory();

  if (srcIsDir && fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    for (const entry of fs.readdirSync(src)) {
      mergeEntry(path.join(src, entry), target);
    }
    try {
      fs.rmdirSync(src);
    } catch (_) {
      /* 非空目录保留 */
    }
    return;
  }

  if (fs.existsSync(target)) {
    const ext = path.extname(name);
    const stem = ext ? name.slice(0, -ext.length) : name;
    let counter = 1;
    while (fs.existsSync(target)) {
      target = path.join(destDir, `${stem}-${counter++}${ext}`);
    }
  }
  fs.renameSync(src, target);
}

function migrateLegacyData(appDir, dataDir) {
  const dataRoot = path.resolve(dataDir || path.join(appDir, 'data'));
  fs.mkdirSync(dataRoot, { recursive: true });
  for (const dirName of [TODO_DIR, DONE_DIR]) {
    const legacy = path.join(appDir, dirName);
    if (!fs.existsSync(legacy) || !fs.statSync(legacy).isDirectory()) continue;
    const target = path.join(dataRoot, dirName);
    if (!fs.existsSync(target)) {
      fs.renameSync(legacy, target);
      continue;
    }
    for (const entry of fs.readdirSync(legacy)) {
      mergeEntry(path.join(legacy, entry), target);
    }
    try {
      fs.rmdirSync(legacy);
    } catch (_) {
      /* 非空目录保留 */
    }
  }
  return dataRoot;
}

function createStorage(baseDir) {
  const root = path.resolve(baseDir);
  const todoAbs = path.join(root, TODO_DIR);
  const doneAbs = path.join(root, DONE_DIR);

  function ensureDirs() {
    fs.mkdirSync(todoAbs, { recursive: true });
    fs.mkdirSync(doneAbs, { recursive: true });
  }

  function resolveSafe(relPath) {
    const full = path.resolve(root, String(relPath));
    if (full !== root && !full.startsWith(root + path.sep)) {
      throw new Error('非法文件路径');
    }
    return full;
  }

  function extractTitle(content) {
    const lines = stripFrontmatter(content).split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const title = trimmed.replace(/^#{1,6}\s*/, '').trim();
      if (title) return title;
    }
    return '无标题';
  }

  function makeItem(relPath, content, fullPath, extra) {
    let mtime = 0;
    try {
      mtime = fs.statSync(fullPath).mtimeMs;
    } catch (_) {
      /* file may have been removed concurrently */
    }
    const lines = stripFrontmatter(content)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const fileStem = path.basename(fullPath, path.extname(fullPath));
    const title = fileStem.replace(/^\d{8}-\d{6}-/, '') || extractTitle(content);
    return Object.assign(
      {
        relPath: toPosix(relPath),
        name: path.basename(fullPath),
        title,
        excerpt: lines.slice(1, 2).join('').slice(0, 120) || '',
        priority: parsePriority(content),
        mtime,
      },
      extra || {}
    );
  }

  function listTodos() {
    ensureDirs();
    return fs
      .readdirSync(todoAbs)
      .filter((name) => name.toLowerCase().endsWith('.md'))
      .map((name) => {
        const full = path.join(todoAbs, name);
        if (!fs.statSync(full).isFile()) return null;
        const content = fs.readFileSync(full, 'utf8');
        return makeItem(path.join(TODO_DIR, name), content, full, { status: 'todo' });
      })
      .filter(Boolean)
      .sort((a, b) => b.priority - a.priority || b.mtime - a.mtime);
  }

  function listDone() {
    ensureDirs();
    const items = [];
    for (const entry of fs.readdirSync(doneAbs)) {
      const dir = path.join(doneAbs, entry);
      if (!DATE_RE.test(entry) || !fs.statSync(dir).isDirectory()) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!name.toLowerCase().endsWith('.md')) continue;
        const full = path.join(dir, name);
        if (!fs.statSync(full).isFile()) continue;
        const content = fs.readFileSync(full, 'utf8');
        items.push(
          makeItem(path.join(DONE_DIR, entry, name), content, full, {
            status: 'done',
            date: entry,
          })
        );
      }
    }
    // 兼容直接放在 done/ 根目录的历史文件，按修改日期归档显示
    for (const name of fs.readdirSync(doneAbs)) {
      if (!name.toLowerCase().endsWith('.md')) continue;
      const full = path.join(doneAbs, name);
      if (!fs.statSync(full).isFile()) continue;
      const content = fs.readFileSync(full, 'utf8');
      const date = dateStamp(new Date(fs.statSync(full).mtimeMs));
      items.push(makeItem(path.join(DONE_DIR, name), content, full, { status: 'done', date }));
    }
    items.sort(
      (a, b) => b.date.localeCompare(a.date) || b.priority - a.priority || b.mtime - a.mtime
    );
    return items;
  }

  function readTodo(relPath) {
    const full = resolveSafe(relPath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error('文件不存在');
    }
    return fs.readFileSync(full, 'utf8');
  }

  function writeTodo(relPath, content) {
    const full = resolveSafe(relPath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error('文件不存在');
    }
    const text = String(content == null ? '' : content);
    fs.writeFileSync(full, text, 'utf8');
    return makeItem(relPath, text, full);
  }

  function setPriority(relPath, priority) {
    const full = resolveSafe(relPath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error('文件不存在');
    }
    const text = withPriority(fs.readFileSync(full, 'utf8'), priority);
    fs.writeFileSync(full, text, 'utf8');
    return makeItem(relPath, text, full);
  }

  function createTodo(content) {
    ensureDirs();
    const text = String(content == null ? '' : content).trim();
    if (!text) throw new Error('内容不能为空');
    // 快速创建的内容统一写成 H1 标题；已是标题则不重复添加 #
    const body = /^#+\s*/.test(text) ? text.replace(/^#+\s*/, '# ') : `# ${text}`;
    const slug = sanitizeFilename(extractTitle(body)) || 'todo';
    const full = uniquePath(todoAbs, `${slug}.md`);
    fs.writeFileSync(full, body, 'utf8');
    return makeItem(path.join(TODO_DIR, path.basename(full)), body, full, { status: 'todo' });
  }

  // 拖入 .md / .txt 文件导入为待办；txt 自动转为 md（以文件名作标题）
  function importTodo(fileName, content) {
    ensureDirs();
    const rawName = String(fileName == null ? '' : fileName).trim();
    const ext = path.extname(rawName).toLowerCase();
    if (ext !== '.md' && ext !== '.txt') {
      throw new Error('仅支持导入 .md 或 .txt 文件');
    }
    const text = String(content == null ? '' : content)
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n');
    if (!text.trim()) throw new Error('文件内容为空');
    const stem = sanitizeFilename(path.basename(rawName, path.extname(rawName))) || 'todo';
    let body = text;
    if (ext === '.txt') {
      body = /^\s*#{1,6}\s+\S/.test(text)
        ? text.replace(/^\s*#{1,6}\s+/, '# ')
        : `# ${stem}\n\n${text}`;
      if (!body.endsWith('\n')) body += '\n';
    }
    const full = uniquePath(todoAbs, `${stem}.md`);
    fs.writeFileSync(full, body, 'utf8');
    return makeItem(path.join(TODO_DIR, path.basename(full)), body, full, { status: 'todo' });
  }

  function completeTodo(relPath, date) {
    const source = resolveSafe(relPath);
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
      throw new Error('文件不存在');
    }
    const targetDate = date || dateStamp();
    const targetDir = path.join(doneAbs, targetDate);
    fs.mkdirSync(targetDir, { recursive: true });
    const target = uniquePath(targetDir, path.basename(source));
    fs.renameSync(source, target);
    const content = fs.readFileSync(target, 'utf8');
    return makeItem(
      path.join(DONE_DIR, targetDate, path.basename(target)),
      content,
      target,
      { status: 'done', date: targetDate }
    );
  }

  function redoTodo(relPath) {
    const source = resolveSafe(relPath);
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
      throw new Error('文件不存在');
    }
    const rel = toPosix(path.relative(root, source));
    if (!rel.startsWith(`${DONE_DIR}/`)) {
      throw new Error('只能重做已完成的待办');
    }
    ensureDirs();
    const content = fs.readFileSync(source, 'utf8');
    const cleanName = stripTimestamp(path.basename(source)) || path.basename(source);
    const target = uniquePath(todoAbs, cleanName);
    fs.copyFileSync(source, target);
    return makeItem(path.join(TODO_DIR, path.basename(target)), content, target, { status: 'todo' });
  }

  function deleteTodo(relPath) {
    const full = resolveSafe(relPath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error('文件不存在');
    }
    fs.unlinkSync(full);
    return true;
  }

  function itemExtraFor(full) {
    const rel = toPosix(path.relative(root, full));
    const parts = rel.split('/');
    if (parts[0] !== DONE_DIR) return { status: 'todo' };
    const date = DATE_RE.test(parts[1])
      ? parts[1]
      : dateStamp(new Date(fs.statSync(full).mtimeMs));
    return { status: 'done', date };
  }

  function renameTodo(relPath, newName) {
    const full = resolveSafe(relPath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error('文件不存在');
    }
    const cleaned = sanitizeFilename(String(newName == null ? '' : newName).trim());
    if (!cleaned) throw new Error('名称不能为空');

    const dir = path.dirname(full);
    const currentStem = path.basename(full, path.extname(full));
    if (currentStem.toLowerCase() === cleaned.toLowerCase()) {
      return makeItem(path.relative(root, full), fs.readFileSync(full, 'utf8'), full, itemExtraFor(full));
    }

    const target = uniquePath(dir, `${cleaned}.md`);
    fs.renameSync(full, target);
    return makeItem(
      path.relative(root, target),
      fs.readFileSync(target, 'utf8'),
      target,
      itemExtraFor(target)
    );
  }

  ensureDirs();

  return {
    listTodos,
    listDone,
    readTodo,
    writeTodo,
    setPriority,
    createTodo,
    importTodo,
    completeTodo,
    redoTodo,
    deleteTodo,
    renameTodo,
  };
}

module.exports = { createStorage, migrateLegacyData };
