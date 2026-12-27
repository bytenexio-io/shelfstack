// Minimal PDF stamper: appends an incremental update that draws a
// buyer stamp (light diagonal and/or footer) on every page, without
// touching the original bytes or needing a PDF library. The original
// file stays a byte-for-byte prefix of the stamped copy.
//
// How it works: parse the classic xref table + trailer, walk the page
// tree (inheriting MediaBox/CropBox/Resources), then append new
// objects — a Helvetica font, two transparency (ExtGState) objects, a
// shared "q" content stream, one stamp content stream per page, and a
// rewritten copy of each page dictionary whose /Contents gains the
// stamp stream and whose /Resources gains our font/transparency
// entries (existing entries are preserved verbatim). A new xref
// section + trailer with /Prev pointing at the old xref completes the
// incremental update, which every PDF reader understands.
//
// Supported: unencrypted PDFs with a classic xref table OR an xref
// stream (PDF 1.5+), including page/resource dictionaries compressed
// in FlateDecode object streams (modern pdfTeX/qpdf/Adobe output):
// object streams are inflated only to read dictionaries, and the
// appended incremental update uses a classic xref section whose
// /Prev points at the previous xref (table or stream), which readers
// follow. Linearized files work too (linearization is ignored after
// the update).
// NOT supported (detected, PdfUnsupportedError, caller falls back to
// serving the original): encrypted PDFs, object streams with
// non-Flate filters, corrupt files, and PDFs whose page tree cannot
// be resolved from the objects present.
// Rotated pages are stamped in unrotated page space, so on a
// /Rotate 90 page the footer sits on a side edge. Stamp text is
// WinAnsi (Helvetica): characters outside WinAnsi become "?".

