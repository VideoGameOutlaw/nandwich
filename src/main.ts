import './style.css';
import { GateCpu } from './core/cpu.ts';
import { assemble, type Diagnostic } from './core/assembler.ts';
import { disassemble } from './core/disassembler.ts';
import { decodeTeletype } from './core/emulator.ts';
import { DEFAULT_SAMPLE, SAMPLES, sampleById, type Sample } from './core/programs.ts';
import { Editor } from './ui/editor.ts';
import { Schematic } from './ui/schematic.ts';
import {
  HZ_MAX,
  decodeHash,
  encodeHash,
  type ShareState,
  type ThemeName,
} from './ui/hash.ts';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

const cpu = new GateCpu();
const sampleSelect = el<HTMLSelectElement>('sample');
const sourceRoot = el<HTMLElement>('editor');
const runButton = el<HTMLButtonElement>('run');
const stepInstrButton = el<HTMLButtonElement>('step-instr');
const stepClockButton = el<HTMLButtonElement>('step-clock');
const resetButton = el<HTMLButtonElement>('reset');
const themeButton = el<HTMLButtonElement>('theme');
const tourButton = el<HTMLButtonElement>('tour');
const shareButton = el<HTMLButtonElement>('share');
const speedInput = el<HTMLInputElement>('speed');
const speedLabel = el<HTMLOutputElement>('speed-label');
const crumbEl = el<HTMLElement>('crumb');
const tooltipEl = el<HTMLElement>('tooltip');
const asmStatus = el<HTMLElement>('asm-status');
const pcLineEl = el<HTMLElement>('pc-line');
const diagnosticEl = el<HTMLElement>('diagnostic');
const regsEl = el<HTMLElement>('regs');
const flagsEl = el<HTMLElement>('flags');
const pcRaEl = el<HTMLElement>('pc-ra');
const currentInstrEl = el<HTMLElement>('current-instr');
const cycleEl = el<HTMLElement>('cycle-count');
const displayCanvas = el<HTMLCanvasElement>('display');
const teletypeEl = el<HTMLElement>('teletype');
const memoryEl = el<HTMLElement>('memory');
const memoryPanel = el<HTMLDetailsElement>('memory-panel');
const gateTableEl = el<HTMLElement>('gate-table');
const gateTotalEl = el<HTMLElement>('gate-total');
const gateNoteEl = el<HTMLElement>('gate-note');
const stageStats = el<HTMLElement>('stage-stats');
const tourCard = el<HTMLElement>('tour-card');
const tourTitle = el<HTMLElement>('tour-title');
const tourText = el<HTMLElement>('tour-text');
const tourCount = el<HTMLElement>('tour-count');
const toastEl = el<HTMLElement>('toast');
const canvas = el<HTMLCanvasElement>('schematic');
const displayCtx = displayCanvas.getContext('2d');
const sheet = el<HTMLElement>('side');
const sheetGrip = el<HTMLElement>('sheet-grip');
const errorEl = el<HTMLElement>('webgl-error');

for (const sample of SAMPLES) {
  const option = document.createElement('option');
  option.value = sample.id;
  option.textContent = sample.name;
  sampleSelect.appendChild(option);
}
const customOption = document.createElement('option');
customOption.value = 'custom';
customOption.textContent = 'Custom';
sampleSelect.appendChild(customOption);

let schematic: Schematic | null = null;
try {
  schematic = new Schematic(canvas, cpu);
} catch (err) {
  errorEl.hidden = false;
  errorEl.textContent = `The schematic needs Canvas 2D, which this browser did not provide. The CPU and side panels still run. ${err instanceof Error ? err.message : ''}`;
}
const scene = schematic;

