/**
 * Mostra os usuários cadastrados e redefine a senha de um deles.
 * Uso local, por quem tem acesso ao computador/servidor e ao .env.
 */
import readline from 'node:readline';
import { loadConfig } from '../config.js';
import { createDb } from '../lib/db.js';
import { runMigrations } from '../lib/migrator.js';
import { audit } from '../lib/audit.js';
import { hashPassword, MIN_PASSWORD_LENGTH } from '../lib/passwords.js';

function ask(question: string, hidden = false): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((resolve) => {
    if (hidden) {
      const write = (rl as unknown as { _writeToOutput: (s: string) => void });
      write._writeToOutput = (s: string) => {
        if (s.startsWith(question)) process.stdout.write(question);
        else if (s === '\r\n' || s === '\n') process.stdout.write('\n');
        else process.stdout.write('*'.repeat(s.length));
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
try {
  await runMigrations(db);
  const { rows } = await db.query<{ id: string; name: string; email: string; is_superadmin: boolean; is_active: boolean }>(
    'SELECT id, name, email, is_superadmin, is_active FROM users ORDER BY created_at',
  );
  console.log('\nUsuários cadastrados no INSTITUTOVET AI:\n');
  if (rows.length === 0) {
    console.log('  (nenhum)\n\nAinda não existe nenhum usuário. Rode o CRIAR-ADMIN.bat para criar o primeiro.');
  } else {
    rows.forEach((u, i) => console.log(
      `  ${i + 1}) ${u.email}  -  ${u.name}${u.is_superadmin ? '  [superadministrador]' : ''}${u.is_active ? '' : '  [INATIVO]'}`,
    ));
    const pick = rows.length === 1 ? '1' : await ask('\nNúmero do usuário para redefinir a senha: ');
    const user = rows[Number(pick) - 1];
    if (!user) throw new Error('Número inválido.');
    console.log(`\nNova senha para ${user.email}`);
    const password = await ask(`Senha (mínimo ${MIN_PASSWORD_LENGTH} caracteres): `, true);
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Senha muito curta: você digitou ${password.length} caracteres e o mínimo é ${MIN_PASSWORD_LENGTH}.`);
    }
    const confirm = await ask('Repita a senha: ', true);
    if (password !== confirm) throw new Error('As senhas não conferem.');
    await db.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2', [await hashPassword(password), user.id]);
    await audit(db, { userId: null, action: 'user.password_reset', entity: 'user', entityId: user.id, details: { via: 'cli' } });
    console.log(`\nSenha redefinida. Entre no painel com ${user.email} e a senha nova.`);
  }
} catch (err) {
  console.error(`\nNão foi possível concluir: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
