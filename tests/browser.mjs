// Contrato HTTP de teste. Nunca é incluído no site publicado.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, rm, cp, readdir } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { brazilDay } from '../src/analytics-path.js';
import { fixtureSnapshot, writeFixture } from './publication-fixture.mjs';
import { snapshotStatus } from '../src/publication.js';
import { fixtureDocuments } from './publication-fixture.mjs';
import { pdfFixture } from './pdf-fixture.mjs';
import { createHash } from 'node:crypto';
import { storageOrigin } from '../src/upload-config.js';

const origin = 'http://127.0.0.1:4179';
const api = 'https://camylle-test.supabase.co';
const base = process.env.TEST_BASE_PATH || '/';
const seed = JSON.parse(await readFile(new URL('../src/initial-projects.json', import.meta.url), 'utf8'));
seed.forEach(project => { project.updated_at = '2026-11-10T12:00:00.000Z'; project.card_layout = 'auto'; });
let fixtureVersion = 1;
const nextVersion = () => new Date(Date.UTC(2026,10,10,12,0,0,fixtureVersion++)).toISOString();
let projects = structuredClone(seed);
const upload = await readFile(new URL('../public/images/vestis.png', import.meta.url));
const requests = [];
const analyticsEvents = [];
const fixtureDirectory = await mkdtemp(join(tmpdir(), 'camylle-browser-'));
const fixtureBuild = join(fixtureDirectory, 'dist');
const fixturePublic = join(fixtureDirectory, 'public');
await cp(new URL('../public/', import.meta.url), fixturePublic, { recursive: true });
await rm(join(fixturePublic,'published'),{recursive:true,force:true});
await writeFixture(fixturePublic);
let publication = await fixtureSnapshot(projects);
const publishFixture = async () => {
  publication = await fixtureSnapshot(projects);
  await mkdir(join(fixtureBuild,'published/documents'),{recursive:true});
  for(const project of projects.filter(project=>project.status==='published'))for(const document of project.documents||[]) {
    const bytes=fixtureDocuments.get(document.path);
    await writeFile(join(fixtureBuild,'published/documents',createHash('sha256').update(bytes).digest('hex')+'.pdf'),bytes);
  }
};
const publicRoutes = async context => {
  await context.route(origin + base + 'published/portfolio.json', route => route.fulfill({ contentType:'application/json',body:JSON.stringify(publication) }));
  await context.route(origin + base + 'published/status.json**', route => route.fulfill({ contentType:'application/json',body:JSON.stringify(snapshotStatus(publication)) }));
  // Simulate an HTML deployment for newly published fixture projects.
  await context.route(origin+base+'projetos/*/', async route => {
    const slug=new URL(route.request().url()).pathname.split('/').filter(Boolean).at(-1);
    const html=(await readFile(join(fixtureBuild,'projeto/index.html'),'utf8')).replace('data-slug=""',`data-slug="${slug}"`);
    return route.fulfill({contentType:'text/html',body:html});
  });
};
const fixtureEnv = { ...process.env, PORTFOLIO_PUBLIC_DIR: fixturePublic, VITE_SUPABASE_URL: api, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only', VITE_BASE_PATH: base };
// QA uses a separate production bundle; restore the real source configuration.
const generatedPaths = ['index.html','404.html','admin/index.html','projeto/index.html','projetos/index.html','sobre/index.html','contato/index.html','privacidade/index.html',...(await readdir(new URL('../projetos/',import.meta.url),{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>'projetos/'+entry.name+'/index.html')];
const originalPages = await Promise.all(generatedPaths.map(async path => [new URL('../'+path,import.meta.url), await readFile(new URL('../'+path,import.meta.url))]));
const restorePages = () => {
  for (const [path,bytes] of originalPages) writeFileSync(path,bytes);
};
let server, browser;
try {
  for (const args of [['scripts/generate-pages.mjs'], ['node_modules/vite/bin/vite.js', 'build', '--outDir', fixtureBuild, '--emptyOutDir']]) {
    const result = spawnSync('node', args, { env: fixtureEnv, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  }
  restorePages();
  server = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--outDir', fixtureBuild, '--host', '127.0.0.1', '--port', '4179', '--strictPort'], {
  cwd: new URL('..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
  env: fixtureEnv,
});
  let serverOutput = ''; server.stdout.on('data', data => serverOutput += data); server.stderr.on('data', data => serverOutput += data);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  for (let i = 0; i < 80; i++) {
    if(server.exitCode !== null)throw new Error(serverOutput);
    try { const response = await fetch(origin + base); if (response.ok) break; } catch { /* Ainda iniciando. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  let allowAdmin = true, recoverFails = false, passwordUpdateFails = false;
  let publicationDispatch = { configured:false, state:'setup_required' }, publicationRequests = 0, publicationFails = false;
  let passwordUpdates = 0;
  const tusUploads=new Map();let tusChunks=0,tusRetry=true;
  const tokenPart = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const user = { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'camy@example.test', app_metadata: {}, user_metadata: {} };
  const token = `${tokenPart({ alg: 'HS256', typ: 'JWT' })}.${tokenPart({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-only`;
  async function fixture(route) {
    const request = route.request(), url = new URL(request.url());
    requests.push(`${request.method()} ${url.pathname}`);
    const body = request.postData() ? (() => { try { return request.postDataJSON(); } catch { return {}; } })() : {};
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (url.pathname === '/auth/v1/token') {
      if (body.password === 'wrong') return json({ error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' }, 400);
      return json({ access_token: token, refresh_token: 'fixture-refresh-token', expires_in: 3600, token_type: 'bearer', user });
    }
    if (url.pathname === '/auth/v1/user') {
      if (request.method() === 'PUT') {
        passwordUpdates++;
        if (passwordUpdateFails) return json({ msg: 'Falha temporária ao atualizar.', code: 'unexpected_failure' }, 500);
      }
      return json(user);
    }
    if (url.pathname === '/auth/v1/recover') return recoverFails ? json({ msg: 'Falha temporária no envio.', code: 'email_send_failed' }, 400) : json({});
    if (url.pathname === '/auth/v1/logout') return json({});
    if (url.pathname === '/rest/v1/rpc/portfolio_access') return json(allowAdmin);
    if (url.pathname === '/functions/v1/publish-portfolio') {
      if (!allowAdmin) return json({code:'42501'},403);
      if (body.mode === 'status') return json(publicationDispatch);
      assert.deepEqual(Object.keys(body).sort(),['mode','source_version'],'the browser cannot choose the repository, workflow or ref');
      assert.match(body.source_version,/^[a-f0-9]{64}$/);
      if (!publicationDispatch.configured) return json({configured:false,state:'setup_required',requested:false},503);
      if (publicationFails) return json({message:'Unavailable'},503);
      publicationRequests++;
      publicationDispatch = {configured:true,state:'requested'};
      return json({requested:true});
    }
    if (url.pathname === '/rest/v1/rpc/portfolio_analytics') return allowAdmin ? json([{ view_day: brazilDay(), page_path: '/', views: 3 }, { view_day: brazilDay(), page_path: '/sobre/', views: 2 }]) : json({ message: 'permission denied', code: '42501' }, 403);
    if (url.pathname === '/functions/v1/record-portfolio-view') { analyticsEvents.push({ body, headers: request.headers() }); return route.fulfill({ status: 204 }); }
    if (url.pathname === '/rest/v1/rpc/reorder_projects') { projects = body.project_ids.map((id, i) => ({ ...projects.find(p => p.id === id), position: i + 1, updated_at: nextVersion() })); return json(null); }
    if (url.pathname === '/rest/v1/rpc/save_portfolio_layout') {
      if (!allowAdmin) return json({message:'permission denied',code:'42501'},403);
      if (body.project_ids.length !== projects.length || body.project_ids.some((id,index) => projects.find(project => project.id===id)?.updated_at !== body.expected_versions[index])) return json({message:'Portfolio changed',code:'40001'},409);
      projects=body.project_ids.map((id,index) => ({...projects.find(project => project.id===id),position:index+1,card_layout:body.card_layouts[index],updated_at:nextVersion()}));
      return json(null);
    }
    if (url.pathname === '/rest/v1/projects') {
      if (request.method() === 'GET') return json(projects.filter(p => url.searchParams.get('status') !== 'eq.published' || p.status === 'published').sort((a, b) => a.position - b.position));
      if (request.method() === 'POST') {
        const record = { ...body, created_at: '2026-10-08T12:00:00Z', updated_at: nextVersion() };
        const index = projects.findIndex(p => p.id === record.id);
        if (index < 0) projects.push(record); else projects[index] = record;
        return json(record, 201);
      }
      if (request.method() === 'PATCH') {
        const id = url.searchParams.get('id')?.replace('eq.',''), version=url.searchParams.get('updated_at')?.replace('eq.','');
        const index=projects.findIndex(project=>project.id===id && project.updated_at===version);
        if(index<0) return json({message:'Changed since opening',code:'PGRST116'},406);
        projects[index]={...projects[index],...body,updated_at:nextVersion()}; return json(projects[index]);
      }
      if (request.method() === 'DELETE') { projects = projects.filter(p => p.id !== url.searchParams.get('id')?.replace('eq.', '')); return json(null); }
    }
    if (url.pathname === '/storage/v1/object/sign/portfolio') return json(body.paths.map(path => ({ path, signedURL: `/object/sign/portfolio/${path}?token=fixture` })));
    if (url.pathname.startsWith('/storage/v1/object/sign/portfolio/')) {
      const path = decodeURIComponent(url.pathname.replace('/storage/v1/object/sign/portfolio/', ''));
      const initial = seed.flatMap(p => p.media).find(m => m.path === path);
      const bytes = initial ? await readFile(new URL('../public/' + initial.local, import.meta.url)) : upload;
      return route.fulfill({ status: 200, contentType: path.endsWith('.png') ? 'image/png' : 'image/jpeg', body: bytes });
    }
    if (url.pathname.startsWith('/storage/v1/object/portfolio/') && request.method() === 'POST') return json({ Key: url.pathname.replace('/storage/v1/object/', '') });
    if (url.pathname.startsWith('/storage/v1/object/portfolio-documents/') && request.method() === 'POST') {
      const buffer=request.postDataBuffer(),start=buffer.indexOf('%PDF-'),end=buffer.lastIndexOf('%%EOF');
      fixtureDocuments.set(decodeURIComponent(url.pathname.replace('/storage/v1/object/portfolio-documents/','')),buffer.subarray(start,end+6));
      return json({Key:url.pathname.replace('/storage/v1/object/','')});
    }
    if (url.pathname === '/storage/v1/object/portfolio' && request.method() === 'DELETE') return json([]);
    if (url.pathname === '/storage/v1/object/portfolio-documents' && request.method() === 'DELETE') return json([]);
    throw new Error(`Unhandled request: ${request.method()} ${url.pathname}`);
  }
  await context.route(api + '/**', fixture);
  await context.route(storageOrigin(api)+'/**',async route=>{
    const request=route.request(),url=new URL(request.url()),headers=request.headers();
    if(request.method()==='OPTIONS')return route.fulfill({status:200,headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'}});
    assert.equal(headers.authorization,'Bearer '+token);assert.equal(headers.apikey,'sb_publishable_test_only');
    const responseHeaders={'tus-resumable':'1.0.0','access-control-expose-headers':'Location,Upload-Offset,Upload-Length,Tus-Resumable'};
    if(request.method()==='POST') {
      const metadata=Object.fromEntries(headers['upload-metadata'].split(',').map(item=>{const [key,value]=item.trim().split(' ');return [key,Buffer.from(value||'','base64').toString()];}));
      assert.equal(metadata.bucketName,'portfolio-documents');assert.equal(metadata.contentType,'application/pdf');
      const id=String(tusUploads.size+1),bytes=request.postDataBuffer()||Buffer.alloc(0);
      tusUploads.set(id,{metadata,bytes,total:Number(headers['upload-length'])});
      return route.fulfill({status:201,headers:{...responseHeaders,location:storageOrigin(api)+'/storage/v1/upload/resumable/'+id,'upload-offset':String(bytes.length)}});
    }
    const stored=tusUploads.get(url.pathname.split('/').at(-1));assert.ok(stored);
    if(request.method()==='HEAD')return route.fulfill({status:200,headers:{...responseHeaders,'upload-offset':String(stored.bytes.length),'upload-length':String(stored.total)}});
    if(request.method()==='PATCH') {
      tusChunks++;if(tusRetry){tusRetry=false;return route.fulfill({status:500});}
      const bytes=request.postDataBuffer();assert.ok(bytes.length<=6*1024*1024);assert.equal(Number(headers['upload-offset']),stored.bytes.length);
      stored.bytes=Buffer.concat([stored.bytes,bytes]);
      if(stored.bytes.length===stored.total)fixtureDocuments.set(stored.metadata.objectName,stored.bytes);
      return route.fulfill({status:204,headers:{...responseHeaders,'upload-offset':String(stored.bytes.length)}});
    }
    throw new Error('Unexpected TUS method');
  });
  await publicRoutes(context);
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await page.goto(origin + base + 'admin/');
  await page.getByLabel('E-mail', { exact: true }).fill(user.email);
  recoverFails = true;
  await page.getByRole('button', { name: 'Esqueci minha senha', exact: true }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Esqueci minha senha', exact: true }).isDisabled(), false);
  recoverFails = false;
  await page.getByRole('button', { name: 'Esqueci minha senha', exact: true }).click();
  await page.getByText('Se esse e-mail estiver cadastrado, você receberá um link para trocar a senha.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Esqueci minha senha', exact: true }).isDisabled(), false);
  await page.getByLabel('Senha', { exact: true }).fill('wrong');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'E-mail ou senha incorretos.' }).waitFor();
  await page.getByLabel('Senha', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('heading', { name: 'Trabalhos', exact: true }).waitFor();
  assert.equal(await page.locator('.work-row').count(), 6);
  await page.getByText('Estatísticas de acesso', { exact: true }).click();
  await page.getByText('Estatísticas atualizadas.', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('.analytics-totals dd').allTextContents(), ['5', '5', '5']);
  assert.equal(await page.locator('.analytics-report > .analytics-table tbody tr').count(), 2);
  await page.screenshot({ path: 'test-results/analytics-admin.png', fullPage: true });
  await page.getByText('Estatísticas de acesso', { exact: true }).click();
  // Navigation inside the admin respects unsaved work before switching projects or returning home.
  await page.locator('.work-row').first().getByRole('button',{name:'Editar',exact:true}).click();
  assert.equal(await page.getByLabel('Título',{exact:true}).inputValue(),'Odara Tattoo');
  await page.getByRole('button',{name:'Montar layout das imagens',exact:true}).click();
  await page.getByLabel('Dispositivo da prévia das imagens',{exact:true}).selectOption('phone');
  await page.getByRole('button',{name:'Voltar aos dados do trabalho',exact:true}).click();

  await page.getByRole('button',{name:'Próximo trabalho →',exact:true}).click();
  assert.equal(await page.getByLabel('Título',{exact:true}).inputValue(),'Leão Ice Bubble Tea');
  await page.getByLabel('Título',{exact:true}).fill('Texto ainda não salvo');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'← Trabalho anterior',exact:true}).click();
  assert.equal(await page.getByLabel('Título',{exact:true}).inputValue(),'Texto ainda não salvo');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('link',{name:'Início do painel',exact:true}).click();
  assert.equal(await page.getByLabel('Título',{exact:true}).inputValue(),'Texto ainda não salvo');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('link',{name:'Início do painel',exact:true}).click();
  await page.getByRole('heading',{name:'Trabalhos',exact:true}).waitFor();
  assert.equal(projects.find(project=>project.slug==='leao-ice-bubble-tea').title,'Leão Ice Bubble Tea');
  // Compose the public grid without writing until Save, using drag and accessible controls.
  await page.getByRole('button', { name: 'Montar layout da grade', exact: true }).click();
  assert.equal(await page.getByRole('heading',{name:'Montar a grade de capas',exact:true}).count(),1,errors.join('\n'));
  await page.getByLabel('Tamanho da capa de Odara Tattoo', { exact: true }).selectOption('wide');
  assert.equal(projects[0].card_layout, 'auto', 'preview does not publish on change');
  assert.equal(await page.locator('.layout-preview .manual-grid').count(), 1);
  const wideCover = await page.locator('.layout-preview .card-size-wide .project-image').boundingBox();
  const smallCover = await page.locator('.layout-preview .card-size-auto .project-image').first().boundingBox();
  assert.ok(wideCover.width > smallCover.width * 1.8, 'wide cover uses its full grid area');
  await page.locator('.layout-preview .project').nth(0).dragTo(page.locator('.layout-preview .project').nth(1));
  assert.equal(await page.locator('.layout-control h3').first().textContent(), 'Leão Ice Bubble Tea');
  await page.screenshot({ path: 'test-results/layout-grid-editor.png', fullPage: true });
  await page.getByLabel('Ver prévia em', { exact: true }).selectOption('phone');
  assert.ok((await page.locator('.layout-preview').boundingBox()).width <= 390);
  await page.getByRole('button', { name: 'Salvar layout da grade', exact: true }).click();
  await page.getByText('Layout da grade salvo. Aguarde a atualização da versão pública.').waitFor();
  await publishFixture();
  assert.equal(projects[0].slug,'leao-ice-bubble-tea');
  assert.equal(projects.find(project=>project.slug==='odara-tattoo').card_layout,'wide');
  const layoutVisitor=await context.newPage();
  await layoutVisitor.goto(origin+base+'projetos/');
  await layoutVisitor.locator('.manual-grid .project').first().waitFor();
  assert.equal(await layoutVisitor.locator('.manual-grid .card-size-wide').count(),1);
  await layoutVisitor.close();
  await page.getByRole('button', { name: 'Montar layout da grade', exact: true }).click();
  await page.getByRole('button', { name: 'Mover Odara Tattoo para antes', exact: true }).click();
  await page.getByRole('button', { name: 'Usar tamanhos automáticos', exact: true }).click();
  await page.getByRole('button', { name: 'Salvar layout da grade', exact: true }).click();
  await page.getByText('Layout da grade salvo. Aguarde a atualização da versão pública.').waitFor();
  await publishFixture();
  assert.equal(projects[0].slug,'odara-tattoo');
  assert.ok(projects.every(project=>project.card_layout==='auto'));
  // Another tab changing a project makes a stale layout fail without overwriting it.
  await page.getByRole('button', { name: 'Montar layout da grade', exact: true }).click();
  await page.getByLabel('Tamanho da capa de Odara Tattoo', { exact: true }).selectOption('tall');
  projects[0].updated_at=nextVersion();
  await page.getByRole('button', { name: 'Salvar layout da grade', exact: true }).click();
  await page.getByRole('alert').filter({hasText:'alterado em outra aba'}).waitFor();
  assert.equal(projects[0].card_layout,'auto');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button', { name: 'Voltar aos trabalhos', exact: true }).click();
  await page.reload();
  await page.getByRole('heading', { name:'Trabalhos', exact:true }).waitFor();
  await page.getByRole('button', { name: 'Subir Leão Ice Bubble Tea', exact: true }).click();
  await page.getByText('Ordem salva. Aguarde a atualização da versão pública.').waitFor();
  await publishFixture();
  assert.equal(await page.locator('.row-info h2').first().textContent(), 'Leão Ice Bubble Tea');
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await page.screenshot({ path: 'test-results/admin-desktop.png', fullPage: true });
  // Import a real PDF in both forms and upload a larger source image. These
  // temporary fixture works never reach the real portfolio or database.
  await page.getByRole('button',{name:'Novo trabalho',exact:true}).click();
  await page.getByLabel('Título',{exact:true}).fill('Teste de PDF');
  await page.getByLabel('Categoria',{exact:true}).fill('Editorial');
  await page.getByLabel('Sobre o trabalho',{exact:true}).fill('Importação e download de PDF.');
  await page.locator('#upload').setInputFiles({name:'imagem-grande.png',mimeType:'image/png',buffer:Buffer.concat([upload,Buffer.alloc(9*1024*1024)])});
  await page.getByText('Imagens adicionadas. Salve o trabalho para enviar.',{exact:true}).waitFor();
  assert.equal(await page.getByText('1 / 40',{exact:true}).count(),1);
  await page.locator('#pdf-upload').setInputFiles({name:'invalido.pdf',mimeType:'application/pdf',buffer:Buffer.from('<html>not a PDF</html>')});
  await page.getByRole('alert').filter({hasText:'Esse arquivo não é um PDF válido.'}).waitFor();
  assert.equal(await page.locator('.document-item').count(),0);
  const pdf=pdfFixture({padding:7*1024*1024});
  await page.locator('#pdf-upload').setInputFiles({name:'livro-completo.pdf',mimeType:'application/pdf',buffer:pdf});
  await page.getByText('PDF preparado. Salve o trabalho para enviar.',{exact:true}).waitFor({timeout:60000});
  assert.equal(await page.getByText('3 / 40',{exact:true}).count(),1);assert.equal(await page.locator('.document-item').count(),1);
  const pdfImage=page.locator('#media-list img[alt^="Página 1"]').first();
  await pdfImage.evaluate(image=>image.decode());
  assert.ok((await pdfImage.evaluate(image=>image.naturalWidth))>=3000,'real PDF pages are rendered as gallery images');
  await page.evaluate(()=>{
    const original=File.prototype.arrayBuffer;window.restoreFileReader=()=>{File.prototype.arrayBuffer=original;};
    File.prototype.arrayBuffer=async function(){if(this.name==='cancelar.pdf')await new Promise(resolve=>setTimeout(resolve,500));return original.call(this);};
  });
  await page.locator('#pdf-upload').setInputFiles({name:'cancelar.pdf',mimeType:'application/pdf',buffer:pdfFixture()});
  await page.getByRole('button',{name:'Cancelar preparação',exact:true}).click();
  await page.getByText('Preparação cancelada. Nenhum arquivo deste envio foi adicionado.',{exact:true}).waitFor();
  await page.evaluate(()=>{window.restoreFileReader();delete window.restoreFileReader;});
  assert.equal(await page.getByText('3 / 40',{exact:true}).count(),1);assert.equal(await page.locator('.document-item').count(),1);
  await page.locator('#pdf-upload').setInputFiles({name:'muitas-paginas.pdf',mimeType:'application/pdf',buffer:pdfFixture({pages:41})});
  await page.getByRole('alert').filter({hasText:'O PDF tem 41 páginas.'}).waitFor();assert.equal(await page.locator('.document-item').count(),1);
  await page.getByLabel('Como usar o PDF',{exact:true}).selectOption('pages');
  await page.locator('#pdf-upload').setInputFiles({name:'paginas.pdf',mimeType:'application/pdf',buffer:pdfFixture()});
  await page.getByText('5 / 40',{exact:true}).waitFor();assert.equal(await page.locator('.document-item').count(),1);
  await page.getByLabel('Como usar o PDF',{exact:true}).selectOption('attachment');
  await page.locator('#pdf-upload').setInputFiles({name:'so-download.pdf',mimeType:'application/pdf',buffer:pdfFixture()});
  await page.getByLabel('Nome do PDF 2',{exact:true}).waitFor();assert.equal(await page.getByText('5 / 40',{exact:true}).count(),1);
  await page.getByLabel('Nome do PDF 1',{exact:true}).fill('Apresentação completa');
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:'test-results/pdf-editor-mobile.png',fullPage:true});await page.setViewportSize({width:1280,height:900});
  await page.getByRole('button',{name:'Salvar como rascunho',exact:true}).click();
  await page.getByRole('heading',{name:'Trabalhos',exact:true}).waitFor();
  const pdfProject=projects.find(project=>project.slug==='teste-de-pdf');
  assert.equal(pdfProject.documents.length,2);assert.equal(pdfProject.media.length,5);assert.ok(pdfProject.media[0].path.endsWith('.webp'));
  assert.equal(pdfProject.documents[0].size,pdf.length);assert.equal(createHash('sha256').update(fixtureDocuments.get(pdfProject.documents[0].path)||'MISSING').digest('hex'),createHash('sha256').update(pdf).digest('hex'));assert.ok(tusChunks>=2,'a failed chunk is retried without losing the upload');
  assert.equal(publication.projects.some(project=>project.slug==='teste-de-pdf'),false,'draft PDFs never enter the visitor snapshot');
  await page.locator('.work-row').filter({hasText:'Teste de PDF'}).getByRole('button',{name:'Editar',exact:true}).click();
  assert.equal(await page.getByLabel('Nome do PDF 1',{exact:true}).inputValue(),'Apresentação completa');
  await page.getByRole('button',{name:'Remover PDF 2',exact:true}).click();
  await page.getByRole('button',{name:'Salvar e publicar',exact:true}).click();await page.getByRole('heading',{name:'Trabalhos',exact:true}).waitFor();await publishFixture();
  const pdfVisitor=await context.newPage();pdfVisitor.on('pageerror',error=>errors.push(error.message));
  await pdfVisitor.goto(origin+base+'projetos/teste-de-pdf/');await pdfVisitor.locator('main[data-publication-ready="true"]').waitFor();
  assert.equal(await pdfVisitor.locator('.project-documents a').count(),1);assert.equal(await pdfVisitor.locator('.media-layout-gallery img,.project-gallery img').count(),5);
  const downloading=pdfVisitor.waitForEvent('download');await pdfVisitor.getByRole('link',{name:/Apresentação completa.*Baixar PDF/}).click();const download=await downloading;
  assert.equal(download.suggestedFilename(),'Apresentação completa.pdf');
  assert.ok(download.url().includes(publication.projects.find(project=>project.slug==='teste-de-pdf').documents[0].local));
  const downloaded=await readFile(await download.path());assert.equal(downloaded.length,pdf.length,'download must serve the PDF bytes');assert.equal(createHash('sha256').update(downloaded).digest('hex'),createHash('sha256').update(pdf).digest('hex'));
  assert.equal(await pdfVisitor.locator('iframe,object,embed').count(),0);await pdfVisitor.close();
  await page.locator('.work-row').filter({hasText:'Teste de PDF'}).getByRole('button',{name:'Editar',exact:true}).click();
  page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Excluir trabalho',exact:true}).click();
  await page.getByRole('heading',{name:'Trabalhos',exact:true}).waitFor();await publishFixture();assert.equal(projects.length,6);
  await page.getByRole('button', { name: 'Novo trabalho', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Novo projeto de teste');
  await page.getByLabel('Categoria', { exact: true }).fill('Identidade visual');
  await page.getByLabel('Sobre o trabalho', { exact: true }).fill('Projeto criado para verificar o painel e a publicação.');
  await page.locator('#upload').setInputFiles({ name: 'capa.png', mimeType: 'image/png', buffer: upload });
  await page.getByText('Imagens adicionadas. Salve o trabalho para enviar.').waitFor();
  await page.getByLabel('Descrição da imagem', { exact: true }).fill('Capa do novo projeto.');
  await page.screenshot({ path: 'test-results/editor-desktop.png', fullPage: true });
  await page.locator('#upload').setInputFiles([
    { name: 'segunda.png', mimeType: 'image/png', buffer: upload },
    { name: 'terceira.png', mimeType: 'image/png', buffer: upload },
    ...Array.from({length:4},(_,index)=>({name:`extra-${index}.png`,mimeType:'image/png',buffer:upload})),
  ]);
  await page.getByText('7 / 40', { exact: true }).waitFor();
  await page.getByLabel('Descrição da imagem', { exact: true }).nth(1).fill('Segunda imagem.');
  await page.getByRole('button', { name: 'Subir imagem 2', exact: true }).click();
  assert.equal(await page.getByLabel('Descrição da imagem', { exact: true }).first().inputValue(), 'Segunda imagem.');
  await page.getByLabel('Composição da capa', { exact: true }).selectOption('triptych');
  await page.getByLabel('Largura da imagem 1', { exact:true }).selectOption('half');
  await page.getByLabel('Alinhamento da imagem 1', { exact:true }).selectOption('right');
  await page.getByRole('button',{name:'Montar layout das imagens',exact:true}).click();
  assert.equal(await page.locator('.image-editor-thumbnails button').count(),7);
  assert.equal(await page.locator('.image-editor-frame').count(),7);
  await page.getByRole('button',{name:'Três por linha',exact:true}).click();
  assert.equal(await page.locator('.media-preview .media-width-third').count(),7);
  assert.equal(projects.some(project=>project.title==='Novo projeto de teste'),false,'visual changes stay local before save');
  await page.getByRole('button',{name:'Selecionar imagem 1',exact:true}).dragTo(page.getByRole('button',{name:'Selecionar imagem 7',exact:true}));
  assert.equal(await page.locator('.image-selected-number').textContent(),'Imagem 7 de 7');
  for(let index=0;index<6;index++) await page.getByRole('button',{name:'← Antes',exact:true}).click();
  assert.equal(await page.locator('.image-selected-number').textContent(),'Imagem 1 de 7');
  await page.getByRole('button',{name:'Definir tamanho: Metade',exact:true}).click();
  await page.locator('.image-inspector').getByRole('button',{name:'Direita',exact:true}).click();
  const previewHalf = await page.locator('.media-preview .media-width-half').boundingBox();
  const previewGallery = await page.locator('.media-preview .media-layout-gallery').boundingBox();
  assert.ok(previewHalf.width < previewGallery.width * .6 && previewHalf.x > previewGallery.x + previewGallery.width * .4, 'canvas adjusts selected image size and alignment');
  await page.screenshot({path:'test-results/visual-project-editor-desktop.png',fullPage:true});
  await page.getByLabel('Dispositivo da prévia das imagens',{exact:true}).selectOption('phone');
  const phoneImage=await page.locator('.media-preview .media-width-half').boundingBox();
  const phoneGallery=await page.locator('.media-preview .media-layout-gallery').boundingBox();
  assert.ok(Math.abs(phoneImage.width-phoneGallery.width)<1,'phone preview stacks images without changing saved widths');
  await page.getByLabel('Dispositivo da prévia das imagens',{exact:true}).selectOption('desktop');
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'visual editor fits a phone');
  await page.screenshot({path:'test-results/visual-project-editor-mobile.png',fullPage:true});
  await page.setViewportSize({width:1280,height:900});
  await page.getByRole('button',{name:'Voltar aos dados do trabalho',exact:true}).click();
  assert.equal(await page.getByLabel('Título',{exact:true}).inputValue(),'Novo projeto de teste');
  assert.equal(await page.getByLabel('Descrição da imagem',{exact:true}).first().inputValue(),'Segunda imagem.');
  // Native validation reveals the required data fields when saving from the visual view.
  await page.getByLabel('Título',{exact:true}).fill('');
  await page.getByRole('button',{name:'Montar layout das imagens',exact:true}).click();
  await page.getByRole('button',{name:'Salvar como rascunho',exact:true}).click();
  assert.equal(await page.getByLabel('Título',{exact:true}).isVisible(),true);
  await page.getByLabel('Título',{exact:true}).fill('Novo projeto de teste');
  await page.getByRole('button', { name: 'Salvar como rascunho', exact: true }).click();
  await page.getByText('Rascunho salvo. Se estava publicado, a retirada será aplicada na próxima publicação do site.').waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Novo projeto de teste', exact: true }).waitFor();
  assert.equal(await page.locator('.work-row').count(), 7);
  const publicPage = await context.newPage(); publicPage.on('pageerror', error => errors.push(error.message));
  await publicPage.goto(origin + base + 'projetos/');
  await publicPage.locator('.project').first().waitFor();
  assert.equal(await publicPage.locator('.project').count(), 6, 'draft not shown to visitors');
  await page.locator('.work-row').filter({ hasText: 'Novo projeto de teste' }).getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByRole('button',{name:'Montar layout das imagens',exact:true}).click();
  await page.getByRole('button',{name:'Selecionar miniatura 1',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Definir tamanho: Metade',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.image-inspector').getByRole('button',{name:'Direita',exact:true}).getAttribute('aria-pressed'),'true');
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await page.getByText('Trabalho salvo para publicação. Confira abaixo quando a versão pública estiver atualizada.').waitFor();
  await page.locator('[data-publication-state="pending"]').waitFor();
  assert.ok((await page.locator('[data-publication-message]').textContent()).includes('Não é necessário enviar as imagens novamente.'));
  assert.ok((await page.locator('[data-publication-message]').textContent()).includes('aguardando ativação'));
  assert.equal(await page.getByRole('button',{name:'Publicar agora',exact:true}).isVisible(),false);
  await page.getByText('Publicar sem esperar a sincronização',{exact:true}).click();
  assert.equal(await page.getByRole('link',{name:'Abrir publicação manual no GitHub ↗',exact:true}).getAttribute('href'),'https://github.com/rafadorn/camylle-teske/actions/workflows/pages.yml');
  publicationDispatch = {configured:true,state:'failed'};
  publicationFails = true;
  await page.getByRole('button',{name:'Atualizar status',exact:true}).click();
  await page.getByRole('button',{name:'Publicar agora',exact:true}).click();
  await page.getByText('Não foi possível acionar a publicação agora. Seus trabalhos continuam salvos; tente novamente ou use a publicação manual.',{exact:true}).waitFor();
  assert.equal(projects.filter(project=>project.slug==='novo-projeto-de-teste').length,1,'publication failures never repeat or lose the saved work');
  publicationFails = false;
  await page.getByRole('button',{name:'Publicar agora',exact:true}).click();
  await page.getByText(/Publicação solicitada\. O site está sendo preparado/).waitFor();
  assert.equal(publicationRequests,1);
  await publicPage.reload();
  await publicPage.locator('main[data-publication-ready="true"]').waitFor();
  assert.equal(await publicPage.getByRole('link',{name:'Ver projeto Novo projeto de teste',exact:true}).count(),0,'saving alone does not replace the delivered public version');
  await publishFixture();
  await page.locator('[data-publication-state="current"]').waitFor({timeout:25000});
  assert.equal(await page.locator('[data-publication-help]').isVisible(),false);
  // The explicit publish action must reach the server even if no content changed.
  const beforeRepublish = publication.source_version, beforeRequests = publicationRequests;
  await page.locator('.work-row').filter({hasText:'Novo projeto de teste'}).getByRole('button',{name:'Editar',exact:true}).click();
  await page.getByRole('button',{name:'Salvar e manter publicado',exact:true}).click();
  await page.getByText('Trabalho salvo. Publicação solicitada.',{exact:true}).waitFor();
  assert.equal(publicationRequests,beforeRequests+1,'an unchanged save still requests publication exactly once');
  assert.equal((await fixtureSnapshot(projects)).source_version,beforeRepublish,'test does not require altering the published work');
  publicationFails = true;
  await page.locator('.work-row').filter({hasText:'Novo projeto de teste'}).getByRole('button',{name:'Editar',exact:true}).click();
  await page.getByRole('button',{name:'Salvar e manter publicado',exact:true}).click();
  await page.getByText('Trabalho salvo. Não foi possível solicitar a publicação agora; confira o aviso abaixo. Não é necessário reenviar as imagens.',{exact:true}).waitFor();
  assert.equal(projects.filter(project=>project.slug==='novo-projeto-de-teste').length,1,'a failed dispatch cannot duplicate or undo the saved work');
  publicationFails = false;
  await publicPage.reload();
  await publicPage.getByRole('link', { name: 'Ver projeto Novo projeto de teste', exact: true }).waitFor();
  assert.equal(await publicPage.locator('.project').count(), 7);
  await publicPage.getByRole('link', { name: 'Ver projeto Novo projeto de teste', exact: true }).click();
  await publicPage.getByRole('heading', { name: 'Novo projeto de teste', exact: true }).waitFor();
  assert.ok(publicPage.url().includes('projetos/novo-projeto-de-teste/'));
  assert.equal(await publicPage.locator('.media-layout-gallery img').count(), 7);
  assert.equal(await publicPage.locator('.media-width-half.media-align-right img').getAttribute('alt'), 'Segunda imagem.');
  await publicPage.reload();
  await publicPage.getByRole('heading', { name: 'Novo projeto de teste', exact: true }).waitFor();
  // Public work and local images remain accessible while the backend is down.
  await publicPage.route(api + '/rest/v1/projects**', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'offline' }) }));
  await publicPage.goto(origin + base + 'projetos/');
  await publicPage.locator('main[data-publication-ready="true"]').waitFor();
  assert.equal(await publicPage.locator('.project').count(), 7);
  await publicPage.locator('.project img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
  assert.ok(await publicPage.locator('.project img').evaluateAll(images=>images.every(image=>new URL(image.src).origin===location.origin)));
  await publicPage.unroute(api + '/rest/v1/projects**');
  await publicPage.locator('.project').first().waitFor();
  // Production CSP blocks inline script execution even if a node is inserted.
  await publicPage.evaluate(() => {
    window.__inlineScriptRan = false;
    const script = document.createElement('script');
    script.textContent = 'window.__inlineScriptRan = true';
    document.head.append(script);
  });
  assert.equal(await publicPage.evaluate(() => window.__inlineScriptRan), false);
  await publicPage.locator('.project').first().hover();
  await publicPage.waitForTimeout(400);
  assert.equal(await publicPage.locator('.project-caption').first().evaluate(node => getComputedStyle(node).opacity), '1');
  await publicPage.screenshot({ path: 'test-results/portfolio-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/admin-mobile.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('.work-row').filter({ hasText: 'Novo projeto de teste' }).getByRole('button', { name: 'Editar', exact: true }).click();
  await page.screenshot({ path: 'test-results/editor-mobile.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole('button', { name: 'Salvar como rascunho', exact: true }).click();
  await page.getByText('Rascunho salvo. Se estava publicado, a retirada será aplicada na próxima publicação do site.').waitFor();
  await publishFixture();
  await publicPage.reload();
  await publicPage.locator('.project').first().waitFor();
  assert.equal(await publicPage.locator('.project').count(), 6);
  await page.locator('.work-row').filter({ hasText: 'Novo projeto de teste' }).getByRole('button', { name: 'Editar', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Excluir trabalho', exact: true }).click();
  await page.getByText('Trabalho excluído.').waitFor();
  assert.equal(await page.locator('.work-row').count(), 6);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await page.getByRole('heading', { name: 'Oi, Camy.', exact: true }).waitFor();
  // A importação reaproveita o material original pela mesma sessão de admin.
  projects = [];
  await page.getByLabel('E-mail', { exact: true }).fill(user.email);
  await page.getByLabel('Senha', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('button', { name: 'Importar os 6 trabalhos preparados', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Importar os 6 trabalhos preparados', exact: true }).click();
  await page.getByText('Os seis trabalhos estão no portfólio.').waitFor();
  assert.equal(projects.length, 6);
  assert.equal(await page.locator('.work-row').count(), 6);
  // Signing out in another tab removes the open editor, including dirty data.
  const otherTab = await context.newPage();
  await otherTab.goto(origin + base + 'admin/');
  await otherTab.getByRole('heading', { name: 'Trabalhos', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Novo trabalho', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Texto privado ainda não salvo');
  await page.locator('#upload').setInputFiles({name:'privada.png',mimeType:'image/png',buffer:upload});
  await page.getByText('Imagens adicionadas. Salve o trabalho para enviar.').waitFor();
  await page.getByRole('button',{name:'Montar layout das imagens',exact:true}).click();
  assert.equal(await page.locator('.image-editor-frame').count(),1);

  await otherTab.getByRole('button', { name: 'Sair', exact: true }).click();
  await page.getByRole('heading', { name: 'Oi, Camy.', exact: true }).waitFor();
  assert.equal(await page.locator('#project-form').count(), 0);
  assert.equal(await page.locator('.image-editor-frame').count(),0,'signing out removes the open visual workspace');
  await otherTab.close();
  // A signed-in account without the admin allowlist never gets the editor.
  allowAdmin = false;
  await page.getByLabel('E-mail', { exact: true }).fill(user.email);
  await page.getByLabel('Senha', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('heading', { name: 'Acesso não liberado.', exact: true }).waitFor();
  assert.equal(await page.locator('#project-form').count(), 0);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  allowAdmin = true;

  // A recovery link must validate confirmation and let the user retry API errors.
  const recoveryContext = await browser.newContext();
  await recoveryContext.route(api + '/**', fixture);
  const recoveryPage = await recoveryContext.newPage();
  recoveryPage.on('pageerror', error => errors.push(error.message));
  const recoveryHash = new URLSearchParams({ access_token: token, refresh_token: 'fixture-refresh-token', expires_in: '3600', token_type: 'bearer', type: 'recovery' });
  await recoveryPage.goto(origin + base + 'admin/?senha=alterar#' + recoveryHash);
  await recoveryPage.getByRole('heading', { name: 'Nova senha.', exact: true }).waitFor();
  await recoveryPage.getByLabel('Nova senha', { exact: true }).fill('new-test-password');
  await recoveryPage.getByLabel('Repita a senha', { exact: true }).fill('different-password');
  await recoveryPage.getByRole('button', { name: 'Salvar senha', exact: true }).click();
  await recoveryPage.getByText('As senhas precisam ser iguais.', { exact: true }).waitFor();
  assert.equal(passwordUpdates, 0);
  await recoveryPage.getByLabel('Repita a senha', { exact: true }).fill('new-test-password');
  passwordUpdateFails = true;
  await recoveryPage.getByRole('button', { name: 'Salvar senha', exact: true }).click();
  await recoveryPage.getByRole('alert').filter({ hasText: 'Não foi possível atualizar sua senha.' }).waitFor();
  assert.equal(await recoveryPage.getByRole('button', { name: 'Salvar senha', exact: true }).isDisabled(), false);
  passwordUpdateFails = false;
  await recoveryPage.getByRole('button', { name: 'Salvar senha', exact: true }).click();
  await recoveryPage.getByText('Senha atualizada. Você já pode cuidar do portfólio.', { exact: true }).waitFor();
  assert.equal(recoveryPage.url(), origin + base + 'admin/');
  await recoveryContext.close();

  // The public cover uses the approved font; project counts do not limit the grid.
  const visual = await context.newPage();
  visual.on('pageerror', error => errors.push(error.message));
  await visual.goto(origin + base);
  await visual.evaluate(() => document.fonts.ready);
  const cdp = await context.newCDPSession(visual);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const { root: docRoot } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: docRoot.nodeId, selector: '.wordmark' });
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
  assert.ok(fonts.some(font => font.isCustomFont && /Bogue/i.test(font.postScriptName)), 'cover renders the actual Bogue glyphs');
  await cdp.detach();
  if (await visual.locator('.privacy-banner').isVisible()) await visual.getByRole('button', { name: 'Recusar', exact: true }).click();
  await visual.screenshot({ path: 'test-results/cover-desktop.png', fullPage: true });
  const originalProjects = structuredClone(projects);
  try {
    for (const count of [0, 1, 4, 5, 7, 12, 13]) {
      projects = Array.from({ length: count }, (_, index) => ({ ...seed[index % seed.length], id: String(index), slug: `fixture-${index}` }));
      await publishFixture();
      await visual.goto(origin + base + 'projetos/');
      await visual.locator('main[data-publication-ready="true"]').waitFor();
      if (count) await visual.locator('.project').first().waitFor();
      else await visual.getByText('Novos trabalhos chegam em breve.').waitFor();
      assert.equal(await visual.locator('.project').count(), count);
      assert.equal(await visual.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `grid overflow for ${count} projects`);
      const boxes = await visual.locator('.project').evaluateAll(nodes => nodes.map(node => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, height: rect.height }; }));
      for (let i = 0; i < boxes.length; i++) {
        assert.ok(boxes[i].height > 100, `project ${i} has a usable cover at count ${count}`);
        for (let j = 0; j < i; j++) assert.ok(boxes[i].right <= boxes[j].x || boxes[j].right <= boxes[i].x || boxes[i].bottom <= boxes[j].y || boxes[j].bottom <= boxes[i].y, 'project cards never overlap');
      }
    }
  } finally { projects = originalProjects; await publishFixture(); }
  await visual.goto(origin + base + 'projetos/');
  await visual.locator('.project').first().waitFor();
  const firstCard = visual.locator('.project').first();
  await firstCard.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
  await visual.mouse.move(0, 0);
  const staticCover = await firstCard.screenshot();
  await firstCard.hover();
  assert.deepEqual(await firstCard.screenshot(), staticCover, 'covers and captions remain pixel-identical on hover');
  await visual.emulateMedia({ reducedMotion: 'reduce' });
  const menuLink = visual.getByRole('link', { name: 'Sobre', exact: true });
  await menuLink.focus();
  assert.equal(await visual.locator('.nav-highlight').evaluate(node => getComputedStyle(node).transitionDuration), '0s');
  await visual.close();

  // A fresh visitor can browse the last publication with all backend services down.
  for (const width of [320, 1440]) {
    const offline = await browser.newContext({ viewport:{width,height:900} });
    let backendRequests = 0;
    await offline.route(api+'/**',route=>{backendRequests++;return route.abort();});
    await publicRoutes(offline);
    const visitor=await offline.newPage();
    await visitor.goto(origin+base+'projetos/');
    await visitor.locator('main[data-publication-ready="true"]').waitFor();
    assert.equal(await visitor.locator('.project').count(),publication.projects.length);
    await visitor.locator('.project img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
    await visitor.screenshot({path:`test-results/offline-portfolio-${width}.png`,fullPage:true});
    await visitor.locator('.project').first().click();
    await visitor.locator('.project-detail').waitFor();
    await visitor.locator('.project-detail img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
    assert.equal(await visitor.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.equal(backendRequests,0,'public navigation needs no database, auth or remote storage requests');
    await visitor.screenshot({path:`test-results/offline-project-${width}.png`,fullPage:true});
    await visitor.goto(origin+base+'projeto/?trabalho='+publication.projects[0].slug);
    await visitor.locator('.project-detail').waitFor();
    assert.equal(backendRequests,0,'previous query-string URLs remain compatible without a backend');
    await offline.close();
  }
  const noJS=await browser.newContext({javaScriptEnabled:false});
  await noJS.route(api+'/**',route=>route.abort());
  const staticPage=await noJS.newPage();
  await staticPage.goto(origin+base+'projetos/');
  assert.equal(await staticPage.locator('.project').count(),seed.length,'grid works before JavaScript');
  await staticPage.locator('.project').first().click();
  await staticPage.getByRole('heading',{name:seed[0].title,exact:true}).waitFor();
  await staticPage.locator('.project-detail img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
  await noJS.close();

  // Exercise public navigation and touch layouts at narrow phone widths.
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await touch.route(api + '/**', fixture);
  await publicRoutes(touch);
  const mobile = await touch.newPage();
  mobile.on('pageerror', error => errors.push(error.message));
  for (const width of [320, 390, 430]) {
    await mobile.setViewportSize({ width, height: 844 });
    await mobile.goto(origin + base);
    await mobile.getByRole('heading', { name: 'Camylle Teske', exact: true }).waitFor();
    assert.equal(await mobile.locator('.project').count(), 0, 'cover is separate from the projects');
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `cover overflow ${width}`);
    if (await mobile.locator('.privacy-banner').isVisible()) await mobile.getByRole('button', { name: 'Recusar', exact: true }).click();
    if (width === 390) await mobile.screenshot({ path: 'test-results/cover-mobile.png', fullPage: true });
    await mobile.getByRole('link', { name: 'Projetos', exact: true }).click();
    await mobile.locator('main[data-publication-ready="true"]').waitFor();
    await mobile.locator('.project').first().waitFor();
    if (await mobile.locator('.privacy-banner').isVisible()) await mobile.getByRole('button', { name: 'Recusar', exact: true }).click();
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `overflow ${width}`);
    assert.equal(await mobile.locator('.project-caption').first().evaluate(node => getComputedStyle(node).opacity), '1', 'touch cards keep captions visible');
    for (const nav of await mobile.locator('nav a').all()) assert.ok((await nav.boundingBox()).height >= 44, 'menu touch target');
    await mobile.getByRole('link', { name: 'Sobre', exact: true }).click();
    await mobile.getByRole('heading', { name: 'Sobre Mim', exact: true }).waitFor();
    assert.equal(await mobile.locator('nav a[aria-current="page"]').textContent(), 'Sobre');
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (width === 390) await mobile.screenshot({ path: 'test-results/about-mobile.png', fullPage: true });
    await mobile.getByRole('link',{name:'Voltar à página inicial',exact:true}).click();
    await mobile.getByRole('heading',{name:'Camylle Teske',exact:true}).waitFor();
    await mobile.getByRole('link',{name:'Avançar para Projetos',exact:true}).click();
    await mobile.locator('.project').first().waitFor();
    await mobile.getByRole('link',{name:'Avançar para Sobre',exact:true}).click();
    await mobile.getByRole('heading',{name:'Sobre Mim',exact:true}).waitFor();

    await mobile.getByRole('link', { name: 'Contato', exact: true }).click();
    await mobile.getByRole('heading', { name: 'Vamos conversar?', exact: true }).waitFor();
    assert.equal(await mobile.locator('.email-link').getAttribute('href'), 'mailto:teske.camy@gmail.com');
    assert.equal(await mobile.locator('.contact-socials a[href="https://www.instagram.com/camyteske/"]').count(), 1);
    assert.equal(await mobile.locator('a[href="https://www.linkedin.com/in/camylle-teske-62a539330/"]').count(), 1);
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (width === 390) await mobile.screenshot({ path: 'test-results/contact-mobile.png', fullPage: true });
    await mobile.getByRole('link', { name: 'Projetos', exact: true }).click();
    await mobile.locator('.project').first().waitFor();
    if (await mobile.locator('.privacy-banner').isVisible()) await mobile.getByRole('button', { name: 'Recusar', exact: true }).click();
    if (width === 390) await mobile.screenshot({ path: 'test-results/portfolio-mobile.png', fullPage: true });
    await mobile.locator('.project').first().tap();
    await mobile.locator('.project-detail').waitFor();
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const currentProject=mobile.url();
    await mobile.locator('.page-controls .page-nav-next').click();
    await mobile.locator('.project-detail').waitFor();
    assert.notEqual(mobile.url(),currentProject);
    await mobile.locator('.page-controls .page-nav-previous').click();
    await mobile.locator('.project-detail').waitFor();
    assert.equal(mobile.url(),currentProject);
    await mobile.getByRole('link',{name:'Início',exact:true}).click();
    await mobile.getByRole('heading',{name:'Camylle Teske',exact:true}).waitFor();

  }
  await touch.close();

  // Consent is independent of login. Only an explicit acceptance emits a count.
  const consentContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await consentContext.route(api + '/**', fixture);
  const consentPage = await consentContext.newPage();
  consentPage.on('pageerror', error => errors.push(error.message));
  const beforeConsent = analyticsEvents.length;
  await consentPage.goto(origin + base + 'sobre/?email=must-not-be-sent#private-fragment');
  const banner = consentPage.locator('.privacy-banner');
  await banner.waitFor({ state: 'visible' });
  assert.equal(analyticsEvents.length, beforeConsent);
  const accept = await banner.getByRole('button', { name: 'Aceitar estatísticas', exact: true }).boundingBox();
  const refuse = await banner.getByRole('button', { name: 'Recusar', exact: true }).boundingBox();
  assert.ok(accept.height >= 44 && refuse.height >= 44 && Math.abs(accept.width - refuse.width) < 1);
  await consentPage.screenshot({ path: 'test-results/consent-mobile.png' });
  await banner.getByRole('button', { name: 'Aceitar estatísticas', exact: true }).click();
  for (let i = 0; analyticsEvents.length === beforeConsent && i < 50; i++) await consentPage.waitForTimeout(50);
  assert.equal(analyticsEvents.length, beforeConsent + 1);
  assert.deepEqual(analyticsEvents.at(-1).body, { path: '/sobre/', consent: 'statistics-v1' });
  for (const header of ['authorization', 'cookie', 'referer']) assert.equal(analyticsEvents.at(-1).headers[header], undefined);
  await consentPage.reload();
  await consentPage.getByRole('heading', { name: 'Sobre Mim', exact: true }).waitFor();
  for (let i = 0; analyticsEvents.length < beforeConsent + 2 && i < 50; i++) await consentPage.waitForTimeout(50);
  assert.equal(analyticsEvents.length, beforeConsent + 2);
  assert.equal(await banner.isVisible(), false);
  await consentPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(analyticsEvents.length, beforeConsent + 2);
  await consentPage.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  for (let i = 0; analyticsEvents.length < beforeConsent + 3 && i < 50; i++) await consentPage.waitForTimeout(50);
  assert.equal(analyticsEvents.length, beforeConsent + 3);
  await consentPage.getByRole('button', { name: 'Preferências de privacidade', exact: true }).click();
  await consentPage.getByRole('dialog').getByRole('button', { name: 'Recusar', exact: true }).click();
  const afterRefusal = analyticsEvents.length;
  await consentPage.goto(origin + base + 'contato/');
  await consentPage.getByRole('heading', { name: 'Vamos conversar?', exact: true }).waitFor();
  assert.equal(await banner.isVisible(), false); assert.equal(analyticsEvents.length, afterRefusal);
  assert.deepEqual(await consentPage.evaluate(() => Object.keys(localStorage)), ['camy-statistics-consent-v1']);
  assert.deepEqual(await consentContext.cookies(), []);
  // Changing the choice in another tab affects the open page as well.
  const consentOther = await consentContext.newPage(); await consentOther.goto(origin + base + 'privacidade/');
  await consentOther.getByRole('button', { name: 'Preferências de privacidade', exact: true }).click();
  await consentOther.getByRole('dialog').getByRole('button', { name: 'Aceitar estatísticas', exact: true }).click();
  await consentPage.waitForFunction(() => localStorage.getItem('camy-statistics-consent-v1') === 'accepted');
  await consentPage.getByRole('button', { name: 'Preferências de privacidade', exact: true }).click();
  await consentPage.getByText('Sua escolha atual: estatísticas permitidas.', { exact: false }).waitFor();
  await consentPage.getByRole('dialog').getByRole('button', { name: 'Recusar', exact: true }).click();
  await consentOther.waitForFunction(() => document.querySelector('[data-privacy-current]').textContent.includes('recusadas'));
  await consentContext.close();
  const blockedStorage = await browser.newContext({ viewport: { width: 320, height: 844 } });
  await blockedStorage.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } }));
  await blockedStorage.route(api + '/**', fixture);
  const blockedPage = await blockedStorage.newPage(); blockedPage.on('pageerror', error => errors.push(error.message));
  await blockedPage.goto(origin + base + 'contato/');
  await blockedPage.getByRole('button', { name: 'Recusar', exact: true }).click();
  assert.equal(await blockedPage.locator('.privacy-banner').isVisible(), false);
  await blockedPage.getByRole('link', { name: 'Sobre', exact: true }).click();
  await blockedPage.getByRole('heading', { name: 'Sobre Mim', exact: true }).waitFor();
  await blockedStorage.close();

  // A production HTTP origin must not expose a login form or restore a session.
  const insecure = await browser.newContext();
  let insecureAPIRequests = 0;
  await insecure.route(api + '/**', route => { insecureAPIRequests++; return route.abort(); });
  await insecure.route('http://portfolio.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(base.length);
    const file = join(fixtureBuild, path.endsWith('/') ? path + 'index.html' : path || 'index.html');
    assert.ok(file.startsWith(fixtureBuild + '/'));
    const contentType = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.ttf': 'font/ttf' }[extname(file)] || 'application/octet-stream';
    return route.fulfill({ contentType, body: await readFile(file) });
  });
  const insecurePage = await insecure.newPage();
  insecurePage.on('pageerror', error => errors.push(error.message));
  await insecurePage.goto('http://portfolio.test' + base + 'admin/?senha=alterar#access_token=fixture');
  await insecurePage.locator('a[href^="https://portfolio.test"]').waitFor();
  assert.equal(await insecurePage.locator('input[type="password"]').count(), 0);
  assert.equal(await insecurePage.locator('input[type="email"]').count(), 0);
  assert.equal(insecureAPIRequests, 0);
  assert.equal(await insecurePage.locator('a[href^="https://portfolio.test"]').getAttribute('href'), 'https://portfolio.test' + base + 'admin/?senha=alterar#access_token=fixture');
  await insecure.close();
  assert.equal(errors.length, 0, errors.join('\n'));
  assert.ok(requests.some(r => r.startsWith('POST /storage/v1/object/portfolio/')));
  console.log(`Browser OK (${base}): bundle de produção/CSP, HTTPS, login, recuperação, ordem, upload, rascunho, publicação, menus/contato, mobile 320/390/430, exclusão e saída entre abas.`);
} finally { await browser?.close(); server?.kill('SIGTERM'); await rm(fixtureDirectory, { recursive: true, force: true }); restorePages(); }
