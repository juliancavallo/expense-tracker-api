import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const [filename, email, sheetId, mode] = process.argv.slice(2);
if (!filename || !/^[\w.+-]+@[\w.-]+$/.test(email || '') || !/^[\w-]+$/.test(sheetId || '')) {
  console.error('Uso: node scripts/configure.mjs ARCHIVO_JSON CORREO ID_PLANILLA [--upload]'); process.exit(1);
}
try {
  const account = JSON.parse(await readFile(filename, 'utf8'));
  if (account.type !== 'service_account' || !/^[\w.-]+@[\w.-]+\.gserviceaccount\.com$/.test(account.client_email || '') ||
      !/^-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----\s*$/.test(account.private_key || '')) throw new Error();
  const values = {
    GOOGLE_SERVICE_ACCOUNT: JSON.stringify({ client_email: account.client_email, private_key: account.private_key }),
    ALLOWED_EMAIL: email.toLowerCase(), SHEET_ID: sheetId, SESSION_SECRET: randomBytes(32).toString('hex'),
  };
  await writeFile(new URL('../.dev.vars', import.meta.url), Object.entries(values).map(([name, value]) => `${name}='${value}'`).join('\n') + '\n', { mode: 0o600 });
  console.log('Configuración local guardada en .dev.vars (ignorado por Git).');
  if (mode === '--upload') {
    const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
    const child = spawn(process.execPath, [cli, 'secret', 'bulk'], { cwd: new URL('..', import.meta.url), stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
    child.stdin.end(JSON.stringify(values));
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
    process.exitCode = code ?? 1;
  }
} catch {
  console.error('No se pudo configurar. Revisá la ruta, el formato de cuenta de servicio y la sesión de Wrangler. No se imprimieron credenciales.');
  process.exitCode = 1;
}
