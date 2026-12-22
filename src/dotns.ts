// dotNS usernames, as stored by the dotNS gateway pallet on Asset Hub. Pure helpers only;
// the chain reads are in src/host/truapiBackend.ts.
//
//   DotnsGateway.AccountNames[account]   → { lite: { label, chat }?, full: { label, chat }? }
//                                          (what the Polkadot Android app reads)
//   DotnsGateway.LiteLabelOwner[label]   → owner account of a lite username like "alice.01"
//                                          (what dot.li's TruAPI core reads)

export interface AccountNames {
  lite: string | null;
  full: string | null;
}

/** "alice.01": letters, a dot, digits. Full usernames have no dot. */
export function isLiteUsername(name: string): boolean {
  return /^[a-z]+\.\d+$/.test(name);
}

/** What readers see: the full username if there is one, else the lite one. */
export function displayName(names: AccountNames | null): string | null {
  return names?.full ?? names?.lite ?? null;
}

/** A label as the chain client hands it back: text, bytes, or a Binary-like object. */
export function labelText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  if (value && typeof value === 'object' && 'asText' in value && typeof value.asText === 'function') {
    return String(value.asText());
  }
  return null;
}

/** Normalize a raw `AccountNames` storage value. Unknown shapes give null (logged by the caller). */
export function parseAccountNames(raw: unknown): AccountNames | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const entry = (key: string) => {
    const e = record[key];
    return e && typeof e === 'object' ? labelText((e as Record<string, unknown>).label) : null;
  };
  const names = { lite: entry('lite'), full: entry('full') };
  return names.lite || names.full ? names : null;
}
