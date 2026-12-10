import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateDocuments, validatePDF, MAX_PDF_SIZE, documentsForSave, downloadName, hasPDFSignature } from '../src/documents.js';
import { validateImageInput, validateImage, recordForSave } from '../src/project.js';
import { publicationVersion, publishedRecords, makeSnapshot, validateSnapshot } from '../src/publication.js';
import { detail } from '../src/render.js';
import { resumableUpload } from '../src/resumable-upload.js';
import { pdfFixture } from './pdf-fixture.mjs';
import { securityMeta } from '../scripts/security-policy.mjs';
const projects=JSON.parse(await readFile(new URL('../src/initial-projects.json',import.meta.url),'utf8'));
const document={path:'project/book.pdf',name:'Livro.pdf',size:pdfFixture().length};

test('only the admin allows local PDF WebAssembly decoders while JavaScript eval, remote workers and embeds stay blocked',()=>{
  const publicPolicy=securityMeta('https://fixture.supabase.co');
  const adminPolicy=securityMeta('https://fixture.supabase.co',{wasm:true});
  assert.equal(publicPolicy.includes('wasm-unsafe-eval'),false);assert.ok(adminPolicy.includes("script-src 'self' 'wasm-unsafe-eval'"));
  for(const policy of [publicPolicy,adminPolicy]) {
    assert.equal(policy.includes("'unsafe-eval'"),false);assert.equal(policy.includes("'unsafe-inline'"),false);
    assert.ok(policy.includes("worker-src 'self'")&&policy.includes("object-src 'none'")&&policy.includes("frame-src 'none'"));
    assert.ok(policy.includes('https://fixture.storage.supabase.co'));
  }
});

test('larger source images and PDFs have independent bounded formats, with an unchanged image storage limit',()=>{
  assert.doesNotThrow(()=>validateImageInput({type:'image/png',size:50*1024*1024}));
  assert.throws(()=>validateImageInput({type:'image/png',size:50*1024*1024+1}));
  assert.throws(()=>validateImageInput({type:'image/svg+xml',size:10}));
  assert.throws(()=>validateImage({type:'image/png',size:9*1024*1024}));
  assert.doesNotThrow(()=>validatePDF({name:'book.PDF',type:'',size:MAX_PDF_SIZE}));
  for(const file of [{name:'book.pdf',type:'application/pdf',size:MAX_PDF_SIZE+1},{name:'book.html',type:'application/pdf',size:50},{name:'book.pdf',type:'text/html',size:50}])assert.throws(()=>validatePDF(file));
  assert.equal(hasPDFSignature(pdfFixture()),true);assert.equal(hasPDFSignature(new TextEncoder().encode('<html>not PDF</html>')),false);
  for(const docs of [null,Array(6).fill(document),[document,document],[{...document,path:'project/../secret.pdf'}],[{...document,path:'https://evil.test/x.pdf'}],[{...document,size:MAX_PDF_SIZE+1}],[{...document,size:9.5}],[{...document,name:' '}], [{...document,path:'project/x.html'}]])assert.throws(()=>validateDocuments(docs));
});

test('attachments preserve old publication fingerprints and export only public fields to local download links',async()=>{
  assert.equal(await publicationVersion(projects),await publicationVersion(projects.map(project=>({...project,documents:[]}))));
  const project={...projects[0],documents:[{...document,file:'PRIVATE_FILE',url:'SIGNED_URL',account:'PRIVATE_ACCOUNT'}]};
  assert.deepEqual(documentsForSave(project),[document]);
  assert.deepEqual(recordForSave(project).documents,[document]);
  assert.deepEqual(publishedRecords([project])[0].documents,[document]);
  const paths=new Map(project.media.map(media=>[media.path,'published/media/'+'a'.repeat(64)+'.jpg']));
  paths.set(document.path,'published/documents/'+'b'.repeat(64)+'.pdf');
  const snapshot=await makeSnapshot([project],paths);
  assert.equal(snapshot.projects[0].documents[0].path,project.slug+'/document-0.pdf');
  const json=JSON.stringify(snapshot);for(const word of ['PRIVATE_FILE','SIGNED_URL','PRIVATE_ACCOUNT','project/book.pdf'])assert.equal(json.includes(word),false);
  const html=detail({...snapshot.projects[0],documents:[{...snapshot.projects[0].documents[0],name:'</a><script>evil()</script>.pdf'}]});
  assert.ok(html.includes('download=')&&html.includes('Baixar PDF'));assert.ok(!html.includes('<script>evil'));assert.ok(!html.includes('<iframe'));
  assert.equal(downloadName('../Unsafe:"? name.pdf'),'.._Unsafe___ name.pdf');
  for(const change of [doc=>{doc.local='https://evil.test/a.pdf';},doc=>{doc.path='../bad.pdf';},doc=>{doc.token='secret';}]) {
    const bad=structuredClone(snapshot);change(bad.projects[0].documents[0]);assert.throws(()=>validateSnapshot(bad));
  }
});

test('resumable upload refreshes auth for every request, uses fixed chunks and never persists file fingerprints',async()=>{
  let options,instance,calls=0;
  class Upload {constructor(file,value){options=value;instance=this;}start(){}abort(){return Promise.resolve();}}
  const pending=resumableUpload({projectURL:'https://fixture.supabase.co',key:'public',bucket:'portfolio-documents',path:'project/book.pdf',file:new File([pdfFixture()],'book.pdf',{type:'application/pdf'}),getToken:async()=>`token-${++calls}`,UploadClass:Upload});
  const headers=[];const request={getURL:()=>options.endpoint,setHeader:(name,value)=>headers.push([name,value])};
  await options.onBeforeRequest(request);await options.onBeforeRequest(request);
  assert.deepEqual(headers,[['Authorization','Bearer token-1'],['Authorization','Bearer token-2']]);
  assert.equal(options.endpoint,'https://fixture.storage.supabase.co/storage/v1/upload/resumable');assert.equal(options.chunkSize,6*1024*1024);assert.equal(options.storeFingerprintForResuming,false);
  assert.equal(options.metadata.bucketName,'portfolio-documents');
  await assert.rejects(()=>options.onBeforeRequest({...request,getURL:()=> 'https://evil.test/upload'}));assert.equal(calls,2,'no token requested for a foreign host');
  assert.equal(options.onShouldRetry({originalResponse:{getStatus:()=>403}},0,options),false);
  instance.url=options.endpoint+'/id';options.onSuccess();assert.equal(await pending,'project/book.pdf');
});

test('resumable upload preserves an interrupted URL for retry and aborts when the workspace closes',async()=>{
  let options,aborts=0;
  class Upload {constructor(file,value){options=value;this.url=value.endpoint+'/id';}start(){}abort(){aborts++;return Promise.resolve();}}
  const args={projectURL:'https://fixture.supabase.co',key:'public',bucket:'portfolio-documents',path:'project/book.pdf',file:new File([pdfFixture()],'book.pdf',{type:'application/pdf'}),getToken:async()=>'token',UploadClass:Upload};
  const failed=resumableUpload(args);options.onError({originalResponse:{getStatus:()=>503}});
  await assert.rejects(failed,error=>error.uploadURL==='https://fixture.storage.supabase.co/storage/v1/upload/resumable/id');
  const controller=new AbortController(),pending=resumableUpload({...args,signal:controller.signal});controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(aborts,1);
  await assert.rejects(()=>resumableUpload({...args,resumeURL:'https://evil.test/id'}));
});
