# INSTITUTOVET AI

Central de inteligência artificial do InstitutoVet: OpenAI (ChatGPT), Google Gemini e Anthropic Claude num único painel.

## O que esta etapa entrega

| Parte | Situação |
|---|---|
| Backend Node.js + TypeScript (Fastify) | ✅ |
| Banco PostgreSQL com migrações versionadas | ✅ |
| Login administrativo (sessão em cookie httpOnly, bloqueio após 10 tentativas) | ✅ |
| Permissões individuais por usuário + superadministrador | ✅ |
| Auditoria de todas as ações e alterações (antes/depois) | ✅ |
| Conectores oficiais: OpenAI, Gemini, Claude (chaves só no backend) | ✅ |
| Teste de conexão real de cada IA + lista de modelos liberados para a chave | ✅ |
| Console: enviar solicitação a uma IA escolhida | ✅ |
| Histórico completo de solicitações e respostas (tokens, tempo, erros) | ✅ |
| Painel com indicadores e gráfico (somente dados reais do banco) | ✅ |
| Agente diretor: planejamento, execução em paralelo, revisão cruzada, consolidação | ✅ |
| Backup automático verificado + restauração segura | ✅ |
| Central de conteúdo com fluxo de aprovação e SEO | ✅ |
| Artigos: produção em etapas com regras contra invenção de referências | ✅ |
| Testes automatizados (suíte em evolução; validar com `npm test`) | ⚠️ |

### Etapa 2 — agente diretor (modo colaborativo)

No **Console**, escolha **Colaborativo (agente diretor)**:

1. **Planejamento** — a IA diretora lê o pedido, escolhe quem participa (ou usa as que você marcou) e escreve uma tarefa específica para cada uma.
2. **Execução** — cada IA faz a sua parte, ao mesmo tempo.
3. **Revisão cruzada** — cada IA avalia o trabalho das outras (nota, pontos fortes, erros, o que falta).
4. **Consolidação** — a diretora junta tudo e entrega: resposta consolidada, recomendação final e pontos de atenção.

A tarefa roda em segundo plano (pode fechar a tela) e tudo fica no **Histórico**: o plano, cada contribuição, cada revisão e o resultado final.
Se uma IA falhar, as outras seguem; se a diretora falhar na consolidação, outra participante assume. Precisa de pelo menos duas IAs configuradas.

### Etapa 3 — backup automático e restauração

- **Automático:** com o sistema ligado, ele confere a cada 30 minutos se o último backup tem mais de 24 h; se tiver, faz um. Se o computador estava desligado no horário, o backup acontece assim que o sistema ligar.
- **Verificado:** cada backup é gerado com `pg_dump` (ferramenta oficial do PostgreSQL), relido com `pg_restore --list` e recebe um código SHA-256. Arquivo que não passa na verificação é registrado como falha.
- **Cópia extra (recomendada):** informe `BACKUP_COPY_DIR` no `.env` com uma pasta sincronizada (ex.: Google Drive) para ter uma cópia fora deste disco.
- **Retenção:** mantém os 14 backups automáticos mais recentes; os manuais nunca são apagados.
- **Painel → Backups:** situação, histórico e botão "Fazer backup agora". O Painel avisa se o backup atrasar.
- **Restaurar:** `RESTAURAR-BACKUP.bat` (desliga o sistema, lista os backups, confere a integridade, pede para digitar RESTAURAR, faz um backup de segurança do estado atual e restaura numa transação única: se falhar, nada muda).

O arquivo `.env` (chaves das IAs e senha do banco) **não** entra no backup do banco. Guarde uma cópia dele em lugar seguro. Em produção, configure `TRUST_PROXY` apenas com os IPs/CIDRs do proxy reverso confiável; não use `0.0.0.0/0`.

### Etapa 4 — Central de Conteúdo com aprovação

Menu **Conteúdos**. Um conteúdo (artigo, página de curso, página de eBook, post) nasce do zero ou de uma resposta das IAs
(botão **Criar conteúdo** no Console, no Histórico e no resultado de uma tarefa colaborativa) e segue o fluxo:

`rascunho → em revisão → aprovado → publicado` (com **pedir ajustes** e **recusar**, que exigem observação)

- Aprovar exige marcar que fatos, doses, indicações e referências foram conferidos.
- Quem não é superadministrador não aprova o próprio envio.
- Editar algo aprovado ou publicado anula a aprovação e volta para rascunho.
- Toda edição gera uma versão guardada; duas pessoas não sobrescrevem uma à outra.
- Painel de SEO: título (até 60), meta descrição (120–160), palavra-chave, endereço, resumo, verificação automática e **Sugerir com IA**.
- Conteúdo aprovado sai como arquivo **Markdown** (com os campos de SEO no cabeçalho) ou HTML. A publicação automática no site vem numa etapa futura.
- Permissões novas: `content.edit` (criar/editar/enviar) e `content.approve` (aprovar/recusar/publicar).

