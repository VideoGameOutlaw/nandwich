import type { Diagnostic } from '../core/assembler.ts';
import { MNEMONIC_HELP } from '../core/isa.ts';
import { Completer } from './complete.ts';

const MNEMONICS = new Set(MNEMONIC_HELP.map((m) => m.name));

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function commentIndex(line: string): number {
  let quote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === "'") quote = false;
      continue;
    }
    if (ch === "'") quote = true;
    else if (ch === ';') return i;
    else if (ch === '/' && line[i + 1] === '/') return i;
  }
  return -1;
}

function highlightCode(code: string): string {
  let out = '';
  let i = 0;
  while (i < code.length) {
    const ch = code[i]!;
    if (/\s/.test(ch)) {
      out += escapeHtml(ch);
      i++;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === '\\') j += 2;
        else if (code[j] === "'") {
          j++;
          break;
        } else j++;
      }
      out += `<span class="tok-num">${escapeHtml(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[0-9A-Fa-fxXbBoO]/.test(code[j]!)) j++;
      out += `<span class="tok-num">${escapeHtml(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    if (/[A-Za-z_.]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_.]/.test(code[j]!)) j++;
      const word = code.slice(i, j);
      let k = j;
      while (k < code.length && /\s/.test(code[k]!)) k++;
      let cls = '';
      if (code[k] === ':') cls = 'tok-label';
      else if (word.startsWith('.')) cls = 'tok-dir';
      else if (/^R[0-7]$/i.test(word)) cls = 'tok-reg';
      else if (MNEMONICS.has(word.toUpperCase())) cls = 'tok-mnem';
      if (cls) out += `<span class="${cls}">${escapeHtml(word)}</span>`;
      else out += escapeHtml(word);
      i = j;
      continue;
    }
    out += escapeHtml(ch);
    i++;
  }
  return out;
}

function highlightLine(line: string): string {
  const idx = commentIndex(line);
  if (idx < 0) return highlightCode(line);
  return `${highlightCode(line.slice(0, idx))}<span class="tok-comment">${escapeHtml(line.slice(idx))}</span>`;
}

export class Editor {
  private readonly sourceEl: HTMLTextAreaElement;
  private readonly viewEl: HTMLElement;
  private readonly gutterEl: HTMLElement;
  private readonly gutterInner: HTMLElement;
  private readonly highlightEl: HTMLElement;
  private readonly wrapEl: HTMLElement;
  private readonly onChange: (source: string) => void;
  private readonly squiggleEl: HTMLElement;
  private readonly completer: Completer;
  private readonly breakpoints = new Set<number>();
  private breakHandler: ((lines: ReadonlySet<number>) => void) | null = null;
  private diagnostics: readonly Diagnostic[] = [];
  private lineCount = 1;
  private lastTop = 0;
  private charWidth = 0;
  private currentLine = 0;
  private readonly lineHeight = 18;
  private readonly padTop = 8;

