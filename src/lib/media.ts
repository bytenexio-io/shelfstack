// Milestone E: product image gallery + responsive variants.
//
// Upload pipeline: the admin browser compresses/resizes before
// upload (canvas, max 1600px, WebP where supported) and generates
// 400/800/1200w variants, uploaded together with a JSON manifest;
// the server stores every variant in R2 and records the keys in
// product_images.variants_json. Without JS the original file uploads
// as-is (single image, no variants) — everything still works.
//
// Rendering: srcset/sizes from stored variants, width/height for
// CLS, lazy below the fold, fetchpriority on the hero. Optional
// Cloudflare Image Resizing (/cdn-cgi/image/…) can replace the R2
// variants when the owner enables it (needs Image Resizing on their
// Cloudflare zone); a client-side error fallback swaps back to the
// plain R2 URL if resizing is not actually available.

import { Env, esc, getSettings } from "./core";

export interface ProductImage {
  id: string;
  product_id: string;
  r2_key: string;
  alt: string;
  width: number;
  height: number;
  variants: Record<string, string>; // width -> r2 key
  sort_order: number;
  legacy?: boolean;
}

interface ProductImageRow {
  id: string;
  product_id: string;
  r2_key: string;
  alt: string;
  width: number;
  height: number;
  variants_json: string;
  sort_order: number;
}

function rowToImage(row: ProductImageRow): ProductImage {
  let variants: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.variants_json || "{}") as unknown;
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string" && /^\d+$/.test(k)) variants[k] = v;
      }
    }
  } catch {
    variants = {};
  }
  return { ...row, variants };
}

// Gallery images for a product. Products created before Milestone E
// have only products.image_key/image_alt: synthesised as a one-image
// gallery so old single-image products keep working unchanged.
export async function listProductImages(
  env: Env,
  product: { id: string; image_key: string | null; image_alt: string },
): Promise<ProductImage[]> {
  const rows = await env.DB.prepare(
    `SELECT * FROM product_images WHERE product_id = ?
     ORDER BY sort_order, created_at, rowid`,
  )
    .bind(product.id)
    .all<ProductImageRow>()
    .catch(() => ({ results: [] as ProductImageRow[] }));
  if (rows.results.length) return rows.results.map(rowToImage);
  if (product.image_key) {
    return [
      {
        id: `legacy:${product.id}`,
        product_id: product.id,
        r2_key: product.image_key,
        alt: product.image_alt || "",
        width: 0,
        height: 0,
        variants: {},
        sort_order: 0,
        legacy: true,
      },
    ];
  }
  return [];
}

