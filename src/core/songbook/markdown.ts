// Markdown pages: free text for songbooks (introductions, rules, prayers, notes), written
// in a Markdown file (.md) and laid out in the songbook's font over as many pages as it
// needs. A songbook includes it like a page:
//
//   contents:
//     - page: pages/introduzione.md
//
// Supported: headings (# … ######, or underlined with === / ---), paragraphs, **bold**,
// *italic*, `code`, links (printed as their text), bulleted and numbered lists (nested
// by indenting), > quotes, fenced code blocks, --- rules, images on a line of their own
// (![alt](foto.jpg): found next to the .md file, as Markdown editors expect, else relative
// to the songbook like in other pages, else in images/ by its file name), and
// page breaks (\newpage, or <!-- pagebreak -->). Placeholders as in pages: {{title}},
// {{year}}, {{date}}.

import { fontVariant, loadedFont, type FontRegistry } from '../assets/fonts';
import { imageSize } from '../assets/images';
import type { DrawItem, LaidPage, TextItem } from '../print/display';
import { fillVars, type PageVars } from './vars';

export const isMarkdownPath = (p: string) => /\.(md|markdown)$/i.test(p);

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

export type Block =
  | { type: 'heading'; level: number; runs: Run[] }
  | { type: 'paragraph'; runs: Run[] }
  | { type: 'item'; marker: string; depth: number; runs: Run[] }
  | { type: 'quote'; runs: Run[] }
  | { type: 'code'; lines: string[] }
  | { type: 'rule' }
  | { type: 'image'; src: string; alt: string }
  | { type: 'pagebreak' };

// --- Parsing ---------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…' };
const decode = (s: string) => s.replace(/&(#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m)));

/** Inline Markdown → styled runs. A hard line break becomes "\n" in the text. */
export function parseInline(src: string): Run[] {
  const runs: Run[] = [];
  let bold = false;
  let italic = false;
  let buf = '';
  const flush = () => {
    if (buf) runs.push({ text: decode(buf), ...(bold && { bold }), ...(italic && { italic }) });
    buf = '';
  };
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length && /[!-/:-@[-`{-~]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
    } else if (c === '`') {
      let n = 1;
      while (src[i + n] === '`') n++;
      const end = src.indexOf('`'.repeat(n), i + n);
      if (end < 0) {
        buf += '`'.repeat(n);
        i += n;
        continue;
      }
      flush();
      runs.push({ text: src.slice(i + n, end).replace(/^ (.*) $/, '$1'), code: true, ...(bold && { bold }), ...(italic && { italic }) });
      i = end + n;
    } else if (c === '!' && src[i + 1] === '[') {
      // An image within text: its description.
      const m = /^!\[([^\]]*)\]\([^)]*\)/.exec(src.slice(i));
      if (m) {
        buf += m[1];
        i += m[0].length;
      } else {
        buf += c;
        i++;
      }
    } else if (c === '[') {
      // A link: its text (which may be styled), without the address.
      const m = /^\[((?:[^\]\\]|\\.)*)\](\([^)]*\)|\[[^\]]*\])/.exec(src.slice(i));
      if (m) {
        flush();
        for (const r of parseInline(m[1])) runs.push({ ...r, ...(bold && { bold }), ...(italic && { italic }) });
        i += m[0].length;
      } else {
        buf += c;
        i++;
      }
    } else if (c === '<') {
      const m = /^<(?:(https?:\/\/[^>\s]+|[^>\s@]+@[^>\s]+)|(br\s*\/?)|(\/?[a-z][^>]*|!--.*?--))>/i.exec(src.slice(i));
      if (m) buf += m[1] ?? (m[2] ? '\n' : '');
      else buf += c;
      i += m ? m[0].length : 1;
    } else if (c === '*' || c === '_') {
      let n = 1;
      while (src[i + n] === c && n < 3) n++;
      const before = src[i - 1];
      const after = src[i + n];
      // Underscores inside words (snake_case) are letters.
      if (c === '_' && word(before) && word(after)) {
        buf += c.repeat(n);
        i += n;
        continue;
      }
      const closes = (want: number) => {
        // Closing what is open: not right after a space.
        if (before === undefined || /\s/.test(before)) return false;
        return want === 3 ? bold && italic : want === 2 ? bold : italic;
      };
      const opens = (want: number) => {
        if (after === undefined || /\s/.test(after)) return false;
        // Only if it is closed later on, so a lone * stays a *.
        return src.indexOf(c.repeat(want), i + n + 1) > 0;
      };
      if (closes(n)) {
        flush();
        if (n >= 2) bold = false;
        if (n !== 2) italic = false;
      } else if (n === 3 && bold && closes(2)) {
        flush();
        bold = false;
        i += 2;
        continue;
      } else if (n === 2 && italic && closes(1)) {
        flush();
        italic = false;
        i += 1;
        continue;
      } else if (opens(n) && !(n === 3 ? bold || italic : n === 2 ? bold : italic)) {
        flush();
        if (n >= 2) bold = true;
        if (n !== 2) italic = true;
      } else {
        buf += c.repeat(n);
      }
      i += n;
    } else {
      buf += c;
      i++;
    }
  }
  flush();
  return runs;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const IMAGE = /^\s*!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'(].*["')])?\s*\)\s*$/;