  constructor(root: HTMLElement, onChange: (source: string) => void) {
    this.sourceEl = root.querySelector('#source') as HTMLTextAreaElement;
    this.viewEl = root.querySelector('#code-view') as HTMLElement;
    this.gutterEl = root.querySelector('#gutter') as HTMLElement;
    this.highlightEl = root.querySelector('#line-highlight') as HTMLElement;
    this.wrapEl = root.querySelector('#code-wrap') as HTMLElement;
    this.onChange = onChange;
    this.gutterInner = document.createElement('div');
    this.gutterInner.className = 'gutter-inner';
    this.gutterEl.appendChild(this.gutterInner);
    this.squiggleEl = root.querySelector('#squiggles') as HTMLElement;
    this.completer = new Completer(
      this.sourceEl,
      root.querySelector('#complete') as HTMLElement,
      (offset) => this.caretPoint(offset),
    );
    this.gutterEl.addEventListener('click', (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('.gl');
      if (row) this.toggleBreakpoint(Number(row.dataset.line));
    });
    this.sourceEl.addEventListener('input', () => {
      this.shiftBreakpoints();
      // Old squiggles no longer match the text; the assembler redraws them.
      this.diagnostics = [];
      this.render();
      this.onChange(this.sourceEl.value);
      this.completer.update();
    });
    this.sourceEl.addEventListener('scroll', () => this.syncScroll());
    this.sourceEl.addEventListener('keydown', (event) => {
      if (this.completer.handleKey(event)) return;
      if (event.key === 'F9') {
        event.preventDefault();
        this.toggleBreakpoint(this.lineAt(this.sourceEl.selectionStart));
      } else if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault();
        const start = this.sourceEl.selectionStart;
        const end = this.sourceEl.selectionEnd;
        this.sourceEl.setRangeText('  ', start, end, 'end');
        this.render();
        this.onChange(this.sourceEl.value);
      }
    });
    this.render();
  }

  getSource(): string {
    return this.sourceEl.value;
  }

  setSource(source: string): void {
    this.sourceEl.value = source;
    this.render();
    this.syncScroll();
  }

  setDiagnostics(list: readonly Diagnostic[]): void {
    this.diagnostics = list;
    this.renderGutter();
    this.layoutSquiggles();
  }

  onBreakpoints(handler: (lines: ReadonlySet<number>) => void): void {
    this.breakHandler = handler;
  }

  clearBreakpoints(): void {
    if (this.breakpoints.size === 0) return;
    this.breakpoints.clear();
    this.renderGutter();
    this.breakHandler?.(this.breakpoints);
  }

  toggleBreakpoint(line: number): void {
    if (!Number.isInteger(line) || line < 1 || line > this.lineCount) return;
    if (!this.breakpoints.delete(line)) this.breakpoints.add(line);
    this.renderGutter();
    this.breakHandler?.(this.breakpoints);
  }

  private lineAt(offset: number): number {
    return this.sourceEl.value.slice(0, offset).split('\n').length;
  }

  /** Keeps breakpoints on their instructions when lines are added or removed. */
  private shiftBreakpoints(): void {
    const count = this.sourceEl.value.split('\n').length;
    const delta = count - this.lineCount;
    if (delta === 0 || this.breakpoints.size === 0) return;
    const at = this.lineAt(this.sourceEl.selectionStart) - Math.max(0, delta);
    const moved = [...this.breakpoints].map((line) => (line > at ? Math.max(at, line + delta) : line));
    this.breakpoints.clear();
    for (const line of moved) if (line <= count) this.breakpoints.add(line);
    this.breakHandler?.(this.breakpoints);
  }

  /** Caret position inside the code area, in pixels. */
  private caretPoint(offset: number): { x: number; y: number } {
    const before = this.sourceEl.value.slice(0, offset);
    const line = before.split('\n').length;
    const column = before.length - (before.lastIndexOf('\n') + 1);
    const left = Number.parseFloat(getComputedStyle(this.sourceEl).paddingLeft) || 0;
    return {
      x: left + column * this.measure() - this.sourceEl.scrollLeft,
      y: this.padTop + line * this.lineHeight - this.sourceEl.scrollTop,
    };
  }

  private measure(): number {
    if (this.charWidth > 0) return this.charWidth;
    const ctx = document.createElement('canvas').getContext('2d');
    const style = getComputedStyle(this.sourceEl);
    if (ctx && style.fontSize) {
      ctx.font = `${style.fontSize} ${style.fontFamily}`;
      this.charWidth = ctx.measureText('0'.repeat(40)).width / 40;
    }
    return this.charWidth || 7;
  }

  private layoutSquiggles(): void {
    const lines = this.sourceEl.value.split('\n');
    const left = Number.parseFloat(getComputedStyle(this.sourceEl).paddingLeft) || 0;
    const cw = this.measure();
    this.squiggleEl.textContent = '';
    for (const d of this.diagnostics.slice(0, 50)) {
      const text = lines[d.line - 1] ?? '';
      const start = Math.max(0, Math.min(d.column - 1, Math.max(0, text.length - 1)));
      const word = /^(?:\[[^\]]*\]?|'[^']*'?|[A-Za-z0-9_.]+|\S)/.exec(text.slice(start));
      const mark = document.createElement('span');
      mark.className = 'squiggle';
      mark.title = d.message;
      mark.style.left = `${left + start * cw - this.sourceEl.scrollLeft}px`;
      mark.style.top = `${this.padTop + (d.line - 1) * this.lineHeight - this.sourceEl.scrollTop}px`;
      mark.style.width = `${Math.max(1, word?.[0].length ?? 1) * cw}px`;
      mark.style.height = `${this.lineHeight}px`;
      this.squiggleEl.appendChild(mark);
    }
  }

  private renderGutter(): void {
    const errors = new Map(this.diagnostics.map((d) => [d.line, d.message]));
    this.gutterInner.textContent = '';
    for (let line = 1; line <= this.lineCount; line++) {
      const row = document.createElement('div');
      row.className = 'gl';
      row.dataset.line = String(line);
      row.textContent = String(line);
      if (this.breakpoints.has(line)) row.classList.add('break');
      const error = errors.get(line);
      if (error !== undefined) row.classList.add('error');
      row.title = error ?? (this.breakpoints.has(line) ? 'Remove breakpoint (F9)' : 'Set breakpoint (F9)');
      this.gutterInner.appendChild(row);
    }
  }

  setCurrentLine(line: number, reveal = false): void {
    this.currentLine = line;
    this.layoutHighlight();
    if (reveal && line > 0) this.scrollToLine(line);
  }

  gotoLine(line: number): void {
    const lines = this.sourceEl.value.split('\n');
    let pos = 0;
    for (let i = 0; i < Math.min(line - 1, lines.length); i++) pos += lines[i]!.length + 1;
    this.sourceEl.focus();
    this.sourceEl.setSelectionRange(pos, pos + (lines[line - 1]?.length ?? 0));
    this.setCurrentLine(line, true);
  }

  focus(): void {
    this.sourceEl.focus();
  }

  private render(): void {
    const lines = this.sourceEl.value.split('\n');
    this.viewEl.innerHTML = lines.map((line) => `<span class="cl">${highlightLine(line) || ' '}</span>`).join('\n');
    this.lineCount = lines.length;
    this.renderGutter();
    this.layoutHighlight();
    this.syncScroll();
  }

  private syncScroll(): void {
    const top = this.sourceEl.scrollTop;
    const left = this.sourceEl.scrollLeft;
    this.viewEl.scrollTop = top;
    this.viewEl.scrollLeft = left;
    this.gutterInner.style.transform = `translateY(${-top}px)`;
    if (top !== this.lastTop) this.completer.close();
    this.lastTop = top;
    this.layoutSquiggles();
    this.layoutHighlight();
  }

  private layoutHighlight(): void {
    if (this.currentLine <= 0) {
      this.highlightEl.style.display = 'none';
      return;
    }
    const top = this.padTop + (this.currentLine - 1) * this.lineHeight - this.sourceEl.scrollTop;
    this.highlightEl.style.display = 'block';
    this.highlightEl.style.top = `${top}px`;
    this.highlightEl.style.height = `${this.lineHeight}px`;
  }

  private scrollToLine(line: number): void {
    const top = this.padTop + (line - 1) * this.lineHeight;
    const visible = this.wrapEl.clientHeight;
    if (top < this.sourceEl.scrollTop + this.lineHeight || top > this.sourceEl.scrollTop + visible - this.lineHeight * 2) {
      this.sourceEl.scrollTop = Math.max(0, top - visible / 2);
      this.syncScroll();
    }
  }
}
