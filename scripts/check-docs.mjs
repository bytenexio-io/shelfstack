// Docs link checker: verifies every internal link, anchor and asset
// reference in site/ resolves. External URLs are listed but not fetched
// (no network dependence in CI). Usage: npm run check-docs
// Exit code 1 with a per-file report when anything is broken.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "site");
const files = readdirSync(root).filter((f) => f.endsWith(".html")).sort();
if (!files.length) {
  console.error(`No HTML files found in ${root}`);
  process.exit(1);
}

// Collect ids per page for anchor checks.
const idsByFile = new Map();
const htmlByFile = new Map();
for (const file of files) {
  const html = readFileSync(join(root, file), "utf8");
  htmlByFile.set(file, html);
  const ids = new Set();
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) ids.add(match[1]);
  idsByFile.set(file, ids);
}

let checked = 0;
let external = 0;
const failures = [];

for (const file of files) {
  const html = htmlByFile.get(file);
  const refs = [
    ...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/gi),
    ...html.matchAll(/<link\b[^>]*\bhref="([^"]*)"/gi),
    ...html.matchAll(/<script\b[^>]*\bsrc="([^"]*)"/gi),
    ...html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/gi),
  ].map((m) => m[1]);

  for (const ref of refs) {
    if (!ref || ref.startsWith("mailto:") || ref.startsWith("tel:")) continue;
    if (/^https?:\/\//i.test(ref)) {
      external++;
      continue;
    }
    checked++;
    const [pathPart, anchor] = ref.split("#");
    const targetFile = pathPart
      ? normalize(join(dirname(file), decodeURIComponent(pathPart)))
      : file;
    if (pathPart && !existsSync(join(root, targetFile))) {
      failures.push(`${file}: missing file for "${ref}"`);
      continue;
    }
    if (anchor) {
      const ids = idsByFile.get(targetFile);
      if (!ids) {
        failures.push(`${file}: anchor "${ref}" points at a non-HTML file`);
      } else if (!ids.has(decodeURIComponent(anchor))) {
        failures.push(`${file}: missing anchor #${anchor} in ${targetFile} ("${ref}")`);
      }
    }
  }
}

console.log(
  `Docs check: ${files.length} pages, ${checked} internal refs, ${external} external refs (not fetched).`,
);
if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  console.error(`${failures.length} broken internal reference(s).`);
  process.exit(1);
}
console.log("All internal docs links and anchors resolve.");
