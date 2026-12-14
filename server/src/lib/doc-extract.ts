/**
 * Text extraction for requirement documents (PRD / FRD / BRD): PDF, DOCX, Markdown, plain text, HTML.
 *
 * Uploaded files are untrusted:
 *  - the extension must match the file's magic bytes;
 *  - DOCX is read with a small ZIP reader that caps entry count, per-entry and total inflated size
 *    (zip-bomb guard) and never touches the file system;
 *  - PDF goes through pdf.js with eval disabled and a page cap;
 *  - nothing is executed, rendered or fetched (no macros, no external references, no images).
 * The output keeps document structure as Markdown-ish text: "#" headings, "- " list items, "| a | b |" table rows.
 */
import zlib from 'node:zlib';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5_000;
const MAX_ENTRY_BYTES = 60 * 1024 * 1024;
const MAX_PDF_PAGES = 600;
export const MAX_TEXT_CHARS = 1_500_000;

export type DocFormat = 'pdf' | 'docx' | 'md' | 'txt' | 'html';
export interface Extracted { format: DocFormat; text: string; pages?: number; words: number; truncated: boolean }

export class DocError extends Error {}

const EXT: Record<string, DocFormat> = { pdf: 'pdf', docx: 'docx', md: 'md', markdown: 'md', txt: 'txt', text: 'txt', html: 'html', htm: 'html' };

export function formatOf(fileName: string): DocFormat {
  const ext = fileName.toLowerCase().match(/\.([a-z]+)$/)?.[1] ?? '';
  if (ext === 'doc') throw new DocError('Legacy .doc files are not supported. Save the document as .docx or PDF and upload it again.');
  if (['xls', 'xlsx', 'ppt', 'pptx', 'odt', 'rtf', 'pages'].includes(ext)) throw new DocError(`.${ext} is not supported. Upload a PDF, Word (.docx), Markdown, text or HTML document.`);
  const f = EXT[ext];
  if (!f) throw new DocError('Upload a PDF, Word (.docx), Markdown (.md), text (.txt) or HTML document.');
  return f;
}

