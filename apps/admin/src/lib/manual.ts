import type { Permission } from './api';

export interface ManualSection {
  id: string;
  group: string;
  title: string;
  /** Rota da aba no painel (para o botão "Abrir esta aba"). */
  route?: string;
  /** Permissão exigida pela aba. */
  perm?: Permission;
  summary: string;
  /** Quando vale a pena usar. */
  use?: string[];
  steps: string[];
  tips?: string[];
  cautions?: string[];
}

export const MANUAL_GROUPS = ['Comece aqui', 'Inteligência artificial', 'Conteúdo e ensino', 'Marketing e vendas', 'Site e integrações', 'Administração'] as const;

export const MANUAL: ManualSection[] = [
  // ───────────────────────── COMECE AQUI ─────────────────────────
  {
    id: 'primeiros-passos',
    group: 'Comece aqui',
    title: 'Como o sistema funciona',
    summary:
      'O INSTITUTOVET AI reúne três inteligências artificiais (ChatGPT, Gemini e Claude) e as ferramentas de trabalho do InstitutoVet: pesquisa, artigos, cursos e eBooks, marketing, videoaulas, funil de matrículas, vendas e site. A IA escreve e sugere; quem decide e aprova é sempre uma pessoa.',
    steps: [
      'Entre em https://ia.4vetmkt.com.br com seu e-mail e senha. Na primeira vez, troque a senha em "Minha conta" (canto inferior esquerdo).',
      'O menu da esquerda mostra apenas as abas que o seu usuário tem permissão de usar. Se faltar alguma aba, peça a um administrador para liberar em Usuários.',
      'Confira em "Agentes de IA" se as três IAs estão com a conexão funcionando (botão "Testar conexão"). Sem chave configurada, a IA não responde.',
      'Comece pelo "Console" para conversar com uma IA, ou siga uma das receitas da seção "Receitas para aproveitar ao máximo".',
      'Tudo o que as IAs produzem fica salvo no "Histórico"; tudo o que as pessoas fazem fica na "Auditoria".',
    ],
    tips: [
      'Regra de ouro do sistema: nada é publicado sozinho. Texto só fica "pronto" depois de aprovado na Central de Conteúdo.',
      'A IA só usa os fatos que você cadastra (fichas de cursos e eBooks, referências, notas). O que faltar sai marcado, nunca inventado.',
      'Sessões expiram depois de algumas horas: se a tela pedir login de novo, é normal.',
    ],
    cautions: [
      'Nunca escreva nome de tutor, nome de animal identificável ou dados pessoais nos pedidos às IAs.',
      'Nunca cole chaves de API no painel nem em conversas. As chaves ficam só no servidor.',
    ],
  },
  {
    id: 'receitas',
    group: 'Comece aqui',
    title: 'Receitas para aproveitar ao máximo',
    summary: 'Combinações de abas que entregam resultado completo. Cada receita usa várias abas em sequência.',
    steps: [
      'Do tema ao artigo no site: Tendências (pesquisar o tema) → Artigos (produzir a partir da tendência, informando referências reais) → Conteúdos (conferir marcações, preencher SEO, aprovar) → baixar em Markdown ou HTML → Site e SEO (para planejar a publicação).',
      'Lançar um curso ou eBook: Cursos e eBooks (ficha completa com dados reais) → "Gerar textos com IA" (página de vendas, e-mail, posts, perguntas frequentes) → Conteúdos (aprovar) → Marketing (planejar o calendário do lançamento) → Marketing (agendar os posts aprovados no Buffer).',
      'Calendário de redes sociais do mês: Marketing → "Planejar com IA" (escolha o período, posts por semana e objetivos) → abra cada post, gere o texto → Conteúdos (aprovar) → imagem, carrossel ou comercial de 15 s → enviar ao Buffer.',
      'Videoaula: AI Studio → "Nova videoaula" (tema, professor, modalidade, referências) → revisar e editar o roteiro → aprovar o roteiro → gerar cenas, narração e vídeo → aprovar o vídeo → ele entra na Biblioteca de vídeos.',
      'Tarefa difícil com opinião de três IAs: Console → modo "Colaborativo (agente diretor)". O diretor distribui, as IAs revisam umas às outras e você recebe uma versão consolidada com recomendação final.',
      'Atender quem pediu informação: WhatsApp (ou Funil de matrículas) → "Sugerir resposta" ou "Sugerir mensagem" → revisar → enviar. Depois acompanhe a pessoa no funil até a matrícula.',
      'Reunião mensal: Relatórios (uso das IAs, produção, marketing) + Inteligência comercial (vendas da Hotmart) → "Resumo executivo com IA" e "Análise comercial com IA" para montar a pauta.',
    ],
    tips: ['Comece sempre pelos dados reais (ficha do curso, referências, vendas importadas). Quanto melhor a base, melhor a resposta da IA.'],
  },
  {
    id: 'marcacoes',
    group: 'Comece aqui',
    title: 'Marcações, aprovações e termos',
    summary: 'As marcações abaixo aparecem nos textos quando falta informação ou conferência. Elas existem para proteger o InstitutoVet de conteúdo sem base.',
    steps: [
      '[FONTE NECESSÁRIA]: a afirmação precisa de referência. Procure a fonte original, acrescente ao texto e apague a marcação.',
      '[CONFERIR DOSE]: toda dose de medicamento deve ser conferida em fonte confiável (bula, formulário, livro-texto) antes de aprovar.',
      '[INFORMAÇÃO NECESSÁRIA: ...]: faltava um dado real na ficha do curso ou eBook (preço, data, carga horária, etc.). Preencha a ficha e gere de novo, ou complete o texto à mão.',
      'Rascunho → Em revisão → Aprovado → Publicado: é o caminho de todo conteúdo na Central de Conteúdo. "Pedir ajustes" exige dizer o que precisa mudar.',
      'Se alguém editar e salvar um conteúdo já aprovado, a aprovação deixa de valer e ele volta a rascunho.',
    ],
    cautions: ['Enquanto houver marcação pendente no texto, o conteúdo não pode ser aprovado. Isso é proposital.'],
  },

  // ───────────────────────── INTELIGÊNCIA ARTIFICIAL ─────────────────────────
  {
    id: 'painel',
    group: 'Inteligência artificial',
    title: 'Painel',
    route: '/',
    summary: 'Visão geral do uso das IAs e da atividade da equipe.',
    steps: [
      'Veja no topo os números dos últimos 30 dias: chamadas às IAs, erros, tempo médio de resposta e tokens.',
      'O gráfico "Chamadas por IA" mostra os últimos 14 dias. Cada chamada conta uma vez, mesmo quando a IA devolve erro.',
      '"Atividade recente" lista o que foi feito por último no sistema.',
      'Os avisos no alto levam direto ao que precisa de atenção: conteúdos aguardando aprovação (botão "Revisar agora"), backup atrasado e chaves de IA que faltam.',
    ],
    tips: ['Muitos erros em uma IA específica costumam indicar chave vencida ou limite de uso. Teste em Agentes de IA.'],
  },
  {
    id: 'agentes',
    group: 'Inteligência artificial',
    title: 'Agentes de IA',
    route: '/agentes',
    summary: 'Mostra as IAs disponíveis (ChatGPT, Gemini e Claude), o modelo padrão de cada uma e se a conexão está funcionando.',
    steps: [
      'Clique em "Testar conexão" em cada IA. O sistema faz uma chamada real à API oficial e registra o resultado.',
      '"Ver modelos disponíveis" lista os modelos que a chave consegue usar.',
      'Se uma IA aparecer sem chave, a chave precisa ser colocada no servidor (veja a seção "Chaves e atualização do servidor").',
    ],
    tips: [
      'Teste depois de trocar uma chave e antes de iniciar produções longas (artigos, pesquisas, videoaulas).',
      'O sistema foi feito para receber novas IAs no futuro sem mudar o resto.',
    ],
    cautions: ['Chaves de API têm validade e limites. Renove antes de vencer e confira o faturamento da conta no fornecedor (principalmente no Gemini).'],
  },
  {
    id: 'console',
    group: 'Inteligência artificial',
    title: 'Console',
    route: '/console',
    perm: 'ai.use',
    summary: 'O lugar para pedir qualquer coisa às IAs: uma só, ou várias coordenadas por um agente diretor.',
    use: ['Perguntas e rascunhos rápidos', 'Comparar respostas', 'Tarefas grandes que se beneficiam de revisão cruzada'],
    steps: [
      'Escolha o modo: "Uma IA" ou "Colaborativo (agente diretor)".',
      'Modo uma IA: selecione a IA, se quiser o modelo, escreva a solicitação e envie. Use o campo de título para achar depois no Histórico.',
      'Modo colaborativo: escolha o agente diretor e quem participa ("O diretor decide" ou "Eu escolho"). O diretor divide a tarefa, cada IA faz a sua parte, uma revisa o trabalho da outra e o diretor entrega a versão consolidada com uma recomendação final.',
      'Use "Instruções de papel" para fixar público, tom e limites (exemplo: "Público: tutores de cães. Tom acessível. Sem doses de medicamentos.").',
      'O modo colaborativo leva alguns minutos. Você pode sair da tela: a tarefa continua e aparece no Histórico.',
      'Gostou da resposta? Use "Criar conteúdo" para transformá-la em rascunho na Central de Conteúdo.',
    ],
    tips: [
      'Pedidos específicos (quem lê, para que serve, tamanho, o que evitar) rendem muito mais.',
      'Para decisões importantes, o modo colaborativo traz opiniões independentes e aponta divergências.',
    ],
    cautions: ['O modo colaborativo consome mais créditos de IA do que o modo de uma IA.', 'Não inclua dados que identifiquem tutores ou pacientes.'],
  },
  {
    id: 'historico',
    group: 'Inteligência artificial',
    title: 'Histórico',
    route: '/historico',
    summary: 'Registro de todas as solicitações feitas às IAs, com a resposta, o modelo usado, o tempo e os tokens.',
    steps: [
      'Filtre por IA ou navegue pelas páginas. Cada linha mostra data, solicitação, usuário e situação.',
      'Clique em uma linha para ver o detalhe: instruções de papel, cada resposta, erros, fontes e, nas tarefas colaborativas, o passo a passo do diretor.',
      'Em uma resposta boa, use "Criar conteúdo" para levá-la à Central de Conteúdo.',
    ],
    tips: ['Pesquisas de tendências, produções de artigos e análises (relatórios e vendas) também ficam registradas aqui, com a etiqueta do tipo.'],
    cautions: ['Quem não tem a permissão de ver o histórico de todos enxerga apenas as próprias solicitações.'],
  },
  {
    id: 'tendencias',
    group: 'Inteligência artificial',
    title: 'Tendências veterinárias',
    route: '/tendencias',
    perm: 'ai.use',
    summary: 'As IAs pesquisam na internet ao mesmo tempo e uma delas consolida o resultado em tendências com fontes, nível de evidência e ideias de artigo, curso e post.',
    use: ['Descobrir o que está em alta em uma especialidade', 'Escolher pautas de artigos e posts', 'Validar ideias de cursos'],
    steps: [
      'Em "Nova pesquisa", informe a área ou tema (exemplo: neurologia de cães e gatos). O foco é opcional e afina a busca.',
      'Escolha o público dos conteúdos e o período a considerar.',
      'Escolha quem consolida o relatório e quais IAs pesquisam na internet. Mais IAs significam mais fontes e checagem cruzada, mas maior custo. Cada IA faz até 6 buscas.',
      'Clique em "Pesquisar tendências" e aguarde. A pesquisa fica na lista "Pesquisas recentes"; use "Abrir" para ver o relatório.',
      'No relatório, abra as fontes de cada tendência e use as ideias de artigo, curso e post como ponto de partida (por exemplo, enviando a tendência para a aba Artigos).',
    ],
    tips: ['Uma tendência encontrada por duas ou mais IAs é mais confiável.'],
    cautions: [
      'Os links vêm da busca oficial de cada IA, e o sistema retira tendências sem fonte. Mesmo assim, abra as fontes antes de usar: a IA pode interpretar mal uma página.',
      'As buscas na internet são cobradas à parte pelos fornecedores.',
    ],
  },
  {
    id: 'relatorios',
    group: 'Inteligência artificial',
    title: 'Relatórios gerenciais',
    route: '/relatorios',
    perm: 'reports.view',
    summary: 'Uso e custo das IAs, produção de conteúdo, marketing e atividade da equipe, comparados com o período anterior de mesmo tamanho. Tudo vem dos registros do sistema.',
    steps: [
      'Escolha o período (por exemplo, últimos 30 ou 90 dias). Cada indicador mostra a comparação com o período anterior.',
      'Percorra os blocos: respostas das IAs por dia, uso por modelo (tokens, latência, custo), erros mais frequentes, produção de conteúdo (criados, aprovados, ajustes, tempo até aprovar), marketing, pesquisas e catálogo, e atividade por pessoa.',
      '"Exportar planilha (CSV)" baixa os números para Excel.',
      '"Resumo executivo com IA": a IA escreve um resumo apenas com os números do relatório, sem inventar dados nem afirmar causas.',
      'Em "Preços dos modelos", informe o preço em dólares por 1 milhão de tokens (entrada e saída) e a origem do preço. Só então o custo estimado aparece.',
    ],
    cautions: [
      'Sem preço cadastrado, o modelo fica fora da estimativa de custo.',
      'As buscas na internet feitas pelas IAs são cobradas à parte e não entram na estimativa.',
      'Só quem gerencia os agentes de IA pode alterar os preços.',
    ],
  },

  // ───────────────────────── CONTEÚDO E ENSINO ─────────────────────────
  {
    id: 'artigos',
    group: 'Conteúdo e ensino',
    title: 'Artigos científicos',
    route: '/artigos',
    perm: 'content.edit',
    summary: 'Produção em quatro etapas: pesquisa, redação, revisão crítica e versão final. O resultado vira rascunho na Central de Conteúdo para a sua aprovação.',
    steps: [
      'Preencha o formulário do tipo de artigo (tema, público, objetivo e demais campos). Se veio de uma tendência, os campos já vêm preenchidos.',
      'Em "Referências", coloque artigos, diretrizes e livros reais. Se vieram páginas da internet de uma tendência, confira cada uma e troque, sempre que possível, pelas referências científicas originais.',
      'Em "Qual IA faz cada etapa", escolha as IAs. Se uma falhar, outra configurada assume automaticamente. Usar IAs diferentes na redação e na revisão deixa a revisão mais independente.',
      'Clique em "Produzir artigo". Acompanhe as etapas em "Produções recentes".',
      'Ao terminar, abra o rascunho na Central de Conteúdo, resolva as marcações e envie para aprovação.',
    ],
    tips: ['Para relatos de caso, descreva apenas o que aconteceu no caso: a IA é orientada a não acrescentar nada.'],
    cautions: [
      'As IAs não podem inventar referências: só citam o que você informar. O que precisar de fonte sai como [FONTE NECESSÁRIA] e toda dose como [CONFERIR DOSE].',
      'Não coloque nome do animal, do tutor nem dados que identifiquem pessoas.',
    ],
  },
  {
    id: 'conteudos',
    group: 'Conteúdo e ensino',
    title: 'Central de Conteúdo',
    route: '/conteudos',
    perm: 'content.edit',
    summary: 'Onde artigos, páginas de cursos e eBooks e posts vão do rascunho à aprovação. Nada sai sem ser aprovado.',
    steps: [
      'Use a busca e os filtros de situação para achar um conteúdo. O alerta "Aguardando aprovação" mostra o que depende de alguém com permissão.',
      '"Novo conteúdo" cria um texto do zero. Também chegam aqui os rascunhos vindos do Console, do Histórico, dos Artigos, do Catálogo e do Marketing.',
      'No editor, escreva em Markdown (## subtítulo, **negrito**, - lista) e use "Pré-visualizar". Salve antes de pedir sugestões.',
      'Preencha palavra-chave principal, endereço (slug) e resumo. "Sugerir com IA" propõe título SEO, descrição, palavra-chave e slug; revise e clique em "Usar sugestão".',
      '"Verificação de SEO" avalia título, descrição, palavra-chave, slug, tamanho e subtítulos.',
      'Em "Conferir antes de aprovar", resolva cada marcação pendente. Depois clique em "Enviar para aprovação".',
      'Quem tem permissão de aprovar pode "Aprovar", "Pedir ajustes" ou "Recusar". A caixa de confirmação declara que fatos, doses, indicações e referências foram conferidos.',
      'Conteúdo aprovado pode ser entregue: "Baixar .md", "Copiar Markdown" ou "Copiar HTML". Depois de publicar onde quiser, use "Marcar como publicado" e informe o endereço.',
      'O histórico do conteúdo registra cada decisão (quem, quando e observação).',
    ],
    tips: ['Se precisar corrigir algo já aprovado, edite e salve: o texto volta a rascunho e precisa de nova aprovação.'],
    cautions: ['Enquanto aguarda aprovação, o texto fica travado. Se quiser mexer, peça ajustes ou reabra como rascunho.'],
  },
  {
    id: 'catalogo',
    group: 'Conteúdo e ensino',
    title: 'Cursos e eBooks',
    route: '/catalogo',
    summary: 'Cadastro com os dados reais de cada curso e eBook. É a base de verdade que as IAs usam para escrever página de vendas, descrição, e-mail, posts e perguntas frequentes.',
    steps: [
      'Clique em "+ Novo curso" ou "+ Novo eBook" e preencha a ficha: identificação, resumo, público, o que a pessoa aprende (um item por linha), programa ou sumário, diferenciais, modalidade, carga horária, certificado, datas, local, páginas, formatos, ISBN, preço, condição de pagamento e link de venda.',
      'Preencha só informações reais. O que ficar vazio aparece nos textos como [INFORMAÇÃO NECESSÁRIA] e impede a aprovação do texto.',
      'Salve. O quadro "Ainda sem:" lista o que falta na ficha.',
      'Em "Gerar textos com IA", escolha a IA que escreve, acrescente uma orientação extra (opcional) e clique em "Gerar rascunho". O texto vai para a Central de Conteúdo.',
      'Use "Marcar como à venda", "Voltar para preparação" e "Arquivar" para controlar a situação do item. Itens arquivados não geram textos até serem reativados.',
    ],
    tips: [
      'As "Notas internas" nunca são enviadas às IAs: use para lembretes da equipe.',
      'Preço aceita formato brasileiro (1.497,00) e 0 para gratuito.',
      'O catálogo alimenta o Marketing (planejamento), o Funil (interesse por curso) e a Inteligência comercial (ligação com produtos da Hotmart).',
    ],
    cautions: ['Salve as alterações antes de gerar textos: a IA usa a ficha salva.'],
  },
  {
    id: 'studio',
    group: 'Conteúdo e ensino',
    title: 'AI Studio (videoaulas)',
    route: '/studio',
    perm: 'studio.produce',
    summary: 'Central de produção de videoaulas: o sistema pesquisa, planeja, escreve e revisa o roteiro; depois, com a aprovação do professor, gera cenas, narração, slides ou quadro branco e monta o vídeo.',
    use: ['Aulas de cursos e pós-graduações', 'Conteúdo educativo em vídeo com revisão técnica'],
    steps: [
      'Se a aula terá professor-avatar ou voz própria, cadastre antes o professor em "Professores" e registre a autorização de uso de imagem e voz.',
      'Em "Nova videoaula", informe o tema, o curso do catálogo (ou o nome), a disciplina, o professor, a duração e a modalidade: A (professor avatar), B (quadro branco), C (aula ilustrada) ou D (híbrida, professor e slides).',
      'Preencha os objetivos de aprendizagem, as referências (uma por linha; viram R1, R2…) e, se quiser, trechos do seu material (viram M1).',
      'Confira a sugestão de IA para cada etapa (pesquisa precisa de uma IA com busca na internet) e clique em "GERAR VIDEOAULA".',
      'Abra a aula. As etapas correm em ordem: pesquisa, plano de aula, roteiro e revisão técnica. Use "Refazer a partir de" para repetir uma etapa.',
      'Revise o roteiro: o painel mostra duração estimada, marcações pendentes, contas conferidas e trechos sem fonte. Edite nos campos e "Salvar nova versão" (as anteriores ficam guardadas).',
      'Quem tem a permissão de aprovar roteiros clica em "Aprovar roteiro". A versão é congelada e é a única que segue para o vídeo. Itens de gravidade alta exigem uma descrição do que foi verificado.',
      'Gere as cenas, depois a narração ("Gerar narração das cenas"). Conforme a modalidade: gerar slides ilustrados, renderizar o quadro branco, montar a videoaula MP4, compor o vídeo híbrido ou gerar o vídeo do professor no HeyGen.',
      'Assista ao vídeo e clique em aprovar. Só então ele entra na Biblioteca de vídeos.',
    ],
    tips: [
      'Em "Quadro branco" (Desenhos científicos), envie desenhos vetoriais (SVG) próprios; depois de aprovados, associe-os às cenas.',
      'Na aula híbrida, a voz é a do professor no HeyGen; cada slide fica na tela pelo tempo proporcional ao seu trecho.',
      'Gere uma aula piloto curta antes de produzir um curso inteiro.',
    ],
    cautions: [
      'Nada segue para vídeo sem o roteiro aprovado; nada entra na biblioteca sem o vídeo aprovado.',
      'Refazer a narração de todas as cenas substitui a anterior e é cobrado de novo.',
      'O HeyGen cobra da sua conta ao gerar o avatar. Sem autorização vigente de imagem e voz, não há avatar nem voz própria.',
      'A geração de narração pelo Gemini exige faturamento ativo na conta do Google.',
    ],
  },
  {
    id: 'studio-biblioteca',
    group: 'Conteúdo e ensino',
    title: 'AI Studio: Biblioteca de vídeos',
    route: '/studio/biblioteca',
    perm: 'studio.produce',
    summary: 'Lista somente os vídeos aprovados. Cada nova aprovação cria uma versão preservada.',
    steps: [
      'Pesquise por tema, curso ou professor e filtre por curso.',
      'Assista ao vídeo e use "Abrir aula de origem" para voltar ao roteiro da aula.',
      'Vídeos recém-gerados só aparecem aqui depois da aprovação humana.',
    ],
  },
  {
    id: 'studio-operacoes',
    group: 'Conteúdo e ensino',
    title: 'AI Studio: Custos e armazenamento',
    route: '/studio/operacoes',
    perm: 'studio.produce',
    summary: 'Custos por provedor, limites financeiros, backup da mídia e restauração com verificação de integridade.',
    steps: [
      'Veja o custo registrado no mês, o total de arquivos de mídia e o espaço livre no volume.',
      'Em "Limites de consumo", defina o limite mensal e o limite por aula (em dólares). A trava automática protege a narração do Gemini.',
      'Em "Lançar custo de serviço externo", registre valores que não chegam sozinhos (por exemplo, fatura do HeyGen), com referência da fatura.',
      '"Criar backup manual agora" copia os arquivos do AI Studio. Em "Histórico de backups", use "Verificar" para conferir a integridade. "Restaurar" exige digitar RESTAURAR.',
    ],
    cautions: [
      'Os demais custos (fora a narração) são contabilizados, mas não bloqueados automaticamente.',
      'Lançamentos manuais devem ser conferidos com a fatura do fornecedor.',
      'O backup do banco de dados (aba Backups) é independente do backup da mídia.',
      'Só quem gerencia IA altera os limites; só quem tem permissão de backup cria ou restaura.',
    ],
  },
  {
    id: 'studio-quadro-branco',
    group: 'Conteúdo e ensino',
    title: 'AI Studio: Desenhos científicos',
    route: '/studio/quadro-branco',
    perm: 'studio.produce',
    summary: 'Biblioteca de desenhos vetoriais (SVG) enviados pela equipe e liberados só depois de revisão humana, para uso no quadro branco e nas aulas ilustradas.',
    steps: [
      'Em "Novo desenho vetorial", informe título, categoria (anatomia, fisiologia, fórmula…), descrição e cole o conteúdo SVG.',
      'Clique em "Enviar para revisão": o desenho entra como pendente e ainda não pode ser usado.',
      'Um revisor usa "Aprovar" ou "Rejeitar". Os aprovados passam a aparecer nas cenas da videoaula.',
    ],
    cautions: ['O limite é de 500 KB. Scripts, imagens externas, links e referências remotas são bloqueados por segurança.'],
  },
  {
    id: 'studio-professores',
    group: 'Conteúdo e ensino',
    title: 'AI Studio: Professores',
    route: '/studio/professores',
    perm: 'studio.produce',
    summary: 'Cadastro dos professores, com avatar, voz e a autorização formal de uso de imagem e voz.',
    steps: [
      'Clique em "+ Novo professor" e preencha nome, especialidade, minibiografia e cursos vinculados.',
      'Em "Avatar e voz", informe o ID do avatar e da voz no HeyGen e escolha a voz da narração (padrão Gemini, voz clonada ou voz do HeyGen).',
      'Registre a autorização: onde está o termo assinado e a data de assinatura.',
      'Para encerrar o uso, use "Revogar": avatar e voz própria saem do cadastro.',
    ],
    cautions: ['Sem autorização vigente, as aulas usam a voz padrão e nenhum avatar. O texto do termo deve ser revisado por advogado.'],
  },

  // ───────────────────────── MARKETING E VENDAS ─────────────────────────
  {
    id: 'marketing',
    group: 'Marketing e vendas',
    title: 'Marketing e redes sociais',
    route: '/marketing',
    summary: 'Calendário de publicações. As IAs sugerem a programação a partir dos seus cursos, eBooks, tendências e artigos aprovados e escrevem cada post. Nenhum post fica pronto sem o texto aprovado.',
    steps: [
      'Navegue pelo mês no calendário e filtre por canal. Dois cliques em um dia criam um post naquela data; "+ Novo post" também cria.',
      '"Planejar com IA": escolha o período (até 2 meses), a IA que planeja, quantos posts por semana em cada canal (deixe 0 nos que não usa) e os objetivos. Os posts sugeridos entram como "ideia".',
      'Abra um post e preencha tema, formato, objetivo, abordagem e o "Material de base" (a IA só usa fatos dele: escolha um curso/eBook ou cole notas).',
      '"Gerar texto com IA": o texto vai como rascunho para a Central de Conteúdo. Revise, envie para revisão e aprove lá.',
      'Com o texto aprovado, use "Marcar como pronto".',
      'Imagem: com o texto pronto, clique em gerar imagem com IA, peça ajustes se precisar e depois clique em "Aprovar imagem".',
      'Carrossel: escreva um slide por linha (de 2 a 10), gere e aprove.',
      'Comercial de 15 segundos: clique em gerar o vídeo vertical com IA, assista como se estivesse no celular e depois clique em "Aprovar".',
      '"Publicar nas redes (Buffer)": escolha a rede, quando (data e hora, próximo horário da fila ou agora), o endereço público da imagem e, no Instagram, se é feed ou story. Clique em "Enviar ao Buffer". Depois, "Atualizar situação" confere se publicou e "Tirar da programação" cancela.',
      'Publicou por fora do sistema? Use "Marcar como publicado" e informe o endereço.',
    ],
    tips: [
      'Reaproveite: um artigo aprovado vira vários posts, e a ficha do curso alimenta o planejamento.',
      'Use "Usar um texto já existente" para ligar ao post um texto que já está na Central de Conteúdo.',
    ],
    cautions: [
      'O Buffer só aceita o post se o texto estiver aprovado. Para o Instagram, a imagem precisa estar em um endereço público (https) e continuar no ar até a publicação.',
      'Se o Buffer não estiver ligado, a chave BUFFER_API_KEY precisa ser configurada no servidor.',
      'Quem envia ao Buffer precisa da permissão de publicação.',
      'Confira preços, datas, nomes e resultados na imagem e no vídeo antes de aprovar. A IA pode errar.',
      'Use pessoas (professores ou alunos) somente com autorização de uso de imagem.',
    ],
  },
  {
    id: 'funil',
    group: 'Marketing e vendas',
    title: 'Funil de matrículas',
    route: '/funil',
    perm: 'leads.view',
    summary: 'Interessados em cursos, pós-graduações, imersões e livros, do primeiro contato à matrícula.',
    steps: [
      'Clique em "+ Novo interessado" e informe nome, telefone/WhatsApp, e-mail, curso ou livro de interesse, como chegou, próxima ação e data. O sistema avisa se a pessoa já existe.',
      'O quadro mostra as colunas do funil: novo, contato, proposta, matriculado e não seguiu. Mude o estágio pelo cartão; para "não seguiu", informe o motivo.',
      'Os indicadores mostram quantos estão em andamento, matriculados, taxa de conversão e ações atrasadas.',
      'Abra a ficha da pessoa para editar, registrar contatos e anotações, e usar "Sugerir mensagem" (a IA usa só a ficha do curso e o histórico; recebe apenas o primeiro nome).',
      'Use "Copiar" ou "Abrir no WhatsApp", e depois "Registrar como enviada".',
      'Quando a pessoa comprar, "Ligar venda" usando o código da transação da Hotmart (a venda precisa já estar importada na Inteligência comercial). O interessado vira matriculado.',
      'As tabelas "Por curso ou livro" e "Por origem" mostram onde a conversão acontece.',
    ],
    tips: ['Quando o WhatsApp estiver ligado, quem escrever entra no funil sozinho.'],
    cautions: [
      'Marque "autorizou receber divulgação" e informe como autorizou somente se houve autorização real (LGPD). Responder a quem pediu informação não depende dela; enviar divulgação depois, sim.',
      'Quem pediu para não ser contatado fica marcado e não deve receber mensagens.',
      '"Baixar os dados (.json)" atende pedido de cópia dos dados; "Anonimizar" apaga nome, telefone, e-mail e anotações e não pode ser desfeito. Ambos ficam na Auditoria.',
    ],
  },
  {
    id: 'whatsapp',
    group: 'Marketing e vendas',
    title: 'WhatsApp',
    route: '/whatsapp',
    perm: 'whatsapp.view',
    summary: 'Conversas do WhatsApp do InstitutoVet dentro do sistema. Cada pessoa que escreve entra no Funil de matrículas, e a IA sugere a resposta com base na ficha do curso.',
    steps: [
      'Escolha uma conversa na lista da esquerda.',
      'Clique em "Sugerir resposta" para a IA propor o texto, ou escreva o seu.',
      'Revise e clique em "Enviar". Só sai mensagem quando alguém clica em Enviar.',
      'Use o link "ficha no funil" para acompanhar a pessoa.',
    ],
    cautions: [
      'Se aparecer "O WhatsApp ainda não está ligado ao sistema", falta configurar a integração com a Meta no servidor.',
      'Passadas 24 horas da última mensagem da pessoa, o WhatsApp só permite modelos aprovados pela Meta; esse envio ainda não está disponível aqui.',
      'Complete as marcações [INFORMAÇÃO NECESSÁRIA] antes de enviar. Quem pediu para não receber mensagens só deve ser respondido se escrever de novo.',
    ],
  },
  {
    id: 'comercial',
    group: 'Marketing e vendas',
    title: 'Inteligência comercial',
    route: '/comercial',
    perm: 'sales.view',
    summary: 'Vendas de cursos e eBooks importadas da Hotmart. Todos os números vêm das vendas importadas; nada é estimado.',
    steps: [
      'Para importar, escolha o período (até 3 anos por vez) e clique em "Importar este período". Importar o mesmo período de novo só atualiza o que mudou.',
      'Escolha o período de análise (por exemplo, últimos 90 dias ou 12 meses) e veja: faturamento bruto, vendas pagas, ticket médio, taxa de reembolso, compradores, taxas da Hotmart, pendentes e não concluídas.',
      'O gráfico mostra o faturamento por mês. As tabelas mostram vendas por produto, origem (parâmetro sck/src do link), forma de pagamento e todas as transações por status.',
      'Em "Por produto", ligue cada produto da Hotmart ao curso ou eBook do catálogo.',
      '"Baixar CSV" exporta; "Pedir análise" faz a IA comentar os números (ela recebe só os números, sem dados de compradores).',
    ],
    cautions: [
      'Os valores são brutos (o que o comprador pagou) e não descontam comissões de afiliados ou coprodutores.',
      'O sistema não guarda dados pessoais dos compradores; guarda só um código anônimo para saber quem volta a comprar.',
      'Se a Hotmart não estiver configurada, veja o passo a passo em Integrações. Importar exige a permissão de importação.',
    ],
  },

  // ───────────────────────── SITE E INTEGRAÇÕES ─────────────────────────
  {
    id: 'site',
    group: 'Site e integrações',
    title: 'Site e SEO',
    route: '/site',
    perm: 'site.manage',
    summary: 'Cópia com versões do site publicado no Cloudflare Pages, auditoria de SEO e melhorias sugeridas pelas IAs. Nada vai ao ar sozinho.',
    steps: [
      'Clique em "Copiar o site publicado agora". A cópia lê só as páginas públicas e vira uma versão do site.',
      'Abra a versão. O resumo mostra páginas, erros de SEO, avisos e dicas, além de problemas gerais do site.',
      'Na auditoria por página, filtre "Só páginas com erro ou aviso".',
      'Marque até 10 páginas e peça à IA um título e uma descrição melhores (baseados só no conteúdo da página).',
      'Em "Alterações para aprovar", compare o antes e o depois e use "Aprovar" ou "Recusar" (com motivo). Quem propôs não aprova a própria alteração: outra pessoa com permissão precisa aprovar.',
      'Aprovadas as alterações, gere a nova versão (a anterior continua igual) e "Baixar pacote para publicar (.zip)".',
      'Publique no Cloudflare: Workers e Pages → institutovet-site → Criar implantação → envie o .zip. Confira o site e, se algo der errado, use o "Rollback" do Cloudflare.',
    ],
    tips: ['Páginas montadas por JavaScript podem ficar sem descrição: nesses casos a descrição deve ser escrita pela equipe.'],
    cautions: [
      'Arquivos internos do Cloudflare (_redirects, _headers, funções) podem não aparecer na cópia.',
      'Versões de teste do site podem ter a marca noindex: antes de ir para o endereço oficial ela precisa sair.',
    ],
  },
  {
    id: 'integracoes',
    group: 'Site e integrações',
    title: 'Integrações',
    route: '/integracoes',
    perm: 'integrations.manage',
    summary: 'Conexões com serviços externos: Hotmart (vendas), Cloudflare Pages (site) e Buffer (redes sociais).',
    steps: [
      'Em cada serviço, "Como configurar" mostra o passo a passo para criar a credencial no site do fornecedor.',
      'As credenciais são colocadas no servidor (veja "Chaves e atualização do servidor"), nunca no painel.',
      'Depois de configurar, clique em "Testar conexão". O resultado fica registrado.',
      'Hotmart: o teste mostra a estrutura dos dados de vendas (só nomes dos campos). Cloudflare: lista os projetos e de onde vêm os arquivos. Buffer: lista as redes conectadas.',
    ],
    cautions: ['O Cloudflare é somente leitura: nada é alterado no site por essa conexão.'],
  },

  // ───────────────────────── ADMINISTRAÇÃO ─────────────────────────
  {
    id: 'usuarios',
    group: 'Administração',
    title: 'Usuários e permissões',
    route: '/usuarios',
    perm: 'users.manage',
    summary: 'Cada pessoa tem suas próprias permissões. Toda alteração fica na auditoria.',
    steps: [
      'Clique em "Novo usuário", informe nome, e-mail e uma senha inicial de, no mínimo, 10 caracteres.',
      'Marque apenas as permissões necessárias (cada uma descreve o que libera). "Superadministrador" tem todas, inclusive as futuras.',
      'Para alterar, use "Editar": ajuste permissões, defina nova senha (deixe vazio para manter) ou desmarque "Conta ativa" para bloquear o acesso.',
    ],
    tips: [
      'Separe quem escreve de quem aprova: dê "criar e editar conteúdos" a uma pessoa e "aprovar conteúdos" a outra.',
      'No AI Studio, o professor responsável deve ter a permissão de aprovar roteiros.',
      'Prefira desativar a conta de quem sai da equipe em vez de apagar: o histórico é preservado.',
    ],
    cautions: ['Use superadministrador só para quem realmente administra o sistema.'],
  },
  {
    id: 'auditoria',
    group: 'Administração',
    title: 'Auditoria',
    route: '/auditoria',
    perm: 'audit.view',
    summary: 'Registro de todas as ações e alterações. Não pode ser editado pelo painel.',
    steps: [
      'Filtre pelo tipo de ação (por exemplo, acesso ou usuários) e navegue pelas páginas.',
      'Clique em uma linha para ver os detalhes da ação, quem fez e de qual endereço.',
    ],
    tips: ['Use para entender "quem aprovou", "quem mudou a permissão" e investigar acessos estranhos.'],
  },
  {
    id: 'backups',
    group: 'Administração',
    title: 'Backups',
    route: '/backups',
    perm: 'backup.manage',
    summary: 'Cópias do banco de dados (usuários, histórico das IAs, conteúdos, auditoria). Cada backup é verificado depois de gerado.',
    steps: [
      'O sistema faz backup automático e mostra o último e o próximo. "Fazer backup agora" cria um manual (por exemplo, antes de uma mudança grande).',
      'O histórico mostra data, tipo, situação, tamanho e arquivo. Os backups manuais nunca são apagados; os automáticos seguem a retenção configurada.',
      'A restauração substitui todo o banco e por isso não é feita pelo painel: peça ao responsável técnico, que faz a restauração com conferência de integridade e cópia de segurança do estado atual.',
    ],
    cautions: [
      'No servidor, os backups ficam no mesmo servidor do sistema. Para proteção real, mantenha também uma cópia externa (fora do servidor).',
      'Os textos de ajuda desta aba que citam arquivos .bat e o computador do escritório valem para a versão antiga, instalada no PC.',
    ],
  },
  {
    id: 'minha-conta',
    group: 'Administração',
    title: 'Minha conta',
    route: '/minha-conta',
    summary: 'Troca da sua própria senha.',
    steps: [
      'Informe a senha atual, a nova senha (mínimo 10 caracteres) e repita a nova senha.',
      'Clique em "Salvar nova senha".',
    ],
    tips: ['Use uma senha longa e exclusiva para este sistema.'],
  },
  {
    id: 'servidor',
    group: 'Administração',
    title: 'Chaves e atualização do servidor',
    summary: 'Para quem administra o servidor. As chaves das IAs e das integrações, e as atualizações do sistema, são feitas no servidor, nunca pelo painel.',
    steps: [
      'Chaves: ficam no arquivo deploy/.env dentro da pasta institutovet-ai do servidor (OPENAI_API_KEY, GEMINI_API_KEY, ANTHROPIC_API_KEY, HOTMART_*, CLOUDFLARE_*, BUFFER_API_KEY, WHATSAPP_*, HEYGEN_API_KEY).',
      'Depois de alterar o .env, entre na pasta deploy e recrie a API: docker compose up -d --force-recreate api. Depois use "Testar conexão" em Agentes de IA e Integrações.',
      'Atualizar o sistema: envie as alterações ao GitHub, no servidor rode git pull dentro de institutovet-ai e, na pasta deploy, docker compose up -d --build. As migrações do banco rodam sozinhas.',
      'Não troque o JWT_SECRET: ele protege as sessões e gera o código anônimo dos compradores da Hotmart.',
    ],
    cautions: [
      'Antes de qualquer atualização grande, faça um backup manual na aba Backups.',
      'Os textos das telas Agentes de IA, Integrações e Backups que citam "EDITAR-CHAVES.bat" ou "REINICIAR.bat" referem-se à versão antiga instalada no PC.',
    ],
  },
];
