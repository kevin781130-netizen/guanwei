// Async Oracle persistence. All mutations of a run use the same revision fence.
// Requires migrations 0001 and 0002. Do not mix legacy writers on this database.
import { createHash, randomUUID } from 'node:crypto';
import { chooseAdaptiveStage, type AdaptiveCandidate } from '../ritualAdaptive.js';
import { prepareStages, calculateStageSnapshot, type PreparedRitualInputs, type RitualCalculator } from '../ritualOrchestrator.js';
import type { RitualPlan } from '../../../../shared/core/engine/ritualPlanner.js';
import type { AdaptiveClaim, CreateRitualArgs, RitualInterpretationClaim, RitualRecovery, RitualStatus, StageClaim, StoredRitual, StoredStage } from '../ritualStore.js';
import type { RitualRepository } from './repositories.js';
import type { AsyncSqlAdapter, SqlCommand, SqlRow, SqlValue } from './contract.js';

type Decision = NonNullable<RitualPlan['adaptiveDecision']>;
type Snapshot = { row: SqlRow; stages: readonly SqlRow[]; run: StoredRitual };
type FailureCode = Parameters<RitualRepository['failRitualInterpretation']>[2];
const select = (sql: string, ...params: SqlValue[]): SqlCommand => ({ sql, params, mode:'rows' });
const write = (sql: string, ...params: SqlValue[]): SqlCommand => ({ sql, params, mode:'write' });
const parse = <T>(v: unknown): T => JSON.parse(String(v)) as T;
function encode(value: unknown): string {
  const s = JSON.stringify(value);
  if (typeof s !== 'string' || s === 'null') throw Error('RITUAL_UNSERIALIZABLE_RESULT');
  return s;
}
function recovery(id: string, kind: RitualRecovery['kind'], token: unknown): RitualRecovery {
  return { kind, revision: createHash('sha256').update(JSON.stringify([id,kind,token])).digest('hex') };
}
function snapshot(row: SqlRow, stages: readonly SqlRow[]): Snapshot {
  const id = String(row.id);
  const readings: StoredStage[] = stages.map(s => ({
    stage: parse(s.stage_json), inputs: parse(s.inputs_json), status: s.status as StoredStage['status'],
    resultRaw: s.result_json == null ? null : parse(s.result_json), failureCode: s.failure_code == null ? null : String(s.failure_code),
  }));
  const status: RitualStatus = !readings.length ? 'no_stages'
    : readings.some(s=>s.status==='failed') ? 'failed'
    : readings.some(s=>s.status==='running') ? 'running'
    : readings.some(s=>s.status==='pending') ? 'pending'
    : row.adaptive_mode==='ai' && row.adaptive_reserve_json ? (row.adaptive_claim_token ? 'running' : 'pending') : 'completed';
  const running = stages.find(s=>s.status==='running');
  const rec = status==='running' && running ? recovery(id,'chart',running.claim_token)
    : status==='running' && row.adaptive_claim_token ? recovery(id,'adaptive',row.adaptive_claim_token)
    : status==='completed' && row.ai_status==='running' ? recovery(id,'interpretation',row.ai_claim_token) : undefined;
  return { row, stages, run: {
    id, profileId:String(row.profile_id), ritualAt:String(row.ritual_at), plan:parse(row.plan_json), status, stages:readings,
    aiInterpretation:{status:row.ai_status as StoredRitual['aiInterpretation']['status'], report:row.ai_report_json == null ? null : parse(row.ai_report_json), failureCode:row.ai_failure_code == null ? null : String(row.ai_failure_code)},
    ...(rec ? {recovery:rec} : {}),
  }};
}

