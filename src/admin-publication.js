import { publicationVersion, validateStatus, STATUS_FILE } from './publication.js';
import { publicationDispatchState, requestPublication } from './backend.js';

export function mountPublication(anchor, { projects, base, auth, publicationRequest = null, fetcher = fetch }) {
  const ticket = auth.capture();
  const section = document.createElement('aside');
  section.className = 'publication-status';
  section.innerHTML = '<div><h2>Versão pública do site</h2><p data-publication-message role="status" aria-live="polite">Conferindo a última publicação…</p><details data-publication-help hidden><summary>Publicar sem esperar a sincronização</summary><p>A publicação manual exige uma conta com acesso ao repositório do site no GitHub. Abra o link abaixo, clique em “Run workflow”, mantenha a branch “main” e confirme a execução. Quando ela terminar, volte aqui e atualize o status.</p><a href="https://github.com/rafadorn/camylle-teske/actions/workflows/pages.yml" target="_blank" rel="noopener noreferrer">Abrir publicação manual no GitHub ↗</a></details></div><div class="publication-actions"><button type="button" class="secondary" data-publish-now hidden>Publicar agora</button><button type="button" class="secondary" data-refresh-publication>Atualizar status</button></div>';
  anchor.before(section);
  const message = section.querySelector('[data-publication-message]');
  const button = section.querySelector('[data-refresh-publication]');
  const publish = section.querySelector('[data-publish-now]');
  const help = section.querySelector('[data-publication-help]');
  const current = () => auth.current(ticket) && section.isConnected;
  let timer, checking = false, requesting = false, remaining = 40, attempted = Boolean(publicationRequest?.configured), expectedVersion;
  async function update(automatic = false) {
    if (!current() || checking) return;
    clearTimeout(timer);
    if (!automatic) remaining = 40;
    checking = true;
    button.disabled = true;
    try {
      const expected = await publicationVersion(projects);
      expectedVersion = expected;
      const response = await fetcher(base + STATUS_FILE + '?v=' + Date.now(), { cache: 'no-store', credentials: 'omit' });
      if (!response.ok) throw new Error('Publicação indisponível.');
      const status = validateStatus(await response.json());
      if (!current()) return;
      const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(status.published_at));
      const updated = status.source_version === expected;
      section.dataset.publicationState = updated ? 'current' : 'pending';
      help.hidden = updated;
      publish.hidden = true;
      if (updated) {
        message.textContent = `Site atualizado. Última publicação: ${date}.`;
      } else {
        let dispatch;
        try { dispatch = await publicationDispatchState(); } catch { /* The scheduled fallback remains available. */ }
        if (!current()) return;
        if (dispatch?.configured && !attempted) {
          attempted = true;
          try { dispatch = await requestPublication(expected); }
          catch { dispatch = {configured:true,state:'failed'}; }
          if (!current()) return;
        }
        const notices = {
          setup_required: 'A publicação ao salvar está aguardando ativação. A sincronização programada continua disponível.',
          ready: 'Os trabalhos estão salvos. Você pode solicitar a publicação agora.',
          requesting: 'O pedido de publicação está sendo enviado. Esta confirmação será atualizada automaticamente.',
          requested: 'Publicação solicitada. O site está sendo preparado; isso pode levar alguns minutos. Esta confirmação será atualizada automaticamente.',
          failed: 'Não foi possível acionar a publicação. Seus trabalhos continuam salvos. Você pode tentar novamente ou usar a publicação manual.',
          unconfirmed: 'A publicação ainda não foi confirmada. Seus trabalhos continuam salvos; você pode tentar novamente.',
          rate_limited: 'O limite diário de pedidos de publicação foi atingido. Seus trabalhos continuam salvos e a sincronização programada continua disponível.',
        };
        const notice = notices[dispatch?.state] || 'Seus trabalhos estão salvos e aguardam a próxima publicação. A sincronização programada pode atrasar.';
        publish.hidden = !dispatch?.configured || !['ready','failed','unconfirmed'].includes(dispatch.state);
        message.textContent = `${notice} Não é necessário enviar as imagens novamente. Última publicação: ${date}.`;
      }
    } catch {
      if (current()) message.textContent = 'Não foi possível conferir a publicação agora. Seus trabalhos continuam salvos no painel.';
    } finally {
      checking = false;
      if (current()) {
        button.disabled = false;
        if (section.dataset.publicationState === 'pending' && remaining-- > 0) timer = setTimeout(() => update(true), 15000);
      }
    }
  }
  publish.addEventListener('click', async () => {
    if (!current() || requesting) return;
    requesting = true; publish.disabled = true;
    try {
      const result = await requestPublication(expectedVersion);
      if (!current()) return;
      if (!result?.requested) throw new Error('Publication was not requested');
      await update();
    } catch {
      if (current()) message.textContent = 'Não foi possível acionar a publicação agora. Seus trabalhos continuam salvos; tente novamente ou use a publicação manual.';
    } finally { requesting = false; if (current()) publish.disabled = false; }
  });
  button.addEventListener('click', () => update());
  update();
}