export class PdfUnsupportedError extends Error {
  reason: string;
  constructor(reason: string, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

export interface StampOptions {
  text: string;
  // 0..1 transparency for the diagonal stamp. The footer uses at
  // least 0.4 so it stays legible at small sizes.
  opacity: number;
  position: "diagonal" | "footer" | "both";
  // Diagonal font size in points; the footer size is derived
  // (about a third, clamped to 7..14pt) and both shrink to fit.
  fontSize: number;
  maxPages: number;
}

export interface StampResult {
  bytes: Uint8Array;
  pageCount: number;
}

// ---------- byte <-> latin1 string (PDF syntax is byte-oriented) ----

function bytesToLatin1(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

function latin1ToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

// ---------- tiny PDF dictionary parser (raw values preserved) -------

interface PdfValue {
  kind: "dict" | "array" | "string" | "name" | "ref" | "number" | "other";
  raw: string;
  entries?: Map<string, PdfValue>;
  items?: PdfValue[];
  name?: string;
  num?: number;
  refNum?: number;
  refGen?: number;
}

const DELIMITERS = new Set(["(", ")", "<", ">", "[", "]", "{", "}", "/", "%"]);

function skipWs(s: string, i: number): number {
  while (i < s.length) {
    const ch = s[i];
    if (ch === "%") {
      while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++;
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\0") {
      i++;
    } else break;
  }
  return i;
}

function parseValue(s: string, start: number): { value: PdfValue; next: number } {
  const i = skipWs(s, start);
  if (i >= s.length) throw new Error("unexpected end");
  const ch = s[i];
  if (ch === "<" && s[i + 1] === "<") {
    const entries = new Map<string, PdfValue>();
    let j = i + 2;
    for (;;) {
      j = skipWs(s, j);
      if (s[j] === ">" && s[j + 1] === ">") { j += 2; break; }
      if (j >= s.length) throw new Error("unterminated dict");
      if (s[j] !== "/") throw new Error("dict key is not a name");
      const key = parseValue(s, j);
      const val = parseValue(s, key.next);
      entries.set(key.value.name ?? "", val.value);
      j = val.next;
    }
    return { value: { kind: "dict", raw: s.slice(i, j), entries }, next: j };
  }
  if (ch === "[") {
    const items: PdfValue[] = [];
    let j = i + 1;
    for (;;) {
      j = skipWs(s, j);
      if (s[j] === "]") { j++; break; }
      if (j >= s.length) throw new Error("unterminated array");
      const item = parseValue(s, j);
      items.push(item.value);
      j = item.next;
    }
    return { value: { kind: "array", raw: s.slice(i, j), items }, next: j };
  }
  if (ch === "(") {
    let j = i + 1;
    let depth = 1;
    while (j < s.length && depth > 0) {
      if (s[j] === "\\") j += 2;
      else if (s[j] === "(") { depth++; j++; }
      else if (s[j] === ")") { depth--; j++; }
      else j++;
    }
    if (depth !== 0) throw new Error("unterminated string");
    return { value: { kind: "string", raw: s.slice(i, j) }, next: j };
  }
  if (ch === "<") {
    const end = s.indexOf(">", i);
    if (end < 0) throw new Error("unterminated hex string");
    return { value: { kind: "string", raw: s.slice(i, end + 1) }, next: end + 1 };
  }
  if (ch === "/") {
    let j = i + 1;
    while (j < s.length && !DELIMITERS.has(s[j]) && !/\s/.test(s[j])) j++;
    const rawName = s.slice(i + 1, j);
    const name = rawName.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) =>
      String.fromCharCode(parseInt(h, 16)));
    return { value: { kind: "name", raw: s.slice(i, j), name }, next: j };
  }
  // Number / keyword / indirect reference "N G R".
  let j = i;
  while (j < s.length && !DELIMITERS.has(s[j]) && !/\s/.test(s[j])) j++;
  const token = s.slice(i, j);
  if (/^[+-]?\d+$/.test(token)) {
    const k = skipWs(s, j);
    const m = /^(\d+)\s+R(?![A-Za-z0-9])/.exec(s.slice(k, k + 24));
    if (m && Number(token) >= 0) {
      const end = k + m[0].length;
      return {
        value: { kind: "ref", raw: s.slice(i, end), refNum: Number(token), refGen: Number(m[1]) },
        next: end,
      };
    }
    return { value: { kind: "number", raw: token, num: Number(token) }, next: j };
  }
  if (/^[+-]?(\d+\.\d*|\.\d+)$/.test(token)) {
    return { value: { kind: "number", raw: token, num: Number(token) }, next: j };
  }
  return { value: { kind: "other", raw: token }, next: j };
}

function dictEntries(dictText: string): Map<string, PdfValue> | null {
  const start = dictText.indexOf("<<");
  if (start < 0) return null;
  try {
    const { value } = parseValue(dictText, start);
    return value.kind === "dict" ? (value.entries ?? new Map()) : null;
  } catch {
    return null;
  }
}

function dictTextFromEntries(entries: Map<string, PdfValue>): string {
  const parts: string[] = [];
  for (const [key, value] of entries) parts.push(`/${key} ${value.raw}`);
  return `<< ${parts.join(" ")} >>`;
}

// ---------- indirect object scan -------------------------------------

interface PdfObject {
  num: number;
  gen: number;
  dictText: string; // text between "obj" and "stream"/"endobj"
  pos: number; // file offset of the object header (revision order)
  streamStart?: number; // byte offset of stream data, when present
  streamLength?: number; // declared /Length, when direct
}

// Walk indirect objects in file order, skipping stream data via the
// declared /Length when present so binary streams cannot produce
// false object headers. Later revisions of an object (from earlier
// incremental updates) override earlier ones.
function scanObjects(text: string): Map<number, PdfObject> {
  const objects = new Map<number, PdfObject>();
  const re = /(?:^|[\r\n])[ \t]*(\d+)[ \t]+(\d+)[ \t]+obj(?![A-Za-z0-9])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const num = Number(match[1]);
    const gen = Number(match[2]);
    const bodyStart = re.lastIndex;
    const endobjIdx = text.indexOf("endobj", bodyStart);
    if (endobjIdx < 0) break;
    const streamMatch = /\bstream(\r\n|\r|\n)/.exec(text.slice(bodyStart, endobjIdx + 6));
    // A stream keyword only counts when it follows the dictionary and
    // the object really has stream data before its endobj. If the
    // first "endobj" sits inside stream data, /Length lets us skip it.
    let dictEnd = endobjIdx;
    let afterObject = endobjIdx + "endobj".length;
    const pos = match.index;
    if (streamMatch && bodyStart + streamMatch.index < endobjIdx) {
      const dictText = text.slice(bodyStart, bodyStart + streamMatch.index);
      const lengthMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictText);
      dictEnd = bodyStart + streamMatch.index;
      const dataStart = dictEnd + streamMatch[0].length;
      let streamLength: number | undefined;
      if (lengthMatch) {
        streamLength = Number(lengthMatch[1]);
        const dataEnd = dataStart + streamLength;
        const realEndobj = text.indexOf("endobj", dataEnd);
        afterObject = realEndobj >= 0 ? realEndobj + "endobj".length : dataEnd;
      } else {
        const endstreamIdx = text.indexOf("endstream", dictEnd);
        const realEndobj = endstreamIdx >= 0
          ? text.indexOf("endobj", endstreamIdx)
          : endobjIdx;
        afterObject = realEndobj >= 0 ? realEndobj + "endobj".length : endobjIdx + 6;
        if (endstreamIdx > dataStart) {
          // Stream data ends before the EOL preceding endstream.
          streamLength = endstreamIdx - dataStart;
          while (
            streamLength > 0 &&
            (text[dataStart + streamLength - 1] === "\n" ||
              text[dataStart + streamLength - 1] === "\r")
          ) streamLength--;
        }
      }
      objects.set(num, {
        num, gen, pos,
        dictText: text.slice(bodyStart, dictEnd),
        streamStart: dataStart,
        streamLength,
      });
    } else {
      objects.set(num, { num, gen, pos, dictText: text.slice(bodyStart, dictEnd) });
    }
    re.lastIndex = Math.max(afterObject, bodyStart);
  }
  return objects;
}

