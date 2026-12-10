import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { makeSnapshot, snapshotStatus } from '../src/publication.js';
import { imageExtension } from '../scripts/published-content.mjs';

const seed = JSON.parse(await readFile(new URL('../src/initial-projects.json', import.meta.url), 'utf8'));
const assets = new Map();
for (const media of seed.flatMap(project => project.media)) {
  const bytes = await readFile(new URL('../public/' + media.local, import.meta.url));
  const name = 'published/media/' + createHash('sha256').update(bytes).digest('hex') + '.' + imageExtension(bytes);
  assets.set(media.path, { bytes, name });
}
const fallback = [...assets.values()].find(asset => asset.name.endsWith('.png'));
const documents = new Map();

export async function fixtureSnapshot(projects = seed) {
  const paths = new Map(projects.filter(project => project.status === 'published').flatMap(project => project.media.map(media => [media.path, (assets.get(media.path) || fallback).name])));
  for (const project of projects.filter(project=>project.status==='published')) for (const document of project.documents || []) {
    const bytes=documents.get(document.path);
    if(!bytes)throw new Error('Missing PDF fixture bytes');
    paths.set(document.path,'published/documents/'+createHash('sha256').update(bytes).digest('hex')+'.pdf');
  }
  return makeSnapshot(projects, paths, '2026-11-16T12:00:00.000Z');
}

export async function writeFixture(directory, projects = seed) {
  const snapshot = await fixtureSnapshot(projects);
  await mkdir(join(directory, 'published/media'), { recursive: true });
  await mkdir(join(directory, 'published/documents'), { recursive: true });
  for (const asset of new Map([...assets.values()].map(asset => [asset.name, asset])).values()) await writeFile(join(directory, asset.name), asset.bytes);
  // Keep only media referenced by this particular fixture.
  const { readdir, rm } = await import('node:fs/promises');
  const referenced = new Set(snapshot.projects.flatMap(project => project.media.map(media => media.local.split('/').at(-1))));
  for (const name of await readdir(join(directory, 'published/media'))) if (!referenced.has(name)) await rm(join(directory, 'published/media', name));
  const documentPaths=new Set();
  for(const project of snapshot.projects) for(const document of project.documents || []) {
    const source=projects.find(item=>item.slug===project.slug).documents[Number(document.path.match(/document-(\d+)/)[1])];
    await writeFile(join(directory,document.local),documents.get(source.path));documentPaths.add(document.local.split('/').at(-1));
  }
  for(const name of await readdir(join(directory,'published/documents')))if(!documentPaths.has(name))await rm(join(directory,'published/documents',name));
  await writeFile(join(directory, 'published/portfolio.json'), JSON.stringify(snapshot));
  await writeFile(join(directory, 'published/status.json'), JSON.stringify(snapshotStatus(snapshot)));
  return snapshot;
}

export { seed as fixtureProjects, assets as fixtureAssets, documents as fixtureDocuments };
