'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 内置高强度口令与盐值，使用 AES-256-GCM 加密本地同步配置
const PASSPHRASE =
  'T0d0-L1st@G1tee#Sync-2026!x7K9qM4vZ2pR8nW6yB3cF5jH1dL0sA$9eU4iO2uP6yT8rE1wQ5mN3bV7cX0zL';
const SALT = 't0d0-l1st:g1tee:secure-config:v1:8f3a9c2e7b1d4f60';
const KEY = crypto.scryptSync(PASSPHRASE, SALT, 32);
const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

function encrypt(text) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function decrypt(payload) {
  const buf = Buffer.from(String(payload || '').trim(), 'base64');
  if (buf.length <= IV_LEN + TAG_LEN) throw new Error('加密配置内容无效');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const data = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGO, KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function loadEncrypted(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(decrypt(fs.readFileSync(filePath, 'utf8')));
  } catch (_) {
    return null;
  }
}

function saveEncrypted(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, encrypt(JSON.stringify(value)), 'utf8');
}

module.exports = { encrypt, decrypt, loadEncrypted, saveEncrypted };
