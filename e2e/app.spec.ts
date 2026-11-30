import { test, expect, type Page } from '@playwright/test';

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

async function setSpeedToMax(page: Page): Promise<void> {
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#speed');
    if (!input) throw new Error('speed input missing');
    input.value = '100';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('loads, draws the schematic, and runs a program through the gates', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('#source')).toHaveValue(/Diagonal bits on 16x16/);
  await expect(page.locator('#schematic')).toBeVisible();
  await page.waitForTimeout(600);

  const canvas = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('#schematic');
    if (!c) throw new Error('canvas missing');
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('2d missing');
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    let warm = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      if (r + g + b < 420) dark++;
      if (r > 150 && g < 120) warm++;
    }
    return { width: c.width, height: c.height, dark, warm };
  });
  expect(canvas.width).toBeGreaterThan(300);
  expect(canvas.dark).toBeGreaterThan(400);

  await expect.poll(async () => {
    return page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('#display');
      if (!c) return 0;
      const ctx = c.getContext('2d');
      if (!ctx) return 0;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < data.length; i += 4) {
        if ((data[i] ?? 0) > 150 && (data[i + 1] ?? 255) < 140) lit++;
      }
      return lit;
    });
  }, { timeout: 30_000 }).toBeGreaterThan(20);
  await expect(page.locator('#cycle-count')).toContainText('cycle');

  const changed = await page.evaluate(async () => {
    const c = document.querySelector<HTMLCanvasElement>('#schematic');
    if (!c) return 0;
    const ctx = c.getContext('2d');
    if (!ctx) return 0;
    const before = ctx.getImageData(0, 0, c.width, c.height).data;
    await new Promise((resolve) => setTimeout(resolve, 350));
    const after = ctx.getImageData(0, 0, c.width, c.height).data;
    let count = 0;
    for (let i = 0; i < before.length; i += 4) {
      const d =
        Math.abs((before[i] ?? 0) - (after[i] ?? 0)) +
        Math.abs((before[i + 1] ?? 0) - (after[i + 1] ?? 0)) +
        Math.abs((before[i + 2] ?? 0) - (after[i + 2] ?? 0));
      if (d > 30) count++;
    }
    return count;
  });
  expect(changed).toBeGreaterThan(500);
  expect(errors).toEqual([]);
});

test('step, reset, theme, tour, and sample controls work', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await page.click('#reset');
  const before = await page.locator('#cycle-count').textContent();
  await page.click('#step-instr');
  const after = await page.locator('#cycle-count').textContent();
  expect(before).not.toBe(after);

  await page.click('#step-clock');
  await expect(page.locator('#cycle-count')).toContainText('2');

  await page.click('#theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.click('#theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.click('#tour');
  await expect(page.locator('#tour-card')).toBeVisible();
  await expect(page.locator('#tour-count')).toHaveText('1 / 10');
  await page.click('#tour-next');
  await expect(page.locator('#tour-count')).toHaveText('2 / 10');
  await page.click('#tour-close');
  await expect(page.locator('#tour-card')).toBeHidden();

  await page.selectOption('#sample', 'bitmap');
  await expect(page.locator('#source')).toHaveValue(/Diagonal bits on 16x16/);
  await expect(page.locator('#source')).toHaveValue(/ST R3, \[R2\]/);

  await page.selectOption('#sample', 'teletype');
  await setSpeedToMax(page);
  await page.click('#reset');
  await page.click('#run');
  await expect.poll(async () => page.locator('#teletype').textContent(), { timeout: 30_000 }).toContain('NANDWICH');
  await page.click('#share');
  await expect(page.locator('#toast')).toBeVisible();
  expect(errors).toEqual([]);
});

test('assembler errors are shown with a line and column', async ({ page }) => {
  await page.goto('/');
  await page.fill('#source', 'LI R0, 1\nBOGUS R1\n');
  await expect(page.locator('#diagnostic')).toBeVisible();
  await expect(page.locator('#diagnostic')).toContainText('line 2');
  await expect(page.locator('#diagnostic')).toContainText('unknown mnemonic');
});

test('hash state is validated and clamped', async ({ page }) => {
  await page.goto('/#s=primes&hz=123&t=d&z=2&x=100&y=200');
  await expect(page.locator('#sample')).toHaveValue('primes');
  await expect(page.locator('#speed-label')).toHaveText('123 Hz');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.goto('/#s=NOPE&hz=-5&t=x&z=999&x=1e99&y=abc&src=%%%');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#sample')).toHaveValue('bitmap');
  await expect(page.locator('#speed-label')).toHaveText('1 Hz');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('mobile layout has no horizontal overflow and the sheet collapses', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#schematic')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(overflow).toBe(true);
  const box = await page.locator('#schematic').boundingBox();
  expect(box?.height ?? 0).toBeGreaterThan(180);
  await expect(page.locator('#sheet-grip')).toBeVisible();
  await page.click('#sheet-grip');
  await expect(page.locator('#side')).toHaveClass(/collapsed/);
  await page.click('#sheet-grip');
  await expect(page.locator('#side')).not.toHaveClass(/collapsed/);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(150);
  const narrow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(narrow).toBe(true);
});

test('zoom and pan are interactive and shareable', async ({ page }) => {
  await page.goto('/');
  const box = await page.locator('#schematic').boundingBox();
  if (!box) throw new Error('no canvas');
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
  await page.mouse.wheel(0, -420);
  await page.waitForTimeout(350);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const hash = await page.evaluate(() => location.hash);
  expect(hash).toContain('z=');
  expect(hash).toContain('x=');
  await page.click('#zoom-in');
  await page.waitForTimeout(250);
  await page.click('#zoom-out');
  await page.click('#fit');
  await page.waitForTimeout(500);
});

test('display animates for an edited custom program', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await page.fill('#source', 'LI R0, 0xFF\nLI R1, 0x80\nST R0, [R1]\nHLT\n');
  await expect(page.locator('#diagnostic')).toBeHidden();
  await setSpeedToMax(page);
  await page.click('#reset');
  await page.click('#run');
  await expect.poll(async () => page.locator('#cycle-count').textContent()).toContain('cycle');
  await page.waitForTimeout(400);
  const lit = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('#display');
    if (!c) return 0;
    const ctx = c.getContext('2d');
    if (!ctx) return 0;
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 0) > 150 && (data[i + 1] ?? 255) < 140) n++;
    }
    return n;
  });
  expect(lit).toBeGreaterThan(20);
  expect(errors).toEqual([]);
});