### Etapa 5 — Artigos (produção em etapas)

Menu **Artigos**. Quatro roteiros: **artigo de revisão**, **relato de caso clínico**, **artigo para tutores** e **resumo comentado de estudo**.
Cada um roda uma linha de produção em sequência, cada etapa com a IA que você escolher:

`pesquisa e esboço → redação → revisão crítica → versão final`

- As IAs **não podem inventar referências**: só citam as que você informar. O que precisa de fonte sai como `[FONTE NECESSÁRIA]`; toda dose, como `[CONFERIR DOSE]`.
- Se a IA de uma etapa falhar, outra configurada assume; se mesmo assim falhar, a produção para (as etapas dependem umas das outras).
- O resultado entra como **rascunho** na Central de Conteúdo, com a lista **"Conferir antes de aprovar"** (uso interno).
- **Nenhum conteúdo pode ser aprovado enquanto o texto tiver `[FONTE NECESSÁRIA]` ou `[CONFERIR DOSE]`**: cada ponto é conferido, corrigido e a marcação apagada.

### Etapa 6 — Tendências veterinárias (pesquisa na internet)

Menu **Tendências**. Você informa a área, o foco opcional, o público e o período (30 dias, 3 meses ou 12 meses).
As IAs escolhidas pesquisam **ao mesmo tempo**, cada uma com a **busca oficial do seu fornecedor**:

| IA | Ferramenta de busca usada |
|---|---|
| ChatGPT | `web_search` da Responses API |
| Gemini | Google Search (grounding) |
| Claude | `web_search_20250305` (até 6 buscas, continua sozinho se a API pausar) |

Depois, uma IA (sem busca) consolida tudo num relatório. Cada tendência traz descrição, por que está em alta, **nível de evidência** (forte, moderada, fraca ou sinal de mercado), relevância para o Brasil, ideias de artigo, curso e post, e as **fontes clicáveis**.

Como o sistema evita fontes inventadas:
- os links vêm dos **metadados de citação das APIs**, nunca do texto que a IA escreve;
- a IA que consolida só pode apontar fontes por código (S1, S2…). Códigos inexistentes são descartados, e **tendências sem nenhuma fonte válida saem do relatório** (com aviso);
- "Encontrada por" é calculado pelo sistema a partir das fontes, não declarado pela IA;
- os links temporários do Google são convertidos no endereço real da página.

Se uma IA falhar ou responder sem fontes, as outras seguem (com aviso). Se a consolidação falhar, outra IA tenta uma vez.
O botão **"Produzir artigo sobre isto"** abre o roteiro de artigo de revisão com tema, foco e as páginas em "Referências". Confira cada uma e, de preferência, troque pela referência científica original.

### Etapa 7 — Cursos e eBooks

Menu **Cursos e eBooks**. Cadastro com os **dados reais** de cada produto:
- **Curso:** título, professores, resumo, público, o que se aprende, programa, diferenciais, modalidade, carga horária, data, local e certificado.
- **eBook:** autores, sumário, páginas, formatos e ISBN.
- **Ambos:** preço, condição de pagamento e link de venda, mais notas internas, que **nunca vão para as IAs**.

Situações: em preparação, à venda e arquivado. Há controle de versão e tudo fica na auditoria. A nova permissão é **"Cadastrar e editar cursos e eBooks"**.

**Gerar com IA** escreve, a partir da ficha salva, um destes textos: página de vendas, descrição curta, e-mail de divulgação, posts (Instagram, LinkedIn e WhatsApp) ou perguntas frequentes. O resultado vira **rascunho na Central de Conteúdo**, ligado ao curso ou eBook.
- A IA **não pode inventar** depoimentos, número de alunos, avaliações, credenciamentos, garantias, bônus, descontos, condições de pagamento ou urgência ("últimas vagas"), nem prometer resultados.
- O que faltar na ficha sai como `[INFORMAÇÃO NECESSÁRIA: ...]`. Assim como `[FONTE NECESSÁRIA]` e `[CONFERIR DOSE]`, essa marcação **bloqueia a aprovação** (`src/lib/markers.ts`).

A integração com a plataforma de cursos e o sistema de vendas de eBooks (importar produtos, vendas e alunos) entra quando estiverem definidos.

### Etapa 8 — Marketing e redes sociais

Menu **Marketing**. É o calendário mensal de publicações nos canais Instagram, Facebook, LinkedIn, YouTube, TikTok, WhatsApp, e-mail, blog e outro. Cada post passa pelas situações **ideia → em produção → pronto → publicado**, ou **cancelado**.

