import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const db=new PGlite(),admin='11111111-1111-4111-8111-111111111111',outsider='22222222-2222-4222-8222-222222222222';
const version='a'.repeat(64),nextVersion='b'.repeat(64);
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create schema auth;create schema storage;create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema public,auth,storage to anon,authenticated;
grant execute on function auth.uid() to anon,authenticated;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to anon,authenticated;`);
await db.exec(await readFile(new URL('../supabase/schema.sql',import.meta.url),'utf8'));
const migration=await readFile(new URL('../supabase/migrations/20261209202805_harden_publication_transport.sql',import.meta.url),'utf8');
await db.exec(migration);
await db.exec(`insert into auth.users values('${admin}'),('${outsider}');insert into private.portfolio_admins values('${admin}');`);
async function as(role,id,fn){await db.exec(`set role ${role};select set_config('request.jwt.claim.sub','${id||''}',false);`);try{return await fn();}finally{await db.exec('reset role');}}
const control=async(action,version=null,id=null)=>(await db.query('select public.portfolio_publication_control($1,$2,$3) as value',[action,version,id])).rows[0].value;

test('anonymous and non-admin users cannot inspect, reserve or alter publication metadata',async()=>{
 for(const [role,id] of [['anon',null],['authenticated',outsider]])await as(role,id,async()=>{
  await assert.rejects(()=>control('status'));await assert.rejects(()=>control('claim',version));
  await assert.rejects(db.query('select * from private.portfolio_publication_requests'));
  await assert.rejects(db.query('select private.portfolio_publication_control($1,$2,$3)',['claim',version,null]));
 });
 await as('authenticated',admin,async()=>{await assert.rejects(db.query('select * from private.portfolio_publication_requests'));});
});
test('status checks never reserve a build; duplicate requests are coalesced and stale completions cannot overwrite newer work',async()=>{
 await as('authenticated',admin,async()=>{
  assert.equal((await control('status')).state,'ready');
  const first=await control('claim',version);assert.equal(first.claimed,true);
  assert.deepEqual(await control('claim',version),{claimed:false,state:'requesting'});
  const next=await control('claim',nextVersion);assert.equal(next.claimed,true);assert.notEqual(first.request_id,next.request_id);
  assert.deepEqual(await control('complete',version,first.request_id),{updated:false});
  assert.deepEqual(await control('complete',nextVersion,next.request_id),{updated:true});
  assert.equal((await control('status')).state,'requested');
  assert.deepEqual(await control('claim',nextVersion),{claimed:false,state:'requested'});
  for(const invalid of [null,'bad','a'.repeat(65)])await assert.rejects(()=>control('claim',invalid));
  await assert.rejects(()=>control('arbitrary',version));
 });
 assert.equal((await db.query('select requests_today from private.portfolio_publication_requests')).rows[0].requests_today,2);
});
test('failed requests can be retried, rollback restores reservations, and budget expiry never resets early',async()=>{
 await db.exec("update private.portfolio_publication_requests set requested_at=now()-interval '10 minutes'");
 await as('authenticated',admin,async()=>{
  assert.equal((await control('status')).state,'unconfirmed');
  const lease=await control('claim',version);await control('fail',version,lease.request_id);
  assert.equal((await control('status')).state,'failed');
  const retry=await control('claim',version);assert.equal(retry.claimed,true);
  await db.exec('begin');await control('claim',nextVersion);await db.exec('rollback');
  assert.equal((await control('status')).source_version,version);
 });
 await db.exec("update private.portfolio_publication_requests set requests_today=240,requested_at=now()-interval '10 minutes'");
 await as('authenticated',admin,async()=>assert.deepEqual(await control('claim',nextVersion),{claimed:false,state:'rate_limited'}));
 await db.exec('update private.portfolio_publication_requests set budget_day=budget_day-1');
 await as('authenticated',admin,async()=>assert.equal((await control('claim',nextVersion)).claimed,true));
 assert.equal((await db.query('select requests_today from private.portfolio_publication_requests')).rows[0].requests_today,1);
});
test('the read-only security audit verifies publication grants, RLS and privileged code without credentials or accounts',async()=>{
 const audit=await readFile(new URL('../supabase/security-check.sql',import.meta.url),'utf8');
 const results=await db.exec(audit),report=results.find(r=>r.fields?.some(f=>f.name==='verificacao')).rows;
 assert.ok(report.every(r=>['OK','INFO'].includes(r.resultado)),JSON.stringify(report));
 assert.equal(report.filter(r=>r.verificacao==='funcao'&&/publication_control/.test(r.objeto)).length,2);
 for(const hidden of [admin,outsider,'github_pat_'])assert.ok(!JSON.stringify(report).includes(hidden));
});
