import { planRitual } from '../../../shared/core/engine/ritualPlanner.js';
import { inspectBirthProfile, availableRitualArts } from '../services/ritualInputs.js';
import { prepareAdaptiveRitual } from '../services/ritualAdaptive.js';
import { activeProvider } from '../services/llmProvider.js';
import { createRitualBudget } from '../services/ritualBudget.js';
import { buildAdaptiveMessages, parseAdaptiveDecision } from '../services/ritualReasoning.js';
import { generateVerifiedRitualReport } from '../services/ritualCorrection.js';
import { buildNpcDialogueMessages, parseNpcDialogue, type NpcDialogueRequest } from '../services/npcDialogue.js';
import type { RitualRepository } from '../services/persistence/repositories.js';
import type { UserRow } from '../services/persistence/userRepository.js';
import type { StoredRitual } from '../services/ritualStore.js';
import { json, fail, type WorkerEnv } from './http.js';

export const aiEnabled=(env:WorkerEnv)=>env.GUANWEI_ENABLE_AI==='true'&&!!activeProvider();
function publicRun(run:StoredRitual){
  return {id:run.id,profileId:run.profileId,ritualAt:run.ritualAt,plan:run.plan,status:run.status,
    stages:run.stages.map(({stage,status,resultRaw,failureCode})=>({stage,status,resultRaw,failureCode})),
    canResume:run.status==='pending',blocked:run.status==='running',recovery:run.recovery??null,aiInterpretation:run.aiInterpretation};
}
const reply=(run:StoredRitual|null,status=200)=>run?json({ok:true,ritual:publicRun(run)},status):fail(404,'RITUAL_NOT_FOUND');
export async function oracleRoute(request:Request,env:WorkerEnv,r:RitualRepository,u:UserRow,path:string[],body:Record<string,any>){
  const method=request.method;
  const owner=u.username;
  async function execute(id:string){
    const base=await r.executeStoredRitual(owner,id);
    if(!base||base.status!=='pending')return base;
    const claim=await r.claimAdaptiveReasoning(owner,id);
    if(!claim)return r.getRitual(owner,id);
    let decision:NonNullable<typeof base.plan.adaptiveDecision>|undefined;
    try{if(aiEnabled(env))decision=parseAdaptiveDecision(await createRitualBudget('reasoning')(buildAdaptiveMessages(claim)),claim);}catch{/* deterministic fallback */}
    if(!await r.completeAdaptiveReasoning(owner,claim,decision))throw Error('RITUAL_ADAPTIVE_CLAIM_LOST');
    return r.executeStoredRitual(owner,id);
  }
  if(method==='POST'&&path.length===1&&['plan','run'].includes(path[0])){
    const question=typeof body.question==='string'?body.question.trim():'';
    const maxStages=body.maxStages??3, profileId=body.profileId??'main';
    if(!question||question.length>300)return fail(400,'BAD_QUESTION');
    if(!Number.isInteger(maxStages)||maxStages<1||maxStages>3)return fail(400,'BAD_MAX_STAGES');
    if(typeof profileId!=='string'||!profileId.trim()||profileId.length>100)return fail(400,'BAD_PROFILE_ID');
    if(path[0]==='run'){
      if(typeof body.requestId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(body.requestId))return fail(400,'BAD_REQUEST_ID');
      const existing=await r.getRitualByRequest(owner,body.requestId);
      if(existing){
        if(existing.profileId!==profileId||existing.plan.question!==question||existing.plan.maxStages!==maxStages)return fail(409,'RITUAL_REQUEST_CONFLICT');
        return reply(await execute(existing.id));
      }
    }
    const profile=profileId==='main'?u.profile:u.samples.find(s=>s.id===profileId)?.profile;
    if(!profile)return fail(404,'PROFILE_NOT_FOUND');
    const context=inspectBirthProfile(profile);
    const plan=planRitual({question,maxStages,hasBirthProfile:context.ready,availableArts:availableRitualArts(profile)});
    if(path[0]==='plan')return json({ok:true,plan,profileContext:{profileId,status:context.status,missingFields:context.missingFields,timePrecision:context.timePrecision,locationAvailable:context.locationAvailable},execution:{mode:'plan-only',profileRead:true,chartCalculation:false,aiInterpretation:false,persistence:false}});
    const ritualAt=new Date(), prepared=prepareAdaptiveRitual(plan,profile,ritualAt);
    const run=await r.createRitual({username:owner,requestId:body.requestId,profileId,...prepared,ritualAt,adaptiveMode:aiEnabled(env)?'ai':'rules'});
    return reply(await execute(run.id));
  }
  if(path[0]!=='runs')return fail(404,'API_NOT_FOUND');
  if(method==='GET'&&path.length===1){
    const page=new URL(request.url).searchParams.get('page')??'1';
    if(!/^[1-9]\d{0,4}$/.test(page)||Number(page)>10000)return fail(400,'RITUAL_BAD_PAGE');
    return json({ok:true,...await r.listRituals(owner,Number(page))});
  }
  const id=path[1];
  if(method==='GET'&&path.length===2)return reply(await r.getRitual(owner,id));
  if(method!=='POST'||path.length!==3)return fail(404,'API_NOT_FOUND');
  if(path[2]==='resume')return reply(await execute(id));
  if(path[2]==='recover'){
    if(body.confirm!==true||!['chart','adaptive','interpretation'].includes(body.kind)||typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision))return fail(400,'BAD_RECOVERY_CONFIRMATION');
    return reply(await r.recoverRitual(owner,id,{kind:body.kind,revision:body.revision}));
  }
  const run=await r.getRitual(owner,id);
  if(!run)return fail(404,'RITUAL_NOT_FOUND');
  if(path[2]==='interpret'){
    if(body.retry!==undefined&&typeof body.retry!=='boolean')return fail(400,'BAD_RETRY_FLAG');
    if(run.aiInterpretation.status==='completed')return reply(run);
    if(run.status!=='completed')return fail(409,'RITUAL_STAGES_NOT_COMPLETE');
    if(run.aiInterpretation.status==='running')return reply(run,202);
    if(run.aiInterpretation.status==='failed'&&body.retry!==true)return fail(409,'RITUAL_AI_RETRY_REQUIRED');
    if(!aiEnabled(env))return fail(503,'AI_UNCONFIGURED');
    const claim=await r.claimRitualInterpretation(owner,id,body.retry===true);
    if(!claim){const latest=await r.getRitual(owner,id);return reply(latest,latest?.aiInterpretation.status==='running'?202:200);}
    try{
      const generate=createRitualBudget('synthesis');
      const report=await generateVerifiedRitualReport(run,async messages=>{
        if(!await r.ownsInterpretationClaim(owner,claim))throw Error('RITUAL_AI_CLAIM_LOST');
        return generate(messages);
      });
      if(!await r.completeRitualInterpretation(owner,claim,report))throw Error('RITUAL_AI_CLAIM_LOST');
      return reply(await r.getRitual(owner,id));
    }catch(e){
      const code=e instanceof Error?e.message:'';
      const failureCode=code==='RITUAL_AI_INVALID_REPORT'?'AI_INVALID_REPORT':code==='AI_TIMEOUT'?'AI_TIMEOUT':code==='AI_BUDGET_EXHAUSTED'||code==='AI_RESPONSE_TOO_LARGE'?'AI_BUDGET_EXHAUSTED':code==='AI_CAPACITY_EXHAUSTED'?'AI_CAPACITY_EXHAUSTED':'AI_FAILED';
      try{await r.failRitualInterpretation(owner,claim,failureCode);}catch{/* no replay */}
      return json({error:'RITUAL_AI_FAILED',failureCode},failureCode==='AI_TIMEOUT'?504:failureCode==='AI_CAPACITY_EXHAUSTED'?503:502);
    }
  }
  if(path[2]==='dialogue'){
    if(!['ritual-guide','school-interpreter','synthesis-oracle'].includes(body.npcRole)||typeof body.playerMessage!=='string'||!body.playerMessage.trim()||body.playerMessage.length>300||(body.artId!==undefined&&typeof body.artId!=='string'))return fail(400,'BAD_NPC_DIALOGUE_REQUEST');
    if(run.status!=='completed')return fail(409,'RITUAL_STAGES_NOT_COMPLETE');
    if(body.npcRole==='synthesis-oracle'&&run.aiInterpretation.status!=='completed')return fail(409,'RITUAL_SYNTHESIS_NOT_READY');
    const input:NpcDialogueRequest={npcRole:body.npcRole,playerMessage:body.playerMessage,...(typeof body.artId==='string'?{artId:body.artId as NpcDialogueRequest['artId']}:{})};
    try{
      const messages=buildNpcDialogueMessages(run,input);
      if(!aiEnabled(env))return fail(503,'AI_UNCONFIGURED');
      return json({ok:true,dialogue:parseNpcDialogue(await createRitualBudget('reasoning')(messages),run,input)});
    }catch(e){const code=e instanceof Error?e.message:'';return fail(code==='NPC_DIALOGUE_INVALID'?400:code==='AI_TIMEOUT'?504:502,code==='NPC_DIALOGUE_INVALID'?code:'NPC_DIALOGUE_FAILED');}
  }
  return fail(404,'API_NOT_FOUND');
}