const PAGEBREAK = /^\s*(\\(newpage|pagebreak|clearpage)|<!--\s*(new[ _-]?page|page[ _-]?break)\s*-->)\s*$/i;
const COMMENT = /^\s*<!--.*-->\s*$/;

/** Markdown text → blocks. */
export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  // Front matter (--- … --- at the very top) is not printed.
  if (/^---\s*$/.test(lines[0] ?? '')) {
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) lines.splice(0, end + 1);
  }
  const blocks: Block[] = [];
  let para: string[] = [];
  let quote: string[] | null = null;
  /** Indents of the open list levels, and the count of each numbered level. */
  let indents: number[] = [];
  let counts: number[] = [];
  let item: { depth: number; marker: string; text: string[] } | null = null;

  const joined = (ls: string[]) =>
    ls
      .map((l, i) => (i < ls.length - 1 && /( {2,}|\\)$/.test(l) ? l.replace(/( {2,}|\\)$/, '\n') : l.trim() + (i < ls.length - 1 ? ' ' : '')))
      .join('')
      .replace(/ ?\n ?/g, '\n');
  const endPara = () => {
    if (para.length) blocks.push({ type: 'paragraph', runs: parseInline(joined(para)) });
    para = [];
  };
  const endQuote = () => {
    if (quote?.length) blocks.push({ type: 'quote', runs: parseInline(joined(quote)) });
    quote = null;
  };
  const endItem = () => {
    if (item) blocks.push({ type: 'item', marker: item.marker, depth: item.depth, runs: parseInline(joined(item.text)) });
    item = null;
  };
  const endList = () => {
    endItem();
    indents = [];
    counts = [];
  };
  const endAll = () => {
    endPara();
    endQuote();
    endList();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      endPara();
      endQuote();
      endItem();
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      endAll();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) code.push(lines[i].replace(/\t/g, '    '));
      blocks.push({ type: 'code', lines: code });
      continue;
    }
    if (PAGEBREAK.test(line)) {
      endAll();
      blocks.push({ type: 'pagebreak' });
      continue;
    }
    if (COMMENT.test(line)) continue;
    // Underlined heading: the paragraph above it.
    if (para.length && /^\s{0,3}(=+|-+)\s*$/.test(line)) {
      blocks.push({ type: 'heading', level: line.trim()[0] === '=' ? 1 : 2, runs: parseInline(joined(para)) });
      para = [];
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endAll();
      blocks.push({ type: 'heading', level: heading[1].length, runs: parseInline(heading[2] ?? '') });
      continue;
    }
    if (RULE.test(line)) {
      endAll();
      blocks.push({ type: 'rule' });
      continue;
    }
    const q = QUOTE.exec(line);
    if (q) {
      endPara();
      endList();
      if (!q[1].trim()) endQuote();
      else (quote ??= []).push(q[1]);
      continue;
    }
    const li = ITEM.exec(line.replace(/\t/g, '    '));
    if (li && !(para.length && !/^[-*+]|^1[.)]/.test(li[2]))) {
      endPara();
      endQuote();
      endItem();
      const indent = li[1].length;
      while (indents.length && indent < indents[indents.length - 1]) {
        indents.pop();
        counts.pop();
      }
      if (!indents.length || indent > indents[indents.length - 1] + 1) {
        indents.push(indent);
        counts.push(0);
      }
      const depth = indents.length - 1;
      const num = /^\d/.test(li[2]) ? Number(li[2].slice(0, -1)) : null;
      counts[depth] = num === null ? 0 : counts[depth] ? counts[depth] + 1 : num;
      item = { depth, marker: num === null ? ['•', '◦', '▪'][depth % 3] : `${counts[depth]}${li[2].slice(-1)}`, text: [li[3]] };
      continue;
    }
    const img = IMAGE.exec(line);
    if (img && !para.length) {
      endAll();
      blocks.push({ type: 'image', alt: img[1], src: img[2] });
      continue;
    }
    // Text: goes on the open list item or quote (lazy continuation), else a paragraph.
    if (item) (item as { text: string[] }).text.push(line);
    else if (quote) (quote as string[]).push(line);
    else {
      if (!para.length) endList();
      para.push(line);
    }
  }
  endAll();
  return blocks;
}

