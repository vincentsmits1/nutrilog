'use strict';
/* NutriLog – calorie- & eiwittracker voor je telefoon.
   Alles wordt lokaal op het toestel bewaard (localStorage). Onbekende barcodes worden opgezocht in Open Food Facts. */

const VERSION = '1.4.0';
const NEVO_SRC = 'NEVO-online versie 2025/9.0, RIVM, Bilthoven';

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const r0 = n => Math.round(n || 0);
const r1 = n => Math.round((n || 0) * 10) / 10;
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const today = () => ymd(new Date());
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const isCode = c => /^\d{6,14}$/.test(String(c));

function eanValid(s) {
  if (!/^(\d{8}|\d{12,14})$/.test(s)) return false;
  const d = s.split('').map(Number), check = d.pop();
  const sum = d.reverse().reduce((t, x, i) => t + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

const MEALS = { breakfast: 'Ontbijt', lunch: 'Lunch', dinner: 'Avondeten', snacks: 'Tussendoortjes' };
const NUTR = [['kcal', 'Energie', 'kcal'], ['p', 'Eiwit', 'g'], ['c', 'Koolhydraten', 'g'], ['sug', 'waarvan suikers', 'g', 1],
  ['f', 'Vet', 'g'], ['fib', 'Vezels', 'g'], ['salt', 'Zout', 'g']];
const OFF = 'https://world.openfoodfacts.org';
const OFF_FIELDS = 'code,product_name,product_name_nl,brands,nutriments,serving_quantity,image_front_small_url';

// ---------- opslag ----------
const KEY = 'nutrilog.v1';
const DEFAULTS = { settings: { kcal: 2600, p: 150, c: 300, f: 80, weight: 75, waterGoal: 2500, glass: 250, sound: true },
  diary: {}, water: {}, foods: {} };
// oude instellingen (eiwit per kg / vet-%) omzetten naar vaste grammen
function migrateSettings(s = {}) {
  if (s.p == null && s.protPerKg != null) {
    s.p = Math.round(s.weight * s.protPerKg);
    s.f = Math.round(s.kcal * s.fatPct / 100 / 9);
    s.c = Math.max(0, Math.round((s.kcal - s.p * 4 - s.f * 9) / 4));
  }
  delete s.protPerKg; delete s.fatPct;
  return s;
}
const fromData = j => ({ ...structuredClone(DEFAULTS), ...j, settings: { ...DEFAULTS.settings, ...migrateSettings(j.settings || {}) } });
function load() {
  try { return fromData(JSON.parse(localStorage.getItem(KEY) || '{}')); }
  catch { return structuredClone(DEFAULTS); }
}
let S = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch { toast('Opslaan mislukt – opslag vol?'); }
}
navigator.storage?.persist?.();

function goals() {
  const s = S.settings;
  return { kcal: s.kcal, p: s.p, c: s.c, f: s.f };
}

// ---------- ui-basis ----------
const view = $('#view'), sheet = $('#sheet');
let day = today(), tab = 'diary', sheetState = null;
const resultCache = {};

let toastT;
function toast(msg, action) {
  const t = $('#toast'), b = $('button', t);
  $('span', t).textContent = msg;
  b.hidden = !action;
  if (action) { b.textContent = action.label; b.onclick = () => { action.fn(); t.classList.remove('show'); }; }
  t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), action ? 4500 : 2500);
}
function updateNet() { $('#net').textContent = navigator.onLine ? '' : '● offline'; }
addEventListener('online', updateNet); addEventListener('offline', updateNet); updateNet();

// Android-terugknop sluit open schermen in plaats van de app
let ignorePop = false;
function pushLayer() { if (!history.state?.layer) history.pushState({ layer: 1 }, ''); }
function closeAll() {
  closeLayersUI();
  if (history.state?.layer) { ignorePop = true; history.back(); }
}
function closeLayersUI() {
  stopScanner();
  sheet.classList.add('hidden'); sheet.innerHTML = ''; sheetState = null;
  document.body.style.overflow = '';
}
addEventListener('popstate', () => { if (ignorePop) { ignorePop = false; return; } closeLayersUI(); render(); });

document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
function setTab(t) {
  tab = t;
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x.dataset.tab === t));
  render(); scrollTo(0, 0);
}
function render() {
  ({ diary: renderDiary, week: renderWeek, foods: renderFoods, settings: renderSettings })[tab]();
  if (typeof afterRender === 'function') afterRender(); // streak + feestjes (zie onderaan)
}

// ---------- voeding ----------
const emptyN = () => ({ kcal: 0, p: 0, c: 0, f: 0, fib: 0, sug: 0, salt: 0 });
function nutrFor(food, grams) {
  const n = emptyN(), k = grams / 100;
  for (const key in n) n[key] = r1((food.per100?.[key] || 0) * k);
  return n;
}
function totals(date) {
  const t = emptyN();
  for (const e of S.diary[date] || []) for (const k in t) t[k] += e.n?.[k] || 0;
  return t;
}
function guessMeal() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  return h < 10.5 ? 'breakfast' : h < 14.5 ? 'lunch' : h < 17 ? 'snacks' : h < 21 ? 'dinner' : 'snacks';
}
function mapOff(p) {
  const n = p.nutriments || {};
  let kcal = num(n['energy-kcal_100g']);
  if (kcal == null) { const kj = num(n['energy-kj_100g'] ?? n['energy_100g']); if (kj != null) kcal = kj / 4.184; }
  return {
    code: String(p.code), name: (p.product_name_nl || p.product_name || '').trim() || 'Onbekend product',
    brand: String(p.brands || '').split(',')[0].trim(),
    per100: { kcal: r1(kcal), p: r1(num(n.proteins_100g)), c: r1(num(n.carbohydrates_100g)), f: r1(num(n.fat_100g)),
      fib: r1(num(n.fiber_100g)), sug: r1(num(n.sugars_100g)), salt: r1(num(n.salt_100g)) },
    servingG: num(p.serving_quantity) || null, img: p.image_front_small_url || null, hasKcal: kcal != null,
  };
}
function defaultPortion(f) {
  if (f.lastUnit === 'serving' && f.servingG > 0) return { unit: 'serving', amount: f.lastAmount || 1 };
  if (f.lastUnit === 'g' && f.lastAmount) return { unit: 'g', amount: f.lastAmount };
  return f.servingG > 0 ? { unit: 'serving', amount: 1 } : { unit: 'g', amount: 100 };
}
const gramsOf = (f, unit, amount) => unit === 'serving' ? amount * f.servingG : amount;

function storeFood(f) {
  const { hasKcal, ...clean } = f;
  S.foods[f.code] = { ...(S.foods[f.code] || {}), ...clean };
  return S.foods[f.code];
}

// ---------- dagboek-acties ----------
function addEntry(food, { meal, unit, amount, date = day }) {
  const f = storeFood(food);
  const grams = gramsOf(f, unit, amount);
  f.useCount = (f.useCount || 0) + 1; f.lastUsed = Date.now(); f.lastUnit = unit; f.lastAmount = amount;
  const e = { id: uid(), meal, key: f.code, name: f.name, brand: f.brand || '', unit, amount, grams, n: nutrFor(f, grams) };
  (S.diary[date] ||= []).push(e);
  save();
  return e;
}
function removeEntry(id, date = day) {
  S.diary[date] = (S.diary[date] || []).filter(x => x.id !== id);
  if (!S.diary[date].length) delete S.diary[date];
  save();
}
function quickAdd(food, meal) {
  const e = addEntry(food, { meal, ...defaultPortion(S.foods[food.code] || food) });
  closeAll(); render();
  toast(`✓ ${e.name} · ${r0(e.n.kcal)} kcal · ${r0(e.n.p)} g eiwit`, { label: 'Ongedaan', fn: () => { removeEntry(e.id); render(); } });
}
function copyYesterday(meal) {
  const src = (S.diary[addDays(day, -1)] || []).filter(e => e.meal === meal);
  if (!src.length) return toast(`Gisteren geen ${MEALS[meal].toLowerCase()} gelogd`);
  const ids = src.map(e => { const c = { ...structuredClone(e), id: uid() }; (S.diary[day] ||= []).push(c); return c.id; });
  save(); render();
  toast(`${src.length} item(s) gekopieerd`, { label: 'Ongedaan', fn: () => { ids.forEach(id => removeEntry(id)); render(); } });
}

