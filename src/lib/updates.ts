// Update notice: checks the configured GitHub repo for a newer
// release (releases API first, tags as fallback), caches the result
// in KV for at most one check per day, and surfaces an admin banner
// when a newer version exists. There is deliberately NO auto-update:
// the owner updates by syncing their fork and redeploying, and the
// banner/settings say exactly how. A private repo, a repo with no
// releases/tags, or a network failure shows "could not check" in
// Settings only — never banner spam.

import { Env, esc, getSettings } from "./core";

export const UPDATE_SETTING_KEYS = [
  "update_repo",
  "update_check_enabled",
  "update_dismissed_version",
];

export const DEFAULT_UPDATE_REPO = "shinchan1907/shelfstack";
// Single source of truth for the release version, kept in sync with
// package.json. Deliberately NOT read from the APP_VERSION var in
// wrangler.jsonc: forks keep their own wrangler.jsonc (resource IDs)
// across Sync-fork updates, so a var there would go stale and could
// conflict. The var remains in wrangler.jsonc for compatibility but
// is ignored.
export const FALLBACK_APP_VERSION = "0.13.1";

export function appVersion(_env: Env): string {
  return FALLBACK_APP_VERSION;
}

// ---------- semver ----------

export interface Semver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseSemver(input: string): Semver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
    .exec(String(input ?? "").trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

export function formatSemver(v: Semver): string {
  return `${v.major}.${v.minor}.${v.patch}` +
    (v.prerelease.length ? `-${v.prerelease.join(".")}` : "");
}

// -1 / 0 / 1, semver.org precedence (a prerelease is older than the
// release it precedes; numeric identifiers compare numerically).
export function compareSemver(a: Semver, b: Semver): number {
  for (const key of ["major", "minor", "patch"] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x) ? Number(x) : null;
    const yn = /^\d+$/.test(y) ? Number(y) : null;
    if (xn !== null && yn !== null) {
      if (xn !== yn) return xn < yn ? -1 : 1;
    } else if (xn !== null) return -1;
    else if (yn !== null) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const c = parseSemver(candidate);
  const cur = parseSemver(current);
  if (!c || !cur) return false;
  return compareSemver(c, cur) > 0;
}

// ---------- GitHub payload parsing ----------

export interface UpdateInfo {
  status: "ok" | "error" | "disabled" | "unchecked";
  repo: string;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  releaseName: string;
  notes: string;
  source: "release" | "tag" | null;
  detail: string;
  checkedAt: string | null;
  dismissed: boolean;
}

function baseInfo(env: Env, repo: string): UpdateInfo {
  return {
    status: "unchecked",
    repo,
    currentVersion: appVersion(env),
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: null,
    releaseName: "",
    notes: "",
    source: null,
    detail: "",
    checkedAt: null,
    dismissed: false,
  };
}

export function parseReleasePayload(
  payload: unknown,
  repo: string,
): { version: string; url: string; name: string; notes: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.draft === true) return null;
  const tag = typeof p.tag_name === "string" ? p.tag_name : "";
  const version = parseSemver(tag);
  if (!version) return null;
  return {
    version: formatSemver(version),
    url: typeof p.html_url === "string" && p.html_url
      ? p.html_url
      : `https://github.com/${repo}/releases/tag/${tag}`,
    name: typeof p.name === "string" ? p.name.slice(0, 200) : "",
    notes: typeof p.body === "string" ? p.body.slice(0, 2000) : "",
  };
}

export function parseTagsPayload(
  payload: unknown,
  repo: string,
): { version: string; url: string; name: string; notes: string } | null {
  if (!Array.isArray(payload)) return null;
  let best: { version: Semver; tag: string } | null = null;
  for (const entry of payload) {
    const name = entry && typeof entry === "object"
      ? (entry as Record<string, unknown>).name
      : null;
    if (typeof name !== "string") continue;
    const version = parseSemver(name);
    if (!version) continue;
    if (!best || compareSemver(version, best.version) > 0) {
      best = { version, tag: name };
    }
  }
  if (!best) return null;
  return {
    version: formatSemver(best.version),
    url: `https://github.com/${repo}/releases/tag/${best.tag}`,
    name: best.tag,
    notes: "",
  };
}

export function validRepoSlug(repo: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repo);
}

export async function getUpdateSettings(env: Env): Promise<{
  repo: string;
  enabled: boolean;
  dismissedVersion: string;
}> {
  const s = await getSettings(env, UPDATE_SETTING_KEYS);
  return {
    repo: (s.update_repo || DEFAULT_UPDATE_REPO).trim(),
    enabled: s.update_check_enabled !== "0",
    dismissedVersion: s.update_dismissed_version || "",
  };
}

const CACHE_TTL_MS = 24 * 3600_000;

function cacheKey(repo: string): string {
  return `update-check:${repo.toLowerCase()}`;
}

