const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
const origin = 'https://nutrilog.test';

function harness(fetchImpl) {
  const listeners = {};
  const stores = new Map();
  const calls = [];
  const keyOf = request => typeof request === 'string' ? new URL(request, origin).href : request.url;
  const open = async name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      async match(request, options = {}) {
        const key = keyOf(request);
        for (const [candidate, response] of store) {
          if (candidate === key) return response.clone();
          if (options.ignoreSearch && new URL(candidate).pathname === new URL(key).pathname) return response.clone();
        }
        return undefined;
      },
      async put(request, response) { store.set(keyOf(request), response.clone()); },
      async keys() { return [...store.keys()].map(url => new Request(url)); },
      async delete(request) { return store.delete(keyOf(request)); },
      async addAll() {},
    };
  };
  const caches = {
    open,
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(request, options) {
      for (const name of stores.keys()) {
        const hit = await (await open(name)).match(request, options);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const context = {
    console, URL, Request, Response, caches,
    location: new URL(origin + '/sw.js'),
    self: {
      addEventListener(type, handler) { listeners[type] = handler; },
      skipWaiting() {}, clients: { claim() {} },
    },
    async fetch(request, init) {
      calls.push({ request, init });
      return fetchImpl(request, init);
    },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const dispatch = request => {
    const event = { request, responded: false, response: null, respondWith(value) { this.responded = true; this.response = Promise.resolve(value); } };
    listeners.fetch(event);
    return event;
  };
  return { caches, calls, dispatch, listeners, stores, open };
}

test('Externe requests worden niet door de service worker onderschept', async () => {
  const h = harness(async () => new Response('extern'));
  const event = h.dispatch(new Request('https://world.openfoodfacts.org/api/v2/product/1.json'));
  assert.equal(event.responded, false);
  assert.equal(h.calls.length, 0);
});

test('Appbestanden gebruiken network-first met no-cache en vallen offline terug op cache', async () => {
  let online = true;
  const h = harness(async () => {
    if (!online) throw new Error('offline');
    return new Response('netwerk');
  });
  const request = new Request(origin + '/app.js');
  let event = h.dispatch(request);
  assert.equal(event.responded, true);
  assert.equal(await (await event.response).text(), 'netwerk');
  assert.equal(h.calls[0].init.cache, 'no-cache');
  await h.open('nutrilog-1.6.3').then(cache => cache.put(request, new Response('cache')));
  online = false;
  event = h.dispatch(request);
  assert.equal(await (await event.response).text(), 'cache');
});

test('Databestanden zijn cache-first en een nieuwe versie ruimt de oude op', async () => {
  const h = harness(async request => new Response('nieuw:' + new URL(request.url).search));
  const oldRequest = new Request(origin + '/data/off.json?v=1');
  await h.open('nldata').then(cache => cache.put(oldRequest, new Response('oud')));
  let event = h.dispatch(oldRequest);
  assert.equal(await (await event.response).text(), 'oud');
  assert.equal(h.calls.length, 0);
  const newRequest = new Request(origin + '/data/off.json?v=2');
  event = h.dispatch(newRequest);
  assert.equal(await (await event.response).text(), 'nieuw:?v=2');
  assert.equal(h.calls.length, 1);
  const keys = await (await h.open('nldata')).keys();
  assert.deepEqual(keys.map(request => request.url), [newRequest.url]);
});

test('Activatie verwijdert alleen oude app-caches', async () => {
  const h = harness(async () => new Response('ok'));
  h.stores.set('nutrilog-oud', new Map());
  h.stores.set('nutrilog-1.6.3', new Map());
  h.stores.set('nldata', new Map());
  let pending;
  h.listeners.activate({ waitUntil(value) { pending = value; } });
  await pending;
  assert.deepEqual([...h.stores.keys()].sort(), ['nldata', 'nutrilog-1.6.3']);
});
