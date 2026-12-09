const ORIGINS = new Set(['https://camylle-teske.com.br','https://www.camylle-teske.com.br','https://rafadorn.github.io']);
const ENDPOINT = 'https://api.github.com/repos/rafadorn/camylle-teske/actions/workflows/pages.yml/dispatches';

function publicKey(key) {
  if(/^sb_publishable_[A-Za-z0-9_-]+$/.test(key))return true;
  try{return key.split('.').length===3 && JSON.parse(atob(key.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).role==='anon';}
  catch{return false;}
}

async function payload(request) {
  if (!request.body || Number(request.headers.get('content-length')) > 512) throw new Error('payload');
  const reader=request.body.getReader(),chunks=[];let size=0;
  try { while(true) { const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>512){await reader.cancel();throw new Error('payload');}chunks.push(value); }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}

export function createHandler({projectURL,githubToken,fetcher=fetch,onDiagnostic=()=>{}}) {
  const configured=/^github_pat_[A-Za-z0-9_]{20,250}$/.test(githubToken);
  return async request=>{
    const origin=request.headers.get('origin');
    if(!ORIGINS.has(origin))return new Response(null,{status:403});
    const headers={'Access-Control-Allow-Origin':origin,Vary:'Origin','Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
    const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers});
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info'}});
    if(request.method!=='POST')return reply(405,{error:'method'});
    if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return reply(415,{error:'payload'});
    const authorization=request.headers.get('authorization')||'',key=request.headers.get('apikey')||'';
    if(!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>8192||key.length>2048||!publicKey(key))return reply(401,{error:'session'});
    let body;try{body=await payload(request);}catch{return reply(400,{error:'payload'});}
    if(!body||Array.isArray(body)||!['status','publish'].includes(body.mode)||Object.keys(body).sort().join(',')!==(body.mode==='status'?'mode':'mode,source_version')||
      (body.mode==='publish'&&!/^[a-f0-9]{64}$/.test(body.source_version||'')))return reply(400,{error:'payload'});
    const auth={apikey:key,Authorization:authorization,'Content-Type':'application/json'};
    const rpc=async(action,version=null,id=null)=>{
      const response=await fetcher(projectURL+'/rest/v1/rpc/portfolio_publication_control',{method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),headers:auth,body:JSON.stringify({p_action:action,p_version:version,p_request_id:id})});
      if(!response.ok)throw new Error('control');return response.json();
    };
    try {
      // Server verification and the database allowlist are both required. Never
      // authorize from the browser's session object or user-editable metadata.
      const user=await fetcher(projectURL+'/auth/v1/user',{redirect:'error',signal:AbortSignal.timeout(4000),headers:auth});
      if(!user.ok)return reply(user.status===401||user.status===403?401:503,{error:'session'});
      if(typeof (await user.json())?.id!=='string')return reply(401,{error:'session'});
      const allowed=await fetcher(projectURL+'/rest/v1/rpc/portfolio_access',{method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),headers:auth,body:'{}'});
      if(!allowed.ok)return reply(503,{error:'access_check'});
      if(await allowed.json()!==true)return reply(403,{error:'access'});
      if(!configured){
        if(body.mode==='publish')onDiagnostic({stage:'configuration',reason:'missing_or_invalid_token'});
        return reply(body.mode==='status'?200:503,{configured:false,state:'setup_required',requested:false});
      }
      if(body.mode==='status')return reply(200,{configured:true,...await rpc('status')});
      const claim=await rpc('claim',body.source_version);
      if(!claim.claimed)return reply(claim.state==='rate_limited'?429:202,{configured:true,state:claim.state,requested:claim.state==='requested'||claim.state==='requesting'});
      let accepted=false;
      try {
        // The user cannot choose the destination, branch or workflow. No user
        // token or portfolio field is forwarded to GitHub, and no redirects follow.
        const result=await fetcher(ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+githubToken,Accept:'application/vnd.github+json','Content-Type':'application/json','User-Agent':'camy-portfolio-publication','X-GitHub-Api-Version':'2022-11-28'},body:'{"ref":"main"}'});
        accepted=result.ok;
        if(!accepted)onDiagnostic({stage:'github',http_status:result.status});
      }catch{onDiagnostic({stage:'github',reason:'network_failure'});}
      try{await rpc(accepted?'complete':'fail',body.source_version,claim.request_id);}catch{ /* A short lease allows a safe retry if confirmation fails. */ }
      return reply(accepted?202:502,{configured:true,state:accepted?'requested':'failed',requested:accepted});
    }catch{return reply(503,{error:'unavailable',requested:false});}
  };
}
