# INSTITUTOVET AI — Passagem do projeto (estado em 17/11/2026)

> **Como usar este documento:** envie ao ChatGPT o arquivo `institutovet-ai-codigo.zip` junto com este texto e cole o "Pedido inicial" do fim. O zip traz o código completo, **sem senhas nem chaves** (o `apps/api/.env` ficou de fora; use `apps/api/.env.example` como modelo).

---

## 1. O que é

O INSTITUTOVET AI é uma central de inteligência artificial do InstitutoVet que junta **ChatGPT (OpenAI), Gemini (Google) e Claude (Anthropic)**. Ela cuida de conteúdo científico, SEO, tendências, cursos e eBooks, marketing, vendas, funil de matrículas, WhatsApp e, agora, **videoaulas (AI Studio)**.

Dono do projeto: Ewerton Cardoso, médico veterinário (MSc, Esp.), professor do InstitutoVet e sócio da Rede HVF.

**Regras do projeto, que não são negociáveis:**
- As chaves de API ficam **só no backend** (`apps/api/.env`). Nunca vão para o navegador nem para o chat.
- Nada é publicado sem aprovação humana. Toda alteração fica registrada na auditoria.
- **Dado fictício nunca é apresentado como real.** Dado de teste leva a marca `[TESTE]` e é apagado depois.
- O trabalho segue em etapas funcionais, e cada integração é testada antes de começar a próxima.
- O sistema precisa aceitar novas IAs no futuro: a interface `AIProvider` e o registro de provedores já existem para isso.

**Regras de ouro do dono para software:**
1. Corrija a causa raiz, não o sintoma. Erro estranho geralmente vem de versão incompatível ou de dependência errada.
2. Nunca edite `node_modules` nem outra pasta de dependências.
3. Não troque o ponto de entrada padrão do framework.
4. Todo remendo manual vira uma tarefa registrada de "descobrir a causa".
5. Versões **fixas** no package.json, sem `^` e sem `~`.
6. Use as ferramentas oficiais de diagnóstico (`npm outdated`, `npm audit` e similares) antes de caçar erro à mão.
7. Pacote nativo que não roda num ambiente pede troca de ambiente, não polyfills.
8. Sempre pergunte: "isso resolve a causa ou só o sintoma?"

---

## 2. Arquitetura

- **Monorepo npm** com workspaces `apps/api` e `apps/admin`. Exige Node ≥ 22; o PC usa o Node 24.19.
- **Backend (`apps/api`):**
  - Bibliotecas: Fastify 5.12.8, pg 8.23.1, zod 4.6.7, TypeScript 7.0.2 e tsx 4.23.15.
  - Testes com `node:test` (`npm test`, sem concorrência). A passagem inicial registrava 149 testes aprovados; após as ampliações, a suíte completa precisa ser reexecutada no ambiente com dependências instaladas.
  - As migrações SQL `001` a `015` rodam sozinhas ao iniciar, pelo `src/lib/migrator.ts`.
- **Painel (`apps/admin`):**
  - React 19.3.1, react-router 7 e Vite 8.3.8.
  - O proxy `/api` aponta para `127.0.0.1:3333`.
  - Um único arquivo de estilos: `src/styles.css`.
- **Banco:** PostgreSQL. O PC usa a versão 17.
- **Camada de IA (`src/ai/`):**
  - `types.ts`: interface `AIProvider`, com `generate` e um `research` opcional, que é a busca oficial na web de cada IA.
  - `registry.ts`: um `Map<string, AIProvider>`. `providers/` tem openai, gemini e anthropic.
  - `single.ts`: `runSingleRequest(db, provider, {...})` grava cada pedido e cada resposta (`ai_requests`, `ai_responses`) com tokens.
  - `orchestrator.ts`: o agente diretor, que distribui tarefas, faz a revisão cruzada e consolida.
  - `pipeline.ts`: linhas sequenciais de etapas.
  - `research.ts`: pesquisa com fontes indexadas S1…Sn.
- **Segurança (`src/lib/`):**
  - `auth.ts`: JWT com sessão de 12 h.
  - `permissions.ts`: permissões individuais mais um superadministrador.
  - `audit.ts`: auditoria, sem gravar dados pessoais.
  - `markers.ts`: as marcações `[FONTE NECESSÁRIA]`, `[CONFERIR DOSE]` e `[INFORMAÇÃO NECESSÁRIA: …]` **bloqueiam a aprovação**.
- **Onde roda hoje:**
  - No PC Windows do dono, em `C:\Users\binho\Documents\InstitutovetAI`.
  - Atalhos `.bat`: INSTALAR, INICIAR, PARAR, REINICIAR (necessário depois de mudar o .env), ATUALIZAR (necessário quando entra dependência nova), EDITAR-CHAVES, CRIAR-ADMIN, REDEFINIR-SENHA e RESTAURAR-BACKUP.
  - Mudanças de código recarregam sozinhas.
  - Ainda **não há servidor HTTPS**, e essa é a próxima decisão de infraestrutura.

