// Prints a short-lived Bearer token for calling the server API by hand,
// signed the way a project backend signs it (S6).
//
//   npm run sign-request -- <key-id>
//
// It reads the key's secret from COGMEET_TENANTS_FILE, so the secret never
// appears on the command line or in shell history. The token lives 5 minutes.

import { loadTenantsFile } from '../src/tenants/tenants.file.js';
import { signRequestToken } from '../src/tenants/request-token.js';

const keyId = process.argv[2];
const file = process.env.COGMEET_TENANTS_FILE ?? './tenants.local.yaml';

if (!keyId) {
  process.stderr.write('usage: npm run sign-request -- <key-id>\n');
  process.exit(2);
}

const key = loadTenantsFile(file)
  .flatMap((t) => t.projects.flatMap((p) => p.keys))
  .find((k) => k.id === keyId);

if (!key) {
  process.stderr.write(`no key "${keyId}" in ${file}\n`);
  process.exit(1);
}

process.stdout.write(`${await signRequestToken(key.id, key.secret, 300)}\n`);
