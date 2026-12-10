# Camylle Teske — portfólio e painel

Layout aprovado: capa com Camylle Teske em Bogue-Light, Sobre e Projetos em páginas separadas, grade assimétrica e capas estáticas. Apenas o fundo do menu acompanha o mouse e o foco do teclado. Os trabalhos são salvos pelo painel e chegam ao site quando a publicação estática termina. As fontes e imagens são servidas pelo próprio site; DM Sans cobre os caracteres ausentes dos subconjuntos do PDF.

O título “Vamos conversar?” usa exclusivamente `public/fonts/camy-lettering.woff`, uma recriação visual aproximada aprovada em 11/11/2026. É uma fonte parcial feita a partir de lettering gerado com os prints como referência, com V maiúsculo e interrogação interpretados. Não é a Bogue original e não contém os binários do pacote DEMO. Sua cobertura se limita a espaço, `?`, `V`, `a`, `c`, `e`, `m`, `n`, `o`, `r`, `s` e `v`; não usar em outros textos sem conferir os caracteres.

O código e as versões ficam no GitHub. O GitHub Pages serve o site, as imagens e PDFs publicados e o painel `/admin/`. O Supabase guarda login, projetos e arquivos enviados pelo painel. A Camy edita no painel; uma publicação no GitHub Actions transforma somente os trabalhos publicados em uma versão estática completa. Visitantes não consultam o banco nem precisam de URLs temporárias para ver os trabalhos.

### Imagens maiores e PDFs

No editor de um trabalho, **Adicionar imagens** aceita JPG, PNG e WebP de até **50 MB**. Acima de 8 MB, o navegador prepara uma versão WebP de até 3200 pixels no lado maior, mantendo o limite de 8 MiB por imagem armazenada. O original maior não é enviado. Imagens menores preservam seus arquivos. A galeria continua limitada a 40 imagens.

Em **PDFs → Como usar o PDF**, escolher páginas na galeria, arquivo para download ou as duas opções. Cada PDF pode ter até **40 MB**. Até **5 PDFs para download** por trabalho; PDFs para download podem ter até 500 páginas. Cada página importada ocupa uma posição da galeria e pode ter largura, alinhamento e ordem ajustados no editor existente. A conversão ocorre no navegador, uma página por vez, sem executar ações, links ou scripts do PDF. PDFs com senha precisam ser exportados sem senha. **Cancelar preparação** descarta a importação corrente. O trabalho só pode ser publicado com uma imagem de capa; uma página importada pode ser escolhida.

Arquivos acima de 6 MiB usam upload retomável TUS com blocos de 6 MiB, progresso e tentativas automáticas. Se o envio falhar, manter a aba aberta e salvar novamente permite retomar o mesmo arquivo sem reiniciar os anteriores. Fechar o editor ou encerrar a sessão cancela a transferência. Não há armazenamento persistente dos identificadores de retomada no dispositivo.

Instalações existentes precisam aplicar `supabase/migrations/20261210103752_larger_media_and_pdf_documents.sql` antes de publicar o novo código. Ela adiciona `projects.documents` opcional e o bucket privado `portfolio-documents` (somente `application/pdf`, 40 MiB), com escrita restrita à allowlist e leitura de visitante somente para anexos referenciados por trabalhos publicados. Novas instalações já incluem essas regras em `schema.sql`. O bucket de imagens e os trabalhos existentes mantêm seus limites e layout.

A publicação copia os PDFs publicados para `published/documents/<sha256>.pdf`, verifica formato, tamanho e integridade e fornece links explícitos **Baixar PDF**. Não incorpora o PDF em iframe nem carrega o arquivo antes do clique. O download preserva o original; validação de formato não é análise antivírus. As imagens e os PDFs compartilham o limite de 512 MiB da cópia estática. Uma exportação incompleta preserva a última publicação verificada. Anexos vazios mantêm o identificador das publicações antigas e as cópias anteriores de imagens continuam restauráveis. Anexos retirados deixam o site na próxima publicação completa; cópias já baixadas pelo visitante não podem ser revogadas.

### Publicação estática e indisponibilidade do Supabase

