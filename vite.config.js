import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { port: 5253, strictPort: true },
  preview: { port: 5253, strictPort: true },
});
