// limu-rs's playground, src/pages/playground/rust.astro. It is laid out as the Go playground
// is, which limumygo's examples/playground draws, and says what that says, so that the two
// are one playground to a reader: the Examples menu, the text with its line numbers and
// colors, the bar over the output, the status bar and the messages follow app.go there.
import { highlightLines, type CodeLanguage } from '../lib/highlight';

type View = 'diagram' | 'svg' | 'text' | 'scene';

interface Shown {
  output?: string;
  diagram?: string;
  width?: number;
  height?: number;
  background?: string;
  error?: string;
  line?: number;
  column?: number;
}
interface ShowOptions {
  view: 'svg' | 'text' | 'scene';
  theme: 'kohu' | 'kohu-dark';
  literal: boolean;
  ascii?: boolean;
  columns?: number;
  width?: number;
}
interface Limu {
  show(source: string, options: ShowOptions): Shown;
}
interface LimuScript {
  load(wasm: string): Promise<Limu>;
  linkedSource(): string | null;
  sourceHash(source: string): string;
}
interface ExampleType {
  type: string;
  title: string;
  beta: boolean;
  examples: { title: string; source: string }[];
}
interface MenuItem {
  label: string;
  items?: MenuItem[];
  run?: () => void;
  disabled?: boolean;
}

// An error in the text, as the status bar and the editor show it: where it is, in UTF-16
// code units of the text, when the error says.
interface Problem {
  status: string;
  detail: string;
  located: boolean;
  start: number;
  end: number;
  line: number;
}

// The split the Go playground starts with, and the longest fragment a link may have, as its
// link.go allows.
const defaultSplit = 42;
const maxLinkHash = 32_000;
// The height of a line of the editor, as MyGo sets it, one and a half times its font's size.
const lineHeight = 19.5;
// Text of more lines than this is shown without colors.
const maxColoredLines = 20_000;

const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// How long something took, to a tenth of a millisecond under ten.
const milliseconds = (ms: number) => `${ms < 10 ? ms.toFixed(1) : ms.toFixed(0)} ms`;

// An SVG document written on one line, indented for reading, an element on a line, as the Go
// playground's formatSVG indents it. A text, title, desc or style element stays on one line
// with what is in it. A document it cannot follow is returned as it was.
function formatSVG(doc: string): string {
  const lines: string[] = [];
  let depth = 0;
  const line = (s: string) => lines.push('  '.repeat(depth) + s);
  const tagEnd = (from: number) => {
    let quote = '';
    for (let j = from + 1; j < doc.length; j++) {
      const c = doc[j];
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') return j + 1;
    }
    return -1;
  };
  for (let i = 0; i < doc.length;) {
    if (doc[i] !== '<') {
      let j = doc.indexOf('<', i);
      if (j < 0) j = doc.length;
      const text = doc.slice(i, j).trim();
      if (text) line(text);
      i = j;
      continue;
    }
    let end = tagEnd(i);
    if (end < 0) return doc;
    const tag = doc.slice(i, end);
    const name = tag.replace(/^<\/?/, '').split(/[\s/>]/)[0];
    if (tag.startsWith('</')) {
      depth--;
      if (depth < 0) return doc;
      line(tag);
    } else if (tag.endsWith('/>') || tag.startsWith('<?') || tag.startsWith('<!')) {
      line(tag);
    } else if (/^(?:text|title|desc|style)$/.test(name)) {
      const close = `</${name}>`;
      const stop = doc.indexOf(close, end);
      if (stop < 0) return doc;
      end = stop + close.length;
      line(doc.slice(i, end));
    } else {
      line(tag);
      depth++;
    }
    i = end;
  }
  return depth === 0 ? lines.join('\n') : doc;
}

