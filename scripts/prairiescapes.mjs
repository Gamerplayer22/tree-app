// `npm run prairiescapes`: the Prairiescapes LLC app on this computer, at http://localhost:8788,
// with its own database in .wrangler/prairiescapes (separate from `npm run dev` and its samples).
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const at = ['--persist-to', '.wrangler/prairiescapes'];
const shell = process.platform === 'win32';
const run = (cmd, args) => { if (spawnSync(cmd, args, { cwd, stdio: 'inherit', shell, env: { ...process.env, CI: '1' } }).status) process.exit(1); };
run(process.execPath, ['scripts/build.mjs']);
run('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', ...at]);
spawn('npx', ['wrangler', 'dev', '--local', '--port', '8788', '--inspector-port', '9388', ...at], { cwd, stdio: 'inherit', shell }).on('exit', (code) => process.exit(code ?? 0));
