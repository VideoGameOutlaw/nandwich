import { MNEMONIC_HELP } from '../core/isa.ts';

export interface Suggestion {
  text: string;
  detail: string;
}

const DIRECTIVES: readonly Suggestion[] = [
  { text: '.org', detail: 'set the code address' },
  { text: '.data', detail: 'set the data address' },
  { text: '.byte', detail: 'emit bytes' },
  { text: '.word', detail: 'emit instruction words' },
];

const REGISTERS: readonly Suggestion[] = Array.from({ length: 8 }, (_, i) => ({ text: `R${i}`, detail: 'register' }));

/** Suggestions for the word that ends at the caret; empty when there are none. */
export function suggest(line: string, labels: readonly string[]): { word: string; list: Suggestion[] } {
  const none = { word: '', list: [] };
  if (/[;']|\/\//.test(line)) return none;
  const first = /^\s*(?:[A-Za-z_.][\w.]*:\s*)?([A-Za-z.]*)$/.exec(line);
  let word: string;
  let pool: Suggestion[];
  if (first) {
    word = first[1]!;
    pool = [...MNEMONIC_HELP.map((m) => ({ text: m.name, detail: `${m.operands}  ${m.help}`.trim() })), ...DIRECTIVES];
  } else {
    const tail = /([A-Za-z_][\w.]*)$/.exec(line);
    if (!tail) return none;
    word = tail[1]!;
    const mnemonic = /^\s*(?:[A-Za-z_.][\w.]*:\s*)?([A-Za-z]+)/.exec(line)?.[1]?.toUpperCase() ?? '';
    const operands = MNEMONIC_HELP.find((m) => m.name === mnemonic)?.operands ?? '';
    const symbols = labels.map((text) => ({ text, detail: 'label' }));
    // Offer only what can stand in this operand position.
    const index = line.split(',').length - 1;
    const kind = operands.split(',')[index]?.trim() ?? '';
    pool = /^\[?r[ds]\]?$/.test(kind) ? REGISTERS.slice() : kind === '' ? [...REGISTERS, ...symbols] : symbols;
  }
  if (word.length === 0) return none;
  const upper = word.toUpperCase();
  const list = pool.filter((s) => s.text.toUpperCase().startsWith(upper) && s.text.toUpperCase() !== upper);
  return { word, list: list.slice(0, 8) };
}

/** Labels defined in the text as typed, without waiting for the assembler. */
export function labelsIn(source: string): string[] {
  return [...source.matchAll(/^[ \t]*([A-Za-z_][\w.]*):/gm)].map((m) => m[1]!);
}

/** Popup list under the caret. */
export class Completer {
  private readonly source: HTMLTextAreaElement;
  private readonly listEl: HTMLElement;
  private readonly caret: (offset: number) => { x: number; y: number };
  private items: Suggestion[] = [];
  private word = '';
  private selected = 0;

  constructor(
    source: HTMLTextAreaElement,
    listEl: HTMLElement,
    caret: (offset: number) => { x: number; y: number },
  ) {
    this.source = source;
    this.listEl = listEl;
    this.caret = caret;
    source.addEventListener('blur', () => this.close());
    source.addEventListener('click', () => this.close());
    listEl.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const item = (event.target as HTMLElement).closest<HTMLElement>('li');
      if (!item) return;
      this.selected = Number(item.dataset.index);
      this.accept();
    });
  }

  get open(): boolean {
    return !this.listEl.hidden;
  }

  update(): void {
    const at = this.source.selectionStart;
    const text = this.source.value;
    const next = text[at];
    if (at !== this.source.selectionEnd || (next !== undefined && /[\w.]/.test(next))) {
      this.close();
      return;
    }
    const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
    const { word, list } = suggest(line, labelsIn(text));
    this.word = word;
    this.items = list;
    this.selected = 0;
    if (list.length === 0) {
      this.close();
      return;
    }
    this.render();
    const point = this.caret(at - word.length);
    this.listEl.hidden = false;
    const host = this.source.getBoundingClientRect();
    const flip = point.y + this.listEl.offsetHeight > host.height && point.y - 18 > this.listEl.offsetHeight;
    this.listEl.style.left = `${Math.max(0, Math.min(point.x - 6, host.width - this.listEl.offsetWidth - 2))}px`;
    this.listEl.style.top = `${flip ? point.y - 18 - this.listEl.offsetHeight : point.y + 2}px`;
  }

  close(): void {
    this.listEl.hidden = true;
  }

  /** Returns true when the key was used by the popup. */
  handleKey(event: KeyboardEvent): boolean {
    if (event.key === ' ' && event.ctrlKey) {
      event.preventDefault();
      this.update();
      return true;
    }
    if (!this.open) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : this.items.length - 1;
      this.selected = (this.selected + step) % this.items.length;
      this.render();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      this.accept();
    } else if (event.key === 'Escape') {
      this.close();
    } else {
      return false;
    }
    event.preventDefault();
    return true;
  }

  private accept(): void {
    const item = this.items[this.selected];
    this.close();
    if (!item) return;
    const at = this.source.selectionStart;
    const takesOperands = MNEMONIC_HELP.some((m) => m.name === item.text && m.operands !== '');
    const text = item.text + (takesOperands || item.text.startsWith('.') ? ' ' : '');
    this.source.focus();
    this.source.setSelectionRange(at - this.word.length, at);
    // execCommand keeps the edit on the native undo stack.
    if (!document.execCommand('insertText', false, text)) {
      this.source.setRangeText(text, at - this.word.length, at, 'end');
      this.source.dispatchEvent(new Event('input', { bubbles: true }));
    }
    this.close();
  }

  private render(): void {
    this.listEl.textContent = '';
    this.items.forEach((item, i) => {
      const li = document.createElement('li');
      li.dataset.index = String(i);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', i === this.selected ? 'true' : 'false');
      const name = document.createElement('b');
      name.textContent = item.text;
      const detail = document.createElement('span');
      detail.textContent = item.detail;
      li.append(name, detail);
      this.listEl.appendChild(li);
    });
  }
}