// First gallery image per product, for home cards / OG tags. One
// bounded query for the whole catalogue.
export async function firstImagesForProducts(
  env: Env,
  products: Array<{ id: string; image_key: string | null; image_alt: string }>,
): Promise<Map<string, ProductImage>> {
  const out = new Map<string, ProductImage>();
  if (!products.length) return out;
  const ids = products.map((p) => p.id);
  const placeholders = ids.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT * FROM product_images WHERE product_id IN (${placeholders})
     ORDER BY product_id, sort_order, created_at, rowid`,
  )
    .bind(...ids)
    .all<ProductImageRow>()
    .catch(() => ({ results: [] as ProductImageRow[] }));
  for (const row of rows.results) {
    if (!out.has(row.product_id)) out.set(row.product_id, rowToImage(row));
  }
  for (const p of products) {
    if (!out.has(p.id) && p.image_key) {
      out.set(p.id, {
        id: `legacy:${p.id}`,
        product_id: p.id,
        r2_key: p.image_key,
        alt: p.image_alt || "",
        width: 0,
        height: 0,
        variants: {},
        sort_order: 0,
        legacy: true,
      });
    }
  }
  return out;
}

export async function cfImageResizingEnabled(env: Env): Promise<boolean> {
  const s = await getSettings(env, ["cf_image_resizing_enabled"]);
  return s.cf_image_resizing_enabled === "1";
}

export function mediaUrl(key: string): string {
  return `/media/${key}`;
}

// Cloudflare Image Resizing URL for a same-zone source path.
export function cfResizedUrl(key: string, width: number): string {
  return `/cdn-cgi/image/width=${width},format=auto,quality=82/media/${key}`;
}

const VARIANT_WIDTHS = [400, 800, 1200];

// srcset for an image: CF resizing URLs when enabled, else the
// stored R2 variants. Empty string when neither exists (legacy
// single image) — the plain src still renders.
export function imageSrcset(image: ProductImage, cfResizing: boolean): string {
  if (cfResizing) {
    return VARIANT_WIDTHS.map((w) => `${cfResizedUrl(image.r2_key, w)} ${w}w`).join(", ");
  }
  const entries = Object.entries(image.variants)
    .map(([w, key]) => ({ w: Number(w), key }))
    .filter((e) => e.w > 0)
    .sort((a, b) => a.w - b.w);
  if (!entries.length) return "";
  const parts = entries.map((e) => `${mediaUrl(e.key)} ${e.w}w`);
  // The stored main image is the largest; include it when it is
  // wider than every variant so big screens get the full file.
  if (image.width > entries[entries.length - 1].w) {
    parts.push(`${mediaUrl(image.r2_key)} ${image.width}w`);
  }
  return parts.join(", ");
}

// Best URL for social/OG cards: the 1200w variant when present.
export function ogImageKey(image: ProductImage | undefined): string | null {
  if (!image) return null;
  return image.variants["1200"] ?? image.r2_key;
}

export function productImageHtml(
  image: ProductImage,
  opts: {
    title: string;
    cfResizing: boolean;
    sizes: string;
    eager?: boolean;
    style?: string;
  },
): string {
  const srcset = imageSrcset(image, opts.cfResizing);
  const width = image.width > 0 ? image.width : 1200;
  const height = image.height > 0 ? image.height : 900;
  const src = opts.cfResizing ? cfResizedUrl(image.r2_key, 1200) : mediaUrl(image.r2_key);
  return `<img src="${esc(src)}"${srcset ? ` srcset="${esc(srcset)}" sizes="${esc(opts.sizes)}"` : ""} alt="${esc(image.alt || opts.title)}" width="${width}" height="${height}" ${opts.eager ? `fetchpriority="high"` : `loading="lazy"`}${opts.cfResizing ? ` data-ss-fallback="${esc(mediaUrl(image.r2_key))}"` : ""} style="${esc(opts.style ?? "width:100%;height:auto;border-radius:16px")}">`;
}

// PDP gallery: main image + thumbnail buttons. Keyboard accessible
// (buttons, arrow keys move between thumbs); without JS the thumbs
// are inert but every image is also listed in a <noscript> block.
export function galleryHtml(
  images: ProductImage[],
  opts: { title: string; cfResizing: boolean },
): string {
  if (!images.length) {
    return `<div class="card" style="aspect-ratio:4/3;display:flex;flex-direction:column;gap:14px;align-items:center;justify-content:center;background:linear-gradient(150deg,var(--ss-warn-bg,#FBF0DC),var(--ss-surface,#FFFDF8));color:var(--ss-accent,#92400E)" aria-hidden="true"><svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.7A1.7 1.7 0 0 0 5 19.7z"/><path d="M5 18V4.5M19 18v3H6.5A1.5 1.5 0 0 1 5 19.5"/></svg><span style="font-family:Georgia,serif;font-size:19px;color:var(--ss-text,#1C1917);padding:0 24px;text-align:center">${esc(opts.title)}</span></div>`;
  }
  const main = images[0];
  const mainHtml = productImageHtml(main, {
    title: opts.title,
    cfResizing: opts.cfResizing,
    sizes: "(max-width: 760px) 100vw, 520px",
    eager: true,
  });
  if (images.length === 1) return `<div class="ss-gallery-main">${mainHtml}</div>`;
  const thumbs = images
    .map((img, i) => {
      const thumbKey = img.variants["400"] ?? img.r2_key;
      const thumbSrc = opts.cfResizing ? cfResizedUrl(img.r2_key, 400) : mediaUrl(thumbKey);
      const srcset = imageSrcset(img, opts.cfResizing);
      return `<button type="button" data-ss-thumb aria-current="${i === 0 ? "true" : "false"}" aria-label="View image ${i + 1} of ${images.length}${img.alt ? `: ${esc(img.alt)}` : ""}" data-src="${esc(opts.cfResizing ? cfResizedUrl(img.r2_key, 1200) : mediaUrl(img.r2_key))}" data-srcset="${esc(srcset)}" data-alt="${esc(img.alt || opts.title)}" data-width="${img.width > 0 ? img.width : 1200}" data-height="${img.height > 0 ? img.height : 900}"><img src="${esc(thumbSrc)}" alt="" width="152" height="114" loading="lazy"${opts.cfResizing ? ` data-ss-fallback="${esc(mediaUrl(img.r2_key))}"` : ""}></button>`;
    })
    .join("");
  const noscript = `<noscript>${images
    .slice(1)
    .map((img) =>
      productImageHtml(img, {
        title: opts.title,
        cfResizing: opts.cfResizing,
        sizes: "(max-width: 760px) 100vw, 520px",
      }),
    )
    .join("")}</noscript>`;
  return `<div class="ss-gallery" data-ss-gallery>
    <div class="ss-gallery-main">${mainHtml}</div>
    <div class="ss-gallery-thumbs" role="group" aria-label="Product images">${thumbs}</div>
    ${noscript}
  </div>
<script>
(function(){
  document.querySelectorAll('[data-ss-gallery]').forEach(function(gallery){
    var main = gallery.querySelector('.ss-gallery-main img');
    var thumbs = Array.prototype.slice.call(gallery.querySelectorAll('[data-ss-thumb]'));
    if (!main || !thumbs.length) return;
    function show(i){
      var t = thumbs[i]; if (!t) return;
      main.src = t.getAttribute('data-src');
      var srcset = t.getAttribute('data-srcset');
      if (srcset) main.setAttribute('srcset', srcset); else main.removeAttribute('srcset');
      main.alt = t.getAttribute('data-alt') || '';
      main.width = Number(t.getAttribute('data-width')) || 1200;
      main.height = Number(t.getAttribute('data-height')) || 900;
      thumbs.forEach(function(x, j){ x.setAttribute('aria-current', j === i ? 'true' : 'false'); });
    }
    thumbs.forEach(function(t, i){
      t.addEventListener('click', function(){ show(i); });
      t.addEventListener('keydown', function(e){
        if (e.key === 'ArrowRight') { e.preventDefault(); var n = thumbs[(i + 1) % thumbs.length]; n.focus(); show((i + 1) % thumbs.length); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); var p = (i - 1 + thumbs.length) % thumbs.length; thumbs[p].focus(); show(p); }
      });
    });
  });
})();
</script>`;
}

