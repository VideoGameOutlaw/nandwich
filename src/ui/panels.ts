import type { GateCpu } from '../core/cpu.ts';

/** Fills the gate budget panel: one bar per top-level block. */
export function renderGateBudget(cpu: GateCpu, table: HTMLElement, total: HTMLElement, note: HTMLElement): void {
  const rows = cpu.blocks.children
    .filter((block) => block.kind !== 'memory')
    .map((block) => ({ label: block.label, count: block.gateEnd - block.gateStart }));
  rows.push({ label: 'Clock inverter', count: cpu.netlist.gateCount - rows.reduce((sum, r) => sum + r.count, 0) });
  const max = Math.max(...rows.map((r) => r.count), 1);
  table.textContent = '';
  for (const row of rows) {
    const line = document.createElement('div');
    line.className = 'gate-row';
    const label = document.createElement('span');
    label.className = 'gate-label';
    label.textContent = row.label;
    const wrap = document.createElement('span');
    wrap.className = 'gate-bar-wrap';
    const bar = document.createElement('span');
    bar.className = 'gate-bar';
    bar.style.width = `${(row.count / max) * 100}%`;
    wrap.appendChild(bar);
    const count = document.createElement('span');
    count.className = 'gate-count';
    count.textContent = row.count.toLocaleString();
    line.append(label, wrap, count);
    table.appendChild(line);
  }
  const net = cpu.netlist;
  total.textContent = `${net.gateCount.toLocaleString()} NANDs`;
  note.textContent = `Critical path: ${net.criticalPath} NAND delays between flip-flops. ${net.flipFlops.length} flip-flops, ${net.wireCount.toLocaleString()} wires. RAM, display and teletype are device models, not gates.`;
}

export function setupRegisters(regsEl: HTMLElement): void {
  regsEl.textContent = '';
  for (let i = 0; i < 8; i++) {
    const cell = document.createElement('div');
    cell.className = 'reg';
    const name = document.createElement('span');
    name.className = 'reg-name';
    name.textContent = `R${i}`;
    const value = document.createElement('span');
    value.className = 'reg-value';
    value.textContent = '00';
    const bits = document.createElement('span');
    bits.className = 'reg-bits';
    bits.textContent = '00000000';
    cell.append(name, value, bits);
    regsEl.appendChild(cell);
  }
}

export function setupFlags(flagsEl: HTMLElement): void {
  flagsEl.textContent = '';
  for (const key of ['z', 'n', 'c']) {
    const flag = document.createElement('span');
    flag.className = 'flag';
    flag.dataset.flag = key;
    flag.textContent = key.toUpperCase();
    flagsEl.appendChild(flag);
  }
}
