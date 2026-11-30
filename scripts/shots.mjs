import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir } from 'node:fs/promises';

const port = 5255;
const base = `http://127.0.0.1:${port}/`;
const server = await createServer({
  configFile: 'vite.config.js',
  server: { host: '127.0.0.1', port, strictPort: true },
});

let browser;
try {
  await mkdir('docs', { recursive: true });
  await server.listen();
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await page.goto(base);
  page.setDefaultTimeout(180000);
  await page.waitForTimeout(800);
  await page.waitForFunction(
    () => {
      const c = document.querySelector('#display');
      if (!c) return false;
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < data.length; i += 4) {
        if ((data[i] ?? 0) > 150 && (data[i + 1] ?? 255) < 140) lit++;
      }
      return lit > 20;
    },
    undefined,
    { timeout: 120000 },
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'docs/hero.png', timeout: 180000 });

  await page.goto(base);
  page.setDefaultTimeout(180000);
  await page.waitForTimeout(600);
  const stage = await page.locator('#schematic').boundingBox();
  if (stage) {
    await page.mouse.click(stage.x + stage.width * 0.71, stage.y + stage.height * 0.52);
    await page.waitForTimeout(1100);
    await page.screenshot({ path: 'docs/alu.png', timeout: 180000 });
    await page.mouse.click(stage.x + stage.width * 0.271, stage.y + stage.height * 0.406);
    await page.waitForTimeout(1100);
    await page.screenshot({ path: 'docs/gates.png', timeout: 180000 });
  }

  await page.goto(base);
  page.setDefaultTimeout(180000);
  await page.waitForTimeout(500);
  await page.click('#tour');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'docs/tour.png', timeout: 180000 });
  await page.screenshot({ path: 'docs/nand.png', timeout: 180000 });

  await page.goto(base);
  page.setDefaultTimeout(180000);
  await page.waitForTimeout(600);
  await page.click('#theme');
  await page.click('#memory-panel summary');
  await page.click('#gates-panel summary');
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'docs/dark.png', timeout: 180000 });

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await mobile.goto(base);
  await mobile.waitForTimeout(900);
  await mobile.screenshot({ path: 'docs/mobile.png' });

  console.log('screenshots written to docs/');
} finally {
  if (browser) await browser.close();
  await server.close();
}
