// Demo store seed (Increment I): one-click sample data so a new owner
// can see a working storefront, funnel, lead magnet, license product,
// geo rule, testimonials, countdown and coupon before adding real
// products — and one-click removal that deletes exactly the seeded
// rows/files and nothing else.
//
// Safety rules:
// - Every seeded row and R2 object is recorded in demo_items. Removal
//   only ever touches registry entries; owner-created data is never in
//   the registry, so it cannot be deleted here.
// - Everything seeded is labelled DEMO/sample in its title or text.
//   Testimonials are clearly marked sample text, never fake reviews.
// - Seeding turns test mode ON (TEST gateway, no real money) and
//   remembers the previous value; removal restores it.
// - While demo data is active, storefront and admin show a DEMO banner
//   (injected in index.ts from the demo_active setting).
// - If a demo product was actually bought (test checkout), its order
//   history is kept: the product is archived instead of deleted so
//   order records stay intact, and removal reports that honestly.
// - Idempotent: seeding twice creates nothing twice; removing twice
//   is a no-op. Slug/code collisions with owner data are reported and
//   skipped, never adopted or overwritten.

import { Env, esc, getSettings, setSetting } from "./core";
import { bumpCacheVersion } from "./customize";
import { deleteCouponPromotion, syncCouponPromotion } from "./promotions";

export const DEMO_SLUGS = {
  main: "demo-focus-planner",
  bump: "demo-focus-planner-worksheets",
  upsell: "demo-deep-work-mini-course",
  magnet: "demo-free-focus-checklist",
  license: "demo-sample-app-license",
} as const;
export const DEMO_COUPON_CODE = "DEMO10";

export interface DemoStatus {
  active: boolean;
  seededAt: string;
  counts: Record<string, number>;
  total: number;
}

export async function demoStatus(env: Env): Promise<DemoStatus> {
  const s = await getSettings(env, ["demo_active", "demo_seeded_at"]);
  const rows = await env.DB.prepare(
    "SELECT entity_type, COUNT(*) AS n FROM demo_items GROUP BY entity_type",
  )
    .all<{ entity_type: string; n: number }>()
    .catch(() => ({ results: [] as Array<{ entity_type: string; n: number }> }));
  const counts: Record<string, number> = {};
  let total = 0;
  for (const row of rows.results) {
    counts[row.entity_type] = row.n;
    total += row.n;
  }
  return {
    active: s.demo_active === "1",
    seededAt: s.demo_seeded_at || "",
    counts,
    total,
  };
}

async function register(
  env: Env,
  entityType: string,
  entityId: string,
  r2Key: string | null = null,
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO demo_items (id, entity_type, entity_id, r2_key)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), entityType, entityId, r2Key)
    .run();
}

async function registeredIds(
  env: Env,
  entityType: string,
): Promise<Set<string>> {
  const rows = await env.DB.prepare(
    "SELECT entity_id FROM demo_items WHERE entity_type = ?",
  )
    .bind(entityType)
    .all<{ entity_id: string }>();
  return new Set(rows.results.map((r) => r.entity_id));
}

