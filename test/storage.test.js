'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStorage, migrateLegacyData } = require('../lib/storage');
const {
  blobSha,
  scanLocal,
  planSync,
  loadConfig,
  saveConfig,
  editableConfig,
  inspect,
  sync,
  parseGiteeRemote,
  resolveGiteeConfig,
  mergeTexts,
} = require('../lib/sync');
const { encrypt, decrypt, loadEncrypted, saveEncrypted } = require('../lib/secure-config');
const { watchDirectories } = require('../lib/watcher');
const { parsePriority, stripFrontmatter } = require('../lib/markdown');

function withTempStorage(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-test-'));
  try {
    fn(createStorage(dir), dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('创建待办：写入 todo/ 并保存原始 Markdown 内容', () => {
  withTempStorage((storage, dir) => {
    const content = '# 写测试\n\n- 覆盖核心逻辑\n- 补充边界用例';
    const item = storage.createTodo(content);

    assert.equal(item.title, '写测试');
    assert.equal(item.relPath, 'todo/写测试.md');
    assert.equal(item.status, 'todo');
    assert.equal(fs.readFileSync(path.join(dir, item.relPath), 'utf8'), content);
    assert.equal(storage.listTodos().length, 1);
  });
});

test('创建待办：纯文本输入自动写成 H1 标题，已有标题不重复加 #', () => {
  withTempStorage((storage, dir) => {
    const plain = storage.createTodo('买牛奶');
    const headed = storage.createTodo('## 写周报');

    assert.equal(fs.readFileSync(path.join(dir, plain.relPath), 'utf8'), '# 买牛奶');
    assert.equal(fs.readFileSync(path.join(dir, headed.relPath), 'utf8'), '# 写周报');
    assert.equal(plain.title, '买牛奶');
    assert.equal(headed.title, '写周报');
  });
});

test('创建待办：拒绝空内容，同名自动追加 -1', () => {
  withTempStorage((storage) => {
    assert.throws(() => storage.createTodo('   '), /内容不能为空/);
    const names = [
      storage.createTodo('# 任务').name,
      storage.createTodo('# 任务').name,
      storage.createTodo('# 任务').name,
    ];
    assert.deepEqual(names, ['任务.md', '任务-1.md', '任务-2.md']);
    assert.deepEqual(
      storage.listTodos().map((item) => item.title),
      ['任务-2', '任务-1', '任务']
    );
  });
});

test('读取与更新：编辑后的内容写回同一文件，文件名不变', () => {
  withTempStorage((storage, dir) => {
    const item = storage.createTodo('# 旧标题\n原文');
    const updated = storage.writeTodo(item.relPath, '# 新标题\n\n更新后的正文');

    assert.equal(updated.relPath, item.relPath);
    assert.equal(updated.title, '旧标题');
    assert.equal(storage.readTodo(item.relPath), '# 新标题\n\n更新后的正文');
    assert.equal(fs.readdirSync(path.join(dir, 'todo')).length, 1);
    assert.equal(storage.listTodos()[0].excerpt, '更新后的正文');
  });
});

test('完成待办：按完成日期移入 done/YYYY-MM-DD/，同名追加 -1', () => {
  withTempStorage((storage, dir) => {
    const first = storage.createTodo('# 任务');
    const second = storage.createTodo('# 任务');
    const doneFirst = storage.completeTodo(first.relPath, '2026-12-16');
    const doneSecond = storage.completeTodo(second.relPath, '2026-12-16');

    assert.equal(doneFirst.relPath, 'done/2026-12-16/任务.md');
    assert.equal(doneSecond.relPath, 'done/2026-12-16/任务-1.md');
    assert.equal(doneSecond.date, '2026-12-16');
    assert.equal(fs.existsSync(path.join(dir, first.relPath)), false);
    assert.equal(fs.existsSync(path.join(dir, doneSecond.relPath)), true);
    assert.equal(storage.listTodos().length, 0);
    assert.equal(storage.listDone().length, 2);
  });
});

test('已完成列表：按日期分组排序并保留日期字段', () => {
  withTempStorage((storage) => {
    storage.completeTodo(storage.createTodo('较早任务').relPath, '2026-12-15');
    storage.completeTodo(storage.createTodo('较晚任务').relPath, '2026-12-16');

    const done = storage.listDone();
    assert.deepEqual(
      done.map((item) => item.date),
      ['2026-12-16', '2026-12-15']
    );
    assert.deepEqual(
      done.map((item) => item.title),
      ['较晚任务', '较早任务']
    );
  });
});

test('重做：复制已完成任务到 todo，原文件保留，同名追加 -1', () => {
  withTempStorage((storage, dir) => {
    const done = storage.completeTodo(
      storage.createTodo('# 复盘\n\n正文').relPath,
      '2026-12-16'
    );
    const copy = storage.redoTodo(done.relPath);

    assert.equal(copy.relPath, 'todo/复盘.md');
    assert.equal(copy.status, 'todo');
    assert.equal(storage.readTodo(copy.relPath), '# 复盘\n\n正文');
    assert.equal(fs.existsSync(path.join(dir, done.relPath)), true);
    assert.equal(storage.listDone().length, 1);

    const secondCopy = storage.redoTodo(done.relPath);
    assert.equal(secondCopy.relPath, 'todo/复盘-1.md');
    assert.equal(storage.listTodos().length, 2);
  });
});

test('重做：去掉旧文件名中的日期时间戳', () => {
  withTempStorage((storage, dir) => {
    const doneDir = path.join(dir, 'done', '2026-12-16');
    fs.mkdirSync(doneDir, { recursive: true });
    const legacy = path.join(doneDir, '20261216-181718-准备身份证复印件-1.md');
    fs.writeFileSync(legacy, '# 准备身份证复印件');

    const copy = storage.redoTodo('done/2026-12-16/20261216-181718-准备身份证复印件-1.md');

    assert.equal(copy.relPath, 'todo/准备身份证复印件-1.md');
    assert.equal(copy.title, '准备身份证复印件-1');
    assert.equal(storage.readTodo(copy.relPath), '# 准备身份证复印件');
    assert.equal(fs.existsSync(legacy), true);
  });
});

test('重做：拒绝非 done 目录下的文件', () => {
  withTempStorage((storage) => {
    const todo = storage.createTodo('未完成任务');
    assert.throws(() => storage.redoTodo(todo.relPath), /只能重做已完成的待办/);
  });
});

test('删除待办：移除对应 Markdown 文件', () => {
  withTempStorage((storage, dir) => {
    const item = storage.createTodo('待删除');
    assert.equal(storage.deleteTodo(item.relPath), true);
    assert.equal(fs.existsSync(path.join(dir, item.relPath)), false);
    assert.throws(() => storage.readTodo(item.relPath), /文件不存在/);
  });
});

test('安全：拒绝越出数据目录的路径', () => {
  withTempStorage((storage) => {
    assert.throws(() => storage.readTodo('../secret.md'), /非法文件路径/);
    assert.throws(() => storage.writeTodo('../../etc/passwd', 'x'), /非法文件路径/);
    assert.throws(() => storage.deleteTodo('/etc/passwd'), /非法文件路径/);
  });
});

test('迁移：旧 todo/ 与 done/ 移入 data/ 并保留内容', () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-migrate-'));
  try {
    fs.mkdirSync(path.join(appDir, 'todo'));
    fs.mkdirSync(path.join(appDir, 'done', '2026-12-16'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'todo', '旧任务.md'), '# 旧任务');
    fs.writeFileSync(path.join(appDir, 'done', '2026-12-16', '已办.md'), '# 已办');

    const dataDir = migrateLegacyData(appDir);
    assert.equal(dataDir, path.join(appDir, 'data'));
    assert.equal(fs.existsSync(path.join(appDir, 'todo')), false);
    assert.equal(fs.existsSync(path.join(appDir, 'done')), false);
    assert.equal(fs.readFileSync(path.join(dataDir, 'todo', '旧任务.md'), 'utf8'), '# 旧任务');
    assert.equal(
      fs.readFileSync(path.join(dataDir, 'done', '2026-12-16', '已办.md'), 'utf8'),
      '# 已办'
    );

    const storage = createStorage(dataDir);
    assert.equal(storage.listTodos().length, 1);
    assert.equal(storage.listDone().length, 1);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('迁移：data/ 已存在时合并且不覆盖同名文件', () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-migrate-'));
  try {
    fs.mkdirSync(path.join(appDir, 'data', 'todo'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'todo'));
    fs.writeFileSync(path.join(appDir, 'data', 'todo', '同名.md'), '# 新');
    fs.writeFileSync(path.join(appDir, 'todo', '同名.md'), '# 旧');
    fs.writeFileSync(path.join(appDir, 'todo', '另一个.md'), '# 另一个');

    migrateLegacyData(appDir);

    assert.equal(fs.readFileSync(path.join(appDir, 'data', 'todo', '同名.md'), 'utf8'), '# 新');
    assert.equal(fs.readFileSync(path.join(appDir, 'data', 'todo', '同名-1.md'), 'utf8'), '# 旧');
    assert.equal(fs.existsSync(path.join(appDir, 'data', 'todo', '另一个.md')), true);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('Gitee 同步：blobSha 与 Git blob 哈希一致', () => {
  assert.equal(blobSha('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('Gitee 同步：配置读写与公开配置脱敏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-cfg-'));
  try {
    const cfgPath = path.join(dir, 'sync-config.enc');
    assert.equal(loadConfig(cfgPath), null);
    assert.equal(inspect(null).state, 'unconfigured');

    const remote = 'https://gitee.com/alice/todo-data.git';
    const saved = saveConfig(cfgPath, {
      remote,
      branch: '',
      remotePath: '/data/',
      access_token: 'secret-token',
    });
    assert.equal(saved.hasToken, true);
    assert.equal(saved.access_token, undefined);
    assert.equal(saved.remote, remote);
    assert.equal(saved.branch, 'master');
    assert.equal(saved.remotePath, 'data');

    const loaded = loadConfig(cfgPath);
    assert.equal(loaded.access_token, 'secret-token');
    assert.equal(inspect(loaded).state, 'ready');
    assert.deepEqual(resolveGiteeConfig(loaded), {
      remote,
      branch: 'master',
      remotePath: 'data',
      access_token: 'secret-token',
      owner: 'alice',
      repo: 'todo-data',
    });
    assert.throws(
      () => saveConfig(cfgPath, { remote: 'https://github.com/alice/todo.git', access_token: 'x' }),
      /有效的 Gitee git remote 地址/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gitee 同步：仅支持私人令牌，保存后可回显', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-auth-'));
  try {
    const cfgPath = path.join(dir, 'sync-config.enc');
    const remote = 'https://gitee.com/alice/todo-data.git';
    assert.throws(() => saveConfig(cfgPath, { remote }), /私人令牌/);

    const saved = saveConfig(cfgPath, { remote, access_token: 'secret-token' });
    assert.equal(saved.hasToken, true);
    assert.equal(saved.access_token, undefined);

    const loaded = loadConfig(cfgPath);
    assert.equal(inspect(loaded).state, 'ready');
    const editable = editableConfig(loaded);
    assert.equal(editable.configured, true);
    assert.equal(editable.access_token, 'secret-token');
    assert.equal(editable.authMode, undefined);

    const tokenConfig = resolveGiteeConfig({
      remote: 'https://alice:url-token@gitee.com/alice/todo-data.git',
    });
    assert.equal(tokenConfig.access_token, 'url-token');
    assert.equal(tokenConfig.owner, 'alice');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gitee 同步：冲突文件自动合并，保留双方内容', () => {
  assert.equal(mergeTexts('# 任务\n正文', '# 任务\n正文'), '# 任务\n正文');

  const localOnly = mergeTexts('# 任务\n本地新增行', '# 任务\n');
  assert.ok(localOnly.includes('本地新增行'));
  assert.ok(localOnly.includes('# 任务'));

  const remoteOnly = mergeTexts('# 任务\n', '# 任务\n远端新增行');
  assert.ok(remoteOnly.includes('远端新增行'));

  const both = mergeTexts('# 任务\n本地改动', '# 任务\n远端改动');
  assert.ok(both.includes('本地改动'), '合并结果应保留本地内容');
  assert.ok(both.includes('远端改动'), '合并结果应保留远端内容');

  const superset = mergeTexts('# 任务\n正文\n更多内容', '# 任务\n正文');
  assert.equal(superset, '# 任务\n正文\n更多内容', '本地为超集时应直接采用本地内容');
});

test('Gitee 同步：解析 Gitee 远程地址（含令牌与 SSH 形式）', () => {
  assert.deepEqual(parseGiteeRemote('https://gitee.com/alice/todo-data.git'), {
    owner: 'alice',
    repo: 'todo-data',
    access_token: '',
  });
  assert.deepEqual(parseGiteeRemote('https://alice:my-token@gitee.com/alice/todo-data.git'), {
    owner: 'alice',
    repo: 'todo-data',
    access_token: 'my-token',
  });
  assert.deepEqual(parseGiteeRemote('git@gitee.com:bob/notes.git'), {
    owner: 'bob',
    repo: 'notes',
    access_token: '',
  });
  assert.deepEqual(parseGiteeRemote('https://github.com/alice/todo.git'), {});
});

test('Gitee 同步：配置文件使用强口令加密保存且可检出篡改', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-secure-'));
  try {
    const configPath = path.join(dir, 'sync-config.enc');
    const secret = 'super-secret-token-123456';
    assert.equal(loadEncrypted(configPath), null);

    const first = encrypt(JSON.stringify({ access_token: secret }));
    const second = encrypt(JSON.stringify({ access_token: secret }));
    assert.notEqual(first, second, '每次加密应使用随机 IV');
    assert.equal(JSON.parse(decrypt(first)).access_token, secret);

    saveEncrypted(configPath, { remote: 'https://gitee.com/alice/todo-data.git', access_token: secret });
    const raw = fs.readFileSync(configPath, 'utf8');
    assert.equal(raw.includes(secret), false, '配置文件中不应出现明文令牌');
    assert.equal(raw.includes('gitee.com'), false, '配置文件中不应出现明文地址');
    assert.deepEqual(loadEncrypted(configPath), {
      remote: 'https://gitee.com/alice/todo-data.git',
      access_token: secret,
    });

    const buf = Buffer.from(raw, 'base64');
    buf[buf.length - 1] ^= 1;
    fs.writeFileSync(configPath, buf.toString('base64'));
    assert.equal(loadEncrypted(configPath), null, '篡改后的配置文件应无法解密');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gitee 同步：按基线生成下载、上传、删除与冲突动作', () => {
  const a = blobSha('a');
  const a2 = blobSha('a2');
  const b = blobSha('b');
  const b2 = blobSha('b2');
  const c = blobSha('c');
  const d = blobSha('d');
  const actions = planSync(
    {
      'same.md': a,
      'local-changed.md': a2,
      'local-new.md': b,
      'deleted-on-remote.md': b,
    },
    {
      'same.md': a,
      'local-changed.md': a,
      'remote-new.md': c,
      'deleted-locally.md': d,
    },
    {
      'local-changed.md': a,
      'deleted-on-remote.md': b,
      'deleted-locally.md': d,
    }
  );
  assert.deepEqual(actions, [
    { type: 'deleteRemote', path: 'deleted-locally.md', remoteSha: d },
    { type: 'deleteLocal', path: 'deleted-on-remote.md' },
    { type: 'upload', path: 'local-changed.md', remoteSha: a },
    { type: 'upload', path: 'local-new.md', remoteSha: null },
    { type: 'download', path: 'remote-new.md', remoteSha: c },
  ]);

  assert.deepEqual(planSync({ 'x.md': a2 }, { 'x.md': b2 }, { 'x.md': a }), [
    { type: 'conflict', path: 'x.md', remoteSha: b2 },
  ]);
});

test('Gitee 同步：未配置时返回 unconfigured 并报告检查失败', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-sync-'));
  try {
    const events = [];
    const res = await sync(dir, null, (progress) => events.push(progress), path.join(dir, 'state.json'));
    assert.equal(res.state, 'unconfigured');
    assert.deepEqual(events.map((event) => [event.key, event.status]), [
      ['check', 'running'],
      ['check', 'failed'],
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gitee 同步：扫描本地文件忽略 .git 并保留子目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-scan-'));
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.mkdirSync(path.join(dir, 'todo'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/master');
    fs.writeFileSync(path.join(dir, 'todo', '任务.md'), '# 任务');
    const files = scanLocal(dir);
    assert.deepEqual(Array.from(files.keys()), ['todo/任务.md']);
    assert.equal(files.get('todo/任务.md'), '# 任务');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('目录监听：文件新增与删除都会触发变更通知', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-list-watch-'));
  let changes = 0;
  const stop = watchDirectories([dir], () => {
    changes += 1;
  }, 20);

  try {
    const file = path.join(dir, 'a.md');
    fs.writeFileSync(file, '# a');
    await new Promise((resolve) => setTimeout(resolve, 400));
    const afterAdd = changes;
    assert.ok(afterAdd >= 1, '新增文件应触发通知');

    fs.unlinkSync(file);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.ok(changes > afterAdd, '删除文件应再次触发通知');
  } finally {
    stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('优先级工具：默认值、范围限制与 frontmatter 清理', () => {
  assert.equal(parsePriority('# 无元数据'), 0);
  assert.equal(parsePriority('---\npriority: 5\n---\n# 任务'), 5);
  assert.equal(parsePriority('---\npriority: 99\n---\n# 任务'), 7);
  assert.equal(parsePriority('---\npriority: -3\n---\n# 任务'), 0);
  assert.equal(stripFrontmatter('---\npriority: 2\n---\n# 任务\n正文'), '# 任务\n正文');
});

test('优先级：写入 frontmatter 并保留正文，重复设置不产生多份元数据', () => {
  withTempStorage((storage, dir) => {
    const item = storage.createTodo('# 任务\n正文');
    assert.equal(item.priority, 0);

    const updated = storage.setPriority(item.relPath, 6);
    assert.equal(updated.priority, 6);
    const first = fs.readFileSync(path.join(dir, item.relPath), 'utf8');
    assert.equal(first, '---\npriority: 6\n---\n# 任务\n正文');

    const again = storage.setPriority(item.relPath, 1);
    assert.equal(again.priority, 1);
    const second = fs.readFileSync(path.join(dir, item.relPath), 'utf8');
    assert.equal(second, '---\npriority: 1\n---\n# 任务\n正文');
    assert.equal((second.match(/priority:/g) || []).length, 1);
  });
});

test('列表排序：按优先级从高到低展示', () => {
  withTempStorage((storage) => {
    const low = storage.createTodo('低优先级');
    const mid = storage.createTodo('中优先级');
    const high = storage.createTodo('高优先级');
    storage.setPriority(low.relPath, 2);
    storage.setPriority(mid.relPath, 5);
    storage.setPriority(high.relPath, 7);

    const list = storage.listTodos();
    assert.deepEqual(list.map((item) => item.title), ['高优先级', '中优先级', '低优先级']);
    assert.deepEqual(list.map((item) => item.priority), [7, 5, 2]);
  });
});

test('重做：复制后保留优先级', () => {
  withTempStorage((storage) => {
    const done = storage.completeTodo(
      storage.setPriority(storage.createTodo('# 复盘').relPath, 4).relPath,
      '2026-12-16'
    );
    const copy = storage.redoTodo(done.relPath);
    assert.equal(copy.priority, 4);
  });
});

test('重命名：修改文件名并保留内容、优先级与状态', () => {
  withTempStorage((storage, dir) => {
    const created = storage.createTodo('# 旧名称\n正文');
    storage.setPriority(created.relPath, 5);
    const renamed = storage.renameTodo(created.relPath, '新名称');

    assert.equal(renamed.relPath, 'todo/新名称.md');
    assert.equal(renamed.title, '新名称');
    assert.equal(renamed.priority, 5);
    assert.equal(renamed.status, 'todo');
    assert.equal(fs.existsSync(path.join(dir, created.relPath)), false);
    assert.equal(
      fs.readFileSync(path.join(dir, renamed.relPath), 'utf8'),
      '---\npriority: 5\n---\n# 旧名称\n正文'
    );
    assert.deepEqual(storage.listTodos().map((item) => item.title), ['新名称']);
  });
});

test('重命名：同名追加 -1，拒绝空名称并清理非法字符', () => {
  withTempStorage((storage) => {
    const first = storage.createTodo('任务');
    storage.createTodo('目标');
    const renamed = storage.renameTodo(first.relPath, '目标');

    assert.equal(renamed.relPath, 'todo/目标-1.md');
    assert.throws(() => storage.renameTodo(renamed.relPath, '   '), /名称不能为空/);
    const cleaned = storage.renameTodo(renamed.relPath, 'a/b:c 任务');
    assert.equal(cleaned.relPath, 'todo/abc-任务.md');
  });
});

test('重命名：相同名称不产生新文件，已完成任务保留日期', () => {
  withTempStorage((storage) => {
    const done = storage.completeTodo(storage.createTodo('归档任务').relPath, '2026-12-16');
    const same = storage.renameTodo(done.relPath, '归档任务');
    assert.equal(same.relPath, done.relPath);
    assert.equal(same.status, 'done');
    assert.equal(same.date, '2026-12-16');

    const renamed = storage.renameTodo(done.relPath, '新归档名');
    assert.equal(renamed.relPath, 'done/2026-12-16/新归档名.md');
    assert.equal(renamed.status, 'done');
    assert.equal(renamed.date, '2026-12-16');
    assert.equal(storage.listDone().length, 1);
  });
});

test('导入：md 文件保持原文与优先级，文件名取原文件名', () => {
  withTempStorage((storage) => {
    const content = '---\npriority: 5\n---\n# 周报\n\n- 完成 A\n- 完成 B\n';
    const created = storage.importTodo('周报.md', content);
    assert.equal(created.relPath, 'todo/周报.md');
    assert.equal(created.priority, 5);
    assert.equal(storage.readTodo('todo/周报.md'), content);

    const dup = storage.importTodo('周报.md', '# 另一个周报');
    assert.equal(dup.relPath, 'todo/周报-1.md');
  });
});

test('导入：txt 自动转为 md 并写入文件名标题', () => {
  withTempStorage((storage) => {
    const created = storage.importTodo('购物清单.txt', '牛奶\r\n鸡蛋\r\n');
    assert.equal(created.relPath, 'todo/购物清单.md');
    assert.equal(storage.readTodo('todo/购物清单.md'), '# 购物清单\n\n牛奶\n鸡蛋\n');

    const withHeading = storage.importTodo('笔记.txt', '## 小标题\n正文');
    const body = storage.readTodo(withHeading.relPath);
    assert.ok(body.startsWith('# 小标题\n'), body);

    assert.throws(() => storage.importTodo('a.pdf', 'x'), /仅支持导入 \.md 或 \.txt/);
    assert.throws(() => storage.importTodo('空的.txt', '   \n'), /文件内容为空/);
  });
});
