// Public-repo secret scan: fails if anything that looks like a real
// credential is committed. Deliberately simple + dependency-free so
// CI stays fast; it complements (not replaces) GitHub secret
// scanning. Test fixtures with obvious fake values are allowlisted
// by pattern below — never add a real value to the allowlist.
// Usage: node scripts/secret-scan.mjs
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".git", ".wrangler", "site"]);
const SKIP_FILES = new Set(["package-lock.json", "LICENSE"]);
const TEXT_EXT = /\.(ts|js|mjs|json|jsonc|md|html|css|sql|txt|yml|yaml|example)$/;

const PATTERNS = [
  { name: "private key block", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "GitHub token", re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/ },
  { name: "GitHub fine-grained token", re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { name: "Stripe live secret", re: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { name: "Stripe live restricted", re: /\brk_live_[A-Za-z0-9]{16,}\b/ },
  { name: "Razorpay live key", re: /\brzp_live_[A-Za-z0-9]{10,}\b/ },
  { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "generic assigned secret", re: /(api[_-]?key|secret|password|token)\s*[:=]\s*["'][A-Za-z0-9+/=_-]{32,}["']/i },
];

// Obvious fakes used by smoke/docs. A match containing any of these
// markers is a fixture, not a credential.
const FAKE_MARKERS = [
  "smoke", "fake", "example", "placeholder", "test", "demo",
  "your-", "changeme", "xxxx", "deadbeef", "00000000",
];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    const st = statSync(path);
    if (st.isDirectory()) walk(path, out);
    else if (TEXT_EXT.test(entry) && !SKIP_FILES.has(entry)) out.push(path);
  }
  return out;
}

let failures = 0;
for (const file of walk(root)) {
  const rel = relative(root, file);
  if (rel === ".dev.vars") {
    console.log(`FAIL ${rel}: .dev.vars must never be committed`);
    failures++;
    continue;
  }
  const text = readFileSync(file, "utf8");
  for (const { name, re } of PATTERNS) {
    for (const match of text.matchAll(new RegExp(re, "gi"))) {
      const value = match[0].toLowerCase();
      if (FAKE_MARKERS.some((m) => value.includes(m))) continue;
      console.log(`FAIL ${rel}: possible ${name}: ${match[0].slice(0, 24)}…`);
      failures++;
    }
  }
}
console.log(
  failures === 0
    ? "Secret scan clean."
    : `${failures} possible secret(s) found. Remove them and rotate if real.`,
);
process.exit(failures === 0 ? 0 : 1);
