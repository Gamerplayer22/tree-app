// Builds app/ into dist/: minified bundles with hashed names (browsers cache them
// forever), plus the static files. `--watch` rebuilds on every change; `--serve`
// also starts the local server (wrangler dev).
import { readdir, readFile, writeFile, mkdir, rm, copyFile, access } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const app = join(root, 'app');
const dist = join(root, 'dist');
const mod = await import(process.env.ESBUILD || 'esbuild');
const esbuild = mod.build ? mod : mod.default;

const STATIC = ['manifest.webmanifest', '_headers', 'logo.png', 'favicon.png', 'icon-192.png', 'icon-512.png', 'fonts/instrument-sans.woff2', 'fonts/OFL.txt'];
const exists = (p) => access(p).then(() => true, () => false);
const url = (file) => '/' + relative(dist, join(root, file)).split(sep).join('/');

async function build() {
  const started = Date.now();
  await mkdir(join(dist, 'fonts'), { recursive: true });
  const common = { absWorkingDir: root, bundle: true, minify: true, metafile: true, entryNames: '[name]-[hash]', legalComments: 'none', logLevel: 'warning' };
  const js = await esbuild.build({
    ...common,
    entryPoints: ['app/js/main.js'],
    outdir: 'dist/js',
    splitting: true,
    format: 'esm',
    chunkNames: '[name]-[hash]',
    target: ['es2021', 'safari15'],
  });
  const css = await esbuild.build({ ...common, entryPoints: ['app/css/app.css'], outdir: 'dist/css', external: ['/fonts/*'] });
  const outputs = [...Object.keys(js.metafile.outputs), ...Object.keys(css.metafile.outputs)];
  const assets = outputs.map(url);

  // Remove files left over from earlier builds.
  for (const dir of ['js', 'css']) {
    for (const name of await readdir(join(dist, dir))) {
      if (!assets.includes(`/${dir}/${name}`)) await rm(join(dist, dir, name));
    }
  }
  for (const file of STATIC) {
    if (await exists(join(app, file))) await copyFile(join(app, file), join(dist, file));
  }
  const mainJs = assets.find((a) => a.startsWith('/js/main-'));
  const mainCss = assets.find((a) => a.startsWith('/css/app-'));
  const html = (await readFile(join(app, 'index.html'), 'utf8'))
    .replace('/js/main.js', mainJs)
    .replace('/css/app.css', mainCss);
  await writeFile(join(dist, 'index.html'), html);

  const version = createHash('sha256').update(assets.join('|')).digest('hex').slice(0, 10);
  const sw = (await readFile(join(app, 'sw.js'), 'utf8'))
    .replace('__VERSION__', version)
    .replace('[/* ASSETS */]', JSON.stringify(['/', ...assets, '/fonts/instrument-sans.woff2', '/logo.png']));
  await writeFile(join(dist, 'sw.js'), sw);

  let raw = 0;
  let zipped = 0;
  for (const file of outputs) {
    const bytes = await readFile(join(root, file));
    raw += bytes.length;
    zipped += gzipSync(bytes).length;
  }
  // First load = the main bundle, every chunk it imports right away, and the stylesheet.
  const first = new Set([`dist${mainJs}`, `dist${mainCss}`]);
  const walk = (file) => {
    for (const imp of js.metafile.outputs[file]?.imports || []) {
      if (imp.kind === 'import-statement' && !first.has(imp.path)) {
        first.add(imp.path);
        walk(imp.path);
      }
    }
  };
  walk(`dist${mainJs}`);
  let firstZipped = 0;
  for (const f of first) firstZipped += gzipSync(await readFile(join(root, f))).length;
  console.log(`built in ${Date.now() - started} ms · all code ${(raw / 1024).toFixed(1)} KB (${(zipped / 1024).toFixed(1)} KB gzipped) · first load ${(firstZipped / 1024).toFixed(1)} KB gzipped`);
}

await build();

if (process.argv.includes('--watch')) {
  let timer;
  watch(app, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => build().catch((err) => console.error(err.message)), 120);
  });
  console.log('watching app/ for changes');
}

if (process.argv.includes('--serve')) {
  const child = spawn('npx', ['wrangler', 'dev'], { stdio: 'inherit', shell: process.platform === 'win32' });
  child.on('exit', (code) => process.exit(code ?? 0));
}
