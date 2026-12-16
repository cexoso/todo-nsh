'use strict';

const fs = require('fs');

// 递归监听多个目录，短时间内多次事件合并为一次通知
function watchDirectories(dirs, onChange, delay = 120) {
  const watchers = [];
  let timer = null;

  const notify = () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, delay);
  };

  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
    const watcher = fs.watch(dir, { recursive: true }, notify);
    watcher.on('error', () => {
      // 目录暂时不可用时忽略，避免主进程崩溃
    });
    watchers.push(watcher);
  }

  return () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

module.exports = { watchDirectories };
