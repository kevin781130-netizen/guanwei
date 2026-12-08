import type { D1Binding } from '../services/persistence/d1.js';
export interface RateBinding { limit(options:{key:string}):Promise<{success:boolean}> }
export interface WorkerEnv {
  DB:D1Binding;
  API_LIMIT:RateBinding;
  AUTH_LIMIT:RateBinding;
  AI_LIMIT:RateBinding;
  GUANWEI_ALLOWED_ORIGINS?:string;
  GUANWEI_DEMO_GUEST?:string;
  GUANWEI_ENABLE_AI?:string;
}
export function json(value:unknown,status=200){
  return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
}
export const fail=(status:number,error:string,message?:string)=>json({error,...(message?{message}:{})},status);
export function allowedOrigin(request:Request,env:WorkerEnv){
  const origin=request.headers.get('Origin');
  return origin&&String(env.GUANWEI_ALLOWED_ORIGINS??'').split(',').map(x=>x.trim()).includes(origin)?origin:null;
}
export function cors(response:Response,origin:string|null){
  const headers=new Headers(response.headers);
  headers.set('Vary','Origin');headers.set('X-Content-Type-Options','nosniff');
  if(origin){
    headers.set('Access-Control-Allow-Origin',origin);
    headers.set('Access-Control-Allow-Methods','GET,POST,PUT,DELETE,OPTIONS');
    headers.set('Access-Control-Allow-Headers','Content-Type,X-Guanwei-Token,Authorization');
    headers.set('Access-Control-Expose-Headers','Retry-After');
  }
  return new Response(response.body,{status:response.status,headers});
}
const MAX_BODY=512*1024;
export async function readBody(request:Request):Promise<Record<string,any>>{
  if(!['POST','PUT'].includes(request.method))return {};
  if(!request.body)return {};
  if(Number(request.headers.get('Content-Length')??0)>MAX_BODY)throw Error('BODY_TOO_LARGE');
  const reader=request.body.getReader(), decoder=new TextDecoder();
  let size=0,text='';
  try{
    while(true){
      const part=await reader.read();if(part.done)break;
      size+=part.value.byteLength;
      if(size>MAX_BODY){await reader.cancel();throw Error('BODY_TOO_LARGE');}
      text+=decoder.decode(part.value,{stream:true});
    }
    text+=decoder.decode();
  }finally{reader.releaseLock();}
  if(!text.trim())return {};
  let body:unknown;
  try{body=JSON.parse(text);}catch{throw Error('BAD_JSON');}
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('BAD_JSON');
  return body as Record<string,any>;
}