- **Planejar com IA:** você informa o período (até 2 meses), quantos posts por semana em cada canal e os objetivos. A IA sugere temas, datas, formatos e abordagens, apoiados no material que já existe no sistema: cursos e eBooks cadastrados, tendências pesquisadas (com fontes) e artigos aprovados. Ela não traz fatos novos. O sistema descarta sugestões fora do período, em canais não pedidos, acima da quantidade pedida ou de divulgação de curso depois do início dele. Tudo entra como **ideia**.
- **Gerar texto com IA:** cada post vira um rascunho na Central de Conteúdo. A IA usa como fonte de fatos **só o material de base ligado ao post** e segue as marcações [FONTE NECESSÁRIA], [CONFERIR DOSE] e [INFORMAÇÃO NECESSÁRIA].
- **Regra de aprovação:** um post só pode ser marcado como **pronto** ou **publicado** com o texto **aprovado**. Para "publicado", é preciso informar o endereço do post. Tudo fica na auditoria. A nova permissão é **"Planejar o calendário de marketing e redes sociais"**.
- **Publicação:** é feita por você em cada rede. A publicação automática exige conectar cada rede, numa etapa futura.

### Etapa 9 — Relatórios gerenciais

Menu **Relatórios** (permissão **"Ver relatórios gerenciais"**). Escolha o período (este mês, mês passado, últimos 30 ou 90 dias, ou datas livres). Os números são comparados com o período anterior de mesmo tamanho, e as datas seguem o horário de Brasília.

- **IAs:** solicitações, taxa de falha, tokens por modelo e por IA, latência, buscas na internet, erros mais frequentes e gráfico diário.
- **Custo estimado:** só para modelos com **preço informado por você** (US$ por 1 milhão de tokens, conforme a página de preços ou a fatura do fornecedor). Sem preço, o modelo fica fora da estimativa e o relatório avisa. As buscas na internet são cobradas à parte e também ficam de fora. Só quem gerencia os agentes de IA altera preços, e a alteração fica na auditoria.
- **Conteúdo:** criados por tipo, enviados, aprovados, ajustes pedidos, recusados, publicados e **tempo mediano até a aprovação**, contado do primeiro envio.
- **Marketing:** posts por canal, publicados e **atrasados** (data passada sem publicação).
- **Pesquisas, catálogo e equipe:** quantas ações, usos de IA, conteúdos e aprovações cada pessoa fez.
- **Exportar planilha (CSV),** que abre direto no Excel.
- **Resumo executivo com IA:** a IA recebe apenas os números do relatório, é instruída a não inventar dados nem afirmar causas, e o pedido fica no histórico.

### Etapa 10 — Integrações: Hotmart e Cloudflare Pages (teste de conexão)

Menu **Integrações** (permissão **"Testar e gerenciar integrações"**). As chaves ficam só no `.env`. O painel explica, passo a passo, onde criar cada uma.

- **Hotmart** (`HOTMART_CLIENT_ID`, `HOTMART_CLIENT_SECRET`, `HOTMART_BASIC`): autentica pela API oficial (OAuth client_credentials) e lê 1 venda do histórico. Guarda **só a estrutura** dos campos, nunca nomes, e-mails ou valores de compradores, para o módulo de vendas e inteligência comercial ser construído sobre o formato real.
- **Cloudflare Pages** (`CLOUDFLARE_API_TOKEN` com permissão de **leitura** do Pages e `CLOUDFLARE_ACCOUNT_ID`): lista os projetos do site e mostra **de onde vêm os arquivos** (repositório GitHub/GitLab ou envio direto) e a última publicação. Não altera nada.
- Cada teste fica registrado (resultado, data, quem testou) e na auditoria.

### Etapa 11 — Site e SEO (cópia com versões, auditoria e aprovação)

Menu **Site e SEO** (permissões **"Copiar o site, auditar SEO…"** e **"Aprovar alterações no site…"**). O site do InstitutoVet é publicado no Cloudflare Pages por **envio direto**, sem repositório; por isso o sistema guarda uma **cópia com versões** do site publicado (`SITE_URL`, padrão `https://institutovet-site.pages.dev`).

- **Copiar o site publicado**: lê as páginas públicas, CSS, scripts e imagens do mesmo domínio (segue links e o sitemap; limite de 400 arquivos/80 MB), anota links quebrados. Os arquivos ficam no banco, sem duplicar o que não mudou.
- **Auditoria de SEO** por página (título, meta descrição, H1, canonical, idioma, alt de imagens, conteúdo curto, títulos/descrições repetidos, robots.txt, sitemap.xml, links quebrados).
- **Sugestões da IA**: até 10 páginas por vez; a IA propõe título e descrição com base **só no texto da página**, e o sistema confere os limites de tamanho.
- **Aprovação**: cada alteração é aprovada ou recusada (com motivo). Quem propôs não aprova a própria alteração (exceto o superadministrador).
- **Nova versão**: as alterações aprovadas geram uma nova versão separada; a anterior continua intacta.
- **Pacote para publicar** (.zip): você envia no Cloudflare (Workers e Pages → institutovet-site → Criar implantação). O Cloudflare permite voltar à versão anterior com um clique. Nada é publicado automaticamente.
- O código das páginas é mostrado só como texto no painel (nunca executado).