let currentSample: Sample = sampleById(DEFAULT_SAMPLE);
let currentSampleId = currentSample.id;
let code: Uint16Array = new Uint16Array(256);
let data: Uint8Array = new Uint8Array(256);
let lineForWord: Int32Array = new Int32Array(256).fill(-1);
let words = 0;
let diagnostics: Diagnostic[] = [];
let speedHz = currentSample.suggestedHz;
let running = false;
let cycles = 0;
let lastLine = 0;
let lastWord = 0;
let lastTeletypeCount = -1;
let lastMemoryAt = 0;
let lastUiAt = 0;
let accumulator = 0;
let hashTimer: ReturnType<typeof setTimeout> | undefined;
let assembleTimer: ReturnType<typeof setTimeout> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let tourIndex = -1;
let theme: ThemeName = 'light';

const editor = new Editor(sourceRoot, (source) => {
  const id = matchSample(source);
  currentSampleId = id;
  sampleSelect.value = id;
  scheduleAssemble(source);
  scheduleHash();
  if (running) setRunning(false);
});

function savedTheme(): ThemeName {
  try {
    const value = localStorage.getItem('nandwich-theme');
    if (value === 'dark' || value === 'light') return value;
  } catch {
    // Storage can be unavailable; the in-memory theme still works.
  }
  return 'light';
}

function applyTheme(next: ThemeName): void {
  theme = next;
  document.documentElement.dataset.theme = next;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', next === 'dark' ? '#151917' : '#edf5ea');
  themeButton.innerHTML = next === 'dark' ? SUN : MOON;
  themeButton.setAttribute('aria-label', next === 'dark' ? 'Use light theme' : 'Use dark theme');
  scene?.setTheme(next);
  try {
    localStorage.setItem('nandwich-theme', next);
  } catch {
    // Ignore storage failures.
  }
  drawDisplay();
}

function sliderToHz(value: number): number {
  if (value >= 99.5) return HZ_MAX;
  return Math.max(1, Math.round(Math.pow(HZ_MAX, value / 100)));
}

function hzToSlider(hz: number): number {
  if (hz >= HZ_MAX) return 100;
  return Math.max(0, Math.min(100, (Math.log(hz) / Math.log(HZ_MAX)) * 100));
}

function speedText(hz: number): string {
  if (hz >= HZ_MAX) return 'MAX';
  if (hz >= 1000) return `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} kHz`;
  return `${Math.round(hz)} Hz`;
}

function setSpeed(hz: number): void {
  speedHz = Math.max(1, Math.min(HZ_MAX, Math.round(hz)));
  speedInput.value = String(hzToSlider(speedHz));
  speedLabel.textContent = speedText(speedHz);
  scheduleHash();
}

function cancelAssemble(): void {
  if (assembleTimer !== undefined) {
    clearTimeout(assembleTimer);
    assembleTimer = undefined;
  }
}

function scheduleAssemble(source: string): void {
  cancelAssemble();
  asmStatus.textContent = 'assembling…';
  assembleTimer = setTimeout(() => {
    assembleTimer = undefined;
    assembleNow(source, true);
  }, 180);
}

function assembleNow(source: string, reset: boolean): boolean {
  const result = assemble(source);
  diagnostics = result.diagnostics;
  if (diagnostics.length > 0) {
    const first = diagnostics[0]!;
    asmStatus.textContent = `${diagnostics.length} error${diagnostics.length === 1 ? '' : 's'}`;
    diagnosticEl.hidden = false;
    diagnosticEl.textContent = `line ${first.line}:${first.column}  ${first.message}`;
    diagnosticEl.onclick = () => editor.gotoLine(first.line);
    editor.setCurrentLine(first.line, true);
    return false;
  }
  diagnosticEl.hidden = true;
  code = result.code;
  data = result.data;
  lineForWord = result.lineForWord;
  words = result.words;
  asmStatus.textContent = `${words} instruction${words === 1 ? '' : 's'} · ${cpu.netlist.gateCount.toLocaleString()} NAND gates`;
  if (reset) {
    cpu.loadProgram(code, data);
    cycles = 0;
    lastLine = lineForWord[0] ?? 0;
    lastWord = code[0] ?? 0;
    editor.setCurrentLine(lastLine);
    setRunning(false);
    updateUI(true);
    scene?.requestRender();
  }
  return true;
}

