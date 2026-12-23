// The committed settings of a network, networks/<network>.json: the VITE_* values src/config.ts reads.
// The build and the deploy config both take them from here. They end up in the public bundle, so
// they are never secret.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));

/** Settings of `network`, or null when it has no file here (its values then come from .env.<network>). */
export function networkSettings(network: string): Record<string, string> | null {
  if (!/^[a-z0-9-]+$/.test(network)) throw new Error(`Bad network name: ${network}`);
  const file = join(dir, `${network}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>) : null;
}