### Etapa 12 — Inteligência comercial (vendas da Hotmart)

Menu **Inteligência comercial** (permissões **"Ver vendas e inteligência comercial"** e **"Importar vendas da Hotmart"**).

- **Importação** pela API oficial da Hotmart (histórico de vendas, todos os status, com paginação), até 3 anos por vez. Importar de novo só atualiza o que mudou (ex.: uma venda que virou reembolso). A importação roda em segundo plano e a tela acompanha.
- **Privacidade:** nome, e-mail, telefone e documentos dos compradores **não** são gravados. Fica só um código anônimo (HMAC do e-mail com o segredo do sistema) para contar clientes que voltam a comprar.
- **Indicadores** do período, com comparação com o período anterior: faturamento bruto, vendas pagas (aprovadas e completas), ticket médio, taxa de reembolso (reembolsos + chargebacks), compradores e quem já tinha comprado antes, taxas da Hotmart, pendentes e não concluídas; faturamento por mês; por produto (com CSV); por origem do link (`sck`/`src`); por forma de pagamento; todas as transações por status.
- **Produto ↔ catálogo:** cada produto da Hotmart pode ser ligado ao curso/eBook cadastrado em Cursos e eBooks.
- **Análise com IA:** a IA recebe só os números da tela (sem dados de compradores) e a resposta fica no Histórico.
- Os valores são o preço pago pelo comprador; comissões de afiliados e coprodutores não entram.

### Etapa 13 — Funil de matrículas

Menu **Funil de matrículas** (permissões **"Ver o funil…"**, **"Cadastrar e atualizar interessados"** e **"Exportar e anonimizar… (LGPD)"**). Ideia aproveitada do VetGrowth, reescrita para o InstitutoVet (interessados em cursos e livros, não tutores e pets).

- **Quadro por estágio**: Novo → Em contato → Proposta enviada → Matriculado / Não seguiu (com motivo obrigatório). Próxima ação com data; atrasadas aparecem em vermelho.
- **Cadastro** com telefone normalizado (+55DDDNÚMERO) e e-mail em minúsculas; o sistema **não deixa cadastrar a mesma pessoa duas vezes** e oferece o cadastro existente.
- **Ligado ao catálogo**: o interesse aponta para um item de Cursos e eBooks; indicadores de conversão por curso e por origem.
- **Mensagem sugerida pela IA**: usa só a ficha do curso e o histórico; recebe **só o primeiro nome** (sem telefone nem e-mail); lacunas viram [INFORMAÇÃO NECESSÁRIA]. Nada é enviado sozinho: copiar ou abrir no WhatsApp.
- **Matrícula pela Hotmart**: ligar o interessado ao código da transação importada marca como matriculado.
- **LGPD**: autorização de divulgação registrada com a origem (responder a quem pediu informação não depende dela); exportar todos os dados da pessoa (.json); anonimizar (apaga nome, contatos, anotações e histórico de texto, mantendo só o dado estatístico). A Auditoria nunca registra dados pessoais.

### Etapa 14 — WhatsApp com IA (API oficial da Meta)

Menu **WhatsApp** (permissões **"Ver as conversas do WhatsApp"** e **"Responder pelo WhatsApp"**).

- **Recebe** pelo webhook oficial (`/api/whatsapp/webhook`): confirmação `hub.challenge` e **assinatura HMAC-SHA256 conferida em cada mensagem** (sem o App Secret, recusa tudo). Mensagens repetidas pela Meta são ignoradas.
- **Cada pessoa que escreve entra no funil** (origem WhatsApp, sem autorização de divulgação). Números do Brasil com ou sem o nono dígito encontram o mesmo cadastro.
- **A IA sugere a resposta** com a ficha do curso e a conversa; **só envia quando alguém clica em Enviar**. Mensagem com [INFORMAÇÃO NECESSÁRIA] não é enviada.
- **Regras do WhatsApp respeitadas**: resposta livre só até 24 h depois da última mensagem da pessoa (depois disso a Meta exige modelo aprovado, ainda não implementado); quem escreve "parar"/"sair" deixa de receber e fica marcado como "não contatar" no funil (volta só se escrever de novo).
- Status de entrega (enviada, entregue, lida, falhou) atualizado pelo webhook; anonimizar o interessado apaga também a conversa.

