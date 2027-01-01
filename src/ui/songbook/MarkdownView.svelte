<script lang="ts">
  // Editor for Markdown pages (.md): the text on the left, the pages it makes on the
  // right, laid out as a songbook prints them (in its font, on as many pages as needed).
  import { onDestroy } from 'svelte';
  import { openFile } from '../workspace/saves.svelte';
  import { fontFamily, type FontRegistry } from '../../core/assets/fonts';
  import { impose, PAGE_SIZES, type PageSizeName } from '../../core/print/impose';
  import { DEFAULT_STYLE } from '../../core/song/layout';
  import { layoutMarkdown, loadMarkdownImages, parseMarkdown, type Block } from '../../core/songbook/markdown';
  import { ImageUrls } from '../app/fonts.svelte';
  import { t } from '../app/i18n.svelte';
  import Help from '../components/Help.svelte';
  import Preview from '../components/Preview.svelte';
  import Splitter from '../components/Splitter.svelte';
  import type { Workspace } from '../workspace/workspace';

  let { workspace, path, fonts, files }: { workspace: Workspace; path: string; fonts: FontRegistry; files: string[] } = $props();

  let text = $state<string | null>(null);
  let savedText = $state('');
  let page: PageSizeName = $state('A5');
  let previewTitle = $state('Canzoniere');
  const images = new ImageUrls((p) => workspace.readBytes(p));

  $effect(() => {
    workspace.readText(path).then((t) => {
      savedText = t;
      // Changes recovered from the last session, still unsaved.
      text = openFile.take(path) ?? t;
    });
  });

  // Saved when the user asks (Save, ⌘S in the app).
  $effect(() => openFile.attach(workspace.location, path, save));
  $effect(() => {
    if (text !== null) openFile.changed(text !== savedText ? text : null);
  });
  async function save() {
    if (text === null) return;
    const out = text;
    await workspace.writeText(path, out);
    savedText = out;
  }

  // Laid out shortly after typing stops, so long texts stay responsive.
  let blocks = $state(parseMarkdown(''));
  let timer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(timer));
  $effect(() => {
    const src = text;
    if (src === null) return;
    clearTimeout(timer);
    timer = setTimeout(() => (blocks = parseMarkdown(src)), 150);
  });

  // Images, found (next to the page, at the top of the workspace, or in images/) and
  // measured; laid out once known. Reloaded when files change, e.g. an image is imported.
  let shown = $state<{ blocks: Block[]; sizes: Record<string, { width: number; height: number }>; missing: string[] } | null>(null);
  $effect(() => {
    const b = blocks;
    void files;
    let stale = false;
    loadMarkdownImages(b, path, (p) => workspace.readBytes(p)).then((r) => {
      if (!stale) shown = { blocks: r.blocks, sizes: r.imageSizes, missing: r.missing };
    });
    return () => (stale = true);
  });

  const pages = $derived(
    layoutMarkdown(shown?.blocks ?? blocks, {
      fonts,
      ...PAGE_SIZES[page],
      margin: DEFAULT_STYLE.margin,
      family: fontFamily(DEFAULT_STYLE.lyrics.font),
      headingFamily: fontFamily(DEFAULT_STYLE.title.font),
      size: DEFAULT_STYLE.lyrics.size,
      vars: { title: previewTitle },
      imageSizes: shown?.sizes ?? {},
      missingImage: t('md.imageMissing'),
    }),
  );
  const sheets = $derived(impose(pages, { kind: 'single' }));
</script>

{#if text !== null}
  <div class="md-view">
    <section class="edit-pane">
      <div class="head">
        <span class="heading">{t('md.text')}</span>
        <Help width={320}>
          <p class="syntax-intro">{t('md.help')}</p>
          <pre class="syntax">{t('md.syntax')}</pre>
        </Help>
      </div>
      {#if shown?.missing.length}
        <p class="missing">{t('md.imagesMissing', { files: shown.missing.join(', '), dir: path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '' })}</p>
      {/if}
      <textarea class="source" bind:value={text} spellcheck="true" aria-label={t('md.text')}></textarea>
    </section>
    <Splitter name="page" min={[420, 380]} />
    <section class="preview-pane">
      <div class="toolbar">
        <label>{t('opt.page')} <select bind:value={page}>{#each Object.keys(PAGE_SIZES) as p (p)}<option value={p}>{p}</option>{/each}</select></label>
        <label>{t('page.previewTitle')} <input bind:value={previewTitle} /></label>
        <span class="info">{t('md.pages', { n: pages.length })}</span>
      </div>
      <div class="preview-scroll">
        <Preview {sheets} imageUrl={(src) => images.get(src)} />
      </div>
    </section>
  </div>
{/if}

<style>
  .md-view {
    display: grid;
    grid-template-columns: minmax(420px, var(--edit, 1fr)) 0 minmax(380px, var(--preview, 1fr));
    height: 100%;
    min-height: 0;
  }
  section {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }
  .edit-pane {
    border-right: 1px solid var(--line);
    padding: 12px 16px 16px;
    gap: 8px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .heading {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .syntax-intro {
    margin: 0 0 6px;
  }
  .syntax {
    margin: 0;
    font: 12px/1.5 ui-monospace, Menlo, monospace;
    white-space: pre-wrap;
  }
  .missing {
    margin: 0;
    padding: 6px 10px;
    border-radius: 6px;
    background: color-mix(in srgb, #b3261e 12%, var(--bg));
    color: var(--fg);
    font-size: 13px;
  }
  .source {
    flex: 1;
    min-height: 0;
    width: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: 14px/1.55 ui-monospace, Menlo, monospace;
    resize: none;
  }
  input,
  select {
    font: inherit;
    padding: 3px 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--bg);
    color: var(--fg);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    padding: 10px 16px;
    border-bottom: 1px solid var(--line);
    font-size: 13px;
  }
  .info {
    color: var(--muted);
    font-size: 12px;
  }
  .preview-scroll {
    overflow: auto;
    flex: 1;
    min-height: 0;
    background: var(--canvas);
  }
  /* Narrow editor area (phones, tablets, small windows): one pane at a time, switched from the top bar. */
  @container main (max-width: 900px) {
    .md-view {
      grid-template-columns: minmax(0, 1fr);
    }
    .edit-pane {
      border-right: none;
    }
    :global(main:not([data-pane='preview'])) .preview-pane,
    :global(main[data-pane='preview']) .edit-pane {
      display: none;
    }
  }
</style>
