# INSTITUTOVET AI — checklist final de implantação e homologação

Este documento separa o que está implementado no código do que ainda precisa ser confirmado no computador/servidor real. **Não considere o projeto homologado até todos os itens obrigatórios serem concluídos.**

## 1. Requisitos do computador Windows

- [ ] Windows 10/11 atualizado.
- [ ] Node.js 22 LTS ou superior (`node -v`).
- [ ] PostgreSQL 16 ou 17 instalado e serviço iniciado.
- [ ] FFmpeg instalado e acessível no `PATH`, ou caminho completo informado em `FFMPEG_PATH`.
- [ ] Espaço livre suficiente para vídeos e cópias completas de backup.
- [ ] Internet liberada para npm e para as APIs contratadas.

## 2. Instalação

1. Extraia o ZIP completo em uma pasta definitiva, por exemplo `C:\Users\binho\Documents\InstitutovetAI`.
2. Copie `apps\api\.env.example` para `apps\api\.env`.
3. Preencha `DATABASE_URL` e gere `JWT_SECRET` com pelo menos 32 caracteres aleatórios. Guarde esse segredo: ele também protege identificadores anônimos do histórico comercial.
4. Configure somente as chaves dos provedores contratados: OpenAI, Gemini, Anthropic e, se utilizado, HeyGen.
5. Confira `STUDIO_MEDIA_DIR`, `STUDIO_MEDIA_BACKUP_DIR`, `BACKUP_DIR`, `FFMPEG_PATH` e `ADMIN_ORIGIN`.
6. Execute `INSTALAR.bat` e informe a senha administrativa do PostgreSQL quando solicitada.
7. Crie o primeiro superadministrador.
8. Execute `DIAGNOSTICO.bat`.

## 3. Validação técnica obrigatória

No terminal aberto na raiz do projeto, execute nesta ordem:

```powershell
npm ci
npm run diagnose
npm test
npm run typecheck
npm run build
```

- [ ] Nenhum comando termina com erro.
- [ ] Todas as 26 migrações presentes no pacote aparecem aplicadas no PostgreSQL.
- [ ] `STUDIO_MEDIA_DIR` e `STUDIO_MEDIA_BACKUP_DIR` são pastas distintas e não aninhadas.
- [ ] FFmpeg executa, decodifica SVG e consegue renderizar MP4 no Windows.
- [ ] `pg_dump` e `pg_restore` estão disponíveis e compatíveis com a versão do servidor PostgreSQL.
- [ ] Nenhum segredo aparece no console, logs, navegador ou arquivos ZIP.

Se qualquer comando falhar, interrompa a implantação e corrija a causa antes de usar o sistema com dados reais.

## 4. Testes funcionais de administração e segurança

- [ ] Login, logout e troca de senha.
- [ ] Usuário sem permissão recebe HTTP 403 nas rotas protegidas.
- [ ] Usuário inativo perde acesso imediatamente.
- [ ] Auditoria registra ações sem incluir e-mails ou conteúdo sensível desnecessário.
- [ ] `TRUST_PROXY` contém apenas os IPs/CIDRs do proxy reverso confiável em produção.
- [ ] O backend permanece ligado somente em `127.0.0.1`; exposição pública ocorre pelo proxy HTTPS configurado.

## 5. AI Studio — piloto

Cadastre primeiro um professor e registre a autorização aplicável. Não use avatar/voz clonada sem consentimento vigente.

- [ ] Criar aula piloto curta e conferir pesquisa, referências, plano, roteiro e conferências automáticas.
- [ ] Aprovar o roteiro como professor/responsável.
- [ ] Modalidade ilustrada: gerar narração, visuais, legendas e MP4.
- [ ] Modalidade quadro branco: cadastrar SVG científico, aprovar o ativo, associar à cena e renderizar MP4.
- [ ] Modalidade avatar: testar HeyGen com professor autorizado, consultar status e revisar o vídeo retornado.
- [ ] Modalidade híbrida: testar composição avatar 40% + conteúdo 60% e conferir enquadramento/áudio.
- [ ] Assistir a cada vídeo completo, inclusive início/fim, áudio, legendas, proporção e conteúdo científico.
- [ ] Aprovar o vídeo final e confirmar que somente a versão aprovada entra na biblioteca.
- [ ] Renderizar uma nova versão e confirmar que a versão aprovada anterior continua preservada.

## 6. Custos, backup e restauração

- [ ] Cadastrar preços reais dos modelos com base na página de preços/faturas atuais.
- [ ] Conferir custo de TTS e HeyGen com a fatura real; lançar custos externos quando necessário.
- [ ] Configurar limite mensal e por aula; lembrar que a trava implementada cobre Gemini TTS, não todos os serviços externos.
- [ ] Fazer backup do PostgreSQL e verificar o arquivo.
- [ ] Fazer backup de mídia e verificar manifesto/hash.
- [ ] Testar restauração de mídia em ambiente de homologação.
- [ ] Definir cópia off-site em outro disco/servidor. Backups no mesmo disco não protegem contra falha física desse disco.
- [ ] Testar restauração do PostgreSQL separadamente. A restauração de mídia não restaura o banco.

## 7. Integrações externas

- [ ] Hotmart: testar credenciais e importar um período curto; conferir números contra o painel oficial.
- [ ] Cloudflare Pages: confirmar leitura do projeto/site e manter publicação com aprovação humana.
- [ ] WhatsApp: configurar domínio e HTTPS público, `WHATSAPP_*`, webhook Meta, assinatura e janela de 24 h; testar entrada, opt-out e resposta manual.
- [ ] Buffer/redes sociais: ainda requer integração e credenciais específicas; não considerar conectado apenas por ter conta no serviço.
- [ ] Gemini: confirmar faturamento ativo e limites do projeto Google Cloud/AI Studio.

## 8. Critério de liberação

Liberar para uso operacional somente depois de:

1. `npm run diagnose`, `npm test`, `npm run typecheck` e `npm run build` sem erros;
2. validação do banco PostgreSQL e das 26 migrações;
3. backup e restauração testados;
4. ao menos uma aula piloto concluída, revisada e aprovada em cada modalidade que será utilizada;
5. conferência dos custos reais e das permissões;
6. HTTPS e integrações externas configuradas conforme necessidade.

**Status desta entrega (17/11/2026, revisão Claude):** suíte completa com 191 testes aprovada, typecheck e build sem erros, 26 migrações aplicadas e `npm run diagnose` sem falhas em ambiente Linux com PostgreSQL e FFmpeg reais; montagens ilustrada e quadro branco conferidas por ffprobe e por imagem. Continua pendente o que só o computador e os serviços reais confirmam: FFmpeg com SVG no Windows, faturamento do Gemini (narração real), HeyGen com professor autorizado, backup/restauração com mídia real e as aulas piloto revisadas.
