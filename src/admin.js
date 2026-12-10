import { mountAnalytics } from './admin-analytics.js';
import { mountPublication } from './admin-publication.js';
import { publicationVersion } from './publication.js';
import { requestPublication } from './backend.js';
import './admin-base.css';
import './admin.css';
import './layout.css';
import './navigation.css';
import './image-layout-editor.css';
import { mountImageLayoutEditor } from './image-layout-editor.js';
import { mountCoverLayout, bindLayoutDrag } from './admin-layout.js';
import { CARD_LAYOUTS, IMAGE_WIDTHS, IMAGE_ALIGNS, hasImageLayout, imageWidth, imageAlign } from './layout.js';
import { client, configured, secureConnection, listProjects, saveProject, uploadImage, uploadDocument, removeImages, removeDocuments, deleteProject, reorderProjects, savePortfolioLayout, friendlyError } from './backend.js';
import { slugify, validateProject, escapeHTML as e } from './project.js';
import { MAX_DOCUMENTS, projectDocuments, fileSize } from './documents.js';
import { prepareImage, preparePDF } from './media-preparation.js';
import { importInitial, initialImportState } from './import-initial.js';
import { createAuthBoundary, httpsLocation, sessionExpired } from './security.js';

const root = document.querySelector('#admin');
const base = import.meta.env.BASE_URL;
let projects = [], editor = null, dirty = false, saving = false, processingImages = false;
let imageLayoutEditor = null;
let preparationController = null, uploadController = null;
let recovery = new URLSearchParams(location.search).get('senha') === 'alterar';
const auth = createAuthBoundary();
let entering = null;
let signingOut = false;

function message(text, error = false) {
  const node = root.querySelector('[data-message]');
  if (!node) return;
  node.textContent = text;
  node.classList.toggle('error', error);
  node.setAttribute('role', error ? 'alert' : 'status');
}

function busy(button, value) { button.disabled = value; button.setAttribute('aria-busy', String(value)); }

function clearEditor() {
  preparationController?.abort(); preparationController = null;
  uploadController?.abort(); uploadController = null;
  imageLayoutEditor?.destroy(); imageLayoutEditor = null;
  for (const media of editor?.media || []) if (media.blob) URL.revokeObjectURL(media.blob);
  editor = null; dirty = false; processingImages = false;
}

function clearWorkspace() { clearEditor(); projects = []; saving = false; }

function endSession(notice = 'Sua sessão terminou. Entre novamente para continuar.', error = true) {
  auth.invalidate(); clearWorkspace();
  if (recovery) history.replaceState(null, '', `${base}admin/`);
  recovery = false;
  login(notice, error);
}

function expired(error) {
  if (!sessionExpired(error)) return false;
  endSession(); return true;
}

function login(notice = '', error = false) {
  clearWorkspace();
  root.innerHTML = `<section class="login-card"><p class="eyebrow">Seu espaço de trabalho</p><h1>Oi, Camy.</h1><p class="muted">Entre para cuidar do seu portfólio.</p><form id="login-form"><label>E-mail<input name="email" type="email" autocomplete="username" required></label><label>Senha<input name="password" type="password" autocomplete="current-password" required></label><button class="primary" type="submit">Entrar</button><button class="plain" type="button" id="forgot">Esqueci minha senha</button></form><p data-message aria-live="polite"></p></section>`;
  root.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector('button');
    if (button.disabled) return;
    const ticket = auth.capture();
    busy(button, true); message('Entrando…');
    try {
      const { error } = await client.auth.signInWithPassword({ email: form.email.value, password: form.password.value });
      if (error) throw error;
      if (form.isConnected) await enter();
    } catch (error) { if (auth.current(ticket) && form.isConnected) message(friendlyError(error), true); }
    finally { if (button.isConnected) busy(button, false); }
  });
  root.querySelector('#forgot').addEventListener('click', async event => {
    const button = event.currentTarget;
    if (button.disabled) return;
    const email = root.querySelector('[name="email"]');
    if (!email.reportValidity() || !email.value) { email.focus(); return; }
    const ticket = auth.capture();
    busy(button, true); message('Enviando o link de recuperação…');
    try {
      const { error } = await client.auth.resetPasswordForEmail(email.value, { redirectTo: `${location.origin}${base}admin/?senha=alterar` });
      if (error) throw error;
      if (auth.current(ticket) && button.isConnected) message('Se esse e-mail estiver cadastrado, você receberá um link para trocar a senha.');
    } catch (error) {
      if (auth.current(ticket) && button.isConnected) message(`Não foi possível enviar o link de recuperação. ${friendlyError(error)}`, true);
    } finally { if (button.isConnected) busy(button, false); }
  });
  if (notice) message(notice, error);
}