test('sample comments fit the editor at desktop and mobile widths', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#source')).toHaveValue(/frame_loop:/);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(300);
    const fit = await page.evaluate(() => {
      const source = document.querySelector<HTMLTextAreaElement>('#source');
      if (!source) return { max: 0, available: 0 };
      const style = getComputedStyle(source);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return { max: 0, available: 0 };
      ctx.font = `${style.fontSize} ${style.fontFamily}`;
      const available =
        source.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      let max = 0;
      for (const line of source.value.split('\n')) {
        if (line.trimStart().startsWith(';')) max = Math.max(max, ctx.measureText(line).width);
      }
      return { max, available };
    });
    expect(fit.max).toBeLessThanOrEqual(fit.available + 0.5);
  }
});

test('the tour is keyboard accessible', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('t');
  await expect(page.locator('#tour-card')).toBeVisible();
  await expect(page.locator('#tour-count')).toHaveText('1 / 10');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tour-count')).toHaveText('2 / 10');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#tour-count')).toHaveText('1 / 10');
  await page.keyboard.press('Escape');
  await expect(page.locator('#tour-card')).toBeHidden();
});

test('the timing view replays one clock and closes cleanly', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/#s=hanoi&hz=1');
  await page.click('#reset');
  await page.click('#timing');
  await expect(page.locator('#timing-panel')).toBeVisible();
  await expect(page.locator('#timing-stats')).toContainText('settles at');
  await page.click('#timing-play');
  await page.click('#timing-canvas', { position: { x: 80, y: 60 } });
  const at = Number(await page.locator('#timing-canvas').getAttribute('data-delay'));
  await page.click('#timing-forward');
  await expect(page.locator('#timing-canvas')).toHaveAttribute('data-delay', String(at + 1));
  await page.click('#timing-next');
  await expect(page.locator('#cycle-count')).toHaveText('1 cycle');
  await page.click('#timing-path');
  await expect(page.locator('#timing-path')).toHaveText('path: longest');
  await page.click('#timing-close');
  await expect(page.locator('#timing-panel')).toBeHidden();
  expect(errors).toEqual([]);
});

test('a breakpoint set in the gutter stops the program before its line', async ({ page }) => {
  await page.goto('/');
  await page.fill('#source', 'LI R0, 0\nloop:\n  INC R0\n  OUT R0\n  JMP loop\n');
  await expect(page.locator('#asm-status')).toContainText('4 instructions');
  await page.click('.gl[data-line="4"]');
  await expect(page.locator('.gl[data-line="4"]')).toHaveClass(/break/);
  await setSpeedToMax(page);
  await page.click('#run');
  await expect(page.locator('#toast')).toContainText('Breakpoint at line 4');
  await expect(page.locator('#cycle-count')).toHaveText('2 cycles');
  await page.click('#run');
  await expect(page.locator('#cycle-count')).toHaveText('5 cycles');
});

test('errors are underlined and mnemonics complete', async ({ page }) => {
  await page.goto('/');
  await page.fill('#source', 'LI R0, 1\n  BOGUS R1\n');
  await expect(page.locator('.squiggle')).toHaveCount(1);
  await expect(page.locator('.gl.error')).toHaveText('2');
  await page.fill('#source', 'start:\n');
  await page.locator('#source').press('Control+End');
  await page.locator('#source').pressSequentially('pu');
  await expect(page.locator('#complete li').first()).toContainText('PUSH');
  await page.keyboard.press('Enter');
  await expect(page.locator('#source')).toHaveValue('start:\nPUSH ');
  await page.locator('#source').pressSequentially('R3\nCALL st');
  await expect(page.locator('#complete li').first()).toContainText('start');
  await page.keyboard.press('Tab');
  await expect(page.locator('#source')).toHaveValue('start:\nPUSH R3\nCALL start');
  await expect(page.locator('.squiggle')).toHaveCount(0);
});

test('MAX runs faster than 8 kHz', async ({ page }) => {
  const rate = async (slider: string): Promise<number> => {
    await page.goto('about:blank');
    await page.goto('/#s=life');
    await page.evaluate((value) => {
      const input = document.querySelector<HTMLInputElement>('#speed')!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, slider);
    const count = async (): Promise<number> =>
      Number((await page.locator('#cycle-count').textContent())!.replace(/\D/g, ''));
    const before = await count();
    await page.waitForTimeout(2500);
    return (await count()) - before;
  };
  // Slider 74 of 100 on the logarithmic scale is just above 8 kHz.
  const eight = await rate('74');
  const max = await rate('100');
  expect(eight).toBeGreaterThan(0);
  expect(max).toBeGreaterThan(eight * 2);
});

test('keyboard: Space presses the focused button and Shift+Tab leaves the editor', async ({ page }) => {
  await page.goto('/#s=hanoi');
  await page.click('#reset');
  await page.locator('#step-instr').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#cycle-count')).toHaveText('1 cycle');
  await page.locator('#source').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#source')).not.toBeFocused();
});
