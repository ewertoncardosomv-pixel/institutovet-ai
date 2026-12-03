const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const number = new Intl.NumberFormat('pt-BR');

export const fmtDateTime = (iso: string | null | undefined) => (iso ? dateTime.format(new Date(iso)) : '—');
export const fmtNumber = (n: number | null | undefined) => (n === null || n === undefined ? '—' : number.format(n));
export const fmtMs = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
export const fmtDay = (ymd: string) => {
  const [, m, d] = ymd.split('-');
  return `${d}/${m}`;
};

export const ACTION_LABELS: Record<string, string> = {
  'auth.login': 'Entrou no sistema',
  'auth.login_failed': 'Tentativa de login recusada',
  'auth.logout': 'Saiu do sistema',
  'auth.password_changed': 'Alterou a própria senha',
  'user.created': 'Criou usuário',
  'user.updated': 'Alterou usuário',
  'user.password_reset': 'Redefiniu senha de usuário',
  'ai.provider_tested': 'Testou conexão de IA',
  'ai.request': 'Enviou solicitação a uma IA',
  'ai.collaboration_started': 'Iniciou tarefa colaborativa',
  'ai.collaboration_finished': 'Tarefa colaborativa terminou',
  'ai.pipeline_started': 'Iniciou produção de artigo',
  'ai.pipeline_finished': 'Produção de artigo terminou',
  'catalog.created': 'Cadastrou curso/eBook',
  'catalog.updated': 'Editou curso/eBook',
  'catalog.status_changed': 'Mudou situação de curso/eBook',
  'catalog.copy_generated': 'Gerou texto de divulgação',
  'marketing.post_created': 'Criou post no calendário',
  'marketing.post_updated': 'Editou post do calendário',
  'marketing.post_status': 'Mudou situação de post',
  'marketing.comercial_generated': 'Gerou o comercial de 15 s de um post',
  'marketing.video_uploaded': 'Enviou o vídeo de um post',
  'marketing.video_approved': 'Aprovou o vídeo de um post',
  'marketing.carousel_requested': 'Pediu um carrossel de slides para um post',
  'marketing.carousel_approved': 'Aprovou o carrossel de um post',
  'marketing.image_generated': 'Gerou imagem por IA para um post',
  'marketing.image_approved': 'Aprovou a imagem de um post',
  'marketing.content_linked': 'Usou texto existente num post do calendário',
  'marketing.buffer_sent': 'Enviou post ao Buffer para publicar',
  'marketing.buffer_removed': 'Tirou post da programação do Buffer',
  'marketing.buffer_failed': 'Envio ao Buffer recusado',
  'marketing.planned': 'Planejou calendário com IA',
  'marketing.text_generated': 'Gerou texto de post',
  'reports.prices_updated': 'Atualizou preços dos modelos de IA',
  'integration.tested': 'Testou integração',
  'studio.teacher_created': 'Cadastrou professor no AI Studio',
  'studio.teacher_updated': 'Atualizou professor no AI Studio',
  'studio.consent_recorded': 'Registrou autorização de imagem e voz',
  'studio.consent_revoked': 'Revogou autorização de imagem e voz',
  'studio.lesson_created': 'Criou videoaula no AI Studio',
  'studio.lesson_redo': 'Refez etapas de videoaula',
  'studio.script_edited': 'Editou roteiro de videoaula',
  'studio.script_approved': 'Aprovou roteiro de videoaula',
  'whatsapp.message_sent': 'Respondeu pelo WhatsApp',
  'lead.created': 'Cadastrou interessado no funil',
  'lead.updated': 'Atualizou interessado',
  'lead.stage_changed': 'Mudou estágio de interessado',
  'lead.sale_linked': 'Ligou venda a interessado',
  'lead.exported': 'Exportou dados de interessado (LGPD)',
  'lead.anonymized': 'Anonimizou interessado (LGPD)',
  'sales.import_started': 'Importou vendas da Hotmart',
  'sales.product_linked': 'Ligou produto da Hotmart ao catálogo',
  'site.snapshot_created': 'Criou versão do site',
  'site.seo_suggested': 'Pediu sugestões de SEO à IA',
  'site.change_proposed': 'Propôs alteração no site',
  'site.change_approved': 'Aprovou alteração no site',
  'site.change_rejected': 'Recusou alteração no site',
  'site.exported': 'Baixou pacote do site',
  'ai.research_started': 'Iniciou pesquisa de tendências',
  'ai.research_finished': 'Pesquisa de tendências terminou',
  'backup.requested': 'Pediu um backup',
  'backup.completed': 'Backup concluído',
  'backup.failed': 'Backup falhou',
  'backup.restored': 'Banco restaurado de um backup',
  'content.created': 'Criou conteúdo',
  'content.updated': 'Editou conteúdo',
  'content.submit': 'Enviou conteúdo para aprovação',
  'content.approve': 'Aprovou conteúdo',
  'content.request_changes': 'Pediu ajustes em conteúdo',
  'content.reject': 'Recusou conteúdo',
  'content.reopen': 'Reabriu conteúdo',
  'content.publish': 'Marcou conteúdo como publicado',
};
export const actionLabel = (a: string) => ACTION_LABELS[a] ?? a;

/** Cores fixas por IA (validadas para daltonismo). A cor segue a IA, nunca a posição. */
export const PROVIDER_COLOR_VAR: Record<string, string> = {
  openai: 'var(--series-1)',
  gemini: 'var(--series-2)',
  anthropic: 'var(--series-3)',
};
export const PROVIDER_SHORT: Record<string, string> = {
  openai: 'ChatGPT',
  gemini: 'Gemini',
  anthropic: 'Claude',
};