// ---------- dagboek ----------
// cirkel: value/goal, met grote tekst en kleine subtekst in het midden
function ring({ value, goal, color, big, small, cls = 'ring', stroke = 10 }) {
  const r = 50 - stroke / 2 - 1, c = 2 * Math.PI * r;
  const pct = goal ? Math.min(1, Math.max(0, value / goal)) : 0;
  return `<svg class="${cls}" viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--line)" stroke-width="${stroke}"/>
    <circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round"
      stroke-dasharray="${c * pct} ${c}" transform="rotate(-90 50 50)" style="transition:stroke-dasharray .4s"/>
    <text x="50" y="52" text-anchor="middle" font-size="${cls === 'ring' ? 21 : 22}" font-weight="700">${big}</text>
    <text x="50" y="${cls === 'ring' ? 66 : 68}" text-anchor="middle" font-size="${cls === 'ring' ? 9 : 11}" style="fill:var(--muted)">${small}</text></svg>`;
}
function macroRing(label, v, goal, color, isTarget = false) {
  const left = goal - v;
  const gold = isTarget && goal > 0 && v >= goal; // doel gehaald → gouden ring
  return `<div class="mring">
    ${ring({ value: v, goal, color: gold ? 'var(--gold)' : color, big: r0(v), small: `/ ${r0(goal)} g`, cls: 'ring-sm', stroke: 9 })}
    <b style="color:${gold ? 'var(--gold)' : color}">${label}</b>
    <small>${gold ? '<span style="color:var(--gold)">✓ doel gehaald</span>' : left >= 0 ? `nog ${r0(left)} g` : `<span class="neg">${r0(-left)} g te veel</span>`}</small></div>`;
}
const bar = (v, goal, color) => `<div class="bar"><div style="width:${Math.min(100, goal ? v / goal * 100 : 0)}%;background:${color}"></div></div>`;
function dayLabel(d) {
  const t = today();
  if (d === t) return 'Vandaag';
  if (d === addDays(t, -1)) return 'Gisteren';
  if (d === addDays(t, 1)) return 'Morgen';
  return parseYmd(d).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' });
}
function amountLabel(e) {
  if (e.unit === 'quick') return 'snel toegevoegd';
  if (e.unit === 'serving') return `${r1(e.amount)}× portie (${r0(e.grams)} g)`;
  return `${r1(e.grams)} g`;
}

function renderDiary() {
  const t = totals(day), g = goals(), left = g.kcal - t.kcal;
  const entries = S.diary[day] || [];
  const water = S.water[day] || 0, wg = S.settings.waterGoal;
  const yesterday = S.diary[addDays(day, -1)] || [];
  view.innerHTML = `
    <div class="datenav">
      <button class="icon" data-act="prev" aria-label="Vorige dag">‹</button>
      <button class="datebtn" data-act="today">${dayLabel(day)}</button>
      <button class="icon" data-act="next" aria-label="Volgende dag">›</button>
    </div>
    <section class="card summary">
      <div class="kring">
        ${ring({ value: t.kcal, goal: g.kcal, color: left < 0 ? 'var(--danger)' : 'var(--accent)', big: r0(Math.abs(left)), small: left < 0 ? 'kcal te veel' : 'kcal over' })}
        <div class="keq"><div><b>${r0(t.kcal)}</b><small>gegeten</small></div><div><b>${r0(g.kcal)}</b><small>doel</small></div></div>
      </div>
      <div class="mrings">
        ${macroRing('Eiwit', t.p, g.p, 'var(--p)', true)}
        ${macroRing('Koolhydraten', t.c, g.c, 'var(--c)')}
        ${macroRing('Vet', t.f, g.f, 'var(--f)')}
      </div>
    </section>
    <div class="bigbtns">
      <button class="primary" data-act="scan">📷 Scannen</button>
      <button class="ghost" data-act="search">🔍 Zoeken</button>
    </div>
    <section class="card water">
      <span style="font-size:24px">💧</span>
      <div class="grow"><b>${water} ml</b> <small>/ ${wg} ml</small>${bar(water, wg, water >= wg ? 'var(--gold)' : 'var(--w)')}</div>
      <button class="icon" data-water="-1" aria-label="Glas minder">−</button>
      <button class="icon" data-water="1" aria-label="Glas water erbij">+</button>
    </section>
    ${Object.entries(MEALS).map(([m, label]) => {
      const list = entries.filter(e => e.meal === m);
      const kc = list.reduce((s, e) => s + (e.n?.kcal || 0), 0), pr = list.reduce((s, e) => s + (e.n?.p || 0), 0);
      const canCopy = yesterday.some(e => e.meal === m);
      return `<section class="card meal">
        <h3>${label}<small>${r0(kc)} kcal · ${r0(pr)} g eiwit</small></h3>
        ${list.length ? `<ul class="list">${list.map(e => `
          <li data-entry="${e.id}"><div class="grow"><b>${esc(e.name)}</b>
            <small>${esc([e.brand, amountLabel(e)].filter(Boolean).join(' · '))}</small></div>
            <span class="kc">${r0(e.n?.kcal)}<small>${r0(e.n?.p)} g eiwit</small></span></li>`).join('')}</ul>` : ''}
        <div class="mealbtns"><button class="link" data-add="${m}">+ Toevoegen</button>
          ${canCopy ? `<button class="link muted" data-copy="${m}">↺ Zelfde als gisteren</button>` : ''}</div>
      </section>`;
    }).join('')}`;
}

view.addEventListener('click', e => {
  const el = e.target.closest('[data-act],[data-add],[data-copy],[data-entry],[data-water],[data-food],[data-newfood],[data-wk]');
  if (!el) return;
  const d = el.dataset;
  if (d.act === 'prev') { day = addDays(day, -1); render(); }
  else if (d.act === 'next') { day = addDays(day, 1); render(); }
  else if (d.act === 'today') { day = today(); render(); }
  else if (d.act === 'scan') { sheetState = { meal: guessMeal(), tab: 'quick' }; openScanner(); }
  else if (d.act === 'search') openAdd(guessMeal(), 'search');
  else if (d.add) openAdd(d.add, 'quick');
  else if (d.copy) copyYesterday(d.copy);
  else if (d.water) {
    S.water[day] = Math.max(0, (S.water[day] || 0) + Number(d.water) * S.settings.glass);
    if (!S.water[day]) delete S.water[day];
    save(); render();
  }
  else if (d.entry) {
    const entry = (S.diary[day] || []).find(x => x.id === d.entry);
    if (!entry) return;
    sheetState = { meal: entry.meal, tab: 'quick' };
    if (entry.unit === 'quick') openQuickEdit(entry);
    else openPortion(S.foods[entry.key] || { code: entry.key, name: entry.name, brand: entry.brand, per100: nutrFor({ per100: entry.n }, 10000 / entry.grams) }, entry);
  }
  else if (d.food) openFoodEditor(S.foods[d.food]);
  else if (d.newfood !== undefined) openFoodEditor(null);
  else if (d.wk) { weekOffset += Number(d.wk); render(); }
});

// ---------- sheet ----------
function openSheet(html) {
  stopScanner();
  sheet.innerHTML = `<div class="sheet-inner">${html}</div>`;
  sheet.classList.remove('hidden'); document.body.style.overflow = 'hidden';
  pushLayer();
  sheet.querySelectorAll('[data-close]').forEach(b => b.onclick = closeAll);
}
sheet.addEventListener('click', e => { if (e.target === sheet) closeAll(); });
const mealSelect = (id, sel) => `<select id="${id}">${Object.entries(MEALS).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('')}</select>`;