// ---------- stamp text encoding + width estimate ---------------------

const WINANSI_EXTRA: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86,
  "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c,
  "Ž": 0x8e, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95,
  "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b,
  "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
};

function pdfStringLiteral(text: string): string {
  let out = "(";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0x3f;
    let byte: number;
    if (code >= 0x20 && code <= 0x7e) byte = code;
    else if (code >= 0xa0 && code <= 0xff) byte = code;
    else byte = WINANSI_EXTRA[ch] ?? 0x3f; // "?" outside WinAnsi
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) {
      out += "\\" + String.fromCharCode(byte);
    } else if (byte < 0x20 || byte > 0x7e) {
      out += "\\" + byte.toString(8).padStart(3, "0");
    } else {
      out += String.fromCharCode(byte);
    }
  }
  return out + ")";
}

// Rough Helvetica advance widths (per 1000pt) — only used to centre
// the stamp and shrink it to fit, so approximation is fine.
function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    if (ch === " ") units += 278;
    else if ("iIlj.,:;'!|".includes(ch)) units += 278;
    else if ("ftr-()[]".includes(ch)) units += 333;
    else if (ch === "m" || ch === "w") units += 833;
    else if (ch === "M" || ch === "W") units += 944;
    else if (ch === "@") units += 1015;
    else if (ch >= "A" && ch <= "Z") units += 667;
    else units += 556;
  }
  return (units / 1000) * fontSize;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

// ---------- object streams (compressed dictionaries) ------------------

async function inflateFlate(data: Uint8Array): Promise<Uint8Array | null> {
  for (const format of ["deflate", "deflate-raw"] as const) {
    try {
      const stream = new DecompressionStream(format);
      const writer = stream.writable.getWriter();
      void writer.write(data as BufferSource).catch(() => undefined);
      void writer.close().catch(() => undefined);
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = stream.readable.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.length;
          if (total > 64 * 1024 * 1024) return null; // sanity bound
        }
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
      return out;
    } catch {
      // try the next framing
    }
  }
  return null;
}

