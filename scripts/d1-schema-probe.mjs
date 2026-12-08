import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {scrypt,randomBytes,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
const db=new DatabaseSync(':memory:');
const results=[];
function check(name,fn){try{fn();results.push({name,status:'PASS'})}catch(e){results.push({name,status:'FAIL',error:e.message});}}
db.exec('PRAGMA foreign_keys=ON');
check('migration_0001',()=>db.exec(readFileSync(new URL('../migrations/0001_initial_schema.sql',import.meta.url),'utf8')));
check('migration_0002',()=>db.exec(readFileSync(new URL('../migrations/0002_ritual_revision.sql',import.meta.url),'utf8')));
check('six_expected_tables',()=>assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(x=>x.name),['ai_fail_logs','divinations','meta','ritual_runs','ritual_stages','users']));
check('revision_default',()=>assert.equal(db.prepare('PRAGMA table_info(ritual_runs)').all().find(x=>x.name==='revision').dflt_value,'0'));
check('insert_fixture_user_and_ritual',()=>{db.prepare('INSERT INTO users(username,created_at) VALUES(?,?)').run('fixture',1);db.prepare('INSERT INTO ritual_runs(id,username,request_id,profile_id,plan_json,ritual_at,created_at) VALUES(?,?,?,?,?,?,?)').run('r','fixture','req','main','{}','2026-12-08T00:00:00Z',1);assert.equal(db.prepare('SELECT revision FROM ritual_runs').get().revision,0);});
check('unique_owner_request',()=>assert.throws(()=>db.prepare('INSERT INTO ritual_runs(id,username,request_id,profile_id,plan_json,ritual_at,created_at) VALUES(?,?,?,?,?,?,?)').run('r2','fixture','req','main','{}','2026-12-08T00:00:00Z',1)));
check('foreign_key_owner',()=>assert.throws(()=>db.prepare('INSERT INTO ritual_runs(id,username,request_id,profile_id,plan_json,ritual_at,created_at) VALUES(?,?,?,?,?,?,?)').run('r2','unknown','req2','main','{}','2026-12-08T00:00:00Z',1)));
check('stage_check_and_cascade',()=>{const st=db.prepare('INSERT INTO ritual_stages(ritual_id,priority,art_id,stage_json,inputs_json,updated_at) VALUES(?,?,?,?,?,?)');assert.throws(()=>st.run('r',4,'tarot','{}','{}',1));st.run('r',1,'tarot','{}','{}',1);db.prepare('DELETE FROM ritual_runs WHERE id=?').run('r');assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ritual_stages').get().n,0);});
check('integrity_check',()=>assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok'));
check('foreign_key_check',()=>assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0));
const kdf=promisify(scrypt);const salt=randomBytes(16),pw='synthetic-fixture-only';const timings=[];let key;
for(let i=0;i<10;i++){const start=performance.now(),cpu=process.cpuUsage();const result=await kdf(pw,salt,64);const used=process.cpuUsage(cpu);timings.push({wallMs:+(performance.now()-start).toFixed(2),processCpuMs:+((used.user+used.system)/1000).toFixed(2)});if(key)assert(timingSafeEqual(key,result));else key=result;}
console.log(JSON.stringify({node:process.version,sqlite:db.prepare('SELECT sqlite_version() AS version').get().version,results,kdf:{samples:timings.length,wallMs:timings.map(x=>x.wallMs),processCpuMs:timings.map(x=>x.processCpuMs),note:'Node process measurements only, not Workers CPU accounting'}},null,2));db.close();if(results.some(x=>x.status==='FAIL'))process.exitCode=1;
