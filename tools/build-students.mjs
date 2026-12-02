// Builds assets/students/ from the sources listed in tools/students.manifest.json.
//
//   npm install            (once: three's exporter and Playwright come from here)
//   npm run students
//
// Downloads the source characters and animation libraries into
// tools/sources/ (checking their checksums), converts them in a headless
// browser (tools/build-students.js) and writes one .glb per character plus
// assets/students/students.json.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(root, 'tools/students.manifest.json'), 'utf8'));
const sourcesDir = resolve(root, 'tools/sources');
const outDir = resolve(root, 'assets/students');
mkdirSync(sourcesDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

// 1. Sources.
for (const [key, src] of Object.entries(manifest.sources)) {
  const file = resolve(sourcesDir, src.file);
  if (!existsSync(file)) {
    process.stdout.write(`Downloading ${src.file}... `);
    const res = await fetch(src.url);
    if (!res.ok) throw new Error(`${src.url}: HTTP ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    console.log('done');
  }
  const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (sum !== src.sha256) throw new Error(`${src.file} (${key}) does not match its checksum; delete it and run again`);
}

// 2. Convert in a browser (Playwright: `npm install --no-save playwright`
//    if it is not already available).
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  console.error('This build needs Playwright: npm install --no-save playwright && npx playwright install chromium');
  process.exit(1);
}
const port = 8000 + Math.floor(Math.random() * 900);
const server = spawn(process.execPath, [resolve(root, 'tools/serve.mjs'), String(port)], { stdio: 'ignore' });
try {
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') console.log(`  [browser ${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => console.log(`  [browser error] ${e.message}`));
  await page.goto(`http://localhost:${port}/tools/build-students.html`);
  await page.waitForFunction('window.ready === true');
  const { files, report } = await page.evaluate((m) => window.buildStudents(m, '/tools/sources'), manifest);
  await browser.close();

  const catalog = { characters: [], credits: [] };
  for (const c of report.characters) {
    const out = resolve(outDir, `${c.id}.glb`);
    writeFileSync(out, Buffer.from(files[c.id], 'base64'));
    console.log(`${c.id}.glb  ${(c.bytes / 1e6).toFixed(2)} MB  ${c.triangles} triangles  ${c.drawCallsBefore} -> ${c.drawCalls} draw calls  walk ${c.walkSpeed} m/s  height ${c.height} m`);
    const ch = manifest.characters.find((x) => x.id === c.id);
    catalog.characters.push({ id: c.id, kind: ch.kind, file: `${c.id}.glb`, bytes: c.bytes, ...(ch.naturalHair ? { naturalHair: ch.naturalHair } : {}) });
  }
  for (const src of Object.values(manifest.sources)) catalog.credits.push({ credit: src.credit, licence: src.licence, url: src.url });
  writeFileSync(resolve(outDir, 'students.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(resolve(root, 'tools/sources/last-build-report.json'), `${JSON.stringify(report, null, 2)}\n`);
} finally {
  server.kill();
}