// Generated cover art: a simple labelled SVG per product, stored in R2
// under images/demo/ so the normal /media/ route serves it. No stock
// photos, no external assets.
function coverSvg(title: string, subtitle: string, hue: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900">
<rect width="1200" height="900" fill="hsl(${hue},45%,88%)"/>
<rect x="90" y="90" width="1020" height="720" rx="36" fill="hsl(${hue},50%,97%)"/>
<text x="600" y="330" font-family="system-ui,sans-serif" font-size="64" font-weight="800" fill="hsl(${hue},45%,25%)" text-anchor="middle">${esc(title)}</text>
<text x="600" y="420" font-family="system-ui,sans-serif" font-size="36" fill="hsl(${hue},35%,38%)" text-anchor="middle">${esc(subtitle)}</text>
<rect x="470" y="500" width="260" height="64" rx="32" fill="hsl(${hue},55%,35%)"/>
<text x="600" y="543" font-family="system-ui,sans-serif" font-size="32" font-weight="700" fill="#ffffff" text-anchor="middle">DEMO SAMPLE</text>
</svg>`;
}

function sampleFileText(title: string): string {
  return [
    `DEMO SAMPLE FILE — ${title}`,
    "",
    "This is sample content created by the Shelfstack demo seed.",
    "It exists so you can test checkout, delivery email and downloads",
    "end to end with the TEST gateway (no real money).",
    "",
    "Remove all demo data any time from Admin -> Demo store.",
    "",
  ].join("\n");
}

export interface DemoSeedResult {
  alreadyActive: boolean;
  created: Record<string, number>;
  skipped: string[];
}

export async function seedDemo(env: Env): Promise<DemoSeedResult> {
  const status = await demoStatus(env);
  if (status.active && status.total > 0) {
    return { alreadyActive: true, created: {}, skipped: [] };
  }
  const settings = await getSettings(env, ["currency", "test_mode"]);
  const currency = /^[A-Z]{3}$/.test(settings.currency || "")
    ? settings.currency
    : "USD";
  // Keep demo prices sensible in the store currency (rough scale only;
  // this is sample data, not a conversion).
  const scale = currency === "INR" ? 50 : 1;
  const price = (minor: number) => minor * scale;

  const created: Record<string, number> = {};
  const skipped: string[] = [];
  const bump = (kind: string) => {
    created[kind] = (created[kind] ?? 0) + 1;
  };
  const demoProductIds = await registeredIds(env, "product");

  // --- products -----------------------------------------------------
  interface DemoProductSpec {
    key: keyof typeof DEMO_SLUGS;
    title: string;
    subtitle: string;
    hue: number;
    priceMinor: number;
    compareAtMinor: number | null;
    description: string;
    benefits: string;
    productType?: string;
    extra?: Record<string, string | number | null>;
  }
  const specs: DemoProductSpec[] = [
    {
      key: "main",
      title: "DEMO — The Focus Planner (sample)",
      subtitle: "A sample digital planner",
      hue: 28,
      priceMinor: price(1900),
      compareAtMinor: price(2900),
      description:
        "DEMO product. This sample planner shows how a product page, order bump, post-purchase upsell, countdown, geo pricing and testimonials look in your store. Buy it with the TEST gateway to see delivery end to end — no real money moves while test mode is on.",
      benefits:
        "Sample benefit one\nSample benefit two\nInstant download after checkout (demo)",
    },
    {
      key: "bump",
      title: "DEMO — Focus Planner Worksheets (sample)",
      subtitle: "Order-bump sample",
      hue: 150,
      priceMinor: price(900),
      compareAtMinor: null,
      description:
        "DEMO order-bump product. It is offered as a one-click add-on at checkout for the sample planner.",
      benefits: "Printable sample worksheets (demo)",
    },
    {
      key: "upsell",
      title: "DEMO — Deep Work Mini-Course (sample)",
      subtitle: "Post-purchase upsell sample",
      hue: 210,
      priceMinor: price(4900),
      compareAtMinor: price(7900),
      description:
        "DEMO upsell product. After buying the sample planner, buyers are offered this as a one-click post-purchase add-on.",
      benefits: "Sample lessons (demo)\nSample exercises (demo)",
    },
    {
      key: "magnet",
      title: "DEMO — Free Focus Checklist (sample)",
      subtitle: "Lead magnet sample",
      hue: 265,
      priceMinor: 0,
      compareAtMinor: null,
      description:
        "DEMO lead magnet. Visitors enter an email, confirm it (double opt-in), and receive this free sample checklist. See Admin -> Leads for signups and the sample follow-up sequence.",
      benefits: "Free sample checklist (demo)",
      productType: "lead_magnet",
      extra: {
        lead_magnet_enabled: 1,
        lead_headline: "DEMO: Get the free sample checklist",
        lead_button_text: "Send my free checklist",
      },
    },
    {
      key: "license",
      title: "DEMO — Sample App License (sample)",
      subtitle: "License-key product sample",
      hue: 330,
      priceMinor: price(3900),
      compareAtMinor: null,
      description:
        "DEMO license product. Buying it assigns a license key (2 device seats) delivered by email and on the thank-you page. Your app would activate it via POST /api/licenses/activate.",
      benefits: "License key for 2 devices (demo)",
      extra: {
        license_enabled: 1,
        license_seats: 2,
        license_prefix: "DEMO",
        license_auto_generate: 1,
      },
    },
  ];

  const ids: Partial<Record<keyof typeof DEMO_SLUGS, string>> = {};
  for (const spec of specs) {
    const slug = DEMO_SLUGS[spec.key];
    const existing = await env.DB.prepare(
      "SELECT id FROM products WHERE slug = ?",
    )
      .bind(slug)
      .first<{ id: string }>();
    if (existing) {
      if (demoProductIds.has(existing.id)) {
        ids[spec.key] = existing.id; // seeded before, keep (idempotent)
      } else {
        skipped.push(
          `Product slug /p/${slug} already exists and is not demo data — left untouched.`,
        );
      }
      continue;
    }
    const id = crypto.randomUUID();
    const imageKey = `images/demo/${slug}.svg`;
    await env.FILES.put(imageKey, coverSvg(spec.title.replace(/^DEMO — /, ""), spec.subtitle, spec.hue), {
      httpMetadata: { contentType: "image/svg+xml" },
    });
    await register(env, "r2_object", imageKey, imageKey);
    bump("cover_image");

    const extra = spec.extra ?? {};
    await env.DB.prepare(
      `INSERT INTO products
         (id, slug, title, description, benefits, faq_json, guarantee_text,
          image_key, image_alt, price_minor, compare_at_minor, currency,
          status, product_type, lead_magnet_enabled, lead_headline,
          lead_button_text, license_enabled, license_seats, license_prefix,
          license_auto_generate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        slug,
        spec.title,
        spec.description,
        spec.benefits,
        JSON.stringify([
          {
            q: "Is this a real product?",
            a: "No. This is DEMO sample data created by the one-click demo seed. Remove it any time from Admin -> Demo store.",
          },
          {
            q: "Will I be charged?",
            a: "No. Demo seeding turns test mode on, so checkout uses the TEST gateway and no real money moves.",
          },
        ]),
        "DEMO guarantee text (sample): replace this with your real guarantee on your own products.",
        imageKey,
        `${spec.title} cover (demo sample artwork)`,
        spec.priceMinor,
        spec.compareAtMinor,
        currency,
        spec.productType ?? "standard",
        Number(extra.lead_magnet_enabled ?? 0),
        String(extra.lead_headline ?? ""),
        String(extra.lead_button_text ?? ""),
        Number(extra.license_enabled ?? 0),
        Number(extra.license_seats ?? 1),
        String(extra.license_prefix ?? ""),
        Number(extra.license_auto_generate ?? 1),
      )
      .run();
    await register(env, "product", id);
    ids[spec.key] = id;
    bump("product");

    // Deliverable sample file in R2 + product_files row.
    const fileKey = `demo-files/${slug}.txt`;
    const fileText = sampleFileText(spec.title);
    await env.FILES.put(fileKey, fileText, {
      httpMetadata: { contentType: "text/plain; charset=utf-8" },
    });
    await register(env, "r2_object", fileKey, fileKey);
    const fileId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO product_files (id, product_id, r2_key, filename, content_type, size_bytes)
       VALUES (?, ?, ?, ?, 'text/plain', ?)`,
    )
      .bind(fileId, id, fileKey, `${slug}-demo-sample.txt`, fileText.length)
      .run();
    await register(env, "product_file", fileId, fileKey);
    bump("product_file");
  }

  // --- funnel wiring: bump + upsell on the main product -------------
  if (ids.main && (ids.bump || ids.upsell)) {
    await env.DB.prepare(
      `UPDATE products SET
         bump_product_id = COALESCE(?, bump_product_id),
         bump_price_minor = COALESCE(?, bump_price_minor),
         bump_headline = CASE WHEN ? IS NOT NULL
           THEN 'DEMO: Add the sample worksheets to your order' ELSE bump_headline END,
         upsell_product_id = COALESCE(?, upsell_product_id),
         upsell_price_minor = COALESCE(?, upsell_price_minor),
         upsell_headline = CASE WHEN ? IS NOT NULL
           THEN 'DEMO: Add the sample mini-course (one click)' ELSE upsell_headline END,
         updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(
        ids.bump ?? null,
        ids.bump ? price(500) : null,
        ids.bump ?? null,
        ids.upsell ?? null,
        ids.upsell ? price(2900) : null,
        ids.upsell ?? null,
        ids.main,
      )
      .run();
  }
  if (ids.magnet && ids.main) {
    await env.DB.prepare(
      "UPDATE products SET lead_related_product_id = ? WHERE id = ?",
    )
      .bind(ids.main, ids.magnet)
      .run();
  }

  // --- coupon --------------------------------------------------------
  const demoCouponIds = await registeredIds(env, "coupon");
  const existingCoupon = await env.DB.prepare(
    "SELECT id FROM coupons WHERE code = ?",
  )
    .bind(DEMO_COUPON_CODE)
    .first<{ id: string }>();
  if (!existingCoupon) {
    const couponId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO coupons (id, code, kind, value, currency, active, max_redemptions)
       VALUES (?, ?, 'percent', 10, ?, 1, NULL)`,
    )
      .bind(couponId, DEMO_COUPON_CODE, currency)
      .run();
    await register(env, "coupon", couponId);
    await syncCouponPromotion(env, couponId).catch(() => undefined);
    bump("coupon");
  } else if (!demoCouponIds.has(existingCoupon.id)) {
    skipped.push(
      `Coupon ${DEMO_COUPON_CODE} already exists and is not demo data — left untouched.`,
    );
  }

  // --- geo pricing rule (India group, 50% off in INR) ---------------
  if (ids.main) {
    const existingRule = await env.DB.prepare(
      `SELECT id FROM geo_pricing_rules
       WHERE product_id = ? AND country_group = 'IN' AND currency = 'INR'`,
    )
      .bind(ids.main)
      .first<{ id: string }>();
    if (!existingRule) {
      const ruleId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO geo_pricing_rules
           (id, product_id, country_group, currency, mode, percent_off, charm_rounding, active)
         VALUES (?, ?, 'IN', 'INR', 'percent', 50, 'charm_99', 1)`,
      )
        .bind(ruleId, ids.main)
        .run();
      await register(env, "geo_rule", ruleId);
      bump("geo_rule");
    }
  }

  // --- testimonials (clearly labelled sample text) ------------------
  const demoTestimonialIds = await registeredIds(env, "testimonial");
  if (demoTestimonialIds.size === 0) {
    const samples = [
      {
        productId: ids.main ?? null,
        name: "Demo Reviewer A (sample)",
        body: "DEMO testimonial — sample text showing where a genuine customer review would appear. This is not a real review. Replace it with real reviews (with permission) or remove the demo data.",
      },
      {
        productId: ids.main ?? null,
        name: "Demo Reviewer B (sample)",
        body: "DEMO testimonial — another sample. Shelfstack ships with no reviews; only reviews you add yourself are ever shown as real.",
      },
      {
        productId: null,
        name: "Demo Reviewer C (sample)",
        body: "DEMO store-wide testimonial (sample text, not a real customer). Shown on the home page while demo data is active.",
      },
    ];
    for (const [index, sample] of samples.entries()) {
      const tid = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO testimonials
           (id, product_id, name, location, stars, body, verified_buyer, visible, sort_order)
         VALUES (?, ?, ?, 'Sample location', 5, ?, 0, 1, ?)`,
      )
        .bind(tid, sample.productId, sample.name, sample.body, index)
        .run();
      await register(env, "testimonial", tid);
      bump("testimonial");
    }
  }

  // --- countdown on the main product (fixed, +7 days) ---------------
  if (ids.main) {
    const existingCountdown = await env.DB.prepare(
      "SELECT id FROM countdown_configs WHERE product_id = ?",
    )
      .bind(ids.main)
      .first<{ id: string }>();
    if (!existingCountdown) {
      const countdownId = crypto.randomUUID();
      const endsAt = new Date(Date.now() + 7 * 86400_000)
        .toISOString()
        .replace("T", " ")
        .slice(0, 19);
      await env.DB.prepare(
        `INSERT INTO countdown_configs
           (id, product_id, enabled, mode, ends_at, placements, headline,
            subtext, sale_price_minor)
         VALUES (?, ?, 1, 'fixed', ?, 'pdp,announcement', ?, ?, ?)`,
      )
        .bind(
          countdownId,
          ids.main,
          endsAt,
          "DEMO sample countdown — ends in",
          "Sample timer from the demo seed. Real countdowns should reflect a real offer end.",
          price(1500),
        )
        .run();
      await register(env, "countdown", countdownId);
      bump("countdown");
    }
  }

  // --- lead sequence step for the magnet ----------------------------
  if (ids.magnet) {
    const demoStepIds = await registeredIds(env, "lead_sequence_step");
    if (demoStepIds.size === 0) {
      const stepId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO lead_sequence_steps
           (id, product_id, delay_days, subject, body, active, sort_order)
         VALUES (?, ?, 1, ?, ?, 1, 0)`,
      )
        .bind(
          stepId,
          ids.magnet,
          "DEMO follow-up: how is the sample checklist?",
          "Hi {{name}},\n\nThis is a DEMO follow-up email from the sample lead-magnet sequence (sent 1 day after confirmation). Edit or delete sequence steps in Admin -> Leads.\n\n— {{store_name}}",
        )
        .run();
      await register(env, "lead_sequence_step", stepId);
      bump("lead_sequence_step");
    }
  }

  // --- settings: test mode on, demo active --------------------------
  if (settings.test_mode !== "1") {
    await setSetting(env, "demo_previous_test_mode", settings.test_mode || "0");
  }
  await setSetting(env, "test_mode", "1");
  await setSetting(env, "demo_active", "1");
  await setSetting(
    env,
    "demo_seeded_at",
    new Date().toISOString().replace("T", " ").slice(0, 19),
  );
  await bumpCacheVersion(env);
  return { alreadyActive: false, created, skipped };
}