function openAdd(meal, startTab = 'quick') {
  sheetState = { meal, tab: startTab };
  renderAdd();
}
function renderAdd() {
  const st = sheetState;
  openSheet(`
    <div class="sheet-head"><button class="icon" data-close aria-label="Sluiten">✕</button>
      <h2>${mealSelect('mealSel', st.meal)}</h2>
      <button class="icon" id="hdrScan" aria-label="Scannen">📷</button></div>
    <div class="seg">${[['quick', '⚡ Snel'], ['search', '🔍 Zoeken'], ['new', '✚ Nieuw']]
      .map(([k, l]) => `<button data-seg="${k}" class="${st.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="sheet-body" id="addBody"></div>`);
  $('#mealSel').onchange = e => { st.meal = e.target.value; };
  $('#hdrScan').onclick = openScanner;
  sheet.querySelectorAll('[data-seg]').forEach(b => b.onclick = () => { st.tab = b.dataset.seg; renderAdd(); });
  ({ quick: bodyQuick, search: bodySearch, new: bodyNew })[st.tab]();
}

function foodRow(f, tag, plus = true) {
  resultCache[f.code] = f;
  if (!tag && f.source === 'nevo') tag = 'basis';
  const known = S.foods[f.code];
  const portion = known ? defaultPortion(known) : null;
  const sub = portion ? (portion.unit === 'serving' ? `${r1(portion.amount)}× portie` : `${r0(portion.amount)} g`) : (f.servingG ? `portie ${r0(f.servingG)} g` : '');
  return `<li data-pick="${esc(f.code)}">${f.img ? `<img src="${esc(f.img)}" alt="" loading="lazy">` : ''}
    <div class="grow"><b>${known?.fav ? '★ ' : ''}${esc(f.name)}${tag ? `<span class="src">${tag}</span>` : ''}</b>
    <small>${esc([f.brand, sub].filter(Boolean).join(' · '))}</small></div>
    <span class="kc">${f.per100?.kcal == null ? '?' : r0(f.per100.kcal)}<small>${r1(f.per100?.p)} g eiwit /100g</small></span>
    ${plus && known ? `<button class="plus" data-plus="${esc(f.code)}" aria-label="Direct toevoegen">+</button>` : ''}</li>`;
}
const listSection = (title, foods, tag) => foods.length
  ? `<p class="sec-title">${title}</p><ul class="list">${foods.map(f => foodRow(f, tag)).join('')}</ul>` : '';
function bindPick(root) {
  root.onclick = e => {
    const plus = e.target.closest('[data-plus]');
    if (plus) { e.stopPropagation(); return quickAdd(S.foods[plus.dataset.plus], sheetState.meal); }
    const li = e.target.closest('[data-pick]');
    if (li) openPortion(S.foods[li.dataset.pick] || resultCache[li.dataset.pick]);
  };
}

// --- snel
function bodyQuick() {
  const all = Object.values(S.foods);
  const favs = all.filter(f => f.fav).sort((a, b) => (b.useCount || 0) - (a.useCount || 0));
  const seen = new Set(favs.map(f => f.code));
  // vaak gegeten bij deze maaltijd eerst
  const mealCount = {};
  for (const [d, list] of Object.entries(S.diary)) if (d >= addDays(today(), -60))
    for (const e of list) if (e.meal === sheetState.meal && e.key) mealCount[e.key] = (mealCount[e.key] || 0) + 1;
  const freq = all.filter(f => !seen.has(f.code) && (mealCount[f.code] || f.useCount > 1))
    .sort((a, b) => (mealCount[b.code] || 0) - (mealCount[a.code] || 0) || (b.useCount || 0) - (a.useCount || 0)).slice(0, 15);
  freq.forEach(f => seen.add(f.code));
  const recent = all.filter(f => !seen.has(f.code) && f.lastUsed).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, 15);
  const body = $('#addBody');
  body.innerHTML = (favs.length + freq.length + recent.length)
    ? listSection('★ Favorieten', favs) + listSection(`Vaak bij ${MEALS[sheetState.meal].toLowerCase()}`, freq) + listSection('Recent', recent)
      + '<p class="muted" style="font-size:13px;margin-top:16px">Tik op <b>+</b> om direct toe te voegen met je vorige hoeveelheid.</p>'
    : `<p class="muted">Nog niets gelogd. Scan een barcode of zoek een product – daarna verschijnen je favorieten en vaak gegeten producten hier.</p>
       <button class="primary addbig" id="qs">📷 Barcode scannen</button>`;
  bindPick(body);
  const qs = $('#qs'); if (qs) qs.onclick = openScanner;
}

// --- offline productdatabase (Open Food Facts NL/BE + NEVO basisproducten)
const DB_FILES = [{ url: 'data/off.json?v=1', src: 'off' }, { url: 'data/nevo.json?v=1', src: 'nevo' }];
const DB = { ready: false, loading: null, byCode: new Map(), list: [], built: '' };
const normTxt = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function loadDb() {
  if (DB.loading) return DB.loading;
  DB.loading = (async () => {
    for (const { url, src } of DB_FILES) {
      try {
        const r = await fetch(url);
        if (!r.ok) continue;
        const j = await r.json();
        if (src === 'off') DB.built = j.built || '';
        for (const row of j.rows) {
          const item = { row, src, s: normTxt(row[1] + ' ' + row[2]) };
          DB.list.push(item);
          if (src === 'off') DB.byCode.set(row[0], item);
        }
      } catch { /* bestand ontbreekt of offline zonder cache */ }
    }
    DB.ready = true;
    if (sheetState?.tab === 'search' && $('#q')) searchLocal($('#q').value);
  })();
  return DB.loading;
}
function dbFood({ row, src }) {
  const [id, name, brand, kcal, p, c, f, serv, , fib = 0, sug = 0, ml = 0] = row;
  const food = { code: src === 'nevo' ? 'n_' + id : id, name, brand, per100: { kcal, p, c, f, fib, sug, salt: 0 }, servingG: serv || null, source: src };
  if (ml) food.unitLabel = 'ml';
  return food;
}
function searchDb(q, limit = 40) {
  const words = normTxt(q).split(/\s+/).filter(Boolean);
  if (!words.length || !DB.ready) return [];
  const hits = [];
  for (const it of DB.list) {
    if (!words.every(w => it.s.includes(w))) continue;
    const start = it.s.startsWith(words[0]) ? 3 : it.s.includes(' ' + words[0]) ? 1 : 0;
    hits.push([start + (it.src === 'nevo' ? 2 : 0) + Math.log10(1 + it.row[8]) - it.row[1].length / 60, it]);
  }
  hits.sort((a, b) => b[0] - a[0]);
  return hits.slice(0, limit).map(h => dbFood(h[1]));
}

// --- zoeken
let searchSeq = 0, searchT;
function bodySearch() {
  const body = $('#addBody');
  body.innerHTML = `<form id="sForm" class="row"><input id="q" type="search" enterkeyhint="search" placeholder="Zoek product of merk…" autocomplete="off" value="${esc(sheetState.lastQ || '')}"></form>
    <div id="rLocal"></div><div id="rOnl"></div>`;
  bindPick(body);
  const q = $('#q');
  q.oninput = () => { sheetState.lastQ = q.value; clearTimeout(searchT); searchT = setTimeout(() => searchLocal(q.value), 120); };
  $('#sForm').onsubmit = e => { e.preventDefault(); q.blur(); };
  setTimeout(() => q.focus(), 50);
  searchLocal(sheetState.lastQ || '');
}
function searchLocal(q) {
  if (!$('#rLocal')) return;
  const words = normTxt(q).split(/\s+/).filter(Boolean);
  const mine = !words.length ? [] : Object.values(S.foods)
    .filter(f => words.every(w => normTxt(f.name + ' ' + (f.brand || '')).includes(w)))
    .sort((a, b) => (b.useCount || 0) - (a.useCount || 0)).slice(0, 30);
  const seen = new Set(mine.map(f => f.code));
  const db = searchDb(q).filter(f => !seen.has(f.code));
  $('#rOnl').innerHTML = '';
  if (!words.length) {
    $('#rLocal').innerHTML = `<p class="muted">Typ een product of merk. ${DB.ready ? `Je zoekt offline in ${DB.list.length.toLocaleString('nl-NL')} producten.` : 'Database wordt geladen…'}</p>`;
    return;
  }
  $('#rLocal').innerHTML = listSection('Jouw producten', mine) + listSection('Database', db)
    + (!DB.ready ? '<p class="muted">Database wordt geladen…</p>' : '')
    + `<p class="muted" style="margin-top:14px">${mine.length + db.length ? 'Niet gevonden?' : 'Niets gevonden.'}
       <button class="link" id="onl">Zoek online</button> of <button class="link" id="mk">maak het zelf aan</button></p>`;
  $('#onl').onclick = () => searchOnline(q.trim());
  $('#mk').onclick = () => { sheetState.tab = 'new'; sheetState.prefillName = q.trim(); renderAdd(); };
}
async function searchOnline(q) {
  if (!q) return;
  sheetState.lastQ = q;
  const seq = ++searchSeq, out = $('#rOnl');
  if (!navigator.onLine) { out.innerHTML = '<p class="muted">Je bent offline – online zoeken kan niet.</p>'; return; }
  out.innerHTML = '<p class="muted">Zoeken in Open Food Facts…</p>';
  try {
    // eerst Nederlandse producten (nl.-subdomein), anders wereldwijd
    const path = `/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=30&sort_by=unique_scans_n&fields=${OFF_FIELDS}`;
    const get = async host => {
      const r = await fetch(host + path, { signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error(r.status);
      return ((await r.json()).products || []).map(mapOff).filter(f => f.hasKcal && !S.foods[f.code]);
    };
    let list = await get('https://nl.openfoodfacts.org').catch(() => []);
    if (list.length < 5) {
      const seen = new Set(list.map(f => f.code));
      const world = await get(OFF).catch(e => { if (!list.length) throw e; return []; });
      list = list.concat(world.filter(f => !seen.has(f.code)));
    }
    if (seq !== searchSeq || !$('#rOnl')) return;
    out.innerHTML = list.length ? listSection('Open Food Facts', list, 'online')
      : `<p class="muted">Niets gevonden. <button class="link" id="mk">Zelf aanmaken</button></p>`;
  } catch {
    if (seq === searchSeq && $('#rOnl')) out.innerHTML = `<p class="muted">Open Food Facts reageert nu niet (vaak tijdelijk druk). Probeer het zo nog eens, scan de barcode, of
      <button class="link" id="mk">maak het product zelf aan</button>.</p>`;
  }
  const mk = $('#mk'); if (mk) mk.onclick = () => { sheetState.tab = 'new'; sheetState.prefillName = q; renderAdd(); };
}

// ---------- scanner ----------
const sc = { stream: null, timer: null, detector: null, h5: null, done: false, torch: false, open: false };
const scanMsg = t => { $('#scanMsg').textContent = t; };

async function openScanner() {
  if (!sheetState) sheetState = { meal: guessMeal(), tab: 'quick' };
  stopScanner();
  const el = $('#scanner');
  el.classList.remove('hidden'); pushLayer();
  sc.open = true; sc.done = false; sc.torch = false;
  $('#scanTorch').hidden = true; $('#scanTorch').classList.remove('on');
  $('#scanCode').value = '';
  scanMsg('Camera starten…');
  if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
    return scanMsg('Camera niet beschikbaar (https nodig). Typ de barcode hieronder.');
  }
  if ('BarcodeDetector' in window) {
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      const formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter(f => supported.includes(f));
      if (formats.length) sc.detector = new BarcodeDetector({ formats });
    } catch { sc.detector = null; }
  }
  if (sc.detector) return startNative();
  return startFallback();
}

