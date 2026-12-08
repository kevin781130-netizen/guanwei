#!/usr/bin/env node
// 安全清除本机开发访客（dev_guest）测试数据：仅删除 dev_guest 所属记录，绝不影响任何正式会员数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

const dataDir = process.env.GUANWEI_DATA_DIR || path.join(os.homedir(), '.guanwei', 'data');
const dbFile = process.env.GUANWEI_DB_FILE || path.join(dataDir, 'guanwei.db');
const GUEST = 'dev_guest';

if (!fs.existsSync(dbFile)) {
  console.log(`[clear-dev-guest] 数据库不存在，无需清理：${dbFile}`);
  process.exit(0);
}

const db = new DatabaseSync(dbFile);
try {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('BEGIN IMMEDIATE');
  const divRes = db.prepare('DELETE FROM divinations WHERE username = ?').run(GUEST);
  const ritRes = db.prepare('DELETE FROM ritual_runs WHERE username = ?').run(GUEST);
  const usrRes = db.prepare('DELETE FROM users WHERE username = ?').run(GUEST);
  db.exec('COMMIT');
  console.log(
    `[clear-dev-guest] 已清理 ${GUEST} 数据（db=${dbFile}）：users=${usrRes.changes}, divinations=${divRes.changes}, ritual_runs=${ritRes.changes}（正式会员数据未受影响）`
  );
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('[clear-dev-guest] 清理失败:', err instanceof Error ? err.message : String(err));
  process.exit(1);
} finally {
  db.close();
}
