// Isolated contract tests: real Node SQLite, not real Cloudflare D1.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'gw-d1-03-'));
after(() => rmSync(out, { recursive: true, force: true }));
const compiler = join(root, 'node_modules/typescript/bin/tsc');
const source = join(root, 'server/src/services/persistence');
const args = ['--strict','--target','ES2022','--module','ES2022','--moduleResolution','bundler','--outDir',out,...['contract.ts','sqlite.ts','userRepository.ts','divinationRepository.ts'].map(f => join(source,f))];
execFileSync(existsSync(compiler) ? process.execPath : 'tsc', existsSync(compiler) ? [compiler,...args] : args, {stdio:'inherit'});
writeFileSync(join(out,'package.json'),'{"type":"module"}');
const { createSqliteAdapter } = await import(pathToFileURL(join(out,'sqlite.js')));
const { createUserRepository } = await import(pathToFileURL(join(out,'userRepository.js')));
const { createDivinationRepository } = await import(pathToFileURL(join(out,'divinationRepository.js')));
const schema = readFileSync(join(root,'migrations/0001_initial_schema.sql'),'utf8');
async function fixture(fn) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON'); db.exec(schema);
  const a = createSqliteAdapter(() => db);
  try { await fn(createUserRepository(a),createDivinationRepository(a),db); }
  finally { db.close(); }
}
test('duplicate create, competing claims, stale login and ambiguous tokens', () => fixture(async (u) => {
  const created = await Promise.all([u.createUserIfAbsent({username:'a',token:'claim'}),u.createUserIfAbsent({username:'a',token:'claim'})]);
  assert.equal(created.filter(Boolean).length,1);
  assert.equal(await u.upgradePlaceholder('a','wrong','h','t',Date.now()+50000),false);
  const claims = await Promise.all([u.upgradePlaceholder('a','claim','h','t',Date.now()+50000),u.upgradePlaceholder('a','claim','h2','t2',Date.now()+50000)]);
  assert.equal(claims.filter(Boolean).length,1);
  const user = await u.getUser('a');
  const expected = {passHash:user.passHash,token:user.token};
  assert.equal(await u.rotateToken('a',expected,'new',Date.now()+50000,'newhash'),true);
  assert.equal(await u.rotateToken('a',expected,'stale',Date.now()+50000),false);
  assert.equal(await u.getUserByToken('stale'),null);
  await u.createUserIfAbsent({username:'b',token:'new'});
  assert.equal(await u.getUserByToken('new'),null);
}));
test('concurrent shallow profile merge and sample append do not lose updates', () => fixture(async (u) => {
  await u.createUserIfAbsent({username:'a'});
  await Promise.all([u.mergeProfile('a',{one:{x:1}}),u.mergeProfile('a',{two:2})]);
  assert.deepEqual((await u.getUser('a')).profile,{one:{x:1},two:2});
  await u.mergeProfile('a',{one:{y:2}});
  assert.deepEqual((await u.getUser('a')).profile.one,{y:2});
  await Promise.all([u.addSample('a',{id:'1',name:'one',profile:{}}),u.addSample('a',{id:'2',name:'two',profile:{}})]);
  assert.equal((await u.getUser('a')).samples.length,2);
  assert.equal((await u.removeSample('a','1')).length,1);
  assert.equal(await u.setRecords('a',[{id:'r'}]),1);
  assert.equal(await u.setRecords('missing',[]),null);
}));
test('guest namespace and exact-prefix expiry cleanup with cascades', () => fixture(async (u,d,db) => {
  const now=Date.now(), expiry=now+10000;
  assert.equal(await u.createUserIfAbsent({username:'dev_guest'}),false);
  assert.equal(await u.createUserIfAbsent({username:'demo_guest_bad',passHash:'h',token:'t',tokenExpires:expiry}),false);
  await u.createUserIfAbsent({username:'demo_guest_a',token:'g',tokenExpires:expiry});
  await u.createUserIfAbsent({username:'demo_guest_b',token:'g2',tokenExpires:expiry+20000});
  await u.createUserIfAbsent({username:'demoXguestXa',token:'t',tokenExpires:expiry});
  await u.createUserIfAbsent({username:'member',passHash:'h',token:'t2',tokenExpires:expiry});
  assert.equal(await u.upgradePlaceholder('demo_guest_a','g','h','new',expiry),false);
  const record=await d.createDivination({username:'demo_guest_a',artId:'bazi',kind:'mingpan',resultRaw:{}});
  await d.markAiFailed('demo_guest_a',record.id,'bazi','mingpan','QUALITY_FAILED');
  db.prepare("INSERT INTO ritual_runs(id,username,request_id,profile_id,plan_json,ritual_at,created_at) VALUES ('r','demo_guest_a','q','main','{}','2026-12-08',0)").run();
  db.prepare("INSERT INTO ritual_stages(ritual_id,priority,art_id,stage_json,inputs_json,updated_at) VALUES ('r',1,'bazi','{}','{}',0)").run();
  assert.equal(await u.cleanupExpiredDemoGuests('demo',expiry+1),0);
  assert.equal(await u.cleanupExpiredDemoGuests('demo_guest_',expiry+1),1);
  assert.equal(await u.getUser('demo_guest_a'),null);
  assert.ok(await u.getUser('demo_guest_b')); assert.ok(await u.getUser('demoXguestXa')); assert.ok(await u.getUser('member'));
  for(const table of ['divinations','ai_fail_logs','ritual_runs','ritual_stages']) assert.equal(db.prepare('SELECT COUNT(*) AS c FROM '+table).get().c,0);
}));
test('owner-scoped divination reads, reports, failures, history and deletion', () => fixture(async (u,d,db) => {
  await u.createUserIfAbsent({username:'a'}); await u.createUserIfAbsent({username:'b'});
  const r=await d.createDivination({username:'a',artId:'bazi',kind:'mingpan',profileId:'p',resultRaw:{n:1}});
  await assert.rejects(d.createDivination({username:'missing',artId:'bazi',kind:'mingpan',resultRaw:{}}),/DIVINATION_OWNER_NOT_FOUND/);
  assert.equal(await d.getDivination('b',r.id),null);
  assert.equal(await d.attachReport('b',r.id,{}),false);
  assert.equal(await d.markAiFailed('b',r.id,'bazi','mingpan','QUALITY_FAILED'),false);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_fail_logs').get().c,0);
  assert.equal(await d.markAiFailed('a',r.id,'bazi','mingpan','QUALITY_FAILED'),true);
  assert.equal((await d.getDivination('a',r.id)).status,'ai_poor');
  assert.equal(await d.attachReport('a',r.id,{ok:true}),true);
  assert.equal((await d.listDivinations('a',1,20,'p')).list[0].hasReport,true);
  assert.equal((await d.listDivinations('b')).total,0);
  assert.equal(await d.deleteDivination(r.id,'b'),false);
  assert.equal(await d.deleteDivination(r.id,'a'),true);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_fail_logs').get().c,0);
}));
test('failure-log and status writes roll back together', () => fixture(async (u,d,db) => {
  await u.createUserIfAbsent({username:'a'});
  const r=await d.createDivination({username:'a',artId:'bazi',kind:'mingpan',resultRaw:{}});
  db.exec("CREATE TRIGGER reject_update BEFORE UPDATE ON divinations BEGIN SELECT RAISE(ABORT,'injected'); END;");
  await assert.rejects(d.markAiFailed('a',r.id,'bazi','mingpan','QUALITY_FAILED'),/injected/);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_fail_logs').get().c,0);
  assert.equal((await d.getDivination('a',r.id)).status,'divined');
}));