function changePassword() {
  root.innerHTML = '<section class="login-card"><p class="eyebrow">Acesso ao painel</p><h1>Nova senha.</h1><form id="password-form"><label>Nova senha<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><label>Repita a senha<input name="confirmation" type="password" minlength="10" autocomplete="new-password" required></label><button class="primary" type="submit">Salvar senha</button></form><p data-message aria-live="polite"></p></section>';
  root.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector('button');
    if (button.disabled) return;
    if (form.password.value !== form.confirmation.value) { message('As senhas precisam ser iguais.', true); return; }
    const ticket = auth.capture();
    busy(button, true); message('Salvando sua nova senha…');
    try {
      const { error } = await client.auth.updateUser({ password: form.password.value });
      if (!auth.current(ticket) || !form.isConnected) return;
      if (error) throw error;
      form.reset(); recovery = false; history.replaceState(null, '', `${base}admin/`);
      await enter();
      if (auth.current(ticket)) message('Senha atualizada. Você já pode cuidar do portfólio.');
    } catch (error) {
      if (auth.current(ticket) && form.isConnected && !expired(error)) message(`Não foi possível atualizar sua senha. ${friendlyError(error)}`, true);
    } finally { if (button.isConnected) busy(button, false); }
  });
}

function enter() {
  const ticket = auth.capture();
  if (entering?.ticket === ticket) return entering.promise;
  const request = { ticket, promise: null };
  request.promise = loadWorkspace(ticket).finally(() => { if (entering === request) entering = null; });
  entering = request;
  return request.promise;
}

async function loadWorkspace(ticket) {
  try {
    const { data: { session }, error: sessionError } = await client.auth.getSession();
    if (!auth.current(ticket)) return;
    if (sessionError) throw sessionError;
    if (!session) {
      endSession(recovery ? 'Este link de recuperação expirou. Solicite um novo em “Esqueci minha senha”.' : '', recovery);
      return;
    }
    if (auth.observe('SESSION_CHECK', session) === 'enter') clearWorkspace();
    ticket = auth.capture();
    if (recovery) { if (!editor) changePassword(); return; }
    const { data: allowed, error } = await client.rpc('portfolio_access');
    if (!auth.current(ticket)) return;
    if (error) throw error;
    if (!allowed) {
      clearWorkspace();
      root.innerHTML = '<section class="login-card"><h1>Acesso não liberado.</h1><p>Esta conta ainda não tem permissão para editar o portfólio.</p><button type="button" class="secondary" id="logout">Sair</button><p data-message aria-live="polite"></p></section>';
      root.querySelector('#logout').addEventListener('click', signOut);
      return;
    }
    const loaded = await listProjects(true);
    if (!auth.current(ticket) || editor || saving) return;
    projects = loaded; overview();
  } catch (error) {
    if (!auth.current(ticket) || expired(error)) return;
    if (editor) { message(`Não foi possível atualizar o painel. Suas alterações continuam aqui. ${friendlyError(error)}`, true); return; }
    root.innerHTML = '<section class="login-card"><h1>Não foi possível abrir os trabalhos.</h1><p>Confira sua conexão e tente novamente.</p><button type="button" class="primary" id="retry">Tentar novamente</button><button type="button" class="plain" id="logout">Sair</button><p data-message aria-live="polite"></p></section>';
    message(friendlyError(error), true);
    root.querySelector('#retry').addEventListener('click', enter);
    root.querySelector('#logout').addEventListener('click', signOut);
  }
}

async function signOut(event) {
  if (saving || (dirty && !confirm('Sair sem salvar as alterações?'))) return;
  const button = event?.currentTarget, ticket = auth.capture();
  signingOut = true;
  if (button) busy(button, true);
  try {
    const { error } = await client.auth.signOut();
    if (error) throw error;
    if (auth.current(ticket)) endSession('Você saiu do painel.', false);
  } catch (error) {
    if (auth.current(ticket)) message(`Não foi possível sair agora. ${friendlyError(error)}`, true);
    else if (!auth.userId) message(`Você saiu deste navegador. Não foi possível encerrar as outras sessões. ${friendlyError(error)}`, true);
  } finally { signingOut = false; if (button?.isConnected) busy(button, false); }
}

function leaveEditor() {
  if (saving) return false;
  if (dirty && !confirm('Sair sem salvar as alterações?')) return false;
  clearEditor();
  return true;
}

document.querySelector('[data-admin-home]')?.addEventListener('click', event => {
  if (!auth.userId || recovery) return;
  event.preventDefault();
  if (leaveEditor()) void enter();
});

function editorNavigation(project) {
  const index = project ? projects.findIndex(item => item.id === project.id) : -1;
  const previous = index > 0 ? projects[index - 1] : null;
  const next = index >= 0 && index < projects.length - 1 ? projects[index + 1] : null;
  return `<nav class="editor-navigation" aria-label="Navegação entre trabalhos no painel">${previous ? `<button type="button" data-editor-step="${previous.id}">← Trabalho anterior</button>` : '<span aria-hidden="true"></span>'}<button type="button" data-editor-home>Início do painel</button>${next ? `<button type="button" data-editor-step="${next.id}">Próximo trabalho →</button>` : '<span aria-hidden="true"></span>'}</nav>`;
}