// Inflate FlateDecode object streams and merge the dictionaries they
// contain into the object map, in file order: a plain object later in
// the file (an incremental revision) wins over a compressed copy
// earlier in the file, and vice versa. Returns false when an object
// stream uses a filter we cannot inflate.
async function mergeObjectStreams(
  original: Uint8Array,
  objects: Map<number, PdfObject>,
): Promise<boolean> {
  const objStms = [...objects.values()]
    .filter((o) => /\/ObjStm\b/.test(o.dictText) && o.streamStart !== undefined)
    .sort((a, b) => a.pos - b.pos);
  for (const stm of objStms) {
    const entries = dictEntries(stm.dictText);
    const filter = entries?.get("Filter");
    const filterNames = filter?.kind === "name"
      ? [filter.name]
      : filter?.kind === "array"
        ? (filter.items ?? []).map((i) => i.name)
        : [];
    if (filterNames.length && !filterNames.every((f) => f === "FlateDecode" || f === "Fl")) {
      return false;
    }
    let length = stm.streamLength;
    if (length === undefined) {
      const lengthRef = entries?.get("Length");
      if (lengthRef?.kind === "ref") {
        const lenObj = objects.get(lengthRef.refNum!);
        const n = Number((lenObj?.dictText ?? "").trim());
        if (Number.isFinite(n)) length = n;
      }
    }
    if (length === undefined || stm.streamStart === undefined) return false;
    const raw = original.subarray(stm.streamStart, stm.streamStart + length);
    const inflated = filterNames.length ? await inflateFlate(raw) : raw;
    if (!inflated) return false;
    const first = entries?.get("First")?.num;
    const count = entries?.get("N")?.num;
    if (first === undefined || count === undefined) return false;
    const body = bytesToLatin1(inflated);
    const header = body.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < count; i++) {
      const num = header[i * 2];
      const offset = header[i * 2 + 1];
      if (!Number.isFinite(num) || !Number.isFinite(offset)) continue;
      const nextOffset = i + 1 < count ? header[(i + 1) * 2 + 1] : body.length - first;
      const dictText = body.slice(first + offset, first + nextOffset);
      const existing = objects.get(num);
      if (!existing || existing.pos < stm.pos) {
        objects.set(num, { num, gen: 0, pos: stm.pos, dictText });
      }
    }
  }
  return true;
}

// ---------- main entry ------------------------------------------------

interface PageInfo {
  num: number;
  gen: number;
  entries: Map<string, PdfValue>;
  box: [number, number, number, number];
  resourcesRaw: string | null;
}

function parseBox(value: PdfValue | undefined): [number, number, number, number] | null {
  if (!value || value.kind !== "array" || (value.items?.length ?? 0) !== 4) return null;
  const nums = value.items!.map((i) => i.num);
  if (nums.some((n) => n === undefined || !Number.isFinite(n))) return null;
  return nums as [number, number, number, number];
}

