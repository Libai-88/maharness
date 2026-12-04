import { chromium } from 'playwright';

const views = ['chat', 'files', 'workbench', 'automations', 'runs', 'skills', 'plugins', 'settings'];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const problems = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') problems.push(`[console] ${page.url()} :: ${msg.text().slice(0, 200)}`);
});
page.on('pageerror', (err) => problems.push(`[pageerror] ${page.url()} :: ${String(err).slice(0, 200)}`));
page.on('requestfailed', (req) => problems.push(`[request] ${req.url().slice(0, 120)} :: ${req.failure()?.errorText}`));

for (const view of views) {
  await page.goto(`http://localhost:5173/?view=${view}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
}
for (const url of ['http://localhost:5173/todo.html', 'http://localhost:5173/todo.html?history', 'http://localhost:5173/workbench.html']) {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
}
await browser.close();
console.log(problems.length ? problems.join('\n') : 'no console errors');
