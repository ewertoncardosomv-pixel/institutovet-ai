// Copia os arquivos .sql para dist/ no build (o TypeScript só copia .ts).
import { cpSync } from 'node:fs';
cpSync('src/migrations', 'dist/migrations', { recursive: true });
console.log('migrations copiadas para dist/migrations');
