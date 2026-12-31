import type { Browser, BrowserContext, BrowserContextOptions } from "playwright";

/**
 * HTTP basic auth per site.
 * Env keys: QA_<SITE>_HTTP_USER / QA_<SITE>_HTTP_PASSWORD for SITE in
 * LOCAL, STAGING, LIVE, OLD, NEW. The local site also accepts QA_HTTP_USER / QA_HTTP_PASSWORD.
 */
export interface HttpCredential {
  origin: string;
  username: string;
  password: string;
}

export const HTTP_AUTH_SITES = ["LOCAL", "STAGING", "LIVE", "OLD", "NEW"] as const;
export type HttpAuthSite = (typeof HTTP_AUTH_SITES)[number];

const URL_KEYS: Record<HttpAuthSite, string[]> = {
  LOCAL: ["QA_BASE_URL"],
  STAGING: ["QA_STAGING_URL"],
  LIVE: ["QA_LIVE_URL"],
  OLD: ["QA_OLD_URL"],
  NEW: ["QA_NEW_URL"],
};

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url.trim()).origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/** All configured basic-auth credentials, keyed by site origin. */
export function loadHttpCredentials(env: NodeJS.ProcessEnv = process.env): HttpCredential[] {
  const out: HttpCredential[] = [];
  for (const site of HTTP_AUTH_SITES) {
    let username = (env[`QA_${site}_HTTP_USER`] ?? "").trim();
    let password = env[`QA_${site}_HTTP_PASSWORD`] ?? "";
    if (site === "LOCAL" && !username) {
      username = (env.QA_HTTP_USER ?? "").trim();
      password = env.QA_HTTP_PASSWORD ?? "";
    }
    if (!username) continue;
    for (const key of URL_KEYS[site]) {
      const origin = originOf(env[key]);
      if (origin && !out.some((c) => c.origin === origin)) out.push({ origin, username, password });
    }
    // In staging-live mode the test site is the staging site; in upgrade mode it is the new site.
    if (site === "STAGING" || site === "NEW") {
      const base = originOf(env.QA_BASE_URL);
      const mode = (env.QA_MODE ?? "").trim();
      if (base && ((site === "STAGING" && mode === "staging-live") || (site === "NEW" && mode === "upgrade"))) {
        if (!out.some((c) => c.origin === base)) out.push({ origin: base, username, password });
      }
    }
  }
  return out;
}

export function credentialForUrl(url: string, creds = loadHttpCredentials()): HttpCredential | undefined {
  const origin = originOf(url);
  if (!origin) return undefined;
  return creds.find((c) => c.origin === origin);
}

/** Authorization header for fetch/request calls to a URL, or an empty object. */
export function basicAuthHeaders(url: string, creds = loadHttpCredentials()): Record<string, string> {
  const c = credentialForUrl(url, creds);
  if (!c) return {};
  return { Authorization: "Basic " + Buffer.from(`${c.username}:${c.password}`).toString("base64") };
}

/** fetch() that adds the basic-auth header configured for the URL's origin. */
export function qaFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = { ...((init.headers as Record<string, string>) ?? {}), ...basicAuthHeaders(url) };
  return fetch(url, { ...init, headers });
}

const installed = new WeakSet<BrowserContext>();

/**
 * Add basic-auth headers to requests whose origin has credentials.
 * Uses a route so different sites in one browser context can have different logins,
 * and credentials are never sent to other hosts (CDNs, third parties).
 */
export async function applyHttpAuth(context: BrowserContext, creds = loadHttpCredentials()): Promise<void> {
  if (creds.length === 0 || installed.has(context)) return;
  installed.add(context);
  await context.route("**/*", async (route) => {
    const headers = basicAuthHeaders(route.request().url(), creds);
    if (Object.keys(headers).length === 0) {
      await route.fallback();
      return;
    }
    await route.fallback({ headers: { ...route.request().headers(), ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) } });
  });
}

/** browser.newContext() with basic auth applied for all configured sites. */
export async function newQaContext(browser: Browser, options: BrowserContextOptions = {}): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  await applyHttpAuth(context);
  return context;
}

/** Secrets that must never appear in output. */
export function httpAuthSecrets(creds = loadHttpCredentials()): string[] {
  return creds.map((c) => c.password).filter(Boolean);
}