function openCoverLayout() {
  if (saving || !projects.length) return;
  const ticket = auth.capture();
  mountCoverLayout(root, {
    projects, base, current: () => auth.current(ticket) && !saving,
    changed: () => { dirty = true; },
    cancel: () => { if (leaveEditor()) overview(); },
    save: async draft => {
      if (saving || !auth.current(ticket)) return;
      saving = true; root.querySelectorAll('button,select').forEach(node => node.disabled = true);
      message('Salvando o layout…');
      let committed = false;
      try {
        await savePortfolioLayout(draft);
        committed = true;
        if (!auth.current(ticket)) return;
        dirty = false;
        const loaded = await listProjects(true);
        if (!auth.current(ticket)) return;
        projects = loaded; overview('Layout da grade salvo. Aguarde a atualização da versão pública.');
      } catch (error) {
        if (!auth.current(ticket) || expired(error)) return;
        if (committed) {
          root.innerHTML = '<section><h1>Layout salvo.</h1><p>Não foi possível atualizar a lista agora.</p><button type="button" class="secondary" id="reload-layout-list">Atualizar lista</button></section>';
          root.querySelector('#reload-layout-list').addEventListener('click', enter);
        } else {
          root.querySelectorAll('button,select').forEach(node => node.disabled = false);
          message(friendlyError(error), true);
        }
      } finally { if (auth.current(ticket)) saving = false; }
    },
  });
  window.scrollTo(0, 0);
}

function overview(notice = '', publicationRequest = null) {
  root.innerHTML = `<section><div class="panel-heading"><div><p class="eyebrow">Seu portfólio</p><h1>Trabalhos</h1><p class="muted">${projects.filter(p => p.status === 'published').length} publicados · ${projects.filter(p => p.status === 'draft').length} rascunhos</p></div><div class="heading-actions"><button class="plain" id="logout" type="button">Sair</button><button class="secondary" id="layout" type="button">Montar layout da grade</button><button class="primary" id="new" type="button">Novo trabalho</button></div></div><p data-message aria-live="polite">${e(notice)}</p><div class="work-list">${projects.map((p, i) => `<article class="work-row"><div class="row-image">${p.media.length ? `<img src="${e((p.media.find(m => m.path === p.cover_path) || p.media[0]).url)}" alt="">` : '<span>Sem capa</span>'}</div><div class="row-info"><h2>${e(p.title)}</h2><p>${e(p.category || 'Categoria a preencher')}</p><span class="status-pill${p.status === 'draft' ? ' draft' : ''}">${p.status === 'published' ? 'Publicado' : 'Rascunho'}</span></div><div class="row-actions"><div class="order-actions"><button type="button" data-move="${i}" data-direction="-1" aria-label="Subir ${e(p.title)}" ${i === 0 ? 'disabled' : ''}>Subir</button><button type="button" data-move="${i}" data-direction="1" aria-label="Descer ${e(p.title)}" ${i === projects.length - 1 ? 'disabled' : ''}>Descer</button></div><button class="secondary" type="button" data-edit="${p.id}">Editar</button></div></article>`).join('') || '<div class="empty-state"><h2>Seu próximo trabalho começa aqui.</h2><p>Adicione as imagens e conte um pouco sobre o projeto.</p></div>'}</div></section>`;
  root.querySelector('#logout').addEventListener('click', signOut);
  root.querySelector('#new').addEventListener('click', () => openEditor());
  root.querySelector('#layout').addEventListener('click', openCoverLayout);
  mountPublication(root.querySelector('.work-list'), { projects, base, auth, publicationRequest });
  mountAnalytics(root.querySelector('.work-list'), { client, auth, expired, friendlyError, base });
  root.querySelectorAll('[data-edit]').forEach(button => button.addEventListener('click', () => openEditor(projects.find(p => p.id === button.dataset.edit))));
  root.querySelectorAll('[data-move]').forEach(button => button.addEventListener('click', async () => {
    if (saving) return;
    const ticket = auth.capture();
    const i = Number(button.dataset.move), j = i + Number(button.dataset.direction);
    const reordered = [...projects]; [reordered[i], reordered[j]] = [reordered[j], reordered[i]];
    saving = true; root.querySelectorAll('button').forEach(b => b.disabled = true);
    try {
      await reorderProjects(reordered.map(p => p.id));
      if (!auth.current(ticket)) return;
      const loaded = await listProjects(true);
      if (!auth.current(ticket)) return;
      projects = loaded; overview('Ordem salva. Aguarde a atualização da versão pública.');
    } catch (error) {
      if (auth.current(ticket) && !expired(error)) { overview(); message(friendlyError(error), true); }
    } finally { if (auth.current(ticket)) saving = false; }
  }));
  const initial = initialImportState(projects);
  if (!projects.length || (initial.imported > 0 && initial.pending > 0)) {
    const empty = root.querySelector('.empty-state') || root.querySelector('.work-list');
    empty.insertAdjacentHTML('beforeend', `<div class="import-initial"><button type="button" class="secondary" id="import">${initial.imported ? 'Importar trabalhos preparados restantes' : 'Importar os 6 trabalhos preparados'}</button></div>`);
    root.querySelector('#import').addEventListener('click', async () => {
      if (saving) return;
      const ticket = auth.capture();
      saving = true;
      root.querySelectorAll('button').forEach(button => button.disabled = true);
      try {
        await importInitial(projects, text => { if (auth.current(ticket)) message(text); }, () => auth.current(ticket));
        if (!auth.current(ticket)) return;
        const loaded = await listProjects(true);
        if (!auth.current(ticket)) return;
        projects = loaded; overview('Os seis trabalhos estão no portfólio.');
      } catch (error) {
        if (!auth.current(ticket) || expired(error)) return;
        try {
          const loaded = await listProjects(true);
          if (!auth.current(ticket)) return;
          projects = loaded;
        } catch (refreshError) { if (!auth.current(ticket) || expired(refreshError)) return; }
        overview(); message(friendlyError(error), true);
      }
      finally { if (auth.current(ticket)) saving = false; }
    });
  }
}

