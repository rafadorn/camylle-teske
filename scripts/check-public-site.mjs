// Deployment smoke check: GET only, without executing analytics or accessing accounts.
import assert from 'node:assert/strict';
import { validateSnapshot } from '../src/publication.js';
import { projectDocuments } from '../src/documents.js';

const site = new URL(process.env.PORTFOLIO_URL || 'https://camylle-teske.com.br/');
assert.equal(site.protocol, 'https:');
const checks = [
  ['', 'data-page="home"', 'class="wordmark"'],
  ['projetos/', 'data-page="work"', 'class="works-view'],
  ['sobre/', 'data-page="about"', 'about-title'],
  ['contato/', 'data-page="contact"', 'mailto:teske.camy@gmail.com'],
  ['privacidade/', 'data-page="privacy"', 'Privacidade e suas escolhas'],
  ['admin/', 'noindex,nofollow', 'data-admin-home'],
  ['projetos/odara-tattoo/', 'data-page="project"', 'data-slug="odara-tattoo"'],
];
async function read(path) {
  const response = await fetch(new URL(path, site), { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  assert.ok(response.ok, `${path}: HTTP ${response.status}`);
  assert.equal(new URL(response.url).protocol, 'https:');
  return response;
}
let home;
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    home = await (await read('')).text();
    assert.ok(home.includes('data-page="home"') && home.includes('class="wordmark"') && home.includes('>Início</a>'));
    break;
  } catch (error) {
    if (attempt === 29) throw error;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
}
for (const [path, ...expected] of checks) {
  const html = path ? await (await read(path)).text() : home;
  for (const text of expected) assert.ok(html.includes(text), `${path}: missing ${text}`);
  assert.ok(html.includes("script-src 'self'") && html.includes("object-src 'none'"), `${path}: security policy`);
  assert.ok(!html.includes('@@') && !html.includes('Proposta visual 01'), `${path}: no approval placeholders`);
}
const stylePaths = [...home.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(match => match[1]);
assert.ok(stylePaths.length, 'production stylesheet');
const css = (await Promise.all(stylePaths.map(async path => (await read(path)).text()))).join('\n');
assert.ok(css.includes('Bogue Light PDF') && css.includes('wordmark'), 'cover typography');
assert.ok(css.includes('Camy Lettering'), 'approved contact typography');
assert.ok(css.includes('project-documents'), 'PDF downloads included in the deployed stylesheet');
for (const font of ['fonts/bogue-light-pdf.woff', 'fonts/acid-grotesk-light-pdf.woff', 'fonts/camy-lettering.woff']) {
  const response = await read(font);
  assert.ok(!response.headers.get('content-type')?.includes('text/html'));
  assert.ok((await response.arrayBuffer()).byteLength > 1000, font);
}
console.log('Public site OK: HTTPS, cover, pages, old project routes, fonts and CSP. No analytics events generated.');
const publication = validateSnapshot(await (await read('published/portfolio.json')).json());
const images = [...new Set(publication.projects.flatMap(project => project.media.map(media => media.local)))];
// HEAD only: no visitor counters, private API calls or expiring storage links.
for (let i = 0; i < images.length; i += 6) {
  await Promise.all(images.slice(i, i + 6).map(async path => {
    const response = await fetch(new URL(path, site), { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(15000) });
    assert.ok(response.ok && response.headers.get('content-type')?.startsWith('image/'), 'local published image available');
  }));
}
const documents=[...new Map(publication.projects.flatMap(project=>projectDocuments(project).map(document=>[document.local,document]))).values()];
for(const document of documents) {
  const response=await fetch(new URL(document.local,site),{method:'HEAD',cache:'no-store',signal:AbortSignal.timeout(15000)});
  assert.ok(response.ok&&response.headers.get('content-type')?.startsWith('application/pdf'),'local PDF available');
  if(response.headers.has('content-length')&&!response.headers.has('content-encoding'))assert.equal(Number(response.headers.get('content-length')),document.size,'complete PDF download');
}
console.log(`Public snapshot OK: ${publication.projects.length} projects, ${images.length} local images, ${documents.length} PDFs. Supabase not required to view the portfolio.`);
