type AuthConfig = { access?: string; sessionSecret?: string };
const SESSION_TTL_MS=7*24*60*60*1000;
const failedLogins=new Map<string,{count:number;resetAt:number}>();
const enc=new TextEncoder();

function b64url(bytes:Uint8Array){let s='';for(const b of bytes)s+=String.fromCharCode(b);return btoa(s).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')}
function fromB64url(s:string){s=s.replaceAll('-','+').replaceAll('_','/');while(s.length%4)s+='=';const bin=atob(s);return Uint8Array.from(bin,c=>c.charCodeAt(0))}
async function sessionKey(config: AuthConfig){
  const access=config.access?.trim();
  if(!access)return null;
  const secret=(config.sessionSecret?.trim()||access);
  return crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
async function makeSession(config: AuthConfig){
  const key=await sessionKey(config);if(!key)return null;
  const payload=`${Date.now()}.${crypto.randomUUID()}`;
  const sig=new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(payload)));
  return `${b64url(enc.encode(payload))}.${b64url(sig)}`;
}
async function validSession(req:Request, config: AuthConfig){
  const key=await sessionKey(config);if(!key)return false;
  const m=(req.headers.get('Cookie')||'').match(/(?:^|;\\s*)sf_session=([^;]+)/);
  if(!m)return false;
  try{
    const [p,s]=m[1].split('.');
    if(!p||!s)return false;
    const payload=new TextDecoder().decode(fromB64url(p));
    const ts=Number(payload.split('.')[0]);
    if(!Number.isFinite(ts)||Date.now()-ts<0||Date.now()-ts>SESSION_TTL_MS)return false;
    return await crypto.subtle.verify('HMAC',key,fromB64url(s),enc.encode(payload));
  }catch{return false}
}
function clientKey(req:Request){
  return (req.headers.get('x-forwarded-for')||req.headers.get('cf-connecting-ip')||'unknown').split(',')[0].trim().slice(0,80)||'unknown';
}
function loginPage(message=''){
  const safe=message.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return new Response(`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#111827"><title>Stock Flow · Private</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f4f6;color:#111827;font:16px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.box{width:min(92vw,380px);background:#fff;border:1px solid #e5e7eb;border-radius:20px;padding:26px;box-shadow:0 12px 40px #0001}h1{margin:0 0 6px;font-size:24px}p{margin:0 0 22px;color:#6b7280;font-size:13px}label{font-size:11px;font-weight:800;color:#6b7280}input{width:100%;height:48px;margin:6px 0 12px;border:1px solid #d1d5db;border-radius:10px;padding:10px 12px;font-size:20px;letter-spacing:.18em;text-align:center}button{width:100%;height:46px;border:0;border-radius:10px;background:#111827;color:#fff;font-weight:800;font-size:14px}.err{margin:0 0 12px;padding:9px;border-radius:9px;background:#fef2f2;color:#b91c1c;font-size:12px;text-align:center}</style></head><body><form class="box" method="post" action="/auth/login"><h1>🔒 Stock Flow Scanner</h1><p>Aplikasi ini private. Masukkan security code untuk melanjutkan.</p>${safe?`<div class="err">${safe}</div>`:''}<label>SECURITY CODE</label><input name="code" type="password" inputmode="numeric" autocomplete="current-password" maxlength="64" autofocus required><button type="submit">Buka Scanner</button></form></body></html>`,{status:message?401:200,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
async function authGuard(req:Request, config: AuthConfig){
  const configured=!!config.access?.trim();
  if(!configured)return new Response('Private access is not configured. Set APP_ACCESS_CODE.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
  if(await validSession(req, config))return null;
  return loginPage();
}

export async function requireAccess(req: Request, config: AuthConfig) {
  const u = new URL(req.url);
  if(u.pathname==='/auth/login'&&req.method==='POST'){
    const code=(await req.formData()).get('code');
    const expected=config.access?.trim()||'';
    if(!expected)return new Response('Private access is not configured. Set APP_ACCESS_CODE.',{status:503});
    const key=clientKey(req),now=Date.now(),rec=failedLogins.get(key);
    if(rec&&now<rec.resetAt&&rec.count>=5)return loginPage('Terlalu banyak percobaan. Coba lagi beberapa menit.');
    if(String(code||'')!==expected){
      const next=rec&&now<rec.resetAt?{count:rec.count+1,resetAt:rec.resetAt}:{count:1,resetAt:now+10*60*1000};
      failedLogins.set(key,next);
      return loginPage('Security code salah.');
    }
    failedLogins.delete(key);
    const token=await makeSession(config);
    if(!token)return new Response('Session configuration error',{status:503});
    return new Response(null,{status:303,headers:{Location:'/', 'Set-Cookie':`sf_session=${token}; Max-Age=${Math.floor(SESSION_TTL_MS/1000)}; Path=/; HttpOnly; Secure; SameSite=Lax`,'Cache-Control':'no-store'}});
  }
  if(u.pathname==='/auth/logout'){
    return new Response(null,{status:303,headers:{Location:'/', 'Set-Cookie':'sf_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax','Cache-Control':'no-store'}});
  }
  return await authGuard(req, config);
}