export async function extractText(fileName: string, buf: Buffer): Promise<Extracted> {
  if (!buf.length) throw new DocError('The file is empty.');
  if (buf.length > MAX_UPLOAD_BYTES) throw new DocError(`The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const format = formatOf(fileName);
  let text: string;
  let pages: number | undefined;
  if (format === 'pdf') {
    if (buf.subarray(0, 1024).indexOf('%PDF-') < 0) throw new DocError('This is not a valid PDF file (missing %PDF header).');
    ({ text, pages } = await pdfText(buf));
  } else if (format === 'docx') {
    if (buf.readUInt32LE(0) !== 0x04034b50) throw new DocError('This is not a valid .docx file (not a ZIP package).');
    text = docxText(buf);
  } else {
    text = decodeText(buf);
    if (format === 'html') text = htmlText(text);
  }
  text = normalise(text);
  if (text.replace(/\s/g, '').length < 40) {
    throw new DocError(format === 'pdf'
      ? 'No text could be extracted. The PDF is probably scanned images; export it with selectable text (or run OCR) and try again.'
      : 'The document has almost no text.');
  }
  const truncated = text.length > MAX_TEXT_CHARS;
  if (truncated) text = text.slice(0, MAX_TEXT_CHARS);
  return { format, text, pages, words: text.split(/\s+/).filter(Boolean).length, truncated };
}

function decodeText(buf: Buffer) {
  if (buf.subarray(0, 8192).includes(0)) {
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
    throw new DocError('This file looks binary, not text. Upload a PDF or .docx instead.');
  }
  return buf.toString('utf8').replace(/^﻿/, '');
}

function normalise(text: string) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[   ]/g, ' ')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// ── HTML ────────────────────────────────────────────────────────────────
function htmlText(html: string) {
  return decodeEntities(html
    .replace(/<(script|style|noscript|template|svg)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<h([1-6])[^>]*>/gi, (_m, n) => '\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<tr[^>]*>/gi, '\n|').replace(/<\/t[dh]>/gi, ' |')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/table|\/ul|\/ol)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ''));
}

// ── DOCX (ZIP + WordprocessingML) ────────────────────────────────────────
/** Reads named entries from a ZIP buffer with hard size caps. */
export function readZipEntries(buf: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new DocError('Damaged .docx file (ZIP directory not found).');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new DocError('ZIP64 documents are not supported.');
  if (count > MAX_ZIP_ENTRIES) throw new DocError('The .docx package has too many entries.');
  const out = new Map<string, Buffer>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new DocError('Damaged .docx file (bad ZIP directory).');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + elen + clen;
    if (!want(name)) continue;
    if (usize > MAX_ENTRY_BYTES) throw new DocError(`Document part ${name} is too large.`);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new DocError('Damaged .docx file (bad local header).');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    let body: Buffer;
    if (method === 0) body = Buffer.from(data);
    else if (method === 8) {
      try { body = zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES }); } catch { throw new DocError(`Could not decompress ${name} (damaged or too large).`); }
    } else throw new DocError(`Unsupported ZIP compression (${method}) in ${name}.`);
    total += body.length;
    if (total > MAX_ENTRY_BYTES * 2) throw new DocError('The .docx content is too large when decompressed.');
    out.set(name, body);
  }
  return out;
}

/** Visible text of a WordprocessingML fragment, in document order. Tracked deletions and field codes are skipped. */
function runText(xml: string) {
  let s = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:(?:br|cr)\/>/g)) {
    s += m[1] !== undefined ? decodeEntities(m[1]) : m[0].startsWith('<w:tab') ? '\t' : ' ';
  }
  return s;
}

function paragraph(xml: string) {
  const text = runText(xml).trim();
  if (!text) return '';
  const style = xml.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? '';
  const outline = xml.match(/<w:outlineLvl w:val="(\d)"/)?.[1];
  const level = /^Title$/i.test(style) ? 1 : Number(style.match(/heading\s*(\d)/i)?.[1] ?? (outline !== undefined ? Number(outline) + 1 : 0));
  if (level) return '#'.repeat(Math.min(6, level)) + ' ' + text;
  if (/<w:numPr>/.test(xml) || /^List/i.test(style)) return '- ' + text;
  return text;
}

function docxText(buf: Buffer) {
  const parts = readZipEntries(buf, (n) => n === 'word/document.xml');
  const doc = parts.get('word/document.xml');
  if (!doc) throw new DocError('This .docx has no word/document.xml (not a Word document).');
  const xml = doc.toString('utf8');
  const body = xml.slice(xml.indexOf('<w:body'), xml.lastIndexOf('</w:body>'));
  const lines: string[] = [];
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
    const block = m[0];
    if (block.startsWith('<w:tbl>')) {
      for (const row of block.matchAll(/<w:tr[\s>][\s\S]*?<\/w:tr>/g)) {
        const cells = [...row[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => [...c[0].matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((pp) => runText(pp[0]).trim()).filter(Boolean).join(' / ').replace(/\|/g, '/'));
        if (cells.some(Boolean)) lines.push('| ' + cells.join(' | ') + ' |');
      }
      lines.push('');
    } else {
      const t = paragraph(block);
      if (t) lines.push(t);
    }
  }
  return lines.join('\n');
}

// ── PDF ─────────────────────────────────────────────────────────────────
// pdf.js is ESM-only; keep a real dynamic import even though this package compiles to CommonJS.
const importEsm = new Function('s', 'return import(s)') as (s: string) => Promise<any>;

async function pdfText(buf: Buffer) {
  const pdfjs = await importEsm('pdfjs-dist/legacy/build/pdf.mjs');
  let doc: any;
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  try {
    doc = await task.promise;
  } catch (e: any) {
    await task.destroy?.();
    if (e?.name === 'PasswordException') throw new DocError('The PDF is password-protected. Remove the password and upload it again.');
    throw new DocError(`Could not read the PDF: ${e?.message ?? e}`);
  }
  const numPages: number = doc.numPages;
  const pages = Math.min(numPages, MAX_PDF_PAGES);
  const out: string[] = [];
  try {
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let line = '';
    let lastY: number | null = null;
    const lines: string[] = [];
    for (const it of tc.items as any[]) {
      if (typeof it.str !== 'string') continue;
      const y = it.transform?.[5];
      if (lastY !== null && y !== undefined && Math.abs(y - lastY) > 2 && line) { lines.push(line); line = ''; }
      line += (line && !line.endsWith(' ') && it.str && !it.str.startsWith(' ') ? ' ' : '') + it.str;
      if (it.hasEOL) { lines.push(line); line = ''; }
      if (y !== undefined) lastY = y;
    }
    if (line) lines.push(line);
    out.push(lines.map((l) => l.replace(/\s{2,}/g, ' ').trim()).filter(Boolean).join('\n'));
    page.cleanup();
  }
  } finally {
    await task.destroy?.();
  }
  // Repeated running headers/footers and bare page numbers are noise for requirement parsing.
  const freq = new Map<string, number>();
  for (const pg of out) for (const l of new Set(pg.split('\n'))) freq.set(l, (freq.get(l) ?? 0) + 1);
  const noise = (l: string) => /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i.test(l) || (pages >= 4 && (freq.get(l) ?? 0) >= Math.ceil(pages * 0.6) && l.length < 90);
  return { text: out.map((pg) => pg.split('\n').filter((l) => !noise(l)).join('\n')).join('\n\n'), pages: numPages };
}
