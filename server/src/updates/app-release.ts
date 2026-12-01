import { sourceText } from "../../../shared/i18n.ts";
import type { UpdateAsset } from "../../../shared/protocol.ts";
import { loadBuildInfo } from "../build-info.ts";
import type { UpdateProvider } from "./registry.ts";

const RELEASE_PATH = "/repos/bejulian1/agentic-desktop/releases/latest";
const LATEST_RELEASE = "https://api.github.com" + RELEASE_PATH;
const RELEASE_HOSTS = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
const VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:[0-9A-Za-z-]+\.)*[0-9A-Za-z-]+))?(?:\+(?:[0-9A-Za-z-]+\.)*[0-9A-Za-z-]+)?$/;
const NUMBER = /^\d+$/;

function versionParts(version: string) {
  const match = VERSION.exec(version);
  const pre = match?.[4]?.split(".") ?? [];
  if (!match || pre.some((part) => NUMBER.test(part) && part.length > 1 && part.startsWith("0"))) {
    throw new Error(sourceText("Ugyldig versjonsnummer"));
  }
  return { core: match.slice(1, 4).map(BigInt), pre };
}

export function compareSemver(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  const compare = (x: bigint | string, y: bigint | string) => x === y ? 0 : x < y ? -1 : 1;
  for (let i = 0; i < left.core.length; i++) {
    const order = compare(left.core[i], right.core[i]);
    if (order) return order;
  }
  if (!left.pre.length) return right.pre.length ? 1 : 0;
  if (!right.pre.length) return -1;
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i], y = right.pre[i];
    const numericX = NUMBER.test(x), numericY = NUMBER.test(y);
    const order = numericX && numericY ? compare(BigInt(x), BigInt(y)) : numericX !== numericY ? numericX ? -1 : 1 : compare(x, y);
    if (order) return order;
  }
  return Math.sign(left.pre.length - right.pre.length);
}

export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([\da-f]{64}) [ *]([^/\\]+)$/i.exec(line);
    if (!match) continue;
    const [, digest, name] = match;
    if (sums.has(name) && sums.get(name) !== digest.toLowerCase()) duplicates.add(name);
    sums.set(name, digest.toLowerCase());
  }
  for (const name of duplicates) sums.delete(name);
  return sums;
}

export async function boundedText(url: URL, signal: AbortSignal, maxBytes: number, allowed: (url: URL) => boolean, accept = "application/vnd.github+json, text/plain, application/octet-stream"): Promise<string> {
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (!allowed(url)) throw new Error(sourceText("Ugyldig nedlastingsadresse"));
    const response = await fetch(url, {
      signal, redirect: "manual",
      headers: { "user-agent": "Agentic-Desktop", accept },
    });
    if (response.status >= 300 && response.status < 400) {
      const destination = response.headers.get("location");
      await response.body?.cancel();
      if (!destination) throw new Error(sourceText("Ugyldig svar fra oppdateringskilden"));
      url = new URL(destination, url);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(sourceText("Oppdateringskilden svarte med en HTTP-feil."));
    }
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let size = 0;
    let result = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error(sourceText("Svaret fra oppdateringskilden er for stort"));
        result += decoder.decode(value, { stream: true });
      }
      return result + decoder.decode();
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  throw new Error(sourceText("For mange omdirigeringer fra oppdateringskilden"));
}

export class AppReleaseProvider implements UpdateProvider {
  readonly id = "agentic-desktop";
  readonly kind = "app";
  readonly name = "Agentic Desktop";
  readonly installedVersion: string;

  private apiUrl: string;

  constructor(webDist: string, apiUrl = process.env.AGENTIC_UPDATE_API_URL || LATEST_RELEASE) {
    this.apiUrl = apiUrl;
    this.installedVersion = loadBuildInfo(webDist).version;
  }

  async check(signal: AbortSignal) {
    const api = new URL(this.apiUrl);
    if (api.pathname === "/") api.pathname = RELEASE_PATH;
    const allowed = (url: URL) => !url.username && !url.password && (
      (url.origin === api.origin && (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) ||
      (url.protocol === "https:" && RELEASE_HOSTS.has(url.hostname) && !url.port)
    );
    const assetUrl = (value: unknown): URL | undefined => {
      if (typeof value !== "string" || value.length > 2048) return;
      const url = URL.parse(value);
      if (url && allowed(url)) return url;
    };
    const release = JSON.parse(await boundedText(api, signal, 1024 * 1024, allowed));
    if (typeof release?.tag_name !== "string" || release.tag_name.length > 100 || release.draft === true || release.prerelease === true) {
      throw new Error(sourceText("Fant ingen gyldig apputgivelse"));
    }
    const latestVersion = release.tag_name.replace(/^v/, "");
    const updateAvailable = compareSemver(latestVersion, this.installedVersion) > 0;
    const releaseUrl = assetUrl(release.html_url)?.href;
    const releaseNotes = typeof release.body === "string" ? release.body.slice(0, 32_000) : undefined;
    const assets: UpdateAsset[] = [];
    let checksumUrl: URL | undefined;
    if (updateAvailable && Array.isArray(release.assets)) {
      for (const item of release.assets) {
        if (typeof item?.name !== "string" || !/^[^/\\\x00-\x1f]{1,180}$/.test(item.name)) continue;
        const url = assetUrl(item.browser_download_url);
        if (!url) continue;
        if (item.name === "SHA256SUMS") checksumUrl ??= url;
        else if (/\.(AppImage|deb)$/.test(item.name)) {
          assets.push({ name: item.name, url: url.href, ...(Number.isSafeInteger(item.size) && item.size >= 0 ? { size: item.size } : {}) });
        }
      }
    }
    if (checksumUrl && assets.length) {
      try {
        const sums = parseSha256Sums(await boundedText(checksumUrl, signal, 64 * 1024, allowed));
        for (const asset of assets) {
          const sha256 = sums.get(asset.name);
          if (sha256) asset.sha256 = sha256;
        }
      } catch {
        // Checksums are optional. A temporary download problem leaves the release link usable.
        signal.throwIfAborted();
      }
    }
    return { installedVersion: this.installedVersion, latestVersion, updateAvailable, releaseUrl, releaseNotes, assets };
  }
}
