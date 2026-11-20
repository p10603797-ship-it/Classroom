// Rebuilds vendor/three.bundle.min.js from the three.js version pinned in
// package.json. Only needed when upgrading three.js:
//
//   npm install
//   npm run vendor
//
// The game itself has no build step: it imports this one bundled file.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [resolve(root, 'tools/vendor-entry.js')],
  outfile: resolve(root, 'vendor/three.bundle.min.js'),
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2020',
  legalComments: 'inline',
  banner: { js: '/* three.js (MIT License, https://threejs.org) - bundled by tools/build-vendor.mjs */' },
  logLevel: 'info',
});