O workflow **Publicar portfólio** restaura a última cópia completa, consulta o Supabase com a chave publicável (sem sessão de administrador), baixa somente imagens referenciadas por trabalhos publicados e confirma que a seleção não mudou durante a exportação. Os layouts e a ordem são preservados. O arquivo público usa uma lista explícita de campos e imagens locais verificadas por SHA-256; não inclui rascunhos, contas, tokens, URLs assinadas ou colunas internas.

A cópia fica como um arquivo público na release `portfolio-published`, com verificação de integridade, sem commits de imagens novas no histórico do código. O ponteiro só muda após completar o upload; arquivos de versões anteriores são removidos. `public/published/` é gerado e ignorado pelo Git. Nunca substituir uma cópia válida por dados parciais ou pelos seis trabalhos de demonstração.

Cada push em `main` ou execução manual de **Actions → Publicar portfólio → Run workflow** tenta atualizar a publicação. A sincronização automática a cada 15 minutos foi autorizada em 16/11/2026, separadamente da rotina de saúde. Ela consulta somente os trabalhos publicados e encerra sem baixar imagens ou reconstruir o site se não houver mudança ou o banco estiver indisponível. Os horários do GitHub Actions podem atrasar; em repositórios públicos, rotinas podem ser desativadas após 60 dias sem atividade e precisam ser reativadas pelo proprietário. A execução manual continua disponível.

O painel distingue trabalhos salvos de alterações já entregues no site. O intervalo programado de 15 minutos não é um prazo de entrega: atrasos do GitHub podem ser de horas. A publicação ao salvar descrita abaixo envia o pedido diretamente quando está ativada. **Atualizar status** confere a versão entregue. Enquanto há mudanças pendentes, **Publicar sem esperar a sincronização** também explica como uma conta autorizada pode executar **Run workflow** na branch `main`. Não é necessário reenviar as imagens. **Salvar como rascunho**, excluir, reordenar e mudar imagens passam a valer no site ao concluir a próxima publicação completa.

### Publicação ao salvar: ativação única

O botão **Salvar e publicar** solicita a publicação depois da gravação, inclusive quando o trabalho já coincide com a versão pública. Assim é possível repetir ou testar a publicação sem alterar um trabalho. O painel também retoma alterações públicas pendentes ao abrir a lista, usando a Edge Function `publish-portfolio`. A função valida o JWT no servidor e exige a allowlist administrativa. Ela só pode executar o workflow `pages.yml` na branch `main` deste repositório. O token do GitHub fica exclusivamente nos secrets da função; não entra no navegador, banco, filas HTTP, logs ou cópia pública. A consulta de status não cria builds. Pedidos iguais são agrupados por uma reserva curta e há um limite de 240 pedidos por dia no horário de Brasília.

A instalação usa `supabase/migrations/20261209202805_harden_publication_transport.sql` e os arquivos em `supabase/functions/publish-portfolio/`, com `verify_jwt=true`. Essa migração também remove o transporte HTTP anterior, que não chegou a receber uma credencial. Em uma instalação nova sobre `schema.sql`, ela funciona sem `pg_net` ou Vault. Não altera os trabalhos, imagens, contas ou regras de acesso existentes.

Para ativar em produção:

