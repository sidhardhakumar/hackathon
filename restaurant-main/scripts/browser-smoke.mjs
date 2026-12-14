import assert from 'node:assert/strict';

const base = process.env.SPICY_SMOKE_URL ?? 'http://127.0.0.1:4173';
const { chromium } = await import(process.env.SPICY_PLAYWRIGHT_MODULE ?? 'playwright-core');
const browser = await chromium.launch({
  executablePath: process.env.SPICY_CHROMIUM_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const order = {
  id: '00000000-0000-4000-8000-000000000001', table_id: 1, customer_name: 'DEMO Guest',
  status: 'received', subtotal: 100, gst: 5, grand_total: 105, special_instructions: '',
  payment_status: 'pending', payment_method: null, invoice_number: 'DEMO-001', item_count: 1,
  created_at: '2026-12-11T06:00:00Z', updated_at: '2026-12-11T06:00:00Z',
};
const line = { id: 'demo-item', order_id: order.id, name: 'DEMO Masala Dosa', quantity: 1, price: 100 };
const table = { id: 1, seats: 4, status: 'available' };
const metrics = {
  orders: [{ ...order, order_items: [line] }], tables: [table], total_orders: 1,
  average_paid_bill: 0, paid_orders: 0, pending_orders: 1, completed_orders: 0, pending_payments: 1,
  total_collections: 0, today_collections: 0, monthly_collections: 0, feedback_count: 0,
  complaint_count: 0, total_items_sold: 0, popular_items: [], peak_hours: [], daily: [], weekdays: [],
};

async function mockApi(page, getDashboard) {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    if (url.hostname !== 'spicy-demo.supabase.co') return route.abort();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const branch = url.pathname.split('/').at(-1);
    const fake = {
      staff: { id: 'demo-staff', user_id: order.id, role: 'admin' },
      get_order_details: { order, items: [line] },
      get_order_history: [{ status: 'received', recorded_at: order.created_at }],
      get_bill_allocation: { total: 10500, paid: 0, remaining: 10500, splits: [] },
      create_bill_splits: {
        total: 10500, paid: 0, remaining: 10500,
        splits: [{ id: order.id, position: 1, amount: 5250, paid: 0, refunded: 0 },
          { id: 'demo-second', position: 2, amount: 5250, paid: 0, refunded: 0 }],
      },
      tables: [table],
    };
    const json = branch === 'get_admin_dashboard' ? getDashboard() : fake[branch] ?? [];
    await route.fulfill({ headers, json });
  });
}

async function checkWidth(page, width, route) {
  const bodyWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(bodyWidth <= width + 1, `${route} horizontal overflow at ${width}: ${bodyWidth}`);
}

try {
  for (const [width, language] of [[360,'en'],[768,'te'],[1280,'hi']]) {
    const page = await browser.newPage({ viewport: { width, height: 920 } });
    await mockApi(page, () => metrics);
    await page.addInitScript(({ language, id }) => {
      localStorage.setItem('customer_lang', language);
      localStorage.setItem('order_token:' + id, 'a'.repeat(64));
    }, { language, id: order.id });
    await page.goto(base + '/bill/' + order.id);
    await page.getByText('DEMO-001', { exact: true }).waitFor();
    await page.getByText('DEMO Masala Dosa', { exact: true }).waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), language);
    await checkWidth(page, width, 'Bill');
    if (width === 360) {
      await page.getByRole('button', { name: 'Set up a split' }).click();
      await page.getByRole('button', { name: 'Save split' }).click();
      await page.getByText('Person 2', { exact: false }).waitFor();
      await checkWidth(page, width, 'Split Bill');
    }
    await page.goto(base + '/track/' + order.id);
    await page.getByText('DEMO Guest', { exact: false }).first().waitFor();
    await checkWidth(page, width, 'Track Order');
    await page.goto(base + '/checkin');
    await page.getByText('T1', { exact: true }).waitFor();
    await checkWidth(page, width, 'Select Table');
    await page.close();
    console.log(`PASS ${width}px / ${language}: Bill, Track Order, Select Table`);
  }

  const page = await browser.newPage({ viewport: { width: 360, height: 920 } });
  let calls = 0;
  await mockApi(page, () => { calls++; return metrics; });
  await page.addInitScript((id) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const part = (value) => btoa(JSON.stringify(value)).replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    localStorage.setItem('sb-spicy-demo-auth-token', JSON.stringify({
      access_token: part({ alg: 'HS256', typ: 'JWT' }) + '.' + part({ sub: id, exp: expiresAt }) + '.ZGVtbw',
      refresh_token: 'DEMO-browser-fixture', expires_at: expiresAt, user: { id, aud: 'authenticated' },
    }));
  }, order.id);
  page.on("pageerror", (error) => console.error("Browser fixture error", error.message));
  await page.clock.install();
  await page.goto(base + '/admin');
  await page.getByText('Collections today', { exact: true }).waitFor();
  await checkWidth(page, 360, 'Admin Overview');
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 920 });
    await checkWidth(page, width, 'Admin Overview');
  }
  assert.equal(calls, 1);
  const matchesDashboard = (response) => response.url().endsWith('/rpc/get_admin_dashboard');
  const intervalRefresh = page.waitForResponse(matchesDashboard);
  await page.clock.runFor(32000);
  await intervalRefresh;
  assert.equal(calls, 2);
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));
  await page.clock.runFor(31000);
  assert.equal(calls, 2);
  const resumedRefresh = page.waitForResponse(matchesDashboard);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(2000);
  await resumedRefresh;
  assert.equal(calls, 3);
  console.log('PASS 360/768/1280px Admin Overview: 30-second polling, hidden pause and visible refresh');
} finally {
  await browser.close();
}