/** Images shown by a Markdown page, to load their sizes before layout. */
export function markdownImages(blocks: Block[]): string[] {
  return blocks.filter((b): b is Extract<Block, { type: 'image' }> => b.type === 'image').map((b) => b.src);
}

/** A path with "." and ".." resolved (".." at the start kept, for paths above the songbook). */
function normalize(p: string): string {
  const out: string[] = [];
  for (const part of p.split('/')) {
    if (part === '.' || part === '') continue;
    if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/**
 * Where to look for an image that a Markdown page (`page`) shows, in order: next to the
 * page, as Markdown editors do; relative to the songbook (where `page` is given from), as
 * in other pages; and in images/ by its file name, where importing puts pictures. An
 * address on the computer (/Users/…, C:\…) is only looked for in images/; web
 * addresses are not looked for.
 */
export function imageCandidates(page: string, src: string): string[] {
  let s = src.trim();
  try {
    s = decodeURI(s);
  } catch {
    /* not %-encoded */
  }
  s = s.replace(/^file:\/\//i, '').replace(/\\/g, '/');
  const drive = /^[a-z]:\//i.test(s);
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !drive) return [];
  const name = s.split('/').pop()!;
  if (!name) return [];
  const out: string[] = [];
  if (!s.startsWith('/') && !drive) {
    const dir = page.includes('/') ? page.slice(0, page.lastIndexOf('/') + 1) : '';
    out.push(normalize(dir + s), normalize(s));
  }
  out.push(`images/${name}`);
  return [...new Set(out)];
}

/**
 * Find and measure the images of a Markdown page (see `imageCandidates`). Returns the
 * blocks with each found image's path replaced by where it was found (so that drawing
 * reads it from there), their sizes, and the images not found, as written.
 */
export async function loadMarkdownImages(
  blocks: Block[],
  page: string,
  readBytes: (path: string) => Promise<Uint8Array>,
): Promise<{ blocks: Block[]; imageSizes: Record<string, { width: number; height: number }>; missing: string[] }> {
  const imageSizes: Record<string, { width: number; height: number }> = {};
  const missing: string[] = [];
  const found = new Map<string, string | null>();
  const out: Block[] = [];
  for (const b of blocks) {
    if (b.type !== 'image') {
      out.push(b);
      continue;
    }
    if (!found.has(b.src)) {
      let at: string | null = null;
      for (const p of imageCandidates(page, b.src)) {
        try {
          imageSizes[p] = imageSize(await readBytes(p));
          at = p;
          break;
        } catch {
          /* not there, or not a picture the PDF can show: try the next place */
        }
      }
      found.set(b.src, at);
      if (!at) missing.push(b.src);
    }
    out.push({ ...b, src: found.get(b.src) ?? b.src });
  }
  return { blocks: out, imageSizes, missing };
}

// --- Layout ------------------------------------------------------------------

export interface MarkdownLayoutContext {
  fonts: FontRegistry;
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  /** Font family of the text (e.g. LiberationSerif): bold and italic are its variants. */
  family: string;
  /** Font family of the headings. */
  headingFamily?: string;
  /** Size of the text, in points. */
  size: number;
  vars: PageVars;
  /** Pixel size of each image (missing: a box saying so). */
  imageSizes: Record<string, { width: number; height: number }>;
  /** Text of the box in place of a missing image ({src}: its path). */
  missingImage?: string;
}

const LINE_HEIGHT = 1.35;
const HEADING_SIZES = [1.9, 1.5, 1.25, 1.1, 1, 1];

interface Seg {
  text: string;
  font: string;
}

/** Word-wrap styled runs: lines of segments, each with its x offset. */
function wrapRuns(fonts: FontRegistry, runs: Run[], fontOf: (r: Run) => string, size: number, maxW: number): { x: number; text: string; font: string }[][] {
  const lines: { x: number; text: string; font: string }[][] = [];
  let line: { x: number; text: string; font: string }[] = [];
  let x = 0;
  /** Whitespace waiting before the next word on the line (in the font it was written in). */
  let space: string | null = null;
  const newLine = () => {
    lines.push(line);
    line = [];
    x = 0;
    space = null;
  };
  const put = (segs: Seg[]) => {
    for (const s of segs) {
      const last = line[line.length - 1];
      if (last && last.font === s.font) last.text += s.text;
      else line.push({ x, text: s.text, font: s.font });
      x += fonts.width(s.font, size, s.text);
    }
  };
  const placeWord = (word: Seg[]) => {
    if (!word.length) return;
    const w = word.reduce((a, s) => a + fonts.width(s.font, size, s.text), 0);
    const sp = space !== null && line.length ? fonts.width(space, size, ' ') : 0;
    if (line.length && x + sp + w > maxW) newLine();
    else if (space !== null && line.length) {
      line[line.length - 1].text += ' ';
      x += sp;
    }
    space = null;
    if (w <= maxW || line.length) return put(word);
    // A word wider than the line (a long address): split it between letters.
    for (const s of word) {
      let part = '';
      for (const ch of s.text) {
        if (part && x + fonts.width(s.font, size, part + ch) > maxW) {
          put([{ text: part, font: s.font }]);
          newLine();
          part = '';
        }
        part += ch;
      }
      if (part) put([{ text: part, font: s.font }]);
    }
  };

  let word: Seg[] = [];
  for (const r of runs) {
    const font = fontOf(r);
    for (const piece of r.text.split(/(\n|[ \t]+)/)) {
      if (!piece) continue;
      if (piece === '\n') {
        placeWord(word);
        word = [];
        newLine();
      } else if (/^[ \t]+$/.test(piece)) {
        placeWord(word);
        word = [];
        if (line.length) space = font;
      } else word.push({ text: piece.replace(/\u00a0/g, ' '), font });
    }
  }
  placeWord(word);
  if (line.length || !lines.length) lines.push(line);
  return lines;
}

/** Lay out Markdown blocks on pages: always at least one. */
export function layoutMarkdown(blocks: Block[], ctx: MarkdownLayoutContext): LaidPage[] {
  return flow(blocks, ctx).pages;
}

/**
 * Lay out Markdown in a box `width` wide and as tall as it needs (in a page's element):
 * items from (0, 0), and the height. Page breaks are left out.
 */
export function layoutMarkdownBox(
  blocks: Block[],
  ctx: Omit<MarkdownLayoutContext, 'height' | 'margin'>,
): { items: DrawItem[]; height: number } {
  const r = flow(
    blocks.filter((b) => b.type !== 'pagebreak'),
    { ...ctx, height: Number.MAX_SAFE_INTEGER, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
  );
  return { items: r.pages[0].items, height: r.end };
}

function flow(blocks: Block[], ctx: MarkdownLayoutContext): { pages: LaidPage[]; end: number } {
  const { fonts, width, height, margin: m, size } = ctx;
  const font = (family: string, bold = false, italic = false) => loadedFont(fonts, fontVariant(fonts, family, bold, italic));
  const mono = (bold = false, italic = false) => font('LiberationMono', bold, italic);
  const innerW = width - m.left - m.right;
  const bottom = height - m.bottom;

  const pages: LaidPage[] = [];
  let items: DrawItem[] = [];
  let y = m.top;
  const newPage = () => {
    items = [];
    pages.push({ width, height, items });
    y = m.top;
  };
  newPage();
  const atTop = () => y <= m.top;
  /** Start a new page unless `h` fits below (or the page is still empty). */
  const need = (h: number) => {
    if (y + h > bottom && !atTop()) newPage();
  };
  /** Space above a block, dropped at the top of a page. */
  const gap = (h: number) => {
    if (!atTop()) y += h;
  };

  /** Lines of styled text, from `left` (and `width`), breaking across pages. */
  const paragraph = (
    runs: Run[],
    opts: { size: number; family: string; bold?: boolean; italic?: boolean; left: number; role: TextItem['role']; keep?: number; marker?: string; bar?: boolean },
  ) => {
    const s = opts.size;
    const fontOf = (r: Run) => (r.code ? mono(!!r.bold || !!opts.bold, !!r.italic !== !!opts.italic) : font(opts.family, !!r.bold || !!opts.bold, !!r.italic !== !!opts.italic));
    const lines = wrapRuns(fonts, runs.map((r) => ({ ...r, text: fillVars(r.text, ctx.vars) })), fontOf, s, innerW - opts.left);
    const lh = s * LINE_HEIGHT;
    const base = font(opts.family, !!opts.bold, !!opts.italic);
    // No lone first line at the bottom of a page; a heading stays with the text after it.
    need(lh * Math.min(lines.length, 2) + (opts.keep ?? 0));
    lines.forEach((line, n) => {
      need(lh);
      const top = y;
      const baseline = y + fonts.ascent(base, s) + (lh - s * 1.15) / 2;
      if (n === 0 && opts.marker) {
        const mw = fonts.width(base, s, opts.marker);
        items.push({ type: 'text', x: m.left + opts.left - mw - s * 0.45, y: baseline, text: opts.marker, font: base, size: s, role: opts.role });
      }
      for (const seg of line) if (seg.text.trim()) items.push({ type: 'text', x: m.left + opts.left + seg.x, y: baseline, text: seg.text, font: seg.font, size: s, role: opts.role });
      y += lh;
      if (opts.bar) items.push({ type: 'rule', x1: m.left + s * 0.3, y1: top, x2: m.left + s * 0.3, y2: y, width: 1.2 });
    });
  };

  const headingFamily = ctx.headingFamily ?? ctx.family;
  let prev: Block['type'] | null = null;
  for (const b of blocks) {
    switch (b.type) {
      case 'pagebreak':
        if (!atTop()) newPage();
        break;
      case 'heading': {
        const s = size * HEADING_SIZES[b.level - 1];
        gap(prev === 'heading' ? s * 0.3 : s * 0.9);
        paragraph(b.runs, { size: s, family: headingFamily, bold: true, left: 0, role: 'title', keep: size * LINE_HEIGHT * 2 });
        y += s * 0.3;
        break;
      }
      case 'paragraph':
        gap(size * 0.6);
        paragraph(b.runs, { size, family: ctx.family, left: 0, role: 'lyrics' });
        break;
      case 'item':
        gap(prev === 'item' ? size * 0.2 : size * 0.6);
        paragraph(b.runs, { size, family: ctx.family, left: size * 1.6 * (b.depth + 1), role: 'lyrics', marker: b.marker });
        break;
      case 'quote':
        gap(prev === 'quote' ? size * 0.3 : size * 0.6);
        paragraph(b.runs, { size, family: ctx.family, italic: true, left: size * 1.3, role: 'comment', bar: true });
        break;
      case 'code': {
        gap(size * 0.6);
        const s = size * 0.9;
        const f = mono();
        const lh = s * 1.3;
        // Long lines are cut to the width, between letters.
        const rows: string[] = [];
        for (const l of b.lines.length ? b.lines : ['']) {
          let row = '';
          for (const ch of l) {
            if (row && fonts.width(f, s, row + ch) > innerW - s) {
              rows.push(row);
              row = '';
            }
            row += ch;
          }
          rows.push(row);
        }
        for (const r of rows) {
          need(lh);
          if (r.trim()) items.push({ type: 'text', x: m.left + s, y: y + fonts.ascent(f, s), text: r, font: f, size: s, role: 'lyrics' });
          y += lh;
        }
        break;
      }
      case 'rule':
        gap(size * 0.8);
        need(1);
        items.push({ type: 'rule', x1: m.left, y1: y, x2: m.left + innerW, y2: y, width: 0.8 });
        y += size * 0.8;
        break;
      case 'image': {
        const sz = ctx.imageSizes[b.src];
        gap(size * 0.6);
        if (!sz) {
          // Shown, so that it is noticed and fixed before printing.
          const s = size * 0.85;
          const f = font(ctx.family, false, true);
          const h = s * 4;
          need(h);
          items.push({ type: 'rect', x: m.left, y, width: innerW, height: h, radius: 4, lineWidth: 0.6 });
          const [line] = wrapRuns(fonts, [{ text: (ctx.missingImage ?? 'Image not found: {src}').replace('{src}', b.src) }], () => f, s, innerW - s * 2);
          const text = line.map((x) => x.text).join('');
          items.push({ type: 'text', x: m.left + s, y: y + h / 2 + fonts.ascent(f, s) / 2 - s * 0.1, text, font: f, size: s, role: 'comment' });
          y += h;
          break;
        }
        const maxH = height - m.top - m.bottom;
        let k = Math.min(innerW / sz.width, maxH / sz.height);
        // Too tall for what is left of the page: on the next page, unless shrinking it to
        // the space left keeps at least two thirds of its size.
        if (y + sz.height * k > bottom && !atTop()) {
          const fit = (bottom - y) / sz.height;
          if (fit >= k * 0.67) k = fit;
          else newPage();
        }
        const w = sz.width * k;
        const h = sz.height * k;
        items.push({ type: 'image', x: m.left + (innerW - w) / 2, y, width: w, height: h, src: b.src });
        y += h;
        break;
      }
    }
    prev = b.type;
  }
  return { pages, end: y };
}

/** Starter text for a new Markdown page. */
export function starterMarkdown(lang: 'en' | 'it'): string {
  return lang === 'it'
    ? '# Titolo\n\nScrivi qui il testo. Una riga vuota separa i paragrafi; **grassetto**, *corsivo*.\n\n## Sottotitolo\n\n- un elenco\n- di punti\n\n> Una citazione.\n'
    : '# Title\n\nWrite the text here. A blank line separates paragraphs; **bold**, *italic*.\n\n## Subtitle\n\n- a list\n- of points\n\n> A quote.\n';
}
