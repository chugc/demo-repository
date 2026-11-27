import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ctx = await esbuild.context({
  entryPoints: [path.join(ROOT, 'src/main.jsx')],
  bundle: true,
  outfile: path.join(ROOT, 'dist/app.js'),
  format: 'iife',
  target: 'es2020',
  jsx: 'automatic',
  sourcemap: true,
  minify: false,
  loader: { '.jsx': 'jsx', '.woff2': 'file', '.jpg': 'file', '.png': 'file', '.svg': 'file' },
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"development"' },
});

await ctx.watch();
console.log('[dev] watching src/ for changes…');

const server = spawn(process.execPath, [path.join(ROOT, 'scripts/serve.mjs')], {
  stdio: 'inherit',
  env: { ...process.env, PORT: process.env.PORT || '3000' },
});

const shutdown = async () => {
  server.kill('SIGTERM');
  await ctx.dispose();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
