// Product manifest for bulletin-deploy: the name, description and icon dot.li shows for this
// app, plus the built site. bulletin-deploy finds this file by walking up from the folder it
// deploys, and writes it as the `manifest` record on the product's dotNS name.
//
//   npm run build:paseo     && bulletin-deploy dist/paseo publishing.paseo --env paseo-next-v2
//   npm run build:polkadot  && DEPLOY_NETWORK=polkadot bulletin-deploy dist/polkadot publishing.dot …
//
// The name comes from VITE_PRODUCT_ID in networks/<network>.json, else .env.<network>: the same
// setting the app is built with, so the two can't drift apart. DEPLOY_NETWORK picks the network (default: paseo).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkSettings } from './networks/settings.ts';

const root = (() => {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
})();
const network = process.env.DEPLOY_NETWORK || 'paseo';

/** One value from .env.<network> (plain KEY=value lines). */
function envValue(key: string): string {
  const file = join(root, `.env.${network}`);
  const line = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${key}=`));
  const value = line?.slice(key.length + 1).trim();
  if (!value) throw new Error(`${key} is not set in ${file}`);
  return value;
}

const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string).split('.').map(Number);

export default {
  domain: networkSettings(network)?.VITE_PRODUCT_ID ?? envValue('VITE_PRODUCT_ID'),
  displayName: 'Web3 Publishing',
  description: 'Publish articles signed with your name and stored on Polkadot.',
  icon: { path: 'brand/icon.png', format: 'png' },
  executables: [
    {
      kind: 'app',
      // The folder that is deployed, so its upload is reused instead of stored twice.
      path: `dist/${network}`,
      appVersion: [version[0] ?? 1, version[1] ?? 0, version[2] ?? 0],
    },
  ],
};