async function startNative() {
  const video = $('#scanVideo');
  video.hidden = false;
  try {
    sc.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    if (!sc.open) return stopScanner();
    video.srcObject = sc.stream;
    await video.play();
    const track = sc.stream.getVideoTracks()[0];
    const caps = track.getCapabilities?.() || {};
    if (caps.torch) $('#scanTorch').hidden = false;
    if (caps.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => { });
    scanMsg('Houd de barcode in het kader');
    const tick = async () => {
      if (sc.done || !sc.open) return;
      try {
        const codes = await sc.detector.detect(video);
        for (const c of codes) {
          const v = String(c.rawValue || '').trim();
          if (c.format === 'upc_e' ? /^\d{6,8}$/.test(v) : eanValid(v)) return found(v);
        }
      } catch { /* frame niet klaar */ }
      sc.timer = setTimeout(tick, 100);
    };
    tick();
  } catch (e) {
    scanMsg(e?.name === 'NotAllowedError' ? 'Geen toestemming voor de camera. Sta dit toe in de browserinstellingen, of typ de barcode.'
      : 'Camera kon niet starten. Typ de barcode hieronder.');
  }
}

// Reserve voor browsers zonder ingebouwde barcodelezer (bijv. Firefox / desktop)
async function startFallback() {
  $('#scanVideo').hidden = true;
  try {
    if (!window.Html5Qrcode) await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js'; s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
    if (!sc.open) return;
    const F = Html5QrcodeSupportedFormats;
    sc.h5 = new Html5Qrcode('h5q', { formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E], verbose: false });
    await sc.h5.start({ facingMode: 'environment' }, { fps: 12, qrbox: (w, h) => ({ width: Math.floor(Math.min(w * 0.8, 340)), height: Math.floor(Math.min(h * 0.4, 160)) }) },
      txt => { if (eanValid(txt) || /^\d{6,8}$/.test(txt)) found(txt); }, () => { });
    scanMsg('Houd de barcode in het kader');
  } catch {
    if (sc.h5) { try { sc.h5.clear(); } catch { } sc.h5 = null; }
    scanMsg('Scannen werkt niet in deze browser. Typ de barcode hieronder.');
  }
}

function stopScanner() {
  sc.open = false;
  clearTimeout(sc.timer);
  if (sc.stream) { sc.stream.getTracks().forEach(t => t.stop()); sc.stream = null; }
  const v = $('#scanVideo'); if (v) v.srcObject = null;
  if (sc.h5) {
    const h = sc.h5; sc.h5 = null;
    try { Promise.resolve(h.stop()).then(() => h.clear()).catch(() => { }); } catch { try { h.clear(); } catch { } }
  }
  $('#scanner').classList.add('hidden');
}
function found(code) {
  if (sc.done) return;
  sc.done = true;
  navigator.vibrate?.(70);
  stopScanner();
  lookupBarcode(code);
}
$('#scanClose').onclick = () => { stopScanner(); if (sheet.classList.contains('hidden')) closeAll(); };
$('#scanTorch').onclick = async () => {
  const track = sc.stream?.getVideoTracks()[0]; if (!track) return;
  sc.torch = !sc.torch;
  try { await track.applyConstraints({ advanced: [{ torch: sc.torch }] }); $('#scanTorch').classList.toggle('on', sc.torch); } catch { }
};
$('#scanManual').onsubmit = e => { e.preventDefault(); const v = $('#scanCode').value.replace(/\D/g, ''); if (v.length >= 6) found(v); else toast('Ongeldige barcode'); };

async function lookupBarcode(raw) {
  const code = String(raw).replace(/\D/g, '');
  const variants = [code];
  if (code.length === 12) variants.push('0' + code);
  if (code.length === 13 && code[0] === '0') variants.push(code.slice(1));
  for (const v of variants) if (S.foods[v]) return openPortion(S.foods[v]);
  await loadDb();
  for (const v of variants) if (DB.byCode.has(v)) return openPortion(dbFood(DB.byCode.get(v)));

  if (!navigator.onLine) {
    toast('Offline en nog niet bekend – voeg het zelf toe');
    return openFoodEditor({ code }, { fromScan: true });
  }
  openSheet(`<div class="sheet-head"><button class="icon" data-close>✕</button><h2>Barcode ${esc(code)}</h2></div>
    <div class="sheet-body"><p class="muted">Product opzoeken in Open Food Facts…</p></div>`);
  try {
    const r = await fetch(`${OFF}/api/v2/product/${code}.json?fields=${OFF_FIELDS}`, { signal: AbortSignal.timeout(12000) });
    const j = await r.json();
    if (!sheetState) return;
    if (j.status === 1 && j.product) {
      const f = mapOff({ ...j.product, code: j.product.code || code });
      if (f.hasKcal) return openPortion(f);
      toast('Voedingswaarden ontbreken – vul ze aan van de verpakking');
      return openFoodEditor(f, { fromScan: true });
    }
    toast('Product niet gevonden – voeg het zelf toe');
  } catch {
    toast('Opzoeken mislukt – voeg het zelf toe');
  }
  if (sheetState) openFoodEditor({ code }, { fromScan: true });
}

