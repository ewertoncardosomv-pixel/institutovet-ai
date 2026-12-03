import bcrypt from 'bcryptjs';

// bcryptjs é JavaScript puro: não precisa compilar nada no Windows.
const ROUNDS = 12;

export const MIN_PASSWORD_LENGTH = 10;

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, ROUNDS);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

// Hash fixo usado para gastar o mesmo tempo quando o e-mail não existe
// (evita descobrir quais e-mails estão cadastrados pelo tempo de resposta).
export const DUMMY_HASH = bcrypt.hashSync('institutovet-dummy-password', ROUNDS);
