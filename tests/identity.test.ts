import { describe, expect, it } from 'vitest';
import { resolveAuthor, withinMs } from '../src/identity.ts';

const key = '0x36c636adb46ef3b963ce7b610acf8edd57d90cf59c8d19ebbf897451b4a9ee45';

describe('resolveAuthor', () => {
  it('v1: returns a placeholder name, stable for the same key', async () => {
    const a = await resolveAuthor(1, key);
    expect(a.name.length).toBeGreaterThan(0);
    expect(a.source).toBe('placeholder');
    expect((await resolveAuthor(1, key)).name).toBe(a.name);
  });
  it('v1: the local test key shows its placeholder name', async () => {
    expect((await resolveAuthor(1, key)).name).toBe('test.01');
  });
  it('v1: keys without an identity show as the short key', async () => {
    const other = '0x' + '11'.repeat(32);
    const a = await resolveAuthor(1, other);
    expect(a.source).toBe('key');
    expect(a.name).toBe('0x111111…111111');
  });
  it('v2: uses its own source (dotNS), which needs a lookup', async () => {
    await expect(resolveAuthor(2, key)).rejects.toThrow(/v2 author lookup/);
  });
  it('unknown version: no source', async () => {
    await expect(resolveAuthor(3, key)).rejects.toThrow(/no author name source/);
  });
});

describe('withinMs', () => {
  it('gives the value when it comes in time', async () => {
    expect(await withinMs(Promise.resolve('alice'), 50)).toBe('alice');
  });
  it('gives undefined for a promise that never settles', async () => {
    expect(await withinMs(new Promise(() => {}), 10)).toBeUndefined();
  });
});
