import { tarotCards } from '../../../shared/core/data/tarotCards.js';
import { defaultSpreads } from '../../../shared/core/data/spreads.js';
import { drawCards, generateInterpretation } from '../../../shared/core/engine/tarotEngine.js';
import { analyzeQuestion } from '../../../shared/core/engine/semanticAnalyzer.js';
import type { QuestionCategory, Spread } from '../types/index.js';
import { inferHour, type HourInferEvent } from '../services/hourInference.js';
import { fail,json } from './http.js';

// Deterministic tarot text, not an LLM response. Pull-based and cancellable.
function tarotStream(result:ReturnType<typeof generateInterpretation>,signal:AbortSignal){
  function* frames(){
    yield 'data: '+JSON.stringify({type:'start',totalSections:result.sections.length,semantic:result.semantic})+'\n\n';
    for(const [sectionIndex,section] of result.sections.entries()){
      let first=true;
      for(const char of section.content){
        yield 'data: '+JSON.stringify({type:'char',sectionIndex,sectionType:section.type,sectionTitle:section.title,char,isFirst:first})+'\n\n';
        first=false;
      }
    }
    yield 'data: [DONE]\n\n';
  }
  const iterator=frames(),encoder=new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller){
      if(signal.aborted){iterator.return(undefined);controller.close();return;}
      let output='';
      for(let i=0;i<32;i++){
        const item=iterator.next();
        if(item.done){if(output)controller.enqueue(encoder.encode(output));controller.close();return;}
        output+=item.value;
      }
      controller.enqueue(encoder.encode(output));
    },
    cancel(){iterator.return(undefined);}
  }),{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store'}});
}
export async function statelessRoute(request:Request,path:string[],body:Record<string,any>):Promise<Response|null>{
  const method=request.method;
  if(method==='GET'&&path.join('/')==='api/game/v1/manifest'){
    return json({api:'guanwei-game-gateway',version:'v1',auth:{header:'X-Guanwei-Token',mode:'player-session'},providerCredentials:'server-only',
      endpoints:{plan:'POST /api/game/v1/oracle/plan',create:'POST /api/game/v1/oracle/run',read:'GET /api/game/v1/oracle/runs/:id',history:'GET /api/game/v1/oracle/runs',resume:'POST /api/game/v1/oracle/runs/:id/resume',interpret:'POST /api/game/v1/oracle/runs/:id/interpret',dialogue:'POST /api/game/v1/oracle/runs/:id/dialogue',recover:'POST /api/game/v1/oracle/runs/:id/recover'},
      npcRoles:[{id:'ritual-guide',source:'ritual.plan',purpose:'導引玩家進入占卜流程'},{id:'school-interpreter',source:'ritual.stages[].stage.artId',purpose:'依流派呈現各自的占卜結果'},{id:'synthesis-oracle',source:'ritual.aiInterpretation.report',purpose:'呈現多流派統合解讀'}],
      ritualStatuses:['pending','running','completed','failed','no_stages'],interpretationStatuses:['pending','running','completed','failed']});
  }
  if(path[1]==='tarot'){
    const action=path[2];
    if(method==='GET'&&path.length===3){
      if(action==='cards')return json({cards:tarotCards});
      if(action==='spreads')return json({spreads:defaultSpreads});
    }
    if(method!=='POST')return fail(404,'API_NOT_FOUND');
    if(action==='draw'&&path.length===3){
      let spread:Spread|undefined;
      if(body.customSpread){
        const pos=body.customSpread.positions;
        if(!Array.isArray(pos)||pos.length<1||pos.length>20)return fail(400,'BAD_SPREAD');
        spread={...body.customSpread,positions:pos} as Spread;
      }else spread=defaultSpreads.find(s=>s.id===body.spreadId);
      if(!spread)return fail(400,'BAD_SPREAD');
      return json({cards:drawCards(spread),spread});
    }
    if(action==='analyze'&&path.length===3){
      if(typeof body.question!=='string'||!body.question.trim()||body.question.length>300)return fail(400,'BAD_QUESTION');
      return json(analyzeQuestion(body.question,body.category));
    }
    if(action==='interpret'&&(path.length===3||path.length===4&&path[3]==='stream')){
      if(!Array.isArray(body.cards)||body.cards.length<1||body.cards.length>20||!Array.isArray(body.spread?.positions)||body.spread.positions.length<1||body.spread.positions.length>20||typeof body.question!=='string'||!body.question.trim()||body.question.length>300)return fail(400,'BAD_TAROT_INPUT');
      const result=generateInterpretation(body.cards,body.spread,body.question,body.category as QuestionCategory);
      return path.length===4?tarotStream(result,request.signal):json(result);
    }
    return fail(404,'API_NOT_FOUND');
  }
  if(method==='POST'&&path.join('/')==='api/hour-infer'){
    const {y,m,d,gender,location,candidates,events}=body;
    if(!Number.isInteger(y)||y<1900||y>2200||!Number.isInteger(m)||m<1||m>12||!Number.isInteger(d)||d<1||d>31||!['男','女'].includes(gender)||!Array.isArray(events)||!events.length||events.length>50)return fail(400,'BAD_HOUR_INPUT');
    const cleaned:HourInferEvent[]=events.map((e:any)=>({year:Number(e?.year),text:String(e?.text||'').slice(0,60),type:['health','love','job','family','money','study','move','breakup'].includes(e?.type)?e.type:undefined})).filter((e:HourInferEvent)=>Number.isInteger(e.year)&&e.year>=1900&&e.year<=2100&&e.text);
    if(!cleaned.length)return fail(400,'BAD_EVENTS');
    return json(inferHour({y,m,d,gender,location:location||null,candidates:Array.isArray(candidates)?candidates.map(Number).filter(n=>Number.isInteger(n)&&n>=0&&n<=11).slice(0,12):undefined,events:cleaned}));
  }
  return null;
}