function matchSample(source: string): string {
  for (const sample of SAMPLES) if (sample.source === source) return sample.id;
  return 'custom';
}

function loadSample(id: string): void {
  const sample = sampleById(id);
  currentSample = sample;
  currentSampleId = sample.id;
  sampleSelect.value = sample.id;
  editor.setSource(sample.source);
  setSpeed(sample.suggestedHz);
  assembleNow(sample.source, true);
  editor.setCurrentLine(lineForWord[0] ?? 0);
  scheduleHash();
}

function setRunning(next: boolean): void {
  if (next && assembleTimer !== undefined) {
    cancelAssemble();
    assembleNow(editor.getSource(), true);
  }
  if (next && cpu.isHalted()) {
    showToast('CPU is halted. Reset to run again.');
    return;
  }
  running = next;
  runButton.setAttribute('aria-pressed', next ? 'true' : 'false');
  runButton.innerHTML = next ? `${PAUSE}<span>pause</span>` : `${PLAY}<span>run</span>`;
  runButton.classList.toggle('active', next);
  scene?.setRunning(next);
}

function doStep(): void {
  if (cpu.isHalted()) {
    showToast('CPU is halted. Reset to run again.');
    return;
  }
  const pc = cpu.readPc();
  lastLine = lineForWord[pc] ?? 0;
  lastWord = code[pc] ?? 0;
  cpu.step();
  cycles++;
  updateUI(true);
  editor.setCurrentLine(lastLine, true);
  scene?.requestRender();
}

function resetCpu(): void {
  setRunning(false);
  cancelAssemble();
  if (!assembleNow(editor.getSource(), true)) return;
  lastLine = lineForWord[0] ?? 0;
  lastWord = code[0] ?? 0;
  editor.setCurrentLine(lastLine);
  updateUI(true);
  scene?.requestRender();
}

function updateRegisters(): void {
  const regs = cpu.readRegs();
  const children = regsEl.children;
  for (let i = 0; i < 8; i++) {
    const cell = children[i] as HTMLElement | undefined;
    if (!cell) continue;
    const value = regs[i] ?? 0;
    const valueEl = cell.querySelector('.reg-value') as HTMLElement | null;
    if (valueEl) valueEl.textContent = value.toString(16).toUpperCase().padStart(2, '0');
    const bar = cell.querySelector('.reg-bits') as HTMLElement | null;
    if (bar) {
      bar.textContent = value.toString(2).padStart(8, '0');
    }
  }
}

function updateFlags(): void {
  const flags = cpu.readFlags();
  const items = flagsEl.querySelectorAll('[data-flag]');
  items.forEach((item) => {
    const key = (item as HTMLElement).dataset.flag;
    const value = key === 'z' ? flags.z : key === 'n' ? flags.n : flags.c;
    item.classList.toggle('on', value === 1);
  });
}

function updateTeletype(): void {
  const count = cpu.memory.teletype.length;
  if (count === lastTeletypeCount) return;
  lastTeletypeCount = count;
  const text = decodeTeletype(cpu.memory.teletype);
  teletypeEl.textContent = text;
  teletypeEl.scrollTop = teletypeEl.scrollHeight;
}

function updateMemory(): void {
  if (!memoryPanel.open) return;
  const now = performance.now();
  if (now - lastMemoryAt < 100) return;
  lastMemoryAt = now;
  const lines: string[] = [];
  for (let row = 0; row < 16; row++) {
    let line = `${row.toString(16).toUpperCase().padStart(2, '0')}  `;
    for (let col = 0; col < 16; col++) {
      const value = cpu.memory.ram[row * 16 + col] ?? 0;
      line += value.toString(16).toUpperCase().padStart(2, '0');
      line += col === 15 ? '' : ' ';
    }
    lines.push(line);
  }
  memoryEl.textContent = lines.join('\n');
}

