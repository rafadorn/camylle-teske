# Segurança do portfólio e do painel

## Proteções implementadas

- O GitHub Pages fornece HTTPS. Manter **Enforce HTTPS** ativo.
- O painel bloqueia login e edição em HTTP fora do desenvolvimento local e oferece a versão HTTPS.
- O cliente em uma origem HTTP de produção não restaura, persiste nem renova sessões e não consome tokens de recuperação.
- As páginas usam Content Security Policy com scripts, estilos e workers locais e conexões apenas para as origens do Supabase configurado (API e armazenamento direto). Scripts inline, objetos e formulários para outra origem são bloqueados. A política é enviada por meta HTML; ela não substitui todos os cabeçalhos HTTP de segurança nem fornece `frame-ancestors`.
- RLS exige uma conta autorizada para editar. O bucket de novas imagens é privado e rascunhos nunca publicados não têm acesso público nas políticas fornecidas.
- Textos e nomes de downloads são escapados antes de entrar no HTML. JPG, PNG e WebP de origem podem ter até 50 MiB; acima de 8 MiB são decodificados e convertidos no navegador, com limite de dimensões, antes de enviar uma versão de até 8 MiB ao bucket de imagens.
- PDFs de até 40 MiB ficam no bucket privado `portfolio-documents`, restrito a `application/pdf`, com caminhos limitados ao ID do trabalho. A coluna de anexos valida tipo, nome, tamanho, caminhos e máximo de cinco arquivos. Visitantes só podem ler anexos referenciados por trabalhos publicados; arquivos soltos e rascunhos permanecem privados.
- PDF.js é carregado somente no painel. Apenas a CSP do painel permite WebAssembly dos decodificadores locais; avaliação de JavaScript continua bloqueada. A conversão usa worker local, desativa avaliação dinâmica, XFA e anotações, limita páginas/dimensões e descarta a importação corrente ao cancelar. O PDF original pode ser oferecido por link de download, sem iframe/objeto no site. Verificação de formato e integridade não substitui antivírus.
- Arquivos maiores usam TUS em blocos de 6 MiB. Cada requisição obtém o JWT vigente e só o envia ao endpoint de armazenamento esperado. Retomadas não persistem identificadores de arquivo no dispositivo. Sair ou fechar o editor interrompe as transferências.
- A saída ou expiração da sessão remove o editor. Erros de autenticação e recuperação liberam os controles para tentar novamente.
- O build rejeita chaves secretas. A chave publicável do Supabase é intencionalmente pública.
- O CI usa Actions com versões fixadas por SHA. O job de build pode gravar a cópia pública na release do repositório; somente o deploy tem permissão de publicar no Pages. O `GITHUB_TOKEN` temporário é fornecido apenas às etapas de arquivo, nunca ao navegador ou ao exportador do Supabase. Auditoria de dependências de produção, testes e build precedem a publicação.
- A versão pública usa apenas o arquivo e as imagens locais da última publicação completa. A exportação lê explicitamente trabalhos com `status=published` sob o papel público, projeta campos permitidos, limita formatos/tamanhos e confirma novamente a versão antes de trocar a cópia. Falha parcial preserva a cópia anterior. Downloads de imagens e arquivos públicos não recebem tokens do GitHub nem credenciais de sessão.
- O arquivo da release só pode conter JSON validado, imagens e PDFs de nomes SHA-256; links, travessia de diretórios, arquivos extras e tamanhos excessivos são rejeitados antes de extração. O hash do arquivo é verificado antes da restauração. Cada PDF precisa coincidir com o tamanho de seu registro e o hash local. O total estático continua limitado a 512 MiB.
- A publicação ao salvar usa `publish-portfolio` com verificação de JWT, confirmação da sessão no Auth e a allowlist do banco. O único destino é o workflow do portfólio na branch `main`. A credencial fine-grained do GitHub é um secret do servidor, sem acesso pelo navegador ou RPCs. O banco guarda somente versão, reserva, horário e orçamento de pedidos, protegidos por RLS. A função privada que administra essas reservas verifica a conta autorizada e é coberta por `security-check.sql`. A função pública é `SECURITY INVOKER`.

## Confirmar nas contas de produção

Os testes locais não confirmam que o SQL aplicado em produção continua igual ao arquivo do repositório. Usar a integração Supabase ou o SQL Editor para conferir o projeto correto, sem consultar credenciais ou conteúdo privado.

1. No SQL Editor do projeto correto, executar **somente** `supabase/security-check.sql`. A transação é de leitura e retorna verificações agregadas, sem projetos, tokens, senhas ou UUIDs de usuários. Investigar os resultados `AUSENTE`, `DIVERGENTE` e `REVISAR`; uma policy adicional pode ampliar acesso. Não apagar policies automaticamente.
2. Confirmar **Authentication → Sign In / Providers → Allow new users to sign up** desativado. O painel não oferece cadastro; usuários comuns continuam sem permissão pelas regras RLS.
3. Confirmar **Site URL** `https://camylle-teske.com.br/` e o retorno exato `https://camylle-teske.com.br/admin/?senha=alterar`. Evitar curingas abrangentes em produção.
4. Entrar com a conta da Camy, salvar um rascunho e verificar em uma janela anônima que ele não aparece. Conferir publicação, retirada do ar e recuperação de senha.
5. Ativar autenticação em duas etapas nas contas administrativas do GitHub, Supabase, Registro.br e e-mail. A interface da Camy ainda usa e-mail/senha: segundo fator no painel exige uma implementação e cadastro próprios, não é fornecido pela opção de 2FA do dashboard.
6. Usar senhas exclusivas. Em computador compartilhado, clicar **Sair**; fechar a aba não encerra a sessão.
7. Configurar backup/exportação **do banco e do armazenamento**, e verificar a restauração. O GitHub guarda código e imagens originais; os novos trabalhos e uploads ficam no Supabase.

## Limites de privacidade

Um trabalho público e suas imagens podem ser copiados. Despublicar bloqueia novas leituras no banco e armazenamento conforme as políticas, mas a retirada da cópia estática só ocorre na próxima publicação completa. Durante uma indisponibilidade do banco, o site continua exibindo a última publicação. A exportação remove mídias não referenciadas e o cache do GitHub remove os arquivos anteriores; cópias baixadas, caches de visitantes e URLs anteriormente assinadas não podem ser recolhidos. Os originais incluídos neste repositório sempre foram públicos.

Imagens de até 8 MiB e PDFs para download preservam o arquivo original, inclusive metadados que ele contenha. Imagens maiores e páginas importadas são convertidas pelo navegador, podendo perder metadados, animação ou diferenças de cor do original. Antes de publicar arquivos pessoais, conferir localização e demais dados pessoais de EXIF/PDF. O painel não promete anonimização dos arquivos.

## Verificação e manutenção

Rodar `npm test`, `npm run test:browser` e `npm audit`. O navegador usa uma API simulada para testar falhas e permissões na interface; os testes SQL validam as regras em um banco local. Atualizar dependências e SHAs de Actions em alterações revisadas, mantendo o lockfile.

Caso uma senha ou chave **secreta** seja exposta, revogá-la no provedor e encerrar sessões afetadas. Apagar um arquivo do último commit não remove uma credencial do histórico. A chave `sb_publishable_...` não é uma chave secreta e não deve ser usada como mecanismo de controle de acesso.