function openEditor(project) {
  if (saving) return;
  editor = project ? structuredClone(project) : {
    id: crypto.randomUUID(), slug: '', title: '', category: '', description: '',
    position: Math.max(0, ...projects.map(p => p.position)) + 1,
    status: 'draft', cover_layout: 'single', cover_path: null, media: [],
  };
  editor.isNew = !project; editor.originalPaths = project?.media.map(m => m.path) || [];
  editor.documents = projectDocuments(editor);
  editor.originalDocumentPaths = editor.documents.map(document => document.path);
  dirty = false;
  root.innerHTML = `<section class="edit-section"><div class="panel-heading"><div><p class="eyebrow">${project ? 'Editar trabalho' : 'Novo trabalho'}</p><h1>${project ? e(project.title) : 'Dê forma à próxima ideia.'}</h1></div><button class="plain" type="button" id="back">Voltar aos trabalhos</button></div>${editorNavigation(project)}<form id="project-form"><div class="editor-grid"><div class="editor-copy"><label>Título<input name="title" value="${e(editor.title)}" maxlength="160" required placeholder="Nome do projeto"></label><label>Categoria<input name="category" value="${e(editor.category)}" maxlength="160" placeholder="Ex.: Identidade visual"></label><label>Sobre o trabalho<textarea name="description" rows="8" maxlength="12000" placeholder="Conte a ideia, o processo e o resultado.">${e(editor.description)}</textarea></label><label>Endereço do trabalho<input name="slug" value="${e(editor.slug)}" maxlength="100" pattern="[a-z0-9]+(-[a-z0-9]+)*" required ${project ? 'readonly' : ''}><small>O endereço fica fixo depois de salvar para preservar os links.</small></label><label>Composição da capa<select name="cover_layout" aria-label="Composição da capa"><option value="single" ${editor.cover_layout === 'single' ? 'selected' : ''}>Uma imagem</option><option value="triptych" ${editor.cover_layout === 'triptych' ? 'selected' : ''}>Três primeiras imagens lado a lado</option></select></label></div><div class="editor-images"><div class="section-heading"><h2>Imagens</h2><span data-count></span></div><p class="muted">Escolha a capa e organize as imagens do projeto.</p><div class="image-layout-launch"><button type="button" class="secondary" data-open-image-layout>Montar layout das imagens</button><p>Abra a montagem visual para posicionar as imagens e ajustar os tamanhos.</p></div><label class="upload-zone"><span>Adicionar imagens</span><small>JPG, PNG ou WebP · até 50 MB por imagem. Arquivos grandes são otimizados antes do envio.</small><input id="upload" type="file" accept="image/jpeg,image/png,image/webp" multiple></label><div id="media-list"></div><section class="image-layout-section" aria-labelledby="image-layout-title"><h2 id="image-layout-title">Prévia da página do trabalho</h2><p class="muted">Largura e alinhamento mudam a composição. A capa da grade é escolhida separadamente. Salve o trabalho para aplicar.</p><label>Ver imagens em<select id="image-preview-device"><option value="desktop">Computador</option><option value="phone">Celular</option></select></label><div class="media-preview" aria-label="Prévia das imagens do trabalho"></div><button type="button" class="plain" id="reset-image-layout">Restaurar disposição automática</button></section></div></div><p data-message aria-live="polite"></p><div class="save-bar"><span class="save-hint">${editor.status === 'published' ? 'Este trabalho está marcado para publicação.' : 'Rascunhos não entram na próxima publicação.'}</span><div><button type="button" class="secondary" id="draft">Salvar como rascunho</button><button type="submit" class="primary">${editor.status === 'published' ? 'Salvar e manter publicado' : 'Salvar e publicar'}</button></div></div>${project ? '<button type="button" class="delete-button" id="delete">Excluir trabalho</button>' : ''}</form></section>`;
  root.querySelector('#back').addEventListener('click', () => { if (leaveEditor()) overview(); });
  root.querySelector('[data-editor-home]').addEventListener('click', () => { if (leaveEditor()) overview(); });
  root.querySelectorAll('[data-editor-step]').forEach(button => button.addEventListener('click', () => {
    const target = projects.find(item => item.id === button.dataset.editorStep);
    if (target && leaveEditor()) openEditor(target);
  }));
  const form = root.querySelector('form');
  const section = form.querySelector('.image-layout-section');
  const fields = form.querySelector('.editor-grid');
  fields.after(section); section.hidden = true; section.classList.add('visual-image-editor');
  const editingImages = editor, imageTicket = auth.capture();
  const canEditImages = () => auth.current(imageTicket) && editor === editingImages && !saving && !processingImages;
  function setImageLayoutMode(open) {
    fields.hidden = open; section.hidden = !open;
    if (open) {
      imageLayoutEditor.render(); imageLayoutEditor.focus(); section.scrollIntoView({ block: 'start' });
    } else {
      root.querySelector('[data-open-image-layout]').focus({ preventScroll: true });
    }
  }
  imageLayoutEditor = mountImageLayoutEditor(section, {
    base, current: canEditImages,
    getProject: () => editor === editingImages ? { ...editor, title: form.title.value, cover_layout: form.cover_layout.value } : null,
    change: (index, field, value) => {
      const options = field === 'width' ? IMAGE_WIDTHS : field === 'align' ? IMAGE_ALIGNS : null;
      if (!canEditImages() || !editor.media[index] || !options || !Object.hasOwn(options, value)) return;
      enableImageLayout(); editor.media[index][field] = value; dirty = true; renderMedia();
    },
    move: moveImage,
    preset: width => {
      if (!canEditImages() || !Object.hasOwn(IMAGE_WIDTHS, width)) return;
      editor.media.forEach(media => { media.width = width; media.align = 'auto'; });
      dirty = true; renderMedia();
    },
    reset: () => {
      if (!canEditImages()) return;
      editor.media.forEach(media => { delete media.width; delete media.align; }); dirty = true; renderMedia();
    },
    close: () => setImageLayoutMode(false), addImages: () => root.querySelector('#upload').click(),
  });
  root.querySelector('[data-open-image-layout]').addEventListener('click', () => setImageLayoutMode(true));
  form.addEventListener('invalid', event => { if (!section.hidden && event.target.closest('.editor-grid')) setImageLayoutMode(false); }, true);
  let customSlug = false;
  form.slug.addEventListener('input', () => { customSlug = true; });
  form.title.addEventListener('input', () => { if (editor.isNew && !customSlug) form.slug.value = slugify(form.title.value); });
  const markChanged = event => { if (!event.target.matches('#image-preview-device,#pdf-mode,#pdf-upload,#upload')) dirty = true; };
  form.addEventListener('input', markChanged);
  form.addEventListener('change', markChanged);
  form.addEventListener('submit', event => { event.preventDefault(); persist('published'); });
  root.querySelector('#draft').addEventListener('click', () => { if (form.reportValidity()) persist('draft'); });
  const pdfPanel = document.createElement('section');
  pdfPanel.className = 'pdf-editor';
  pdfPanel.setAttribute('aria-labelledby', 'pdf-title');
  pdfPanel.innerHTML = '<h2 id="pdf-title">PDFs</h2><p class="muted">Importe as páginas como imagens, anexe o PDF para download ou use as duas opções. Até 40 MB por PDF e 5 anexos por trabalho.</p><label>Como usar o PDF<select id="pdf-mode" aria-label="Como usar o PDF"><option value="both">Páginas na galeria e arquivo para download</option><option value="pages">Somente páginas na galeria</option><option value="attachment">Somente arquivo para download</option></select></label><label class="upload-zone"><span>Adicionar PDF</span><small>As páginas importadas contam no limite de 40 imagens. Escolha uma imagem como capa.</small><input id="pdf-upload" type="file" accept="application/pdf,.pdf"></label><div id="document-list"></div>';
  root.querySelector('#media-list').before(pdfPanel);
  const cancelPreparation = document.createElement('button');
  cancelPreparation.type = 'button'; cancelPreparation.className = 'plain'; cancelPreparation.hidden = true;
  cancelPreparation.textContent = 'Cancelar preparação';
  form.querySelector('[data-message]').before(cancelPreparation);
  cancelPreparation.addEventListener('click', () => preparationController?.abort());
  async function addFiles(event, isPDF) {
    if (saving || processingImages || !editor) return;
    const input = event.target, files = [...input.files], editing = editor, ticket = auth.capture();
    if (!files.length) return;
    const current = () => auth.current(ticket) && editor === editing;
    preparationController = new AbortController();
    const signal = preparationController.signal;
    processingImages = true; imageLayoutEditor?.render();
    const inputs = [...root.querySelectorAll('#upload,#pdf-upload,#pdf-mode')];
    inputs.forEach(node => node.disabled = true); cancelPreparation.hidden = false;
    const saveButtons = [...root.querySelectorAll('#project-form button[type="submit"],#draft,#delete')];
    saveButtons.forEach(button => button.disabled = true);
    message(isPDF ? 'Verificando o PDF…' : 'Preparando as imagens…');
    try {
      const images = []; let attachment = null;
      if (isPDF) {
        const mode = root.querySelector('#pdf-mode').value;
        if (mode !== 'pages' && editing.documents.length >= MAX_DOCUMENTS) throw new Error('Use até 5 PDFs para download por trabalho.');
        const prepared = await preparePDF(files[0], {pages:mode !== 'attachment', available:40-editing.media.length, base, signal,
          onProgress:(page,total)=>{if(current())message(`Preparando página ${page} de ${total}…`);}});
        images.push(...prepared.images);
        if (mode !== 'pages') attachment = prepared.file;
      } else {
        if (editing.media.length + files.length > 40) throw new Error('Use até 40 imagens por trabalho.');
        for (const file of files) images.push({file:await prepareImage(file,{signal}),alt:''});
      }
      if (!current() || signal.aborted) return;
      for (const {file,alt} of images) {
        const blob = URL.createObjectURL(file);
        const path = `pending/${crypto.randomUUID()}`;
        editing.media.push({ path, alt, file, blob, url: blob, ...(hasImageLayout(editing) ? { width: 'full', align: 'auto' } : {}) });
        if (!editing.cover_path) editing.cover_path = path;
        dirty = true;
      }
      if (attachment) editing.documents.push({path:`pending/${crypto.randomUUID()}.pdf`,name:attachment.name.slice(0,200),size:attachment.size,file:attachment});
      if (!current()) return;
      dirty = true; renderMedia(); renderDocuments(); message(isPDF ? 'PDF preparado. Salve o trabalho para enviar.' : 'Imagens adicionadas. Salve o trabalho para enviar.');
    } catch (error) { if (current()) { renderMedia(); message(error.name === 'AbortError' ? 'Preparação cancelada. Nenhum arquivo deste envio foi adicionado.' : friendlyError(error), error.name !== 'AbortError'); } }
    finally {
      input.value = '';
      if (current()) {
        preparationController = null; processingImages = false; inputs.forEach(node => node.disabled = false); cancelPreparation.hidden = true; imageLayoutEditor?.render();
        root.querySelector('[data-open-image-layout]').disabled = !editing.media.length;
        saveButtons.forEach(button => button.disabled = false);
      }
    }
  }
  root.querySelector('#upload').addEventListener('change', event => addFiles(event, false));
  root.querySelector('#pdf-upload').addEventListener('change', event => addFiles(event, true));
  root.querySelector('#delete')?.addEventListener('click', async event => {
    if (saving || processingImages) return;
    const editing = editor, ticket = auth.capture();
    const current = () => auth.current(ticket) && editor === editing;
    if (!confirm(`Excluir “${editor.title}” e os arquivos deste trabalho?`)) return;
    saving = true; root.querySelectorAll('button,input,textarea,select').forEach(node => node.disabled = true);
    try {
      const paths = [...new Set([...editing.originalPaths, ...editing.media.filter(m => !m.file).map(m => m.path)])];
      const documentPaths = [...new Set([...editing.originalDocumentPaths, ...editing.documents.filter(document => !document.file).map(document => document.path)])];
      await deleteProject(editing.id, paths, current, documentPaths);
      if (!current()) return;
      const loaded = await listProjects(true);
      if (!current()) return;
      saving = false; dirty = false; leaveEditor(); projects = loaded; overview('Trabalho excluído. A retirada do site será aplicada na próxima publicação.');
    } catch (error) {
      if (!current() || expired(error)) return;
      // A exclusão do registro pode ter sido concluída mesmo que a limpeza falhe.
      let loaded;
      try { loaded = await listProjects(true); } catch (refreshError) { if (!current() || expired(refreshError)) return; }
      if (!current()) return;
      saving = false;
      if (loaded && !loaded.some(p => p.id === editing.id)) {
        dirty = false; leaveEditor(); projects = loaded; overview('Trabalho excluído. Algumas imagens podem precisar de limpeza no armazenamento.');
      } else {
        root.querySelectorAll('button,input,textarea,select').forEach(node => node.disabled = false);
        renderMedia(); message(friendlyError(error), true);
      }
    } finally { if (current()) saving = false; }
  });
  form.cover_layout.addEventListener('change', renderImagePreview);
  bindLayoutDrag(root.querySelector('#media-list'), () => editor?.media.map(media => media.path) || [], moveImage, () => Boolean(editor && !saving && !processingImages));
  renderMedia(); renderDocuments(); window.scrollTo(0, 0);
}

