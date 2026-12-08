// @vitest-environment node
// D1-shaped binding double over real in-memory SQLite; NOT an actual Worker/D1 runtime test.
import {describe,it,expect} from 'vitest';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import worker from '../server/src/worker/index';
import type {WorkerEnv} from '../server/src/worker/http';
import type {D1Binding,D1Statement} from '../server/src/services/persistence/d1';
import type {SqlValue} from '../server/src/services/persistence/contract';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
async function fixture(fn:(call:(path:string,method?:string,body?:unknown,token?:string,origin?:string)=>Promise<Response>,env:WorkerEnv)=>Promise<void>){
  const db=new DatabaseSync(':memory:');
  try{
    db.exec('PRAGMA foreign_keys=ON');
    for(const name of ['0001_initial_schema.sql','0002_ritual_revision.sql'])db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
    type FakeStatement=D1Statement & {sql:string;params:SqlValue[]};
    function make(sql:string,params:SqlValue[]=[]):FakeStatement{
      return {sql,params,bind(...values){return make(sql,values);},async all(){return {success:true,results:db.prepare(sql).all(...params),meta:{}};},async run(){return {success:true,results:[],meta:{changes:Number(db.prepare(sql).run(...params).changes)}};}};
    }
    const binding:D1Binding={prepare:sql=>make(sql),async batch(statements){
      db.exec('BEGIN IMMEDIATE');
      try{
        const results=statements.map(s=>{
          const x=s as FakeStatement;
          if(/^SELECT\b/i.test(x.sql))return {success:true,results:db.prepare(x.sql).all(...x.params),meta:{}};
          return {success:true,results:[],meta:{changes:Number(db.prepare(x.sql).run(...x.params).changes)}};
        });
        db.exec('COMMIT');return results;
      }catch(e){db.exec('ROLLBACK');throw e;}
    }};
    const rate={async limit(){return {success:true};}};
    const env:WorkerEnv={DB:binding,API_LIMIT:rate,AUTH_LIMIT:rate,AI_LIMIT:rate,GUANWEI_DEMO_GUEST:'true',GUANWEI_ENABLE_AI:'false',GUANWEI_ALLOWED_ORIGINS:'https://test.example'};
    const call=(path:string,method='GET',body?:unknown,token?:string,origin='https://test.example')=>worker.fetch(new Request('https://api.example'+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...(token?{'X-Guanwei-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
    await fn(call,env);
  }finally{db.close();}
}
describe('Worker HTTP contract on D1 binding double',()=>{
  it('rejects disallowed origins, dev bypass and missing credentials; applies rate binding',()=>fixture(async(call,env)=>{
    expect((await call('/api/health','GET',undefined,undefined,'https://evil.example')).status).toBe(403);
    expect((await call('/api/users/dev-guest','POST',{})).status).toBe(403);
    expect((await call('/api/divine')).status).toBe(401);
    env.API_LIMIT={async limit(){return {success:false};}};
    expect((await call('/api/health')).status).toBe(429);
  }));
  it('isolates guest identities, reuses valid tokens and blocks unconfigured AI',()=>fixture(async(call)=>{
    const a=await (await call('/api/users/demo-guest','POST',{})).json() as any;
    const b=await (await call('/api/users/demo-guest','POST',{})).json() as any;
    expect(a.user.username).not.toBe(b.user.username);
    expect((await call('/api/users/'+a.user.username+'/profile','GET',undefined,b.token)).status).toBe(401);
    const again=await (await call('/api/users/demo-guest','POST',{},a.token)).json() as any;
    expect(again.token).toBe(a.token);
    expect((await call('/api/users/register','POST',{username:a.user.username,password:'12345678'})).status).toBe(403);
    const rec=await (await call('/api/divine','POST',{artId:'tarot',inputs:{spread:'three'}},a.token)).json() as any;
    expect(rec.divineId).toBeTruthy();
    expect((await call('/api/divine/'+rec.divineId,'GET',undefined,b.token)).status).toBe(404);
    expect((await call('/api/ai/interpret/stream','POST',{},a.token)).status).toBe(503);
  }));
  it('registers and rotates member credentials, rejecting stale token',()=>fixture(async(call)=>{
    const body={username:'member',password:'SecurePassword123!'};
    const a=await (await call('/api/users/register','POST',body)).json() as any;
    expect(a.token).toBeTruthy();
    const b=await (await call('/api/users/login','POST',body)).json() as any;
    expect(b.token).toBeTruthy();expect(b.token).not.toBe(a.token);
    expect((await call('/api/users/member/profile','GET',undefined,a.token)).status).toBe(401);
    expect((await call('/api/users/member/profile','GET',undefined,b.token)).status).toBe(200);
  }));
  it('exposes manifest and tarot metadata',()=>fixture(async(call)=>{
    const manifest=await (await call('/api/game/v1/manifest')).json() as any;
    expect(manifest.npcRoles).toHaveLength(3);
    const cards=await (await call('/api/tarot/cards')).json() as any;
    expect(cards.cards.length).toBeGreaterThan(0);
  }));
});