// Fallback for CF Image Resizing: if a /cdn-cgi/image/ URL errors
// (resizing not enabled on the zone), swap to the plain R2 URL.
export const IMAGE_FALLBACK_SCRIPT = `<script>
(function(){
  document.addEventListener('error', function(e){
    var img = e.target;
    if (img && img.tagName === 'IMG' && img.getAttribute('data-ss-fallback')) {
      img.removeAttribute('srcset');
      img.src = img.getAttribute('data-ss-fallback');
      img.removeAttribute('data-ss-fallback');
    }
  }, true);
})();
</script>`;

// ---------- upload handling (server side) ----------

export const IMAGE_CONTENT_TYPES = new Set([
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif",
]);
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface UploadManifestEntry {
  // Filename of the main (largest) uploaded file for this image.
  main: string;
  width: number;
  height: number;
  alt?: string;
  variants: Array<{ width: number; filename: string }>;
}

export function parseUploadManifest(raw: string | null): UploadManifestEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === "object")
      .map((e) => ({
        main: String(e.main ?? ""),
        width: Math.max(0, Math.round(Number(e.width) || 0)),
        height: Math.max(0, Math.round(Number(e.height) || 0)),
        alt: typeof e.alt === "string" ? e.alt.slice(0, 300) : undefined,
        variants: Array.isArray(e.variants)
          ? e.variants
              .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object")
              .map((v) => ({
                width: Math.round(Number(v.width) || 0),
                filename: String(v.filename ?? ""),
              }))
              .filter((v) => VARIANT_WIDTHS.includes(v.width) && v.filename)
          : [],
      }))
      .filter((e) => e.main);
  } catch {
    return [];
  }
}

function safeFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "image";
}

