import { describe, expect, it } from 'vitest';
import { networkSettings } from '../networks/settings.ts';
import { parseConfig } from '../src/config.ts';

describe('network settings', () => {
  it.each([
    ['devnet', 'https://publishing.dev-dot.li/', true],
    ['polkadot', 'https://publishing.dot.li/', false],
  ])('%s is complete', (network, shareBaseUrl, debug) => {
    const settings = networkSettings(network);
    expect(settings).not.toBeNull();
    const c = parseConfig(settings ?? {});
    expect(c).toMatchObject({ network, productId: 'publishing.dot', shareBaseUrl, debug });
    for (const genesis of [c.assetHubGenesis, c.peopleGenesis, c.bulletinGenesis]) {
      expect(genesis).toMatch(/^0x[0-9a-f]{64}$/);
    }
    expect(c.reverseResolver).toMatch(/^0x[0-9a-f]{40}$/);
  });
  it('no two chains share a genesis hash', () => {
    const hashes = ['devnet', 'polkadot'].flatMap((n) =>
      Object.entries(networkSettings(n) ?? {}).filter(([k]) => k.endsWith('_GENESIS')).map(([, v]) => v),
    );
    expect(new Set(hashes).size).toBe(6);
  });
  it('is null without a file, and refuses names that are not one', () => {
    expect(networkSettings('paseo')).toBeNull();
    expect(() => networkSettings('../package')).toThrow(/Bad network name/);
  });
});
