'use strict';

const API_BASE = 'https://gitee.com/api/v5';

class GiteeError extends Error {
  constructor(status, message, body) {
    super(message);
    this.name = 'GiteeError';
    this.status = status;
    this.body = body;
  }
}

function encodePath(filePath) {
  return String(filePath || '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

function buildUrl(config, suffix, query) {
  const base = `${API_BASE}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
  const url = new URL(base + (suffix || ''));
  url.searchParams.set('access_token', config.access_token);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function request(config, method, suffix, options = {}) {
  const { query, body } = options;
  const url = buildUrl(config, suffix, query);
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new Error(`请求 Gitee 失败：${err.message}`);
  }

  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_) {
    payload = text;
  }

  if (!response.ok) {
    const message = (payload && (payload.message || payload.error)) || text || `HTTP ${response.status}`;
    throw new GiteeError(response.status, message, payload);
  }
  return payload;
}

function getRepo(config) {
  return request(config, 'GET', '');
}

async function getTree(config, branch) {
  const result = await request(config, 'GET', `/git/trees/${encodeURIComponent(branch)}`, {
    query: { recursive: 1 },
  });
  const entries = Array.isArray(result) ? result : (result && result.tree) || [];
  return entries.filter((entry) => entry && entry.type === 'blob');
}

async function getFile(config, filePath, branch) {
  const result = await request(config, 'GET', `/contents/${encodePath(filePath)}`, {
    query: { ref: branch },
  });
  if (!result || typeof result.content !== 'string') {
    throw new Error(`远端文件返回格式异常：${filePath}`);
  }
  const content =
    result.encoding === 'base64' || !result.encoding
      ? Buffer.from(result.content.replace(/\s/g, ''), 'base64').toString('utf8')
      : result.content;
  return { content, sha: result.sha };
}

function putFile(config, filePath, content, sha, message) {
  const body = {
    content: Buffer.from(content, 'utf8').toString('base64'),
    message,
    branch: config.branch,
  };
  body.access_token = config.access_token;
  if (sha) body.sha = sha;
  return request(config, sha ? 'PUT' : 'POST', `/contents/${encodePath(filePath)}`, { body });
}

function deleteFile(config, filePath, sha, message) {
  const body = {
    message,
    branch: config.branch,
    sha,
  };
  body.access_token = config.access_token;
  return request(config, 'DELETE', `/contents/${encodePath(filePath)}`, { body });
}

module.exports = {
  GiteeError,
  getRepo,
  getTree,
  getFile,
  putFile,
  deleteFile,
  encodePath,
};
