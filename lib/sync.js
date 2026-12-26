'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const gitee = require('./gitee');
const secureConfig = require('./secure-config');

function parseGiteeRemote(url) {
  let cleaned = String(url || '').trim();
  let accessToken = '';
  const cred = cleaned.match(/^https?:\/\/([^/@]+)@/);
  if (cred) {
    const auth = cred[1];
    const colon = auth.indexOf(':');
    accessToken = colon >= 0 ? auth.slice(colon + 1) : auth;
    cleaned = cleaned.replace(cred[0], 'https://');
  }
  const match =
    cleaned.match(/^https?:\/\/(?:www\.)?gitee\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i) ||
    cleaned.match(/^git@gitee\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i) ||
    cleaned.match(/^ssh:\/\/git@gitee\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  return match ? { owner: match[1], repo: match[2], access_token: accessToken } : {};
}

function blobSha(content) {
  const buf = Buffer.from(String(content), 'utf8');
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

function scanLocal(root) {
  const files = new Map();
  if (!fs.existsSync(root)) return files;
  function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir)) {
      if (entry === '.git') continue;
      const full = path.join(dir, entry);
      const stat = fs.statSync(full);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) files.set(rel, fs.readFileSync(full, 'utf8'));
    }
  }
  walk(root, '');
  return files;
}

function planSync(localShaMap, remoteShaMap, baseMap) {
  const actions = [];
  const paths = new Set([
    ...Object.keys(localShaMap),
    ...Object.keys(remoteShaMap),
    ...Object.keys(baseMap),
  ]);
  for (const rel of Array.from(paths).sort()) {
    const local = localShaMap[rel] || null;
    const remote = remoteShaMap[rel] || null;
    const base = baseMap[rel] || null;
    if (local === remote) continue;
    if (local === base) {
      actions.push(
        remote
          ? { type: 'download', path: rel, remoteSha: remote }
          : { type: 'deleteLocal', path: rel }
      );
    } else if (remote === base) {
      actions.push(
        local
          ? { type: 'upload', path: rel, remoteSha: remote }
          : { type: 'deleteRemote', path: rel, remoteSha: base }
      );
    } else {
      actions.push({ type: 'conflict', path: rel, remoteSha: remote });
    }
  }
  return actions;
}

// 行级最长公共子序列差异，用于自动合并冲突文件
function diffOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n * m > 4000000) {
    return [{ type: 'diff', aStart: 0, aEnd: n, bStart: 0, bEnd: m }];
  }
  const dp = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops = [];
  const push = (op) => {
    const last = ops[ops.length - 1];
    if (last && last.type === 'diff' && op.type === 'diff') {
      last.aEnd = op.aEnd;
      last.bEnd = op.bEnd;
      return;
    }
    ops.push(op);
  };

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push({ type: 'equal', aStart: i, aEnd: i + 1, bStart: j, bEnd: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push({ type: 'diff', aStart: i, aEnd: i + 1, bStart: j, bEnd: j });
      i++;
    } else {
      push({ type: 'diff', aStart: i, aEnd: i, bStart: j, bEnd: j + 1 });
      j++;
    }
  }
  if (i < n || j < m) push({ type: 'diff', aStart: i, aEnd: n, bStart: j, bEnd: m });
  return ops;
}

// 合并本地与远端内容：单侧改动直接保留，双方均改动的片段按「本地 + 远端」合并，避免丢失任何内容
function mergeTexts(local, remote) {
  const a = String(local == null ? '' : local).split('\n');
  const b = String(remote == null ? '' : remote).split('\n');
  const out = [];
  for (const op of diffOps(a, b)) {
    if (op.type === 'equal') {
      for (let k = op.aStart; k < op.aEnd; k++) out.push(a[k]);
      continue;
    }
    const localBlock = a.slice(op.aStart, op.aEnd);
    const remoteBlock = b.slice(op.bStart, op.bEnd);
    if (localBlock.length === 0) out.push(...remoteBlock);
    else if (remoteBlock.length === 0) out.push(...localBlock);
    else out.push(...localBlock, ...remoteBlock);
  }
  return out.join('\n');
}

