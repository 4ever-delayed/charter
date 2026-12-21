import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRattlePage } from '../../scripts/rattle-page.mjs';
import { CLOSING } from '../../web/rattle.js';
import { listedRegistry } from '../tenant/test-host.js';
import { DoorLedger } from './ledger.js';
import { doorApp } from './server.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'door-rattle-'));
  const webDir = join(dir, 'web');
  await buildRattlePage(root, webDir);
  const server = doorApp({
    offers: async () => [],
    api: () => assert.fail('no host is called'),
    registry: listedRegistry(dir),
    ledger: new DoorLedger(join(dir, 'ledger.json')),
    x402: 'free-for-tests',
    dataDir: dir,
    webDir,
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('GET /rattle is HTML with the fixed paragraph, and GET /v1/rattle-checks is the checks file', async (t) => {
  const { server, base } = await start();
  t.after(() => void server.close());

  const page = await fetch(`${base}/rattle`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type')!, /^text\/html/);
  assert.ok((await page.text()).replaceAll('&#39;', "'").includes(CLOSING));

  const rows = await fetch(`${base}/v1/rattle-checks`);
  assert.equal(rows.status, 200);
  assert.match(rows.headers.get('content-type')!, /^application\/json/);
  assert.deepEqual(await rows.json(), JSON.parse(readFileSync(join(root, 'docs', 'rattle-checks.json'), 'utf8')));
});
