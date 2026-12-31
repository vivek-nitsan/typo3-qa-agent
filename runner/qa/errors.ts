import { Page, Response } from "playwright";

export interface SiteError {
  message: string;
  type?: string;
  file?: string;
  line?: number;
  extension?: string;
  classification?: string;
  url?: string;
  status?: number;
}

function decode(s: string): string {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function classify(error: SiteError, stack: string[]): SiteError {
  const files = [error.file, ...stack].filter((f): f is string => !!f);
  const primary = files[0];
  if (!primary) return error;

  const extensionOf = (file: string): { name: string; thirdParty: boolean } | null => {
    const f = file.replace(/\\/g, "/");
    const vendor = f.match(/(?:^|\/)vendor\/([^/]+)\/([^/]+)\//);
    if (vendor) {
      const name = vendor[1] + "/" + vendor[2];
      return { name, thirdParty: vendor[1] !== "typo3" && name !== "nitsan/typo3-qa-agent" };
    }
    const classic = f.match(/(?:^|\/)typo3conf\/ext\/([^/]+)\//);
    if (classic) return { name: classic[1], thirdParty: classic[1] !== "qa_agent" && classic[1] !== "ns_qa_agent" };
    const local = f.match(/(?:^|\/)packages\/([^/]+)\//);
    if (local) return { name: "packages/" + local[1], thirdParty: !/qa_agent/.test(local[1]) };
    return null;
  };

  let ext = extensionOf(primary);
  // If TYPO3 core threw the exception, name the first third-party extension that called it.
  if (!ext || !ext.thirdParty) {
    const own = ext && /qa_agent|typo3-qa-agent/.test(ext.name);
    if (!own) {
      for (const f of files.slice(1)) {
        const caller = extensionOf(f);
        if (caller?.thirdParty) {
          ext = caller;
          break;
        }
        if (caller && /qa_agent|typo3-qa-agent/.test(caller.name)) break;
      }
    }
  }
  if (ext) {
    error.extension = ext.name;
    if (ext.thirdParty) error.classification = "site error (likely not a QA-agent problem)";
  }
  return error;
}

function cleanUrl(url?: string): string | undefined {
  if (!url) return undefined;
  return url.replace(/([?&])token=[^&]*&?/g, "$1").replace(/[?&]$/, "");
}

/** Extract a TYPO3 exception from a Whoops page, plain exception text, or a 500 response. */
export function parseSiteError(html: string, url?: string, status?: number): SiteError | null {
  const isWhoops = /Whoops, looks like something went wrong\./i.test(html) && /class="[^"]*(trace|exception)/i.test(html);
  const error: SiteError = { message: "", url: cleanUrl(url), status };
  const stack: string[] = [];

  if (isWhoops || /Whoops, looks like something went wrong\./i.test(html)) {
    const title = html.match(/<span class="exception-title">([\s\S]*?)<\/span>/i);
    const message = html.match(/<p class="trace-message[^"]*">([\s\S]*?)<\/p>/i);
    if (title) error.type = decode(title[1]);
    if (message) error.message = decode(message[1]);
    const paths = /<[^>]*class="[^"]*trace-file-path[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
    let m: RegExpExecArray | null;
    while ((m = paths.exec(html))) {
      const loc = m[1].match(/<strong[^>]*data-lineno="(\d+)"[^>]*>([\s\S]*?)<\/strong>([\s\S]*)/i);
      if (loc) {
        const file = decode(loc[2]);
        const line = Number(loc[1]);
        stack.push(file);
        if (!error.file) {
          error.file = file;
          error.line = line;
        }
      }
    }
    if (!error.message) error.message = "TYPO3 exception (Whoops error page)";
  } else {
    const text = html.includes("<") ? decode(html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")) : html;
    const plain = text.match(/Uncaught TYPO3 Exception\s+(?:#\d+\s*:?\s*)?([^\n]+?)(?:\s+thrown in file\s+(\S+)\s+in line\s+(\d+)|$)/i);
    const php = text.match(/(?:Fatal error|Parse error|Uncaught [A-Za-z_\\]+(?:Exception|Error))[^\n]{0,400}/i);
    const oops = /Oops, an error occurred!/i.test(text);
    if (plain) {
      error.message = plain[1].trim();
      if (plain[2]) {
        error.file = plain[2];
        error.line = Number(plain[3]);
      }
    } else if (php) {
      error.message = php[0].trim();
    } else if (oops) {
      const headings = Array.from(html.matchAll(/<(h1|h2|p|div)[^>]*>([^<]{3,300})<\/\1>/gi)).map((m) => decode(m[2])).filter(Boolean);
      error.message = Array.from(new Set(headings)).slice(0, 4).join(" — ") || "Oops, an error occurred!";
    } else if (status !== undefined && status >= 500) {
      let jsonMessage = "";
      try {
        const j = JSON.parse(html) as Record<string, unknown>;
        jsonMessage = String(j.message ?? j.error ?? j.detail ?? "");
      } catch {
        // Not JSON.
      }
      error.message = jsonMessage || text.slice(0, 300) || "Internal Server Error";
    } else {
      return null;
    }

    const location = text.match(/(?:in|thrown in file)\s+(\/[^\s:]+\.(?:php|html|xml|yaml))(?:\s+(?:on\s+)?line\s+|:)(\d+)/i)
      ?? text.match(/(\/[^\s<>"]+\.php):(\d+)/);
    if (location && !error.file) {
      error.file = location[1];
      error.line = Number(location[2]);
    }
    for (const m of text.matchAll(/(\/[^\s<>()"]+\.php)(?:[:(](\d+)|\s+line\s+(\d+))/g)) stack.push(m[1]);
  }
  return classify(error, stack);
}

export function formatSiteError(error: SiteError, area = "Backend"): string {
  const label = error.classification ? error.classification + (error.extension ? " in " + error.extension : "") : area + " error";
  const status = error.status && error.status >= 400 ? "HTTP " + error.status + ": " : "";
  const type = error.type ? error.type + ": " : "";
  const location = error.file ? " at " + error.file + (error.line ? ":" + error.line : "") : "";
  const url = error.url ? " (" + error.url + ")" : "";
  return label + " — " + status + type + error.message + location + url;
}

/** Watch navigation responses and current frames for server errors and TYPO3 exceptions. */
export function watchSiteErrors(pages: Page[]): {
  check: (includeFlash?: boolean) => Promise<{ error: SiteError; area: string } | null>;
  stop: () => void;
  attach: (page: Page) => void;
} {
  let pending: Array<{ response: Response; area: string }> = [];
  const listeners: Array<{ page: Page; fn: (r: Response) => void }> = [];
  const watched: Page[] = [];

  const areaOf = (url: string) => /\/typo3(?:\/|$|\?)/.test(url) ? "Backend" : "Frontend";

  const attach = (page: Page) => {
    if (watched.includes(page)) return;
    watched.push(page);
    const fn = (response: Response) => {
      try {
        if (response.status() < 500) return;
        const type = response.request().resourceType();
        if (type !== "document" && type !== "xhr" && type !== "fetch") return;
        pending.push({ response, area: areaOf(response.url()) });
      } catch {
        // Ignore responses from closed pages.
      }
    };
    page.on("response", fn);
    listeners.push({ page, fn });
  };
  pages.forEach(attach);

  return {
    attach,
    async check(includeFlash = false) {
      // Current frames first: they show what the test is looking at now.
      for (const page of watched) {
        if (page.isClosed()) continue;
        for (const frame of page.frames()) {
          const html = await frame.content().catch(() => "");
          if (html) {
            const error = parseSiteError(html);
            if (error) {
              const matching = pending.find((p) => p.response.url() === frame.url());
              if (matching) error.status = matching.response.status();
              return { error: { ...error, url: cleanUrl(frame.url()) }, area: areaOf(frame.url()) };
            }
          }
          if (includeFlash) {
            const flashes = await frame.locator(".alert-danger, .callout-danger, .alert.alert-danger").allInnerTexts().catch(() => [] as string[]);
            for (const flash of flashes) {
              const message = flash.replace(/\s+/g, " ").trim();
              if (!message) continue;
              const parsed = parseSiteError(message, frame.url(), 500);
              if (parsed) {
                delete parsed.status;
                return { error: parsed, area: areaOf(frame.url()) };
              }
            }
          }
        }
      }
      for (const item of pending) {
        const body = await item.response.text().catch(() => "");
        const error = parseSiteError(body, item.response.url(), item.response.status());
        if (error) {
          const requestType = item.response.request().resourceType();
          // Unrelated AJAX failures should fail only when they contain a TYPO3 exception.
          if (requestType !== "document" && !error.file && !error.type && !/Whoops|Oops, an error occurred|Uncaught TYPO3 Exception/i.test(body)) continue;
          return { error, area: item.area };
        }
      }
      return null;
    },
    stop() {
      for (const l of listeners) l.page.off("response", l.fn);
      pending = [];
    },
  };
}

/** Throw when a navigation returns a server error or an exception page. */
export async function assertNoSiteError(frame: { content(): Promise<string>; url(): string }, response: Response | null): Promise<void> {
  const status = response?.status();
  let html = "";
  if (response) html = await response.text().catch(() => "");
  if (!html) html = await frame.content().catch(() => "");
  const error = parseSiteError(html, frame.url(), status);
  if (error) throw new SiteErrorException(formatSiteError(error, /\/typo3(?:\/|$|\?)/.test(frame.url()) ? "Backend" : "Frontend"));
}

export class SiteErrorException extends Error {}