function renderDocuments() {
  if (!editor) return;
  root.querySelector('#document-list').innerHTML = editor.documents.map((document,index) => `<div class="document-item"><label>Nome do PDF ${index+1}<input data-document-name="${index}" maxlength="200" value="${e(document.name)}" required></label><div><span class="muted">PDF · ${e(fileSize(document.size))}</span><button type="button" class="plain" data-remove-document="${index}">Remover PDF ${index+1}</button></div></div>`).join('');
  root.querySelectorAll('[data-document-name]').forEach(input => input.addEventListener('input', () => { if (!saving && editor) { editor.documents[Number(input.dataset.documentName)].name = input.value; dirty = true; } }));
  root.querySelectorAll('[data-remove-document]').forEach(button => button.addEventListener('click', () => { if (!saving && !processingImages && editor) { editor.documents.splice(Number(button.dataset.removeDocument),1); dirty = true; renderDocuments(); } }));
}

function renderMedia() {
  root.querySelector('[data-open-image-layout]').disabled = !editor.media.length || saving || processingImages;
  root.querySelector('[data-count]').textContent = `${editor.media.length} / 40`;
  root.querySelector('#media-list').innerHTML = editor.media.map((m, i) => `<article class="media-item" data-layout-id="${e(m.path)}" draggable="true"><img src="${e(m.url)}" alt="${e(m.alt)}"><div><div class="media-heading"><span>Imagem ${i + 1}</span><button type="button" class="cover-button${m.path === editor.cover_path ? ' selected' : ''}" data-cover="${i}" aria-pressed="${m.path === editor.cover_path}">${m.path === editor.cover_path ? 'Capa escolhida' : 'Usar como capa'}</button></div><label>Descrição da imagem<input data-alt="${i}" value="${e(m.alt)}" maxlength="600" placeholder="Descreva a imagem para acessibilidade"></label><div class="media-placement"><label>Largura da imagem ${i + 1}<select data-image-width="${i}" aria-label="Largura da imagem ${i + 1}">${Object.entries(IMAGE_WIDTHS).map(([value,label]) => `<option value="${value}"${imageWidth(m) === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label><label>Alinhamento da imagem ${i + 1}<select data-image-align="${i}" aria-label="Alinhamento da imagem ${i + 1}">${Object.entries(IMAGE_ALIGNS).map(([value,label]) => `<option value="${value}"${imageAlign(m) === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label></div><div class="media-actions"><button type="button" data-reorder="${i}" data-direction="-1" aria-label="Subir imagem ${i + 1}" ${i === 0 ? 'disabled' : ''}>Subir</button><button type="button" data-reorder="${i}" data-direction="1" aria-label="Descer imagem ${i + 1}" ${i === editor.media.length - 1 ? 'disabled' : ''}>Descer</button><button type="button" class="plain" data-remove="${i}">Remover</button></div></div></article>`).join('') || '<p class="empty-media">As imagens que você escolher aparecem aqui.</p>';
  root.querySelectorAll('[data-alt]').forEach(input => input.addEventListener('input', () => { editor.media[Number(input.dataset.alt)].alt = input.value; dirty = true; }));
  root.querySelectorAll('[data-cover]').forEach(button => button.addEventListener('click', () => { editor.cover_path = editor.media[Number(button.dataset.cover)].path; dirty = true; renderMedia(); }));
  root.querySelectorAll('[data-reorder]').forEach(button => button.addEventListener('click', () => {
    const i = Number(button.dataset.reorder), j = i + Number(button.dataset.direction);
    moveImage(i, j);
  }));
  root.querySelectorAll('[data-remove]').forEach(button => button.addEventListener('click', () => {
    const [removed] = editor.media.splice(Number(button.dataset.remove), 1);
    if (removed.blob) URL.revokeObjectURL(removed.blob);
    if (removed.path === editor.cover_path) editor.cover_path = editor.media[0]?.path || null;
    dirty = true; renderMedia();
  }));

  root.querySelectorAll('[data-image-width],[data-image-align]').forEach(select => select.addEventListener('change', () => {
    if (saving || !editor) return;
    enableImageLayout();
    const index = Number(select.dataset.imageWidth ?? select.dataset.imageAlign);
    editor.media[index][select.hasAttribute('data-image-width') ? 'width' : 'align'] = select.value;
    dirty = true; renderMedia();
    root.querySelector(`[data-image-${select.hasAttribute('data-image-width') ? 'width' : 'align'}="${index}"]`)?.focus({ preventScroll: true });
  }));
  renderImagePreview();
}

function enableImageLayout() {
  if (hasImageLayout(editor)) return;
  const triptych = root.querySelector('[name="cover_layout"]').value === 'triptych';
  editor.media.forEach((media, i) => { media.width = triptych && i < 3 ? 'third' : 'full'; media.align = 'auto'; });
}

function moveImage(from, to) {
  if (!editor || saving || from === to || to < 0 || to >= editor.media.length) return;
  enableImageLayout();
  const [media] = editor.media.splice(from, 1); editor.media.splice(to, 0, media);
  dirty = true; renderMedia();
  if (!root.querySelector('.editor-grid').hidden) root.querySelector(`[data-alt="${to}"]`)?.focus({ preventScroll: true });
}

function renderImagePreview() { imageLayoutEditor?.render(); }

async function persist(status) {
  if (saving || !editor) return;
  if (processingImages) { message('Aguarde a preparação dos arquivos antes de salvar.', true); return; }
  const editing = editor, ticket = auth.capture();
  const current = () => auth.current(ticket) && editor === editing;
  const form = root.querySelector('#project-form');
  const record = { ...editing, title: form.title.value, slug: form.slug.value, category: form.category.value,
    description: form.description.value, cover_layout: form.cover_layout.value, status };
  try { validateProject(record); } catch (error) { message(friendlyError(error), true); return; }
  saving = true; imageLayoutEditor?.render();
  uploadController = new AbortController();
  const uploadOptions = label => ({signal:uploadController.signal,onProgress:(sent,total)=>{if(current())message(`Enviando ${label}: ${Math.floor(sent/Math.max(1,total)*100)}%…`);}});
  root.querySelectorAll('button,input,textarea,select').forEach(node => node.disabled = true);
  message('Enviando arquivos e salvando trabalho…');
  try {
    for (const media of record.media) if (media.file) {
      const oldPath = media.path;
      const path = await uploadImage(record.id, media.file, uploadOptions('imagem'));
      if (!current()) return;
      media.path = path;
      media.file = null;
      if (record.cover_path === oldPath) record.cover_path = media.path;
      if (editing.cover_path === oldPath) editing.cover_path = media.path;
    }
    for (const document of record.documents) if (document.file) {
      const path = await uploadDocument(record.id, document.file, uploadOptions('PDF'));
      if (!current()) return;
      document.path = path; document.file = null;
    }
    message('Arquivos enviados. Salvando trabalho…');
    await saveProject(record);
    if (!current()) return;
    // A gravação já foi concluída. Uma falha de atualização da tela não desfaz a publicação.
    dirty = false;
    const removed = editing.originalPaths.filter(path => !record.media.some(m => m.path === path));
    let notice = status === 'published' ? 'Trabalho salvo para publicação. Confira abaixo quando a versão pública estiver atualizada.' : 'Rascunho salvo. Se estava publicado, a retirada será aplicada na próxima publicação do site.';
    let cleanupNotice = '';
    try {
      await removeImages(removed);
      if (!current()) return;
      await removeDocuments(editing.originalDocumentPaths.filter(path => !record.documents.some(document => document.path === path)));
    }
    catch (error) { if (!current() || expired(error)) return; cleanupNotice = ' Alguns arquivos antigos precisam de limpeza no armazenamento.'; }
    if (!current()) return;
    saving = false; leaveEditor();
    try {
      const loaded = await listProjects(true);
      if (!auth.current(ticket) || editor) return;
      let publicationRequest = null;
      if (status === 'published') {
        // Saving with this explicit action also requests publication when the
        // public content already matches. The server coalesces duplicate requests.
        message('Trabalho salvo. Solicitando publicação…');
        try { publicationRequest = await requestPublication(await publicationVersion(loaded)); }
        catch { publicationRequest = {configured:true,state:'failed',requested:false}; }
        if (!auth.current(ticket) || editor) return;
        if (publicationRequest?.requested) notice = 'Trabalho salvo. Publicação solicitada.';
        else if (publicationRequest?.state !== 'setup_required') notice = 'Trabalho salvo. Não foi possível solicitar a publicação agora; confira o aviso abaixo. Não é necessário reenviar as imagens.';
      }
      projects = loaded; overview(notice + cleanupNotice, publicationRequest);
    } catch (error) {
      if (!auth.current(ticket) || editor || expired(error)) return;
      root.innerHTML = '<div class="login-card"><h1>Trabalho salvo.</h1><p>Não foi possível atualizar a lista agora.</p><button class="secondary" id="reload">Atualizar lista</button><p data-message aria-live="polite"></p></div>';
      root.querySelector('#reload').addEventListener('click', enter);
      message(friendlyError(error), true);
    }
  } catch (error) {
    if (!current() || expired(error)) return;
    saving = false;
    uploadController = null;
    root.querySelectorAll('button,input,textarea,select').forEach(node => node.disabled = false);
    renderMedia();
    message(friendlyError(error), true);
  }
}

window.addEventListener('beforeunload', event => { if (dirty || saving || processingImages) { event.preventDefault(); event.returnValue = ''; } });
if (!secureConnection) {
  const secureURL = httpsLocation(location);
  root.innerHTML = `<section class="login-card"><p class="eyebrow">Acesso seguro ao painel</p><h1>Entre pelo endereço seguro.</h1><p>Para proteger sua senha e seus trabalhos, o painel precisa de uma conexão HTTPS.</p>${secureURL ? `<a class="primary" href="${e(secureURL)}">Abrir painel com HTTPS</a><p class="muted">Se o endereço seguro ainda não abrir, aguarde a ativação do certificado do domínio.</p>` : '<p>Abra o painel pelo endereço HTTPS do portfólio.</p>'}</section>`;
} else if (!configured) {
  root.innerHTML = '<section class="login-card"><p class="eyebrow">Painel do portfólio</p><h1>Falta ativar o acesso.</h1><p>O painel está preparado. Após conectar a conta do portfólio, a Camy poderá entrar e publicar seus trabalhos aqui.</p></section>';
} else {
  client.auth.onAuthStateChange((event, session) => {
    const action = auth.observe(event, session);
    if (action === 'login') {
      const initial = event === 'INITIAL_SESSION';
      const notice = signingOut ? 'Você saiu do painel.' : initial
        ? (recovery ? 'Este link de recuperação expirou. Solicite um novo em “Esqueci minha senha”.' : '') : undefined;
      endSession(notice, !signingOut && (!initial || recovery));
    } else if (action === 'recovery') {
      clearWorkspace(); recovery = true;
      const ticket = auth.capture();
      setTimeout(() => { if (auth.current(ticket)) changePassword(); }, 0);
    } else if (action === 'enter') {
      clearWorkspace();
      const ticket = auth.capture();
      root.innerHTML = '<p class="page-message" role="status">Abrindo seus trabalhos…</p>';
      setTimeout(() => { if (auth.current(ticket)) enter(); }, 0);
    }
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !auth.userId) return;
    const ticket = auth.capture();
    try {
      const { data: { session }, error } = await client.auth.getSession();
      if (!auth.current(ticket)) return;
      if (error) { expired(error); return; }
      if (!session) endSession();
      else if (session.user.id !== auth.userId) {
        auth.observe('SESSION_CHECK', session); clearWorkspace();
        await enter();
      }
    } catch (error) { if (auth.current(ticket)) expired(error); }
  });
  enter();
}
