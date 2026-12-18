const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const source = appSource.split('// ---------- start ----------')[0];

function harness(search = '') {
  const elements = new Map();
  const make = selector => ({
    selector, innerHTML: '', textContent: '', value: '', hidden: false, title: '',
    classList: { add() {}, remove() {}, toggle() {} },
    style: { setProperty() {} }, dataset: {},
    addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return make('child'); },
    appendChild() {}, remove() {}, focus() {}, blur() {}, setSelectionRange() {}, closest() { return null; },
  });
  const el = selector => {
    if (!elements.has(selector)) elements.set(selector, make(selector));
    return elements.get(selector);
  };
  const document = {
    body: make('body'), created: [], hidden: false, visibilityState: 'visible',
    querySelector: el, querySelectorAll() { return []; }, addEventListener() {},
    createElement(tag) { const element = make(tag); this.created.push(element); return element; },
  };
  const store = new Map();
  const context = {
    console, URL, URLSearchParams, structuredClone, encodeURIComponent, decodeURIComponent, escape, unescape, btoa, atob,
    document,
    navigator: { onLine: true, storage: { persist: () => Promise.resolve(true) } },
    localStorage: { getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value) },
    history: {
      state: null,
      pushState(state) { this.state = state; },
      back() { this.state = null; },
      replaceState(state) { this.state = state; },
    },
    location: { search, hash: '', protocol: 'http:', hostname: 'localhost', origin: 'http://localhost', pathname: '/' },
    addEventListener() {}, matchMedia: () => ({ matches: false }),
    setTimeout(fn, ms) { context.timeouts.push({ fn, ms }); return context.timeouts.length; },
    clearTimeout() {}, requestAnimationFrame() {}, innerWidth: 400, innerHeight: 800, devicePixelRatio: 1,
    confirm: () => true, prompt() {}, fetch: async () => { throw new Error('offline'); }, timeouts: [],
  };
  context.window = context;
  context.window.isSecureContext = true;
  vm.createContext(context);
  vm.runInContext(source, context);
  return { context, document, el, run: code => vm.runInContext(code, context) };
}

test('EAN-controlecijfers worden gevalideerd', () => {
  const { run } = harness();
  assert.equal(run(`eanValid('4006381333931')`), true);
  assert.equal(run(`eanValid('4006381333932')`), false);
  assert.equal(run(`eanValid('036000291452')`), true);
  assert.equal(run(`eanValid('1234567')`), false);
});

test('UPC-E wordt gevalideerd en naar UPC-A uitgebreid', () => {
  const { run } = harness();
  assert.equal(run(`upcEan('04252614')`), '042100005264');
  assert.equal(run(`upcEan('01234565')`), '012345000065');
  assert.equal(run(`upcEan('04252615')`), null);
  assert.equal(run(`upcEan('24252614')`), null);
});

test('Handmatige barcode weigert een ongeldig controlecijfer', () => {
  const h = harness();
  h.run(`found = code => { window.scanned = code; }; toast = msg => { window.toastMsg = msg; };`);
  h.el('#scanCode').value = '4006381333932';
  h.el('#scanManual').onsubmit({ preventDefault() {} });
  assert.equal(h.context.scanned, undefined);
  assert.match(h.context.toastMsg, /Ongeldige barcode/);
  h.el('#scanCode').value = '4006381333931';
  h.el('#scanManual').onsubmit({ preventDefault() {} });
  assert.equal(h.context.scanned, '4006381333931');
});

test('Handmatige UPC-E wordt gecontroleerd en uitgebreid', () => {
  const h = harness();
  h.run(`found = code => { window.scanned = code; }; toast = () => {};`);
  h.el('#scanCode').value = '04252614';
  h.el('#scanManual').onsubmit({ preventDefault() {} });
  assert.equal(h.context.scanned, '042100005264');
  h.context.scanned = undefined;
  h.el('#scanCode').value = '04252615';
  h.el('#scanManual').onsubmit({ preventDefault() {} });
  assert.equal(h.context.scanned, undefined);
});

