// @vitest-environment node
// D1-shaped binding double over real in-memory SQLite; NOT an actual Worker/D1 runtime test.
import {describe,it,expect,vi} from 'vitest';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import worker from '../server/src/worker/index';
import type {WorkerEnv} from '../server/src/worker/http';
import type {D1Binding,D1Statement} from '../server/src/services/persistence/d1';
import type {SqlValue} from '../server/src/services/persistence/contract';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
async function fixture(fn:(call:(path:string,method?:string,body?:unknown,token?:string,origin?:string)=>Promise<Response>,env:WorkerEnv,db:any)=>Promise<void>){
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
    await fn(call,env,db);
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
  it('upgrades a legacy djb2 password hash on first successful cloud login',()=>fixture(async(call,_env,db)=>{
    const password='LegacyPassword123!';
    let h=5381;const value='guanwei::'+password;
    for(let i=0;i<value.length;i++)h=((h<<5)+h+value.charCodeAt(i))>>>0;
    const oldToken='a'.repeat(64),expires=Date.now()+30*24*3600*1000;
    db.prepare('INSERT INTO users(username,pass_hash,created_at,profile_json,samples_json,records_json,token,token_expires) VALUES(?,?,?,?,?,?,?,?)')
      .run('legacy-member','h'+h.toString(16),Date.now(),'{}','[]','[]',oldToken,expires);
    const response=await call('/api/users/login','POST',{username:'legacy-member',password});
    const result=await response.json() as any;
    expect(response.status).toBe(200);
    expect(result.token).toBeTruthy();
    const stored=db.prepare('SELECT pass_hash,token FROM users WHERE username=?').get('legacy-member') as any;
    expect(stored.pass_hash).toMatch(/^pbkdf2-sha256\$600000\$/);
    expect(stored.token).toBe(result.token);
    expect((await call('/api/users/legacy-member/profile','GET',undefined,oldToken)).status).toBe(401);
    expect((await call('/api/users/legacy-member/profile','GET',undefined,result.token)).status).toBe(200);
  }));
  it('exposes manifest and tarot metadata',()=>fixture(async(call)=>{
    const manifest=await (await call('/api/game/v1/manifest')).json() as any;
    expect(manifest.npcRoles).toHaveLength(3);
    const cards=await (await call('/api/tarot/cards')).json() as any;
    expect(cards.cards.length).toBeGreaterThan(0);
  }));
});


describe('Worker AI interpretation',()=>{
  it('streams provider output and persists only a quality-accepted report',()=>fixture(async(call,env)=>{
    const oldProvider=process.env.LLM_PROVIDER,oldKey=process.env.LLM_GROQ_KEY;
    process.env.LLM_PROVIDER='groq';process.env.LLM_GROQ_KEY='test-only-key';
    env.GUANWEI_ENABLE_AI='true';
    const guest=await (await call('/api/users/demo-guest','POST',{})).json() as any;
    const divine=await (await call('/api/divine','POST',{artId:'tarot',inputs:{spread:'three'},question:'這次應如何整理方向？'},guest.token)).json() as any;
    const report={title:'觀微解讀報告',overview:'這是一段足夠完整的總覽內容，用來說明報告核心判斷。',rawReading:{summary:'這是依據實際盤面生成的原始解讀摘要，包含關鍵事實。',keyPoints:['盤面事實一']},situation:'當前處境存在多重因素交織，需要先辨明事實再作選擇。',trend:'近期宜整理資源，中期觀察變化，遠期再決定長期方向。',timing:'時機判斷應結合實際條件，不宜將單一日期視為必然結果。',advice:'建議先核實資訊，再逐步執行，並保留調整空間。',conclusion:'以上內容僅供參考，不構成現實決策依據。',disclaimer:'凡占問所得，僅供修身養性、怡情遣興之用，不構成決策依據。'};
    const text=JSON.stringify(report),encoder=new TextEncoder();let calls=0;
    vi.stubGlobal('fetch',vi.fn(async()=>{
      calls++;
      if(calls===1)return new Response(JSON.stringify({choices:[{message:{content:'{"chartSummary":"盤面已整理","keyFacts":["事實一"]}'}}]}),{headers:{'Content-Type':'application/json'}});
      const frames='data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:null}]})+'\n'+'data: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})+'\n'+'data: [DONE]\n\n';
      return new Response(new ReadableStream({start(c){c.enqueue(encoder.encode(frames));c.close();}}),{headers:{'Content-Type':'text/event-stream'}});
    }));
    try{
      const response=await call('/api/ai/interpret/stream','POST',{artId:'tarot',divineId:divine.divineId,question:'這次應如何整理方向？'},guest.token);
      const events=await response.text();
      expect(response.status).toBe(200);expect(events).toContain('"type":"done"');expect(events).toContain('"quality":"ok"');expect(calls).toBe(2);
      const stored=await (await call('/api/divine/'+divine.divineId,'GET',undefined,guest.token)).json() as any;
      expect(stored.reportQuality).toBe('ok');expect(stored.report.situation).toContain('當前處境');
    }finally{
      vi.unstubAllGlobals();
      if(oldProvider===undefined)delete process.env.LLM_PROVIDER;else process.env.LLM_PROVIDER=oldProvider;
      if(oldKey===undefined)delete process.env.LLM_GROQ_KEY;else process.env.LLM_GROQ_KEY=oldKey;
    }
  }));
  it('aborts the upstream provider request when the SSE consumer cancels',()=>fixture(async(call,env)=>{
    const oldProvider=process.env.LLM_PROVIDER,oldKey=process.env.LLM_GROQ_KEY;
    process.env.LLM_PROVIDER='groq';process.env.LLM_GROQ_KEY='test-only-key';env.GUANWEI_ENABLE_AI='true';
    const guest=await (await call('/api/users/demo-guest','POST',{})).json() as any;
    const divine=await (await call('/api/divine','POST',{artId:'tarot',inputs:{spread:'three'}},guest.token)).json() as any;
    const encoder=new TextEncoder();let calls=0;let upstreamSignal:AbortSignal|undefined;let upstreamController:ReadableStreamDefaultController<Uint8Array>|undefined;
    vi.stubGlobal('fetch',vi.fn(async(_url:any,init:any)=>{
      calls++;
      if(calls===1)return new Response(JSON.stringify({choices:[{message:{content:'{"chartSummary":"盤面已整理"}'}}]}),{headers:{'Content-Type':'application/json'}});
      upstreamSignal=init.signal;
      return new Response(new ReadableStream({start(c){upstreamController=c;c.enqueue(encoder.encode('data: '+JSON.stringify({choices:[{delta:{content:'{'},finish_reason:null}]})+'\n'));init.signal?.addEventListener('abort',()=>{try{c.error(new Error('upstream aborted'));}catch{}},{once:true});}}),{headers:{'Content-Type':'text/event-stream'}});
    }));
    try{
      const response=await call('/api/ai/interpret/stream','POST',{artId:'tarot',divineId:divine.divineId},guest.token);
      const reader=response.body!.getReader();
      await reader.read(); // start
      await reader.read(); // first provider chunk
      await reader.cancel();
      expect(upstreamSignal?.aborted).toBe(true);
    }finally{
      try{upstreamController?.error(new Error('test cleanup'));}catch{}
      vi.unstubAllGlobals();
      if(oldProvider===undefined)delete process.env.LLM_PROVIDER;else process.env.LLM_PROVIDER=oldProvider;
      if(oldKey===undefined)delete process.env.LLM_GROQ_KEY;else process.env.LLM_GROQ_KEY=oldKey;
    }
  }));
});
