import { createClient } from '@supabase/supabase-js';
import { BUCKET, recordForSave } from './project.js';
import { authOptionsForLocation, secureAuthLocation, sessionExpired } from './security.js';

const url = import.meta.env.VITE_SUPABASE_URL || '';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '';
if (key.startsWith('sb_secret_')) throw new Error('Use somente a chave publicável no site.');
if (key.split('.').length === 3) {
  try {
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.role === 'service_role') throw new Error('A chave service_role não pode ser usada no site.');
  } catch (error) { if (error.message.includes('service_role')) throw error; }
}
export const configured = Boolean(url && key);
export const secureConnection = secureAuthLocation(globalThis.location);
// Public HTTP pages can read published work, but never restore or consume an authenticated session.
export const client = configured ? createClient(url, key, { auth: authOptionsForLocation(globalThis.location) }) : null;

function check(result) {
  if (result.error) throw result.error;
  return result.data;
}

export function friendlyError(error) {
  if (error?.code === '40001' || error?.code === 'PGRST116') return 'Este trabalho ou layout foi alterado em outra aba. Volte à lista, atualize e tente novamente para preservar as alterações mais recentes.';
  if (error?.code === '23505') return 'Esse endereço já pertence a outro trabalho. Escolha outro.';
  if (error?.code === '42501' || /row.level security|permission denied/i.test(error?.message || '')) return 'Sua conta não tem permissão para editar o portfólio.';
  if (/Invalid login credentials/i.test(error?.message || '')) return 'E-mail ou senha incorretos.';
  if (sessionExpired(error)) return 'Sua sessão terminou. Entre novamente para continuar.';
  if (/rate.limit|too many requests/i.test(`${error?.code || ''} ${error?.message || ''}`)) return 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.';
  if (error?.code === 'same_password') return 'Escolha uma senha diferente da atual.';
  if (/fetch|network|Failed to fetch/i.test(error?.message || '')) return 'Não foi possível conectar. Confira sua internet e tente novamente.';
  return error?.message || 'Não foi possível concluir. Tente novamente.';
}

export async function mediaURLs(projects) {
  const paths = [...new Set(projects.flatMap(p => p.media.map(m => m.path)))];
  if (!paths.length) return projects;
  // URLs curtas limitam o acesso depois que um trabalho volta a ser rascunho.
  const signed = check(await client.storage.from(BUCKET).createSignedUrls(paths, 300));
  if (signed.some(m => m.error || !m.signedUrl)) throw new Error('Não foi possível carregar as imagens do trabalho.');
  const urls = new Map(signed.map(item => [item.path, item.signedUrl]));
  return projects.map(p => ({ ...p, media: p.media.map(m => ({ ...m, url: urls.get(m.path) })) }));
}

export async function listProjects(admin = false) {
  let query = client.from('projects').select('*').order('position').order('created_at');
  if (!admin) query = query.eq('status', 'published');
  return mediaURLs(check(await query));
}

export async function saveProject(project) {
  if (project.updated_at) {
    const { id, ...record } = recordForSave(project);
    return check(await client.from('projects').update(record).eq('id', id).eq('updated_at', project.updated_at).select().single());
  }
  return check(await client.from('projects').upsert(recordForSave(project)).select().single());
}

export async function savePortfolioLayout(projects) {
  return check(await client.rpc('save_portfolio_layout', {
    project_ids: projects.map(project => project.id),
    card_layouts: projects.map(project => project.card_layout || 'auto'),
    expected_versions: projects.map(project => project.updated_at),
  }));
}

export async function uploadImage(projectId, file) {
  const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
  const path = `${projectId}/${crypto.randomUUID()}.${extension}`;
  check(await client.storage.from(BUCKET).upload(path, file, { contentType: file.type, cacheControl: '300', upsert: false }));
  return path;
}

export async function removeImages(paths) {
  if (paths.length) check(await client.storage.from(BUCKET).remove(paths));
}

export async function deleteProject(id, paths, shouldContinue = () => true) {
  if (!shouldContinue()) return;
  // Excluir o registro primeiro remove o acesso público mesmo se a limpeza falhar.
  check(await client.from('projects').delete().eq('id', id));
  if (!shouldContinue()) return;
  await removeImages(paths);
}

export async function reorderProjects(ids) {
  check(await client.rpc('reorder_projects', { project_ids: ids }));
}

async function invokePublication(body) {
  const result = await client.functions.invoke('publish-portfolio',{body});
  if (result.error?.context instanceof Response) {
    try {
      const failure = await result.error.context.clone().json();
      if (typeof failure?.configured === 'boolean' && ['setup_required','failed','rate_limited'].includes(failure.state)) {
        return {configured:failure.configured,state:failure.state,requested:false};
      }
    } catch { /* Unknown errors follow the normal error path, without exposing response content. */ }
  }
  return check(result);
}

export async function publicationDispatchState() {
  return invokePublication({mode:'status'});
}

export async function requestPublication(sourceVersion) {
  return invokePublication({mode:'publish',source_version:sourceVersion});
}
