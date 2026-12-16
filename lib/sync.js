'use strict';

const { execFile } = require('child_process');

function git(cwd, args) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          missing: Boolean(err && err.code === 'ENOENT'),
          out: String(stdout || '').trim(),
          errText: String(stderr || '').trim(),
        });
      }
    );
  });
}

function detail(result) {
  return `${result.out}\n${result.errText}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' ');
}

function report(onStep, key, status, message) {
  if (typeof onStep === 'function') {
    onStep({ key, status, message: message || '' });
  }
}

async function inspect(dataDir) {
  const repo = await git(dataDir, ['rev-parse', '--is-inside-work-tree']);
  if (repo.missing) return { state: 'no-git', dataDir };
  if (!repo.ok || repo.out !== 'true') return { state: 'no-repo', dataDir };

  const remote = await git(dataDir, ['remote']);
  const remotes = remote.out.split(/\r?\n/).filter(Boolean);
  if (!remotes.length) return { state: 'no-remote', dataDir, remotes };

  const branchResult = await git(dataDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return {
    state: 'ready',
    dataDir,
    remotes,
    branch: branchResult.ok ? branchResult.out : '',
  };
}

async function sync(dataDir, onStep) {
  report(onStep, 'check', 'running');
  const info = await inspect(dataDir);
  if (info.state !== 'ready') {
    const messages = {
      'no-git': '未找到 Git',
      'no-repo': 'data 目录尚未关联 Git 仓库',
      'no-remote': '尚未配置远程仓库',
    };
    report(onStep, 'check', 'failed', messages[info.state] || info.state);
    return info;
  }
  report(onStep, 'check', 'done');

  // 先提交本地改动，保证 pull --rebase 时工作区干净
  report(onStep, 'add', 'running');
  const add = await git(dataDir, ['add', '-A']);
  if (!add.ok) {
    report(onStep, 'add', 'failed', detail(add));
    return { state: 'error', dataDir, step: 'add', message: detail(add) };
  }
  report(onStep, 'add', 'done');

  report(onStep, 'commit', 'running');
  const commit = await git(dataDir, ['commit', '-m', `sync: ${new Date().toISOString()}`]);
  const commitText = `${commit.out}\n${commit.errText}`;
  if (!commit.ok && !/nothing to commit|working tree clean|无文件要提交/i.test(commitText)) {
    const message = detail(commit);
    report(onStep, 'commit', 'failed', message);
    return { state: 'error', dataDir, step: 'commit', message };
  }
  report(onStep, 'commit', 'done');

  report(onStep, 'pull', 'running');
  let pull = await git(dataDir, ['pull', '--rebase']);
  if (!pull.ok && info.branch && info.branch !== 'HEAD') {
    pull = await git(dataDir, ['pull', '--rebase', 'origin', info.branch]);
  }
  if (!pull.ok) {
    report(onStep, 'pull', 'failed', detail(pull));
    return { state: 'error', dataDir, step: 'pull', message: detail(pull) };
  }
  report(onStep, 'pull', 'done');

  report(onStep, 'push', 'running');
  let push = await git(dataDir, ['push']);
  if (!push.ok && info.branch && info.branch !== 'HEAD') {
    push = await git(dataDir, ['push', '-u', 'origin', info.branch]);
  }
  if (!push.ok) {
    const message = detail(push);
    report(onStep, 'push', 'failed', message);
    return { state: 'error', dataDir, step: 'push', message };
  }
  report(onStep, 'push', 'done');

  return { state: 'ok', dataDir };
}

module.exports = { inspect, sync };