1. Na conta GitHub `rafadorn`, criar um **fine-grained personal access token** com acesso somente ao repositório `camylle-teske`. Em **Repository permissions**, permitir apenas **Actions: Read and write**, além da leitura de metadados obrigatória. Não conceder escrita de código ou administração. [Criar token com proprietário, permissão e validade de 90 dias sugeridos](https://github.com/settings/personal-access-tokens/new?name=Camy%20publicacao&target_name=rafadorn&actions=write&expires_in=90). Conferir manualmente a seleção do único repositório antes de gerar.
2. No projeto Supabase, abrir **Edge Functions → Secrets** e cadastrar **CAMY_GITHUB_PUBLISH_TOKEN** com o token como valor. [Abrir secrets da função](https://supabase.com/dashboard/project/wpkomwvtopxsbfmljdmz/functions/secrets). Não usar variáveis `VITE_`, commits, o chat ou campos do painel para guardar esse valor.
3. Recarregar o painel e salvar uma alteração pública. O aviso deve mostrar **Publicação solicitada** e depois **Site atualizado**. Conferir uma execução `workflow_dispatch` em Actions e o trabalho no site. O painel confere o resultado a cada 15 segundos por até cerca de dez minutos; **Atualizar status** permite conferir novamente. **Publicar agora** permite repetir um pedido que falhou.

Sem esse secret, o painel informa que a ativação está pendente e mantém o agendamento e a publicação manual anteriores. O disparo ao salvar remove a espera pelo agendamento, mas ainda depende da fila e do tempo de build/deploy do GitHub. Se o painel fechar antes do pedido, a próxima abertura ou a sincronização programada pode retomá-lo. Tokens com validade precisam ser renovados antes de expirar; uma revogação/expiração não apaga o trabalho salvo nem derruba a última versão pública. Esta autorização é diferente da conexão do GitHub usada pelo assistente na conversa.

O passo de conferência registra um aviso quando não consegue ler a fonte, incluindo apenas o código HTTP se disponível. Esse caso é diferente de conteúdo inalterado e preserva a publicação atual; corpos de resposta, URLs assinadas e credenciais não entram no diagnóstico.

Se o Supabase estiver pausado ou a exportação falhar, a última cópia íntegra continua sendo publicada, inclusive em mudanças de código. Sem cópia válida, o pipeline falha e preserva o site anterior. Login, edição e estatísticas ainda dependem do Supabase. A cópia pública não é um backup dos rascunhos, contas ou originais privados.

## O que já está preparado

- Login com e-mail/senha e recuperação de senha.
- Criar, editar, excluir e ordenar trabalhos.
- Enviar JPG, PNG e WebP, escolher capa e ordenar a galeria.
- Salvar rascunho, publicar e retirar um trabalho do portfólio.
- Capa única ou três primeiras imagens lado a lado.
- Grade e páginas geradas a partir dos trabalhos publicados, com imagens locais e layouts preservados.
- Importar os seis projetos iniciais pelo próprio painel.
- Publicação automática pelo GitHub Actions e suporte a domínio próprio.

**Estado:** site e painel publicados pelo GitHub Pages em `camylle-teske.com.br`. O usuário confirmou a ativação de HTTPS e o recebimento do e-mail de recuperação. O projeto Supabase foi criado e a conta da Camy foi liberada pelo usuário. A configuração contém somente URL e chave publicável. O repositório é [rafadorn/camylle-teske](https://github.com/rafadorn/camylle-teske). Os testes locais usam um banco e um contrato de API isolados; não comprovam as permissões da instância real, que este ambiente não consegue consultar. A revisão de produção usa a consulta somente leitura `supabase/security-check.sql` e as instruções em `SECURITY.md`.

- [Abrir portfólio](https://camylle-teske.com.br/)
- [Abrir painel da Camy](https://camylle-teske.com.br/admin/)

## Ativação única

### 1. Supabase

1. Criar um projeto dedicado em [Supabase](https://supabase.com/dashboard). Guardar a senha do banco no gerenciador de senhas de vocês.
2. No **SQL Editor**, executar o conteúdo de `supabase/schema.sql`.
3. Em **Authentication > Users**, criar a conta da Camy com e-mail confirmado e senha. Desabilitar cadastro público em **Authentication > Sign In / Providers**. O painel não oferece cadastro.
4. Copiar o UUID dessa conta e executar no SQL Editor:

   ```sql
   insert into private.portfolio_admins (user_id)
   values ('UUID-DA-CONTA-DA-CAMY')
   on conflict do nothing;
   ```

5. A URL e a chave **Publishable** (`sb_publishable_...`) da Camy já estão em `supabase/public-config.json`. Para outra instância, atualizar esse arquivo ou fornecer o par de variáveis de ambiente. A chave `anon` legada também funciona. Não usar `service_role` ou `sb_secret_...` no site.
6. Em **Authentication > URL Configuration**, definir **Site URL** como `https://camylle-teske.com.br/` e adicionar o endereço exato da recuperação de senha a **Redirect URLs**:
   - Sem domínio: `https://rafadorn.github.io/camylle-teske/admin/?senha=alterar`
   - Com domínio: `https://camylle-teske.com.br/admin/?senha=alterar`
7. Verificar o envio dos e-mails de recuperação. Para entrega regular em produção, configurar SMTP próprio conforme a [documentação de e-mail do Supabase](https://supabase.com/docs/guides/auth/auth-smtp).

As regras do banco liberam edição apenas aos UUIDs explicitamente cadastrados. Um visitante autenticado não ganha permissão. O bucket de novas imagens é privado; somente imagens referenciadas por projetos publicados recebem URLs de leitura temporárias. A interface pede URLs com cinco minutos de validade, mas esse prazo é um parâmetro do cliente, não um teto imposto pelas regras do banco. Links já emitidos podem continuar acessíveis até expirar, e um visitante pode pedir validade maior enquanto a imagem está publicada. Retirar um trabalho do ar impede novas leituras autorizadas pelas regras, mas não recolhe cópias já baixadas. As imagens originais continuam públicas no repositório.

### 2. GitHub Pages

1. Criar um repositório chamado `camylle-teske` e subir este projeto para a branch `main`, incluindo `.github/workflows/pages.yml` e `package-lock.json`. Não subir `.env.local`, `node_modules` nem `test-results`.
2. Em **Settings > Pages > Build and deployment**, escolher **GitHub Actions**.
3. A conexão do Supabase já está configurada no projeto; não é necessário copiar as chaves novamente. Para substituir a conexão em outro ambiente, é possível definir o par em **Settings > Secrets and variables > Actions > Variables**:

   | Variável | Valor |
   | --- | --- |
   | `VITE_SUPABASE_URL` | URL do projeto Supabase |
   | `VITE_SUPABASE_PUBLISHABLE_KEY` | Chave publicável ou anon |

4. Em **Actions**, executar **Publicar portfólio**. As próximas alterações na branch `main` publicam automaticamente. O caminho base é calculado pela configuração do Pages.
5. Abrir `/admin/`, entrar com a conta da Camy e clicar **Importar os 6 trabalhos preparados**. A importação envia as dez imagens e grava os seis projetos no banco; não altera arquivos já existentes com o mesmo ID. Se a conexão interromper a importação, a tela permite continuar com os projetos restantes.

O [GitHub Pages](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/about-custom-domains-and-github-pages) está disponível para repositórios públicos no GitHub Free; repositórios privados exigem um plano compatível. Não tornar um repositório privado público sem decidir isso com vocês.

### 3. Domínio próprio

O domínio do portfólio é **camylle-teske.com.br**. Para conectá-lo ao GitHub Pages, configurar o domínio no GitHub, os registros DNS no Registro.br e as URLs de autenticação no Supabase.

1. Verificar a propriedade do domínio nas configurações de Pages do GitHub.
2. No repositório, ir a **Settings > Pages > Custom domain**, adicionar `camylle-teske.com.br` e salvar antes de configurar o DNS.
3. No painel DNS do registrador, adicionar os quatro registros A para o domínio raiz:

   | Nome | Tipo | Valor |
   | --- | --- | --- |
   | (vazio) | A | `185.199.108.153` |
   | (vazio) | A | `185.199.109.153` |
   | (vazio) | A | `185.199.110.153` |
   | (vazio) | A | `185.199.111.153` |
   | `www` | CNAME | `rafadorn.github.io` |

   No editor DNS do Registro.br, deixar o campo Nome vazio nas quatro entradas A: o caractere `@` não é aceito. No CNAME, usar `www` como Nome e `rafadorn.github.io` como valor, sem `https://` e sem o nome do repositório. Se a zona estiver em transição, aguardar sua liberação antes de adicionar as entradas.
4. Depois de salvar o domínio no Pages, iniciar uma nova execução em **Actions > Publicar portfólio > Run workflow**. O workflow calcula o caminho base `/` automaticamente. Uma nova execução usa seus próprios artefatos; reexecutar o build de uma execução já concluída pode gerar artefatos duplicados e impedir o deploy.
5. Após a verificação do DNS, habilitar **Enforce HTTPS** no Pages.
6. Em **Supabase > Authentication > URL Configuration**, usar `https://camylle-teske.com.br/` como **Site URL** e adicionar `https://camylle-teske.com.br/admin/?senha=alterar` em **Redirect URLs**. Testar o login e a recuperação de senha no domínio novo.

Com o domínio raiz configurado, o GitHub pode redirecionar `www` para o endereço sem `www`. Não é necessário comprar hospedagem junto com o domínio para esta estrutura.

Referência para os valores DNS: [documentação oficial do GitHub Pages](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).

## Uso da Camy

### Disposição aprovada

A capa fica em `/`, o catálogo em `/projetos/`, o Sobre em `/sobre/` e o Contato em `/contato/`. Os links antigos de trabalhos e a rota dinâmica `/projeto/?trabalho=...` continuam disponíveis. A composição se repete a cada seis projetos e se adapta a grupos menores, rascunhos e novas publicações. O painel mantém seu visual e seus controles anteriores.

### Estatísticas e preferências de privacidade

O site pede autorização antes de enviar estatísticas. **Aceitar estatísticas** e
**Recusar** têm o mesmo destaque; o rodapé permite mudar a escolha depois. A
preferência é salva em `localStorage` como `accepted` ou `refused`, sem criar ID
de visitante nem cookie de rastreamento. Sem autorização, não há requisição ao
coletor. Login e a área `/admin/` ficam fora da contagem.

No painel, abrir **Estatísticas de acesso** para consultar hoje, os últimos sete
e trinta dias, páginas mais acessadas e totais por dia. São visualizações de
páginas autorizadas, não pessoas únicas. Não há histórico anterior à ativação;
visitantes que recusam não entram nos totais.

O coletor `record-portfolio-view` valida origem, chave publicável, consentimento
e caminho canônico. Não recebe parâmetros da URL, fragmentos, referrer, sessão
de login ou identificador de visitante no payload. Nunca encaminha IP ou
User-Agent ao banco. A Edge Function recebe as credenciais de servidor somente
pelas variáveis automáticas do Supabase; nenhuma chave privilegiada vai ao site.
Os provedores podem processar metadados técnicos de conexão fora deste relatório,
conforme descrito na página `/privacidade/`.

As tabelas `private.portfolio_daily_views` e `private.portfolio_analytics_budget`
guardam, respectivamente, totais por dia/página (relatórios de até 365 dias) e um limite global
por minuto (janela de dois minutos, limpa na próxima coleta). Não há tabela de visitas individuais. A limpeza das contagens antigas ocorre
a cada nova coleta; não há um agendamento de limpeza.
RLS e permissões impedem leitura pública, escrita direta do visitante e leitura
por contas fora da lista de administradores. A gravação é `SECURITY INVOKER`,
executável apenas por `service_role`, e valida novamente as páginas publicadas.

Para uma instalação nova, executar primeiro `supabase/schema.sql`, depois a
migração `privacy_analytics` em `supabase/migrations/`, e publicar a função em
`supabase/functions/record-portfolio-view`. Ela usa `verify_jwt = false` porque
verifica a chave publicável no próprio código, compatível com `sb_publishable_`.
Não há mudança de plano ou novo agendamento. Os limites normais do Supabase
continuam aplicáveis.

O pipeline de publicação executa `scripts/check-analytics.mjs`: `HEAD` verifica
coletor e RPC sem criar um acesso; requisições sem consentimento e chamadas
anônimas às funções privilegiadas precisam ser rejeitadas. Esse teste não deve
ser usado como contagem de visita nem como substituto da checagem de saúde dos
trabalhos publicados.

### Navegar pelo site e pelo painel

O menu **Início** volta à capa. Os botões **Voltar / Avançar** indicam o destino nas páginas e permitem passar entre trabalhos publicados. No painel, **Início do painel** retorna à lista, e o editor permite abrir o trabalho anterior ou seguinte. Sair de uma edição sem salvar pede confirmação.

### Montar o layout pelo painel

Em **Trabalhos > Montar layout da grade**, arrastar as capas ou usar **Antes / Depois**, escolher pequena, larga, alta, destaque ou largura inteira e conferir a prévia de celular. **Salvar layout da grade** aplica ordem e tamanhos juntos; sair sem salvar descarta a montagem. Rascunhos ficam fora da prévia pública. **Usar tamanhos automáticos** recupera a composição aprovada sem mudar a ordem escolhida.

Em **Editar trabalho > Imagens > Montar layout das imagens**, a montagem abre em uma área ampla. Clicar na foto ou na miniatura seleciona a imagem; os botões de tamanho e alinhamento mudam a prévia imediatamente. Arrastar na montagem ou usar **Antes / Depois** reorganiza as imagens. **Uma / Duas / Três por linha** aplica uma organização inicial ao conjunto, e a prévia de celular mostra a coluna única. **Voltar aos dados do trabalho** preserva a montagem em edição; os botões de salvar do trabalho a aplicam ao site. Abrir a prévia ou trocar seu dispositivo não altera os dados.

Nos controles da lista de imagens, cada imagem tem largura inteira, metade ou um terço e alinhamento na sequência, à esquerda, ao centro ou à direita. A prévia aparece abaixo dos controles. Arrastar ou usar **Subir / Descer** muda a ordem da galeria; a escolha da capa é independente. **Salvar como rascunho** ou **Salvar e manter publicado** guarda essa montagem. A disposição automática existente é preservada até editar esses controles, e pode ser restaurada pelo botão da prévia. No celular, as imagens ficam em uma coluna para continuar legíveis.

As escolhas são valores predefinidos, sem HTML, CSS ou scripts enviados pelo painel. A migração `visual_layout_editor` adiciona somente metadados de apresentação e uma gravação atômica sob as regras de administrador existentes. Uma aba antiga precisa atualizar antes de sobrescrever uma versão mais recente. As prévias de rascunhos usam a sessão do administrador, não ficam salvas no navegador e desaparecem ao sair.

### Publicar e editar trabalhos

1. Acessar `https://DOMINIO/admin/` e entrar.
2. Clicar **Novo trabalho**.
3. Preencher título, categoria e descrição. O endereço é gerado pelo título.
4. Adicionar imagens, marcar a capa e ajustar a ordem com **Subir** / **Descer**.
5. Escolher **Salvar como rascunho** ou **Salvar e publicar**.

Para editar, clicar **Editar** na lista. Para retirar um projeto do ar, salvar como rascunho. Para ajustar a ordem do portfólio, usar **Subir** / **Descer** na lista.

As capas da versão estática abrem `/projetos/nome-do-projeto/`, gerado em cada publicação e utilizável sem JavaScript. A rota anterior `/projeto/?trabalho=nome-do-projeto` permanece compatível, lendo apenas o arquivo público local. Endereços de trabalhos retirados deixam de incluir seus textos e imagens na próxima publicação.

## Desenvolvimento

Requer Node.js 24 e npm.

```sh
npm ci
npm run snapshot:refresh
npm run dev
```

O projeto usa a configuração publicável em `supabase/public-config.json`. Para desenvolvimento com outro backend, copiar `.env.example` para `.env.local` e preencher as duas variáveis. Um override substitui o par inteiro; configurações incompletas ou chaves secretas bloqueiam o build.

Para um site de projeto no Pages, definir `VITE_BASE_PATH=/camylle-teske/`. Para um domínio próprio, usar `/`. O workflow calcula isso automaticamente; essa variável é para desenvolvimento ou builds manuais.

```sh
npm test
npm run build
npm run preview
```

Teste completo da interface (Chromium instalado; caminho configurável por `CHROMIUM_PATH`):

```sh
npm run test:browser
TEST_BASE_PATH=/camylle-teske/ npm run test:browser
```

Os testes de segurança executam o SQL em Postgres via PGlite, com papéis anon/authenticated e identidade simulada. Verificam leitura pública, isolamento de rascunhos e mídias, bloqueio de usuários sem permissão, escrita, publicação, retirada do ar, exclusão, ordenação e a consulta de auditoria. Os testes de navegador geram um bundle de produção separado com um contrato controlado do Supabase. Verificam CSP, bloqueio do painel em HTTP, menus, contato, recuperação, saída entre abas e telas de 320, 390 e 430 pixels. A configuração de teste nunca é publicada. A ativação final deve confirmar os fluxos na instância real do Supabase.

Os dados de edição e originais ficam no Supabase; uma cópia somente do conteúdo publicado fica no GitHub. Fazer backup separado do banco e do armazenamento privado. Os limites e condições dos serviços devem ser conferidos nas contas de vocês.

Os trabalhos e fotografias pertencem a Camylle Teske. A fonte DM Sans acompanha sua licença OFL em `public/fonts/OFL-dm-sans.txt`.
