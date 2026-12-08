import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { UserRepository, UserRow } from '../services/persistence/userRepository.js';
import { sanitizeProfile, sanitizeRecords, defaultGuestProfile } from './input.js';
import { json, fail, type WorkerEnv } from './http.js';

const MEMBER_TTL=30*24*3600*1000;
const GUEST_TTL=24*3600*1000;
const newToken=()=>randomBytes(32).toString('hex');
const reserved=(n:string)=>n==='dev_guest'||n.startsWith('demo_guest_');
const guest=(n:string)=>n.startsWith('demo_guest_');
const guestEnabled=(env:WorkerEnv)=>env.GUANWEI_DEMO_GUEST==='true';
const validToken=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function equal(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
function derive(pw:string,salt:Buffer):Promise<Buffer>{return new Promise((resolve,reject)=>scrypt(pw,salt,64,(err,key)=>err?reject(err):resolve(key)));}
async function hash(pw:string){const salt=randomBytes(16);return 'scrypt$'+salt.toString('hex')+'$'+(await derive(pw,salt)).toString('hex');}
function legacyPasswordHash(pw:string):string {
  let h=5381;
  const value='guanwei::'+pw;
  for(let i=0;i<value.length;i++)h=((h<<5)+h+value.charCodeAt(i))>>>0;
  return 'h'+h.toString(16);
}
async function verify(pw:string,stored:string):Promise<{ok:boolean;needsUpgrade:boolean}> {
  if(stored.startsWith('scrypt$')||!stored){
    const parts=/^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(stored);
    const key=await derive(pw,Buffer.from(parts?.[1]??'0'.repeat(32),'hex'));
    return {ok:!!parts&&timingSafeEqual(key,Buffer.from(parts[2],'hex')),needsUpgrade:false};
  }
  // Match the local Node server's legacy djb2 verifier. A successful login is
  // immediately upgraded to scrypt in the same compare-and-swap token rotation.
  const ok=/^h[0-9a-f]{1,8}$/.test(stored)&&legacyPasswordHash(pw)===stored;
  return {ok,needsUpgrade:ok};
}
const publicUser=(u:UserRow)=>({username:u.username,profile:u.profile,samples:u.samples});
export async function authenticate(request:Request,env:WorkerEnv,users:UserRepository):Promise<UserRow|null>{
  const token=request.headers.get('X-Guanwei-Token');
  if(!validToken(token))return null;
  const u=await users.getUserByToken(token);
  if(!u||!u.token||!equal(u.token,token)||!u.tokenExpires||u.tokenExpires<=Date.now()||u.username==='dev_guest')return null;
  if(guest(u.username))return guestEnabled(env)&&!u.passHash?u:null;
  // Public cloud does not authorize local placeholder accounts.
  return u.passHash?u:null;
}
export async function userRoute(request:Request,env:WorkerEnv,users:UserRepository,path:string[],body:Record<string,any>):Promise<Response>{
  const method=request.method;
  if(path.length===1&&method==='POST'){
    if(path[0]==='dev-guest')return fail(403,'DEV_AUTH_BYPASS_DISABLED');
    if(path[0]==='demo-guest'){
      if(!guestEnabled(env))return fail(403,'DEMO_GUEST_DISABLED');
      let u=await authenticate(request,env,users);
      if(!u||!guest(u.username)){
        const username='demo_guest_'+randomBytes(8).toString('hex'), token=newToken();
        const expires=Date.now()+GUEST_TTL;
        const profile={...defaultGuestProfile,...(sanitizeProfile(body.profile)??{})};
        if(!await users.createUserIfAbsent({username,token,tokenExpires:expires,profile}))return fail(503,'DEMO_GUEST_INIT_FAILED');
        u=await users.getUser(username);
      }
      if(!u)return fail(503,'DEMO_GUEST_INIT_FAILED');
      return json({ok:true,demoGuest:true,guest:true,role:'demo_guest',isAdmin:false,expiresAt:u.tokenExpires,token:u.token,user:publicUser(u)});
    }
    if(path[0]==='register'||path[0]==='login'){
      const name=typeof body.username==='string'?body.username.trim():'';
      const pw=typeof body.password==='string'?body.password:'';
      if(reserved(name))return fail(403,'RESERVED_USERNAME');
      if(name.length<2||name.length>24||pw.length<8||pw.length>256)return fail(400,'BAD_CREDENTIALS');
      const existing=await users.getUser(name);
      const token=newToken(), expires=Date.now()+MEMBER_TTL;
      if(path[0]==='register'){
        const profile=sanitizeProfile(body.profile)??undefined;
        if(existing){
          if(existing.passHash)return fail(400,'USERNAME_TAKEN');
          if(!validToken(body.claimToken)||!existing.token||!equal(existing.token,body.claimToken)||!existing.tokenExpires||existing.tokenExpires<=Date.now())return fail(409,'ACCOUNT_CLAIMED');
          if(!await users.upgradePlaceholder(name,body.claimToken,await hash(pw),token,expires,profile))return fail(409,'ACCOUNT_CLAIMED');
          const u=await users.getUser(name);
          return u?json({ok:true,upgraded:true,token,user:publicUser(u)}):fail(503,'ACCOUNT_NOT_VISIBLE');
        }
        if(!await users.createUserIfAbsent({username:name,passHash:await hash(pw),profile,token,tokenExpires:expires}))return fail(409,'USERNAME_TAKEN');
        return json({ok:true,token,user:{username:name,profile:profile??{},samples:[]}});
      }
      const verification=await verify(pw,existing?.passHash??'');
      if(!existing||!verification.ok)return fail(401,'BAD_CREDENTIALS');
      // Hash outside D1's write batch, then atomically rotate token + password hash.
      const upgradedPassHash=verification.needsUpgrade?await hash(pw):undefined;
      if(!await users.rotateToken(name,{passHash:existing.passHash,token:existing.token??null},token,expires,upgradedPassHash))return fail(409,'LOGIN_CONFLICT');
      return json({ok:true,token,user:publicUser(existing)});
    }
  }
  const owner=await authenticate(request,env,users);
  if(!owner||owner.username!==path[0])return fail(401,'AUTH_REQUIRED');
  if(path.length===2&&path[1]==='profile'){
    if(method==='GET')return json({profile:owner.profile,samples:owner.samples});
    if(method==='PUT'){
      const profile=sanitizeProfile(body.profile);
      if(!profile)return fail(400,'BAD_PROFILE');
      const saved=await users.mergeProfile(owner.username,profile);
      return saved?json({ok:true,profile:saved}):fail(404,'USER_NOT_FOUND');
    }
  }
  if(path.length===2&&path[1]==='records'){
    if(method==='GET')return json({records:owner.records});
    if(method==='PUT'){
      const records=sanitizeRecords(body.records);
      if(!records)return fail(400,'BAD_RECORDS');
      const count=await users.setRecords(owner.username,records);
      return count!==null?json({ok:true,count}):fail(404,'USER_NOT_FOUND');
    }
  }
  if(path[1]==='samples'){
    if(path.length===2&&method==='POST'){
      const sample={id:'s'+randomBytes(12).toString('hex'),name:String(body.name||'未名档案').slice(0,40),profile:sanitizeProfile(body.profile)??{}};
      const samples=await users.addSample(owner.username,sample);
      return samples?json({ok:true,samples}):fail(404,'USER_NOT_FOUND');
    }
    if(path.length===3&&method==='DELETE'){
      const samples=await users.removeSample(owner.username,path[2]);
      return samples?json({ok:true,samples}):fail(404,'USER_NOT_FOUND');
    }
  }
  return fail(404,'API_NOT_FOUND');
}
