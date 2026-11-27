import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(ROOT, 'dist');
fs.mkdirSync(dist, { recursive: true });

const result = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/main.jsx')],
  bundle: true,
  outfile: path.join(dist, 'app.js'),
  format: 'iife',
  target: 'es2020',
  jsx: 'automatic',
  minify: true,
  legalComments: 'none',
  loader: { '.jsx': 'jsx', '.woff2': 'file', '.jpg': 'file', '.png': 'file', '.svg': 'file' },
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
});

const bytes = fs.statSync(path.join(dist, 'app.js')).size;
const inputs = Object.keys(result.metafile.inputs);
console.log(`built dist/app.js — ${(bytes / 1024).toFixed(1)} kB from ${inputs.length} modules`);