export function createRitualRepository(db: AsyncSqlAdapter): RitualRepository {
  async function readOwned(username:string, key:string, byRequest=false): Promise<Snapshot|null> {
    const column = byRequest ? 'request_id' : 'id';
    const [parent, children] = await db.batch([
      select('SELECT * FROM ritual_runs WHERE username=? AND '+column+'=?',username,key),
      select('SELECT s.* FROM ritual_stages s JOIN ritual_runs r ON r.id=s.ritual_id WHERE r.username=? AND r.'+column+'=? ORDER BY s.priority',username,key),
    ]);
    return parent.rows[0] ? snapshot(parent.rows[0],children.rows) : null;
  }
  const fence = 'EXISTS (SELECT 1 FROM ritual_runs WHERE id=? AND username=? AND revision=?)';
  const fenceParams = (s:Snapshot):SqlValue[] => [s.run.id,String(s.row.username),Number(s.row.revision)];
  function stageWrite(s:Snapshot, sql:string, ...params:SqlValue[]) {
    return write(sql+' AND '+fence,...params,...fenceParams(s));
  }
  // Every child write checks the SAME old revision. Parent revision advances LAST,
  // inside one atomic batch. A losing CAS is a no-op on every statement, not a
  // partial commit. No transaction stays open during JS, chart or AI execution.
  async function commit(s:Snapshot, children:SqlCommand[], set:string='', params:SqlValue[]=[]):Promise<boolean> {
    const results = await db.batch([...children,write('UPDATE ritual_runs SET '+(set ? set+',' : '')+'revision=revision+1 WHERE id=? AND username=? AND revision=?',...params,...fenceParams(s))]);
    const won = results[results.length-1].changes===1;
    // All child commands target rows from this exact snapshot or a validated insert.
    // This is a diagnostic invariant, not a replacement for transactional rollback.
    if (results.slice(0,-1).some(r=>r.changes !== (won ? 1 : 0))) throw Error('RITUAL_BATCH_INVARIANT');
    return won;
  }
  function adaptive(s:Snapshot, candidate:AdaptiveCandidate|null, decision:Decision) {
    const plan = {...s.run.plan,adaptiveDecision:decision};
    const children:SqlCommand[]=[];
    if (candidate) {
      plan.stages=[...plan.stages,candidate.stage];
      const inputs:PreparedRitualInputs={};
      for(const stage of s.run.stages) inputs[stage.stage.artId]=stage.inputs;
      inputs[candidate.stage.artId]=candidate.inputs;
      prepareStages(plan,inputs);
      children.push(write('INSERT INTO ritual_stages(ritual_id,priority,art_id,stage_json,inputs_json,updated_at) SELECT ?,?,?,?,?,? WHERE '+fence,
        s.run.id,candidate.stage.priority,candidate.stage.artId,encode(candidate.stage),encode(candidate.inputs),Date.now(),...fenceParams(s)));
    }
    return {children,set:'plan_json=?,adaptive_reserve_json=NULL,adaptive_claim_token=NULL',params:[encode(plan)] as SqlValue[]};
  }
  function reserve(s:Snapshot):AdaptiveCandidate[] { return s.row.adaptive_reserve_json ? parse(s.row.adaptive_reserve_json) : []; }
  function matches(s:Snapshot,claim:StageClaim) {
    return s.stages.find(r=>r.priority===claim.stage.priority && r.art_id===claim.stage.artId && r.status==='running' && r.claim_token===claim.token);
  }
  async function finish(username:string,claim:StageClaim,status:'completed'|'failed',raw:unknown):Promise<boolean> {
    const s=await readOwned(username,claim.ritualId);
    if(!s || !matches(s,claim)) return false;
    const json=status==='completed' ? encode(raw) : null;
    const children=[stageWrite(s,"UPDATE ritual_stages SET status=?,result_json=?,failure_code=?,claim_token=NULL,updated_at=? WHERE ritual_id=? AND priority=? AND art_id=? AND status='running' AND claim_token=?",
      status,json,status==='failed'?'CHART_FAILED':null,Date.now(),claim.ritualId,claim.stage.priority,claim.stage.artId,claim.token)];
    let set='', params:SqlValue[]=[];
    if(status==='completed' && s.row.adaptive_mode==='rules' && s.row.adaptive_reserve_json) {
      const completed:StoredStage[]=s.run.stages.map(stage=>stage.stage.priority===claim.stage.priority?{...stage,status:'completed',resultRaw:raw,failureCode:null}:stage);
      if(completed.every(stage=>stage.status==='completed')) {
        const {candidate,decision}=chooseAdaptiveStage(completed,reserve(s));
        const a=adaptive(s,candidate,{...decision,source:'rules'});
        children.push(...a.children); set=a.set; params=a.params;
      }
    }
    return commit(s,children,set,params);
  }
  const api:RitualRepository={
    async getRitual(username,id){return (await readOwned(username,id))?.run??null;},
    async getRitualByRequest(username,id){return (await readOwned(username,id,true))?.run??null;},
    async createRitual(args:CreateRitualArgs){
      if(!args.username || typeof args.requestId!=='string' || !args.requestId.trim() || args.requestId.length>100 ||
        typeof args.profileId!=='string' || !args.profileId.trim() || args.profileId.length>100) throw Error('RITUAL_BAD_IDENTITY');
      function validateExisting(s:Snapshot){
        if(s.run.profileId!==args.profileId || s.run.plan.question!==args.plan.question || s.run.plan.maxStages!==args.plan.maxStages) throw Error('RITUAL_REQUEST_CONFLICT');
        return s.run;
      }
      const existing=await readOwned(args.username,args.requestId,true);
      if(existing) return validateExisting(existing);
      if(!(args.ritualAt instanceof Date)||!Number.isFinite(args.ritualAt.getTime())) throw Error('RITUAL_INVALID_TIME');
      const prepared=prepareStages(args.plan,args.inputs), candidates=args.reserve??[];
      if(candidates.length>2 || (candidates.length && (prepared.length!==2 || args.plan.maxStages!==3))) throw Error('RITUAL_BAD_ADAPTIVE_RESERVE');
      const seen=new Set<string>();
      for(const c of candidates){
        if(seen.has(c.stage.artId)) throw Error('RITUAL_BAD_ADAPTIVE_RESERVE');
        seen.add(c.stage.artId);
        prepareStages({...args.plan,stages:[...args.plan.stages,c.stage]},{...args.inputs,[c.stage.artId]:c.inputs});
      }
      const id='r_'+randomUUID(),now=Date.now();
      const commands=[write('INSERT INTO ritual_runs(id,username,request_id,profile_id,plan_json,ritual_at,created_at,adaptive_reserve_json,adaptive_mode) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(username,request_id) DO NOTHING',
        id,args.username,args.requestId,args.profileId,encode(args.plan),args.ritualAt.toISOString(),now,candidates.length?encode(candidates):null,args.adaptiveMode==='ai'?'ai':'rules')];
      for(const item of prepared) commands.push(write('INSERT INTO ritual_stages(ritual_id,priority,art_id,stage_json,inputs_json,updated_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM ritual_runs WHERE id=? AND username=? AND request_id=?)',
        id,item.stage.priority,item.stage.artId,encode(item.stage),encode(item.inputs),now,id,args.username,args.requestId));
      await db.batch(commands);
      const saved=await readOwned(args.username,args.requestId,true);
      if(!saved) throw Error('RITUAL_CREATE_NOT_VISIBLE');
      return validateExisting(saved);
    },
    async claimNextStage(username,id){
      const s=await readOwned(username,id);
      if(!s || s.run.status!=='pending') return null;
      const next=s.run.stages.find(r=>r.status!=='completed');
      if(!next || next.status!=='pending') return null;
      const token=randomUUID();
      const won=await commit(s,[stageWrite(s,"UPDATE ritual_stages SET status='running',claim_token=?,updated_at=? WHERE ritual_id=? AND priority=? AND status='pending'",token,Date.now(),id,next.stage.priority)]);
      return won?{ritualId:id,stage:next.stage,inputs:next.inputs,token}:null;
    },
    completeStage(username,claim,raw){if(raw==null) throw Error('RITUAL_EMPTY_CHART');return finish(username,claim,'completed',raw);},
    failStage(username,claim){return finish(username,claim,'failed',null);},
    async executeStoredRitual(username,id,calculate?:RitualCalculator){
      for(;;){
        const claim=await api.claimNextStage(username,id);
        if(!claim) return api.getRitual(username,id);
        let raw:unknown;
        try{raw=calculateStageSnapshot(claim.stage,claim.inputs,calculate).resultRaw;}
        catch{if(!await api.failStage(username,claim)) throw Error('RITUAL_CLAIM_LOST');return api.getRitual(username,id);}
        if(!await api.completeStage(username,claim,raw)) throw Error('RITUAL_CLAIM_LOST');
      }
    },
    async claimRitualInterpretation(username,id,retryFailed=false){
      const s=await readOwned(username,id);
      if(!s) return null;
      if(s.run.status!=='completed') throw Error('RITUAL_STAGES_NOT_COMPLETE');
      const status=s.run.aiInterpretation.status;
      if(status!=='pending' && !(status==='failed'&&retryFailed)) return null;
      const token=randomUUID();
      return await commit(s,[],"ai_status='running',ai_claim_token=?,ai_failure_code=NULL,ai_updated_at=?",[token,Date.now()])?{ritualId:id,token}:null;
    },
    async completeRitualInterpretation(username,claim,report){
      const json=encode(report),s=await readOwned(username,claim.ritualId);
      if(!s || s.row.ai_status!=='running' || s.row.ai_claim_token!==claim.token) return false;
      return commit(s,[],"ai_status='completed',ai_claim_token=NULL,ai_report_json=?,ai_failure_code=NULL,ai_updated_at=?",[json,Date.now()]);
    },
    async failRitualInterpretation(username,claim,code:FailureCode){
      const s=await readOwned(username,claim.ritualId);
      if(!s || s.row.ai_status!=='running' || s.row.ai_claim_token!==claim.token) return false;
      return commit(s,[],"ai_status='failed',ai_claim_token=NULL,ai_failure_code=?,ai_updated_at=?",[code,Date.now()]);
    },
    async listRituals(username,page=1){
      if(!Number.isInteger(page)||page<1||page>10000) throw Error('RITUAL_BAD_PAGE');
      const result=await db.execute(select(
        "SELECT r.id,r.profile_id,r.ritual_at,r.plan_json,r.ai_status, "+
        "CASE WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id AND s.status='failed') THEN 'failed' "+
        "WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id AND s.status='running') THEN 'running' "+
        "WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id AND s.status='pending') THEN 'pending' "+
        "WHEN r.adaptive_mode='ai' AND r.adaptive_reserve_json IS NOT NULL THEN CASE WHEN r.adaptive_claim_token IS NULL THEN 'pending' ELSE 'running' END "+
        "WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id) THEN 'completed' ELSE 'no_stages' END AS status "+
        "FROM ritual_runs r WHERE r.username=? ORDER BY r.created_at DESC,r.id DESC LIMIT ? OFFSET ?",username,21,(page-1)*20));
      return {page,hasMore:page<10000&&result.rows.length>20,items:result.rows.slice(0,20).map(r=>{
        const plan=parse<RitualPlan>(r.plan_json);
        return {id:String(r.id),profileId:String(r.profile_id),ritualAt:String(r.ritual_at),question:plan.question,schools:plan.stages.map(stage=>stage.artName),status:r.status as RitualStatus,aiStatus:r.ai_status as StoredRitual['aiInterpretation']['status']};
      })};
    },
    async claimAdaptiveReasoning(username,id){
      const s=await readOwned(username,id);
      if(!s||s.run.status!=='pending'||s.row.ai_status!=='pending'||s.row.adaptive_mode!=='ai'||s.row.adaptive_claim_token||!s.row.adaptive_reserve_json||s.run.stages.length!==2||s.run.stages.some(r=>r.status!=='completed')) return null;
      const token=randomUUID(), frozen=reserve(s);
      return await commit(s,[],'adaptive_claim_token=?',[token])?{ritualId:id,token,run:s.run,reserve:frozen}:null;
    },
    async completeAdaptiveReasoning(username,claim:AdaptiveClaim,decision?:Decision){
      const s=await readOwned(username,claim.ritualId);
      if(!s||s.row.adaptive_mode!=='ai'||s.row.adaptive_claim_token!==claim.token||s.row.ai_status!=='pending'||!s.row.adaptive_reserve_json||s.run.stages.length!==2||s.run.stages.some(r=>r.status!=='completed')) return false;
      const frozen=reserve(s);
      let a;
      if(!decision){const fallback=chooseAdaptiveStage(s.run.stages,frozen);a=adaptive(s,fallback.candidate,{...fallback.decision,source:'rules'});}
      else{
        if(decision.source!=='ai'||(decision.action!=='append'&&decision.action!=='stop')) throw Error('RITUAL_ADAPTIVE_BAD_DECISION');
        const selected=decision.action==='append'?frozen.find(c=>c.stage.artId===decision.artId):null;
        if(decision.action==='append'&&!selected) throw Error('RITUAL_ADAPTIVE_BAD_CANDIDATE');
        a=adaptive(s,selected?{...selected,stage:{...selected.stage,reason:decision.reason}}:null,decision);
      }
      return commit(s,a.children,a.set,a.params);
    },
    async recoverRitual(username,id,expected){
      const s=await readOwned(username,id);
      if(!s) return null;
      if(!s.run.recovery||s.run.recovery.kind!==expected.kind||s.run.recovery.revision!==expected.revision) throw Error('RITUAL_RECOVERY_CONFLICT');
      let won=false;
      if(expected.kind==='chart'){
        const running=s.stages.find(r=>r.status==='running');
        if(!running||running.result_json!==null) throw Error('RITUAL_RECOVERY_CONFLICT');
        won=await commit(s,[stageWrite(s,"UPDATE ritual_stages SET status='failed',claim_token=NULL,failure_code='CHART_INTERRUPTED_UNKNOWN',updated_at=? WHERE ritual_id=? AND priority=? AND status='running' AND claim_token=? AND result_json IS NULL",Date.now(),id,Number(running.priority),String(running.claim_token))],'adaptive_reserve_json=NULL,adaptive_claim_token=NULL');
      }else if(expected.kind==='adaptive'){
        if(s.run.stages.length!==2||s.run.stages.some(r=>r.status!=='completed')) throw Error('RITUAL_RECOVERY_CONFLICT');
        const a=adaptive(s,null,{action:'stop',source:'recovery',signals:[],reason:'用户关闭了未确认的追加分析；保留两术已保存盘面，不执行第三术。'});
        won=await commit(s,a.children,a.set,a.params);
      }else{
        if(s.row.ai_report_json!==null) throw Error('RITUAL_RECOVERY_CONFLICT');
        won=await commit(s,[],"ai_status='failed',ai_claim_token=NULL,ai_failure_code='AI_INTERRUPTED_UNKNOWN',ai_updated_at=?",[Date.now()]);
      }
      if(!won) throw Error('RITUAL_RECOVERY_CONFLICT');
      return api.getRitual(username,id);
    },
    async ownsInterpretationClaim(username,claim:RitualInterpretationClaim){
      return (await db.execute(select("SELECT 1 FROM ritual_runs WHERE id=? AND username=? AND ai_status='running' AND ai_claim_token=?",claim.ritualId,username,claim.token))).rows.length===1;
    },
  };
  return api;
}