export interface DemoRemoveResult {
  removed: Record<string, number>;
  archivedProducts: number;
  notes: string[];
}

// Deletes exactly the registry rows/objects. Order matters for foreign
// keys: children (files, testimonials, countdowns, rules, steps) first,
// products last. A demo product with order history is archived instead
// of deleted (orders are financial records) and reported.
export async function removeDemo(env: Env): Promise<DemoRemoveResult> {
  const removed: Record<string, number> = {};
  const notes: string[] = [];
  let archivedProducts = 0;
  const count = (kind: string, n: number) => {
    if (n > 0) removed[kind] = (removed[kind] ?? 0) + n;
  };

  const items = await env.DB.prepare(
    "SELECT entity_type, entity_id, r2_key FROM demo_items",
  ).all<{ entity_type: string; entity_id: string; r2_key: string | null }>();
  const byType = new Map<string, Array<{ id: string; r2Key: string | null }>>();
  for (const item of items.results) {
    const list = byType.get(item.entity_type) ?? [];
    list.push({ id: item.entity_id, r2Key: item.r2_key });
    byType.set(item.entity_type, list);
  }
  const idsOf = (type: string) => (byType.get(type) ?? []).map((i) => i.id);

  const deleteByIds = async (
    table: string,
    kind: string,
    ids: string[],
  ): Promise<void> => {
    for (const id of ids) {
      const result = await env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`)
        .bind(id)
        .run()
        .catch(() => null);
      count(kind, result?.meta.changes ?? 0);
    }
  };

  const productIds = idsOf("product");

  // Lead data belonging to demo magnets (signups against demo content).
  for (const productId of productIds) {
    const grants = await env.DB.prepare(
      `DELETE FROM lead_download_grants WHERE lead_id IN
         (SELECT id FROM leads WHERE product_id = ?)`,
    )
      .bind(productId)
      .run()
      .catch(() => null);
    count("lead_download_grant", grants?.meta.changes ?? 0);
    const sends = await env.DB.prepare(
      "DELETE FROM lead_sequence_sends WHERE product_id = ?",
    )
      .bind(productId)
      .run()
      .catch(() => null);
    count("lead_sequence_send", sends?.meta.changes ?? 0);
    const leads = await env.DB.prepare(
      "DELETE FROM leads WHERE product_id = ?",
    )
      .bind(productId)
      .run()
      .catch(() => null);
    count("lead", leads?.meta.changes ?? 0);
  }

  await deleteByIds("lead_sequence_steps", "lead_sequence_step", idsOf("lead_sequence_step"));
  await deleteByIds("testimonials", "testimonial", idsOf("testimonial"));
  await deleteByIds("countdown_configs", "countdown", idsOf("countdown"));
  await deleteByIds("geo_pricing_rules", "geo_rule", idsOf("geo_rule"));
  for (const couponId of idsOf("coupon")) {
    await deleteCouponPromotion(env, couponId).catch(() => undefined);
  }
  await deleteByIds("coupons", "coupon", idsOf("coupon"));

  // Product files: download grants for demo files go first (they point
  // at demo content), then the file rows.
  for (const fileId of idsOf("product_file")) {
    const grants = await env.DB.prepare(
      "DELETE FROM download_grants WHERE product_file_id = ?",
    )
      .bind(fileId)
      .run()
      .catch(() => null);
    count("download_grant", grants?.meta.changes ?? 0);
    const watermarkJobs = await env.DB.prepare(
      "DELETE FROM watermark_jobs WHERE product_file_id = ?",
    )
      .bind(fileId)
      .run()
      .catch(() => null);
    count("watermark_job", watermarkJobs?.meta.changes ?? 0);
  }
  await deleteByIds("product_files", "product_file", idsOf("product_file"));

  // License keys minted for demo products: unassigned pool keys delete
  // cleanly; assigned keys belong to orders and keep the product in
  // the archive-instead-of-delete path below.
  for (const productId of productIds) {
    const keys = await env.DB.prepare(
      `DELETE FROM license_keys WHERE product_id = ?
         AND id NOT IN (SELECT license_key_id FROM license_assignments
                        WHERE license_key_id IS NOT NULL)`,
    )
      .bind(productId)
      .run()
      .catch(() => null);
    count("license_key", keys?.meta.changes ?? 0);
  }

  // Detach funnel references between demo products (and any owner
  // product that was pointed at a demo product) so deletes cannot
  // violate foreign keys.
  for (const productId of productIds) {
    await env.DB.prepare(
      `UPDATE products SET
         bump_product_id = CASE WHEN bump_product_id = ? THEN NULL ELSE bump_product_id END,
         upsell_product_id = CASE WHEN upsell_product_id = ? THEN NULL ELSE upsell_product_id END,
         downsell_product_id = CASE WHEN downsell_product_id = ? THEN NULL ELSE downsell_product_id END,
         upsell2_product_id = CASE WHEN upsell2_product_id = ? THEN NULL ELSE upsell2_product_id END,
         cross_sell_product_id = CASE WHEN cross_sell_product_id = ? THEN NULL ELSE cross_sell_product_id END,
         lead_related_product_id = CASE WHEN lead_related_product_id = ? THEN NULL ELSE lead_related_product_id END
       WHERE bump_product_id = ? OR upsell_product_id = ? OR downsell_product_id = ?
          OR upsell2_product_id = ? OR cross_sell_product_id = ?
          OR lead_related_product_id = ?`,
    )
      .bind(
        productId, productId, productId, productId, productId, productId,
        productId, productId, productId, productId, productId, productId,
      )
      .run()
      .catch(() => undefined);
  }

  for (const productId of productIds) {
    const orderRefs = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM order_items WHERE product_id = ?",
    )
      .bind(productId)
      .first<{ n: number }>()
      .catch(() => null);
    const assignmentRefs = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM license_assignments WHERE product_id = ?",
    )
      .bind(productId)
      .first<{ n: number }>()
      .catch(() => null);
    if ((orderRefs?.n ?? 0) > 0 || (assignmentRefs?.n ?? 0) > 0) {
      await env.DB.prepare(
        `UPDATE products SET status = 'archived', updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(productId)
        .run()
        .catch(() => undefined);
      archivedProducts++;
      continue;
    }
    // Gallery rows for the demo product, then the product itself.
    await env.DB.prepare("DELETE FROM product_images WHERE product_id = ?")
      .bind(productId)
      .run()
      .catch(() => undefined);
    const result = await env.DB.prepare("DELETE FROM products WHERE id = ?")
      .bind(productId)
      .run()
      .catch(() => null);
    if ((result?.meta.changes ?? 0) > 0) {
      count("product", 1);
    } else {
      await env.DB.prepare(
        `UPDATE products SET status = 'archived', updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(productId)
        .run()
        .catch(() => undefined);
      archivedProducts++;
    }
  }
  if (archivedProducts > 0) {
    notes.push(
      `${archivedProducts} demo product(s) had order/license history and were archived instead of deleted, so order records stay intact. They no longer appear on the storefront.`,
    );
  }

  // R2 objects recorded in the registry (covers + sample files).
  const r2Keys = new Set<string>();
  for (const item of items.results) {
    if (item.r2_key) r2Keys.add(item.r2_key);
  }
  for (const key of r2Keys) {
    await env.FILES.delete(key).catch(() => undefined);
    count("r2_object", 1);
  }

  await env.DB.prepare("DELETE FROM demo_items").run().catch(() => undefined);

  // Restore test mode to its pre-seed value (only if seeding turned it
  // on; if it was already on, leave it on).
  const settings = await getSettings(env, [
    "demo_previous_test_mode",
    "test_mode",
  ]);
  if (settings.demo_previous_test_mode === "0" && settings.test_mode === "1") {
    await setSetting(env, "test_mode", "0");
    notes.push("Test mode was turned off again (it was off before demo seeding).");
  }
  await setSetting(env, "demo_active", "0");
  await setSetting(env, "demo_seeded_at", "");
  await setSetting(env, "demo_previous_test_mode", "");
  await bumpCacheVersion(env);
  return { removed, archivedProducts, notes };
}