// ---------- portie ----------
function openPortion(food, entry = null) {
  if (!food) return;
  const st = sheetState || (sheetState = { meal: entry?.meal || guessMeal(), tab: 'quick' });
  const known = S.foods[food.code];
  const f = known || food;
  const hasServ = f.servingG > 0;
  const def = entry ? { unit: entry.unit, amount: entry.amount } : defaultPortion(f);
  if (def.unit === 'serving' && !hasServ) { def.unit = 'g'; def.amount = entry?.grams || 100; }
  openSheet(`
    <div class="sheet-head">${entry ? '<button class="icon" data-close aria-label="Sluiten">✕</button>' : '<button class="icon" id="back" aria-label="Terug">←</button>'}
      <h2>${entry ? 'Bewerken' : 'Toevoegen'}</h2>
      <button class="icon star ${known?.fav ? 'on' : ''}" id="fav" aria-label="Favoriet">${known?.fav ? '★' : '☆'}</button></div>
    <div class="sheet-body">
      <div class="prod">${f.img ? `<img src="${esc(f.img)}" alt="">` : ''}
        <div><h3>${esc(f.name)}</h3><small>${esc([f.brand, isCode(f.code) ? f.code : ''].filter(Boolean).join(' · '))}</small></div></div>
      <div class="card">
        <div class="live" id="live"></div>
        <div class="row">
          <label class="f"><span>Hoeveelheid</span><input id="amt" type="number" inputmode="decimal" step="any" min="0" value="${r1(def.amount)}"></label>
          <label class="f"><span>Eenheid</span><select id="unit"><option value="g">${f.unitLabel === 'ml' ? 'ml' : 'gram'}</option>
            ${hasServ ? `<option value="serving">portie (${r0(f.servingG)} g)</option>` : ''}</select></label>
        </div>
        <div class="chips" id="chips"></div>
        <label class="f"><span>Maaltijd</span>${mealSelect('pMeal', entry?.meal || st.meal)}</label>
        <button class="primary addbig" id="ok">${entry ? 'Opslaan' : 'Toevoegen'}</button>
        ${entry ? '<div class="actions"><button class="danger" id="del">Verwijderen</button></div>' : ''}
        <details><summary>Alle voedingswaarden</summary><table class="nt" id="nt"></table></details>
      </div>
      ${f.source === 'nevo' ? `<p class="muted" style="font-size:12px;margin:10px 0 0">Gebaseerd op gegevens van ${NEVO_SRC}.</p>` : ''}
      <button class="link" id="editFood">✎ Voedingswaarden van product aanpassen</button>
    </div>`);
  const unitEl = $('#unit'), amtEl = $('#amt');
  unitEl.value = def.unit;
  const grams = () => gramsOf(f, unitEl.value, num(amtEl.value) || 0);
  const chips = () => {
    const vals = unitEl.value === 'serving' ? [0.5, 1, 1.5, 2, 3] : [25, 50, 100, 150, 200, 250];
    $('#chips').innerHTML = vals.map(v => `<button data-v="${v}">${unitEl.value === 'serving' ? v + '×' : v + (f.unitLabel === 'ml' ? ' ml' : ' g')}</button>`).join('');
  };
  const upd = () => {
    const g = grams(), n = nutrFor(f, g);
    $('#live').innerHTML = `<div class="kcal"><b>${r0(n.kcal)}</b><small>kcal</small></div><div class="p"><b>${r1(n.p)}</b><small>eiwit g</small></div>
      <div><b>${r1(n.c)}</b><small>koolh. g</small></div><div><b>${r1(n.f)}</b><small>vet g</small></div>`;
    $('#nt').innerHTML = `<tr><th></th><th>${r1(g)} g</th><th>per 100 g</th></tr>` + NUTR.map(([k, l, u, sub]) =>
      `<tr class="${sub ? 'sub' : ''}"><td>${l}</td><td>${k === 'kcal' ? r0(n[k]) : r1(n[k])} ${u}</td><td class="muted">${r1(f.per100?.[k])}</td></tr>`).join('');
  };
  chips(); upd();
  amtEl.oninput = upd;
  unitEl.onchange = () => { amtEl.value = unitEl.value === 'serving' ? 1 : r0(f.servingG || 100); chips(); upd(); };
  $('#chips').onclick = e => { const b = e.target.closest('[data-v]'); if (b) { amtEl.value = b.dataset.v; upd(); } };
  const back = $('#back'); if (back) back.onclick = () => renderAdd();
  $('#fav').onclick = () => {
    const sf = storeFood(f); sf.fav = !sf.fav; save();
    $('#fav').textContent = sf.fav ? '★' : '☆'; $('#fav').classList.toggle('on', sf.fav);
    toast(sf.fav ? 'Toegevoegd aan favorieten' : 'Uit favorieten');
  };
  $('#editFood').onclick = () => openFoodEditor(f, { entry });
  if (entry) $('#del').onclick = () => {
    const copy = structuredClone(entry), d = day;
    removeEntry(entry.id); closeAll(); render();
    toast('Verwijderd', { label: 'Ongedaan', fn: () => { (S.diary[d] ||= []).push(copy); save(); render(); } });
  };
  $('#ok').onclick = () => {
    const amount = num(amtEl.value), g = grams();
    if (!(g > 0)) return toast('Vul een hoeveelheid in');
    const meal = $('#pMeal').value;
    if (entry) {
      const sf = storeFood(f);
      sf.lastUnit = unitEl.value; sf.lastAmount = amount;
      Object.assign(entry, { meal, unit: unitEl.value, amount, grams: g, n: nutrFor(sf, g), name: sf.name, brand: sf.brand || '' });
      save(); closeAll(); render(); toast('Opgeslagen');
    } else {
      const e = addEntry(f, { meal, unit: unitEl.value, amount });
      closeAll(); if (tab !== 'diary') setTab('diary'); else render();
      toast(`✓ ${e.name} · ${r0(e.n.kcal)} kcal · ${r0(e.n.p)} g eiwit`, { label: 'Ongedaan', fn: () => { removeEntry(e.id); render(); } });
    }
  };
}

// ---------- nieuw product / snel kcal ----------
function foodForm(f) {
  const p = f.per100 || {};
  const inp = (id, label, val, extra = 'inputmode="decimal"') => `<label class="f"><span>${label}</span><input id="${id}" value="${esc(val ?? '')}" ${extra}></label>`;
  return `
    ${inp('fName', 'Naam *', f.name, '')}
    <div class="grid2">${inp('fBrand', 'Merk', f.brand, '')}${inp('fServ', 'Portie (g)', f.servingG)}</div>
    ${inp('fCode', 'Barcode', isCode(f.code) ? f.code : '', 'inputmode="numeric"')}
    <p class="sec-title" style="margin:4px 0 8px">Per 100 g (zie verpakking)</p>
    <div class="grid3">${inp('fK', 'kcal *', p.kcal)}${inp('fP', 'Eiwit g', p.p)}${inp('fC', 'Koolh. g', p.c)}</div>
    <div class="grid3">${inp('fF', 'Vet g', p.f)}${inp('fSug', 'Suikers g', p.sug)}${inp('fFib', 'Vezels g', p.fib)}</div>
    <div class="grid3">${inp('fSalt', 'Zout g', p.salt)}</div>`;
}
function readFoodForm(oldKey) {
  const name = $('#fName').value.trim(), kcal = num($('#fK').value);
  if (!name || kcal == null) { toast('Naam en kcal zijn verplicht'); return null; }
  const code = $('#fCode').value.replace(/\D/g, '');
  const key = code || (oldKey && !isCode(oldKey) ? oldKey : 'c_' + uid());
  const old = oldKey ? S.foods[oldKey] : null;
  if (old && oldKey !== key) delete S.foods[oldKey];
  return {
    ...(old || {}), source: 'custom', // aangepast = eigen product (niet meer de originele NEVO/OFF-waarden)
    code: key, name, brand: $('#fBrand').value.trim(), servingG: num($('#fServ').value),
    per100: { kcal, p: num($('#fP').value) || 0, c: num($('#fC').value) || 0, f: num($('#fF').value) || 0,
      sug: num($('#fSug').value) || 0, fib: num($('#fFib').value) || 0, salt: num($('#fSalt').value) || 0 },
  };
}
function bodyNew() {
  const st = sheetState;
  $('#addBody').innerHTML = `
    <div class="card"><h3 style="margin-bottom:10px">Nieuw product</h3>${foodForm({ code: st.prefillCode || '', name: st.prefillName || '' })}
      <button class="primary addbig" id="saveFood">Opslaan & verder</button></div>
    <div class="card"><h3 style="margin-bottom:10px">Snel calorieën toevoegen</h3>${quickForm({})}
      <button class="ghost addbig" id="qAdd">Toevoegen</button></div>`;
  st.prefillCode = st.prefillName = null;
  $('#saveFood').onclick = () => { const f = readFoodForm(null); if (f) { storeFood(f); save(); openPortion(S.foods[f.code]); } };
  $('#qAdd').onclick = () => saveQuick(null);
}
function openFoodEditor(food, { fromScan = false, entry = null } = {}) {
  const fromFoodsTab = !sheetState;
  if (!sheetState) sheetState = { meal: guessMeal(), tab: 'quick' };
  const existing = food && S.foods[food.code];
  openSheet(`<div class="sheet-head"><button class="icon" data-close>✕</button><h2>${existing ? 'Product bewerken' : 'Product toevoegen'}</h2></div>
    <div class="sheet-body">
      ${fromScan ? `<p class="muted" style="margin-top:0">${food?.name ? 'Dit product mist voedingswaarden.' : 'Barcode nog onbekend.'} Neem de waarden over van de verpakking – daarna herkent de app hem altijd, ook offline.</p>` : ''}
      <div class="card">${foodForm(food || {})}
      <button class="primary addbig" id="okFood">${fromFoodsTab ? 'Opslaan' : 'Opslaan & verder'}</button>
      ${existing ? '<div class="actions"><button class="danger" id="delFood">Verwijderen</button></div>' : ''}</div></div>`);
  $('#okFood').onclick = () => {
    const f = readFoodForm(existing ? food.code : null); if (!f) return;
    if (!f.img && food?.img) f.img = food.img;
    storeFood(f); save(); toast('Product opgeslagen');
    if (fromFoodsTab) { closeAll(); render(); } else openPortion(S.foods[f.code], entry);
  };
  const d = $('#delFood');
  if (d) d.onclick = () => { if (confirm(`"${food.name}" verwijderen uit je producten? (Je dagboek blijft intact.)`)) { delete S.foods[food.code]; save(); closeAll(); render(); } };
  if (!fromScan || !food?.name) setTimeout(() => $('#fName')?.focus(), 80); else setTimeout(() => $('#fK')?.focus(), 80);
}
function quickForm(n) {
  return `<div class="grid2"><label class="f"><span>Omschrijving</span><input id="qName" value="${esc(n.name || '')}" placeholder="bv. Restaurant"></label>
    <label class="f"><span>kcal *</span><input id="qK" inputmode="decimal" value="${n.kcal ?? ''}"></label></div>
    <div class="grid3"><label class="f"><span>Eiwit g</span><input id="qP" inputmode="decimal" value="${n.p || ''}"></label>
    <label class="f"><span>Koolh. g</span><input id="qC" inputmode="decimal" value="${n.c || ''}"></label>
    <label class="f"><span>Vet g</span><input id="qF" inputmode="decimal" value="${n.f || ''}"></label></div>`;
}
function openQuickEdit(entry) {
  openSheet(`<div class="sheet-head"><button class="icon" data-close>✕</button><h2>Snel toegevoegd</h2></div>
    <div class="sheet-body"><div class="card">
      <label class="f"><span>Maaltijd</span>${mealSelect('qMeal', entry.meal)}</label>
      ${quickForm({ ...entry.n, name: entry.name })}
      <button class="primary addbig" id="ok">Opslaan</button>
      <div class="actions"><button class="danger" id="del">Verwijderen</button></div></div></div>`);
  $('#ok').onclick = () => { sheetState.meal = $('#qMeal').value; saveQuick(entry); };
  $('#del').onclick = () => { removeEntry(entry.id); closeAll(); render(); toast('Verwijderd'); };
}
function saveQuick(entry) {
  const kcal = num($('#qK').value);
  if (kcal == null) return toast('Vul calorieën in');
  const e = entry || { id: uid() };
  Object.assign(e, { meal: sheetState.meal, key: null, name: $('#qName').value.trim() || 'Snel toegevoegd', brand: '', unit: 'quick', amount: 1, grams: 0,
    n: { ...emptyN(), kcal, p: num($('#qP').value) || 0, c: num($('#qC').value) || 0, f: num($('#qF').value) || 0 } });
  if (!entry) (S.diary[day] ||= []).push(e);
  save(); closeAll(); if (tab !== 'diary') setTab('diary'); else render();
  toast(`✓ ${e.name} · ${r0(kcal)} kcal`);
}