**Para ligar (exige o sistema num servidor com HTTPS):**
1. No Meta for Developers, crie um app do tipo Empresa e adicione o produto **WhatsApp**; registre o número do InstitutoVet.
2. Em Configurações da empresa → Usuários do sistema, gere um **token permanente** com as permissões `whatsapp_business_messaging` e `whatsapp_business_management`.
3. Preencha no .env: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` (ID do número, não o número), `WHATSAPP_APP_SECRET` (Configurações do app → Básico) e `WHATSAPP_VERIFY_TOKEN` (uma frase longa que você inventa).
4. Em WhatsApp → Configuração, cadastre o webhook `https://SEU-DOMINIO/api/whatsapp/webhook` com o mesmo verify token e assine o campo **messages**.
5. Reinicie o sistema (REINICIAR.bat) e clique em **Testar conexão** na tela WhatsApp.

### AI Studio — semana 1: do tema ao roteiro aprovado

Menu **AI Studio** (permissões **"AI Studio: criar videoaulas…"**, **"…aprovar roteiros (professor)"** e **"…cadastrar professores…"**). Plano completo no documento "InstitutoVet AI Studio — Diagnóstico e plano de implementação".

- **Central de produção**: tema, curso, disciplina, professor, objetivos, duração (5 a 30 min ou personalizada), modalidade (A avatar, B quadro branco, C ilustrada, D híbrida), referências (viram R1, R2…) e material do professor (M1). Botão **GERAR VIDEOAULA**.
- **Agente central** (em segundo plano, retoma da etapa que falhou): 1 recebimento → 2 pesquisa com fontes (busca oficial; S1, S2…) → 3 plano de aula → 4 roteiro em capítulos e trechos (fala, tipo de visual, texto na tela, fórmula, fontes) → 5 revisão técnica por outra IA → 6 aprovação do professor. A IA de cada etapa é escolhida na tela (sugestão: Claude pesquisa e revisa, ChatGPT planeja e escreve). Resposta fora do formato: o sistema pede **uma** correção.
- **Conferência automática pelo próprio sistema** (não pela IA): marcações pendentes, **contas e unidades** escritas no roteiro (ex.: `10 mg/kg × 12 kg = 120 mg`, com conversão g/mg, mL/L, h/min), fontes citadas que não existem e duração estimada (140 palavras/min). Marcação pendente, conta errada ou fonte inexistente **impedem a aprovação**; problema de gravidade alta apontado pela revisão exige uma observação de quem aprova.
- **Versões**: o professor edita o roteiro trecho a trecho; cada salvamento é uma nova versão conferida de novo. A versão aprovada fica congelada. "Refazer" a partir de uma etapa mantém as versões anteriores.
- **Professores**: cadastro, cursos vinculados e **autorização de uso de imagem e voz** (onde está o termo e data). Sem autorização vigente não há avatar nem voz própria; revogar remove os dois do cadastro.
- **Custo**: soma dos tokens de todas as etapas, com os preços cadastrados em Relatórios.
- Próximas semanas: cenas e narração, imagens, quadro branco, avatar, montagem MP4, legendas e biblioteca.

Veja o roteiro no final.

---

## Instalação no Windows (passo a passo)

### 1. Programas necessários (uma vez só)

1. **Node.js 22 LTS ou mais novo** — https://nodejs.org (instalador "LTS"). Confira no PowerShell: `node -v`
2. **PostgreSQL 16** — https://www.postgresql.org/download/windows/ (instalador da EDB).
   Durante a instalação, anote a senha do usuário `postgres`.
   *(Alternativa: se tiver Docker Desktop, rode `docker compose up -d` na pasta do projeto.)*

### 2. Criar o banco

Abra o **SQL Shell (psql)** que veio com o PostgreSQL, entre como `postgres` e rode
(troque a senha por uma sua):

```sql
CREATE USER institutovet WITH PASSWORD 'troque-esta-senha';
CREATE DATABASE institutovet_ai OWNER institutovet;
```

### 3. Instalar o projeto

No PowerShell, dentro da pasta do projeto:

```powershell
npm install
copy apps\api\.env.example apps\api\.env
```

Abra `apps\api\.env` no Bloco de Notas e preencha:

