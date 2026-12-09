import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../supabase/functions/publish-portfolio/handler.mjs';
const projectURL='https://fixture.supabase.co',githubToken='github_pat_TEST_ONLY_NOT_A_REAL_CREDENTIAL_123456789';
const version='a'.repeat(64);
function fixture({configured=true,admin=true,userStatus=200,githubStatus=204,claim={claimed:true,request_id:'11111111-1111-4111-8111-111111111111',state:'requesting'}}={}){
 const calls=[],diagnostics=[];
 const fetcher=async(address,options={})=>{
  const url=new URL(address);calls.push({url,options});
  assert.equal(options.redirect,'error');
  if(url.origin===projectURL){
   assert.equal(options.headers.Authorization,'Bearer user.payload.signature');
   assert.ok(!JSON.stringify(options).includes(githubToken),'GitHub credential never enters database/auth requests');
   if(url.pathname==='/auth/v1/user')return Response.json({id:'verified-user',user_metadata:{is_admin:true}},{status:userStatus});
   if(url.pathname.endsWith('/portfolio_access'))return Response.json(admin);
   const body=JSON.parse(options.body);
   if(body.p_action==='status')return Response.json({state:'ready',source_version:null});
   if(body.p_action==='claim'){assert.equal(body.p_version,version);return Response.json(claim);}
   assert.ok(['complete','fail'].includes(body.p_action));return Response.json({updated:true});
  }
  assert.equal(url.href,'https://api.github.com/repos/rafadorn/camylle-teske/actions/workflows/pages.yml/dispatches');
  assert.equal(options.headers.Authorization,'Bearer '+githubToken);
  assert.ok(!JSON.stringify(options).includes('user.payload.signature'));
  assert.deepEqual(JSON.parse(options.body),{ref:'main'});
  return new Response(githubStatus===204?null:'PRIVATE_GITHUB_ERROR_'+githubToken,{status:githubStatus});
 };
 return {calls,diagnostics,handler:createHandler({projectURL,githubToken:configured?githubToken:'',fetcher,onDiagnostic:event=>diagnostics.push(event)})};
}
function request(body={mode:'publish',source_version:version},extra={}){
 return new Request('https://fixture.supabase.co/functions/v1/publish-portfolio',{method:'POST',headers:{origin:'https://camylle-teske.com.br',authorization:'Bearer user.payload.signature',apikey:'sb_publishable_fixture','content-type':'application/json',...extra},body:JSON.stringify(body)});
}
test('publisher verifies the live session and database allowlist before sending a fixed request',async()=>{
 const f=fixture();const response=await f.handler(request());assert.equal(response.status,202);
 assert.deepEqual(await response.json(),{configured:true,state:'requested',requested:true});
 assert.deepEqual(f.calls.map(c=>c.url.pathname),['/auth/v1/user','/rest/v1/rpc/portfolio_access','/rest/v1/rpc/portfolio_publication_control','/repos/rafadorn/camylle-teske/actions/workflows/pages.yml/dispatches','/rest/v1/rpc/portfolio_publication_control']);
 assert.equal(JSON.parse(f.calls.at(-1).options.body).p_action,'complete');
});
test('publisher fails closed for unauthenticated and non-admin callers, ignoring user metadata',async()=>{
 for(const config of [{userStatus:401},{admin:false}]){
  const f=fixture(config),r=await f.handler(request());assert.equal(r.status,config.admin===false?403:401);
  assert.ok(!f.calls.some(c=>c.url.hostname==='api.github.com'||c.url.pathname.endsWith('portfolio_publication_control')));
 }
 const f=fixture();assert.equal((await f.handler(request(undefined,{authorization:''}))).status,401);assert.equal(f.calls.length,0);
 assert.equal((await f.handler(request(undefined,{apikey:'sb_secret_never_accept'}))).status,401);
 const privilegedKey='header.'+Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')+'.signature';
 assert.equal((await f.handler(request(undefined,{apikey:privilegedKey}))).status,401);assert.equal(f.calls.length,0);
});
test('status and missing configuration never create builds or consume publication slots',async()=>{
 for(const configured of [false,true]){
  const f=fixture({configured});const r=await f.handler(request({mode:'status'}));assert.equal(r.status,200);
  assert.equal((await r.json()).configured,configured);
  assert.ok(!f.calls.some(c=>c.url.hostname==='api.github.com'||c.options.body?.includes('"claim"')));
 }
 const f=fixture({configured:false});assert.equal((await f.handler(request())).status,503);
 assert.ok(!f.calls.some(c=>c.url.hostname==='api.github.com'));
});
test('invalid origin, arbitrary destinations and oversized payloads are rejected before any backend calls',async()=>{
 const f=fixture();
 assert.equal((await f.handler(request(undefined,{origin:'https://evil.test'}))).status,403);
 for(const body of [{mode:'publish',source_version:version,ref:'evil'},{mode:'publish',source_version:'bad'},{mode:'status',token:'x'},{mode:'publish',source_version:'a'.repeat(600)}])assert.equal((await f.handler(request(body))).status,400);
 assert.equal(f.calls.length,0);
});
test('duplicate requests and daily limits never call GitHub; errors never expose credentials or response bodies',async()=>{
 for(const state of ['requested','requesting','rate_limited']){
  const f=fixture({claim:{claimed:false,state}});const r=await f.handler(request());assert.equal(r.status,state==='rate_limited'?429:202);
  assert.ok(!f.calls.some(c=>c.url.hostname==='api.github.com'));
 }
 const f=fixture({githubStatus:403}),r=await f.handler(request());assert.equal(r.status,502);
 const output=await r.text();for(const forbidden of [githubToken,'PRIVATE_GITHUB_ERROR','user.payload.signature'])assert.ok(!output.includes(forbidden));
 assert.equal(JSON.parse(f.calls.at(-1).options.body).p_action,'fail');
 assert.deepEqual(f.diagnostics,[{stage:'github',http_status:403}]);
});