// ---------- week ----------
let weekOffset = 0;
function renderWeek() {
  const t = parseYmd(today());
  const monday = addDays(ymd(t), -((t.getDay() + 6) % 7) + weekOffset * 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const g = goals();
  const rows = days.map(d => ({ d, ...totals(d), water: S.water[d] || 0, logged: (S.diary[d] || []).length > 0 }));
  const logged = rows.filter(r => r.logged);
  const avg = k => logged.length ? logged.reduce((s, r) => s + r[k], 0) / logged.length : 0;
  const hit = logged.filter(r => r.p >= g.p).length;
  const waterDays = rows.filter(r => r.water > 0);
  const label = weekOffset === 0 ? 'Deze week' : weekOffset === -1 ? 'Vorige week'
    : `${parseYmd(days[0]).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })} – ${parseYmd(days[6]).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })}`;
  const short = d => parseYmd(d).toLocaleDateString('nl-NL', { weekday: 'short' }).replace('.', '');
  view.innerHTML = `
    <div class="datenav"><button class="icon" data-wk="-1">‹</button><span class="datebtn">${label}</span>
      <button class="icon" data-wk="1" ${weekOffset >= 0 ? 'disabled style="opacity:.3"' : ''}>›</button></div>
    <section class="card"><div class="stat">
      <div><b>${r0(avg('kcal'))}</b><small>gem. kcal / dag<br>doel ${g.kcal}</small></div>
      <div><b style="color:var(--p)">${r0(avg('p'))} g</b><small>gem. eiwit / dag<br>doel ${g.p} g</small></div>
      <div><b class="${hit === logged.length && hit ? 'ok' : ''}">${hit}/${logged.length}</b><small>dagen eiwitdoel gehaald</small></div>
      <div><b>${waterDays.length ? r1(waterDays.reduce((s, r) => s + r.water, 0) / waterDays.length / 1000) : 0} L</b><small>gem. water / dag</small></div>
    </div>${logged.length ? '' : '<p class="muted" style="margin:10px 0 0">Nog niets gelogd deze week.</p>'}</section>
    <section class="card"><h3>Eiwit per dag</h3>${barChart(rows.map(r => ({ l: short(r.d), v: r.p, d: r.d })), g.p, 'g', 'var(--p)')}</section>
    <section class="card"><h3>Calorieën per dag</h3>${barChart(rows.map(r => ({ l: short(r.d), v: r.kcal, d: r.d })), g.kcal, 'kcal', 'var(--accent)')}</section>
    <section class="card"><table class="week"><tr><th>Dag</th><th>kcal</th><th>Eiwit</th><th>Water</th></tr>
      ${rows.map(r => `<tr><td>${parseYmd(r.d).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric' })}</td>
        <td>${r.logged ? r0(r.kcal) : '–'}</td><td class="${r.logged && r.p >= g.p ? 'ok' : ''}">${r.logged ? r0(r.p) + ' g' + (r.p >= g.p ? ' ✓' : '') : '–'}</td>
        <td>${r.water ? r1(r.water / 1000) + ' L' : '–'}</td></tr>`).join('')}</table></section>`;
}
function barChart(data, goal, unit, color) {
  const W = 340, H = 150, L = 4, B = 18;
  const max = Math.max(goal * 1.2, ...data.map(d => d.v)) || 1, bw = (W - L) / data.length;
  const y = v => H - B - (v / max) * (H - B - 14);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" style="margin-top:8px">
    <line x1="0" x2="${W}" y1="${y(goal)}" y2="${y(goal)}" stroke="var(--muted)" stroke-dasharray="4 4"/>
    <text x="${W}" y="${y(goal) - 4}" text-anchor="end">doel ${r0(goal)} ${unit}</text>
    ${data.map((d, i) => `<rect x="${L + i * bw + 6}" y="${y(d.v)}" width="${bw - 12}" height="${Math.max(0, H - B - y(d.v))}" rx="4"
      fill="${color}" opacity="${d.v >= goal ? 1 : 0.55}"><title>${d.d}: ${r0(d.v)} ${unit}</title></rect>
      <text x="${L + i * bw + bw / 2}" y="${H - 4}" text-anchor="middle">${d.l}</text>`).join('')}</svg>`;
}

// ---------- producten ----------
let foodFilter = '';
function renderFoods() {
  const words = foodFilter.toLowerCase().split(/\s+/).filter(Boolean);
  const all = Object.values(S.foods).sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || a.name.localeCompare(b.name, 'nl'));
  const list = all.filter(f => words.every(w => (f.name + ' ' + (f.brand || '') + ' ' + f.code).toLowerCase().includes(w)));
  view.innerHTML = `
    <section class="card"><h3>Jouw producten</h3>
      <p class="muted" style="margin:4px 0 0">${all.length} product(en). Alles wat je scant of aanmaakt staat hier en werkt ook offline.</p></section>
    <div class="row" style="margin-bottom:12px"><input id="ff" type="search" placeholder="Filter op naam, merk of barcode" value="${esc(foodFilter)}">
      <button class="primary" data-newfood style="flex:0 0 auto">+ Nieuw</button></div>
    <section class="card" style="padding-top:4px">${list.length ? `<ul class="list">${list.map(f => `
      <li data-food="${esc(f.code)}">${f.img ? `<img src="${esc(f.img)}" alt="" loading="lazy">` : ''}<div class="grow"><b>${f.fav ? '★ ' : ''}${esc(f.name)}</b>
      <small>${esc([f.brand, isCode(f.code) ? f.code : 'eigen product', f.useCount ? f.useCount + '× gelogd' : ''].filter(Boolean).join(' · '))}</small></div>
      <span class="kc">${r0(f.per100?.kcal)}<small>${r1(f.per100?.p)} g eiwit</small></span></li>`).join('')}</ul>` : '<p class="muted">Geen producten.</p>'}</section>`;
  const ff = $('#ff');
  ff.oninput = () => { foodFilter = ff.value; const pos = ff.selectionStart; renderFoods(); const n = $('#ff'); n.focus(); n.setSelectionRange(pos, pos); };
}

// ---------- instellingen ----------
function renderSettings() {
  const s = S.settings, g = goals();
  const days = Object.keys(S.diary).length;
  view.innerHTML = `
    <section class="card"><h3 style="margin-bottom:10px">Doelen</h3>
      <label class="f"><span>Calorieën (kcal per dag)</span><input id="sK" inputmode="numeric" value="${s.kcal}"></label>
      <div class="grid3">
        <label class="f"><span style="color:var(--p)">Eiwit (g)</span><input id="sP" inputmode="numeric" value="${s.p}"></label>
        <label class="f"><span style="color:var(--c)">Koolh. (g)</span><input id="sC" inputmode="numeric" value="${s.c}"></label>
        <label class="f"><span style="color:var(--f)">Vet (g)</span><input id="sF" inputmode="numeric" value="${s.f}"></label>
      </div>
      <p class="muted" id="gHint" style="margin:0 0 10px;font-size:13px"></p>
      <div class="grid2">
        <label class="f"><span>Waterdoel (ml)</span><input id="sWg" inputmode="numeric" value="${s.waterGoal}"></label>
        <label class="f"><span>Glas (ml)</span><input id="sGl" inputmode="numeric" value="${s.glass}"></label>
      </div>
      <button class="primary addbig" id="sSave">Opslaan</button></section>
    <section class="card"><h3 style="margin-bottom:10px">Calorieën berekenen</h3>
      <div class="grid2">
        <label class="f"><span>Geslacht</span><select id="cSex"><option value="m">Man</option><option value="v">Vrouw</option></select></label>
        <label class="f"><span>Leeftijd</span><input id="cAge" inputmode="numeric"></label>
        <label class="f"><span>Lengte (cm)</span><input id="cH" inputmode="numeric"></label>
        <label class="f"><span>Gewicht (kg)</span><input id="cW" inputmode="decimal" value="${s.weight}"></label>
      </div>
      <div class="grid2">
        <label class="f"><span>Activiteit</span><select id="cAct"><option value="1.375">Licht (1-2× trainen)</option>
          <option value="1.55" selected>Gemiddeld (3-4× trainen)</option><option value="1.725">Zeer actief (5-6×)</option></select></label>
        <label class="f"><span>Doel</span><select id="cGoal"><option value="250" selected>Lean bulk (+250)</option><option value="450">Bulk (+450)</option>
          <option value="0">Op gewicht</option><option value="-400">Cut (−400)</option></select></label>
      </div>
      <button class="ghost addbig" id="calc">Bereken calorieën</button></section>
    <section class="card"><h3 style="margin-bottom:6px">Feestjes</h3>
      <label class="row" style="justify-content:space-between"><span>Geluid bij confetti</span>
        <input type="checkbox" id="sSound" ${s.sound ? 'checked' : ''} style="width:auto;flex:0 0 auto;transform:scale(1.4)"></label>
      <button class="link" id="testCel">🎉 Test een feestje</button></section>
    <section class="card"><h3 style="margin-bottom:6px">Productdatabase</h3>
      <p class="muted" style="margin:0" id="dbInfo"></p></section>
    <section class="card"><h3 style="margin-bottom:6px">Back-up</h3>
      <p class="muted" style="margin:0 0 10px">Je gegevens staan alleen op deze telefoon (${days} dag(en), ${Object.keys(S.foods).length} producten). Maak af en toe een back-up.</p>
      <div class="row"><button class="ghost" id="exp">⬇ Back-up maken</button>
      <label class="btn">⬆ Terugzetten<input type="file" id="imp" accept=".json,application/json" hidden></label></div></section>
    <p class="muted" style="text-align:center;font-size:12px">NutriLog ${VERSION} · productdata: Open Food Facts (ODbL)</p>`;
  const hint = () => {
    const k = num($('#sK').value) || 0, p = num($('#sP').value) || 0, c = num($('#sC').value) || 0, f = num($('#sF').value) || 0;
    const mk = Math.round(p * 4 + c * 4 + f * 9), diff = mk - k;
    $('#gHint').innerHTML = `Je macro's samen = <b>${mk} kcal</b>` + (Math.abs(diff) > Math.max(50, k * 0.03)
      ? ` <span class="neg">(${diff > 0 ? '+' : ''}${diff} t.o.v. je calorieëndoel)</span>` : ' ✓');
  };
  ['sK', 'sP', 'sC', 'sF'].forEach(id => $('#' + id).oninput = hint); hint();
  $('#sSound').onchange = e => { S.settings.sound = e.target.checked; save(); toast(e.target.checked ? 'Geluid aan' : 'Geluid uit'); };
  $('#testCel').onclick = () => celebrate('🎉', 'Zo ziet een feestje eruit!', 'Haal je doel voor het echte werk');
  loadDb().then(() => {
    const el = $('#dbInfo'); if (!el) return;
    const nevo = DB.list.filter(i => i.src === 'nevo').length;
    el.textContent = DB.list.length
      ? `${DB.byCode.size.toLocaleString('nl-NL')} producten met barcode (Open Food Facts${DB.built ? ', ' + DB.built.split('-').reverse().join('-') : ''})`
        + (nevo ? ` + ${nevo.toLocaleString('nl-NL')} basisproducten. Basisproducten gebaseerd op gegevens van ${NEVO_SRC}` : '') + '. Werkt offline.'
      : 'Nog niet geladen – open de app één keer met internet.';
  });
  $('#sSave').onclick = () => {
    S.settings = { ...s, kcal: num($('#sK').value) || s.kcal, p: num($('#sP').value) ?? s.p, c: num($('#sC').value) ?? s.c, f: num($('#sF').value) ?? s.f,
      waterGoal: num($('#sWg').value) || s.waterGoal, glass: num($('#sGl').value) || s.glass };
    save(); toast('Opgeslagen');
  };
  $('#calc').onclick = () => {
    const w = num($('#cW').value), h = num($('#cH').value), a = num($('#cAge').value);
    if (w) { S.settings.weight = w; save(); }
    if (!w || !h || !a) return toast('Vul gewicht, lengte en leeftijd in');
    const bmr = 10 * w + 6.25 * h - 5 * a + ($('#cSex').value === 'm' ? 5 : -161); // Mifflin-St Jeor
    $('#sK').value = Math.round((bmr * num($('#cAct').value) + num($('#cGoal').value)) / 10) * 10; hint();
    toast('Berekend – tik op Opslaan');
  };
  $('#exp').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S)], { type: 'application/json' }));
    a.download = `nutrilog-backup-${today()}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('#imp').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const j = JSON.parse(await file.text());
      if (!j.diary || !j.foods) throw 0;
      if (!confirm('Alle huidige gegevens vervangen door deze back-up?')) return;
      S = fromData(j);
      save(); render(); toast('Back-up teruggezet');
    } catch { toast('Ongeldig back-upbestand'); }
    e.target.value = '';
  };
}

// ---------- streak ----------
// Telt dagen op rij met ≥1 item. Achteraf aanvullen telt altijd mee (alles wordt uit het dagboek berekend).
// Elke 7 dagen op rij levert een freeze op (max. 2); een gemiste dag gebruikt er automatisch één.
const MILESTONES = [7, 14, 30, 50, 100, 365];
function computeStreak() {
  const days = new Set(Object.keys(S.diary).filter(d => (S.diary[d] || []).length));
  const t = today();
  let streak = 0, freezes = 0, d = [...days].sort()[0];
  const used = [];
  if (!d) return { streak: 0, used, todayLogged: false };
  while (d <= t) {
    if (days.has(d)) { streak++; if (streak % 7 === 0) freezes = Math.min(2, freezes + 1); }
    else if (d !== t) { if (freezes > 0) { freezes--; used.push(d); } else streak = 0; } // vandaag nog niet gelogd = nog niet gemist
    d = addDays(d, 1);
  }
  return { streak, used, todayLogged: days.has(t) };
}
function updateStreakUI(st) {
  const el = $('#streak');
  el.textContent = st.streak ? `🔥 ${st.streak}` : '';
  el.classList.toggle('dim', !st.todayLogged);
  el.title = st.todayLogged ? `${st.streak} dagen op rij gelogd` : 'Log vandaag iets om je streak te houden';
}

// ---------- feestjes ----------
let celebQueue = [], celebBusy = false;
function afterRender() {
  const st = computeStreak();
  updateStreakUI(st);
  if ($('#quote')) return; // eerst de ochtendquote wegtikken
  S.cel ||= { ms: MILESTONES.filter(m => m <= st.streak).pop() || 0, fz: st.used.slice() }; // eerste keer: niets met terugwerkende kracht vieren
  const t = today(), c = S.cel, done = (c[t] ||= {});
  let changed = false;
  // oude dag-markeringen opruimen
  for (const k of Object.keys(c)) if (/^\d{4}-/.test(k) && k < addDays(t, -7)) { delete c[k]; changed = true; }
  const tot = totals(t), g = goals();
  if (!done.p && g.p > 0 && tot.p >= g.p) { done.p = 1; changed = true; celebrate('💪', 'Eiwitdoel gehaald!', `${r0(tot.p)} / ${r0(g.p)} g`); }
  const w = S.water[t] || 0;
  if (!done.w && S.settings.waterGoal > 0 && w >= S.settings.waterGoal) { done.w = 1; changed = true; celebrate('💧', 'Waterdoel gehaald!', `${w} ml`); }
  if (st.streak < c.ms) { c.ms = MILESTONES.filter(m => m <= st.streak).pop() || 0; changed = true; } // streak was gebroken
  const m = MILESTONES.filter(x => x <= st.streak && x > c.ms).pop();
  if (m && st.todayLogged) { c.ms = m; changed = true; celebrate('🔥', `${m} dagen op rij!`, 'Wat een reeks – ga zo door'); }
  const newFz = st.used.filter(d => !c.fz.includes(d));
  if (newFz.length) {
    c.fz.push(...newFz); c.fz = c.fz.slice(-20); changed = true;
    toast(`❄️ Je streak is gered door een freeze (${newFz.map(d => parseYmd(d).toLocaleDateString('nl-NL', { weekday: 'long' })).join(', ')} gemist)`);
  }
  if (changed) save();
}
function celebrate(icon, title, sub) {
  celebQueue.push([icon, title, sub]);
  if (!celebBusy) nextCelebration();
}
function nextCelebration() {
  const item = celebQueue.shift();
  if (!item) { celebBusy = false; return; }
  celebBusy = true;
  const [icon, title, sub] = item;
  confetti();
  navigator.vibrate?.([90, 50, 90]);
  if (S.settings.sound) playChime();
  const b = document.createElement('div');
  b.className = 'celebrate';
  b.innerHTML = `<div class="ci">${icon}</div><b>${esc(title)}</b><small>${esc(sub)}</small>`;
  document.body.appendChild(b);
  requestAnimationFrame(() => b.classList.add('show'));
  setTimeout(() => { b.classList.remove('show'); setTimeout(() => { b.remove(); nextCelebration(); }, 350); }, 2300);
}
function confetti() {
  const cv = document.createElement('canvas');
  cv.className = 'confetti';
  const dpr = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const colors = ['#22c55e', '#3b82f6', '#f59e0b', '#ec4899', '#facc15', '#a855f7', '#ffffff'];
  const parts = Array.from({ length: 160 }, () => ({
    x: W / 2 + (Math.random() - 0.5) * W * 0.3, y: H * 0.35,
    vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 15 - 5,
    w: 6 + Math.random() * 6, h: 4 + Math.random() * 5, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  const t0 = performance.now();
  (function frame(now) {
    const el = now - t0;
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += 0.38; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.globalAlpha = Math.max(0, 1 - el / 2800);
      ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)) + 1);
      ctx.restore();
    }
    if (el < 2800) requestAnimationFrame(frame); else cv.remove();
  })(t0);
}
let audioCtx;
function playChime() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => { // C-E-G-C
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.22, now + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.45);
      o.connect(g).connect(audioCtx.destination);
      o.start(now + i * 0.09); o.stop(now + i * 0.09 + 0.5);
    });
  } catch { /* geen geluid mogelijk */ }
}

// ---------- ochtendquote ----------
// Alleen uitspraken waarvan de bron bekend is krijgen een naam; de rest is zonder auteur.
const QUOTES = [
  ['Kleine stappen, elke dag. Dat is het hele geheim.'],
  ['Je hoeft niet perfect te zijn, alleen consistent.'],
  ['Discipline is doen wat moet, ook als je er geen zin in hebt.'],
  ['Motivatie laat je beginnen. Gewoonte laat je doorgaan.'],
  ['Vandaag is een goede dag om je doelen te halen.'],
  ['Je lichaam bouw je in de keuken én in de gym.'],
  ['Spieren groeien niet van wensen, maar van eiwit en geduld.'],
  ['Eén slechte maaltijd maakt je niet dik. Eén goede maaltijd maakt je niet fit. Het gaat om het gemiddelde.'],
  ['Wie elke dag een beetje beter wordt, is over een jaar onherkenbaar.'],
  ['Niet zoeken naar de perfecte dag. Maak deze dag goed genoeg.'],
  ['Progressie, geen perfectie.'],
  ['Je concurreert alleen met wie je gisteren was.'],
  ['Het moeilijkste stuk van de training is de deur uit gaan.'],
  ['Rust is ook training. Slaap, eet, herhaal.'],
  ['Elke kilo op de stang begint met een bord op tafel.'],
  ['Tellen is weten. Weten is kunnen sturen.'],
  ['Wat je meet, kun je verbeteren.'],
  ['Geen zin? Begin met vijf minuten. Meestal blijf je.'],
  ['Je toekomstige ik bedankt je voor wat je vandaag doet.'],
  ['Trots zijn mag. Vandaag weer gaan ook.'],
  ['Small daily wins add up to big results.'],
  ['Consistency beats intensity.'],
  ['Show up. Log it. Repeat.'],
  ['Discipline is choosing what you want most over what you want now.'],
  ['The best workout is the one you actually do.'],
  ['Progress is progress, no matter how small.'],
  ['Eat like you train: with purpose.'],
  ['You don\'t have to be extreme, just consistent.'],
  ['Every rep counts. So does every meal.'],
  ['Your only competition is who you were yesterday.'],
  ['Strong is built one day at a time.'],
  ['Don\'t wish for it. Work for it.'],
  ['Hit your protein, then hit the weights.'],
  ['Fall down seven times, stand up eight.', 'Japans spreekwoord'],
  ['Oefening baart kunst.', 'Spreekwoord'],
  ['Aanhouder wint.', 'Spreekwoord'],
  ['Al doende leert men.', 'Spreekwoord'],
  ['Wie niet waagt, die niet wint.', 'Spreekwoord'],
  ['Rome is ook niet in één dag gebouwd.', 'Spreekwoord'],
  ['Elk nadeel heb z\'n voordeel.', 'Johan Cruijff'],
  ['Je gaat het pas zien als je het doorhebt.', 'Johan Cruijff'],
  ['You miss 100% of the shots you don\'t take.', 'Wayne Gretzky'],
  ['I\'ve failed over and over and over again in my life. And that is why I succeed.', 'Michael Jordan'],
  ['Hard work beats talent when talent doesn\'t work hard.', 'Tim Notke'],
  ['No great thing is created suddenly.', 'Epictetus'],
  ['A journey of a thousand miles begins with a single step.', 'Laozi'],
  ['The only way of discovering the limits of the possible is to venture a little way past them into the impossible.', 'Arthur C. Clarke'],
  ['We are what we repeatedly do. Excellence, then, is not an act, but a habit.', 'Will Durant'],
  ['Mijn dieet gaat prima. Ik ben alleen nog niet begonnen.'],
  ['Kip, rijst, broccoli. Kip, rijst, broccoli. Kip… je snapt het.'],
  ['Eiwitshake: technisch gezien ook een toetje.'],
  ['Calorieën in het weekend tellen ook. Helaas.'],
  ['Spierpijn is gewoon je lichaam dat zegt: goed bezig.'],
  ['Leg day overslaan is geen strategie.'],
  ['Wie zijn kwark niet eert, is de gains niet weerd.'],
  ['Ja, ook dat ene koekje telt. Log het maar.'],
  ['Abs are made in the kitchen. Snacks too, unfortunately.'],
  ['I run because the fridge chases me.'],
  ['Protein first. Questions later.'],
  ['My favourite exercise? A cross between a lunge and a crunch. I call it lunch.'],
];
function showQuoteIfNeeded() {
  const t = today();
  if (S.lastQuote === t || $('#quote')) return;
  const recent = S.quoteHist || [];
  const pool = QUOTES.map((q, i) => i).filter(i => !recent.includes(i));
  const idx = pool[Math.floor(Math.random() * pool.length)] ?? 0;
  S.lastQuote = t; S.quoteHist = [...recent, idx].slice(-40); save();
  const [text, author] = QUOTES[idx], st = computeStreak();
  const hour = new Date().getHours();
  const greet = hour < 6 ? 'Goedenacht' : hour < 12 ? 'Goedemorgen' : hour < 18 ? 'Goedemiddag' : 'Goedenavond';
  const streakLine = st.streak ? `🔥 Dag ${st.streak + (st.todayLogged ? 0 : 1)} op rij – houd vol!` : '🔥 Log vandaag iets en start je streak!';
  const el = document.createElement('div');
  el.id = 'quote'; el.className = 'quote-screen';
  el.innerHTML = `<div class="q-inner"><p class="q-greet">${greet}</p><blockquote>“${esc(text)}”</blockquote>
    ${author ? `<p class="q-author">— ${esc(author)}</p>` : ''}<p class="q-streak">${streakLine}</p><p class="q-tap">Tik om verder te gaan</p></div>`;
  el.onclick = () => { el.classList.add('out'); setTimeout(() => { el.remove(); afterRender(); }, 300); };
  document.body.appendChild(el);
}

// ---------- start ----------
showQuoteIfNeeded();
render();
setTimeout(loadDb, 400);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => { });
// dag wisselt om middernacht terwijl de app open staat
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (tab === 'diary' && !sheetState && day !== today() && day === addDays(today(), -1)) day = today();
  showQuoteIfNeeded(); // nieuwe dag terwijl de app openstond
  render();
});
