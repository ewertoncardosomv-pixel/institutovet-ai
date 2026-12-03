/**
 * Catálogo de permissões. Novas permissões entram aqui conforme os módulos forem criados.
 * O superadmin tem todas, inclusive as que forem adicionadas no futuro.
 */
export const PERMISSIONS = {
  'ai.use': 'Usar as IAs (enviar solicitações)',
  'ai.manage': 'Gerenciar agentes de IA (testar conexão, ver modelos)',
  'history.view': 'Ver histórico de solicitações de todos os usuários',
  'users.manage': 'Gerenciar usuários e permissões',
  'audit.view': 'Ver registro de auditoria',
  'backup.manage': 'Ver, fazer e restaurar backups do banco e da mídia',
  'content.edit': 'Criar e editar conteúdos (e enviar para aprovação)',
  'content.approve': 'Aprovar, recusar e marcar conteúdos como publicados',
  'catalog.edit': 'Cadastrar e editar cursos e eBooks',
  'marketing.edit': 'Planejar o calendário de marketing e redes sociais',
  'marketing.publish': 'Enviar posts aprovados para publicação nas redes (Buffer)',
  'reports.view': 'Ver relatórios gerenciais',
  'integrations.manage': 'Testar e gerenciar integrações (Hotmart, Cloudflare)',
  'site.manage': 'Copiar o site, auditar SEO, pedir sugestões e baixar o pacote de publicação',
  'site.approve': 'Aprovar alterações no site e gerar a nova versão',
  'sales.view': 'Ver vendas e inteligência comercial',
  'sales.import': 'Importar vendas da Hotmart',
  'leads.view': 'Ver o funil de matrículas (inclui dados pessoais dos interessados)',
  'leads.edit': 'Cadastrar e atualizar interessados no funil',
  'leads.privacy': 'Exportar e anonimizar dados de interessados (LGPD)',
  'whatsapp.view': 'Ver as conversas do WhatsApp',
  'whatsapp.send': 'Responder pelo WhatsApp',
  'studio.produce': 'AI Studio: criar videoaulas e editar roteiros',
  'studio.approve': 'AI Studio: aprovar roteiros (professor)',
  'studio.teachers': 'AI Studio: cadastrar professores e registrar autorizações de imagem e voz',
} as const;

export type Permission = keyof typeof PERMISSIONS;

export function isPermission(value: string): value is Permission {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}
