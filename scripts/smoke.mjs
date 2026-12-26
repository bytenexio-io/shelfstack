// Smoke test against a locally running Worker (npm run dev).
// Usage: node scripts/smoke.mjs [baseUrl]
const base = process.argv[2] ?? "http://localhost:8787";
let failures = 0;

function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

const health = await fetch(`${base}/api/health`);
const healthBody = await health.json();
check("health endpoint", health.status === 200 && healthBody.ok === true, JSON.stringify(healthBody.checks));

const root = await fetch(`${base}/`, { redirect: "manual" });
check(
  "root redirects to setup before setup, or serves store after",
  [200, 302].includes(root.status),
  `status ${root.status}`,
);

if (!healthBody.setupDone) {
  const setupPage = await fetch(`${base}/setup`);
  check("setup page renders", setupPage.status === 200);

  const bad = await fetch(`${base}/api/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeName: "Smoke Store", email: "bad", password: "short" }),
  });
  check("setup rejects invalid input", bad.status === 400);

  const good = await fetch(`${base}/api/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      storeName: "Smoke Store",
      currency: "USD",
      email: "admin@example.com",
      password: "smoke-test-password",
    }),
  });
  check("setup creates admin and store", good.status === 200);

  const again = await fetch(`${base}/api/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      storeName: "Second",
      currency: "USD",
      email: "second@example.com",
      password: "smoke-test-password",
    }),
  });
  check("second setup is rejected", again.status === 409);
}

const home = await fetch(`${base}/`);
const homeText = await home.text();
check("storefront serves after setup", home.status === 200 && homeText.includes("Store is live"));

console.log(failures === 0 ? "\nAll smoke checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