**Variáveis do `.env`** (todas listadas no `.env.example`):
- `DATABASE_URL` e `JWT_SECRET`. **Não troque o JWT_SECRET:** ele também gera o código anônimo dos compradores.
- As chaves das três IAs e os modelos.
- Hotmart: `HOTMART_*`.
- Cloudflare: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` e `SITE_URL`.
- WhatsApp: `WHATSAPP_*`.

---

## 3. O que já está pronto (etapas 1 a 14 e a semana 1 do AI Studio)

| # | Módulo | Situação real |
|---|---|---|
| 1 | Base: login, usuários, permissões, auditoria | ✓ em uso |
| 2 | Agente diretor (as três IAs colaborando) | ✓ pronto; nenhuma tarefa colaborativa real feita ainda |
| 3 | Backup (pg_dump a cada 24 h, guarda 14 cópias) | ✓; a cópia extra no Google Drive aguarda o "sim" do dono |
| 4 | Central de conteúdo com aprovação | ✓ |
| 5 | Artigos científicos (linha de 4 etapas) | ✓ 1 artigo real ("HNPE grave…") aguardando a revisão do dono |
| 6 | Tendências veterinárias (busca oficial com fontes) | ✓ 2 pesquisas reais |
| 7 | Cursos e eBooks (catálogo e textos de divulgação) | ✓; **catálogo vazio** |
| 8 | Marketing (calendário e textos por post) | ✓ |
| 9 | Relatórios (custo só com os preços cadastrados) | ✓; **preços dos modelos ainda não cadastrados** |
| 10 | Integrações: Hotmart e Cloudflare Pages | ✓ ambas conectadas |
| 11 | Site e SEO: cópia do site, auditoria, sugestões da IA, aprovação e zip | ✓; 1ª cópia real com 94 páginas |
| 12 | Inteligência comercial: vendas da Hotmart | ✓; **1ª importação real pendente** |
| 13 | Funil de matrículas (LGPD: exportar e anonimizar) | ✓; vazio |
| 14 | WhatsApp Cloud API (webhook com HMAC, janela de 24 h, opt-out) | ✓ código pronto; **só liga num servidor HTTPS** |
| S1 | AI Studio, semana 1: do tema ao roteiro aprovado | ✓ instalado em 17/11; nenhuma aula real ainda |

**Fatos importantes sobre o ambiente:**
- O site do InstitutoVet **não é WordPress**. É um site estático em Astro no **Cloudflare Pages**, projeto `institutovet-site` (`institutovet-site.pages.dev`), publicado por "envio direto".
  - É uma **versão de teste**, com `noindex` em 93 das 94 páginas.
  - A área do aluno continua em `www.institutovet.com`.
- As vendas de cursos e eBooks são feitas na **Hotmart**.
- A publicação nas redes sociais vai usar o **Buffer**, com API GraphQL e chave pessoal. A conta já está criada; falta conectar 3 redes e gerar a chave.
- O Gemini do dono está **sem faturamento ativo** (erros 429), e isso precisa ser ativado no Google AI Studio.
- O VetGrowth é um produto separado (em Next.js), e só as ideias dele foram reaproveitadas. Ele tem um alerta de segurança: o Next 14.2.5 tem a falha CVE-2025-29927.

---

## 4. AI Studio — o que existe (semana 1)

**Banco (migração 015):**
- `studio_teachers`: professores, com campos de avatar e voz no HeyGen ou ElevenLabs.
- `studio_teacher_courses`.
- `studio_consents`: autorização de uso de imagem e voz, com onde está o termo, a data e a revogação.
- `studio_lessons`: tema, curso, disciplina, professor, objetivos, duração de 1 a 90 min, modalidade, IA de cada etapa e situação. A situação pode ser `rascunho`, `produzindo`, `aguardando_aprovacao`, `roteiro_aprovado` ou `falhou`.
- `studio_steps`: as 15 etapas, com situação, IA usada, pedidos de IA, resultado e erro.
- `studio_scripts`: versões do roteiro, com origem `ia` ou `edicao`, as conferências e a aprovação.

**Código (`apps/api/src/studio/`):**
- `script.ts`: os formatos (zod) do plano e do roteiro.
  - Um roteiro tem capítulos, e cada capítulo tem trechos.
  - Cada trecho tem `fala`, `visual {tipo, descricao, texto_tela, formula}` e `fontes`.
  - O roteiro também traz `exercicios`.
  - Inclui ainda a extração de JSON e a contagem de palavras (140 palavras por minuto).
- `checks.ts`: conferência **feita pelo próprio sistema, não pela IA**.
  - Confere as marcações pendentes e as **contas com unidades** escritas no roteiro, como `10 mg/kg × 12 kg = 120 mg`, com conversão de g/mg/mcg, mL/L e h/min.
  - Confere também as fontes citadas que não existem e a duração (tolerância de ±25%).
  - Itens que bloqueiam a aprovação: marcação pendente, conta errada e fonte inexistente.
- `prompts.ts`: regras científicas e os prompts de pesquisa, plano, roteiro, revisão e correção de formato.
  - As regras proíbem inventar referência ou dose, e toda dose recebe [CONFERIR DOSE].
- `agent.ts`: `StudioRunner`, o agente central.
  - Roda as etapas 1 a 6 em segundo plano: recebimento → pesquisa com fontes → plano → roteiro → revisão por outra IA → aguardar o professor.
  - Se a resposta vier fora do formato, ele pede **uma** correção.
  - Retoma da etapa que falhou. Ao religar o sistema, marca como falha o que ficou "executando".
  - IAs padrão: Claude pesquisa e revisa; ChatGPT planeja e escreve.
- `routes/studio.ts` (prefixo `/api/studio`):
  - Opções, professores e autorizações. Avatar e voz só podem ser preenchidos com autorização vigente, e revogar a autorização limpa esses campos.
  - Aulas: criar, iniciar, refazer a partir das etapas 2 a 5, salvar uma nova versão editada e aprovar. Aprovar exige que nada esteja bloqueando; se houver problema de gravidade alta, exige uma observação.
  - Custo em IA por aula.
- Permissões: `studio.produce`, `studio.approve` e `studio.teachers`.
- Painel: `apps/admin/src/pages/Studio.tsx`, com a Central de produção, a página da aula (15 etapas, pesquisa, plano, conferência, revisão, editor por trecho, aprovação e versões) e a página de Professores. As rotas são `/studio`, `/studio/aulas/:id` e `/studio/professores`.
- Testes: `apps/api/test/studio.test.ts` (6 testes, que usam IAs simuladas).

---

## 5. Plano do que falta

### 5.1 AI Studio (semanas 2 a 6)

**Agora:** fazer a **aula piloto** real.
- O dono escolhe o tema, o curso e a duração (sugestão: 10 min) e a modalidade (sugestão: **C, aula ilustrada**).
- Ele também envia referências e trechos do material dele.
- A IA produz, e o professor revisa e aprova o roteiro.

**Semana 2: vídeo da modalidade C (aula ilustrada)**
- **Etapa 7, cenas:** dividir o roteiro aprovado em cenas, uma por trecho.
  - Cada cena tem a fala, o tipo de visual, o texto na tela, a fórmula e a duração estimada.
  - Gravar numa tabela nova, `studio_scenes`, ligada à **versão aprovada**. O roteiro congelado nunca é alterado.
- **Etapa 8, narração:** TTS do Gemini (≈US$ 0,0135/min até 31/12/2026; o preço dobra em 2027), por cena.
  - Grava o áudio, a duração real e o custo.
  - Deixar a interface pronta para ElevenLabs, para a voz clonada, que só vale com autorização.
- **Etapa 9, visuais:**
  - Slide em HTML/SVG gerado pelo próprio sistema: título, texto na tela e fórmula com KaTeX.
  - Imagem por IA (Nano Banana, ≈US$ 0,034 por imagem) só onde o roteiro pede `imagem`, **sempre com aprovação** e sem pessoas reais.
  - Esquemas simples em SVG.
- **Etapa 11, sincronização:** a duração de cada cena é a duração real do áudio.
- **Etapa 12, montagem com FFmpeg**, rodando no PC por enquanto:
  - imagens + áudio → MP4 1080p H.264;
  - transições simples;
  - vinheta e logotipo do InstitutoVet.
  - Fixe a versão do FFmpeg e use um binário oficial.
- **Etapa 13, legendas:** SRT e VTT a partir do texto das falas e do tempo real do áudio. Opcionalmente, gravar a legenda no vídeo.
- **Etapa 14, exportação:** MP4 final, com a aprovação do vídeo pelo professor antes de ir para a biblioteca.
- **Controle de custo:**
  - mostrar o custo estimado **antes** de gerar;
  - ter um limite por aula e por mês;
  - parar se passar do limite.
- **Testes:** com provedores simulados e um FFmpeg real gerando um vídeo curto de teste.

**Semanas 3 e 4: modalidade B (quadro branco)**
- Motor vetorial próprio: animação de "desenhar" traços SVG sincronizada com a narração, com uma mão opcional.
- Os desenhos vêm de uma **biblioteca aprovada pelos professores**: anatomia, fórmulas e esquemas, todos em SVG.
- Exportação quadro a quadro para o FFmpeg.

**Semana 5: modalidade A (avatar) e modalidade D (híbrida)**
- Caminho manual (mais barato):
  - O sistema gera o texto de cada trecho do avatar.
  - O professor produz o vídeo no HeyGen, no plano Creator de US$ 29/mês, que dá ≈30 min de Avatar IV.
  - O professor envia o vídeo, e o sistema o encaixa na montagem.
- Caminho por API (depois, se o volume justificar): HeyGen Avatar III a US$ 0,60/min ou Avatar IV a US$ 4,83/min.
- Avatar e voz própria **só com a autorização de imagem e voz vigente**, que o sistema já controla.
- A modalidade híbrida mistura avatar, slides e quadro branco por cena.

**Semana 6: biblioteca e operação**
- **Etapa 15, biblioteca:** busca por curso, professor e tema; versões; reaproveitamento de cenas.
- Armazenamento no Cloudflare R2 (≈US$ 0,015/GB, sem taxa de saída) quando houver servidor.
- Painel de custos e limites, e um relatório por aula e por curso.

### 5.2 Fora do Studio

1. **Decidir e montar o servidor HTTPS:** um VPS, Docker, backup fora do servidor e domínio. Isso libera o WhatsApp, o Buffer, o Search Console/Analytics e as tarefas 24 h.
2. **Buffer:** depois que o dono conectar as redes e gerar a chave, ligar Marketing → Buffer.
   - Só posts aprovados.
   - A mídia precisa estar numa URL pública.
3. **Google Search Console e Analytics:** integração de leitura.
4. **Publicação no Cloudflare Pages:** usar um token com permissão de edição, sempre com aprovação, e manter a versão anterior para poder voltar.
5. **WhatsApp:** modelos aprovados pela Meta, para as mensagens fora da janela de 24 h.
6. **Ideias reaproveitáveis do VetGrowth:**
   - travas para anúncios pagos: termos proibidos em saúde animal, teto de orçamento e confirmação digitada;
   - régua de follow-up;
   - atribuição por UTM.
7. **Pendências que dependem do dono:**
   - entrar no painel;
   - fazer a 1ª importação da Hotmart;
   - cadastrar o catálogo;
   - cadastrar os preços dos modelos em Relatórios;
   - ativar o faturamento do Gemini;
   - revisar o artigo de HNPE;
   - escrever as descrições das 4 páginas do site montadas por JavaScript (`/comunidade`, `/consultoria`, `/simulacao`, `/tutor-ia`);
   - dar o "sim" para o backup no Google Drive;
   - decidir quando sair do noindex e ir para o domínio oficial.

---

## 6. Como trabalhar no código (para quem continuar)

- **Rodar localmente:** `npm install` → criar `apps/api/.env` a partir do `.env.example` → `npm run dev:api` e `npm run dev:admin` → `npm run admin:create`.
- **Antes de entregar qualquer mudança**, rode `npm test` (os 149 testes atuais precisam continuar passando) e `npm run typecheck`.
- **Migrações:** uma migração nova é sempre um arquivo novo `NNN_nome.sql`. Nunca edite uma migração já aplicada.
- **Rotas:** cada rota nova usa `app.requirePermission('...')` e registra auditoria com `audit(db, {...})`.
- **Chamadas de IA:** sempre por `runSingleRequest` ou `provider.research`, para que tudo fique no histórico e no custo.
- **Versões fixas** no package.json. Uma dependência nova exige rodar ATUALIZAR.bat no PC.
- **Instalação no PC:** substitua os arquivos na pasta `InstitutovetAI`. Com o sistema ligado, o código recarrega sozinho e as migrações rodam nesse recarregamento.

---

## 7. Pedido inicial para colar no ChatGPT

> Estou continuando o desenvolvimento do INSTITUTOVET AI. Anexei o código completo (`institutovet-ai-codigo.zip`) e este documento de passagem. Leia o documento inteiro e depois os arquivos `README.md`, `apps/api/src/studio/*`, `apps/api/src/routes/studio.ts` e `apps/admin/src/pages/Studio.tsx`.
>
> Respeite as regras do projeto e as minhas regras de ouro (seção 1): causa raiz, versões fixas, nada de editar `node_modules`, chaves só no backend, nenhum dado fictício apresentado como real, aprovação humana antes de publicar e testes passando a cada entrega.
>
> O próximo passo é a **semana 2 do AI Studio** (seção 5.1): etapas 7 a 14 para a modalidade C (aula ilustrada). Antes de programar, me mostre o plano técnico: as tabelas novas, os arquivos, as dependências com as versões exatas, como o FFmpeg será instalado no Windows e o custo estimado por aula de 10 minutos. Depois, entregue em partes pequenas e testáveis, com os testes automatizados de cada parte.


## Atualização de desenvolvimento — continuação nesta sessão

O código foi ampliado após a passagem original. Esta atualização descreve o estado do pacote `INSTITUTOVET-AI-semana2-etapa7-9-em-desenvolvimento.zip`; ela não substitui a validação no Windows do proprietário.

- **Etapa 7:** implementação anterior de materialização de cenas mantida (migração 016).
- **Etapa 8 — narração:** serviço `apps/api/src/studio/tts.ts`, rota `POST /api/studio/lessons/:id/audio/generate`, rota autenticada para servir WAV, migração 017, gravação de arquivos fora do banco e metadados de modelo/voz/duração/custo. Gemini TTS usa chave exclusivamente no backend.
- **Etapa 9 — visuais:** serviço `apps/api/src/studio/visuals.ts`, geração local de slides SVG 1920×1080, rotas de geração e prévia autenticada, migração 018 e prévia na tela da aula. O SVG é uma primeira base visual; ainda não substitui ilustrações anatômicas validadas por professor nem geração de imagens científicas.
- A tela `apps/admin/src/pages/Studio.tsx` passou a permitir gerar narração e slides e pré-visualizar os resultados.
- Foram adicionados testes unitários para conversão WAV, chamada Gemini TTS simulada e SVG.
- **Validação:** `npm run typecheck` não pôde ser executado porque a cópia de trabalho não tem dependências instaladas (`@types/node` ausente). `npm ci` excedeu o tempo disponível. Portanto, não afirmar que os testes passaram. Rodar `npm ci`, `npm test`, `npm run typecheck` e `npm run build` em ambiente Node 22+ antes de instalar no PC.
- Novas variáveis em `apps/api/.env.example`: `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE`, `GEMINI_TTS_USD_PER_MIN`, `STUDIO_MEDIA_DIR`. Confirmar preço e disponibilidade do modelo TTS no Google AI Studio antes de produção.
- **Próximo trabalho:** concluir/validar etapas 8–9; implementar renderização/diagramação visual robusta e biblioteca científica aprovada; depois sincronização, montagem FFmpeg, legendas e exportação. Não avançar para produção sem testes e revisão do professor.


## Atualização de desenvolvimento — etapa 10 (HeyGen)

Foi criada uma primeira integração backend para o avatar do professor, mantendo a chave exclusivamente no `.env`:
- Novo serviço `apps/api/src/studio/heygen.ts`, usando a API oficial HeyGen v3 (`POST /v3/videos` e `GET /v3/videos/{video_id}`).
- Nova migração `020_studio_heygen.sql`, com metadados do job HeyGen na aula e contador de tentativas.
- Configuração opcional `HEYGEN_API_KEY` em `apps/api/.env.example`.
- `POST /api/studio/lessons/:id/avatar/generate`: só aceita roteiro aprovado, modalidade A (avatar) ou D (híbrida), professor ativo, avatar e voz HeyGen cadastrados e consentimento vigente `imagem_voz`. Usa `Idempotency-Key` por aula/versão/tentativa.
- `GET /api/studio/lessons/:id/avatar/status`: consulta o job sem gerar outro vídeo e atualiza o registro da etapa 10.
- A tela do AI Studio tem ação explícita de geração com confirmação de consumo de créditos e consulta de status.
- O vídeo gerado fica no workspace HeyGen; esta entrega ainda não o baixa nem o compõe automaticamente com slides/quadros. A composição híbrida é trabalho seguinte.
- Testes unitários novos em `apps/api/test/studio-heygen.test.ts` usam fetch simulado. **Não foram executados**: `npm ci` excedeu o tempo disponível e `tsc --noEmit` parou por falta de `@types/node`. Não afirmar que os testes passaram.
- O pacote anterior contém código das etapas 11–14 com FFmpeg/SRT/MP4, mas ainda requer validação integral no Windows, especialmente suporte do FFmpeg a SVG e qualidade temporal das legendas.

**Próximo passo recomendado:** instalar dependências no Windows com `ATUALIZAR.bat`, rodar `npm test`, `npm run typecheck` e `npm run build`; corrigir tudo que aparecer antes de ligar HeyGen em produção. Depois implementar download seguro do vídeo HeyGen e composição de avatar + slides em layout 40/60 para a modalidade híbrida.

## Atualização de desenvolvimento — etapas 12 a 14 (17/11/2026)

Nesta continuação, as etapas foram agrupadas em três entregas funcionais, como solicitado:

### Etapa 12 — revisão e aprovação do vídeo final
- A aprovação do roteiro continua separada da aprovação do vídeo. O arquivo MP4 precisa ser revisado e aprovado por um usuário com a permissão `studio.approve`.
- Nova rota `POST /api/studio/lessons/:id/video/approve`, com registro de auditoria.
- A rota valida o roteiro aprovado, a existência do arquivo e o caminho dentro de `STUDIO_MEDIA_DIR`.
- A aprovação gera um snapshot do MP4 na pasta `STUDIO_MEDIA_DIR/<aula>/library/`, com nome versionado. Isso evita que uma nova renderização sobrescreva a versão anteriormente aprovada.
- Uma nova renderização invalida a aprovação corrente da aula; o arquivo aprovado anterior permanece preservado na biblioteca.

### Etapa 13 — biblioteca versionada
- Nova migração `022_studio_video_library.sql` cria `studio_video_library`, com título, curso, disciplina, professor, modalidade, duração, arquivo versionado, aprovador, data e observação.
- Somente vídeos aprovados entram na tabela.
- A biblioteca mantém versões por aula; o endpoint de aprovação é idempotente enquanto o vídeo atual permanecer aprovado.
- Rota `GET /api/studio/library` oferece pesquisa por tema/curso/professor e filtros básicos.

### Etapa 14 — consulta e reprodução
- Nova tela `/studio/biblioteca`, acessível pelo menu e pela Central de Produção.
- Pesquisa por tema/curso/professor e reprodução dos arquivos aprovados via endpoint autenticado `GET /api/studio/library/:id/file`.
- A tela informa a versão, modalidade, duração, data e responsável pela aprovação, e permite abrir a aula de origem.

### Validação desta entrega
- A análise sintática TypeScript/TSX dos quatro arquivos alterados passou.
- Os dois testes isolados da composição híbrida (download seguro HeyGen e renderização FFmpeg 40/60) passaram novamente: 2/2.
- **A suíte completa e o typecheck completo continuam sem validação**, porque a instalação das dependências com `npm ci` excedeu o tempo disponível e o ambiente não tem `tsx`, `fastify`, `zod` e demais pacotes locais. O `npm test` falhou por `tsx: not found`; o `npm run typecheck` falhou por ausência de `@types/node`. Não interpretar a validação sintática isolada como build completo.
- A migração 022 será aplicada automaticamente pelo migrador quando a API iniciar, mas ainda precisa ser aplicada e verificada no PostgreSQL real.

### Pendências antes de produção
1. Instalar dependências no Windows (`ATUALIZAR.bat`) e executar `npm test`, `npm run typecheck` e `npm run build`.
2. Aplicar migração 022 em banco de teste e testar aprovação com usuários com/sem `studio.approve`.
3. Testar duas versões de uma mesma aula e confirmar que o primeiro MP4 continua íntegro após nova renderização.
4. Verificar espaço em disco: cada aprovação cria uma cópia versionada do MP4; incluir `STUDIO_MEDIA_DIR` no backup e definir retenção.
5. Testar o player da biblioteca e os filtros com dados reais, sem inserir vídeos de demonstração como conteúdo real.

## Atualização de desenvolvimento — etapas 15 a 17 (17/11/2026)

### Etapa 15 — custos por videoaula
- Nova tela `/studio/operacoes`, seção de custos por aula.
- Mostra custo estimado de chamadas de IA (quando o modelo tem preço cadastrado em Relatórios) e custo real registrado do Gemini TTS (`audio_cost_usd`), com total por aula e total do mês.
- Modelos sem preço são sinalizados; portanto, o total pode ser parcial. Pesquisas, HeyGen e outros serviços sem custo registrado não são apresentados como custo conhecido.

### Etapa 16 — limites de consumo
- Nova migração `023_studio_budgets.sql`, com limite mensal e limite por aula em dólares.
- Usuários com `ai.manage` podem configurar os limites na tela de operações.
- Antes de gerar narração Gemini TTS, o backend estima o custo com base na duração prevista das cenas e no preço/minuto configurado e bloqueia a geração se a projeção ultrapassar um dos limites.
- Escopo da trava nesta versão: **Gemini TTS**. Não bloqueia ainda as chamadas de IA do roteiro, HeyGen ou serviços externos. Os custos dessas integrações só entram no painel se houver registro/preço implementado; não presumir cobertura total.

### Etapa 17 — armazenamento e backup de mídia
- Nova variável `STUDIO_MEDIA_BACKUP_DIR` em `.env.example`, padrão `../../backups/studio-media`.
- A tela apresenta quantidade/tamanho dos arquivos de mídia, espaço livre do volume quando o sistema operacional disponibiliza essa informação e histórico de backups.
- Usuário com `backup.manage` pode criar cópia da pasta de mídia para uma pasta separada. O sistema ignora links simbólicos, calcula SHA-256 por arquivo e grava `manifest.json` e o hash do manifesto.
- Nova migração `024_studio_media_backups.sql` registra histórico, tamanho, quantidade, hash e estado da cópia.
- Importante: essa cópia é manual, não substitui backup externo/off-site e ainda não tem restauração automatizada pela interface. O backup do PostgreSQL continua separado.

### Testes e validação
- Adicionado `apps/api/test/studio-operations.test.ts` com testes de estimativa TTS, bloqueio de orçamento, formatação de bytes, varredura de diretório e SHA-256.
- A validação completa do monorepo depende de `npm ci`, `npm test`, `npm run typecheck` e `npm run build` no Windows Node 22+; o ambiente desta sessão não tem as dependências instaladas. Não declarar a suíte completa como aprovada até executá-la.
- As migrações 023 e 024 são novas e serão aplicadas pelo migrador automático; verificar em banco de teste antes de produção.

## Atualização de desenvolvimento — etapas 18 a 20 (17/11/2026)

### Etapa 18 — livro-razão de custos por provedor
- Nova migração `025_studio_cost_ledger.sql`, tabela `studio_external_costs`, para registrar despesas de serviços que não chegam automaticamente como tokens ou TTS.
- O painel `/studio/operacoes` agora soma por videoaula: tokens/modelos com preços cadastrados em `ai_model_prices`, narração Gemini TTS e custos externos vinculados à aula.
- Há formulário para lançar custos externos (OpenAI, Gemini, Anthropic, HeyGen, ElevenLabs, Cloudflare ou outro), com serviço, valor total em USD, quantidade informativa, referência de fatura, observações e vínculo opcional com uma aula.
- Lançamentos externos são **manuais**, para conferência com a fatura do fornecedor. O sistema não consulta automaticamente o painel de cobrança do HeyGen nem faturas dos provedores.
- O painel sinaliza modelos sem preço cadastrado. Não interpretar valores parciais como custo completo.

### Etapa 19 — backup automático de mídia
- Novo serviço `apps/api/src/studio/media-backup.ts` e agendador ligado ao ciclo de vida da API em `apps/api/src/index.ts`.
- Configurações novas em `.env.example` e `config.ts`: `STUDIO_MEDIA_BACKUP_INTERVAL_HOURS=24` e `STUDIO_MEDIA_BACKUP_KEEP=14`.
- O sistema verifica a cada 30 minutos se o backup está vencido; a primeira verificação ocorre 90 segundos depois de iniciar a API. Se o computador estiver desligado, a verificação ocorre quando o sistema voltar.
- Backups automáticos são cópias completas, com manifesto e SHA-256 por arquivo. A retenção remove apenas os automáticos antigos, mantendo os últimos 14 por padrão. Backups manuais e pré-restauração não são apagados pela retenção.
- Falhas são registradas no histórico quando o banco está acessível. Isso não é backup externo/off-site: se o disco inteiro falhar, uma cópia em outro local ainda será necessária.

### Etapa 20 — verificação e restauração de mídia
- A biblioteca de operações permite verificar um backup e restaurar uma cópia selecionada, mediante confirmação digitada `RESTAURAR`.
- Antes da substituição, o backend verifica o hash do manifesto, cada arquivo, tamanho, caminhos relativos, links simbólicos e consistência com o registro do banco.
- Antes de restaurar, cria um backup `pre-restore` da pasta de mídia atual. A restauração monta uma pasta temporária, confere os arquivos e só então troca a pasta ativa; tenta reverter a troca se a renomeação falhar.
- A restauração cobre **somente mídia do AI Studio** (vídeos, áudios, slides e demais arquivos presentes em `STUDIO_MEDIA_DIR`). Não restaura PostgreSQL, usuários, aulas ou configurações; o backup do banco permanece separado.
- A permissão `backup.manage` controla criar, verificar e restaurar backups. As operações são auditadas.

### Testes e validação desta entrega
- Novo teste `apps/api/test/studio-media-backup.test.ts`: **4/4 testes isolados aprovados** (verificação de manifesto/hash, rejeição de traversal, criação de backup e restauração com cópia prévia).
- Verificação TypeScript estrita isolada do serviço `media-backup.ts`: aprovada, usando declarações de tipos mínimas para isolar o serviço.
- Análise sintática TypeScript/TSX dos arquivos alterados: aprovada.
- `npm ci --ignore-scripts --no-audit --no-fund` excedeu 120 segundos e não concluiu. Portanto, **não foi possível executar a suíte completa, o typecheck completo nem o build completo do monorepo**. Não afirmar que o sistema inteiro está validado.
- Não foram adicionadas dependências ao `package.json`.

### Verificações obrigatórias antes de produção
1. No Windows Node 22+, executar `ATUALIZAR.bat`, `npm test`, `npm run typecheck` e `npm run build`.
2. Em banco de teste, conferir a aplicação automática da migração `025_studio_cost_ledger.sql`.
3. Confirmar que `STUDIO_MEDIA_DIR` e `STUDIO_MEDIA_BACKUP_DIR` apontam para pastas separadas e com espaço suficiente. Backups são completos; 14 cópias podem ocupar muitas vezes o tamanho atual da mídia.
4. Fazer backup manual, esperar/verificar o automático e testar a restauração com uma aula de teste marcada como `[TESTE]`.
5. Conferir uma fatura real e lançar o valor correto de HeyGen/serviços externos; não usar preços presumidos.
6. Definir cópia externa/off-site antes de depender do backup para recuperação de desastre.

## Atualização de desenvolvimento — etapas 21 a 23 (17/11/2026)

### Etapa 21 — motor vetorial do quadro branco
- Novo serviço `apps/api/src/studio/whiteboard.ts` para sanitizar SVGs e gerar uma sequência de quadros com revelação horizontal progressiva.
- O efeito atual é uma **revelação progressiva do desenho**, não uma simulação de mão desenhando cada traço individualmente. A revelação ocupa 2 segundos; depois o quadro permanece visível durante o restante da narração.
- A renderização dos quadros SVG usa o suporte SVG do próprio FFmpeg. Não foi adicionada dependência npm nem um rasterizador externo.

### Etapa 22 — biblioteca de desenhos científicos aprovados
- Nova migração `026_studio_whiteboard.sql`, tabela `studio_whiteboard_assets` e coluna `studio_scenes.whiteboard_asset_id`.
- Tela `/studio/quadro-branco` para cadastrar título, categoria, descrição e SVG.
- SVGs entram como `pending`; somente usuários com `studio.approve` podem aprovar/rejeitar. A auditoria registra criação, revisão e associação.
- A sanitização permite somente um conjunto restrito de elementos e atributos vetoriais. Bloqueia scripts, `foreignObject`, imagens, links, animações, atributos de evento e referências externas.
- A prévia de desenhos pendentes exige permissão de aprovação; a associação às cenas só aceita ativos aprovados.

### Etapa 23 — montagem de videoaulas de quadro branco
- A modalidade `whiteboard` agora pode gerar narração Gemini TTS por cena.
- Na página da aula, cada cena permite selecionar um desenho aprovado.
- A rota `POST /api/studio/lessons/:id/video/whiteboard-render` exige roteiro aprovado, áudio em todas as cenas e desenho aprovado associado a cada cena.
- O FFmpeg gera MP4 H.264 1920×1080 com áudio, sequência de revelação progressiva e SRT. O vídeo segue o mesmo fluxo de revisão humana e aprovação para entrar na biblioteca versionada.
- A modalidade híbrida também foi liberada para a rota de narração Gemini TTS, corrigindo uma divergência anterior entre a interface e a validação da API.

### Testes e validação desta entrega
- `apps/api/test/studio-whiteboard.test.ts`: **5/5 testes isolados aprovados**, incluindo um MP4 real gerado pelo FFmpeg e conferido pelo ffprobe (1920×1080, vídeo e áudio presentes).
- TypeScript estrito isolado do serviço e dos testes: aprovado.
- Análise sintática TypeScript/TSX dos arquivos alterados: executada separadamente.
- `npm ci --ignore-scripts --no-audit --no-fund` excedeu 300 segundos; portanto, não foi possível executar a suíte completa do monorepo, typecheck completo ou build completo. Não declarar o sistema todo validado.
- O teste real foi executado em Linux com FFmpeg que suporta SVG. Antes de usar no Windows, verificar se o `ffmpeg.exe` instalado também consegue ler SVG. O teste completo com FFmpeg, PostgreSQL e API deve ser feito no Windows Node 22+.

### Verificações antes de produção
1. Rodar `ATUALIZAR.bat`, `npm test`, `npm run typecheck` e `npm run build` no Windows.
2. Confirmar suporte SVG do FFmpeg instalado com um pequeno SVG de teste e verificar o MP4 com `ffprobe`.
3. Aplicar a migração 026 em banco de teste e validar permissões `studio.teachers`, `studio.approve` e `studio.produce`.
4. Cadastrar desenhos vetoriais reais do InstitutoVet, conferir a prévia e aprovar cada desenho antes de usar em aulas.
5. Renderizar uma aula piloto curta de quadro branco, revisar áudio, proporção, sequência visual, legendas e conteúdo científico antes de aprovar.
6. Manter cópia externa/off-site da mídia e do PostgreSQL; o backup local não protege contra perda do disco inteiro.


## Atualização de desenvolvimento — etapas 24 a 26 (17/11/2026)

### Etapa 24 — auditoria e endurecimento de segurança
- Revisada a matriz de permissões: as permissões usadas nas rotas correspondem ao catálogo em `apps/api/src/lib/permissions.ts`. Rotas públicas identificadas são intencionais: saúde, autenticação e webhook WhatsApp (este último protegido por HMAC-SHA256).
- `trustProxy` deixou de confiar indiscriminadamente em qualquer proxy no modo produção. Agora usa a lista explícita `TRUST_PROXY` (padrão `127.0.0.1`), que deve conter somente os IPs/CIDRs do proxy reverso real. Não usar `0.0.0.0/0`.
- O evento de login malsucedido deixou de gravar o e-mail informado em `audit.details`; registra somente `reason: invalid_credentials`.
- O instalador PowerShell valida os identificadores do banco, decodifica componentes percent-encoded da `DATABASE_URL`, escapa aspas simples da senha antes de montar SQL, cita identificadores e libera o buffer de senha temporário.
- `.gitignore` passou a excluir explicitamente `studio-media/` e `.env.*.local`.
- Atualização de dependências passou a usar `npm ci`, preservando o `package-lock.json` em vez de recalcular versões.

### Etapa 25 — operação no Windows e diagnóstico
- `INICIAR.bat` evita abrir processos duplicados quando API e painel já estão ativos, detecta conflito parcial nas portas e aguarda até 90 segundos pela resposta HTTP real da API e do Vite antes de abrir o navegador.
- Criado `DIAGNOSTICO.bat` e comando `npm run diagnose`.
- `apps/api/src/scripts/diagnose.ts` verifica Node 22+, configuração obrigatória sem imprimir segredos, conexão PostgreSQL, sincronização das migrações presentes no pacote, FFmpeg com decodificação SVG, `pg_dump`/`pg_restore`, escrita nas pastas de backup PostgreSQL e mídia, separação entre mídia e backup de mídia, provedores configurados e configuração parcial/completa do WhatsApp.
- Criado `apps/api/src/lib/preflight.ts` com funções puras de verificação e `apps/api/test/preflight.test.ts`.

### Etapa 26 — validação e checklist de implantação
- Criado `CHECKLIST-FINAL-IMPLANTACAO.md` com procedimento de instalação, configuração, testes, aula piloto e critérios de ativação das integrações externas.
- Testes isolados do módulo de pré-verificação: **3/3 aprovados** com TypeScript global e `node --test`.
- Análise sintática isolada dos arquivos TypeScript alterados: aprovada. FFmpeg 7.1.5 está disponível neste ambiente Linux; PostgreSQL/psql não está instalado nesta sessão.
- `npm ci --ignore-scripts --no-audit --no-fund` excedeu 300 segundos e não concluiu. Consequentemente, `npm test` falha por ausência de `tsx`; `npm run typecheck` e `npm run build` falham pela ausência de `@types/node`. **A suíte completa, typecheck, build, integração PostgreSQL e instalador Windows não estão validados nesta sessão.**
- Não foi possível executar `npm audit` de forma confiável porque a instalação/acesso ao registro de pacotes não concluiu. Fazer a auditoria oficial no PC Windows com internet após `npm ci`.

### Estado real do projeto ao fim deste bloco
- Código do AI Studio inclui modalidades ilustrada, híbrida e quadro branco, além da integração avatar/HeyGen, biblioteca versionada, aprovação humana, controle de custos e backup/restauração de mídia.
- O fluxo de avatar depende de chave HeyGen, IDs de avatar/voz e consentimento vigente do professor. O quadro branco depende de SVGs científicos cadastrados e aprovados.
- WhatsApp continua dependente de servidor HTTPS público, credenciais Meta e configuração do webhook. Buffer/redes sociais não está conectado no código final desta entrega; Cloudflare Pages e Hotmart têm seus próprios fluxos já descritos acima.
- A biblioteca, custos e backups de mídia ainda exigem validação em banco PostgreSQL real e teste no Windows.
- O pacote é uma versão candidata para homologação, **não uma versão certificada para produção**. A finalização só deve ser declarada após instalar no Windows do proprietário, passar `DIAGNOSTICO.bat`, `npm test`, `npm run typecheck`, `npm run build`, testar backup/restauração e produzir/revisar/aprovar uma aula piloto em cada modalidade utilizada.
