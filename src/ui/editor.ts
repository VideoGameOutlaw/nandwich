import { OPCODE_NAMES } from '../core/isa.ts';

const MNEMONICS = new Set(OPCODE_NAMES);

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
    this.sourceEl.addEventListener('input', () => {
      this.render();
      this.onChange(this.sourceEl.value);
    });
    this.sourceEl.addEventListener('scroll', () => this.syncScroll());
    this.sourceEl.addEventListener('keydown', (event) => {
      if (event.key === 'Tab') {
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
    this.gutterInner.innerHTML = lines.map((_, i) => `<div class="gl">${i + 1}</div>`).join('');
    this.layoutHighlight();
    this.syncScroll();
  }

  private syncScroll(): void {
    const top = this.sourceEl.scrollTop;
    const left = this.sourceEl.scrollLeft;
    this.viewEl.scrollTop = top;
    this.viewEl.scrollLeft = left;
    this.gutterInner.style.transform = `translateY(${-top}px)`;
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
