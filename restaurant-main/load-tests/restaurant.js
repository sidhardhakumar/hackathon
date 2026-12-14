import http from 'k6/http';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';

const base = __ENV.SUPABASE_URL;
const key = __ENV.SUPABASE_ANON_KEY;
if (!base || !key) throw new Error('Set the disposable Supabase URL and public key');
const writes = __ENV.ALLOW_TEST_WRITES === 'yes';
const fixtures = new SharedArray('disposable fixtures', () =>
  JSON.parse(open(__ENV.FIXTURE_FILE || './fixtures.local.json')));
const trackers = fixtures.filter((fixture) => fixture.kind === 'track');
const orders = fixtures.filter((fixture) => fixture.kind === 'order');
const payments = fixtures.filter((fixture) => fixture.kind === 'payment');
if (!trackers.length || !__ENV.ADMIN_JWT) throw new Error('Set a tracking fixture and a disposable admin JWT');
if (writes && (!orders.length || !payments.length)) throw new Error('Provide fresh order and payment fixtures');

export const options = {
  scenarios: {
    browse: { executor: 'constant-vus', vus: 385, duration: '2m', exec: 'browse' },
    track: { executor: 'constant-vus', vus: 110, duration: '2m', exec: 'track' },
    dashboard: { executor: 'constant-vus', vus: 5, duration: '2m', exec: 'dashboard' },
    ...(writes && {
      order: { executor: 'shared-iterations', vus: 1, iterations: orders.length, maxDuration: '2m', exec: 'order' },
      payment_create: { executor: 'shared-iterations', vus: 1, iterations: payments.length, maxDuration: '2m', exec: 'paymentCreate' },
    }),
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{route:browse}': ['p(95)<500'],
    'http_req_duration{route:track}': ['p(95)<500'],
    'http_req_duration{route:dashboard}': ['p(95)<500'],
    ...(writes && {
      'http_req_duration{route:order}': ['p(95)<500'],
      'http_req_duration{route:payment_create}': ['p(95)<500'],
    }),
  },
};

function params(route, jwt) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (jwt) headers.Authorization = 'Bearer ' + jwt;
  return { headers, tags: { route, name: route }, timeout: '12s' };
}

function post(path, body, route, jwt) {
  return http.post(base + path, JSON.stringify(body), params(route, jwt));
}

export function browse() {
  const response = http.get(base + '/rest/v1/menu_items?select=id,name,price&is_available=eq.true&limit=50', params('browse'));
  check(response, { 'menu returns data': (res) => res.status === 200 });
  sleep(5 + Math.random() * 5);
}
export function track() {
  const fixture = trackers[exec.vu.idInTest % trackers.length];
  const response = post('/rest/v1/rpc/get_order_details', {
    p_order_id: fixture.order_id, p_access_token: fixture.token,
  }, 'track');
  check(response, { 'tracking returns order': (res) => res.status === 200 && Boolean(res.json('order')) });
  sleep(4 + Math.random());
}
export function dashboard() {
  const response = post('/rest/v1/rpc/get_admin_dashboard', {}, 'dashboard', __ENV.ADMIN_JWT);
  check(response, { 'dashboard returns counts': (res) => res.status === 200 && typeof res.json('total_orders') === 'number' });
  sleep(30);
}
export function order() {
  const fixture = orders[exec.scenario.iterationInTest];
  const response = post('/rest/v1/rpc/place_order_secure', {
    p_table_id: fixture.table_id, p_customer_name: 'DEMO load test',
    p_items: [{ menu_item_id: fixture.menu_item_id, quantity: 1 }], p_hold_token: fixture.hold_token,
  }, 'order');
  check(response, { 'checkout returns order': (res) => res.status === 200 && Boolean(res.json('order_id')) });
}
export function paymentCreate() {
  const fixture = payments[exec.scenario.iterationInTest];
  const response = post('/functions/v1/create-payment-order', {
    orderId: fixture.order_id, accessToken: fixture.token,
  }, 'payment_create');
  check(response, { 'gateway order created': (res) => res.status === 200 && Boolean(res.json('gatewayOrderId')) });
}
