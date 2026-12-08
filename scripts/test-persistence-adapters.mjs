// Run: node --test scripts/test-persistence-adapters.mjs
// Uses real local node:sqlite and a D1 binding double (not live D1).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'server/src/services/persistence');
const out = mkdtempSync(join(tmpdir(), 'gw-adapters-'));
after(() => rmSync(out, { recursive: true, force: true }));
const compiler = join(root, 'node_modules/typescript/bin/tsc');
const args = ['--strict', '--target', 'ES2022', '--module', 'ES2022', '--moduleResolution', 'bundler', '--outDir', out, ...['contract.ts', 'sqlite.ts', 'd1.ts'].map(f => join(src, f))];
execFileSync(existsSync(compiler) ? process.execPath : 'tsc', existsSync(compiler) ? [compiler, ...args] : args, { stdio: 'inherit' });
writeFileSync(join(out, 'package.json'), '{"type":"module"}');
const { createSqliteAdapter } = await import(pathToFileURL(join(out, 'sqlite.js')));
const { createD1Adapter } = await import(pathToFileURL(join(out, 'd1.js')));
const rows = (sql, ...params) => ({ sql, params, mode: 'rows' });
const write = (sql, ...params) => ({ sql, params, mode: 'write' });

test('SQLite: bindings, row results, changes and guarded zero-row update', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE t (id TEXT PRIMARY KEY, value TEXT)');
    const a = createSqliteAdapter(() => db);
    const value = "x' OR 1=1 --";
    assert.equal((await a.execute(write('INSERT INTO t VALUES (?, ?)', 'a', value))).changes, 1);
    assert.equal((await a.execute(rows('SELECT value FROM t WHERE id=?', 'a'))).rows[0].value, value);
    assert.equal((await a.execute(write('UPDATE t SET value=? WHERE id=?', null, 'missing'))).changes, 0);
    assert.deepEqual(await a.batch([]), []);
    await assert.rejects(a.execute(write('INSERT INTO t VALUES (?, ?)', 'b', NaN)), /INVALID_SQL_PARAMETER/);
  } finally { db.close(); }
});

test('SQLite: ordered atomic batch, rollback and caller-owned transaction safety', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
    const a = createSqliteAdapter(() => db);
    const result = await a.batch([write('INSERT INTO t VALUES (?)', 'a'), rows('SELECT COUNT(*) AS n FROM t')]);
    assert.equal(result[0].changes, 1);
    assert.equal(result[1].rows[0].n, 1);
    await assert.rejects(a.batch([write('INSERT INTO t VALUES (?)', 'b'), write('INSERT INTO t VALUES (?)', 'a')]));
    assert.equal((await a.execute(rows('SELECT COUNT(*) AS n FROM t'))).rows[0].n, 1);
    db.exec('BEGIN');
    await assert.rejects(a.batch([write('INSERT INTO t VALUES (?)', 'c')]));
    db.exec('ROLLBACK');
  } finally { db.close(); }
});

function fakeD1() {
  const calls = [];
  const make = (sql, params = []) => ({
    sql, params,
    bind(...values) { return make(sql, values); },
    async all() { calls.push(['all', sql, params]); return { success: true, results: [{ value: params[0] }], meta: {} }; },
    async run() { calls.push(['run', sql, params]); return { success: true, results: [], meta: { changes: 0 } }; },
  });
  return { calls, binding: {
    prepare: sql => make(sql),
    async batch(stmts) {
      calls.push(['batch', stmts.map(s => [s.sql, s.params])]);
      return stmts.map((s, i) => ({ success: true, results: [{ value: s.params[0] }], meta: { changes: i + 1 } }));
    },
  } };
}

test('D1 double: binding scope, parameter order, result mapping and single batch call', async () => {
  const x = fakeD1(), y = fakeD1();
  const a = createD1Adapter(x.binding), b = createD1Adapter(y.binding);
  assert.equal((await a.execute(rows('SELECT ?', 'a'))).rows[0].value, 'a');
  assert.equal((await b.execute(rows('SELECT ?', 'b'))).rows[0].value, 'b');
  assert.equal((await a.execute(write('UPDATE t SET value=?', null))).changes, 0);
  const r = await a.batch([write('INSERT INTO t VALUES (?)', 'c'), rows('SELECT ?', 'd')]);
  assert.equal(r[0].changes, 1);
  assert.equal(r[1].rows[0].value, 'd');
  assert.equal(r[1].changes, null);
  assert.deepEqual(x.calls, [['all', 'SELECT ?', ['a']], ['run', 'UPDATE t SET value=?', [null]], ['batch', [['INSERT INTO t VALUES (?)', ['c']], ['SELECT ?', ['d']]]]]);
  assert.deepEqual(y.calls, [['all', 'SELECT ?', ['b']]]);
  assert.deepEqual(await a.batch([]), []);
});

test('D1 double: errors propagate, invalid results fail closed, no automatic retry', async () => {
  const x = fakeD1();
  let attempts = 0;
  x.binding.batch = async () => { attempts++; throw new Error('D1 unavailable'); };
  const a = createD1Adapter(x.binding);
  await assert.rejects(a.batch([write('DELETE FROM t')]), /D1 unavailable/);
  assert.equal(attempts, 1);
  x.binding.batch = async () => [];
  await assert.rejects(a.batch([write('DELETE FROM t')]), /D1_BATCH_RESULT_MISMATCH/);
  x.binding.batch = async () => [{ success: false, meta: {} }];
  await assert.rejects(a.batch([write('DELETE FROM t')]), /D1_STATEMENT_FAILED/);
  x.binding.batch = async () => [{ success: true, meta: {} }];
  await assert.rejects(a.batch([write('DELETE FROM t')]), /INVALID_SQL_CHANGE_COUNT/);
});