async function readCache(env: Env, repo: string): Promise<UpdateInfo | null> {
  try {
    const raw = await env.CACHE.get(cacheKey(repo));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UpdateInfo;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeCache(env: Env, info: UpdateInfo): Promise<void> {
  await env.CACHE.put(cacheKey(info.repo), JSON.stringify(info), {
    expirationTtl: 7 * 86400,
  }).catch(() => undefined);
}

function withDismissed(info: UpdateInfo, dismissedVersion: string): UpdateInfo {
  return {
    ...info,
    dismissed: Boolean(
      info.latestVersion && dismissedVersion === info.latestVersion,
    ),
  };
}

// Cached status only (no network): what the admin banner reads on
// every page. Returns null when nothing has been checked yet.
export async function getCachedUpdate(env: Env): Promise<UpdateInfo | null> {
  const { repo, enabled, dismissedVersion } = await getUpdateSettings(env);
  if (!enabled) return { ...baseInfo(env, repo), status: "disabled" };
  const cached = await readCache(env, repo);
  if (!cached) return null;
  return withDismissed(
    { ...cached, currentVersion: appVersion(env) },
    dismissedVersion,
  );
}

export function updateCacheStale(info: UpdateInfo | null): boolean {
  if (!info || !info.checkedAt) return true;
  return Date.now() - Date.parse(info.checkedAt) > CACHE_TTL_MS;
}

async function fetchJson(url: string, version: string): Promise<unknown | null> {
  const res = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": `Shelfstack/${version} update-check`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

// Check GitHub (or evaluate an injected payload — test mode only,
// enforced by the caller). Results, including failures, are cached in
// KV so automatic checks happen at most once a day; force bypasses
// the cache. Injected payloads with a test current-version override
// are evaluated without touching the cache.
export async function checkForUpdate(
  env: Env,
  opts: {
    force?: boolean;
    injected?: { release?: unknown; tags?: unknown; error?: boolean };
    testCurrentVersion?: string;
  } = {},
): Promise<UpdateInfo> {
  const { repo, enabled, dismissedVersion } = await getUpdateSettings(env);
  const current = opts.testCurrentVersion || appVersion(env);
  if (!enabled && !opts.injected) {
    return { ...baseInfo(env, repo), status: "disabled", currentVersion: current };
  }
  if (!opts.force && !opts.injected) {
    const cached = await readCache(env, repo);
    if (cached && !updateCacheStale(cached)) {
      return withDismissed({ ...cached, currentVersion: current }, dismissedVersion);
    }
  }
  const info: UpdateInfo = {
    ...baseInfo(env, repo),
    currentVersion: current,
    checkedAt: new Date().toISOString(),
  };
  const finish = async (result: UpdateInfo): Promise<UpdateInfo> => {
    if (!opts.testCurrentVersion) await writeCache(env, result);
    return withDismissed(result, dismissedVersion);
  };

  if (!validRepoSlug(repo)) {
    return finish({
      ...info,
      status: "error",
      detail: `"${repo}" is not a valid owner/repo slug. Fix it in Settings → Updates.`,
    });
  }

  let found: ReturnType<typeof parseReleasePayload> = null;
  let source: "release" | "tag" | null = null;
  if (opts.injected) {
    if (opts.injected.error) {
      return finish({
        ...info,
        status: "error",
        detail: "Could not check for updates (simulated failure). The repo may be private or have no releases.",
      });
    }
    if (opts.injected.release !== undefined) {
      found = parseReleasePayload(opts.injected.release, repo);
      source = found ? "release" : null;
    }
    if (!found && opts.injected.tags !== undefined) {
      found = parseTagsPayload(opts.injected.tags, repo);
      source = found ? "tag" : null;
    }
  } else {
    const release = await fetchJson(
      `https://api.github.com/repos/${repo}/releases/latest`,
      current,
    ).catch(() => null);
    found = parseReleasePayload(release, repo);
    source = found ? "release" : null;
    if (!found) {
      const tags = await fetchJson(
        `https://api.github.com/repos/${repo}/tags?per_page=30`,
        current,
      ).catch(() => null);
      found = parseTagsPayload(tags, repo);
      source = found ? "tag" : null;
    }
  }

  if (!found) {
    return finish({
      ...info,
      status: "error",
      detail:
        "Could not check for updates. The repo may be private, have no releases or version tags yet, or GitHub was unreachable.",
    });
  }
  return finish({
    ...info,
    status: "ok",
    latestVersion: found.version,
    updateAvailable: isNewerVersion(found.version, current),
    releaseUrl: found.url,
    releaseName: found.name,
    notes: found.notes,
    source,
  });
}

export const SYNC_FORK_INSTRUCTIONS =
  "To update: back up first (Admin → Backup → Download JSON backup), " +
  "then open your fork on GitHub and click \"Sync fork\" → \"Update branch\" " +
  "(or run: git fetch upstream && git merge upstream/main), and redeploy " +
  "(the deploy runs database migrations automatically). Shelfstack never " +
  "updates itself automatically.";

// Admin banner HTML (injected by the outermost middleware). Empty
// unless a newer, non-dismissed version is known from the cache.
export function updateBannerHtml(info: UpdateInfo | null): string {
  if (!info || info.status !== "ok" || !info.updateAvailable || info.dismissed) {
    return "";
  }
  return `<div class="card" role="status" style="margin-bottom:18px;border-color:#b45309;background:#fffbeb">
    <strong>Shelfstack ${esc(info.latestVersion ?? "")} is available</strong>
    <span class="muted">(you are on ${esc(info.currentVersion)})</span>
    ${info.releaseName ? `<div style="margin-top:6px">${esc(info.releaseName)}</div>` : ""}
    <p class="muted" style="margin:8px 0">${esc(SYNC_FORK_INSTRUCTIONS)}</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      ${info.releaseUrl ? `<a class="btn small" href="${esc(info.releaseUrl)}" target="_blank" rel="noopener">View release &amp; changelog</a>` : ""}
      <form method="post" action="/admin/updates/dismiss" style="margin:0">
        <input type="hidden" name="version" value="${esc(info.latestVersion ?? "")}">
        <button class="btn secondary small" type="submit">Dismiss for ${esc(info.latestVersion ?? "")}</button>
      </form>
    </div>
  </div>`;
}

export function adminFooterHtml(version: string): string {
  return `<footer style="margin-top:36px;padding-top:16px;border-top:1px solid #e7e5e4" class="muted">
    Shelfstack v${esc(version)} · <a href="/admin/settings#updates">Check for updates</a>
  </footer>`;
}
