import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Em desenvolvimento, as chamadas /api vão para o backend (porta 3333).
// Assim o navegador nunca fala direto com OpenAI/Gemini/Claude e nunca vê as chaves.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:3333' },
  },
});