function drawDisplay(): void {
  if (!displayCtx) return;
  const style = getComputedStyle(document.documentElement);
  const high = style.getPropertyValue('--high').trim() || '#d6401a';
  const paper = style.getPropertyValue('--paper').trim() || '#edf5ea';
  const line = style.getPropertyValue('--line').trim() || '#a8c0b1';
  const size = 16;
  const cell = displayCanvas.width / 16;
  displayCtx.fillStyle = paper;
  displayCtx.fillRect(0, 0, displayCanvas.width, displayCanvas.height);
  const ram = cpu.memory.ram;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const byte = ram[0x80 + y * 2 + (x >> 3)] ?? 0;
      if ((byte >> (x & 7)) & 1) {
        displayCtx.fillStyle = high;
        displayCtx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
  }
  displayCtx.strokeStyle = line;
  displayCtx.globalAlpha = 0.35;
  displayCtx.lineWidth = 1;
  displayCtx.beginPath();
  for (let i = 0; i <= 16; i++) {
    displayCtx.moveTo(i * cell + 0.5, 0);
    displayCtx.lineTo(i * cell + 0.5, displayCanvas.height);
    displayCtx.moveTo(0, i * cell + 0.5);
    displayCtx.lineTo(displayCanvas.width, i * cell + 0.5);
  }
  displayCtx.stroke();
  displayCtx.globalAlpha = 1;
}

function updateUI(force = false): void {
  const now = performance.now();
  if (!force && now - lastUiAt < 50) return;
  lastUiAt = now;
  updateRegisters();
  updateFlags();
  const pc = cpu.readPc();
  const ra = cpu.readRa();
  const halted = cpu.isHalted();
  pcRaEl.textContent = `PC ${pc.toString(16).toUpperCase().padStart(2, '0')} · RA ${ra.toString(16).toUpperCase().padStart(2, '0')}`;
  cycleEl.textContent = `${cycles.toLocaleString()} cycle${cycles === 1 ? '' : 's'}`;
  currentInstrEl.textContent = `${
    lastLine > 0 ? String(lastLine).padStart(3, ' ') : '   '
  }  ${disassemble(lastWord)}${halted ? '   ; halted' : ''}`;
  const line = lineForWord[pc] ?? 0;
  const shownLine = lastLine || line;
  pcLineEl.textContent = shownLine > 0 ? `line ${shownLine}` : '';
  if (!running && diagnostics.length === 0) {
    editor.setCurrentLine(shownLine);
  }
  updateTeletype();
  updateMemory();
  drawDisplay();
  stageStats.textContent = `${cpu.netlist.gateCount.toLocaleString()} gates · ${cpu.netlist.criticalPath} NAND deep · ${cycles.toLocaleString()} cycles`;
}

function renderCrumb(path: import('./ui/schematic.ts').SceneNode[]): void {
  crumbEl.textContent = '';
  path.forEach((node, index) => {
    if (index > 0) {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '/';
      crumbEl.appendChild(sep);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = index === path.length - 1 ? 'crumb-item current' : 'crumb-item';
    button.textContent = node.info.id === 'cpu' ? 'CPU' : node.info.label;
    button.addEventListener('click', () => scene?.focusNode(node.info.id));
    crumbEl.appendChild(button);
  });
}

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer !== undefined) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2400);
}

function scheduleHash(): void {
  if (hashTimer !== undefined) clearTimeout(hashTimer);
  hashTimer = setTimeout(writeHash, 260);
}

function writeHash(): void {
  const cam = scene?.cameraState() ?? { x: 0, y: 0, zoom: 0.5 };
  const state: ShareState = {
    sample: currentSampleId,
    hz: speedHz,
    theme,
    zoom: cam.zoom,
    x: cam.x,
    y: cam.y,
  };
  const source = editor.getSource();
  if (source !== currentSample.source) state.source = source;
  const hash = encodeHash(state);
  if (location.hash !== `#${hash}`) {
    history.replaceState(null, '', `#${hash}`);
  }
}

