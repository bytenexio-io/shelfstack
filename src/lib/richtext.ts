// Milestone E: rich text (WYSIWYG) — server-side HTML sanitisation,
// plain-text back-compat rendering, and the lightweight editor UI.
//
// Storage: product descriptions, policy bodies, custom page bodies
// and the delivery-email template body hold either legacy plain text
// or sanitised HTML in the same column. renderRichText() detects
// which: HTML is sanitised again on the way out (defence in depth —
// a value written straight into the database still cannot inject
// script), plain text renders as paragraphs (with the policy
// markdown-lite: "## " headings and "- " lists) exactly as before.
//
// Sanitiser: strict allowlist. Tags: p br strong b em i u s ul ol li
// a h2 h3 h4 blockquote img figure figcaption hr table thead tbody
// tr th td div. Attributes: a[href,title,target], img[src,alt,width,
// height], td/th[colspan,rowspan], and style="text-align:…" only on
// block tags. Everything else — scripts, event handlers, style/class
// attributes, javascript:/data: URLs — is stripped. Drop-content
// tags (script/style/iframe/…) lose their contents too; other
// disallowed tags are unwrapped so pasted Word/Google-Docs markup
// keeps its text.

import { esc } from "./core";

const ALLOWED_TAGS = new Set([
  "p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li",
  "a", "h2", "h3", "h4", "blockquote", "img", "figure", "figcaption",
  "hr", "table", "thead", "tbody", "tr", "th", "td", "div",
]);
const VOID_TAGS = new Set(["br", "hr", "img"]);
const DROP_CONTENT_TAGS = new Set([
  "script", "style", "iframe", "object", "embed", "form", "button",
  "textarea", "select", "noscript", "template", "svg", "math",
  "title", "head", "link", "meta", "input", "video", "audio",
  "canvas", "frame", "frameset", "applet", "base",
]);
const TEXT_ALIGN_TAGS = new Set(["p", "h2", "h3", "h4", "li", "blockquote", "div", "td", "th"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—",
  ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  laquo: "«", raquo: "»", middot: "·", bull: "•", deg: "°",
  rupee: "₹", pound: "£", euro: "€", cent: "¢", times: "×",
  divide: "÷", plusmn: "±", frac12: "½", check: "✓", star: "★",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const n = parseInt(body.slice(2), 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    if (body.startsWith("#")) {
      const n = parseInt(body.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

// URL allowlist for href/src. Relative paths, fragments and
// http/https/mailto/tel pass; javascript:/data:/vbscript: and
// protocol-relative //host do not. Template placeholders ({{var}})
// pass so email templates can link {{reorder_url}}.
export function safeRichUrl(raw: string, kind: "href" | "src"): string {
  const value = decodeEntities(String(raw ?? ""))
    .replace(/[\u0000-\u0020\u007f]/g, "")
    .trim();
  if (!value) return "";
  if (/^\{\{\w+\}\}$/.test(value)) return value;
  if (/^SSVAR_\w+$/.test(value)) return value; // email template placeholder
  if (value.startsWith("#")) return kind === "href" ? value : "";
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  const scheme = value.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)?.[1]?.toLowerCase();
  if (!scheme) return ""; // bare relative like "page.html" — require /path
  if (scheme === "https" || scheme === "http") return value;
  if (kind === "href" && (scheme === "mailto" || scheme === "tel")) return value;
  return "";
}

interface ParsedTag {
  closing: boolean;
  name: string;
  attrs: Record<string, string>;
  selfClosing: boolean;
}

function parseTag(raw: string): ParsedTag | null {
  const m = raw.match(/^<(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*?)(\/?)>$/);
  if (!m) return null;
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_:\-.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g;
  let am: RegExpExecArray | null;
  while ((am = attrRe.exec(m[3])) !== null) {
    const name = am[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = am[2] ?? am[3] ?? am[4] ?? "";
  }
  return {
    closing: m[1] === "/",
    name: m[2].toLowerCase(),
    attrs,
    selfClosing: m[4] === "/",
  };
}

function renderAttrs(tag: ParsedTag): string {
  const a = tag.attrs;
  const out: string[] = [];
  if (tag.name === "a") {
    const href = safeRichUrl(a.href ?? "", "href");
    if (href) out.push(`href="${esc(href)}"`);
    if (a.title) out.push(`title="${esc(decodeEntities(a.title).slice(0, 200))}"`);
    if (a.target === "_blank") out.push(`target="_blank" rel="noopener noreferrer"`);
  } else if (tag.name === "img") {
    const src = safeRichUrl(a.src ?? "", "src");
    if (src) out.push(`src="${esc(src)}"`);
    out.push(`alt="${esc(decodeEntities(a.alt ?? "").slice(0, 300))}"`);
    for (const dim of ["width", "height"] as const) {
      const n = Math.round(Number(a[dim]));
      if (Number.isFinite(n) && n > 0 && n <= 10000) out.push(`${dim}="${n}"`);
    }
    out.push(`loading="lazy"`);
  } else if (tag.name === "td" || tag.name === "th") {
    for (const span of ["colspan", "rowspan"] as const) {
      const n = Math.round(Number(a[span]));
      if (Number.isFinite(n) && n > 1 && n <= 50) out.push(`${span}="${n}"`);
    }
  }
  if (TEXT_ALIGN_TAGS.has(tag.name) && a.style) {
    const align = a.style.match(/text-align\s*:\s*(left|center|right|justify)\b/i)?.[1];
    if (align) out.push(`style="text-align:${align.toLowerCase()}"`);
  }
  return out.length ? ` ${out.join(" ")}` : "";
}

// Sanitise owner HTML to the allowlist. Also normalises editor
// output: <b>/<i> become <strong>/<em>, empty paragraphs collapse.
export function sanitizeRichHtml(input: string): string {
  const source = String(input ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .slice(0, 200_000);
  const tokens = source.split(/(<\/?[a-zA-Z][^>]*>)/g);
  const out: string[] = [];
  const stack: string[] = [];
  let dropDepth = 0;
  const normalise = (name: string) =>
    name === "b" ? "strong" : name === "i" ? "em" : name;

  for (const token of tokens) {
    if (!token.startsWith("<")) {
      if (dropDepth === 0 && token) out.push(esc(decodeEntities(token)));
      continue;
    }
    const tag = parseTag(token);
    if (!tag) continue;
    const name = normalise(tag.name);
    if (DROP_CONTENT_TAGS.has(tag.name)) {
      if (tag.closing) dropDepth = Math.max(0, dropDepth - 1);
      else if (!VOID_TAGS.has(tag.name) && !tag.selfClosing && tag.name !== "input" && tag.name !== "link" && tag.name !== "meta" && tag.name !== "base" && tag.name !== "embed") {
        dropDepth++;
      }
      continue;
    }
    if (dropDepth > 0) continue;
    if (!ALLOWED_TAGS.has(name)) continue; // unwrap: keep inner text
    if (tag.closing) {
      const idx = stack.lastIndexOf(name);
      if (idx === -1) continue;
      while (stack.length > idx) out.push(`</${stack.pop()}>`);
      continue;
    }
    if (name === "img" && !safeRichUrl(tag.attrs.src ?? "", "src")) continue;
    out.push(`<${name}${renderAttrs({ ...tag, name })}>`);
    if (!VOID_TAGS.has(name) && !tag.selfClosing) stack.push(name);
    else if (!VOID_TAGS.has(name) && tag.selfClosing) out.push(`</${name}>`);
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out
    .join("")
    .replace(/<p>(?:\s|<br>)*<\/p>/gi, "")
    .trim();
}

// Does this stored value look like HTML (vs legacy plain text)?
// Requires an allowlisted block/inline tag so a plain-text "<3" or
// "a < b" never flips a description into HTML mode.
export function isHtmlContent(value: string): boolean {
  return /<\/?(p|br|strong|b|em|i|u|ul|ol|li|a|h2|h3|h4|blockquote|img|figure|hr|table|div)[\s>]/i.test(
    String(value ?? ""),
  );
}

// Plain-text rendering: paragraphs, "## " headings, "- " lists —
// the exact behaviour policy pages and descriptions had pre-E.
export function renderPlainText(body: string): string {
  return String(body ?? "")
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((block) => {
      const text = block.trim();
      if (!text) return "";
      if (text.startsWith("## ")) return `<h2>${esc(text.slice(3).trim())}</h2>`;
      if (text.startsWith("### ")) return `<h3>${esc(text.slice(4).trim())}</h3>`;
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length > 1 && lines.every((l) => l.startsWith("- "))) {
        return `<ul>${lines.map((l) => `<li>${esc(l.slice(2))}</li>`).join("")}</ul>`;
      }
      return `<p>${esc(text).replaceAll("\n", "<br>")}</p>`;
    })
    .join("");
}

// Render stored rich text safely, whichever format it is in.
export function renderRichText(body: string): string {
  const value = String(body ?? "");
  if (!value.trim()) return "";
  return isHtmlContent(value) ? sanitizeRichHtml(value) : renderPlainText(value);
}

// Sanitise on save: HTML input is allowlist-cleaned; plain text is
// stored untouched (back-compat, and the editor converts on edit).
export function cleanRichTextForSave(value: string): string {
  const v = String(value ?? "").replace(/\r\n?/g, "\n").slice(0, 200_000);
  return isHtmlContent(v) ? sanitizeRichHtml(v) : v;
}

// Plain-text excerpt for cards, meta descriptions, JSON-LD.
export function richTextPlain(value: string, max = 0): string {
  const text = decodeEntities(
    String(value ?? "")
      .replace(/<\/(p|div|h2|h3|h4|li|blockquote|tr)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return max > 0 ? text.slice(0, max) : text;
}

// ---------- WYSIWYG editor UI ----------
// Progressive enhancement: the field is a plain textarea holding the
// stored value (works with no JS — owners can paste HTML or plain
// text). With JS, RICH_TEXT_EDITOR_SCRIPT builds a toolbar +
// contenteditable surface above it and keeps the textarea in sync;
// the HTML-source toggle swaps back to the textarea. Paste cleanup
// strips styles/classes/Word junk client-side; the server sanitiser
// is the real gate either way.

export function richTextField(opts: {
  id: string;
  name: string;
  label: string;
  value: string;
  rows?: number;
  hint?: string;
}): string {
  return `<label for="${esc(opts.id)}">${esc(opts.label)}</label>
  <textarea id="${esc(opts.id)}" name="${esc(opts.name)}" rows="${opts.rows ?? 8}" data-ss-editor>${esc(opts.value)}</textarea>
  ${opts.hint ? `<p class="muted">${esc(opts.hint)}</p>` : ""}`;
}

export const RICH_TEXT_EDITOR_CSS = `
.ss-editor{border:1px solid #a8a29e;border-radius:10px;background:var(--ss-surface,#fff)}
.ss-editor-toolbar{display:flex;flex-wrap:wrap;gap:2px;padding:6px;border-bottom:1px solid #e7e5e4}
.ss-editor-toolbar button{border:1px solid transparent;background:transparent;border-radius:8px;padding:6px 10px;font-size:14px;cursor:pointer;color:inherit;min-width:36px}
.ss-editor-toolbar button:hover{border-color:#a8a29e}
.ss-editor-toolbar button[aria-pressed="true"]{background:#f5f5f4;border-color:#a8a29e;font-weight:700}
.ss-editor-surface{padding:12px 14px;min-height:140px;line-height:1.65;outline:none}
.ss-editor-surface:focus-visible{outline:3px solid var(--ss-accent,#92400e);outline-offset:-3px;border-radius:0 0 10px 10px}
.ss-editor-surface img{max-width:100%;height:auto;border-radius:8px}
.ss-editor-surface blockquote{border-left:3px solid #d6d3d1;margin-left:0;padding-left:14px;opacity:.85}
.ss-richtext img{max-width:100%;height:auto;border-radius:12px}
.ss-richtext{line-height:1.65}
.ss-gallery-main img{width:100%;height:auto;border-radius:16px}
.ss-gallery-thumbs{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.ss-gallery-thumbs button{border:2px solid transparent;border-radius:10px;padding:0;background:none;cursor:pointer;width:76px;height:57px;overflow:hidden}
.ss-gallery-thumbs button[aria-current="true"]{border-color:var(--ss-accent,#92400e)}
.ss-gallery-thumbs img{width:100%;height:100%;object-fit:cover;display:block}
`;

export const RICH_TEXT_EDITOR_SCRIPT = `<script>
(function(){
  var textareas = document.querySelectorAll('textarea[data-ss-editor]');
  if (!textareas.length || !document.execCommand) return;
  function plainToHtml(text){
    return text.split(/\\n{2,}/).map(function(block){
      var t = block.trim(); if (!t) return '';
      if (t.indexOf('## ') === 0) return '<h2>' + escapeHtml(t.slice(3).trim()) + '</h2>';
      if (t.indexOf('### ') === 0) return '<h3>' + escapeHtml(t.slice(4).trim()) + '</h3>';
      var lines = t.split('\\n').map(function(l){ return l.trim(); }).filter(Boolean);
      if (lines.length > 1 && lines.every(function(l){ return l.indexOf('- ') === 0; })) {
        return '<ul>' + lines.map(function(l){ return '<li>' + escapeHtml(l.slice(2)) + '</li>'; }).join('') + '</ul>';
      }
      return '<p>' + escapeHtml(t).replace(/\\n/g, '<br>') + '</p>';
    }).join('');
  }
  function escapeHtml(s){
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
  function looksHtml(v){ return /<\\/?(p|br|strong|b|em|i|u|ul|ol|li|a|h2|h3|h4|blockquote|img|figure|hr|table|div)[\\s>]/i.test(v); }
  // Paste cleanup: keep structure, drop styles/classes/Word junk.
  function cleanPasted(html){
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var drop = doc.querySelectorAll('script,style,link,meta,title,iframe,object,embed,form,input,button,textarea,select,svg,math,noscript');
    drop.forEach(function(el){ el.remove(); });
    var walker = document.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
    var comments = []; while (walker.nextNode()) comments.push(walker.currentNode);
    comments.forEach(function(n){ n.remove(); });
    doc.body.querySelectorAll('*').forEach(function(el){
      var keep = {};
      if (el.tagName === 'A' && el.getAttribute('href')) keep.href = el.getAttribute('href');
      if (el.tagName === 'IMG') { keep.src = el.getAttribute('src') || ''; keep.alt = el.getAttribute('alt') || ''; }
      Array.prototype.slice.call(el.attributes).forEach(function(attr){ el.removeAttribute(attr.name); });
      Object.keys(keep).forEach(function(k){ if (keep[k]) el.setAttribute(k, keep[k]); });
    });
    return doc.body.innerHTML;
  }
  textareas.forEach(function(ta){
    var wrap = document.createElement('div');
    wrap.className = 'ss-editor';
    wrap.setAttribute('data-ss-editor-wrap', '');
    var toolbar = document.createElement('div');
    toolbar.className = 'ss-editor-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Formatting');
    var surface = document.createElement('div');
    surface.className = 'ss-editor-surface';
    surface.contentEditable = 'true';
    surface.setAttribute('role', 'textbox');
    surface.setAttribute('aria-multiline', 'true');
    surface.setAttribute('aria-label', ta.id ? ta.id + ' editor' : 'Rich text editor');
    surface.innerHTML = looksHtml(ta.value) ? ta.value : plainToHtml(ta.value);
    var sourceMode = false;
    function sync(){ if (!sourceMode) ta.value = surface.innerHTML; }
    surface.addEventListener('input', sync);
    var form = ta.form;
    if (form) form.addEventListener('submit', sync);
    surface.addEventListener('paste', function(e){
      var html = e.clipboardData && e.clipboardData.getData('text/html');
      if (!html) return; // plain-text paste: browser default is fine
      e.preventDefault();
      document.execCommand('insertHTML', false, cleanPasted(html));
      sync();
    });
    function cmd(command, value){
      surface.focus();
      document.execCommand(command, false, value || null);
      sync();
    }
    var buttons = [
      ['B', 'Bold', function(){ cmd('bold'); }],
      ['I', 'Italic', function(){ cmd('italic'); }],
      ['U', 'Underline', function(){ cmd('underline'); }],
      ['H2', 'Heading 2', function(){ cmd('formatBlock', 'H2'); }],
      ['H3', 'Heading 3', function(){ cmd('formatBlock', 'H3'); }],
      ['P', 'Paragraph', function(){ cmd('formatBlock', 'P'); }],
      ['• List', 'Bulleted list', function(){ cmd('insertUnorderedList'); }],
      ['1. List', 'Numbered list', function(){ cmd('insertOrderedList'); }],
      ['Quote', 'Blockquote', function(){ cmd('formatBlock', 'BLOCKQUOTE'); }],
      ['Link', 'Insert link', function(){
        var url = prompt('Link URL (https://… or /path)');
        if (url) cmd('createLink', url);
      }],
      ['Image', 'Insert image from uploaded media', function(){
        surface.focus();
        var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
        fetch('/admin/api/media', { headers: { 'x-csrf-token': csrf } })
          .then(function(r){ return r.json(); })
          .then(function(data){
            var items = (data && data.images) || [];
            if (!items.length) {
              var url = prompt('No uploaded media yet. Image URL (/media/… or https://…)');
              if (url) cmd('insertImage', url);
              return;
            }
            var list = items.map(function(it, i){ return (i + 1) + '. ' + (it.alt || it.url); }).join('\\n');
            var pick = prompt('Choose an uploaded image by number:\\n' + list);
            var idx = parseInt(pick, 10) - 1;
            if (items[idx]) {
              cmd('insertHTML', '<img src="' + items[idx].url + '" alt="' +
                String(items[idx].alt || '').replace(/"/g, '&quot;') + '" loading="lazy">');
            }
          })
          .catch(function(){
            var url = prompt('Image URL (/media/… or https://…)');
            if (url) cmd('insertImage', url);
          });
      }],
      ['Undo', 'Undo', function(){ cmd('undo'); }],
      ['Redo', 'Redo', function(){ cmd('redo'); }],
      ['HTML', 'Toggle HTML source', function(btn){
        sourceMode = !sourceMode;
        btn.setAttribute('aria-pressed', sourceMode ? 'true' : 'false');
        if (sourceMode) { sync(); ta.style.display = ''; wrap.style.display = 'none'; ta.focus(); }
        else {
          surface.innerHTML = looksHtml(ta.value) ? ta.value : plainToHtml(ta.value);
          ta.style.display = 'none'; wrap.style.display = ''; surface.focus();
        }
      }]
    ];
    buttons.forEach(function(spec){
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = spec[0];
      btn.title = spec[1];
      btn.setAttribute('aria-label', spec[1]);
      if (spec[0] === 'HTML') btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', function(){ spec[2](btn); });
      toolbar.appendChild(btn);
    });
    wrap.appendChild(toolbar);
    wrap.appendChild(surface);
    ta.parentNode.insertBefore(wrap, ta);
    ta.style.display = 'none';
    ta.setAttribute('aria-hidden', 'true');
    ta.tabIndex = -1;
    // Source-mode return path: a small button under the textarea.
    var back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn secondary small';
    back.textContent = 'Back to visual editor';
    back.style.display = 'none';
    back.style.marginTop = '8px';
    ta.parentNode.insertBefore(back, ta.nextSibling);
    var observer = new MutationObserver(function(){
      back.style.display = ta.style.display === 'none' ? 'none' : '';
    });
    observer.observe(ta, { attributes: true, attributeFilter: ['style'] });
    back.addEventListener('click', function(){
      sourceMode = false;
      surface.innerHTML = looksHtml(ta.value) ? ta.value : plainToHtml(ta.value);
      ta.style.display = 'none'; wrap.style.display = '';
      var htmlBtn = toolbar.querySelector('button[aria-pressed]');
      if (htmlBtn) htmlBtn.setAttribute('aria-pressed', 'false');
      surface.focus();
    });
  });
})();
</script>`;