- `DATABASE_URL` — com a senha que você criou no passo 2.
- `JWT_SECRET` — gere com:
  `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
- As chaves das IAs que já tiver (as outras podem ficar vazias):
  - OpenAI: https://platform.openai.com/api-keys
  - Gemini: https://aistudio.google.com/apikey
  - Claude: https://console.anthropic.com/settings/keys

### 4. Criar o banco de tabelas e o primeiro administrador

```powershell
npm run db:migrate
npm run admin:create
```

Não existe usuário ou senha padrão: o primeiro acesso nasce aqui.

Atalhos na pasta do projeto:
- `CRIAR-ADMIN.bat` — cria um superadministrador (se a criação falhar na instalação).
- `REDEFINIR-SENHA.bat` — mostra os usuários cadastrados e redefine a senha de um deles.
- `EDITAR-CHAVES.bat` — abre o `.env` no Bloco de Notas.
- `REINICIAR.bat` / `PARAR.bat` — religa ou desliga o sistema (necessário depois de mudar o `.env`).
- `RESTAURAR-BACKUP.bat` — restaura o banco a partir de um backup.
- `ATUALIZAR.bat` — depois de receber arquivos novos do sistema: desliga, instala dependências e religa.
- `DIAGNOSTICO.bat` — verifica Node.js, PostgreSQL, migrações, FFmpeg/SVG, pg_dump/pg_restore, provedores configurados e pastas de mídia/backup sem exibir chaves.

### 5. Rodar

Abra **dois** PowerShell na pasta do projeto:

```powershell
npm run dev:api      # backend em http://127.0.0.1:3333
```
```powershell
npm run dev:admin    # painel em http://localhost:5173
```

Acesse **http://localhost:5173**, entre e vá em **Agentes de IA → Testar conexão** para cada IA.
Depois use **Ver modelos disponíveis** para confirmar que o modelo do `.env` está liberado para a sua chave.

### 6. Testes automáticos (opcional)

Crie um banco separado só para testes (ele é **apagado** a cada execução):

```sql
CREATE DATABASE institutovet_ai_test OWNER institutovet;
```

```powershell
$env:TEST_DATABASE_URL="postgres://institutovet:SUA-SENHA@localhost:5432/institutovet_ai_test"
npm test
```

---

## Modelos de IA

Os modelos ficam no `.env` (`OPENAI_MODEL`, `GEMINI_MODEL`, `ANTHROPIC_MODEL`) e podem ser trocados sem mexer no código.
Padrões desta versão (conferidos nas páginas oficiais em 15/11/2026): `gpt-6.1-sol`, `gemini-3.7-flash`, `claude-sonnet-5-5`.
Se um modelo for aposentado, o teste de conexão mostra "modelo não encontrado" — basta trocar o nome no `.env` e reiniciar.

## Segurança

- Chaves de API existem **somente** no `.env` do backend. O navegador nunca as recebe; o painel só vê "configurada / sem chave".
- O `.env` está no `.gitignore`. Nunca envie esse arquivo a ninguém.
- Senhas guardadas com bcrypt; sessão em cookie `httpOnly` + `SameSite=Strict` (e `Secure` em produção).
- Desativar um usuário corta o acesso dele na hora.
- O sistema impede ficar sem nenhum superadministrador ativo.
- Toda ação relevante vai para a auditoria (quem, quando, IP, antes/depois). A auditoria não é editável pelo painel.

## Estrutura

```
apps/
  api/                 Backend (Node + TypeScript + Fastify + PostgreSQL)
    src/ai/            Conectores das IAs — nova IA = novo arquivo em providers/ + 1 linha em registry.ts
    src/routes/        Rotas: auth, users, ai, audit, dashboard
    src/migrations/    SQL versionado (aplicado automaticamente ao subir)
    src/scripts/       migrate e create-admin
    test/              Testes de integração
  admin/               Painel (React + TypeScript + Vite)
