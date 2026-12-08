// @vitest-environment node
import { describe,it,expect } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createSqliteAdapter } from '../server/src/services/persistence/sqlite';
import { createRitualRepository } from '../server/src/services/persistence/ritualRepository';
import { planRitual } from '../shared/core/engine/ritualPlanner';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
function args(requestId:string,username='alice'){
  return {username,requestId,profileId:'main',plan:planRitual({question:'我和他会复合吗'}),ritualAt:new Date('2026-12-07T12:00:00+08:00'),inputs:{tarot:{spread:'three'},liuren:{datetime:'2026-12-07T04:00:00.000Z'}}};
}
async function fixture(fn:(r:ReturnType<typeof createRitualRepository>,db:InstanceType<typeof DatabaseSync>)=>Promise<void>){
  const db=new DatabaseSync(':memory:');
  try{
    db.exec('PRAGMA foreign_keys=ON');
    for(const name of ['0001_initial_schema.sql','0002_ritual_revision.sql']) db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
    db.exec("INSERT INTO users(username,created_at) VALUES ('alice',0),('bob',0)");
    await fn(createRitualRepository(createSqliteAdapter(()=>db)),db);
  }finally{db.close();}
}
describe('D1-04 async Oracle contract on SQLite',()=>{
  it('deduplicates concurrent creation and rejects conflicting keys',()=>fixture(async(r,db)=>{
    const [a,b]=await Promise.all([r.createRitual(args('same')),r.createRitual(args('same'))]);
    expect(a.id).toBe(b.id);expect(a.stages).toHaveLength(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ritual_stages').get()?.n).toBe(2);
    await expect(r.createRitual({...args('same'),profileId:'other'})).rejects.toThrow('RITUAL_REQUEST_CONFLICT');
    expect(await r.getRitual('bob',a.id)).toBeNull();
  }));
  it('permits exactly one stage claimant and fences stale completion after recovery',()=>fixture(async(r)=>{
    const run=await r.createRitual(args('claim'));
    const claims=await Promise.all([r.claimNextStage('alice',run.id),r.claimNextStage('alice',run.id)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const claim=claims.find(c=>c)!;
    expect(await r.completeStage('bob',claim,{})).toBe(false);
    const current=await r.getRitual('alice',run.id);
    expect(current?.status).toBe('running');
    await r.recoverRitual('alice',run.id,current!.recovery!);
    expect(await r.completeStage('alice',claim,{late:true})).toBe(false);
    expect((await r.getRitual('alice',run.id))?.status).toBe('failed');
    expect(await r.claimNextStage('alice',run.id)).toBeNull();
  }));
  it('stores snapshots once and fences concurrent interpretation and late reports',()=>fixture(async(r)=>{
    const run=await r.createRitual(args('ai'));
    await expect(r.claimRitualInterpretation('alice',run.id)).rejects.toThrow('RITUAL_STAGES_NOT_COMPLETE');
    let count=0;
    await r.executeStoredRitual('alice',run.id,()=>({count:++count}));
    await r.executeStoredRitual('alice',run.id,()=>({count:++count}));
    expect(count).toBe(2);
    const claims=await Promise.all([r.claimRitualInterpretation('alice',run.id),r.claimRitualInterpretation('alice',run.id)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const claim=claims.find(c=>c)!;
    await r.recoverRitual('alice',run.id,(await r.getRitual('alice',run.id))!.recovery!);
    expect(await r.completeRitualInterpretation('alice',claim,{})).toBe(false);
    expect(await r.claimRitualInterpretation('alice',run.id)).toBeNull();
    const retry=(await r.claimRitualInterpretation('alice',run.id,true))!;
    expect(await r.completeRitualInterpretation('alice',retry,{ok:true})).toBe(true);
    expect(await r.completeRitualInterpretation('alice',retry,{ok:false})).toBe(false);
    expect((await r.listRituals('alice')).items[0].aiStatus).toBe('completed');
  }));
  it('rolls back stage mutation if revision advancement fails',()=>fixture(async(r,db)=>{
    const run=await r.createRitual(args('rollback'));
    db.exec("CREATE TRIGGER reject_revision BEFORE UPDATE OF revision ON ritual_runs BEGIN SELECT RAISE(ABORT,'injected'); END;");
    await expect(r.claimNextStage('alice',run.id)).rejects.toThrow('injected');
    expect((await r.getRitual('alice',run.id))?.stages[0].status).toBe('pending');
  }));
});