// The problem an error is in the text. The status gives the first line of the error's
// message without the line it names, then what the message says after its snippet, as
// "Line 2, column 8: Parse error: Expecting 'NODE_STRING', got 'EOF'". The error is marked
// from its column to the end of the word there, or at the end of the last line that holds
// anything when it is past the text.
function problemOf(src: string, shown: Shown): Problem {
  const detail = shown.error ?? '';
  const message = detail.split('\n');
  const pointer = /^-*\^$/;
  let title = message[0].replace(/ on line \d+/, '').replace(/:$/, '');
  const rest = message.slice(1).filter((l, i, all) => l.trim() !== '' && !pointer.test(l) && !pointer.test(all[i + 1] ?? ''));
  if (rest.length > 0) title += `: ${rest.map((l) => l.trim()).join(' ')}`;
  const problem: Problem = { status: title, detail, located: false, start: 0, end: 0, line: 0 };
  if (!shown.line || shown.line < 1) return problem;

  const lines = src.split('\n');
  const past = shown.line > lines.length;
  let line = Math.min(shown.line, lines.length) - 1;
  let at = Math.min(Math.max(0, (shown.column ?? 1) - 1), lines[line].length);
  if (past || lines[line].trim() === '') {
    while (line > 0 && lines[line].trim() === '') line--;
    at = lines[line].trimEnd().length;
  }
  const text = lines[line];
  let end = at;
  while (end < text.length && !/\s/.test(text[end])) end++;
  if (end === at && at > 0) at--;
  let start = 0;
  for (let i = 0; i < line; i++) start += lines[i].length + 1;
  return { status: `Line ${line + 1}, column ${at + 1}: ${title}`, detail, located: true, start: start + at, end: start + end, line };
}

