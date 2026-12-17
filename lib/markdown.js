'use strict';

const FRONTMATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function parseFrontmatter(content) {
  const text = String(content == null ? '' : content);
  const match = text.match(FRONTMATTER_RE);
  if (!match) return { attrs: {}, body: text, raw: '' };

  const attrs = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (item) attrs[item[1]] = item[2].trim();
  }
  return { attrs, body: text.slice(match[0].length), raw: match[0] };
}

function stripFrontmatter(content) {
  return parseFrontmatter(content).body;
}

function parsePriority(content) {
  const value = parseInt(parseFrontmatter(content).attrs.priority, 10);
  if (!Number.isFinite(value)) return 0;
  return Math.min(7, Math.max(0, value));
}

function withPriority(content, priority) {
  const value = Math.min(7, Math.max(0, Number(priority) || 0));
  const { attrs, body } = parseFrontmatter(content);
  attrs.priority = String(value);
  const lines = Object.keys(attrs).map((key) => `${key}: ${attrs[key]}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

module.exports = { parseFrontmatter, stripFrontmatter, parsePriority, withPriority };