export async function stampPdf(
  original: Uint8Array,
  opts: StampOptions,
): Promise<StampResult> {
  const text = bytesToLatin1(original);
  const headerIdx = text.slice(0, 1024).indexOf("%PDF-");
  if (headerIdx < 0) {
    throw new PdfUnsupportedError("not_a_pdf", "File does not start with a PDF header.");
  }
  const startxrefIdx = text.lastIndexOf("startxref");
  if (startxrefIdx < 0) {
    throw new PdfUnsupportedError("corrupt_pdf", "No startxref marker found; the PDF looks corrupt or truncated.");
  }
  const startxrefMatch = /startxref\s*(\d+)/.exec(text.slice(startxrefIdx, startxrefIdx + 64));
  if (!startxrefMatch) {
    throw new PdfUnsupportedError("corrupt_pdf", "Could not parse the startxref offset.");
  }
  const prevXrefOffset = Number(startxrefMatch[1]);
  const atXref = text.slice(prevXrefOffset, prevXrefOffset + 64);
  let trailer: Map<string, PdfValue> | null;
  if (atXref.startsWith("xref")) {
    const trailerIdx = text.indexOf("trailer", prevXrefOffset);
    if (trailerIdx < 0) {
      throw new PdfUnsupportedError("corrupt_pdf", "No trailer dictionary found after the xref table.");
    }
    trailer = dictEntries(text.slice(trailerIdx, trailerIdx + 8192));
  } else if (/^\d+\s+\d+\s+obj\b/.test(atXref)) {
    // Xref stream: its dictionary doubles as the trailer (/Root,
    // /Size, /Encrypt, /ID, /Info). We never need the xref entries
    // themselves — objects are found by scanning + object streams —
    // and the appended classic xref section chains back here via
    // /Prev, which readers follow across xref kinds.
    trailer = dictEntries(text.slice(prevXrefOffset, prevXrefOffset + 8192));
    if (trailer && trailer.get("Type")?.name !== "XRef") trailer = null;
  } else {
    throw new PdfUnsupportedError("corrupt_pdf", "startxref does not point at an xref table or xref stream; the PDF looks corrupt.");
  }
  if (!trailer) {
    throw new PdfUnsupportedError("corrupt_pdf", "Could not parse the trailer dictionary.");
  }
  if (trailer.has("Encrypt")) {
    throw new PdfUnsupportedError(
      "encrypted_pdf",
      "This PDF is encrypted/password-protected, so it cannot be stamped. Upload an unencrypted copy to enable watermarking.",
    );
  }
  const root = trailer.get("Root");
  if (!root || root.kind !== "ref") {
    throw new PdfUnsupportedError("corrupt_pdf", "Trailer has no /Root catalog reference.");
  }
  const hasObjectStreams = /\/ObjStm\b/.test(text);
  const objects = scanObjects(text);
  if (hasObjectStreams && !(await mergeObjectStreams(original, objects))) {
    throw new PdfUnsupportedError(
      "object_streams",
      "This PDF compresses its dictionaries in object streams with a filter the built-in stamper cannot inflate, so it cannot be stamped. Re-export it without object streams, or serve it unstamped.",
    );
  }
  const objectEntries = (num: number): Map<string, PdfValue> | null => {
    const obj = objects.get(num);
    return obj ? dictEntries(obj.dictText) : null;
  };

  // Walk the page tree, inheriting boxes/resources.
  const pages: PageInfo[] = [];
  const walk = (
    refNum: number,
    inherited: { box: [number, number, number, number] | null; resourcesRaw: string | null },
    depth: number,
    path: Set<number>,
  ): boolean => {
    if (depth > 50 || path.has(refNum)) return false;
    const obj = objects.get(refNum);
    const entries = obj ? dictEntries(obj.dictText) : null;
    if (!obj || !entries) return false;
    const box = parseBox(entries.get("CropBox")) ?? parseBox(entries.get("MediaBox")) ?? inherited.box;
    const resourcesRaw = entries.get("Resources")?.raw ?? inherited.resourcesRaw;
    const type = entries.get("Type")?.name;
    const kids = entries.get("Kids");
    const kidRefs = kids?.kind === "array"
      ? (kids.items ?? []).filter((i) => i.kind === "ref")
      : [];
    if (type === "Page" || kidRefs.length === 0) {
      pages.push({
        num: obj.num,
        gen: obj.gen,
        entries,
        box: box ?? [0, 0, 612, 792],
        resourcesRaw,
      });
      if (pages.length > opts.maxPages) {
        throw new PdfUnsupportedError(
          "too_many_pages",
          `PDF has more than ${opts.maxPages} pages (the watermark page guard in Settings). Raise the guard or serve it unstamped.`,
        );
      }
      return true;
    }
    path.add(refNum);
    let ok = true;
    for (const kid of kidRefs) {
      if (!walk(kid.refNum!, { box, resourcesRaw }, depth + 1, path)) ok = false;
    }
    path.delete(refNum);
    return ok;
  };

  const catalog = objectEntries(root.refNum!);
  const pagesRef = catalog?.get("Pages");
  let walked = false;
  if (pagesRef?.kind === "ref") {
    walked = walk(pagesRef.refNum!, { box: null, resourcesRaw: null }, 0, new Set());
  }
  if (!walked || pages.length === 0) {
    // Fallback: plain /Type /Page objects anywhere in the file. This
    // covers PDFs whose catalog/page-tree nodes are compressed but
    // whose pages are not.
    pages.length = 0;
    const pageObjects = [...objects.values()]
      .filter((o) => /\/Type\s*\/Page(?![A-Za-z])/.test(o.dictText))
      .sort((a, b) => a.num - b.num);
    for (const obj of pageObjects) {
      const entries = dictEntries(obj.dictText);
      if (!entries) continue;
      pages.push({
        num: obj.num,
        gen: obj.gen,
        entries,
        box: parseBox(entries.get("CropBox")) ?? parseBox(entries.get("MediaBox")) ?? [0, 0, 612, 792],
        resourcesRaw: entries.get("Resources")?.raw ?? null,
      });
      if (pages.length > opts.maxPages) {
        throw new PdfUnsupportedError(
          "too_many_pages",
          `PDF has more than ${opts.maxPages} pages (the watermark page guard in Settings). Raise the guard or serve it unstamped.`,
        );
      }
    }
  }
  if (pages.length === 0) {
    throw new PdfUnsupportedError(
      hasObjectStreams ? "object_streams" : "no_pages",
      hasObjectStreams
        ? "No pages could be resolved in this PDF (its page tree may use structures the built-in stamper cannot read); it may be corrupt or use unsupported compression."
        : "No pages could be found in this PDF; it may be corrupt.",
    );
  }

  // Resolve a resources/font/extgstate value (inline dict or ref) to
  // its entries so we can merge our names in without dropping the
  // page's existing resources.
  const resolveEntries = (value: PdfValue | undefined): Map<string, PdfValue> | null => {
    if (!value) return new Map();
    if (value.kind === "dict") return value.entries ?? new Map();
    if (value.kind === "ref") return objectEntries(value.refNum!);
    return null;
  };
  const uniqueName = (base: string, taken: Map<string, PdfValue>): string => {
    let name = base;
    let n = 2;
    while (taken.has(name)) name = `${base}${n++}`;
    return name;
  };

  const trailerSize = trailer.get("Size")?.num;
  let nextObj = Math.max(
    trailerSize && trailerSize > 0 ? trailerSize : 0,
    ...[...objects.keys()].map((n) => n + 1),
    1,
  );
  const fontObj = nextObj++;
  const gsDiagonalObj = nextObj++;
  const gsFooterObj = nextObj++;
  const qObj = nextObj++;

  const opacity = Math.min(1, Math.max(0.01, opts.opacity));
  const footerOpacity = Math.min(1, Math.max(opacity, 0.4));
  const appended: Array<{ num: number; gen: number; body: string }> = [
    { num: fontObj, gen: 0, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" },
    { num: gsDiagonalObj, gen: 0, body: `<< /Type /ExtGState /ca ${fmt(opacity)} /CA ${fmt(opacity)} >>` },
    { num: gsFooterObj, gen: 0, body: `<< /Type /ExtGState /ca ${fmt(footerOpacity)} /CA ${fmt(footerOpacity)} >>` },
    { num: qObj, gen: 0, body: "<< /Length 2 >>\nstream\nq\nendstream" },
  ];

  const literal = pdfStringLiteral(opts.text);
  for (const page of pages) {
    // Merge resources.
    let resourcesEntries: Map<string, PdfValue> | null;
    if (!page.resourcesRaw) {
      resourcesEntries = new Map();
    } else {
      try {
        const { value } = parseValue(page.resourcesRaw, 0);
        resourcesEntries = resolveEntries(value);
      } catch {
        resourcesEntries = null;
      }
    }
    if (!resourcesEntries) {
      throw new PdfUnsupportedError(
        hasObjectStreams ? "object_streams" : "resources_unresolvable",
        "A page's resource dictionary could not be read, so the stamp cannot be added safely.",
      );
    }
    const fontEntries = resolveEntries(resourcesEntries.get("Font"));
    const gsEntries = resolveEntries(resourcesEntries.get("ExtGState"));
    if (!fontEntries || !gsEntries) {
      throw new PdfUnsupportedError(
        hasObjectStreams ? "object_streams" : "resources_unresolvable",
        "A page's font/transparency resource dictionary could not be read, so the stamp cannot be added safely.",
      );
    }
    const fontName = uniqueName("SSWFont", fontEntries);
    const gsName = uniqueName("SSWM", gsEntries);
    const gsFooterName = uniqueName("SSWMF", new Map([...gsEntries, [gsName, gsEntries.get(gsName) ?? { kind: "other", raw: "" } as PdfValue]]));
    const mergedFont = new Map(fontEntries);
    mergedFont.set(fontName, { kind: "ref", raw: `${fontObj} 0 R` });
    const mergedGs = new Map(gsEntries);
    mergedGs.set(gsName, { kind: "ref", raw: `${gsDiagonalObj} 0 R` });
    mergedGs.set(gsFooterName, { kind: "ref", raw: `${gsFooterObj} 0 R` });
    const mergedResources = new Map(resourcesEntries);
    mergedResources.set("Font", { kind: "dict", raw: dictTextFromEntries(mergedFont) });
    mergedResources.set("ExtGState", { kind: "dict", raw: dictTextFromEntries(mergedGs) });

    // Stamp content stream for this page's box.
    const [x0, y0, x1, y1] = page.box;
    const width = Math.abs(x1 - x0) || 612;
    const height = Math.abs(y1 - y0) || 792;
    const cx = x0 + width / 2;
    const cy = y0 + height / 2;
    const lines: string[] = [];
    const contents = page.entries.get("Contents");
    if (contents) lines.push("Q"); // undo the prepended q: back to default state
    lines.push("q");
    if (opts.position === "diagonal" || opts.position === "both") {
      const diagonal = Math.hypot(width, height);
      let size = Math.max(8, opts.fontSize);
      const textWidth = estimateTextWidth(opts.text, size);
      if (textWidth > diagonal * 0.92) size = Math.max(8, size * ((diagonal * 0.92) / textWidth));
      const angle = Math.atan2(height, width);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const w = estimateTextWidth(opts.text, size);
      lines.push(
        `/${gsName} gs`,
        "0.55 g",
        "BT",
        `/${fontName} ${fmt(size)} Tf`,
        `${fmt(cos)} ${fmt(sin)} ${fmt(-sin)} ${fmt(cos)} ${fmt(cx)} ${fmt(cy)} Tm`,
        `${fmt(-w / 2)} ${fmt(-size / 3)} Td`,
        `${literal} Tj`,
        "ET",
      );
    }
    if (opts.position === "footer" || opts.position === "both") {
      let size = Math.min(14, Math.max(7, opts.fontSize / 3.5));
      const textWidth = estimateTextWidth(opts.text, size);
      if (textWidth > width - 36) size = Math.max(6, size * ((width - 36) / textWidth));
      const w = estimateTextWidth(opts.text, size);
      lines.push(
        `/${gsFooterName} gs`,
        "0.35 g",
        "BT",
        `/${fontName} ${fmt(size)} Tf`,
        `1 0 0 1 ${fmt(cx - w / 2)} ${fmt(y0 + 18)} Tm`,
        `${literal} Tj`,
        "ET",
      );
    }
    lines.push("Q");
    const content = lines.join("\n") + "\n";
    const stampObj = nextObj++;
    appended.push({
      num: stampObj,
      gen: 0,
      body: `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    });

    // Rewritten page dictionary: original entries verbatim except
    // /Contents (stamp appended, original isolated by q...Q) and
    // /Resources (merged above).
    const contentsItems: string[] = [];
    if (contents) {
      contentsItems.push(`${qObj} 0 R`);
      if (contents.kind === "ref") contentsItems.push(contents.raw);
      else if (contents.kind === "array") {
        for (const item of contents.items ?? []) contentsItems.push(item.raw);
      } else {
        throw new PdfUnsupportedError(
          "contents_unresolvable",
          "A page's /Contents entry has an unexpected shape, so the stamp cannot be added safely.",
        );
      }
    }
    contentsItems.push(`${stampObj} 0 R`);
    const newEntries = new Map(page.entries);
    newEntries.set("Contents", { kind: "array", raw: `[${contentsItems.join(" ")}]` });
    newEntries.set("Resources", { kind: "dict", raw: dictTextFromEntries(mergedResources) });
    appended.push({ num: page.num, gen: page.gen, body: dictTextFromEntries(newEntries) });
  }

  // Serialize the incremental update, tracking absolute offsets.
  let suffix = text.endsWith("\n") || text.endsWith("\r") ? "" : "\n";
  const offsets = new Map<number, { offset: number; gen: number }>();
  for (const obj of appended) {
    offsets.set(obj.num, { offset: original.length + suffix.length, gen: obj.gen });
    suffix += `${obj.num} ${obj.gen} obj\n${obj.body}\nendobj\n`;
  }
  const xrefOffset = original.length + suffix.length;
  const sortedNums = [...offsets.keys()].sort((a, b) => a - b);
  let xref = "xref\n";
  let i = 0;
  while (i < sortedNums.length) {
    let j = i;
    while (j + 1 < sortedNums.length && sortedNums[j + 1] === sortedNums[j] + 1) j++;
    xref += `${sortedNums[i]} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) {
      const entry = offsets.get(sortedNums[k])!;
      xref += `${String(entry.offset).padStart(10, "0")} ${String(entry.gen).padStart(5, "0")} n \n`;
    }
    i = j + 1;
  }
  const trailerParts = [
    `/Size ${nextObj}`,
    `/Prev ${prevXrefOffset}`,
    `/Root ${root.raw}`,
  ];
  if (trailer.get("Info")) trailerParts.push(`/Info ${trailer.get("Info")!.raw}`);
  if (trailer.get("ID")) trailerParts.push(`/ID ${trailer.get("ID")!.raw}`);
  suffix += `${xref}trailer\n<< ${trailerParts.join(" ")} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const suffixBytes = latin1ToBytes(suffix);
  const out = new Uint8Array(original.length + suffixBytes.length);
  out.set(original, 0);
  out.set(suffixBytes, original.length);
  return { bytes: out, pageCount: pages.length };
}