// Store uploaded product images (with any client-generated variants)
// and create gallery rows. `files` is every file from the form's
// image inputs; the manifest (when JS ran) says which files are
// variants of which main image. Files not in the manifest are
// treated as standalone images (no-JS path). Returns the new rows'
// ids. Invalid files (non-image type, oversize) are skipped.
export async function saveProductImages(
  env: Env,
  productId: string,
  files: File[],
  manifest: UploadManifestEntry[],
  defaultAlt: string,
): Promise<string[]> {
  const usable = files.filter(
    (f) => f && f.size > 0 && f.size <= MAX_IMAGE_BYTES && IMAGE_CONTENT_TYPES.has(f.type),
  );
  if (!usable.length) return [];
  const byName = new Map<string, File>();
  for (const f of usable) if (!byName.has(f.name)) byName.set(f.name, f);
  const consumed = new Set<string>();
  const created: string[] = [];

  const maxSort = await env.DB.prepare(
    "SELECT COALESCE(MAX(sort_order), -1) AS m FROM product_images WHERE product_id = ?",
  )
    .bind(productId)
    .first<{ m: number }>()
    .catch(() => null);
  let sort = (maxSort?.m ?? -1) + 1;

  async function storeOne(
    main: File,
    meta: { width: number; height: number; alt?: string; variants: Array<{ width: number; file: File }> },
  ): Promise<void> {
    const imageId = crypto.randomUUID();
    const mainKey = `images/${productId}/${imageId}-${safeFilename(main.name)}`;
    await env.FILES.put(mainKey, await main.arrayBuffer(), {
      httpMetadata: { contentType: main.type },
    });
    const variantKeys: Record<string, string> = {};
    for (const v of meta.variants) {
      const key = `images/${productId}/${imageId}-${v.width}w-${safeFilename(v.file.name)}`;
      await env.FILES.put(key, await v.file.arrayBuffer(), {
        httpMetadata: { contentType: v.file.type },
      });
      variantKeys[String(v.width)] = key;
    }
    await env.DB.prepare(
      `INSERT INTO product_images (id, product_id, r2_key, alt, width, height, variants_json, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        imageId,
        productId,
        mainKey,
        (meta.alt ?? defaultAlt ?? "").slice(0, 300),
        meta.width,
        meta.height,
        JSON.stringify(variantKeys),
        sort++,
      )
      .run();
    // Keep the legacy cover columns pointing at the first gallery
    // image so older code paths (and downgrades) still show a cover.
    await env.DB.prepare(
      `UPDATE products SET image_key = ?, image_alt = CASE WHEN image_alt = '' THEN ? ELSE image_alt END
       WHERE id = ? AND (image_key IS NULL OR image_key = '')`,
    )
      .bind(mainKey, (meta.alt ?? defaultAlt ?? "").slice(0, 300), productId)
      .run()
      .catch(() => undefined);
    created.push(imageId);
  }

  for (const entry of manifest) {
    const main = byName.get(entry.main);
    if (!main || consumed.has(entry.main)) continue;
    consumed.add(entry.main);
    const variants: Array<{ width: number; file: File }> = [];
    for (const v of entry.variants) {
      const file = byName.get(v.filename);
      if (file && !consumed.has(v.filename)) {
        consumed.add(v.filename);
        variants.push({ width: v.width, file });
      }
    }
    await storeOne(main, { width: entry.width, height: entry.height, alt: entry.alt, variants });
  }
  for (const file of usable) {
    if (consumed.has(file.name)) continue;
    consumed.add(file.name);
    await storeOne(file, { width: 0, height: 0, variants: [] });
  }
  return created;
}

// Client-side optimizer: intercepts image file inputs marked
// data-ss-image-optimize, compresses/resizes with canvas (max
// 1600px, WebP where supported, JPEG fallback, original on any
// failure) and, for inputs marked data-ss-variants, generates the
// 400/800/1200w variants + manifest hidden field. Progressive
// enhancement only — the form works without it.
export const IMAGE_OPTIMIZER_SCRIPT = `<script>
(function(){
  var inputs = document.querySelectorAll('input[type="file"][data-ss-image-optimize]');
  if (!inputs.length || !window.DataTransfer || !document.createElement('canvas').toBlob) return;
  var MAX_DIM = 1600;
  var VARIANT_WIDTHS = [400, 800, 1200];
  function supportsWebp(){
    try {
      var c = document.createElement('canvas');
      return c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
    } catch (e) { return false; }
  }
  var webp = supportsWebp();
  function encode(canvas, quality){
    return new Promise(function(resolve){
      var type = webp ? 'image/webp' : 'image/jpeg';
      canvas.toBlob(function(blob){
        if (blob && blob.type === type) resolve({ blob: blob, type: type });
        else canvas.toBlob(function(jpeg){
          resolve(jpeg ? { blob: jpeg, type: 'image/jpeg' } : null);
        }, 'image/jpeg', quality);
      }, type, quality);
    });
  }
  function scaled(bitmap, targetWidth){
    var scale = Math.min(1, targetWidth / bitmap.width);
    var w = Math.max(1, Math.round(bitmap.width * scale));
    var h = Math.max(1, Math.round(bitmap.height * scale));
    var canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    return { canvas: canvas, width: w, height: h };
  }
  function extFor(type){ return type === 'image/webp' ? '.webp' : '.jpg'; }
  async function processFile(file, withVariants){
    if (!/^image\\/(png|jpeg|webp|avif)$/.test(file.type) || !window.createImageBitmap) {
      return { files: [file], manifest: null };
    }
    try {
      var bitmap = await createImageBitmap(file);
      var origWidth = bitmap.width;
      var base = file.name.replace(/\\.[^.]+$/, '');
      var main = scaled(bitmap, Math.min(MAX_DIM, bitmap.width));
      var mainEnc = await encode(main.canvas, 0.85);
      if (!mainEnc) return { files: [file], manifest: null };
      var mainName = base + extFor(mainEnc.type);
      var files = [new File([mainEnc.blob], mainName, { type: mainEnc.type })];
      var manifest = { main: mainName, width: main.width, height: main.height, variants: [] };
      if (withVariants) {
        for (var i = 0; i < VARIANT_WIDTHS.length; i++) {
          var vw = VARIANT_WIDTHS[i];
          if (vw >= main.width) continue;
          var v = scaled(bitmap, vw);
          var vEnc = await encode(v.canvas, 0.82);
          if (!vEnc) continue;
          var vName = base + '-' + vw + 'w' + extFor(vEnc.type);
          files.push(new File([vEnc.blob], vName, { type: vEnc.type }));
          manifest.variants.push({ width: vw, filename: vName });
        }
      }
      if (bitmap.close) bitmap.close();
      // Never make it worse: tiny originals stay original.
      if (files.length === 1 && files[0].size >= file.size && main.width === origWidth) {
        return { files: [file], manifest: null };
      }
      return { files: files, manifest: manifest };
    } catch (e) {
      return { files: [file], manifest: null };
    }
  }
  inputs.forEach(function(input){
    var note = document.createElement('p');
    note.className = 'muted';
    note.setAttribute('data-ss-image-note', '');
    input.parentNode.insertBefore(note, input.nextSibling);
    input.addEventListener('change', async function(){
      var chosen = Array.prototype.slice.call(input.files || []);
      if (!chosen.length) { note.textContent = ''; return; }
      note.textContent = 'Optimising image(s)…';
      var withVariants = input.hasAttribute('data-ss-variants');
      var dt = new DataTransfer();
      var manifests = [];
      var before = 0, after = 0;
      for (var i = 0; i < chosen.length; i++) {
        before += chosen[i].size;
        var result = await processFile(chosen[i], withVariants);
        result.files.forEach(function(f){ dt.items.add(f); after += f.size; });
        if (result.manifest) manifests.push(result.manifest);
      }
      input.files = dt.files;
      var form = input.form;
      if (form && withVariants) {
        var field = form.querySelector('input[name="image_manifest"]');
        if (!field) {
          field = document.createElement('input');
          field.type = 'hidden'; field.name = 'image_manifest';
          form.appendChild(field);
        }
        var existing = [];
        try { existing = JSON.parse(field.value || '[]'); } catch (e) { existing = []; }
        field.value = JSON.stringify(existing.concat(manifests));
      }
      note.textContent = 'Optimised in your browser: ' +
        Math.max(1, Math.round(before / 1024)) + ' KB → ' +
        Math.max(1, Math.round(after / 1024)) + ' KB' +
        (withVariants && manifests.length ? ' (responsive variants included)' : '') + '.';
    });
  });
})();
</script>`;
