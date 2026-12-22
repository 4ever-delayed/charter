import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A server, a client and a signer's client on rattle/base (rattle/serve/src/main.rt). x86-64 Linux with AVX2 only. */
export const PROGRAM = fileURLToPath(new URL('../../rattle/bin/base-serve', import.meta.url));

/** How much later than asked something may happen on a busy machine. */
export const SLACK = 4_000;

/** The program that `CADDY` names, or the first `caddy` in PATH. */
export function caddy(): string | undefined {
  return process.env.CADDY ?? process.env.PATH?.split(':').map((folder) => join(folder, 'caddy')).find((file) => existsSync(file));
}

/** A port of 127.0.0.1 where nobody listens. */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}
