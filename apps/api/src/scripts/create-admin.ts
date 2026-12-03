/**
 * Cria o primeiro superadministrador (ou outro, se precisar).
 * Não existe usuário/senha padrão no sistema: o acesso inicial nasce aqui.
 *   npm run admin:create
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
      // Esconde a senha enquanto é digitada.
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
  console.log('\nCriar superadministrador do INSTITUTOVET AI\n');
  const name = await ask('Nome: ');
  const email = await ask('E-mail: ');
  if (name.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Nome ou e-mail inválido.');
  const exists = await db.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [email]);
  if (exists.rowCount) throw new Error('Já existe um usuário com esse e-mail.');
  const password = await ask(`Senha (mínimo ${MIN_PASSWORD_LENGTH} caracteres): `, true);
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Senha muito curta: você digitou ${password.length} caracteres e o mínimo é ${MIN_PASSWORD_LENGTH}.`);
  const confirm = await ask('Repita a senha: ', true);
  if (password !== confirm) throw new Error('As senhas não conferem.');

  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, true) RETURNING id',
    [name, email, await hashPassword(password)],
  );
  await audit(db, { userId: null, action: 'user.created', entity: 'user', entityId: rows[0]!.id, details: { email, isSuperadmin: true, via: 'cli' } });
  console.log(`\nSuperadministrador criado: ${email}`);
} catch (err) {
  console.error(`\nNão foi possível criar: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
