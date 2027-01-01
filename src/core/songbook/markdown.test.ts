import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUNDLED_FONTS, FontRegistry } from '../assets/fonts';
import type { TextItem } from '../print/display';
import { PAGE_SIZES } from '../print/impose';
import { DEFAULT_STYLE } from '../song/layout';
import { imageCandidates, layoutMarkdown, loadMarkdownImages, parseInline, parseMarkdown } from './markdown';
import { buildSongbook, parseSongbook, songbookFiles } from './songbook';

const fonts = new FontRegistry();
for (const id of BUNDLED_FONTS) fonts.add(id, new Uint8Array(readFileSync(join(__dirname, '../../../public/fonts', id + '.ttf'))));

const ctx = {
  fonts,
  ...PAGE_SIZES.A5,
  margin: DEFAULT_STYLE.margin,
  family: 'LiberationSerif',
  size: 11,
  vars: { title: 'Canzoniere' },
  imageSizes: {},
};
const texts = (items: { type: string }[]) => items.filter((i): i is TextItem => i.type === 'text');

describe('markdown inline', () => {
  it('reads bold, italic, code and links', () => {
    expect(parseInline('a **b** *c* ***d*** `e` [f](http://x)')).toEqual([
      { text: 'a ' },
      { text: 'b', bold: true },
      { text: ' ' },
      { text: 'c', italic: true },
      { text: ' ' },
      { text: 'd', bold: true, italic: true },
      { text: ' ' },
      { text: 'e', code: true },
      { text: ' ' },
      { text: 'f' },
    ]);
  });

  it('keeps lone stars, snake_case and escapes as written', () => {
    expect(parseInline('5 * 3 and snake_case_name \\*x\\* &amp;')).toEqual([{ text: '5 * 3 and snake_case_name *x* &' }]);
  });
});

describe('markdown blocks', () => {
  it('reads headings, paragraphs, lists, quotes, code, rules, images and page breaks', () => {
    const src = [
      '---',
      'author: me',
      '---',
      '# Title',
      '',
      'One line',
      'continued.',
      '',
      'Sub',
      '---',
      '',
      '- a',
      '  - b',
      '- c',
      '',
      '3. three',
      '4. four',
      '',
      '> quoted',
      '> text',
      '',
      '```',
      'code  here',
      '```',
      '',
      '***',
      '![Logo](images/logo.png)',
      '\\newpage',
    ].join('\n');
    expect(parseMarkdown(src)).toEqual([
      { type: 'heading', level: 1, runs: [{ text: 'Title' }] },
      { type: 'paragraph', runs: [{ text: 'One line continued.' }] },
      { type: 'heading', level: 2, runs: [{ text: 'Sub' }] },
      { type: 'item', marker: '•', depth: 0, runs: [{ text: 'a' }] },
      { type: 'item', marker: '◦', depth: 1, runs: [{ text: 'b' }] },
      { type: 'item', marker: '•', depth: 0, runs: [{ text: 'c' }] },
      { type: 'item', marker: '3.', depth: 0, runs: [{ text: 'three' }] },
      { type: 'item', marker: '4.', depth: 0, runs: [{ text: 'four' }] },
      { type: 'quote', runs: [{ text: 'quoted text' }] },
      { type: 'code', lines: ['code  here'] },
      { type: 'rule' },
      { type: 'image', alt: 'Logo', src: 'images/logo.png' },
      { type: 'pagebreak' },
    ]);
  });

  it('keeps hard line breaks', () => {
    expect(parseMarkdown('one  \ntwo\\\nthree')).toEqual([{ type: 'paragraph', runs: [{ text: 'one\ntwo\nthree' }] }]);
  });
});

describe('markdown layout', () => {
  it('wraps text within the margins, in bold and italic where marked', () => {
    const [page] = layoutMarkdown(parseMarkdown('Some **bold** and *italic* words. '.repeat(10)), ctx);
    const items = texts(page.items);
    const right = ctx.width - ctx.margin.right;
    for (const it of items) expect(it.x + fonts.width(it.font, it.size, it.text)).toBeLessThanOrEqual(right + 0.01);
    expect(new Set(items.map((i) => i.y)).size).toBeGreaterThan(2);
    expect(items.some((i) => i.font === 'LiberationSerif-Bold' && i.text === 'bold')).toBe(true);
    expect(items.some((i) => i.font === 'LiberationSerif-Italic')).toBe(true);
  });

  it('flows long text onto more pages, and breaks pages where asked', () => {
    const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} with a few words in it.`).join('\n\n');
    const pages = layoutMarkdown(parseMarkdown(long), ctx);
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) for (const it of texts(p.items)) expect(it.y).toBeLessThanOrEqual(ctx.height - ctx.margin.bottom);
    expect(layoutMarkdown(parseMarkdown('A\n\n\\newpage\n\nB'), ctx)).toHaveLength(2);
    expect(layoutMarkdown([], ctx)).toHaveLength(1);
  });

  it('does not leave a heading alone at the bottom of a page', () => {
    const filler = Array.from({ length: 24 }, () => 'Line of text.').join('  \n');
    const pages = layoutMarkdown(parseMarkdown(`${filler}\n\n# Heading\n\nText after.`), ctx);
    const heading = pages.findIndex((p) => texts(p.items).some((i) => i.text === 'Heading'));
    expect(texts(pages[heading].items).some((i) => i.text === 'Text after.')).toBe(true);
  });

  it('fills placeholders', () => {
    const [page] = layoutMarkdown(parseMarkdown('# {{title}}'), ctx);
    expect(texts(page.items)[0].text).toBe('Canzoniere');
  });
});