const TOUR: Array<{
  title: string;
  text: string;
  node: string;
  gate?: boolean;
  fit?: boolean;
}> = [
  {
    title: 'One gate',
    text: 'Everything here is a two-input NAND. Its output is low only when both inputs are high.',
    node: 'decoder',
    gate: true,
  },
  {
    title: 'Invert and combine',
    text: 'Tie the inputs together and a NAND becomes NOT. AND, OR and XOR are a handful of NANDs each.',
    node: 'logic',
    gate: true,
  },
  {
    title: 'Add with carries',
    text: 'A full adder sums three bits. Eight full adders, split into two lookahead blocks, form the 8-bit adder.',
    node: 'cla',
  },
  {
    title: 'The ALU',
    text: 'The arithmetic unit adds, subtracts, shifts and compares. Z, N and C are captured in three flip-flops.',
    node: 'alu',
  },
  {
    title: 'State',
    text: 'Each register bit is a positive-edge D flip-flop made from nine NANDs and a shared clock inverter.',
    node: 'reg0',
    gate: true,
  },
  {
    title: 'Decode',
    text: 'Five opcode bits become thirty-two decode lines. The control unit turns them into write enables and mux selects.',
    node: 'decoder',
  },
  {
    title: 'Program counter',
    text: 'One 16-bit instruction is fetched per clock. Branches load a new address; CALL saves the return address in RA.',
    node: 'pc',
  },
  {
    title: 'Memory',
    text: '256 bytes of RAM, the 16x16 display and the teletype share one address space. Writes happen on the clock edge.',
    node: 'memory',
  },
  {
    title: 'The whole machine',
    text: 'That is Nandwich: a few thousand NANDs, one clock, executing the program in the editor through real gates.',
    node: 'cpu',
    fit: true,
  },
];

function applyTourStep(): void {
  const step = TOUR[tourIndex];
  if (!step) return;
  tourTitle.textContent = step.title;
  tourText.textContent = step.text;
  tourCount.textContent = `${tourIndex + 1} / ${TOUR.length}`;
  if (step.fit) scene?.fitAll();
  else if (step.gate) scene?.focusGate(step.node, 0);
  else scene?.focusNode(step.node);
}

function startTour(): void {
  setRunning(false);
  tourIndex = 0;
  tourCard.hidden = false;
  applyTourStep();
}

function endTour(): void {
  tourIndex = -1;
  tourCard.hidden = true;
}

function nextTour(): void {
  if (tourIndex < 0) startTour();
  else if (tourIndex >= TOUR.length - 1) endTour();
  else {
    tourIndex++;
    applyTourStep();
  }
}

function prevTour(): void {
  if (tourIndex > 0) {
    tourIndex--;
    applyTourStep();
  }
}

function computeGateBudget(): Array<{ label: string; count: number }> {
  const find = (id: string, from = cpu.blocks): import('./core/cpu.ts').BlockInfo | undefined => {
    if (from.id === id) return from;
    for (const child of from.children) {
      const found = find(id, child);
      if (found) return found;
    }
    return undefined;
  };
  const range = (id: string): number => {
    const block = find(id);
    return block ? Math.max(0, block.gateEnd - block.gateStart) : 0;
  };
  const control = range('decoder') + range('alu-control') + range('flags');
  const regfile = range('regfile');
  const alu = range('alu');
  const pc = range('pc');
  const buses = range('buses');
  const total = cpu.netlist.gateCount;
  const other = Math.max(0, total - control - regfile - alu - pc - buses);
  return [
    { label: 'Control', count: control },
    { label: 'Registers', count: regfile },
    { label: 'ALU', count: alu },
    { label: 'PC + branch', count: pc },
    { label: 'Buses', count: buses },
    { label: 'Writeback / clock', count: other },
  ];
}