```

Dependências com versões **fixas** (sem `^`) e nenhuma dependência que precise compilar código nativo no Windows.

## Roteiro

1. ✅ **Base, segurança e conexão individual das três IAs**
2. ✅ **Agente diretor**: distribui tarefas, compartilha resultados, revisão cruzada, consolidação e recomendação final
3. ✅ **Backup automático** do banco + restauração
4. ✅ **Central de conteúdo** com fluxo de aprovação e SEO (a publicação automática no site entra quando o destino estiver definido)
5. Google Search Console + Google Analytics
6. ✅ **SEO inteligente e gestão do site** (cópia com versões, auditoria, sugestões com aprovação, pacote para o Cloudflare) · pendente: publicação automática pela API do Cloudflare
7. ✅ **Produção de artigos** (4 roteiros) e ✅ **pesquisa de tendências veterinárias** com fontes verificadas
8. ✅ **Cursos e eBooks**: catálogo e textos de divulgação · ✅ vendas da Hotmart e inteligência comercial (Etapa 12)
9. ✅ **Marketing e redes sociais** (calendário com IA) · pendente: publicação automática nas redes
10. ✅ **Relatórios gerenciais**
11. Publicação em servidor (domínio, HTTPS, backups externos)

## AI Studio — semana 2 (etapas 7 a 14)

- **Etapa 7:** cenas materializadas a partir da versão aprovada do roteiro (`studio_scenes`, migração 016).
- **Etapa 8:** narração por cena via Gemini TTS. O backend grava WAV PCM 16-bit/mono em `STUDIO_MEDIA_DIR`, mantém metadados e custo estimado por cena, e disponibiliza o áudio por rota autenticada. Requer `GEMINI_API_KEY`; padrão `GEMINI_TTS_MODEL=gemini-2.5-flash-preview-tts`, `GEMINI_TTS_VOICE=Kore` e preço configurável em `GEMINI_TTS_USD_PER_MIN` (referência inicial US$ 0,0135/min até 31/12/2026; confirmar preço vigente antes de produção).
- **Etapa 9:** slides vetoriais SVG 1920×1080 gerados localmente a partir das informações de cada cena, sem custo de geração de imagem por IA. O conteúdo textual é escapado antes de compor o SVG. As rotas de prévia exigem autenticação e permissão `studio.produce`.
- **Etapas 11 a 14:** há serviço de montagem FFmpeg para MP4 1080p, SRT e rotas de prévia/download. A geração usa os WAV e slides gravados em `STUDIO_MEDIA_DIR`. O alinhamento de SRT é estimado por blocos de texto, não por timestamps de palavras; não deve ser descrito como sincronização fonética precisa.
- **Etapa 10:** integração inicial com a API oficial HeyGen v3 para gerar um vídeo contínuo do professor a partir do roteiro aprovado. Exige `HEYGEN_API_KEY`, ID de avatar e ID de voz no cadastro do professor e consentimento vigente `imagem_voz`. O envio consome créditos da conta HeyGen e só ocorre após confirmação explícita na interface.
- Migrações novas: `017_studio_audio.sql`, `018_studio_visuals.sql`, `019_studio_render.sql` e `020_studio_heygen.sql`.
- Os arquivos de mídia ficam fora do PostgreSQL; faça backup de `STUDIO_MEDIA_DIR` junto com o banco.
- **Validação pendente:** dependências não foram instaladas integralmente neste ambiente; `npm test`, `npm run typecheck` e `npm run build` não foram concluídos. Também falta validar as chaves reais Gemini/HeyGen no Windows, revisar a compatibilidade do FFmpeg com SVG e integrar o vídeo HeyGen do professor à composição híbrida final. Não instalar em produção antes dessas verificações.

## AI Studio — operações de custo e proteção de mídia (etapas 18–20)

- Custos por aula combinam uso de tokens com preços cadastrados, Gemini TTS e lançamentos manuais de despesas externas (por exemplo, HeyGen). Custos de faturas externas não são importados automaticamente.
- Backup automático de mídia: `STUDIO_MEDIA_BACKUP_INTERVAL_HOURS=24` e `STUDIO_MEDIA_BACKUP_KEEP=14` no `apps/api/.env`. São cópias completas; planeje espaço em disco e cópia externa.
- Restauração de mídia: disponível em AI Studio → Custos e armazenamento, com verificação SHA-256 e backup pré-restauração. A ação não restaura o PostgreSQL.
- Após atualizar, valide no Windows: `ATUALIZAR.bat`, `npm test`, `npm run typecheck` e `npm run build` antes de usar em produção.

## AI Studio — modalidade quadro branco (etapas 21–23)

A modalidade B usa uma biblioteca de SVGs vetoriais revisados. Cadastre os desenhos em **AI Studio → Desenhos científicos**; o status inicial é pendente e a aprovação exige `studio.approve`. Nas aulas com modalidade **Quadro branco**, associe um desenho aprovado a cada cena e gere a narração Gemini TTS. Depois use **Renderizar quadro branco MP4**.

A animação atual é uma revelação horizontal progressiva do desenho durante os primeiros 2 segundos de cada cena; o desenho fica visível enquanto o áudio continua. O render usa FFmpeg com suporte ao demuxer SVG, sem dependência npm adicional. Configure `FFMPEG_PATH` no `.env` se `ffmpeg.exe` não estiver no PATH. Verifique o suporte SVG do executável antes da primeira aula real e valide o MP4 com `ffprobe`.

Somente desenhos aprovados podem ser associados às cenas e somente vídeos aprovados por um responsável entram na biblioteca de videoaulas.


## Diagnóstico antes de produção

Antes de utilizar a versão atualizada, execute `DIAGNOSTICO.bat` na pasta do projeto. O relatório confere a versão do Node.js, a conexão com PostgreSQL, a aplicação das migrações, a disponibilidade do FFmpeg com decodificação SVG, pg_dump/pg_restore, a configuração dos provedores e a separação/escrita das pastas de mídia e backup. O diagnóstico não imprime nem transmite chaves de API.

Depois, execute `npm test`, `npm run typecheck` e `npm run build`. O diagnóstico não substitui esses testes nem uma videoaula piloto revisada por um professor.


## AI Studio — revisão e correções de 17/11/2026 (Claude)

Pacote do ChatGPT (etapas 7–26) revisado e validado: **191 testes passando**, typecheck e build sem erro, migrações 001–026 aplicadas em banco limpo e em banco existente, montagem real com FFmpeg (ilustrada e quadro branco) conferida por ffprobe e por imagem.

Correções feitas na causa:
- **Narração Gemini:** o modelo `gemini-2.5-flash-preview-tts` saiu da lista oficial. Agora usa `gemini-3.8-flash-tts` pela API documentada (`POST /v1beta/interactions`), aceita o WAV que esses modelos devolvem (lê a duração pelo bloco `data`) e continua aceitando PCM L16.
- **Narração:** só narra as cenas que faltam; "Refazer toda a narração" pede confirmação. Uma falha no meio guarda o que já foi feito.
- **Trava por aula:** narração, montagens e download do avatar não rodam duas vezes ao mesmo tempo (evita cobrança em dobro e arquivo corrompido).
- **Vídeo e áudio no navegador:** enviados em fluxo com suporte a Range (avançar/voltar no vídeo; não carrega o MP4 inteiro na memória).
- **HeyGen:** status "waiting"/"queued" = na fila (não libera nova geração paga); "cancelled" = falha. Nova geração só depois de falha.
- **Modalidade A (avatar):** o vídeo baixado do HeyGen vira o vídeo final da aula e segue para a aprovação (antes não havia como aprovar).
- **Modalidade D (híbrida):** não exige mais narração Gemini (a voz é a do avatar); o tempo de cada slide segue o tamanho do trecho.
- **Quadro branco:** desenhos sem width/height eram rasterizados em 100×100 (vídeo borrado com faixas pretas). Agora sempre 1920×1080, fundo branco, proporção preservada; teste com SVG 4:3 sem dimensões.
- **Slides:** fórmula em LaTeX convertida em texto legível (`60 mL/kg/dia × 10 kg = 600 mL/dia`, frações, potências, índices, letras gregas); layout recalculado sem sobreposição (tema e capítulo no cabeçalho, texto de tela em destaque); a descrição do visual (instrução de produção) não aparece mais para o aluno.
- **Backup de mídia:** arquivos que não mudaram desde a cópia anterior são ligados por link físico (sem duplicar vídeos); cada cópia continua completa e verificável; o tamanho exibido conta cada conteúdo uma vez.
- **Etapas por modalidade:** o que não faz parte da modalidade aparece como "Não se aplica".
- SVG do quadro branco: texto com "data:" (ex.: "Data: 12/03") não é mais recusado; o bloqueio vale para atributos.

Ainda depende do computador/serviços reais: FFmpeg instalado no Windows (com suporte a SVG), faturamento do Gemini ativo, chave e créditos do HeyGen, autorização de imagem e voz do professor e a aula piloto.


## Redes sociais pelo Buffer (27/11/2026)

O Buffer é quem publica nas redes, no horário marcado (funciona com este computador desligado). O sistema só envia post do calendário de **Marketing** cujo texto foi **aprovado** na Central de Conteúdo e sem marcações pendentes.

- **Configurar:** no Buffer, conecte as redes (Settings → Channels), confirme o e-mail e crie a chave em Settings → API → Personal Access → New Key. Cole em `BUFFER_API_KEY` (EDITAR-CHAVES.bat) e rode REINICIAR.bat. Teste em **Integrações → Buffer**.
- **Permissão própria:** `marketing.publish` ("Enviar posts aprovados para publicação nas redes"). Planejar (`marketing.edit`) não dá direito a publicar.
- **Enviar:** abra o post no calendário → bloco "Publicar nas redes (Buffer)" → escolha a rede, quando (data e hora, fila do Buffer ou agora) e a imagem. Há confirmação antes de enviar; tudo fica na auditoria (enviado, recusado, removido).
- **Instagram** não aceita post só com texto: informe o endereço **público** (https) da imagem. O Buffer busca a imagem na hora de publicar, então ela precisa continuar no ar até lá.
- **Situação:** "Atualizar situação" consulta o Buffer; quando o Buffer publica, o post vira **Publicado** com o link da publicação. "Tirar da programação" remove do Buffer antes de publicar.
- O mesmo post não é enviado duas vezes enquanto estiver no Buffer. Texto enviado e versão aprovada ficam registrados.
- API: GraphQL `https://api.buffer.com` (createPost, post, deletePost, channels), conferida na documentação oficial em 27/11/2026. Migração 027.
