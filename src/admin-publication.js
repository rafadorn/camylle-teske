import { publicationVersion, validateStatus, STATUS_FILE } from './publication.js';

export function mountPublication(anchor, { projects, base, auth, fetcher = fetch }) {
  const ticket = auth.capture();
  const section = document.createElement('aside');
  section.className = 'publication-status';
  section.innerHTML = '<div><h2>Versão pública do site</h2><p data-publication-message role="status" aria-live="polite">Conferindo a última publicação…</p><details data-publication-help hidden><summary>Publicar sem esperar a sincronização</summary><p>A publicação manual exige uma conta com acesso ao repositório do site no GitHub. Abra o link abaixo, clique em “Run workflow”, mantenha a branch “main” e confirme a execução. Quando ela terminar, volte aqui e atualize o status.</p><a href="https://github.com/rafadorn/camylle-teske/actions/workflows/pages.yml" target="_blank" rel="noopener noreferrer">Abrir publicação manual no GitHub ↗</a></details></div><button type="button" class="secondary">Atualizar status</button>';
  anchor.before(section);
  const message = section.querySelector('[data-publication-message]');
  const button = section.querySelector('button');
  const help = section.querySelector('[data-publication-help]');
  const current = () => auth.current(ticket) && section.isConnected;
  async function update() {
    button.disabled = true;
    try {
      const expected = await publicationVersion(projects);
      const response = await fetcher(base + STATUS_FILE + '?v=' + Date.now(), { cache: 'no-store', credentials: 'omit' });
      if (!response.ok) throw new Error('Publicação indisponível.');
      const status = validateStatus(await response.json());
      if (!current()) return;
      const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(status.published_at));
      const updated = status.source_version === expected;
      section.dataset.publicationState = updated ? 'current' : 'pending';
      help.hidden = updated;
      message.textContent = updated ? `Site atualizado. Última publicação: ${date}.` : `Seus trabalhos estão salvos e aguardam a próxima publicação. A sincronização automática pode atrasar; não há garantia de atualização em 15 minutos. Não é necessário enviar as imagens novamente. Última publicação: ${date}. “Atualizar status” apenas confere se o site já foi atualizado.`;
    } catch {
      if (current()) message.textContent = 'Não foi possível conferir a publicação agora. Seus trabalhos continuam salvos no painel.';
    } finally { if (current()) button.disabled = false; }
  }
  button.addEventListener('click', update);
  update();
}