function renderGateBudget(): void {
  const rows = computeGateBudget();
  const max = Math.max(...rows.map((r) => r.count), 1);
  gateTableEl.textContent = '';
  for (const row of rows) {
    const line = document.createElement('div');
    line.className = 'gate-row';
    const label = document.createElement('span');
    label.className = 'gate-label';
    label.textContent = row.label;
    const barWrap = document.createElement('span');
    barWrap.className = 'gate-bar-wrap';
    const bar = document.createElement('span');
    bar.className = 'gate-bar';
    bar.style.width = `${(row.count / max) * 100}%`;
    barWrap.appendChild(bar);
    const count = document.createElement('span');
    count.className = 'gate-count';
    count.textContent = row.count.toLocaleString();
    line.append(label, barWrap, count);
    gateTableEl.appendChild(line);
  }
  gateTotalEl.textContent = `${cpu.netlist.gateCount.toLocaleString()} NANDs`;
  gateNoteEl.textContent = `Critical path: ${cpu.netlist.criticalPath} NAND delays. ${cpu.netlist.wireCount.toLocaleString()} wires. RAM, display and teletype are device models, not gates. Branch selection gates are counted with the PC.`;
}

function setupRegisters(): void {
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

function setupFlags(): void {
  flagsEl.textContent = '';
  for (const key of ['z', 'n', 'c']) {
    const flag = document.createElement('span');
    flag.className = 'flag';
    flag.dataset.flag = key;
    flag.textContent = key.toUpperCase();
    flagsEl.appendChild(flag);
  }
}

function applySharedState(): void {
  const shared = decodeHash(location.hash);
  const sample = shared.sample ? sampleById(shared.sample) : sampleById(DEFAULT_SAMPLE);
  currentSample = sample;
  currentSampleId = shared.source ? 'custom' : sample.id;
  theme = shared.theme ?? savedTheme();
  applyTheme(theme);
  setSpeed(shared.hz ?? sample.suggestedHz);
  setupRegisters();
  setupFlags();
  renderGateBudget();
  const source = shared.source ?? sample.source;
  sampleSelect.value = shared.source ? 'custom' : sample.id;
  editor.setSource(source);
  const ok = assembleNow(source, true);
  if (!ok) editor.setCurrentLine(diagnostics[0]?.line ?? 0);
  if (shared.zoom !== undefined && shared.x !== undefined && shared.y !== undefined) {
    scene?.setCamera(shared.x, shared.y, shared.zoom);
  }
  updateUI(true);
}

const PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5 13 8l-9 5.5z" fill="currentColor"/></svg>';
const PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2h3v12H4zM9 2h3v12H9z" fill="currentColor"/></svg>';
const MOON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.8 2.2a6 6 0 1 0 3 11.1 5 5 0 0 1-3-11.1z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
const SUN = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M13 3l-1.4 1.4M4.4 11.6 3 13" stroke="currentColor" stroke-width="1.4"/></svg>';

runButton.addEventListener('click', () => setRunning(!running));
stepInstrButton.addEventListener('click', () => {
  setRunning(false);
  doStep();
});
stepClockButton.addEventListener('click', () => {
  setRunning(false);
  doStep();
});
resetButton.addEventListener('click', resetCpu);
themeButton.addEventListener('click', () => {
  applyTheme(theme === 'dark' ? 'light' : 'dark');
  scheduleHash();
});
tourButton.addEventListener('click', () => {
  if (tourIndex >= 0) endTour();
  else startTour();
});
shareButton.addEventListener('click', () => {
  writeHash();
  const url = location.href;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(
      () => showToast('URL copied'),
      () => showToast('Copy failed'),
    );
  } else {
    showToast('Copy failed');
  }
});
el<HTMLButtonElement>('tour-next').addEventListener('click', nextTour);
el<HTMLButtonElement>('tour-prev').addEventListener('click', prevTour);
el<HTMLButtonElement>('tour-close').addEventListener('click', endTour);
el<HTMLButtonElement>('zoom-in').addEventListener('click', () => scene?.zoomBy(1.3));
el<HTMLButtonElement>('zoom-out').addEventListener('click', () => scene?.zoomBy(1 / 1.3));
el<HTMLButtonElement>('fit').addEventListener('click', () => scene?.fitAll());
sampleSelect.addEventListener('change', () => {
  if (sampleSelect.value === 'custom') {
    editor.focus();
    return;
  }
  loadSample(sampleSelect.value);
});
speedInput.addEventListener('input', () => {
  setSpeed(sliderToHz(Number(speedInput.value)));
});
speedInput.addEventListener('change', () => scheduleHash());
sheetGrip.addEventListener('click', () => {
  const collapsed = sheet.classList.toggle('collapsed');
  sheetGrip.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  sheetGrip.setAttribute('aria-label', collapsed ? 'Expand panel' : 'Collapse panel');
});
sheetGrip.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    sheetGrip.click();
  }
});
window.addEventListener('resize', () => scene?.requestRender());
for (const event of ['pointerup', 'wheel', 'dblclick', 'keyup'] as const) {
  canvas.addEventListener(event, () => scheduleHash(), { passive: true });
}
let pausedByHiding = false;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pausedByHiding = running;
    if (running) setRunning(false);
  } else {
    if (pausedByHiding && !running) setRunning(true);
    pausedByHiding = false;
    scene?.requestRender();
  }
});
window.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement | null;
  const typing = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.tagName === 'SELECT');
  if (typing) return;
  if (event.key === ' ') {
    event.preventDefault();
    setRunning(!running);
  } else if (event.key === ']') {
    setRunning(false);
    doStep();
  } else if (event.key === '.') {
    setRunning(false);
    doStep();
  } else if (event.key.toLowerCase() === 'r') {
    resetCpu();
  } else if (event.key.toLowerCase() === 't') {
    if (tourIndex >= 0) endTour();
    else startTour();
  } else if (tourIndex >= 0 && event.key === 'Escape') {
    endTour();
  } else if (tourIndex >= 0 && event.key === 'ArrowRight') {
    event.preventDefault();
    nextTour();
  } else if (tourIndex >= 0 && event.key === 'ArrowLeft') {
    event.preventDefault();
    prevTour();
  }
});