test('Barcode-lookup probeert voorloopnullen in beide richtingen', async () => {
  const h = harness();
  h.run(`S.foods = { '04006381333931': { code: '04006381333931', name: 'Test', per100: {} } };
    openPortion = food => { window.portion = food; };
    loadDb = async () => { throw new Error('database niet nodig'); };`);
  await h.run(`lookupBarcode('4006381333931')`);
  assert.equal(h.context.portion.code, '04006381333931');
  h.run(`S.foods = { '4006381333931': { code: '4006381333931', name: 'Test', per100: {} } };`);
  await h.run(`lookupBarcode('04006381333931')`);
  assert.equal(h.context.portion.code, '4006381333931');
});

test('fromData vult standaardwaarden aan en normaliseert imports', () => {
  const { run } = harness();
  const data = run(`fromData({ settings: { kcal: '2000,5' }, water: { '2026-01-01': '250' } })`);
  assert.equal(data.settings.kcal, 2000.5);
  assert.equal(data.settings.p, 150);
  assert.equal(data.water['2026-01-01'], 250);
  assert.equal(data.profile.sex, null);
  assert.equal(Object.keys(data.diary).length, 0);
  assert.equal(run(`fromData(null).settings.kcal`), 2600);
});

test('Back-up roundtrip behoudt de volledige toestand', () => {
  const { run } = harness();
  const before = run(`JSON.stringify(fromData({
    settings: { kcal: 2000, p: 120, c: 250, f: 70, weight: 80, waterGoal: 2000, glass: 200, sound: false },
    diary: { '2026-01-01': [{ id: 'e1', meal: 'lunch', key: null, name: 'Snel', unit: 'quick', amount: 1, grams: 0, n: { kcal: 200, p: 20, c: 10, f: 5 } }] },
    water: { '2026-01-01': 500 }, foods: {}, meals: {}, profile: { sex: 'v', birthYear: 1990 },
    ovTab: 'milieu', fold: { foods: true }, nyDone: 2026, seenNews: '1.6', lastQuote: '2026-01-01', quoteHist: [1, 2], cel: { ms: 7, fz: [] }
  }))`);
  const after = run(`JSON.stringify(fromData(JSON.parse(${JSON.stringify(before)})))`);
  assert.equal(after, before);
});

test('Streak gebruikt een verdiende freeze en negeert een nog niet gelogde vandaag', () => {
  const h = harness();
  h.run(`S.diary = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [addDays(today(), i - 8), [{}]]));`);
  let streak = h.run(`computeStreak()`);
  assert.equal(streak.streak, 7);
  assert.equal(streak.todayLogged, false);
  assert.deepEqual(Array.from(streak.used), [h.run(`addDays(today(), -1)`)]);
  h.run(`S.diary[today()] = [{}];`);
  streak = h.run(`computeStreak()`);
  assert.equal(streak.streak, 8);
  assert.equal(streak.todayLogged, true);
});

test('Streak reset zonder freeze bij een gemiste dag', () => {
  const h = harness();
  h.run(`S.diary = Object.fromEntries([-4, -3, -2, 0].map(offset => [addDays(today(), offset), [{}]]));`);
  assert.equal(h.run(`computeStreak().streak`), 1);
});

test('Snel-toevoegen toont alleen producten van de gekozen maaltijd als vaak', () => {
  const h = harness();
  h.run(`S.foods = { c1: { code: 'c1', name: 'Product', per100: { kcal: 100, p: 10 }, useCount: 5, lastUsed: 1, lastUnit: 'g', lastAmount: 100 } };
    S.diary = {}; S.meals = {}; sheetState = { meal: 'breakfast', tab: 'quick' }; bodyQuick();`);
  assert.doesNotMatch(h.el('#addBody').innerHTML, /Vaak bij ontbijt/);
  assert.match(h.el('#addBody').innerHTML, /Recent/);
  h.run(`S.diary[today()] = [{ meal: 'breakfast', key: 'c1' }]; bodyQuick();`);
  assert.match(h.el('#addBody').innerHTML, /Vaak bij ontbijt/);
});

