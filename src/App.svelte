<script lang="ts">
  import { getMeta, parseSong } from './core/song/chordpro';
  import { isFontFile, type FontRegistry } from './core/assets/fonts';
  import { slugify } from './core/import';
  import { serializePage, starterTemplate } from './core/songbook/pages';
  import { defaultSongbook, parseSongbook, serializeSongbook } from './core/songbook/songbook';
  import { tick } from 'svelte';
  import { loadFonts, localFontsSupported, offerInstalledFonts } from './ui/app/fonts.svelte';
  import { deleteFiles, renameFile, renameSong, renameSongbook, songbookIndex } from './ui/workspace/fileops';
  import { openFile } from './ui/workspace/saves.svelte';
  import BookView from './ui/songbook/BookView.svelte';
  import ChordLibraryView from './ui/chords/ChordLibraryView.svelte';
  import { compareLibraries, LIBRARY_DIR, LIBRARY_EXT, mergeLibraries, parseLibrary, serializeLibrary, shapesNotation, shapeFor } from './core/chords/diagrams';
  import { chordLibraries, importedLibraryPath, libraryName, libraryRenamed, readChordLibrary, writeDefaultLibrary } from './ui/chords/libraries';
  import Help from './ui/components/Help.svelte';
  import Tour from './ui/app/Tour.svelte';
  import { openTitle } from './ui/app/title.svelte';
  import { i18n, LANGS, setLang, t, type Lang } from './ui/app/i18n.svelte';
  import ImportDialog from './ui/import/ImportDialog.svelte';
  import PageView from './ui/songbook/PageView.svelte';
  import MarkdownView from './ui/songbook/MarkdownView.svelte';
  import SongView from './ui/song/SongView.svelte';
  import { BrowserWorkspace } from './ui/workspace/browser';
  import { errorText, readAbsoluteFiles, tiny, TinyWorkspace, type UpdateInfo } from './ui/workspace/desktop';
  import { EXAMPLE_BOOK, exampleFiles } from './ui/workspace/examples';
  import { pickLocalFiles, saveFile, zipSongbook, zipWorkspace } from './ui/workspace/files';
  import { BrowserFolderWorkspace } from './ui/workspace/folder';
  import { pickFolder, recentFolders, type RecentFolder } from './ui/workspace/recent';
  import { copyWorkspace, isChordLibrary, isMarkdown, isPage, isSong, isSongbook, NoWorkspace, type Workspace } from './ui/workspace/workspace';

  let fonts = $state<FontRegistry | null>(null);
  let workspace: Workspace = $state(new NoWorkspace());
  const ready = $derived(!(workspace instanceof NoWorkspace));
  let files: string[] = $state([]);
  let titles: Record<string, string> = $state({});
  let current = $state<string | null>(null);
  let filter = $state('');
  /** For each song or page, the songbooks that include it. */
  let usedIn: Record<string, string[]> = $state({});
  /** Show only songs and pages that no songbook includes. */
  let onlyUnused = $state(false);
  /** Selection mode, to delete several songs and pages at once. */
  let selecting = $state(false);
  let selected: string[] = $state([]);
  /** Narrow screens: the sidebar is a drawer, and editors show one pane at a time. */
  let navOpen = $state(false);
  let pane: 'edit' | 'preview' = $state('edit');
  $effect(() => {
    void current;
    navOpen = false;
    pane = 'edit';
  });
  $effect(() => {
    if (importing) navOpen = false;
  });
  let error = $state('');
  let importing = $state(false);
  // The welcome tutorial: by itself at the first launch, then from the Tutorial button.
  const TOUR_KEY = 'narwhal:tourSeen';
  let touring = $state(false);
  let tourOffered = false;
  $effect(() => {
    if (!ready || !fonts || tourOffered) return;
    tourOffered = true;
    try {
      if (localStorage.getItem(TOUR_KEY)) return;
      localStorage.setItem(TOUR_KEY, '1');
    } catch {
      return; // without storage it would come back at every launch
    }
    touring = true;
  });
  let importDialog = $state<{ addFiles: (list: { name: string; bytes: Uint8Array }[]) => Promise<void> }>();
  /** Files opened with the desktop app from Finder or the Dock, waiting for the import dialog. */
  let opened: { name: string; bytes: Uint8Array }[] = $state([]);
  tiny()?.app.onOpenFiles?.(async (paths) => {
    try {
      opened.push(...(await readAbsoluteFiles(paths)));
      importing = true;
    } catch (e) {
      error = t('error.op', { msg: (e as Error).message });
    }
  });
  // The dialog appears once the workspace and its fonts are ready (files can arrive at launch).
  $effect(() => {
    if (importDialog && opened.length) importDialog.addFiles(opened.splice(0));
  });
  let menu = $state<{ path: string; x: number; y: number } | null>(null);
  let fontKey = '';

  async function refreshIndex() {
    usedIn = await songbookIndex(workspace, files);
  }

  /** Read the title of a song or songbook, shown in the sidebar in place of its file name. */
  function loadTitle(f: string) {
    workspace
      .readText(f)
      .then((text) => (titles[f] = isSong(f) ? getMeta(parseSong(text), 'title') || f.split('/').pop()! : parseSongbook(text).title))
      .catch(() => {});
  }

  async function refresh() {
    files = await workspace.list();
    selected = selected.filter((f) => files.includes(f));
    refreshIndex();
    for (const f of files.filter((f) => isSong(f) || isSongbook(f))) loadTitle(f);
    // Reload fonts when the workspace's font files change.
    const key = workspace.name + '|' + files.filter(isFontFile).join('|');
    if (key !== fontKey) {
      fontKey = key;
      try {
        const r = await loadFonts(workspace, files);
        useFonts(r.fonts);
        // Keep any other error on screen (e.g. storage not responding at startup).
        if (r.errors.length) error = r.errors.join('; ');
        if (await offerInstalledFonts(r.fonts)) installedFonts = true;
        if (fontsFrom === r.fonts) fonts = r.fonts.copy();
      } catch (e) {
        error = t('app.fontsError', { msg: (e as Error).message });
      }
    }
  }

  /** The registry the editors use; installed fonts loading later refresh them. */
  let fontsFrom: FontRegistry | null = null;
  function useFonts(reg: FontRegistry) {
    fontsFrom = reg;
    fonts = reg;
    reg.listen(
      () => {
        if (fontsFrom === reg) fonts = reg.copy();
      },
      (id, e) => (error = t('font.loadError', { name: id, msg: e.message })),
    );
  }

  /** Installed fonts are offered (always in the desktop app; in Chrome and Edge, once allowed). */
  let installedFonts = $state(false);
  async function allowInstalledFonts() {
    if (!fontsFrom) return;
    try {
      if (await offerInstalledFonts(fontsFrom, true)) {
        installedFonts = true;
        fonts = fontsFrom.copy();
      }
    } catch (e) {
      error = t('font.denied', { msg: (e as Error).message });
    }
  }

  $effect(() => {
    void workspace;
    current = null;
    titles = {};
    refresh();
  });

  let notice = $state('');
  const canUseFolders = !!tiny() || BrowserFolderWorkspace.supported();

  // Any other failed operation (e.g. creating a file) is shown too, not only logged.
  window.addEventListener('unhandledrejection', (e) => (error = t('error.op', { msg: (e.reason as Error)?.message ?? String(e.reason) })));

  // Browser storage, and the backup reminder that goes with it.
  let browserWs: BrowserWorkspace | null = null;
  let backup = $state({ lastChange: 0, lastBackup: 0 });
  let storageProtected = $state(false);
  /** Folder used last time in this browser, waiting for the user's permission to reopen it. */
  let rememberedFolder = $state<Awaited<ReturnType<typeof BrowserFolderWorkspace.remembered>>>(null);

  /** Work in a browser workspace (the browser's storage, or memory only). */
  function adoptBrowser(ws: BrowserWorkspace) {
    browserWs = ws;
    backup = ws.backup;
    ws.onchange = (b) => (backup = b);
    ws.onprotected = () => (storageProtected = true);
    storageProtected = ws.storageProtected;
    workspace = ws;
  }

  async function useBrowserStorage() {
    if (browserWs) workspace = browserWs;
    else adoptBrowser(await BrowserWorkspace.open());
  }

  /** Resolves with 'stuck' if `p` takes longer than `ms`: some browsers never answer a storage call. */
  const orStuck = <T,>(p: Promise<T>, ms = 8000) => Promise.race([p, new Promise<'stuck'>((r) => setTimeout(() => r('stuck'), ms))]);

  // Start: the desktop app always works in a folder on disk; the website reopens the folder
  // used last time when the browser still allows it, and otherwise uses browser storage.
  // If the browser's storage does not answer, the session runs in memory and says why.
  (async () => {
    if (tiny()) {
      try {
        const r = await TinyWorkspace.start();
        workspace = r.ws;
        notice = r.notice ?? '';
        // Changes not saved when the app last closed without asking (the stock Quit, the
        // window's close button, a crash): restored, still to be saved, or discarded.
        const draft = await openFile.recover(r.ws.location);
        const list = draft && (await r.ws.list());
        if (draft && list && (list.includes(draft.path) || chordLibraries(list).includes(draft.path))) {
          const time = new Date(draft.time).toLocaleString(i18n.lang, { dateStyle: 'medium', timeStyle: 'short' });
          const restore = await tiny()!.dialog.confirm(t('app.recoverAsk', { name: draft.path.split('/').pop()! }), {
            detail: t('app.recoverDetail', { time }),
            ok: t('app.restore'),
            cancel: t('app.discard'),
          });
          if (restore) {
            await tick();
            current = draft.path;
            notice = t('app.recovered', { time });
          } else await openFile.discard();
        } else if (draft) await openFile.discard();
      } catch (e) {
        error = (e as Error).message;
      }
      return;
    }
    let step = 'indexedDB.open';
    const start = async () => {
      const h = BrowserFolderWorkspace.supported() ? await BrowserFolderWorkspace.remembered() : null;
      step = 'folder permission';
      const ws = h && (await BrowserFolderWorkspace.reopen(h, false));
      if (ws) return ws;
      rememberedFolder = h;
      return BrowserWorkspace.open((s) => (step = s));
    };
    let r: Awaited<ReturnType<typeof start>> | 'stuck' | null;
    try {
      r = await orStuck(start());
    } catch (e) {
      // A remembered folder that fails is not a reason to lose browser storage: try it.
      error = t('error.storage', { msg: (e as Error).message });
      r = await orStuck(BrowserWorkspace.open((s) => (step = s))).catch(() => null);
    }
    if (r === 'stuck') error = t('error.stuck', { step });
    if (r === 'stuck' || r === null) adoptBrowser(BrowserWorkspace.memory());
    else if (r instanceof BrowserWorkspace) adoptBrowser(r);
    else workspace = r;
  })();

  async function reopenFolder() {
    if (!rememberedFolder || !(await confirmLeave())) return;
    const ws = await BrowserFolderWorkspace.reopen(rememberedFolder, true);
    if (ws) {
      rememberedFolder = null;
      workspace = ws;
    }
  }

  async function switchToBrowser() {
    if (!(await confirmLeave())) return;
    await BrowserFolderWorkspace.forget();
    rememberedFolder = null;
    await useBrowserStorage();
  }

  /** A folder's path with the home folder as ~, which is most of its length. */
  const shortPath = (p: string) => p.replace(/^(\/Users|\/home|[A-Za-z]:\\Users)[\\/][^\\/]+/, '~');

  const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(i18n.lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const needsBackup = $derived(workspace.kind === 'browser' && backup.lastChange > backup.lastBackup);

  async function openFolder() {
    if (!(await confirmLeave())) return;
    try {
      const w = await pickFolder();
      if (w) {
        rememberedFolder = null;
        workspace = w;
      }
    } catch (e) {
      error = (e as Error).message;
    }
  }

  // Other folders worked in before, to switch back to with one click.
  let recent = $state<RecentFolder[]>([]);
  async function loadRecent() {
    const ws = workspace;
    const r = await recentFolders(ws, rememberedFolder);
    if (ws === workspace) recent = r;
  }
  $effect(() => {
    void rememberedFolder;
    if (ready) loadRecent();
  });

  async function openRecent(r: RecentFolder) {
    if (!(await confirmLeave())) return;
    try {
      const w = await r.open();
      if (w) {
        rememberedFolder = null;
        workspace = w;
      }
    } catch (e) {
      error = (e as Error).message;
      await loadRecent();
    }
  }

  async function forgetRecent(r: RecentFolder) {
    await r.forget();
    await loadRecent();
  }

  /** Copy everything into a folder on disk and continue working there. */
  async function saveAllToFolder() {
    if (!(await confirmLeave())) return;
    try {
      const target = await pickFolder();
      if (!target) return;
      const existing = await target.list();
      if (existing.length && !confirm(t('ws.copyConfirm', { name: target.name, n: existing.length }))) return;
      const open = current;
      current = null;
      await tick();
      await openFile.settle();
      const n = await copyWorkspace(workspace, target);
      if (workspace instanceof BrowserWorkspace) await workspace.markBackedUp();
      workspace = target;
      await tick();
      current = open;
      notice = t('ws.copied', { n, name: target.name });
    } catch (e) {
      error = t('error.op', { msg: (e as Error).message });
    }
  }

  async function downloadZip() {
    try {
      await openFile.settle();
      const name = workspace instanceof BrowserWorkspace ? `narwhal-backup-${new Date().toISOString().slice(0, 10)}.zip` : `${workspace.name}.zip`;
      if ((await saveFile(name, await zipWorkspace(workspace), 'application/zip')) && workspace instanceof BrowserWorkspace) await workspace.markBackedUp();
    } catch (e) {
      error = t('error.op', { msg: (e as Error).message });
    }
  }

  /** Add the example songbook, with its songs and pages, and open it. */
  async function loadExample() {
    if (!(await confirmLeave())) return;
    const entries = exampleFiles();
    const replaced = entries.filter(([p]) => files.includes(p)).length;
    if (replaced && !confirm(t('app.exampleReplace', { n: replaced }))) return;
    await withEditorsClosed(async () => {
      for (const [p, b] of entries) await workspace.writeBytes(p, b);
      return { from: '', to: null };
    });
    current = EXAMPLE_BOOK;
  }

  async function downloadBookZip(path: string) {
    menu = null;
    try {
      await openFile.settle();
      const { zip, missing } = await zipSongbook(workspace, path);
      const name = path.split('/').pop()!.replace(/\.songbook\.ya?ml$/i, '');
      if ((await saveFile(`${name}.zip`, zip, 'application/zip')) && missing.length) error = t('book.zipMissing', { files: missing.join(', ') });
    } catch (e) {
      error = t('error.op', { msg: (e as Error).message });
    }
  }

  async function saveCopy(path: string) {
    menu = null;
    await openFile.settle();
    // The copy may have been saved into the workspace folder.
    if (await saveFile(path.split('/').pop()!, await workspace.readBytes(path), 'text/plain')) await refresh();
  }

  /** A copy of a page next to it ("name copy"), opened to be changed. */
  async function duplicate(path: string) {
    menu = null;
    if (!(await confirmLeave())) return;
    await openFile.settle();
    const now = await workspace.list();
    const ext = /(\.page\.ya?ml|\.[^./]+)$/i.exec(path)?.[0] ?? '';
    const base = `${path.slice(0, path.length - ext.length)} ${t('menu.copySuffix')}`;
    let to = base + ext;
    for (let n = 2; now.includes(to); n++) to = `${base} ${n}${ext}`;
    await workspace.writeBytes(to, await workspace.readBytes(path));
    await refresh();
    current = to;
  }

  // Back in the app: the folder may have changed meanwhile (Finder, another app, a file
  // saved into it), so list it again, and refresh if it did.
  async function checkFolder() {
    if (!ready || workspace.kind !== 'folder') return;
    const now = await workspace.list().catch(() => null);
    if (now && (now.length !== files.length || now.some((f, i) => f !== files[i]))) await refresh();
  }

  /** Export a chord library, also the default one before its file is written. */
  async function exportLibrary(path: string) {
    menu = null;
    await openFile.settle();
    const { shapes } = await readChordLibrary(workspace, path);
    await saveFile(path.split('/').pop()!, new TextEncoder().encode(serializeLibrary(shapes)), 'text/plain');
  }

  /**
   * Add the chords of ChordPro files (an exported chord library, or songs with {define}
   * lines) to a chord library: new ones are added; those it has with another shape
   * replace them if the user agrees.
   */
  async function importChords(path: string) {
    menu = null;
    const picked = await pickLocalFiles(['cho', 'chordpro', 'chopro', 'crd', 'pro', 'txt'], true);
    if (!picked.length) return;
    const incoming = picked.flatMap((f) => parseLibrary(new TextDecoder().decode(f.bytes)));
    if (!incoming.length) {
      error = t('lib.importNone', { files: picked.map((f) => f.name).join(', ') });
      return;
    }
    // The library view, if open, closes while the file changes, saving its edits first.
    await withEditorsClosed(async () => {
      const library = (await readChordLibrary(workspace, path)).shapes;
      const notation = shapesNotation(library);
      const { added, changed, same } = compareLibraries(library, incoming.map((s) => shapeFor(s, notation)));
      const replace = changed.length > 0 && confirm(t('lib.importReplace', { n: changed.length, names: changed.map((s) => s.name).join(', ') }));
      if (added.length || replace) await workspace.writeText(path, serializeLibrary(mergeLibraries(library, incoming, replace)));
      notice = t('lib.imported', { added: added.length, replaced: replace ? changed.length : 0, kept: same.length + (replace ? 0 : changed.length) });
      return { from: '', to: null };
    });
  }

  function uniqueName(base: string, ext: string) {
    let name = `${base}${ext}`;
    for (let i = 2; files.includes(name); i++) name = `${base}-${i}${ext}`;
    return name;
  }

  async function newSong() {
    if (!(await confirmLeave())) return;
    const title = prompt(t('prompt.songTitle'), t('prompt.songTitleDefault'));
    if (!title) return;
    const name = uniqueName(`songs/${slugify(title)}`, '.cho');
    await workspace.writeText(name, `{title: ${title}}\n\n${t('song.newLyrics')}\n`);
    await refresh();
    current = name;
  }

  async function newBook() {
    if (!(await confirmLeave())) return;
    const title = prompt(t('prompt.bookTitle'), t('prompt.bookTitleDefault'));
    if (!title) return;
    const name = uniqueName(title.replace(/[/\\:]/g, '-'), '.songbook.yaml');
    const book = { ...defaultSongbook(), title, notation: (i18n.lang === 'it' ? 'italian' : 'english') as 'italian' | 'english', contents: [{ toc: t('book.indexTitle') }] };
    await workspace.writeText(name, serializeSongbook(book));
    await refresh();
    current = name;
  }

  async function newPage() {
    if (!(await confirmLeave())) return;
    const title = prompt(t('prompt.pageName'), t('prompt.pageNameDefault'));
    if (!title) return;
    const name = uniqueName(`pages/${slugify(title)}`, '.page.yaml');
    await workspace.writeText(name, serializePage(starterTemplate('cover', i18n.lang)));
    await refresh();
    current = name;
  }

  /**
   * Chord library files from elsewhere (exported from another workspace, or any ChordPro
   * file of {define} lines), each added as a library under its own name through the import
   * dialog, which shows them before writing them.
   */
  async function importLibraries() {
    const picked = await pickLocalFiles(['cho', 'chordpro', 'chopro', 'crd', 'pro', 'txt'], true);
    const libraries = picked.filter((f) => parseLibrary(new TextDecoder().decode(f.bytes)).length);
    const none = picked.filter((f) => !libraries.includes(f));
    if (none.length) error = t('lib.importNone', { files: none.map((f) => f.name).join(', ') });
    if (!libraries.length) return;
    // Named as libraries, so that the dialog doesn't take them for songs.
    opened.push(...libraries.map((f) => ({ ...f, name: importedLibraryPath(f.name).split('/').pop()! })));
    importing = true;
  }

  /** A new chord library, empty: chords are added in it or imported from the sidebar menu. */
  async function newLibrary() {
    if (!(await confirmLeave())) return;
    const title = prompt(t('prompt.libraryName'), t('prompt.libraryNameDefault'));
    if (!title) return;
    const name = uniqueName(`${LIBRARY_DIR}${slugify(title)}`, LIBRARY_EXT);
    await workspace.writeText(name, serializeLibrary([]));
    await refresh();
    current = name;
  }

  const unused = (f: string) => !usedIn[f]?.length;
  const songs = $derived(
    files
      .filter(isSong)
      .filter((f) => !filter || (titles[f] ?? f).toLowerCase().includes(filter.toLowerCase()))
      .filter((f) => !onlyUnused || unused(f))
      .sort((a, b) => (titles[a] ?? a).localeCompare(titles[b] ?? b)),
  );
  const books = $derived(files.filter(isSongbook).sort((a, b) => label(a).localeCompare(label(b))));
  const pages = $derived(files.filter((f) => isPage(f) || isMarkdown(f)).filter((f) => !onlyUnused || unused(f)));
  const unusedCount = $derived(files.filter((f) => (isSong(f) || isPage(f) || isMarkdown(f)) && unused(f)).length);
  /** The songbook open in the editor, whose songs and pages are marked in the sidebar. */
  const openBook = $derived(current && isSongbook(current) ? current : null);
  const baseName = (f: string) => f.split('/').pop()!.replace(/\.(songbook|page)\.ya?ml$|\.(md|markdown)$/i, '');
  /** The name a file is shown by: a song's or songbook's title, else its file name. */
  const label = (f: string) => (isSong(f) || isSongbook(f) ? titles[f] || baseName(f) : isChordLibrary(f) ? libraryName(f) : baseName(f));
  const libraries = $derived(chordLibraries(files));

  function openMenu(path: string, e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu = { path, x: e.type === 'contextmenu' ? e.clientX : r.right - 4, y: e.type === 'contextmenu' ? e.clientY : r.bottom };
  }

  /**
   * Close the open editor (saving pending changes) while files change on disk,
   * then reopen what was open, following a rename.
   */
  async function withEditorsClosed(op: () => Promise<{ from: string; to: string | null }>) {
    if (!(await confirmLeave())) return;
    const open = current;
    current = null;
    await tick();
    await openFile.settle();
    try {
      const { from, to } = await op();
      delete titles[from];
      await refresh();
      current = open === from ? to : open;
    } catch (e) {
      error = t('error.op', { msg: (e as Error).message });
      await refresh();
      current = open;
    }
  }

  async function rename(path: string) {
    menu = null;
    const value = prompt(isSong(path) || isSongbook(path) ? t('prompt.newTitle') : t('prompt.newName'), label(path))?.trim();
    if (value) await renameTo(path, value);
  }

  /** Rename a file (a song or songbook: its title, and its file to match), unless the name is the same. */
  async function renameTo(path: string, value: string) {
    if (!value || value === label(path)) return;
    await withEditorsClosed(async () => {
      if (isChordLibrary(path)) await writeDefaultLibrary(workspace, files, path);
      // The folder as it is now: files may have been added outside the app (e.g. "Save a
      // copy as…" into it), and the new name must not be taken.
      const now = await workspace.list();
      const to = isSong(path)
        ? await renameSong(workspace, now, path, value)
        : isSongbook(path)
          ? await renameSongbook(workspace, now, path, value)
          : await renameFile(workspace, now, path, value);
      if (isChordLibrary(path)) libraryRenamed(path, to);
      return { from: path, to };
    });
  }

  /** Delete files after a confirmation that lists, songbook by songbook, what each will lose. */
  async function remove(paths: string[]) {
    menu = null;
    if (!paths.length) return;
    await openFile.settle();
    const index = await songbookIndex(workspace, files);
    const byBook = new Map<string, string[]>();
    for (const p of paths) for (const b of index[p] ?? []) if (!paths.includes(b)) byBook.set(b, [...(byBook.get(b) ?? []), p]);
    const names = (list: string[], max: number) =>
      list.slice(0, max).map(label).join(', ') + (list.length > max ? ' ' + t('confirm.more', { n: list.length - max }) : '');
    let msg =
      paths.length === 1
        ? t('confirm.delete', { name: label(paths[0]) })
        : t('confirm.deleteMany', { n: paths.length }) + '\n' + paths.slice(0, 12).map((p) => '• ' + label(p)).join('\n') + (paths.length > 12 ? '\n' + t('confirm.more', { n: paths.length - 12 }) : '');
    if (byBook.size) {
      msg += '\n\n' + t(paths.length === 1 ? 'confirm.deleteUsed' : 'confirm.deleteManyUsed') + '\n';
      msg += [...byBook].map(([b, ps]) => '• ' + label(b) + (paths.length > 1 ? ': ' + names(ps, 6) : '')).join('\n');
    }
    if (!confirm(msg)) return;
    const open = current;
    // Unsaved changes to a deleted file are gone with it.
    if (open && paths.includes(open)) await openFile.discard();
    await withEditorsClosed(async () => {
      await deleteFiles(workspace, await workspace.list(), paths);
      for (const p of paths) delete titles[p];
      selected = [];
      selecting = false;
      return { from: open && paths.includes(open) ? open : '', to: null };
    });
  }

  function toggleSelected(f: string) {
    selected = selected.includes(f) ? selected.filter((x) => x !== f) : [...selected, f];
  }

  function stopSelecting() {
    selecting = false;
    selected = [];
  }

  /** Tooltip of a song or page in the sidebar: its name and the songbooks including it. */
  function membership(f: string, text: string) {
    const books = usedIn[f] ?? [];
    return text + '\n' + (books.length ? t('side.inBooks', { books: books.map(label).join(', ') }) : t('side.inNoBook'));
  }
  /** Open a file in the editor (null: none), once the open one's changes are saved or discarded. */
  async function go(path: string | null) {
    if (path !== current && (await confirmLeave())) current = path;
  }

  const currentName = $derived(current ? label(current) : '');
  /** The open file's name as typed in the top bar, until it is renamed. */
  let nameDraft = $state('');
  $effect(() => {
    nameDraft = currentName;
  });

  async function save() {
    try {
      await openFile.save();
    } catch (e) {
      error = t('error.save', { msg: (e as Error).message });
      throw e;
    }
  }

  // Asking what to do with unsaved changes before closing the file, or updating.
  type Answer = 'save' | 'discard' | 'cancel';
  let asking = $state<{ answer: (a: Answer) => void } | null>(null);
  function ask(): Promise<Answer> {
    asking?.answer('cancel');
    return new Promise((resolve) => {
      asking = {
        answer: (a) => {
          asking = null;
          resolve(a);
        },
      };
    });
  }

  /** True once the open file has no unsaved changes (saved or discarded), false to stay. */
  async function confirmLeave(): Promise<boolean> {
    if (!openFile.dirty) return true;
    const a = await ask();
    if (a === 'cancel') return false;
    if (a === 'discard') {
      await openFile.discard();
      return true;
    }
    return save().then(
      () => true,
      () => false,
    );
  }

  // The window's title shows whether the open file has unsaved changes.
  $effect(() => {
    const title = `${openFile.dirty ? '• ' : ''}${currentName ? `${currentName} — ` : ''}${__APP_NAME__}`;
    document.title = title;
    tiny()?.win?.setTitle(title).catch(() => {});
  });

  // Desktop menus. TinyJS has no hook to stop a quit, so the app has a Quit item of its own
  // (Safe Quit) with ⌘Q, which asks about unsaved changes first. On macOS it goes in the application
  // menu above the stock Quit, which TinyJS can't remove: the shortcut reaches ours first.
  // The stock item, the window's close button and logging out still quit at once: the
  // unsaved changes are then kept aside, and the next launch asks whether to restore them
  // (saves.svelte.ts). Windows and Linux have no application menu (TinyJS drops its items
  // there), so Quit goes in File and Check for Updates… in Help.
  $effect(() => {
    const update = tiny()?.app.update ? [{ id: 'update', label: t('update.check') }] : [];
    const quit = { id: 'quit', label: t('app.quit'), key: 'q' };
    const mac = navigator.platform.startsWith('Mac');
    tiny()
      ?.menu?.set([
        { role: 'app', standard: false, items: mac ? [...update, ...(update.length ? [{ separator: true }] : []), quit] : [] },
        { title: t('app.file'), items: [{ id: 'save', label: t('app.save'), key: 's' }, ...(mac ? [] : [{ separator: true }, quit])] },
        ...(!mac && update.length ? [{ role: 'help', items: update }] : []),
      ])
      .catch(() => {});
  });
  tiny()?.menu?.on(async (id) => {
    if (id === 'save') save().catch(() => {});
    else if (id === 'update') checkForUpdate();
    else if (id === 'quit') {
      tiny()!.win?.show();
      if (await confirmLeave()) tiny()!.quit();
    }
  });

  // Desktop: updates. TinyJS checks the update manifest at launch and once a day (tinyjs.json
  // "update") and reports a newer version with 'update-available'; the menu item Check for
  // Updates… asks at once. Installing relaunches the app, so unsaved changes are dealt with
  // first, as when quitting.
  tiny()?.api.on('update-available', (info: UpdateInfo) => offerUpdate(info));

  async function checkForUpdate() {
    const tj = tiny()!;
    const app = __APP_NAME__;
    try {
      const info = await tj.app.update!.check();
      if (info.available) await offerUpdate(info);
      else await tj.dialog.alert(t('update.none', { app }), { detail: t('update.noneDetail', { current: info.current }) });
    } catch (e) {
      await tj.dialog.alert(t('update.error', { app }), { detail: errorText(e) });
    }
  }

  let offering = false;
  async function offerUpdate({ current, latest, notes }: UpdateInfo) {
    if (offering) return;
    offering = true;
    const tj = tiny()!;
    const app = __APP_NAME__;
    try {
      const detail = t('update.detail', { current, app }) + (notes ? `\n\n${notes}` : '');
      const ok = await tj.dialog.confirm(t('update.available', { app, latest: latest ?? '' }), { detail, ok: t('update.install'), cancel: t('update.later') });
      if (!ok) return;
      tj.win?.show();
      if (!(await confirmLeave())) return;
      notice = t('update.installing', { app });
      await tj.app.update!.install();
    } catch (e) {
      notice = '';
      await tj.dialog.alert(t('update.error', { app }), { detail: errorText(e) });
    } finally {
      offering = false;
    }
  }

  // Web: the browser asks before leaving a page with unsaved changes.
  function leaving(e: BeforeUnloadEvent) {
    if (!openFile.dirty || tiny()) return;
    e.preventDefault();
    e.returnValue = '';
  }

  // Web-sized copy of assets/narwhal-logo.png (the master, also the app icon).
  const LOGO = import.meta.env.BASE_URL + 'narwhal-logo-256.png';
</script>

{#snippet item(f: string, text: string)}
  {@const member = !isSongbook(f)}
  {@const books = usedIn[f] ?? []}
  {@const pick = selecting && member}
  <li
    class:active={current === f && !pick}
    class:menu-open={menu?.path === f}
    class:unused={member && !books.length}
    class:in-open={!!openBook && books.includes(openBook)}
    class:checked={pick && selected.includes(f)}
    oncontextmenu={(e) => openMenu(f, e)}
  >
    {#if pick}<input type="checkbox" checked={selected.includes(f)} onchange={() => toggleSelected(f)} aria-label={text} />{/if}
    <button class="open" onclick={() => (pick ? toggleSelected(f) : go(f))} title={member ? membership(f, text) : text}>{text}</button>
    {#if member}<span class="books" title={membership(f, text)}>{books.length || '○'}</span>{/if}
    {#if !pick}<button class="more" title={t('menu.more')} aria-label={t('menu.more')} onclick={(e) => openMenu(f, e)}>⋯</button>{/if}
  </li>
{/snippet}

<svelte:window
  onclick={() => (menu = null)}
  onbeforeunload={leaving}
  onfocus={() => checkFolder().catch(() => {})}
  onkeydown={(e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save().catch(() => {});
      return;
    }
    if (e.key !== 'Escape') return;
    if (asking) asking.answer('cancel');
    else if (menu) menu = null;
    else if (selecting && !importing) stopSelecting();
  }}
/>

<div class="app" class:nav-open={navOpen}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  {#if navOpen}<div class="scrim" onclick={() => (navOpen = false)}></div>{/if}
  <aside>
    <div class="brand"><img src={LOGO} alt="" />{__APP_NAME__}<span class="version">v{__APP_VERSION__}</span></div>
    <div class="ws" data-tour="workspace">
      {#if ready}
        <div class="ws-card" class:browser={workspace.kind === 'browser'}>
          <div class="ws-label">
            {workspace.kind === 'browser' ? t('ws.titleBrowser') : t('ws.title')}
            <Help text={workspace.kind === 'browser' ? t('ws.browserHelp') : t('ws.folderHelp')} />
          </div>
          <div class="ws-name" title={workspace.location ?? workspace.name}>{workspace.kind === 'browser' ? '🌐' : '📁'} {workspace.name}</div>
          {#if workspace.location}<div class="ws-path" title={workspace.location}>{shortPath(workspace.location)}</div>{/if}
        </div>
        {#if workspace.kind === 'browser'}
          <p class="note warn">{workspace instanceof BrowserWorkspace && !workspace.persistent ? t('ws.memoryOnly') : t('ws.browserNote')}</p>
        {/if}
        {#if workspace instanceof BrowserWorkspace && storageProtected}
          <p class="note ok" title={t('ws.protectedHelp')}>✓ {t('ws.protected')}</p>
        {/if}
        {#if workspace.kind === 'browser'}
          <p class="note" class:warn={needsBackup}>
            {#if !backup.lastBackup}
              {t('ws.backupNever')}
            {:else if needsBackup}
              {t('ws.backupChanged', { date: fmtDate(backup.lastBackup) })}
            {:else}
              {t('ws.backupOk', { date: fmtDate(backup.lastBackup) })}
            {/if}
          </p>
        {/if}
        {#if rememberedFolder}
          <button class="wide" onclick={reopenFolder}>📁 {t('ws.reopen', { name: rememberedFolder.name })}</button>
        {/if}
        <div class="ws-actions">
          {#if canUseFolders}
            <button onclick={openFolder}>{t('ws.open')}</button>
          {/if}
          <button onclick={() => (importing = true)} disabled={!fonts}>{t('side.import')}</button>
        </div>
        {#if recent.length}
          <div class="recent">
            <div class="note">{t('ws.recent')}</div>
            <ul>
              {#each recent as r (r)}
                <li>
                  <button class="link" title={r.location} onclick={() => openRecent(r)}>📁 {r.name}</button>
                  <button class="link forget" title={t('ws.recentForget')} aria-label={t('ws.recentForget')} onclick={() => forgetRecent(r)}>×</button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
        {#if canUseFolders}
          <button class="wide" class:primary={workspace.kind === 'browser'} onclick={saveAllToFolder}>{t('ws.saveToFolder')}</button>
        {/if}
        <button class="wide" onclick={downloadZip} class:primary={needsBackup && !canUseFolders}>{t('ws.zip')}</button>
        {#if workspace.kind === 'folder' && !tiny()}
          <button class="link" onclick={switchToBrowser}>🌐 {t('ws.useBrowser')}</button>
        {/if}
      {/if}
      {#if notice}<p class="note ok">{notice}</p>{/if}
    </div>

    <div class="lists" data-tour="lists">
      <h3>{t('side.songbooks')} <button class="add" onclick={newBook} title={t('side.newSongbook')}>+</button></h3>
      <ul>
        {#each books as f (f)}{@render item(f, '📖 ' + label(f))}{/each}
      </ul>

      <div class="tools">
        <label title={t('side.onlyUnusedHelp')}><input type="checkbox" bind:checked={onlyUnused} /> {t('side.onlyUnused', { n: unusedCount })}</label>
        {#if !selecting}<button class="link" onclick={() => (selecting = true)} title={t('side.selectHelp')}>{t('side.select')}</button>{/if}
      </div>

      <h3>{t('side.pages')} <button class="add" onclick={newPage} title={t('side.newPage')}>+</button></h3>
      <ul>
        {#each pages as f (f)}{@render item(f, (isMarkdown(f) ? '📝 ' : '📄 ') + baseName(f))}{/each}
      </ul>

      <h3>
        {t('side.chords')}
        <span>
          <button class="add" onclick={importLibraries} title={t('side.importLibrary')} aria-label={t('side.importLibrary')}>⤓</button>
          <button class="add" onclick={newLibrary} title={t('side.newLibrary')}>+</button>
        </span>
      </h3>
      <ul>
        {#each libraries as f (f)}
          <li class:active={current === f} class:menu-open={menu?.path === f} oncontextmenu={(e) => openMenu(f, e)}>
            <button class="open" onclick={() => go(f)} title={libraryName(f)}>🎸 {libraryName(f)}</button>
            <button class="more" title={t('menu.more')} aria-label={t('menu.more')} onclick={(e) => openMenu(f, e)}>⋯</button>
          </li>
        {/each}
      </ul>

      <h3>{t('side.songs')} <button class="add" onclick={newSong} title={t('side.newSong')}>+</button></h3>
      <input class="filter" placeholder={t('side.search')} bind:value={filter} />
      <ul class="songs">
        {#each songs as f (f)}{@render item(f, titles[f] ?? baseName(f))}{/each}
      </ul>
    </div>

    {#if selecting}
      <div class="selection">
        <span>{t('side.selected', { n: selected.length })}</span>
        <button class="link" onclick={() => (selected = [...pages, ...songs])}>{t('side.selectAll')}</button>
        <button class="danger" disabled={!selected.length} onclick={() => remove(selected)}>{t('side.deleteSelected')}</button>
        <button onclick={stopSelecting}>{t('side.cancel')}</button>
      </div>
    {/if}

    {#if localFontsSupported() && !installedFonts}
      <button class="link installed-fonts" onclick={allowInstalledFonts}>{t('font.allow')}</button>
    {/if}
    <div class="foot">
      <label class="lang">
        {t('side.language')}
        <select value={i18n.lang} onchange={(e) => setLang(e.currentTarget.value as Lang)}>
          {#each LANGS as l (l.id)}<option value={l.id}>{l.label}</option>{/each}
        </select>
      </label>
      <button class="tour" onclick={() => (touring = true)} title={t('tour.buttonHelp')}>{t('tour.button')}</button>
    </div>
  </aside>

  <main data-pane={pane}>
    <div class="topbar" class:file={!!current}>
      <button class="nav" aria-label={t('nav.menu')} aria-expanded={navOpen} onclick={() => (navOpen = true)}>☰</button>
      <!-- The open file's title (song, songbook), or its name, edited here. -->
      <span class="title">
        {#if current && fonts}
          {@const src = openTitle.source}
          {@const path = current}
          {@const shown = src ? src.get() : nameDraft}
          <!-- As wide as its text (the hidden copy sizes it), with a pencil right after it. -->
          <label class="title-edit" title={src ? t('app.titleHelp') : t('app.renameHelp')}>
            <span class="sizer" aria-hidden="true">{shown || src?.placeholder}</span>
            <input
              class="title-field"
              size="1"
              value={shown}
              placeholder={src?.placeholder}
              aria-label={src?.placeholder ?? t('prompt.newName')}
              oninput={(e) => (src ? src.set(e.currentTarget.value) : (nameDraft = e.currentTarget.value))}
              onchange={async () => {
                if (src) return;
                await renameTo(path, nameDraft.trim());
                nameDraft = label(current ?? path);
              }}
              onkeydown={(e) => {
                if (e.key === 'Escape' && !src) nameDraft = currentName;
                if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
              }} />
            <svg class="pencil" viewBox="0 0 24 24" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" /></svg>
          </label>
        {:else}
          <span class="title-text">{current ? currentName : __APP_NAME__}</span>
        {/if}
        {#if openFile.dirty}<span class="dirty">· {t('app.unsaved')}</span>{/if}
      </span>
      {#if current && fonts}
        <button class="save" class:primary={openFile.dirty} disabled={!openFile.dirty} title={t('app.saveHelp')} onclick={() => save().catch(() => {})}>{t('app.save')}</button>
      {/if}
      {#if current && fonts && !isChordLibrary(current)}
        <div class="pane-switch" role="group">
          <button class:on={pane === 'edit'} aria-pressed={pane === 'edit'} onclick={() => (pane = 'edit')}>{t('nav.edit')}</button>
          <button class:on={pane === 'preview'} aria-pressed={pane === 'preview'} onclick={() => (pane = 'preview')}>{t('nav.preview')}</button>
        </div>
      {/if}
    </div>
    {#if error}<div class="error" role="alert">{error} <button aria-label="✕" onclick={() => (error = '')}>✕</button></div>{/if}
    {#if fonts && current && (isSong(current) || isPage(current) || isMarkdown(current)) && usedIn[current]?.length}
      <div class="used-in">
        {t('side.inBooksLabel')}
        {#each usedIn[current] as b (b)}<button onclick={() => go(b)}>📖 {label(b)}</button>{/each}
      </div>
    {/if}
    {#if !fonts}
      <div class="empty">{t('app.loading')}</div>
    {:else if current && isSong(current)}
      {#key current}
        <SongView {workspace} path={current} {fonts} {files} onsaved={refresh} />
      {/key}
    {:else if current && isSongbook(current)}
      {#key current}
        <BookView {workspace} path={current} {fonts} {files} onopen={go} onfileschanged={refresh}
          onsaved={() => {
            refreshIndex();
            loadTitle(current!);
          }} />
      {/key}
    {:else if current && isChordLibrary(current)}
      {#key current}
        <ChordLibraryView {workspace} path={current} {fonts} onsaved={refresh} />
      {/key}
    {:else if current && isMarkdown(current)}
      {#key current}
        <MarkdownView {workspace} path={current} {fonts} {files} />
      {/key}
    {:else if current && isPage(current)}
      {#key current}
        <PageView {workspace} path={current} {fonts} {files} onfileschanged={refresh} />
      {/key}
    {:else}
      <div class="empty">
        <img class="logo" src={LOGO} alt="" />
        <h1>{__APP_NAME__}</h1>
        <p>{t('app.tagline')}</p>
        <p>{t('app.pick')}</p>
        <p class="create">
          <button onclick={newBook}>+ {t('side.newSongbook')}</button>
          <button onclick={newPage}>+ {t('side.newPage')}</button>
          <button onclick={newSong}>+ {t('side.newSong')}</button>
        </p>
        <p>{t('app.exampleHint')}</p>
        <p class="create">
          <button onclick={loadExample}>📖 {t('app.loadExample')}</button>
          <button onclick={() => (touring = true)}>🧭 {t('tour.button')}</button>
        </p>
      </div>
    {/if}
  </main>
</div>

{#if menu}
  {@const m = menu}
  <div class="menu" role="menu" style="left: {m.x}px; top: {m.y}px">
    {#if isChordLibrary(m.path)}
      <button role="menuitem" title={t('lib.importHelp')} onclick={() => importChords(m.path)}>{t('lib.import')}</button>
      <button role="menuitem" title={t('lib.exportHelp')} onclick={() => exportLibrary(m.path)}>{t('lib.export')}</button>
      <button role="menuitem" onclick={() => rename(m.path)}>{t('menu.rename')}</button>
      <!-- The default library before its file is written has nothing to delete. -->
      {#if files.includes(m.path)}
        <button role="menuitem" class="danger" onclick={() => remove([m.path])}>{t('menu.delete')}</button>
      {/if}
    {:else}
      <button role="menuitem" onclick={() => rename(m.path)}>{t('menu.rename')}</button>
      {#if isPage(m.path) || isMarkdown(m.path)}
        <button role="menuitem" onclick={() => duplicate(m.path)}>{t('menu.duplicate')}</button>
      {/if}
      <button role="menuitem" onclick={() => saveCopy(m.path)}>{t('menu.saveAs')}</button>
      {#if isSongbook(m.path)}
        <button role="menuitem" onclick={() => downloadBookZip(m.path)}>{t('book.zip')}</button>
      {/if}
      <button role="menuitem" class="danger" onclick={() => remove([m.path])}>{t('menu.delete')}</button>
    {/if}
  </div>
{/if}

{#if asking}
  {@const a = asking}
  <div class="veil">
    <div class="ask" role="alertdialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby="ask-detail">
      <img src={LOGO} alt="" width="48" height="48" />
      <p id="ask-title"><b>{t('app.askSave', { name: currentName })}</b></p>
      <p id="ask-detail" class="muted">{t('app.askDetail')}</p>
      <div class="buttons">
        <button onclick={() => a.answer('discard')}>{t('app.dontSave')}</button>
        <span></span>
        <button onclick={() => a.answer('cancel')}>{t('app.cancel')}</button>
        <!-- svelte-ignore a11y_autofocus -->
        <button class="primary" autofocus onclick={() => a.answer('save')}>{t('app.save')}</button>
      </div>
    </div>
  </div>
{/if}

{#if touring}
  <Tour onclose={() => (touring = false)} onsidebar={(open) => (navOpen = open)} />
{/if}

{#if importing && fonts}
  <ImportDialog
    bind:this={importDialog}
    {workspace}
    {fonts}
    {files}
    onclose={async (opened) => {
      importing = false;
      await refresh();
      if (opened) go(opened);
    }}
  />
{/if}

<style>
  .app {
    display: grid;
    grid-template-columns: 270px 1fr;
    height: 100vh;
    height: 100dvh;
  }
  aside {
    border-right: 1px solid var(--line);
    background: var(--sidebar);
    overflow: auto;
    padding: 12px;
    font-size: 14px;
    display: flex;
    flex-direction: column;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -4px 0 12px;
    font-size: 16px;
    font-weight: 700;
  }
  .brand img {
    width: 34px;
    height: 34px;
  }
  .brand .version {
    align-self: flex-end;
    margin-bottom: 9px;
    font-size: 11px;
    font-weight: 400;
    opacity: 0.6;
  }
  .ws {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  /* The folder being worked in: what Save writes to, so it stands out. */
  .ws-card {
    padding: 8px 10px;
    border: 1px solid var(--tint-line);
    border-left: 4px solid var(--accent);
    border-radius: 6px;
    background: var(--tint);
  }
  .ws-card.browser {
    border-color: color-mix(in srgb, #e08a00 40%, transparent);
    border-left-color: #e08a00;
    background: color-mix(in srgb, #e08a00 8%, transparent);
  }
  .ws-label {
    display: flex;
    align-items: center;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .ws-name {
    margin-top: 2px;
    font-size: 16px;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .ws-path {
    margin-top: 2px;
    font: 11px/1.35 ui-monospace, Menlo, monospace;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .ws-actions {
    display: flex;
    gap: 6px;
  }
  .ws-actions button {
    flex: 1;
  }
  .ws button.link {
    align-self: flex-start;
    background: none;
    border: none;
    padding: 0;
    color: var(--muted);
    font-size: 12px;
    cursor: pointer;
  }
  .ws button.link:hover {
    color: var(--fg);
  }
  .recent li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .recent li button.link:first-child {
    flex: 1;
    min-width: 0;
    padding: 2px 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
  }
  .recent .forget {
    padding: 0 4px;
    font-size: 14px;
  }
  .note {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
    line-height: 1.35;
  }
  .note.warn {
    color: #b06000;
  }
  .note.ok {
    color: #1e8e3e;
  }
  .ws button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  h3 {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 18px 0 6px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h3 span {
    display: flex;
    gap: 2px;
  }
  h3 .add {
    border: none;
    background: none;
    font-size: 16px;
    cursor: pointer;
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .lists {
    flex: 1;
    display: flex;
    flex-direction: column;
  }
  .songs {
    flex: 1;
  }
  li {
    display: flex;
    align-items: center;
    border-radius: 5px;
  }
  li:hover,
  li.menu-open {
    background: var(--chip-hover);
  }
  li.active {
    background: var(--accent);
  }
  li button {
    border: none;
    background: none;
    cursor: pointer;
    color: var(--fg);
    font: inherit;
  }
  li.active button {
    color: var(--on-accent);
  }
  .open {
    flex: 1;
    min-width: 0;
    text-align: left;
    padding: 4px 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .more {
    padding: 2px 8px;
    opacity: 0;
    font-size: 16px;
    line-height: 1;
  }
  li:hover .more,
  li.active .more,
  li.menu-open .more,
  .more:focus-visible {
    opacity: 1;
  }
  .menu {
    position: fixed;
    z-index: 40;
    min-width: 140px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2);
    padding: 4px;
    display: flex;
    flex-direction: column;
    transform: translateX(-100%);
  }
  .menu button {
    text-align: left;
    border: none;
    background: none;
    padding: 6px 10px;
    border-radius: 4px;
    cursor: pointer;
    color: var(--fg);
    font: inherit;
  }
  .menu button:hover {
    background: var(--chip-hover);
  }
  .menu .danger {
    color: #d93025;
  }
  .filter {
    width: 100%;
    box-sizing: border-box;
    margin-bottom: 6px;
    padding: 4px 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--bg);
    color: var(--fg);
  }
  .installed-fonts {
    margin-top: 16px;
    align-self: flex-start;
    background: none;
    border: none;
    padding: 0;
    color: var(--muted);
    font-size: 12px;
    text-align: left;
    text-decoration: underline;
    cursor: pointer;
  }
  .installed-fonts + .foot {
    margin-top: 8px;
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 16px;
  }
  .lang {
    font-size: 12px;
    color: var(--muted);
  }
  .foot .tour {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    font-size: 12px;
    cursor: pointer;
  }
  .foot .tour:hover {
    text-decoration: underline;
  }
  .lang select {
    font: inherit;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  main {
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    /* Editors switch to one pane at a time when this is narrow (see their styles). */
    container: main / inline-size;
  }
  .scrim,
  .topbar,
  .topbar .nav,
  .pane-switch {
    display: none;
  }
  .topbar {
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--line);
    background: var(--sidebar);
  }
  .topbar .nav {
    border: none;
    background: none;
    color: var(--fg);
    font-size: 20px;
    line-height: 1;
    padding: 4px 6px;
    cursor: pointer;
  }
  .topbar .title {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    white-space: nowrap;
  }
  .title-text {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Looks like the title, with a pencil, until hovered or edited. */
  .title-edit {
    display: inline-grid;
    grid-template-columns: minmax(0, auto) auto;
    align-items: center;
    min-width: 0;
    margin-left: -7px;
    border: 1px solid transparent;
    border-radius: 5px;
    cursor: text;
  }
  .title-edit:hover {
    border-color: var(--line);
  }
  .title-edit:focus-within {
    border-color: var(--accent);
    background: var(--bg);
  }
  .sizer,
  .title-field {
    grid-area: 1 / 1;
    box-sizing: border-box;
    padding: 3px 6px;
    font: inherit;
    font-size: 16px;
    font-weight: 600;
    white-space: pre;
  }
  .sizer {
    visibility: hidden;
    overflow: hidden;
  }
  .title-field {
    width: 100%;
    min-width: 0;
    border: none;
    background: none;
    color: var(--fg);
    outline: none;
    text-overflow: ellipsis;
  }
  .pencil {
    width: 14px;
    height: 14px;
    margin-right: 7px;
    fill: none;
    stroke: var(--muted);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .title-edit:hover .pencil {
    stroke: var(--accent);
  }
  .title-edit:focus-within .pencil {
    display: none;
  }
  .title-field::placeholder {
    color: var(--muted);
    font-weight: normal;
  }
  .topbar .dirty {
    flex: none;
  }
  /* Wide screens: the bar is there for the open file's name and its Save button. */
  .topbar.file {
    display: flex;
  }
  .topbar .dirty {
    font-weight: normal;
    color: var(--accent);
  }
  .topbar .save,
  .buttons button {
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    border-radius: 5px;
    padding: 3px 10px;
    cursor: pointer;
  }
  .topbar .save {
    font-size: 13px;
  }
  .topbar .save.primary,
  .buttons button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  .veil {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: rgba(0, 0, 0, 0.35);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 12vh 16px 0;
  }
  .ask {
    width: min(360px, 100%);
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 20px;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3);
    text-align: center;
  }
  .ask p {
    margin: 10px 0 0;
  }
  .ask .muted {
    color: var(--muted);
  }
  .buttons {
    display: flex;
    gap: 8px;
    margin-top: 18px;
  }
  .buttons span {
    flex: 1;
  }
  .pane-switch {
    border: 1px solid var(--line);
    border-radius: 6px;
    overflow: hidden;
  }
  .pane-switch button {
    border: none;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: 13px;
    padding: 4px 10px;
    cursor: pointer;
  }
  .pane-switch button.on {
    background: var(--accent);
    color: var(--on-accent);
  }
  @container main (max-width: 900px) {
    .topbar,
    .pane-switch {
      display: flex;
    }
  }
  /* Phones: the songbooks line stays one line (it scrolls sideways if needed). */
  @container main (max-width: 600px) {
    .used-in {
      flex-wrap: nowrap;
      overflow-x: auto;
      white-space: nowrap;
      scrollbar-width: none;
      padding: 4px 12px;
    }
  }
  /* Phones and small tablets: the sidebar slides in from the left. */
  @media (max-width: 900px) {
    .app {
      grid-template-columns: minmax(0, 1fr);
    }
    aside {
      position: fixed;
      z-index: 30;
      inset: 0 auto 0 0;
      width: min(300px, 85vw);
      transform: translateX(-100%);
      transition: transform 0.2s ease;
      visibility: hidden;
    }
    .app.nav-open aside {
      transform: none;
      visibility: visible;
      box-shadow: 0 0 30px rgba(0, 0, 0, 0.35);
    }
    .scrim {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 29;
      background: rgba(0, 0, 0, 0.35);
    }
    .topbar,
    .topbar .nav {
      display: flex;
    }
    .empty {
      padding: 24px 16px;
    }
    .empty .logo {
      width: 110px;
      height: 110px;
    }
  }
  /* Touch screens have no hover: keep the item menus visible. */
  @media (hover: none) {
    .more {
      opacity: 1;
    }
  }
  /* The editor takes the height left by the error bar and the songbooks line. */
  main > :global(.song-view),
  main > :global(.book-view),
  main > :global(.page-view) {
    flex: 1;
    height: auto;
  }
  .used-in {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 5px 16px;
    border-bottom: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  .used-in button {
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    border-radius: 10px;
    padding: 1px 8px;
    font: inherit;
    cursor: pointer;
  }
  .used-in button:hover {
    border-color: var(--accent);
  }
  .tools {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    font-size: 12px;
    color: var(--muted);
  }
  .tools button.link {
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }
  /* Songbooks including each song or page; ○ when none. */
  .books {
    flex: none;
    min-width: 16px;
    padding: 0 5px;
    border-radius: 8px;
    font-size: 11px;
    text-align: center;
    color: var(--muted);
    background: var(--chip-hover);
  }
  li.unused .open {
    color: var(--muted);
    font-style: italic;
  }
  li.unused .books {
    background: none;
  }
  /* Members of the songbook open in the editor. */
  li.in-open {
    box-shadow: inset 3px 0 0 var(--accent);
  }
  li.in-open .books {
    background: var(--accent);
    color: var(--on-accent);
  }
  li.active .books {
    color: var(--on-accent);
    background: rgba(255, 255, 255, 0.25);
  }
  li input[type='checkbox'] {
    margin: 0 0 0 6px;
  }
  li.checked {
    background: var(--line-focus);
  }
  .selection {
    position: sticky;
    bottom: -12px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 8px -12px -12px;
    padding: 8px 12px;
    background: var(--sidebar);
    border-top: 1px solid var(--line);
    font-size: 12px;
  }
  .selection span {
    flex: 1 0 100%;
    font-weight: 600;
  }
  .selection button {
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    border-radius: 5px;
    padding: 2px 8px;
    font: inherit;
    cursor: pointer;
  }
  .selection button.link {
    border: none;
    background: none;
    color: var(--accent);
    padding: 0;
    margin-right: auto;
  }
  .selection button.danger {
    background: #c5221f;
    border-color: #c5221f;
    color: #fff;
  }
  .empty {
    padding: 48px;
    color: var(--muted);
  }
  .empty .logo {
    width: 160px;
    height: 160px;
  }
  .empty h1 {
    color: var(--fg);
  }
  .create {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 20px;
  }
  .create button {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
  }
  .create button:hover {
    text-decoration: underline;
  }
  .error {
    display: flex;
    gap: 8px;
    align-items: start;
    justify-content: space-between;
    background: #fde7e9;
    color: #b3261e;
    padding: 8px 16px;
  }
  .error button {
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
  }
</style>