scene?.onHover((hover) => {
  if (!hover) {
    tooltipEl.hidden = true;
    return;
  }
  tooltipEl.hidden = false;
  tooltipEl.textContent = hover.text;
  const maxX = canvas.clientWidth - tooltipEl.offsetWidth - 8;
  const maxY = canvas.clientHeight - tooltipEl.offsetHeight - 8;
  tooltipEl.style.left = `${Math.max(8, Math.min(maxX, hover.x + 14))}px`;
  tooltipEl.style.top = `${Math.max(8, Math.min(maxY, hover.y + 14))}px`;
});
scene?.onFocus((path) => {
  renderCrumb(path);
  scheduleHash();
});

let lastFrame = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.12, (now - lastFrame) / 1000);
  lastFrame = now;
  if (running) {
    if (speedHz >= HZ_MAX) {
      const start = performance.now();
      let count = 0;
      while (count < 2000 && performance.now() - start < 7) {
        if (cpu.isHalted()) break;
        const pc = cpu.readPc();
        lastLine = lineForWord[pc] ?? 0;
        lastWord = code[pc] ?? 0;
        cpu.step();
        cycles++;
        count++;
      }
    } else {
      accumulator += dt * speedHz;
      let count = Math.floor(accumulator);
      accumulator -= count;
      if (count > 3000) {
        count = 3000;
        accumulator = 0;
      }
      for (let i = 0; i < count; i++) {
        if (cpu.isHalted()) break;
        const pc = cpu.readPc();
        lastLine = lineForWord[pc] ?? 0;
        lastWord = code[pc] ?? 0;
        cpu.step();
        cycles++;
      }
    }
    if (cpu.isHalted()) {
      setRunning(false);
      updateUI(true);
    }
  }
  updateUI();
  requestAnimationFrame(frame);
}

applySharedState();
if (location.hash.length === 0) writeHash();
if (diagnostics.length === 0) setRunning(true);
requestAnimationFrame(frame);