function loadConfig(configPath) {
  if (!fs.existsSync(configPath)) return null;
  try {
    const parsed = secureConfig.loadEncrypted(configPath);
    if (!parsed) return null;
    return {
      remote: String(parsed.remote || '').trim(),
      branch: String(parsed.branch || '').trim(),
      remotePath: String(parsed.remotePath || '').trim(),
      access_token: String(parsed.access_token || '').trim(),
    };
  } catch (_) {
    return null;
  }
}

function publicConfig(config) {
  if (!config) return null;
  return {
    remote: config.remote || '',
    branch: config.branch || '',
    remotePath: config.remotePath || '',
    hasToken: Boolean(config.access_token),
  };
}

// 供设置弹窗回显已保存的认证信息
function editableConfig(config) {
  if (!config) return { configured: false };
  return Object.assign({}, publicConfig(config), {
    configured: true,
    access_token: config.access_token || '',
  });
}

function resolveGiteeConfig(config) {
  const parsed = parseGiteeRemote((config && config.remote) || '');
  return Object.assign({}, config || {}, {
    owner: parsed.owner || '',
    repo: parsed.repo || '',
    access_token: parsed.access_token || (config && config.access_token) || '',
  });
}

function saveConfig(configPath, input) {
  const config = {
    remote: String(input.remote || '').trim(),
    branch: String(input.branch || '').trim() || 'master',
    remotePath: String(input.remotePath || '')
      .trim()
      .replace(/^\/+|\/+$/g, ''),
    access_token: String(input.access_token || '').trim(),
  };
  const parsed = parseGiteeRemote(config.remote);
  if (!parsed.owner || !parsed.repo) {
    throw new Error('请填写有效的 Gitee git remote 地址');
  }
  if (!parsed.access_token && !config.access_token) {
    throw new Error('请填写 Gitee 私人令牌');
  }
  secureConfig.saveEncrypted(configPath, config);
  return publicConfig(config);
}

function inspect(config) {
  const resolved = resolveGiteeConfig(config);
  if (!resolved.owner || !resolved.repo || !resolved.access_token) {
    return { state: 'unconfigured' };
  }
  return { state: 'ready', config: publicConfig(resolved) };
}

function loadBaseline(statePath, key) {
  if (!fs.existsSync(statePath)) return {};
  try {
    const all = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return all[key] || {};
  } catch (_) {
    return {};
  }
}

function saveBaseline(statePath, key, baseline) {
  let all = {};
  if (fs.existsSync(statePath)) {
    try {
      all = JSON.parse(fs.readFileSync(statePath, 'utf8')) || {};
    } catch (_) {
      all = {};
    }
  }
  all[key] = baseline;
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(all, null, 2), 'utf8');
}

function report(onStep, key, status, message) {
  if (typeof onStep === 'function') onStep({ key, status, message: message || '' });
}

