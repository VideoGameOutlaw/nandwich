import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir } from 'node:fs/promises';

const port = 5255;
const base = `http://127.0.0.1:${port}/`;
const only = process.argv.slice(2);
const server = await createServer({
  configFile: 'vite.config.js',
  server: { host: '127.0.0.1', port, strictPort: true },
});

/** name, link, steps to run in the page before the shot */
const SHOTS = [
  ['hero', 's=bitmap', null],
  ['alu', 's=life&b=alu', null],
  ['adder', 's=life&b=cla-lo', null],
  ['flipflop', 's=life&b=reg0b0', null],
  ['gates', 's=life&b=read-a0', null],
  ['timing', 's=hanoi&b=alu', 'timing'],
  ['dark', 's=hanoi&t=d', null],
  ['nand', 's=bitmap', 'tour'],
  ['mobile', 's=bitmap', null],
];

let browser;
try {
  await mkdir('docs', { recursive: true });
  await server.listen();
  for (const [name, hash, step] of SHOTS) {
    if (only.length > 0 && !only.includes(name)) continue;
    browser = await chromium.launch({ args: ['--disable-gpu'] });
    const viewport = name === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(60000);
    await page.goto(`${base}#${hash}`);
    await page.waitForTimeout(2500);
    // Pause so that the picture is a settled clock.
    await page.evaluate(() => {
      const run = document.querySelector('#run');
      if (run?.getAttribute('aria-pressed') === 'true') run.click();
    });
    if (step === 'timing') {
      await page.evaluate(async () => {
        document.querySelector('#timing').click();
        await new Promise((r) => setTimeout(r, 300));
        document.querySelector('#timing-play').click();
        for (let i = 0; i < 22; i++) document.querySelector('#timing-forward').click();
      });
    } else if (step === 'tour') {
      await page.evaluate(() => document.querySelector('#tour').click());
    }
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `docs/${name}.png`, timeout: 60000 });
    await browser.close();
    browser = undefined;
    console.log(`docs/${name}.png`);
  }
} finally {
  if (browser) await browser.close();
  await server.close();
}