test('Porties en voedingstabellen gebruiken ml waar nodig', () => {
  const h = harness();
  h.run(`sheetState = { meal: 'breakfast', tab: 'quick' };
    openPortion({ code: 'n_1', name: 'Melk', brand: '', per100: { kcal: 47, p: 3.5, c: 4.8, f: 1.5, fib: 0, sug: 4.8, salt: 0.1 }, servingG: 250, unitLabel: 'ml', source: 'nevo' });`);
  assert.match(h.el('#sheet').innerHTML, /portie \(250 ml\)/);
  assert.match(h.el('#nt').innerHTML, /per 100 ml/);
});

test('Maaltijdlinks behouden zout en ml en importeren ze opnieuw', () => {
  const h = harness();
  h.context.meal = {
    id: 'm1', name: 'Melkmoment', emoji: '🥛', kind: 'compose', n: null,
    parts: [{ food: { code: 'n_1', name: 'Melk', brand: '', per100: { kcal: 47, p: 3.5, c: 4.8, f: 1.5, fib: 0, sug: 4.8, salt: 0.1 }, servingG: 250, unitLabel: 'ml' }, unit: 'serving', amount: 1 }],
  };
  const url = h.run(`mealShareUrl(meal)`);
  const payload = url.split('#m=')[1];
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(data.parts[0].f[11], 0.1);
  assert.equal(data.parts[0].f[12], 'ml');
  h.context.location.hash = '#m=' + payload;
  h.run(`closeAll = () => {}; render = () => {}; toast = () => {}; checkImport();`);
  h.el('#impOk').onclick();
  const imported = h.run(`Object.values(S.meals)[0]`);
  assert.equal(imported.parts[0].food.per100.salt, 0.1);
  assert.equal(imported.parts[0].food.unitLabel, 'ml');
});

test('Snel calorieën toevoegen heeft eiwit in de toast en een werkende undo', () => {
  const h = harness();
  h.run(`day = '2026-01-09'; tab = 'diary'; sheetState = { meal: 'lunch' }; S.diary = {};
    closeAll = () => {}; render = () => {}; toast = (msg, action) => { window.toastMsg = msg; window.toastAction = action; };`);
  h.el('#qName').value = 'Restaurant';
  h.el('#qK').value = '200,5';
  h.el('#qP').value = '20';
  h.el('#qC').value = '10';
  h.el('#qF').value = '5';
  h.run(`saveQuick(null)`);
  assert.equal(h.run(`S.diary[day][0].n.kcal`), 200.5);
  assert.match(h.context.toastMsg, /20 g eiwit/);
  h.context.toastAction.fn();
  assert.equal(h.run(`S.diary[day]`), undefined);
});

test('Reduced motion maakt geen confetti-canvas', () => {
  const h = harness();
  h.context.matchMedia = () => ({ matches: true });
  h.run(`confetti()`);
  assert.equal(h.document.created.length, 0);
});

test('Nieuwjaarswens volgt na zeven seconden vuurwerk', () => {
  const h = harness('?feest=nieuwjaar');
  h.run(`vuurwerk = () => { window.fireworks = true; }; celebrate = (...args) => { window.celebrated = args; }; nieuwjaarIfNeeded();`);
  const timeout = h.context.timeouts.find(item => item.ms === 7000);
  assert.ok(timeout);
  assert.equal(h.context.fireworks, true);
  timeout.fn();
  assert.match(h.context.celebrated[1], /Gelukkig nieuwjaar/);
});

test('Service worker registration gebruikt secure contexts inclusief localhost', () => {
  assert.match(appSource, /if \('serviceWorker' in navigator && window\.isSecureContext\)/);
});
