import { createD1Adapter } from '../services/persistence/d1.js';
import { createUserRepository } from '../services/persistence/userRepository.js';
import { createDivinationRepository } from '../services/persistence/divinationRepository.js';
import { createRitualRepository } from '../services/persistence/ritualRepository.js';
import { chartCalc, CHART_ARTS } from '../../../shared/core/engine/chart.js';
import { activeProvider,providerStatus } from '../services/llmProvider.js';
import { authenticate,userRoute } from './auth.js';
import { statelessRoute } from './stateless.js';
import { aiRoute } from './ai.js';
import { oracleRoute,aiEnabled } from './oracle.js';
import { allowedOrigin,cors,fail,json,readBody,type WorkerEnv } from './http.js';

async function handle(request:Request,env:WorkerEnv){
  const path=new URL(request.url).pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if(path[0]!=='api')return fail(404,'API_NOT_FOUND');
  if(!env.DB||!env.API_LIMIT||!env.AUTH_LIMIT||!env.AI_LIMIT)return fail(503,'BINDINGS_UNCONFIGURED');
  // CF-Connecting-IP is supplied by the edge. Never use caller-provided X-Forwarded-For.
  const ip=request.headers.get('CF-Connecting-IP')??'unknown';
  if(!(await env.API_LIMIT.limit({key:'ip:'+ip})).success)return fail(429,'RATE_LIMITED');
  const group=path[1],action=path[2];
  if(group==='users'&&['register','login','demo-guest'].includes(action)){
    if(!(await env.AUTH_LIMIT.limit({key:'auth:'+ip})).success)return fail(429,'RATE_LIMITED');
  }
  const db=createD1Adapter(env.DB),users=createUserRepository(db);
  if(request.method==='GET'&&(path.length===1||group==='health'&&path.length===2)){
    await db.execute({sql:'SELECT revision FROM ritual_runs LIMIT 1',mode:'rows'});
    return json({name:'观微后端',status:'ok',store:'d1',demoGuest:env.GUANWEI_DEMO_GUEST==='true',timestamp:Date.now()});
  }
  if(group==='ai'&&action==='providers'&&request.method==='GET'&&path.length===3){
    return json({providers:providerStatus().map(p=>({...p,configured:aiEnabled(env)&&p.configured})),active:aiEnabled(env)?activeProvider()?.id??null:null});
  }
  const body=await readBody(request);
  if(group==='users')return userRoute(request,env,users,path.slice(2),body);
  const stateless=await statelessRoute(request,path,body);
  if(stateless)return stateless;
  const owner=await authenticate(request,env,users);
  if(!owner)return fail(401,'AUTH_REQUIRED');
  const isOracle=group==='oracle'||group==='game'&&action==='v1'&&path[3]==='oracle';
  const oraclePath=group==='oracle'?path.slice(2):path.slice(4);
  if((group==='ai'||isOracle&&request.method==='POST'&&(['run','resume','interpret','dialogue'].some(x=>oraclePath.includes(x))))){
    if(!(await env.AI_LIMIT.limit({key:'ai-ip:'+ip})).success||!(await env.AI_LIMIT.limit({key:'ai-user:'+owner.username})).success)return fail(429,'RATE_LIMITED');
  }
  if(group==='ai'&&action==='interpret'&&request.method==='POST'&&(path.length===3||(path.length===4&&path[3]==='stream'))){
    return aiRoute(request,env,createDivinationRepository(db),owner,path.slice(2),body);
  }
  if(isOracle)return oracleRoute(request,env,createRitualRepository(db),owner,oraclePath,body);
  if(group==='divine'){
    const div=createDivinationRepository(db);
    if(path.length===2&&request.method==='POST'){
      if(typeof body.artId!=='string'||!CHART_ARTS.includes(body.artId as any)||!body.inputs||typeof body.inputs!=='object'||Array.isArray(body.inputs))return fail(400,'BAD_DIVINATION_INPUT');
      if(body.question!==undefined&&(typeof body.question!=='string'||body.question.length>300))return fail(400,'BAD_QUESTION');
      const profileId=typeof body.profileId==='string'?body.profileId:'main';
      const profile=profileId==='main'?owner.profile:owner.samples.find(x=>x.id===profileId)?.profile;
      if(!profile)return fail(404,'PROFILE_NOT_FOUND');
      let resultRaw:unknown;try{resultRaw=chartCalc(body.artId,body.inputs);}catch{return fail(400,'DIVINE_FAILED');}
      const rec=await div.createDivination({username:owner.username,artId:body.artId,kind:['bazi','ziwei','astrology'].includes(body.artId)?'mingpan':'zhanwen',question:body.question,profileId,profile,params:body.inputs,resultRaw});
      return json({ok:true,divineId:rec.id,resultRaw,display:rec.display});
    }
    if(path.length===2&&request.method==='GET'){
      const q=new URL(request.url).searchParams;
      const page=Number(q.get('page')??1),size=Number(q.get('pageSize')??20);
      if(!Number.isSafeInteger(page)||page<1||page>10000||!Number.isSafeInteger(size)||size<1||size>50)return fail(400,'INVALID_PAGE');
      return json(await div.listDivinations(owner.username,page,size,q.get('profileId')??undefined));
    }
    if(path.length===3&&request.method==='GET'){
      const row=await div.getDivination(owner.username,action);
      return row?json(row):fail(404,'DIVINE_NOT_FOUND');
    }
    if(path.length===3&&request.method==='DELETE')return await div.deleteDivination(action,owner.username)?json({ok:true}):fail(404,'DIVINE_NOT_FOUND');
  }
  // The Worker AI adapter handles the legacy nine-art report and SSE contract above; unsupported AI routes remain closed.

  return fail(404,'API_NOT_FOUND');
}
export default {
  async fetch(request:Request,env:WorkerEnv):Promise<Response>{
    const origin=allowedOrigin(request,env);
    if(request.headers.has('Origin')&&!origin)return cors(fail(403,'ORIGIN_NOT_ALLOWED'),null);
    if(request.method==='OPTIONS')return cors(new Response(null,{status:204}),origin);
    try{return cors(await handle(request,env),origin);}
    catch(e){
      const code=e instanceof Error?e.message:'';
      if(code==='BODY_TOO_LARGE')return cors(fail(413,code),origin);
      if(code==='BAD_JSON'||e instanceof URIError)return cors(fail(400,'BAD_REQUEST'),origin);
      if(['RITUAL_REQUEST_CONFLICT','RITUAL_RECOVERY_CONFLICT','USER_WRITE_CONFLICT'].includes(code))return cors(fail(409,code),origin);
      console.error('[worker] request failed');
      return cors(fail(500,'INTERNAL'),origin);
    }
  },
  async scheduled(_event:unknown,env:WorkerEnv){
    // One bounded cohort per scheduled invocation. No process-global timer.
    await createUserRepository(createD1Adapter(env.DB)).cleanupExpiredDemoGuests('demo_guest_');
  },
};