async function sync(dataDir, config, onStep, statePath) {
  report(onStep, 'check', 'running');
  const status = inspect(config);
  if (status.state !== 'ready') {
    report(onStep, 'check', 'failed', '尚未配置 Gitee 仓库或私人令牌');
    return { state: 'unconfigured', dataDir };
  }

  const effective = resolveGiteeConfig(
    Object.assign({}, config, { branch: config.branch || 'master' })
  );
  const prefix = effective.remotePath ? `${effective.remotePath}/` : '';
  const key = `${effective.owner}/${effective.repo}/${effective.branch}/${effective.remotePath}`;
  const message = `sync: ${new Date().toISOString()}`;

  let remoteEntries;
  try {
    const repo = await gitee.getRepo(effective);
    effective.branch = effective.branch || repo.default_branch || 'master';
    remoteEntries = await gitee.getTree(effective, effective.branch);
  } catch (err) {
    report(onStep, 'check', 'failed', err.message);
    return { state: 'error', step: 'check', message: err.message, dataDir };
  }
  report(onStep, 'check', 'done');

  const remoteShaMap = {};
  for (const entry of remoteEntries) {
    if (prefix && !entry.path.startsWith(prefix)) continue;
    remoteShaMap[prefix ? entry.path.slice(prefix.length) : entry.path] = entry.sha;
  }

  const localFiles = scanLocal(dataDir);
  const localShaMap = {};
  for (const [rel, content] of localFiles) localShaMap[rel] = blobSha(content);
  const baseline = loadBaseline(statePath, key);
  const actions = planSync(localShaMap, remoteShaMap, baseline);

  const result = {
    state: 'ok',
    dataDir,
    downloaded: 0,
    uploaded: 0,
    merged: 0,
    deletedLocal: 0,
    deletedRemote: 0,
    conflicts: [],
  };

  const downloads = actions.filter((action) => action.type === 'download');
  report(onStep, 'download', downloads.length ? 'running' : 'done');
  for (const action of downloads) {
    try {
      const file = await gitee.getFile(effective, `${prefix}${action.path}`, effective.branch);
      const target = path.join(dataDir, action.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content, 'utf8');
      localFiles.set(action.path, file.content);
      localShaMap[action.path] = blobSha(file.content);
      result.downloaded += 1;
    } catch (err) {
      report(onStep, 'download', 'failed', `${action.path}: ${err.message}`);
      return { state: 'error', step: 'download', message: `${action.path}: ${err.message}`, dataDir };
    }
  }
  if (downloads.length) report(onStep, 'download', 'done');

  // 冲突文件自动合并：合并结果同时写回本地并提交到服务器
  const conflicts = actions.filter((action) => action.type === 'conflict');
  report(onStep, 'merge', conflicts.length ? 'running' : 'done');
  for (const action of conflicts) {
    try {
      const remoteFile = await gitee.getFile(
        effective,
        `${prefix}${action.path}`,
        effective.branch
      );
      const localContent = localFiles.has(action.path) ? localFiles.get(action.path) : '';
      const merged = mergeTexts(localContent, remoteFile.content);
      const target = path.join(dataDir, action.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, merged, 'utf8');
      localFiles.set(action.path, merged);
      localShaMap[action.path] = blobSha(merged);
      await gitee.putFile(
        effective,
        `${prefix}${action.path}`,
        merged,
        remoteFile.sha,
        message
      );
      result.merged += 1;
      result.conflicts.push(action.path);
    } catch (err) {
      report(onStep, 'merge', 'failed', `${action.path}: ${err.message}`);
      return { state: 'error', step: 'merge', message: `${action.path}: ${err.message}`, dataDir };
    }
  }
  if (conflicts.length) report(onStep, 'merge', 'done');

  const uploads = actions.filter((action) => action.type === 'upload');
  report(onStep, 'upload', uploads.length ? 'running' : 'done');
  for (const action of uploads) {
    try {
      await gitee.putFile(
        effective,
        `${prefix}${action.path}`,
        localFiles.get(action.path),
        action.remoteSha,
        message
      );
      result.uploaded += 1;
    } catch (err) {
      report(onStep, 'upload', 'failed', `${action.path}: ${err.message}`);
      return { state: 'error', step: 'upload', message: `${action.path}: ${err.message}`, dataDir };
    }
  }
  if (uploads.length) report(onStep, 'upload', 'done');

  const remoteDeletes = actions.filter((action) => action.type === 'deleteRemote');
  report(onStep, 'upload', remoteDeletes.length ? 'running' : 'done');
  for (const action of remoteDeletes) {
    try {
      await gitee.deleteFile(effective, `${prefix}${action.path}`, action.remoteSha, message);
      localFiles.delete(action.path);
      delete localShaMap[action.path];
      result.deletedRemote += 1;
    } catch (err) {
      report(onStep, 'upload', 'failed', `${action.path}: ${err.message}`);
      return { state: 'error', step: 'upload', message: `${action.path}: ${err.message}`, dataDir };
    }
  }
  if (remoteDeletes.length) report(onStep, 'upload', 'done');

  for (const action of actions.filter((item) => item.type === 'deleteLocal')) {
    const target = path.join(dataDir, action.path);
    if (fs.existsSync(target)) fs.unlinkSync(target);
    localFiles.delete(action.path);
    delete localShaMap[action.path];
    result.deletedLocal += 1;
  }

  saveBaseline(statePath, key, localShaMap);

  report(onStep, 'finish', 'done');
  return result;
}

module.exports = {
  parseGiteeRemote,
  resolveGiteeConfig,
  blobSha,
  scanLocal,
  planSync,
  diffOps,
  mergeTexts,
  loadConfig,
  saveConfig,
  editableConfig,
  publicConfig,
  inspect,
  sync,
};