async function main() {
  const app = document.querySelector<HTMLElement>('[data-rust-playground]');
  const dataElement = document.getElementById('rust-playground-data');
  if (!app || !dataElement) return;
  const data: { script: string; wasm: string; examples: ExampleType[] } = JSON.parse(dataElement.textContent ?? '{}');
  const $ = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  const source = $<HTMLTextAreaElement>('[data-source]');
  const out = $('[data-out]');
  const status = $('[data-status]');
  const hovered = $('[data-hovered]');
  const panes = $('[data-panes]');
  const splitter = $('[data-splitter]');
  const typeTitles = new Map(data.examples.map((t) => [t.type, t.title]));

  // The view and the text's options are kept in this browser, and the text in the page's
  // address, as #source=…, as the Go playground and Pele's take it. The split is kept under
  // a name of its own, a percentage written as a number, where the Go playground keeps its
  // split too (splitKey in its web.go), so the panes are as wide in one as they were left
  // in the other.
  const splitKey = 'limu-playground-split';
  const o = { view: 'diagram' as View, ascii: false, columns: 80 };
  let split = defaultSplit;
  try {
    const kept = JSON.parse(localStorage.getItem('limu-rust-playground') || '{}');
    if (['diagram', 'svg', 'text', 'scene'].includes(kept.view)) o.view = kept.view;
    if (typeof kept.ascii === 'boolean') o.ascii = kept.ascii;
    if (Number.isFinite(kept.columns)) o.columns = kept.columns;
    const keptSplit = Number(localStorage.getItem(splitKey));
    if (keptSplit >= 15 && keptSplit <= 85) split = keptSplit;
  } catch {}
  const keep = () => {
    try {
      localStorage.setItem('limu-rust-playground', JSON.stringify(o));
      localStorage.setItem(splitKey, split.toFixed(1));
    } catch {}
  };

  const root = document.documentElement;
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const pageTheme = () => ((root.dataset.theme ? root.dataset.theme === 'dark' : system.matches) ? 'kohu-dark' : 'kohu');

  // A message shown for a moment over the status bar.
  const toastElement = $('[data-toast]');
  let toastTimer = 0;
  const toast = (text: string) => {
    toastElement.textContent = text;
    toastElement.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toastElement.hidden = true; }, 2200);
  };
  const copy = (text: string, said: string) => navigator.clipboard.writeText(text).then(() => toast(said), () => toast('Could not copy'));

  // The editor: a text area, which scrolls, over its text in colors, the marks of an error
  // and the line the caret is in, beside the lines' numbers, which all follow its scroll.
  const highlight = $('[data-highlight]');
  const marks = $('[data-marks]');
  const gutter = $('[data-gutter]');
  const activeLine = $('[data-active-line]');
  const caret = $('[data-caret]');
  let problem: Problem | null = null;
  let lineCount = 0;

  const follow = () => {
    const shift = `translate(${-source.scrollLeft}px, ${-source.scrollTop}px)`;
    highlight.style.transform = shift;
    marks.style.transform = shift;
    caret.style.transform = shift;
    // The caret is drawn by the page, two pixels wide as MyGo draws the Go playground's,
    // after the text before it in a layer set as the text is. It is made anew when it
    // moves, which starts its blinking again.
    const head = source.selectionDirection === 'backward' ? source.selectionStart : source.selectionEnd;
    if (caret.dataset.at !== `${head}/${source.value.length}`) {
      caret.dataset.at = `${head}/${source.value.length}`;
      caret.innerHTML = `${escapeHtml(source.value.slice(0, head))}<span class="pg-editor-caret"></span>`;
    }
    gutter.style.transform = `translateY(${-source.scrollTop}px)`;
    const line = source.value.slice(0, source.selectionStart).split('\n').length - 1;
    activeLine.style.transform = `translateY(${line * lineHeight - source.scrollTop}px)`;
    gutter.querySelector('.is-active')?.classList.remove('is-active');
    gutter.children[line]?.classList.add('is-active');
  };
  const mark = () => {
    const text = source.value;
    marks.innerHTML = problem?.located
      ? `${escapeHtml(text.slice(0, problem.start))}<span class="pg-editor-mark">${escapeHtml(text.slice(problem.start, problem.end))}</span>`
      : '';
  };
  const colored = (text: string, language: CodeLanguage) => {
    const lines = text.split('\n');
    return lines.length > maxColoredLines ? lines.map(escapeHtml) : highlightLines(lines, language);
  };
  const edited = () => {
    const lines = colored(source.value, 'mermaid');
    highlight.innerHTML = lines.join('\n');
    if (lines.length !== lineCount) {
      lineCount = lines.length;
      gutter.innerHTML = lines.map((_, i) => `<span>${i + 1}</span>`).join('');
    }
    follow();
  };
  source.addEventListener('scroll', follow);
  source.addEventListener('focus', follow);
  document.addEventListener('selectionchange', () => { if (document.activeElement === source) follow(); });

  // Lines of code with their numbers, as the SVG and the scene are shown.
  const codeView = (text: string, language: CodeLanguage, wrap: boolean) => {
    const view = document.createElement('div');
    view.className = wrap ? 'pg-code is-wrapped' : 'pg-code';
    view.tabIndex = 0;
    view.innerHTML = colored(text, language)
      .map((line, i) => `<div class="pg-code-line"><span class="pg-code-number">${i + 1}</span><span class="pg-code-text">${line}</span></div>`)
      .join('');
    return view;
  };
  const empty = (title: string, text: string) => {
    const box = document.createElement('div');
    box.className = 'pg-empty';
    if (title) box.append(Object.assign(document.createElement('h2'), { textContent: title }));
    box.append(Object.assign(document.createElement('p'), { textContent: text }));
    return box;
  };

  let limu: Limu | undefined;
  // The width the diagram has: the output pane's, less the room about the diagram, 16 pixels
  // to each side. A diagram that can draw itself narrower is laid out to fit it, as the Go
  // playground lays it out, and again when the width changes.
  const room = () => Math.max(0, Math.floor(out.getBoundingClientRect().width) - 32);
  let laidOutFor = 0;
  // The view whose output the pane holds, kept while the text is in error.
  let shownView: View | null = null;
  let output = '';

  const setStatus = (text: string, p: Problem | null = null) => {
    status.textContent = text;
    status.title = p ? p.detail : '';
    status.classList.toggle('is-error', p !== null);
    status.toggleAttribute('data-located', p?.located ?? false);
    status.tabIndex = p?.located ? 0 : -1;
  };

  const controls = () => {
    app.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === o.view)));
    app.querySelectorAll<HTMLElement>('[data-for-view]').forEach((l) => { l.hidden = l.dataset.forView !== o.view; });
    $<HTMLSelectElement>('[data-ascii]').value = o.ascii ? '1' : '0';
    $<HTMLInputElement>('[data-columns]').value = String(o.columns);
  };

  // The diagram's SVG in the page's theme, with its colors written as colors, as it is shown
  // in the SVG view, copied and downloaded.
  const drawn = () => {
    const r = limu?.show(source.value, { view: 'svg', theme: pageTheme(), literal: true, width: room() });
    return r && r.output !== undefined ? r : null;
  };

  function render() {
    if (!limu) return;
    hovered.textContent = '';
    const src = source.value;
    if (src.trim() === '') {
      problem = null;
      shownView = null;
      out.classList.remove('is-stale');
      out.replaceChildren(empty('Nothing to draw yet', "Type a diagram's text, or choose one of the Examples."));
      setStatus('No diagram');
      mark();
      controls();
      return;
    }
    const width = room();
    laidOutFor = width;
    const started = performance.now();
    const r = o.view === 'diagram'
      // The diagram's colors are the --limu-* variables, which the site's theme sets.
      ? limu.show(src, { view: 'svg', theme: 'kohu', literal: false, width })
      : o.view === 'svg'
        ? limu.show(src, { view: 'svg', theme: pageTheme(), literal: true, width })
        : limu.show(src, { view: o.view, theme: 'kohu', literal: false, ascii: o.ascii, columns: o.columns, width });
    const took = performance.now() - started;
    if (r.output === undefined) {
      // What an older text made stays, dimmed, while the text is in error.
      problem = problemOf(src, r);
      setStatus(problem.status, problem);
      if (shownView === o.view) out.classList.add('is-stale');
      else out.replaceChildren(empty('No diagram', 'The diagram shows here once its text reads.'));
      mark();
      controls();
      return;
    }
    problem = null;
    out.classList.remove('is-stale');
    shownView = o.view;
    output = r.output;
    const type = r.diagram ?? '';
    setStatus(`${typeTitles.get(type) ?? type} · laid out in ${milliseconds(took)}`);
    if (o.view === 'diagram') {
      const figure = document.createElement('div');
      figure.className = 'pg-diagram';
      figure.setAttribute('role', 'img');
      figure.setAttribute('aria-label', `${typeTitles.get(type) ?? type} diagram`);
      // The SVG is limu-rs's own writing of the reader's text, which escapes the text and
      // writes no script.
      figure.innerHTML = output;
      out.replaceChildren(figure);
    } else if (o.view === 'svg') {
      out.replaceChildren(codeView(formatSVG(output), 'xml', true));
    } else if (o.view === 'scene') {
      // JSON is colored as TypeScript, which it is.
      out.replaceChildren(codeView(output, 'ts', false));
    } else {
      out.replaceChildren(Object.assign(document.createElement('pre'), { className: 'pg-cells', textContent: output, tabIndex: 0 }));
    }
    mark();
    controls();
  }

  // The status bar says what item of the diagram is under the pointer: its kind and its id.
  out.addEventListener('pointerover', (e) => {
    const item = o.view === 'diagram' ? (e.target as Element).closest('[data-id]') : null;
    const kind = item ? [...item.classList].find((c) => c.startsWith('limu-')) : undefined;
    hovered.textContent = item ? `${kind ? kind.slice(5) : 'item'} ${item.getAttribute('data-id')}` : '';
  });
  out.addEventListener('pointerleave', () => { hovered.textContent = ''; });

  // Menus, as MyGo shows the Go playground's in a browser: a list under its button, of items
  // of which some open a list beside them.
  let menus: HTMLElement[] = [];
  let menuButton: HTMLElement | null = null;
  const closeMenus = (from = 0) => {
    menus.splice(from).forEach((m) => m.remove());
    if (from === 0 && menuButton) {
      menuButton.setAttribute('aria-expanded', 'false');
      menuButton = null;
    }
  };
  const setOn = (menu: HTMLElement, row: Element | null) => {
    menu.querySelector('.on')?.classList.remove('on');
    row?.classList.add('on');
  };
  const place = (menu: HTMLElement, left: number, top: number, flipTo?: number) => {
    const margin = 8;
    menu.style.maxHeight = `${window.innerHeight - 2 * margin}px`;
    const { width, height } = menu.getBoundingClientRect();
    if (left + width > window.innerWidth - margin) left = flipTo !== undefined && flipTo - width >= margin ? flipTo - width : window.innerWidth - margin - width;
    if (top + height > window.innerHeight - margin) top = window.innerHeight - margin - height;
    menu.style.left = `${Math.max(margin, left)}px`;
    menu.style.top = `${Math.max(margin, top)}px`;
  };
  const openMenu = (items: MenuItem[], level: number, at: (menu: HTMLElement) => void) => {
    closeMenus(level);
    const menu = document.createElement('div');
    menu.className = 'pg-menu';
    menu.setAttribute('role', 'menu');
    const choose = (row: HTMLElement, item: MenuItem, byKey: boolean) => {
      if (item.disabled) return;
      if (item.items) {
        const submenu = item.items;
        if (menus[level + 1]?.dataset.of === item.label) return;
        openMenu(submenu, level + 1, (sub) => {
          sub.dataset.of = item.label;
          const r = row.getBoundingClientRect();
          const m = menu.getBoundingClientRect();
          place(sub, m.right - 3, r.top - 5, m.left + 3);
          if (byKey) setOn(sub, sub.firstElementChild);
        });
      } else {
        closeMenus();
        item.run?.();
      }
    };
    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'pg-menu-item';
      row.setAttribute('role', 'menuitem');
      row.setAttribute('aria-disabled', String(item.disabled ?? false));
      if (item.items) row.setAttribute('aria-haspopup', 'menu');
      row.append(Object.assign(document.createElement('span'), { className: 'label', textContent: item.label }));
      row.append(Object.assign(document.createElement('span'), { className: 'accel', textContent: item.items ? '›' : '' }));
      row.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'touch') return;
        setOn(menu, row);
        if (item.items) choose(row, item, false);
        else closeMenus(level + 1);
      });
      row.addEventListener('click', () => { setOn(menu, row); choose(row, item, false); });
      (row as HTMLElement & { choose?: () => void }).choose = () => choose(row, item, true);
      menu.append(row);
    });
    document.body.append(menu);
    menus[level] = menu;
    at(menu);
  };
  const menuButtonFor = (button: HTMLElement, items: () => MenuItem[]) => {
    button.addEventListener('click', () => {
      if (menuButton === button) { closeMenus(); return; }
      closeMenus();
      menuButton = button;
      button.setAttribute('aria-expanded', 'true');
      openMenu(items(), 0, (menu) => {
        const r = button.getBoundingClientRect();
        place(menu, r.left, r.bottom + 2);
      });
    });
  };
  document.addEventListener('pointerdown', (e) => {
    const target = e.target as Element;
    if (menus.length > 0 && !target.closest('.pg-menu') && !menuButton?.contains(target)) closeMenus();
  });
  window.addEventListener('resize', () => closeMenus());
  window.addEventListener('blur', () => closeMenus());
  document.addEventListener('keydown', (e) => {
    if (menus.length === 0) return;
    const menu = menus[menus.length - 1];
    const rows = [...menu.children].filter((row) => row.getAttribute('aria-disabled') !== 'true');
    const on = menu.querySelector('.on');
    const move = (by: number) => {
      const next = rows[(rows.indexOf(on!) + by + rows.length) % rows.length] ?? rows[0];
      setOn(menu, next);
      next?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'Escape') {
      const button = menuButton;
      closeMenus();
      button?.focus();
    } else if (e.key === 'ArrowDown') move(on ? 1 : 0);
    else if (e.key === 'ArrowUp') move(on ? -1 : rows.length - 1);
    else if (e.key === 'ArrowLeft') { if (menus.length > 1) closeMenus(menus.length - 1); }
    else if (e.key === 'ArrowRight') { if (on?.hasAttribute('aria-haspopup')) (on as HTMLElement & { choose?: () => void }).choose?.(); }
    else if (e.key === 'Enter' || e.key === ' ') (on as (HTMLElement & { choose?: () => void }) | null)?.choose?.();
    else if (e.key === 'Tab') { closeMenus(); return; }
    else return;
    e.preventDefault();
  }, true);

  let script: LimuScript | undefined;
  const address = () => { if (script) history.replaceState(null, '', script.sourceHash(source.value)); };

  // Shows a new text, laid out at once: an example's, or a link's.
  const open = (text: string) => {
    source.value = text;
    source.scrollTop = 0;
    source.scrollLeft = 0;
    source.setSelectionRange(0, 0);
    shownView = null;
    edited();
    render();
  };

  menuButtonFor($('[data-examples]'), () => data.examples.map((t) => ({
    label: t.beta ? `${t.title} (beta)` : t.title,
    items: t.examples.map((e) => ({ label: e.title, run: () => { open(e.source); address(); source.focus(); } })),
  })));

  // A file of the diagram, named after its type, downloaded as a link with download is.
  const download = (name: string, blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  // The PNG is the SVG drawn by the browser at twice its size, on the theme's background.
  const downloadPNG = async (r: Shown) => {
    const url = URL.createObjectURL(new Blob([r.output ?? ''], { type: 'image/svg+xml' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(r.width ?? image.width) * 2;
      canvas.height = Math.ceil(r.height ?? image.height) * 2;
      const context = canvas.getContext('2d')!;
      context.fillStyle = r.background ?? '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('the browser drew no image');
      download(`${r.diagram || 'diagram'}.png`, blob);
    } catch (e) {
      toast(`Could not draw the PNG: ${(e as Error).message}`);
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  menuButtonFor($('[data-download]'), () => {
    const r = drawn();
    return [
      { label: 'SVG', disabled: !r, run: () => download(`${r!.diagram || 'diagram'}.svg`, new Blob([r!.output!], { type: 'image/svg+xml' })) },
      { label: 'PNG', disabled: !r, run: () => { void downloadPNG(r!); } },
    ];
  });

  let timer = 0;
  source.addEventListener('input', () => {
    edited();
    // The marks of an error are of the text before the edit.
    if (problem) { problem = { ...problem, located: false }; mark(); }
    clearTimeout(timer);
    timer = window.setTimeout(() => { render(); address(); }, 120);
  });
  // Tab indents rather than leaving the text.
  source.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    document.execCommand('insertText', false, '  ');
  });

  // The status of an error with a place goes to it in the text.
  const goToProblem = () => {
    if (!problem?.located) return;
    source.focus();
    source.setSelectionRange(problem.start, problem.end);
    const top = problem.line * lineHeight;
    if (top < source.scrollTop || top > source.scrollTop + source.clientHeight - lineHeight) source.scrollTop = Math.max(0, top - source.clientHeight / 2);
    follow();
  };
  status.addEventListener('click', goToProblem);
  status.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goToProblem(); } });

  app.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => b.addEventListener('click', () => {
    o.view = b.dataset.view as View;
    keep(); controls(); render();
  }));
  $('[data-ascii]').addEventListener('change', (e) => { o.ascii = (e.target as HTMLSelectElement).value === '1'; keep(); render(); });
  $('[data-columns]').addEventListener('change', (e) => {
    o.columns = Math.min(400, Math.max(20, Number((e.target as HTMLInputElement).value) || 80));
    keep(); controls(); render();
  });
  // The views that are text have no button to copy them. They take the keyboard's focus
  // when clicked, and the key that selects all then selects the view's text alone, without
  // the lines' numbers, as in a text area that is only read.
  out.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'a' || !(e.metaKey || e.ctrlKey) || e.altKey || o.view === 'diagram') return;
    e.preventDefault();
    window.getSelection()?.selectAllChildren(out);
  });
  $('[data-share]').addEventListener('click', () => {
    if (!script) return;
    const hash = script.sourceHash(source.value);
    if (hash.length - 1 > maxLinkHash) { toast("This diagram's text is too long for a link"); return; }
    history.replaceState(null, '', hash);
    void copy(window.location.href, 'Copied a link to this diagram');
  });

  // The split between the text and the output, a percentage of the panes that the text
  // takes: of their width, or of their height in a narrow window, where the text is above.
  const narrow = window.matchMedia('(max-width: 639px)');
  const setSplit = (percent: number) => {
    split = Math.min(85, Math.max(15, Math.round(percent * 10) / 10));
    panes.style.setProperty('--split', `${split}%`);
    splitter.setAttribute('aria-valuenow', String(Math.round(split)));
    splitter.setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
  };
  splitter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    splitter.setPointerCapture(e.pointerId);
    app.classList.add('is-resizing');
  });
  splitter.addEventListener('pointermove', (e) => {
    if (!splitter.hasPointerCapture(e.pointerId)) return;
    const r = panes.getBoundingClientRect();
    setSplit(narrow.matches ? ((e.clientY - r.top) / r.height) * 100 : ((e.clientX - r.left) / r.width) * 100);
  });
  const dropped = () => { app.classList.remove('is-resizing'); keep(); };
  splitter.addEventListener('pointerup', dropped);
  splitter.addEventListener('pointercancel', dropped);
  splitter.addEventListener('dblclick', () => { setSplit(defaultSplit); keep(); });
  splitter.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -2, ArrowUp: -2, ArrowRight: 2, ArrowDown: 2 }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    setSplit(split + by);
    keep();
  });
  narrow.addEventListener('change', () => setSplit(split));

  // Text is laid out for its columns, whatever the pane's width.
  new ResizeObserver(() => { if (o.view !== 'text' && room() !== laidOutFor) render(); }).observe(out);

  // The SVG view is written in the page's theme, so it is written again when that changes.
  const themed = () => { if (o.view === 'svg') render(); };
  new MutationObserver(themed).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  system.addEventListener('change', themed);

  setSplit(split);
  controls();
  edited();
  try {
    // The script is given by its whole address, which Vite's development server leaves as it
    // is, where it would ask for a path under public as a module of its own.
    script = await import(/* @vite-ignore */ new URL(data.script, window.location.href).href) as LimuScript;
    const linked = script.linkedSource();
    if (linked !== null) { source.value = linked; edited(); }
    // A link followed to the page while it is open, which changes only the fragment, shows
    // its text.
    window.addEventListener('hashchange', () => {
      const text = script!.linkedSource();
      if (text !== null && text !== source.value) open(text);
    });
    limu = await script.load(data.wasm);
    render();
  } catch (e) {
    setStatus('limu-rs could not load');
    status.classList.add('is-error');
    out.replaceChildren(empty('', `limu-rs could not load (${(e as Error).message}). Reload the page to try again.`));
  }
}

void main();
