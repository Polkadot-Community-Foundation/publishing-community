// Build-time settings. Each network has its own Vite mode and settings file:
//   npm run build:paseo     → .env.paseo              (publishing.paseo)
//   npm run build:devnet    → networks/devnet.json    (publishing.dot)
//   npm run build:polkadot  → networks/polkadot.json  (publishing.dot)
//   npm run dev             → .env.development (local keys outside dot.li)
// Only VITE_* variables reach the browser.

export interface AppConfig {
  /** Label for logs and the diagnostics panel, e.g. "paseo". */
  network: string;
  /** Our dotNS product id: dot.li derives the product account from it, e.g. "publishing.paseo". */
  productId: string;
  /** Where readers open an article: the share link is `${shareBaseUrl}#<cid>`. Empty = this page's origin. */
  shareBaseUrl: string;
  /** Optional Asset Hub genesis hash, used only if the host doesn't tell us (chain discovery). */
  assetHubGenesis: string;
  /** dotNS reverse resolver contract on Asset Hub (0x address), for primary names. Empty = usernames only. */
  reverseResolver: string;
  /** Optional People chain genesis hash, used only if the host doesn't tell us (chain discovery). */
  peopleGenesis: string;
  /** Optional Bulletin genesis hash, used only if the host doesn't tell us (chain discovery). */
  bulletinGenesis: string;
  /** grugrenew, where readers keep an article alive: `${grugUrl}#renew/<cid>`. Empty = no link. */
  grugUrl: string;
  /** How long the reader waits for dot.li to find an article before giving up. */
  fetchTimeoutMs: number;
  /** Show the diagnostics panel on /publish (also forced on by ?debug in the URL). */
  debug: boolean;
}

/** Pure: turn raw env values into a config, with defaults. Exported for tests. */
export function parseConfig(env: Record<string, string | boolean | undefined>): AppConfig {
  const str = (key: string, fallback = '') => {
    const v = env[key];
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : fallback;
  };
  const timeout = Number(str('VITE_FETCH_TIMEOUT_MS', '60000'));
  return {
    network: str('VITE_NETWORK', 'local'),
    productId: str('VITE_PRODUCT_ID', 'publishing.paseo'),
    shareBaseUrl: str('VITE_SHARE_BASE_URL'),
    assetHubGenesis: str('VITE_ASSET_HUB_GENESIS'),
    reverseResolver: str('VITE_DOTNS_REVERSE_RESOLVER'),
    peopleGenesis: str('VITE_PEOPLE_GENESIS'),
    bulletinGenesis: str('VITE_BULLETIN_GENESIS'),
    grugUrl: str('VITE_GRUG_URL'),
    fetchTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 60000,
    debug: ['1', 'true', 'yes'].includes(str('VITE_DEBUG').toLowerCase()),
  };
}

// import.meta.env exists in Vite builds only; plain Node (tools/) gets the defaults.
export const CONFIG: AppConfig = parseConfig((import.meta.env ?? {}) as Record<string, string | boolean | undefined>);

/** The link readers open for an article id. Pure apart from the origin fallback. */
export function shareUrl(cid: string, base = CONFIG.shareBaseUrl, origin = globalThis.location?.origin ?? ''): string {
  const root = (base || `${origin}/`).replace(/#.*$/, '');
  return `${root}#${encodeURIComponent(cid)}`;
}