describe('markdown images', () => {
  it('looks next to the page, then from the songbook, then in images/', () => {
    expect(imageCandidates('pages/a.md', '1-traccia.png')).toEqual(['pages/1-traccia.png', '1-traccia.png', 'images/1-traccia.png']);
    expect(imageCandidates('pages/a.md', '../images/x%20y.png')).toEqual(['images/x y.png', '../images/x y.png']);
    expect(imageCandidates('pages/a.md', '/Users/me/Campo invernale/p.png')).toEqual(['images/p.png']);
    expect(imageCandidates('pages/a.md', 'https://example.com/p.png')).toEqual([]);
  });

  it('finds an image next to the page and draws it from there', async () => {
    const png = readFileSync(join(__dirname, '../../../public/narwhal-logo-256.png'));
    const files: Record<string, Uint8Array> = { 'pages/pic.png': new Uint8Array(png) };
    const r = await loadMarkdownImages(parseMarkdown('![x](pic.png)\n\n![y](gone.png)'), 'pages/a.md', async (p) => {
      if (!files[p]) throw new Error('not found');
      return files[p];
    });
    expect(r.missing).toEqual(['gone.png']);
    const [page] = layoutMarkdown(r.blocks, { ...ctx, imageSizes: r.imageSizes });
    expect(page.items.find((i) => i.type === 'image')).toMatchObject({ src: 'pages/pic.png' });
    expect(texts(page.items).map((i) => i.text)).toEqual(['Image not found: gone.png']);
  });
});

describe('markdown in songbooks', () => {
  const ws: Record<string, string> = {
    'book.songbook.yaml': 'title: B\npage: A5\nimposition: single\ncontents:\n  - page: pages/intro.md\n    page_number: true\n',
    'pages/intro.md': '# Intro\n\n![x](images/pic.png)\n\nText.',
    'images/pic.png': '',
  };

  it('lays out a .md page in the songbook', async () => {
    const built = await buildSongbook(parseSongbook(ws['book.songbook.yaml']), fonts, {
      readText: async (p) => ws[p],
      readBytes: async () => {
        throw new Error('no image');
      },
    });
    expect(built.pages).toHaveLength(1);
    expect(texts(built.pages[0].items).map((i) => i.text)).toEqual(['Intro', 'Image not found: images/pic.png', 'Text.', '1']);
    expect(built.warnings).toEqual(['pages/intro.md: images/pic.png: image not found']);
  });

  it('lists the images a .md page shows', async () => {
    const r = await songbookFiles('book.songbook.yaml', Object.keys(ws), async (p) => ws[p]);
    expect(r.files.sort()).toEqual(['book.songbook.yaml', 'images/pic.png', 'pages/intro.md']);
  });
});

describe('markdown elements in pages', () => {
  it('lays out Markdown as tall as it needs, and the next element below it', async () => {
    const { layoutPage, pageImages } = await import('./pages');
    const page = {
      elements: [
        { markdown: '## Passo 1\n\n- **Io**\n- Gli altri\n\n![](images/x.png)', font: 'LiberationSans', size: 12, margin: 10 },
        { text: 'After' },
      ],
    };
    expect(pageImages(page)).toEqual(['images/x.png']);
    const laid = layoutPage(page, { fonts, ...PAGE_SIZES.A5, defaultMargin: 28, defaultFont: 'LiberationSerif-Regular', vars: { title: 'T' }, imageSizes: {} });
    const items = texts(laid.items);
    expect(items.find((i) => i.text === 'Passo 1')).toMatchObject({ font: 'LiberationSans-Bold', x: 28 });
    expect(items.find((i) => i.text === 'Io')?.font).toBe('LiberationSans-Bold');
    const after = items.find((i) => i.text === 'After')!;
    expect(after.y).toBeGreaterThan(Math.max(...items.filter((i) => i !== after).map((i) => i.y)));
    expect(laid.bounds[0]).toMatchObject({ kind: 'markdown', y: 38 });
    expect(laid.bounds[1].y).toBeCloseTo(laid.bounds[0].y + laid.bounds[0].height);
  });

  it('brings the fonts of a Markdown element in a songbook .zip', async () => {
    const ws: Record<string, string> = {
      'b.songbook.yaml': 'title: B\ncontents:\n  - page: pages/p.page.yaml\n',
      'pages/p.page.yaml': 'elements:\n  - markdown: "# Hi"\n    font: Fancy\n',
      'fonts/Fancy-Regular.ttf': '',
      'fonts/Fancy-Bold.ttf': '',
      'fonts/Other-Regular.ttf': '',
    };
    const r = await songbookFiles('b.songbook.yaml', Object.keys(ws), async (p) => ws[p]);
    expect(r.files.sort()).toEqual(['b.songbook.yaml', 'fonts/Fancy-Bold.ttf', 'fonts/Fancy-Regular.ttf', 'pages/p.page.yaml']);
  });
});
