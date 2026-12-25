'use strict';
/* NutriLog – calorie- & eiwittracker voor je telefoon.
   Alles wordt lokaal op het toestel bewaard (localStorage). Onbekende barcodes worden opgezocht in Open Food Facts. */

const VERSION = '1.7.0';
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
  diary: {}, water: {}, foods: {}, meals: {}, weightLog: [] };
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
  ({ diary: renderDiary, week: renderOverview, foods: renderFoods, settings: renderSettings })[tab]();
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
      ${isKerstTijd() ? kerstman() : ''}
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
    ${co2Line()}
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
        ${list.length ? `<ul class="list">${list.map(e => e.kind === 'meal' ? mealEntryRow(e) : `
          <li data-entry="${e.id}"><div class="grow"><b>${esc(e.name)}</b>
            <small>${esc([e.brand, amountLabel(e)].filter(Boolean).join(' · '))}</small></div>
            <span class="kc">${r0(e.n?.kcal)}<small>${r0(e.n?.p)} g eiwit</small></span></li>`).join('')}</ul>` : ''}
        <div class="mealbtns"><button class="link" data-add="${m}">+ Toevoegen</button>
          ${canCopy ? `<button class="link muted" data-copy="${m}">↺ Zelfde als gisteren</button>` : ''}
          ${list.length ? `<button class="link muted" data-savemeal="${m}">💾 Bewaar als maaltijd</button>` : ''}</div>
      </section>`;
    }).join('')}`;
}

view.addEventListener('click', e => {
  const el = e.target.closest('[data-act],[data-add],[data-copy],[data-entry],[data-water],[data-food],[data-newfood],[data-wk],[data-medit],[data-savemeal],[data-newmeal],[data-mealedit],[data-fold],[data-ov],[data-co2]');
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
  else if (d.medit) {
    const entry = (S.diary[day] || []).find(x => x.id === d.medit);
    if (entry) { sheetState = { meal: entry.meal, tab: 'quick' }; openMealAdd(entryAsMeal(entry), entry); }
  }
  else if (d.ov) { S.ovTab = d.ov; save(); render(); }
  else if (d.co2 !== undefined) { S.ovTab = 'milieu'; save(); setTab('week'); }
  else if (d.savemeal) saveMealFromDiary(d.savemeal);
  else if (d.fold) { if (foodFilter.trim()) return; S.fold = { ...(S.fold || {}), [d.fold]: !(S.fold || {})[d.fold] }; save(); render(); }
  else if (d.newmeal !== undefined) { sheetState = null; openMealEditor(null, { after: 'foods' }); }
  else if (d.mealedit) { sheetState = null; openMealEditor(S.meals[d.mealedit], { after: 'foods' }); }
  else if (d.entry) {
    const entry = (S.diary[day] || []).find(x => x.id === d.entry);
    if (!entry) return;
    if (entry.kind === 'meal') { expandedMeals.has(entry.id) ? expandedMeals.delete(entry.id) : expandedMeals.add(entry.id); return render(); }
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
    const mplus = e.target.closest('[data-mplus]');
    if (mplus) { e.stopPropagation(); return quickAddMeal(S.meals[mplus.dataset.mplus], sheetState.meal); }
    const mpick = e.target.closest('[data-mpick]');
    if (mpick) return openMealAdd(S.meals[mpick.dataset.mpick]);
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
  const meals = sortedMeals(sheetState.meal);
  body.innerHTML = (meals.length + favs.length + freq.length + recent.length)
    ? mealSection(meals) + listSection('★ Favorieten', favs) + listSection(`Vaak bij ${MEALS[sheetState.meal].toLowerCase()}`, freq) + listSection('Recent', recent)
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
    if (MIL && (tab === 'diary' || tab === 'week') && !sheetState) render(); // CO₂-koppeling van merkproducten kan nu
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
  const meals = Object.values(S.meals || {}).filter(m => words.every(w => normTxt(m.name).includes(w)));
  $('#rLocal').innerHTML = mealSection(meals) + listSection('Jouw producten', mine) + listSection('Database', db)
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
  if (!entry && sheetState?.builder?.picking) return builderAddPart(food); // product kiezen voor een maaltijd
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
    <div class="newpick"><button class="on">🥫 Nieuw product</button><button id="toMeal">🍽 Nieuwe maaltijd</button></div>
    <div class="card"><h3 style="margin-bottom:10px">Nieuw product</h3>${foodForm({ code: st.prefillCode || '', name: st.prefillName || '' })}
      <button class="primary addbig" id="saveFood">Opslaan & verder</button></div>
    <div class="card"><h3 style="margin-bottom:10px">Snel calorieën toevoegen</h3>${quickForm({})}
      <button class="ghost addbig" id="qAdd">Toevoegen</button></div>`;
  st.prefillCode = st.prefillName = null;
  $('#saveFood').onclick = () => { const f = readFoodForm(null); if (f) { storeFood(f); save(); openPortion(S.foods[f.code]); } };
  $('#qAdd').onclick = () => saveQuick(null);
  $('#toMeal').onclick = () => openMealEditor(null, { after: 'add' });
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

// ---------- overzicht (week | milieu) ----------
function renderOverview() {
  const sub = S.ovTab === 'milieu' ? 'milieu' : 'week';
  view.innerHTML = `<div class="seg ovseg">${[['week', '📊 Week'], ['milieu', '🌍 Milieu']]
    .map(([k, l]) => `<button data-ov="${k}" class="${sub === k ? 'on' : ''}">${l}</button>`).join('')}</div><div id="ov"></div>`;
  sub === 'milieu' ? renderMilieu() : renderWeek();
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
  $('#ov').innerHTML = `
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

// ---------- milieu (CO₂) ----------
// Bronnen: RIVM Database milieubelasting voedingsmiddelen 2024 (CC BY 4.0), RIVM-rapport 2024-0101, NEVO-online 2025/9.0.
// Basisproducten (NEVO) → eigen RIVM-waarde of gemiddelde van hun NEVO-groep. Merkproducten → automatisch gekoppeld via de naam.
// Eten zonder koppeling (bv. snel toegevoegd) wordt geschat met jouw eigen CO₂ per kcal van de afgelopen 7 dagen.
let MIL = null, milLoading = null;
function loadMilieu() {
  if (milLoading) return milLoading;
  milLoading = fetch('data/milieu.json?v=1').then(r => r.ok ? r.json() : null).then(j => {
    MIL = j; if (MIL && (tab === 'diary' || (tab === 'week' && S.ovTab === 'milieu')) && !sheetState) render();
  }).catch(() => { milLoading = null; });
  return milLoading;
}
const NAME_STOP = new Set(['met', 'van', 'en', 'de', 'het', 'een', 'in', 'op', 'voor', 'naturel', 'gem', 'ah', 'jumbo', 'lidl', 'aldi', 'plus', 'bio', 'biologisch', 'the', 'and', 'with']);
const nameTokens = s => normTxt(s).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !NAME_STOP.has(w) && !/^\d/.test(w));
// veelgebruikte woorden → hoe NEVO ze noemt
const NAME_ALIAS = { brood: ['tarwebrood'], boterham: ['tarwebrood'], eieren: ['kippen'], eitje: ['kippen'], eitjes: ['kippen'],
  rundergehakt: ['gehakt', 'runder'], gehakt: ['gehakt', 'hoh'], penne: ['pasta', 'witte'], spaghetti: ['pasta', 'witte'], macaroni: ['pasta', 'witte'],
  fusilli: ['pasta', 'witte'], pasta: ['pasta', 'witte'], kipdijfilet: ['kip', 'vel'], kippendijfilet: ['kip', 'vel'], kipdij: ['kip', 'vel'], kippendij: ['kip', 'vel'], havervlokken: ['vlokken', 'haver'], havermout: ['vlokken', 'haver'] };
let nevoIndex = null;
const matchCache = new Map();
function matchNevo(name) {
  if (!DB.ready) return undefined; // nog niet te bepalen
  if (matchCache.has(name)) return matchCache.get(name);
  if (!nevoIndex) {
    nevoIndex = new Map();
    for (const it of DB.list) if (it.src === 'nevo') {
      const toks = nameTokens(it.row[1]);
      it.toks = toks;
      for (const t of new Set(toks)) (nevoIndex.get(t) || nevoIndex.set(t, []).get(t)).push(it);
    }
  }
  const toks = [...new Set(nameTokens(name).flatMap(t => NAME_ALIAS[t] || [t]))];
  const wOf = t => t.length >= 5 ? 1.5 : 1;
  const totalW = toks.reduce((s, t) => s + wOf(t), 0);
  const hit = new Map(); // item → { w, nt: Set van geraakte NEVO-woorden }
  const mark = (it, w, nt) => { const h = hit.get(it) || { w: 0, nt: new Set() }; h.w += w; h.nt.add(nt); hit.set(it, h); };
  for (const t of toks) {
    const exact = new Set(nevoIndex.get(t) || []);
    for (const it of exact) mark(it, wOf(t), t);
    if (t.length < 5) continue;
    const part = new Map(); // deel van een samengesteld woord, bv. rundergehakt ↔ gehakt (max. 1 woordgewicht per item)
    for (const [k, list] of nevoIndex) {
      if (k === t || k.length < 4 || !(t.includes(k) || k.includes(t))) continue;
      for (const it of list) if (!exact.has(it)) { const p = part.get(it) || { w: 0, ks: [] }; p.w += 0.7; p.ks.push(k); part.set(it, p); }
    }
    for (const [it, p] of part) { mark(it, Math.min(1, p.w) * wOf(t), p.ks[0]); p.ks.forEach(k => hit.get(it).nt.add(k)); }
  }
  let best = null, bestS = 0;
  for (const [it, h] of hit) {
    if (h.w < totalW * 0.5) continue; // minder dan de helft van de naam geraakt → liever schatten dan fout koppelen
    const s = h.w + (h.nt.has(it.toks[0]) ? 1 : 0) - 0.35 * Math.max(0, it.toks.length - h.nt.size) + (MIL?.co2[it.row[0]] != null ? 0.3 : 0);
    if (s > bestS) { best = it; bestS = s; }
  }
  const code = best ? best.row[0] : null;
  matchCache.set(name, code);
  return code;
}
// CO₂ per kg en productgroep voor een product; null = geen koppeling, undefined = database nog niet geladen
function foodCO2(food) {
  if (!MIL || !food || food.fixed) return null;
  const code = String(food.code || '').startsWith('n_') ? food.code.slice(2) : matchNevo(food.name || '');
  if (code === undefined) return undefined;
  if (!code) return null;
  const g = MIL.nevoGroup[code], perKg = MIL.co2[code] ?? (g != null ? MIL.groupAvg[g] : null);
  return perKg == null ? null : { perKg, key: g != null ? MIL.reportKey[g] : 'overig' };
}
function dayCO2Raw(date) {
  const r = { kg: 0, kcalM: 0, kcalU: 0, by: {} };
  const add = (food, grams, kcal) => {
    const c = foodCO2(food);
    if (c) { const kg = c.perKg * grams / 1000; r.kg += kg; r.kcalM += kcal; r.by[c.key] = (r.by[c.key] || 0) + kg; }
    else r.kcalU += kcal;
  };
  for (const e of S.diary[date] || []) {
    if (e.kind === 'meal' && e.mtype === 'compose') e.parts.forEach(p => add(p.food, gramsOf(p.food, p.unit, num(p.amount) || 0) * e.mult, partNutr(p, e.mult).kcal));
    else if (e.kind === 'meal' || e.unit === 'quick') r.kcalU += e.n?.kcal || 0;
    else add(S.foods[e.key] || { code: e.key, name: e.name }, e.grams || 0, e.n?.kcal || 0);
  }
  return r;
}
function personalRate() { // kg CO₂ per kcal van gekoppeld eten, afgelopen 7 dagen
  let kg = 0, kcal = 0;
  for (let i = 0; i < 7; i++) { const r = dayCO2Raw(addDays(today(), -i)); kg += r.kg; kcal += r.kcalM; }
  return kcal >= 300 ? kg / kcal : null;
}
function dayCO2(date, rate = personalRate()) {
  const r = dayCO2Raw(date);
  r.est = rate != null ? r.kcalU * rate : 0;
  r.total = r.kg + r.est;
  r.estShare = r.kcalM + r.kcalU ? r.kcalU / (r.kcalM + r.kcalU) : 0;
  return r;
}
function profileRef() {
  const p = S.profile;
  if (!MIL || !p?.sex || !p.birthYear) return null;
  const age = new Date().getFullYear() - p.birthYear;
  let i = MIL.ages.findIndex(([a, b]) => age >= a && age <= b);
  if (i < 0) i = age < 1 ? 0 : MIL.ages.length - 1;
  const [a, b] = MIL.ages[i];
  const t = MIL.ref[p.sex];
  return { i, total: t.totaal[i], by: Object.fromEntries(Object.keys(MIL.labels).map(k => [k, t[k]?.[i] ?? 0])),
    label: `${p.sex === 'm' ? (age < 18 ? 'jongens' : 'mannen') : (age < 18 ? 'meisjes' : 'vrouwen')} ${a}–${b} jaar` };
}
const kgFmt = v => r1(v).toLocaleString('nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const kg2 = v => (Math.round((v || 0) * 100) / 100).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctTxt = (v, ref) => { const p = Math.round((v / ref - 1) * 100); return p <= 0 ? `${-p}% onder gemiddeld` : `${p}% boven gemiddeld`; };
function co2Meter(v, ref, big) {
  const max = Math.max(ref * 1.6, v * 1.08), w = Math.min(100, v / max * 100), m = ref / max * 100;
  return `<div class="meter ${big ? 'big' : ''}"><div class="mfill ${v > ref ? 'over' : ''}" style="width:${w}%"></div>
    <div class="mmark" style="left:${m}%"><span>gem. ${kg2(ref)}</span></div></div>`;
}
function co2Line() { // kleine regel in het dagboek
  if (!MIL || !(S.diary[day] || []).length) return '';
  const r = dayCO2(day), ref = profileRef();
  return `<button class="co2line" data-co2>🌍 <b>${kgFmt(r.total)} kg CO₂</b> ${day === today() ? 'vandaag' : ''}
    ${ref ? `<span class="${r.total > ref.total ? 'neg' : 'ok'}">· ${pctTxt(r.total, ref.total)}</span>` : ''}<span class="chev">›</span></button>`;
}
function renderMilieu() {
  const box = $('#ov');
  if (!MIL) { box.innerHTML = '<section class="card"><p class="muted" style="margin:0">Milieugegevens laden…</p></section>'; loadMilieu(); return; }
  if (!S.profile?.sex || !S.profile?.birthYear) {
    box.innerHTML = `<section class="card"><h3 style="margin-bottom:6px">🌍 Je voedselvoetafdruk</h3>
      <p class="muted" style="margin:0 0 12px">Om je te vergelijken met mensen zoals jij, heb ik twee dingen nodig. Dit blijft op je telefoon.</p>
      <div class="grid2"><label class="f"><span>Geslacht</span><select id="pSex"><option value="">Kies…</option><option value="m">Man</option><option value="v">Vrouw</option></select></label>
      <label class="f"><span>Geboortejaar</span><input id="pYear" inputmode="numeric" placeholder="bv. 1998"></label></div>
      <button class="primary addbig" id="pSave">Bekijk mijn voetafdruk</button></section>`;
    $('#pSave').onclick = () => {
      const sex = $('#pSex').value, y = num($('#pYear').value), cy = new Date().getFullYear();
      if (!sex) return toast('Kies je geslacht');
      if (!y || y < cy - 100 || y > cy - 1) return toast('Vul een geldig geboortejaar in');
      S.profile = { sex, birthYear: Math.round(y) }; save(); render();
    };
    return;
  }
  const ref = profileRef(), rate = personalRate();
  const td = dayCO2(today(), rate);
  const days = Array.from({ length: 7 }, (_, i) => addDays(today(), -i)).filter(d => (S.diary[d] || []).length);
  const week = days.map(d => dayCO2(d, rate));
  const wAvg = week.length ? week.reduce((s, r) => s + r.total, 0) / week.length : 0;
  const by = {};
  week.forEach(r => { for (const [k, v] of Object.entries(r.by)) by[k] = (by[k] || 0) + v / week.length; });
  const estW = week.length ? week.reduce((s, r) => s + r.est, 0) / week.length : 0;
  const keys = Object.keys(MIL.labels).filter(k => k !== 'overig').sort((a, b) => Math.max(by[b] || 0, ref.by[b]) - Math.max(by[a] || 0, ref.by[a])).slice(0, 6);
  const gmax = Math.max(...keys.map(k => Math.max(by[k] || 0, ref.by[k])), 0.01);
  const estShareW = week.length ? week.reduce((s, r) => s + r.kcalU, 0) / Math.max(1, week.reduce((s, r) => s + r.kcalM + r.kcalU, 0)) : 0;
  box.innerHTML = `
    <section class="card">
      <div class="row" style="justify-content:space-between"><h3>Vandaag</h3><small>vergeleken met ${ref.label} · <button class="link" data-tab-go="settings" style="padding:0">wijzig</button></small></div>
      ${(S.diary[today()] || []).length ? `<div class="co2big"><b>${kgFmt(td.total)}</b> kg CO₂</div>
        ${co2Meter(td.total, ref.total, true)}<p class="co2pct ${td.total > ref.total ? 'neg' : 'ok'}">${pctTxt(td.total, ref.total)}</p>`
        : '<p class="muted">Nog niets gelogd vandaag.</p>'}
    </section>
    <section class="card"><h3>Gemiddeld per dag · afgelopen 7 dagen</h3>
      ${week.length ? `<div class="co2big sm"><b>${kgFmt(wAvg)}</b> kg CO₂ <small>(${week.length} gelogde dag${week.length === 1 ? '' : 'en'})</small></div>
        ${co2Meter(wAvg, ref.total)}<p class="co2pct ${wAvg > ref.total ? 'neg' : 'ok'}">${pctTxt(wAvg, ref.total)}</p>` : '<p class="muted">Nog geen gelogde dagen.</p>'}
    </section>
    ${week.length ? `<section class="card"><h3>Grootste productgroepen</h3><p class="muted" style="margin:2px 0 10px;font-size:13px">Gemiddeld per dag, afgelopen 7 dagen</p>
      ${keys.map(k => `<div class="grp"><div class="grp-l"><span>${MIL.labels[k]}</span><small>jij ${kg2(by[k])} · gem. ${kg2(ref.by[k])} kg</small></div>
        <div class="gbar"><div class="you" style="width:${(by[k] || 0) / gmax * 100}%"></div></div>
        <div class="gbar"><div class="avg" style="width:${ref.by[k] / gmax * 100}%"></div></div></div>`).join('')}
      <p class="legend"><span class="you"></span> jij <span class="avg"></span> gemiddeld ${ref.label}</p>
      ${estW > 0.005 ? `<p class="muted" style="font-size:12px;margin:8px 0 0">Plus ${kgFmt(estW)} kg geschat voor eten zonder koppeling (${Math.round(estShareW * 100)}% van je calorieën, zoals snel toegevoegd), op basis van je eigen gemiddelde.</p>` : ''}
      ${rate == null && estShareW > 0 ? '<p class="muted" style="font-size:12px;margin:8px 0 0">Nog te weinig gekoppeld eten om de rest te schatten.</p>' : ''}
    </section>` : ''}
    <section class="card src"><small>CO₂-cijfers: RIVM Database milieubelasting voedingsmiddelen 2024 (CC BY 4.0), van productie tot en met consumptie.
      Gemiddelden: RIVM-rapport 2024-0101 (voedselconsumptie 2019–2021). Productgroepen: gebaseerd op gegevens van ${NEVO_SRC}.
      Merkproducten worden automatisch gekoppeld aan een vergelijkbaar basisproduct; de uitkomst is een schatting.
      Het RIVM vraagt de cijfers niet te gebruiken om losse producten met elkaar te vergelijken – wel productgroepen.</small></section>`;
  const go = box.querySelector('[data-tab-go]'); if (go) go.onclick = () => setTab('settings');
}

// ---------- producten ----------
let foodFilter = '';
function renderFoods() {
  const words = normTxt(foodFilter).split(/\s+/).filter(Boolean);
  const match = s => words.every(w => normTxt(s).includes(w));
  const meals = Object.values(S.meals || {}).filter(m => match(m.name))
    .sort((a, b) => (b.useCount || 0) - (a.useCount || 0) || a.name.localeCompare(b.name, 'nl'));
  const foods = Object.values(S.foods).filter(f => match(f.name + ' ' + (f.brand || '') + ' ' + f.code))
    .sort((a, b) => (b.useCount || 0) - (a.useCount || 0) || (b.lastUsed || 0) - (a.lastUsed || 0) || a.name.localeCompare(b.name, 'nl'));
  const fold = S.fold || {};
  const open = k => words.length || !fold[k]; // bij zoeken altijd open
  const head = (k, title, count, btn) => `<div class="cardhead" data-fold="${k}"><h3><span class="chev">${open(k) ? '▾' : '▸'}</span>${title}
      <small>${count}</small></h3>${btn}</div>`;
  const kc = (kcal, p, per100) => `<span class="kc">${r0(kcal)}<small>${r1(p)} g eiwit${per100 ? ' /100g' : ''}</small></span>`;
  view.innerHTML = `
    <div class="row" style="margin-bottom:12px"><input id="ff" type="search" placeholder="Zoek in maaltijden en producten" value="${esc(foodFilter)}"></div>
    <section class="card">
      ${head('meals', '🍽 Mijn maaltijden', meals.length, '<button class="ghost" data-newmeal aria-label="Nieuwe maaltijd">+ Nieuw</button>')}
      ${!open('meals') ? '' : meals.length ? `<ul class="list">${meals.map(m => { const n = mealNutr(m); return `
        <li data-mealedit="${m.id}"><span class="memoji">${m.emoji}</span><div class="grow"><b>${esc(m.name)}</b>
        <small>${mealSub(m)}${m.useCount ? ' · ' + m.useCount + '× gelogd' : ''}</small></div>${kc(n.kcal, n.p)}</li>`; }).join('')}</ul>`
        : `<p class="muted" style="margin:8px 0 0">${words.length ? 'Geen maaltijden gevonden.' : 'Nog geen maaltijden. Maak er een aan, of tik in je dagboek op “💾 Bewaar als maaltijd”.'}</p>`}
    </section>
    <section class="card">
      ${head('foods', '🥫 Jouw producten', foods.length, '<button class="ghost" data-newfood aria-label="Nieuw product">+ Nieuw</button>')}
      ${!open('foods') ? '' : foods.length ? `<ul class="list">${foods.map(f => `
        <li data-food="${esc(f.code)}">${f.img ? `<img src="${esc(f.img)}" alt="" loading="lazy">` : '<span class="memoji">🥫</span>'}
        <div class="grow"><b>${f.fav ? '★ ' : ''}${esc(f.name)}</b>
        <small>${esc([f.brand, f.useCount ? f.useCount + '× gelogd' : 'nog niet gelogd'].filter(Boolean).join(' · '))}</small></div>
        ${kc(f.per100?.kcal, f.per100?.p, true)}</li>`).join('')}</ul>`
        : `<p class="muted" style="margin:8px 0 0">${words.length ? 'Geen producten gevonden.' : 'Nog geen producten. Alles wat je scant of aanmaakt komt hier en werkt ook offline.'}</p>`}
    </section>`;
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
    <section class="card"><h3 style="margin-bottom:6px">🌍 Milieu</h3>
      <p class="muted" style="margin:0 0 10px;font-size:13px">Om je voetafdruk te vergelijken met mensen van jouw geslacht en leeftijd.</p>
      <div class="grid2"><label class="f"><span>Geslacht</span><select id="sSex"><option value="">–</option>
        <option value="m" ${S.profile?.sex === 'm' ? 'selected' : ''}>Man</option><option value="v" ${S.profile?.sex === 'v' ? 'selected' : ''}>Vrouw</option></select></label>
      <label class="f"><span>Geboortejaar</span><input id="sYear" inputmode="numeric" value="${S.profile?.birthYear || ''}"></label></div></section>
    <section class="card"><h3 style="margin-bottom:6px">Feestjes</h3>
      <label class="row" style="justify-content:space-between"><span>Geluid bij confetti</span>
        <input type="checkbox" id="sSound" ${s.sound ? 'checked' : ''} style="width:auto;flex:0 0 auto;transform:scale(1.4)"></label>
      <button class="link" id="testCel">🎉 Test een feestje</button></section>
    <section class="card"><h3 style="margin-bottom:6px">Productdatabase</h3>
      <p class="muted" style="margin:0" id="dbInfo"></p></section>
    <section class="card" id="wBox"></section>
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
  const saveProfile = () => {
    const sex = $('#sSex').value, y = Math.round(num($('#sYear').value) || 0), cy = new Date().getFullYear();
    if (!sex || y < cy - 100 || y > cy - 1) return; // pas opslaan als beide geldig zijn
    S.profile = { sex, birthYear: y }; save(); toast('Milieugegevens opgeslagen');
  };
  $('#sSex').onchange = saveProfile; $('#sYear').onchange = saveProfile;
  drawWeight();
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

// ---------- gewichtslogboek ----------
// S.weightLog: [{ id, ts (ms), kg }] – los van het gewicht in de doelen (dat blijft handmatig).
const WRANGE = { '1d': 1, '7d': 7, '4w': 28, '1j': 365 };
const wUI = { range: '4w', offset: 0 };
const wFmt = n => n.toLocaleString('nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function weightWindow() {
  const len = WRANGE[wUI.range], end = addDays(today(), wUI.offset * len), start = addDays(end, -(len - 1));
  return { len, start, end, t0: parseYmd(start).getTime(), t1: parseYmd(addDays(end, 1)).getTime() };
}
function weightChart(pts, w) {
  const W = 340, H = 190, L = 30, R = 10, T = 12, B = 34;
  if (!pts.length) return `<p class="muted" style="text-align:center;margin:28px 0">Geen metingen in deze periode</p>`;
  let lo = Math.min(...pts.map(p => p.kg)), hi = Math.max(...pts.map(p => p.kg));
  const step = [0.5, 1, 2, 5, 10, 20].find(x => (hi - lo + 1) / x <= 4) || 20;
  lo = Math.floor((lo - 0.3) / step) * step; hi = Math.ceil((hi + 0.3) / step) * step;
  const x = t => L + (t - w.t0) / (w.t1 - w.t0) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const ticks = []; for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(v);
  const fd = d => parseYmd(d).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }).replace('.', '');
  const lbl = wUI.range === '1d' ? [fd(w.start), ''] : [fd(w.start), fd(w.end)];
  const line = pts.map(p => `${x(p.ts).toFixed(1)},${y(p.kg).toFixed(1)}`).join(' ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">
    ${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${r1(v)}</text>`).join('')}
    ${pts.length > 1 ? `<polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
    ${pts.map(p => `<circle cx="${x(p.ts).toFixed(1)}" cy="${y(p.kg).toFixed(1)}" r="4" fill="var(--accent)"><title>${wFmt(p.kg)} kg</title></circle>`).join('')}
    <text x="${L}" y="${H - 10}">${lbl[0]}</text><text x="${W - R}" y="${H - 10}" text-anchor="end">${lbl[1]}</text></svg>`;
}
function drawWeight() {
  const box = $('#wBox'); if (!box) return;
  const log = [...(S.weightLog || [])].sort((a, b) => a.ts - b.ts);
  const w = weightWindow(), pts = log.filter(m => m.ts >= w.t0 && m.ts < w.t1);
  const title = wUI.range === '1d' ? parseYmd(w.start).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' })
    : `${parseYmd(w.start).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })} – ${parseYmd(w.end).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })}`;
  const prev = new Map(); log.forEach((m, i) => prev.set(m.id, i ? log[i - 1].kg : null));
  const rows = [...pts].reverse().map(m => {
    const d = new Date(m.ts), pk = prev.get(m.id), diff = pk == null ? null : r1(m.kg - pk);
    return `<li data-wid="${m.id}"><div style="flex:1"><b style="text-transform:capitalize">${d.toLocaleDateString('nl-NL', { weekday: 'long' })}</b>
      <small style="display:block">${d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' })} · ${d.toTimeString().slice(0, 5)}</small></div>
      <div style="text-align:right"><b>${wFmt(m.kg)} kg</b>${diff == null ? '' : `<small style="display:block">${diff === 0 ? 'gelijk' : wFmt(Math.abs(diff)) + ' kg ' + (diff > 0 ? '↑' : '↓')}</small>`}</div></li>`;
  }).join('');
  const latest = log[log.length - 1];
  box.innerHTML = `<h3 style="margin-bottom:10px">Gewicht</h3>
    <div class="row"><label class="f" style="margin:0"><span>Gewicht (kg)</span><input id="wKg" inputmode="decimal" placeholder="${latest ? wFmt(latest.kg) : '75,0'}"></label>
      <label class="f" style="margin:0"><span>Datum</span><input id="wDate" type="date" value="${today()}" max="${today()}"></label>
      <button class="primary" id="wAdd" style="flex:0 0 auto;align-self:flex-end">Toevoegen</button></div>
    <div class="wseg">${Object.keys(WRANGE).map(r => `<button data-wr="${r}" class="${r === wUI.range ? 'on' : ''}">${r}</button>`).join('')}</div>
    <div class="row" style="justify-content:space-between;margin:6px 0">
      <button class="round wnav" id="wPrev" aria-label="Vorige periode">‹</button><b style="flex:1;text-align:center">${title}</b>
      <button class="round wnav" id="wNext" aria-label="Volgende periode" ${wUI.offset >= 0 ? 'disabled' : ''}>›</button></div>
    ${weightChart(pts, w)}
    ${rows ? `<ul class="list wlist">${rows}</ul><p class="muted" style="font-size:12px;margin:6px 0 0">Tik op een meting om hem te verwijderen.</p>` : ''}`;
  box.querySelectorAll('[data-wr]').forEach(b => b.onclick = () => { wUI.range = b.dataset.wr; wUI.offset = 0; drawWeight(); });
  $('#wPrev').onclick = () => { wUI.offset--; drawWeight(); };
  $('#wNext').onclick = () => { if (wUI.offset < 0) { wUI.offset++; drawWeight(); } };
  $('#wAdd').onclick = () => {
    const kg = num($('#wKg').value), date = $('#wDate').value;
    if (!kg || kg < 20 || kg > 400) return toast('Vul een geldig gewicht in (kg)');
    if (!date || date > today()) return toast('Kies een datum t/m vandaag');
    const now = new Date(), d = parseYmd(date);
    d.setHours(now.getHours(), now.getMinutes(), 0, 0);
    (S.weightLog ||= []).push({ id: uid(), ts: d.getTime(), kg: r1(kg) });
    save(); wUI.offset = 0; drawWeight(); toast(`${wFmt(r1(kg))} kg opgeslagen`);
  };
  box.querySelectorAll('[data-wid]').forEach(li => li.onclick = () => {
    const m = S.weightLog.find(x => x.id === li.dataset.wid); if (!m) return;
    if (!confirm(`Meting van ${wFmt(m.kg)} kg verwijderen?`)) return;
    S.weightLog = S.weightLog.filter(x => x.id !== m.id); save(); drawWeight();
  });
}

// ---------- vaste maaltijden ----------
// Maaltijd: { id, name, emoji, kind: 'compose' | 'totals', parts: [{ food, unit, amount }], n (bij 'totals': waarden voor 1×) }
// Dagboekregel: { kind: 'meal', mealId, emoji, name, mtype, base, mult, parts, n } – een kopie, dus later wijzigen raakt oude dagen niet.
const MEAL_EMOJI = ['🥪', '🍳', '🥣', '🥤', '🍝', '🍚', '🥗', '🍕', '🌯', '🍔', '🍗', '🥩', '🐟', '🍜', '🥞', '🍌', '🍫', '🥛', '☕', '🍽'];
const expandedMeals = new Set();
const partFood = f => ({ code: f.code, name: f.name, brand: f.brand || '', per100: { ...emptyN(), ...f.per100 }, servingG: f.servingG || null,
  ...(f.unitLabel ? { unitLabel: f.unitLabel } : {}), ...(f.fixed ? { fixed: 1 } : {}) });
const partNutr = (p, mult = 1) => nutrFor(p.food, gramsOf(p.food, p.unit, num(p.amount) || 0) * mult);
function sumN(list) { const t = emptyN(); for (const n of list) for (const k in t) t[k] = r1(t[k] + (n[k] || 0)); return t; }
function mealNutr(m, mult = 1, parts = m.parts) {
  if (m.kind === 'totals') { const n = emptyN(); for (const k in n) n[k] = r1((m.n?.[k] || 0) * mult); return n; }
  return sumN((parts || []).filter(p => !p.off).map(p => partNutr(p, mult)));
}
const partLabel = p => p.food.fixed ? `${r1(p.amount)}×`
  : p.unit === 'serving' ? `${r1(p.amount)}× portie (${r0(p.amount * p.food.servingG)} ${p.food.unitLabel || 'g'})` : `${r1(p.amount)} ${p.food.unitLabel || 'g'}`;
const mealSub = m => m.kind === 'totals' ? 'vaste waarden' : `${m.parts.length} onderde${m.parts.length === 1 ? 'el' : 'len'}`;
const entryAsMeal = e => ({ id: e.mealId, name: e.name, emoji: e.emoji, kind: e.mtype, n: e.base, parts: e.parts || [] });

function sortedMeals(slot) {
  const cnt = {};
  for (const [d, list] of Object.entries(S.diary)) if (d >= addDays(today(), -60))
    for (const e of list) if (e.kind === 'meal' && e.meal === slot) cnt[e.mealId] = (cnt[e.mealId] || 0) + 1;
  return Object.values(S.meals || {}).sort((a, b) => (cnt[b.id] || 0) - (cnt[a.id] || 0) || (b.useCount || 0) - (a.useCount || 0) || a.name.localeCompare(b.name, 'nl'));
}
function mealSection(meals) {
  if (!meals.length) return '';
  return `<p class="sec-title">🍽 Mijn maaltijden</p><ul class="list">${meals.map(m => { const n = mealNutr(m); return `
    <li data-mpick="${m.id}"><span class="memoji">${m.emoji}</span><div class="grow"><b>${esc(m.name)}</b><small>${mealSub(m)}</small></div>
    <span class="kc">${r0(n.kcal)}<small>${r0(n.p)} g eiwit</small></span>
    <button class="plus" data-mplus="${m.id}" aria-label="Direct toevoegen">+</button></li>`; }).join('')}</ul>`;
}
function mealEntryRow(e) {
  const open = expandedMeals.has(e.id);
  const sub = `${r1(e.mult)}×` + (e.mtype === 'compose' ? ` · ${e.parts.length} onderde${e.parts.length === 1 ? 'el' : 'len'}` : '');
  return `<li data-entry="${e.id}" class="mealrow"><span class="memoji">${e.emoji || '🍽'}</span><div class="grow"><b>${esc(e.name)}</b>
      <small>${sub} ${open ? '▾' : '▸'}</small></div><span class="kc">${r0(e.n?.kcal)}<small>${r0(e.n?.p)} g eiwit</small></span></li>
    ${open ? `<li class="subparts"><div>${e.mtype === 'compose' ? e.parts.map(p => { const n = partNutr(p, e.mult); return `
      <div class="sp"><span>${esc(p.food.name)} <small>${partLabel({ ...p, amount: (num(p.amount) || 0) * e.mult })}</small></span><small>${r0(n.kcal)} kcal · ${r0(n.p)} g</small></div>`; }).join('')
      : `<div class="sp"><span>Vaste waarden × ${r1(e.mult)}</span><small>${r0(e.n.c)} g koolh · ${r0(e.n.f)} g vet</small></div>`}
      <button class="link" data-medit="${e.id}">✎ Aanpassen</button></div></li>` : ''}`;
}
function mealEntryData(m, mult, parts) {
  const ps = m.kind === 'compose' ? parts.filter(p => !p.off).map(p => ({ food: p.food, unit: p.unit, amount: num(p.amount) || 0 })) : [];
  return { kind: 'meal', mealId: m.id, emoji: m.emoji, name: m.name, brand: '', mtype: m.kind, base: m.kind === 'totals' ? m.n : null,
    mult, parts: ps, n: m.kind === 'totals' ? mealNutr(m, mult) : mealNutr({ kind: 'compose', parts: ps }, mult) };
}
function addMealEntry(m, { meal, mult = 1, parts = m.parts }) {
  const e = { id: uid(), meal, ...mealEntryData(m, mult, parts) };
  (S.diary[day] ||= []).push(e);
  const sm = S.meals[m.id]; if (sm) { sm.useCount = (sm.useCount || 0) + 1; sm.lastUsed = Date.now(); }
  save();
  return e;
}
function quickAddMeal(m, meal) {
  if (!m) return;
  const e = addMealEntry(m, { meal });
  closeAll(); if (tab !== 'diary') setTab('diary'); else render();
  toast(`✓ ${m.emoji} ${m.name} · ${r0(e.n.kcal)} kcal · ${r0(e.n.p)} g eiwit`, { label: 'Ongedaan', fn: () => { removeEntry(e.id); render(); } });
}

// Toevoegen/aanpassen: hoeveelheid (×) en per onderdeel, alleen voor deze keer
function openMealAdd(m, entry = null) {
  if (!m) return;
  const st = sheetState || (sheetState = { meal: entry?.meal || guessMeal(), tab: 'quick' });
  const parts = structuredClone(m.parts || []);
  let mult = entry ? entry.mult : 1;
  const saved = S.meals[m.id];
  openSheet(`
    <div class="sheet-head">${entry ? '<button class="icon" data-close aria-label="Sluiten">✕</button>' : '<button class="icon" id="back" aria-label="Terug">←</button>'}
      <h2>${m.emoji} ${esc(m.name)}</h2></div>
    <div class="sheet-body"><div class="card">
      <div class="live" id="mlive"></div>
      <label class="f"><span>Hoeveelheid (× de maaltijd)</span><input id="mMult" type="number" inputmode="decimal" step="any" min="0" value="${mult}"></label>
      <div class="chips" id="mChips">${[0.5, 1, 1.5, 2, 3].map(v => `<button data-v="${v}">${v}×</button>`).join('')}</div>
      ${m.kind === 'compose' ? `<p class="sec-title" style="margin:4px 0 0">Onderdelen <small>(aanpassen geldt alleen voor deze keer)</small></p>
        <ul class="list parts" id="mParts">${parts.map((p, i) => partEditRow(p, i)).join('')}</ul>` : ''}
      <label class="f" style="margin-top:12px"><span>Maaltijd</span>${mealSelect('mMeal', entry?.meal || st.meal)}</label>
      <button class="primary addbig" id="mOk">${entry ? 'Opslaan' : 'Toevoegen'}</button>
      ${entry ? '<div class="actions"><button class="danger" id="mDel">Verwijderen</button></div>' : ''}
    </div>
    ${saved ? `<div class="row" style="justify-content:flex-start;gap:18px"><button class="link" id="mEdit" style="flex:0 0 auto">✎ Vaste maaltijd bewerken</button>
      <button class="link" id="mShare" style="flex:0 0 auto">↗ Delen</button></div>` : ''}</div>`);
  const upd = () => {
    mult = num($('#mMult').value) || 0;
    const n = mealNutr(m, mult, parts);
    $('#mlive').innerHTML = `<div class="kcal"><b>${r0(n.kcal)}</b><small>kcal</small></div><div class="p"><b>${r1(n.p)}</b><small>eiwit g</small></div>
      <div><b>${r1(n.c)}</b><small>koolh. g</small></div><div><b>${r1(n.f)}</b><small>vet g</small></div>`;
    parts.forEach((p, i) => { const el = $(`#pk${i}`); if (el) el.textContent = p.off ? 'weggelaten' : `${r0(partNutr(p, mult).kcal)} kcal`; });
  };
  bindPartRows($('#mParts'), parts, upd, () => { $('#mParts').innerHTML = parts.map((p, i) => partEditRow(p, i)).join(''); upd(); });
  $('#mMult').oninput = upd;
  $('#mChips').onclick = e => { const b = e.target.closest('[data-v]'); if (b) { $('#mMult').value = b.dataset.v; upd(); } };
  upd();
  const back = $('#back'); if (back) back.onclick = () => renderAdd();
  const ed = $('#mEdit'); if (ed) ed.onclick = () => openMealEditor(S.meals[m.id], { after: entry ? 'close' : 'mealAdd' });
  const sh = $('#mShare'); if (sh) sh.onclick = () => shareMeal(S.meals[m.id]);
  if (entry) $('#mDel').onclick = () => {
    const copy = structuredClone(entry), d = day;
    removeEntry(entry.id); closeAll(); render();
    toast('Verwijderd', { label: 'Ongedaan', fn: () => { (S.diary[d] ||= []).push(copy); save(); render(); } });
  };
  $('#mOk').onclick = () => {
    if (!(mult > 0)) return toast('Vul een hoeveelheid in');
    if (m.kind === 'compose' && !parts.some(p => !p.off)) return toast('Laat minstens één onderdeel staan');
    const meal = $('#mMeal').value;
    if (entry) {
      Object.assign(entry, mealEntryData(m, mult, parts), { meal });
      save(); closeAll(); render(); toast('Opgeslagen');
    } else {
      const e = addMealEntry(m, { meal, mult, parts });
      closeAll(); if (tab !== 'diary') setTab('diary'); else render();
      toast(`✓ ${m.emoji} ${m.name} · ${r0(e.n.kcal)} kcal · ${r0(e.n.p)} g eiwit`, { label: 'Ongedaan', fn: () => { removeEntry(e.id); render(); } });
    }
  };
}
function partEditRow(p, i) {
  const unit = p.food.fixed ? '×' : p.unit === 'serving' ? `× portie` : (p.food.unitLabel || 'g');
  return `<li class="part ${p.off ? 'off' : ''}"><div class="grow"><b>${esc(p.food.name)}</b><small id="pk${i}"></small></div>
    <input class="pamt" data-i="${i}" type="number" inputmode="decimal" step="any" min="0" value="${r1(p.amount)}" ${p.off ? 'disabled' : ''}>
    <span class="punit">${unit}</span><button class="icon pdel" data-i="${i}" aria-label="${p.off ? 'Terugzetten' : 'Weglaten'}">${p.off ? '↺' : '✕'}</button></li>`;
}
function bindPartRows(ul, parts, onChange, onToggle, removeForGood = false) {
  if (!ul) return;
  ul.oninput = e => { const inp = e.target.closest('.pamt'); if (inp) { parts[inp.dataset.i].amount = num(inp.value) || 0; onChange(); } };
  ul.onclick = e => {
    const b = e.target.closest('.pdel'); if (!b) return;
    if (removeForGood) parts.splice(Number(b.dataset.i), 1); else parts[b.dataset.i].off = !parts[b.dataset.i].off;
    onToggle();
  };
}

// Maaltijd aanmaken/bewerken
function openMealEditor(meal, { after = 'add', parts = null } = {}) {
  if (!sheetState) sheetState = { meal: guessMeal(), tab: 'quick' };
  sheetState.builder = meal ? { ...structuredClone(meal), isNew: false, after }
    : { id: 'm_' + uid(), name: parts ? `Mijn ${MEALS[sheetState.meal].toLowerCase()}` : '', emoji: MEAL_EMOJI[0], kind: 'compose',
        parts: parts || [], n: { ...emptyN() }, isNew: true, after };
  renderBuilder();
}
function renderBuilder() {
  const b = sheetState.builder;
  b.picking = false;
  const inp = (id, label, val) => `<label class="f"><span>${label}</span><input id="${id}" inputmode="decimal" value="${val ?? ''}"></label>`;
  openSheet(`
    <div class="sheet-head"><button class="icon" id="bBack" aria-label="Terug">${b.after === 'add' ? '←' : '✕'}</button>
      <h2>${b.isNew ? 'Nieuwe maaltijd' : 'Maaltijd bewerken'}</h2></div>
    <div class="sheet-body"><div class="card">
      <label class="f"><span>Naam</span><input id="bName" value="${esc(b.name)}" placeholder="bv. Boterham met kaas"></label>
      <div class="emojis" id="bEmoji">${MEAL_EMOJI.map(x => `<button data-e="${x}" class="${x === b.emoji ? 'on' : ''}">${x}</button>`).join('')}</div>
      <div class="newpick" id="bKind"><button data-k="compose" class="${b.kind === 'compose' ? 'on' : ''}">🧩 Samenstellen</button>
        <button data-k="totals" class="${b.kind === 'totals' ? 'on' : ''}">✍️ Totalen invullen</button></div>
      ${b.kind === 'compose' ? `
        <ul class="list parts" id="bParts">${b.parts.map((p, i) => partEditRow(p, i)).join('')}</ul>
        ${b.parts.length ? '' : '<p class="muted">Nog geen onderdelen. Voeg producten toe met hun normale hoeveelheid.</p>'}
        <button class="ghost addbig" id="bAdd" style="margin-top:8px">+ Product toevoegen</button>
        <div class="live" id="blive" style="margin-top:12px"></div>`
      : `<p class="muted" style="margin:0 0 8px">Waarden voor de hele maaltijd (1×):</p>
        <div class="grid2">${inp('tK', 'kcal *', b.n.kcal || '')}${inp('tP', 'Eiwit g', b.n.p || '')}${inp('tC', 'Koolh. g', b.n.c || '')}${inp('tF', 'Vet g', b.n.f || '')}</div>`}
      <button class="primary addbig" id="bSave">Opslaan</button>
      ${b.isNew ? '' : '<div class="actions"><button class="danger" id="bDel">Verwijderen</button><button class="ghost" id="bShare">↗ Delen</button></div>'}
    </div></div>`);
  const readInputs = () => {
    b.name = $('#bName').value;
    if (b.kind === 'totals') b.n = { ...emptyN(), kcal: num($('#tK').value), p: num($('#tP').value) || 0, c: num($('#tC').value) || 0, f: num($('#tF').value) || 0 };
  };
  const upd = () => {
    const el = $('#blive'); if (!el) return;
    const n = mealNutr({ kind: 'compose', parts: b.parts });
    el.innerHTML = `<div class="kcal"><b>${r0(n.kcal)}</b><small>kcal</small></div><div class="p"><b>${r1(n.p)}</b><small>eiwit g</small></div>
      <div><b>${r1(n.c)}</b><small>koolh. g</small></div><div><b>${r1(n.f)}</b><small>vet g</small></div>`;
    b.parts.forEach((p, i) => { const s = $(`#pk${i}`); if (s) s.textContent = `${r0(partNutr(p).kcal)} kcal · ${r1(partNutr(p).p)} g eiwit`; });
  };
  bindPartRows($('#bParts'), b.parts, upd, () => { readInputs(); renderBuilder(); }, true);
  upd();
  $('#bName').oninput = () => { b.name = $('#bName').value; };
  $('#bEmoji').onclick = e => { const x = e.target.closest('[data-e]'); if (!x) return; b.emoji = x.dataset.e; $('#bEmoji').querySelectorAll('button').forEach(q => q.classList.toggle('on', q === x)); };
  $('#bKind').onclick = e => { const x = e.target.closest('[data-k]'); if (!x || x.dataset.k === b.kind) return; readInputs(); b.kind = x.dataset.k; renderBuilder(); };
  const add = $('#bAdd'); if (add) add.onclick = () => { readInputs(); renderPicker(); };
  $('#bBack').onclick = () => builderDone(false);
  $('#bSave').onclick = () => {
    readInputs();
    const name = b.name.trim();
    if (!name) return toast('Geef de maaltijd een naam');
    if (b.kind === 'compose' && !b.parts.length) return toast('Voeg minstens één product toe');
    if (b.kind === 'totals' && b.n.kcal == null) return toast('Vul de calorieën in');
    const old = S.meals[b.id] || {};
    S.meals[b.id] = { id: b.id, name, emoji: b.emoji, kind: b.kind,
      parts: b.kind === 'compose' ? b.parts.map(p => ({ food: p.food, unit: p.unit, amount: num(p.amount) || 0 })) : [],
      n: b.kind === 'totals' ? b.n : null, useCount: old.useCount || 0, lastUsed: old.lastUsed || 0, created: old.created || Date.now() };
    save(); toast(`${b.emoji} ${name} opgeslagen`);
    builderDone(true);
  };
  const del = $('#bDel');
  if (del) del.onclick = () => {
    if (!confirm(`"${b.name}" verwijderen uit je maaltijden? (Je dagboek blijft intact.)`)) return;
    delete S.meals[b.id]; save(); toast('Maaltijd verwijderd');
    sheetState.builder.after = sheetState.builder.after === 'mealAdd' ? 'add' : sheetState.builder.after;
    builderDone(false);
  };
  const sh = $('#bShare'); if (sh) sh.onclick = () => shareMeal(S.meals[b.id]);
}
function builderDone(saved) {
  const b = sheetState.builder; sheetState.builder = null;
  if (b.after === 'add') { sheetState.tab = 'quick'; renderAdd(); }
  else if (b.after === 'mealAdd' && S.meals[b.id]) openMealAdd(S.meals[b.id]);
  else { closeAll(); render(); if (saved && b.after === 'diary') toast('Opgeslagen – staat nu bovenaan bij ⚡ Snel'); }
}
// product kiezen voor de maaltijd (zoeken of scannen); openPortion stuurt de keuze naar builderAddPart
function renderPicker() {
  const b = sheetState.builder; b.picking = true;
  openSheet(`<div class="sheet-head"><button class="icon" id="pBack" aria-label="Terug">←</button><h2>Product toevoegen</h2>
      <button class="icon" id="pScan" aria-label="Scannen">📷</button></div>
    <div class="sheet-body"><input id="pq" type="search" placeholder="Zoek product of merk…" autocomplete="off"><div id="pRes"></div></div>`);
  sheetState.builder.picking = true;
  const res = $('#pRes');
  bindPick(res);
  const show = q => {
    const words = normTxt(q).split(/\s+/).filter(Boolean);
    const mine = Object.values(S.foods).filter(f => !words.length || words.every(w => normTxt(f.name + ' ' + (f.brand || '')).includes(w)))
      .sort((a, b2) => (b2.useCount || 0) - (a.useCount || 0)).slice(0, words.length ? 30 : 20);
    const seen = new Set(mine.map(f => f.code));
    const db = words.length ? searchDb(q).filter(f => !seen.has(f.code)) : [];
    res.innerHTML = (listSection(words.length ? 'Jouw producten' : 'Vaak gebruikt', mine.map(f => ({ ...f })), '') + listSection('Database', db))
      .replace(/<button class="plus"[^>]*>\+<\/button>/g, '') || '<p class="muted">Niets gevonden. Scan de barcode met 📷.</p>';
  };
  let t; $('#pq').oninput = e => { clearTimeout(t); t = setTimeout(() => show(e.target.value), 120); };
  show('');
  $('#pBack').onclick = () => renderBuilder();
  $('#pScan').onclick = openScanner;
  setTimeout(() => $('#pq')?.focus(), 50);
}
function builderAddPart(food) {
  const b = sheetState.builder;
  const f = S.foods[food.code] || food;
  b.parts.push({ food: partFood(f), ...defaultPortion(f) });
  toast(`+ ${f.name}`);
  renderBuilder();
}
// "Bewaar als maaltijd" vanuit het dagboek
function saveMealFromDiary(slot) {
  const list = (S.diary[day] || []).filter(e => e.meal === slot);
  const parts = [];
  for (const e of list) {
    if (e.kind === 'meal' && e.mtype === 'compose') e.parts.forEach(p => parts.push({ food: p.food, unit: p.unit, amount: r1((num(p.amount) || 0) * e.mult) }));
    else if (e.kind === 'meal') parts.push({ food: { code: 'q_' + uid(), name: e.name, brand: '', per100: { ...emptyN(), ...e.base }, servingG: 100, fixed: 1 }, unit: 'serving', amount: e.mult });
    else if (e.unit === 'quick') parts.push({ food: { code: 'q_' + uid(), name: e.name, brand: '', per100: { ...emptyN(), ...e.n }, servingG: 100, fixed: 1 }, unit: 'serving', amount: 1 });
    else {
      const f = S.foods[e.key] ? partFood(S.foods[e.key]) : { code: e.key, name: e.name, brand: e.brand, per100: nutrFor({ per100: e.n }, 10000 / e.grams), servingG: null };
      parts.push(e.unit === 'serving' && f.servingG ? { food: f, unit: 'serving', amount: e.amount } : { food: f, unit: 'g', amount: r1(e.grams) });
    }
  }
  sheetState = { meal: slot, tab: 'quick' };
  openMealEditor(null, { after: 'diary', parts });
}

// Delen via link (de gegevens zitten in de link zelf, achter het #-teken – gaan niet naar een server)
function mealShareUrl(m) {
  const data = { v: 1, name: m.name, emoji: m.emoji, kind: m.kind, n: m.kind === 'totals' ? m.n : undefined,
    parts: m.kind === 'compose' ? m.parts.map(p => ({ f: [p.food.name, p.food.brand || '', p.food.per100.kcal, p.food.per100.p, p.food.per100.c, p.food.per100.f,
      p.food.per100.fib || 0, p.food.per100.sug || 0, p.food.servingG || 0, p.food.fixed ? 1 : 0, p.food.code || ''], u: p.unit === 'serving' ? 1 : 0, a: p.amount })) : undefined };
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(data)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return location.origin + location.pathname + '#m=' + b64;
}
async function shareMeal(m) {
  if (!m) return;
  const url = mealShareUrl(m), text = `${m.emoji} ${m.name} – voeg deze maaltijd toe aan je NutriLog:`;
  try { if (navigator.share) { await navigator.share({ title: 'NutriLog-maaltijd', text, url }); return; } }
  catch (e) { if (e?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Link gekopieerd – plak hem in WhatsApp'); }
  catch { prompt('Kopieer deze link:', url); }
}
function checkImport() {
  const mt = location.hash.match(/^#m=([\w-]+)/);
  if (!mt) return;
  history.replaceState(null, '', location.pathname);
  let m;
  try {
    const d = JSON.parse(decodeURIComponent(escape(atob(mt[1].replace(/-/g, '+').replace(/_/g, '/')))));
    const s = v => String(v ?? '').slice(0, 90), n = v => Math.max(0, Math.min(5000, num(v) || 0));
    m = { id: 'm_' + uid(), name: s(d.name) || 'Gedeelde maaltijd', emoji: MEAL_EMOJI.includes(d.emoji) ? d.emoji : '🍽', kind: d.kind === 'totals' ? 'totals' : 'compose',
      parts: [], n: null, useCount: 0, lastUsed: 0, created: Date.now() };
    if (m.kind === 'totals') m.n = { ...emptyN(), kcal: n(d.n?.kcal), p: n(d.n?.p), c: n(d.n?.c), f: n(d.n?.f) };
    else m.parts = (d.parts || []).slice(0, 40).map(p => {
      const f = p.f || [];
      return { food: { code: s(f[10]) || 'i_' + uid(), name: s(f[0]), brand: s(f[1]), per100: { ...emptyN(), kcal: n(f[2]), p: n(f[3]), c: n(f[4]), f: n(f[5]), fib: n(f[6]), sug: n(f[7]) },
        servingG: n(f[8]) || null, ...(f[9] ? { fixed: 1 } : {}) }, unit: p.u ? 'serving' : 'g', amount: n(p.a) };
    }).filter(p => p.food.name);
    if (m.kind === 'compose' && !m.parts.length) throw 0;
  } catch { return toast('Deze maaltijdlink is ongeldig'); }
  const tot = mealNutr(m);
  sheetState = { meal: guessMeal(), tab: 'quick' };
  openSheet(`<div class="sheet-head"><button class="icon" data-close aria-label="Sluiten">✕</button><h2>Maaltijd ontvangen</h2></div>
    <div class="sheet-body"><div class="card">
      <div class="prod"><span style="font-size:44px">${m.emoji}</span><div><h3>${esc(m.name)}</h3><small>${mealSub(m)}</small></div></div>
      <div class="live"><div class="kcal"><b>${r0(tot.kcal)}</b><small>kcal</small></div><div class="p"><b>${r1(tot.p)}</b><small>eiwit g</small></div>
        <div><b>${r1(tot.c)}</b><small>koolh. g</small></div><div><b>${r1(tot.f)}</b><small>vet g</small></div></div>
      ${m.parts.length ? `<ul class="list">${m.parts.map(p => `<li><div class="grow"><b>${esc(p.food.name)}</b><small>${partLabel(p)}</small></div></li>`).join('')}</ul>` : ''}
      <button class="primary addbig" id="impOk" style="margin-top:12px">Opslaan in mijn maaltijden</button></div></div>`);
  $('#impOk').onclick = () => { S.meals[m.id] = m; save(); closeAll(); render(); toast(`${m.emoji} ${m.name} toegevoegd – staat bij ⚡ Snel`); };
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
  updateKerstlampjes();
  if ($('#quote') || $('#news')) return; // eerst de ochtendquote / het nieuws wegtikken
  if (showNewsIfNeeded()) return;
  if (nieuwjaarIfNeeded()) return;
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
// ---------- feestdagen: kerstverlichting & nieuwjaarsvuurwerk ----------
// Testen kan met ?feest=kerst of ?feest=nieuwjaar in de adresbalk.
const feestTest = new URLSearchParams(location.search).get('feest');
// lampjes en kerstman: 16 t/m 26 december
function isKerstTijd(d = new Date()) { return feestTest === 'kerst' || (d.getMonth() === 11 && d.getDate() >= 16 && d.getDate() <= 26); }
// 1 of 2 januari: wie de app op 1 januari niet opent, ziet het vuurwerk alsnog op de 2e (maar nooit twee keer, zie S.nyDone)
function isNieuwjaar(d = new Date()) { return feestTest === 'nieuwjaar' || (d.getMonth() === 0 && d.getDate() <= 2); }
function updateKerstlampjes() {
  const hdr = $('.top'), have = $('#xmas');
  if (!isKerstTijd()) { have?.remove(); return; }
  if (have || !hdr) return;
  const el = document.createElement('div');
  el.id = 'xmas'; el.className = 'xmas'; el.setAttribute('aria-hidden', 'true');
  const colors = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#f97316', '#e879f9'];
  el.innerHTML = Array.from({ length: 70 }, (_, i) =>
    `<span style="--c:${colors[i % colors.length]};--d:${(Math.random() * 2).toFixed(2)}s;--s:${(1.2 + Math.random() * 1.4).toFixed(2)}s"><i></i></span>`).join('');
  hdr.appendChild(el);
}
// kerstman die op de rand van de calorie-kaart zit (rand = y 50 in de tekening)
function kerstman() {
  const been = (x, cls) => `<g class="been ${cls}"><rect x="${x}" y="47" width="8" height="15" rx="2" fill="#dc2626"/>
    <rect x="${x - .5}" y="59" width="9" height="4" rx="2" fill="#fff"/><ellipse cx="${x + 5}" cy="66" rx="6.5" ry="4" fill="#1f2937"/></g>`;
  return `<svg class="kerstman" viewBox="0 0 60 72" aria-hidden="true">
    ${been(21, 'l')}${been(31, 'r')}
    <rect x="16" y="28" width="28" height="23" rx="9" fill="#dc2626"/>
    <rect x="22" y="28" width="16" height="23" fill="#fff" opacity=".9"/>
    <rect x="16" y="41" width="28" height="4" fill="#1f2937"/><rect x="27" y="40.5" width="6" height="5" rx="1" fill="none" stroke="#facc15" stroke-width="1.5"/>
    <ellipse cx="13" cy="40" rx="4.5" ry="8" fill="#dc2626" transform="rotate(18 13 40)"/><circle cx="11.5" cy="48" r="3.5" fill="#1f2937"/>
    <ellipse cx="47" cy="40" rx="4.5" ry="8" fill="#dc2626" transform="rotate(-18 47 40)"/><circle cx="48.5" cy="48" r="3.5" fill="#1f2937"/>
    <circle cx="30" cy="21" r="8" fill="#f6c9a8"/>
    <path d="M21 21 Q22 37 30 38 Q38 37 39 21 Q35 26 30 25 Q25 26 21 21Z" fill="#fff"/>
    <path d="M26 26.5 Q30 24 34 26.5 Q30 28 26 26.5Z" fill="#f1f5f9"/>
    <circle cx="27" cy="20" r="1.1" fill="#1f2937"/><circle cx="33" cy="20" r="1.1" fill="#1f2937"/><circle cx="30" cy="23" r="1.6" fill="#f4a39a"/>
    <path d="M21 15 Q27 0 40 4 Q46 6 48 12 L39 14Z" fill="#dc2626"/><circle cx="48" cy="13" r="3.2" fill="#fff"/>
    <rect x="20" y="12.5" width="20" height="5" rx="2.5" fill="#fff"/>
  </svg>`;
}
// kerstman in een arreslee met rendieren die af en toe over het scherm vliegt
function rendier(x, neus) {
  return `<g class="rendier" transform="translate(${x} 0)">
    <path d="M6 40 l-5 12 M10 41 l-1 13 M28 41 l4 12 M32 40 l8 10" stroke="#7c4a1e" stroke-width="2.6" stroke-linecap="round"/>
    <ellipse cx="20" cy="36" rx="15" ry="7.5" fill="#9a5b26"/><ellipse cx="20" cy="39" rx="9" ry="3.5" fill="#d6a46b"/>
    <path d="M30 33 Q36 26 37 19" stroke="#9a5b26" stroke-width="6" stroke-linecap="round" fill="none"/>
    <ellipse cx="41" cy="18" rx="7" ry="4.5" fill="#9a5b26"/><circle cx="40" cy="16" r="1" fill="#1f2937"/>
    <path d="M36 14 l-3 -9 M34 9 l-5 -2 M39 13 l1 -9 M40 7 l4 -3" stroke="#6b3f17" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="48" cy="19" r="${neus ? 2.6 : 1.6}" fill="${neus ? '#ef4444' : '#3f2a17'}" ${neus ? 'class="neus"' : ''}/>
    <path d="M5 33 l-4 -3" stroke="#9a5b26" stroke-width="3" stroke-linecap="round"/>
  </g>`;
}
function kerstSlee() {
  if (!isKerstTijd() || document.hidden || $('#quote') || $('#news') || $('#slee')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.createElement('div');
  el.id = 'slee'; el.className = 'slee'; el.setAttribute('aria-hidden', 'true');
  el.style.setProperty('--y', `${Math.round(innerHeight * (0.12 + Math.random() * 0.3))}px`);
  el.innerHTML = `<svg viewBox="0 0 215 64">
    <g class="sterren"><circle cx="2" cy="44" r="1.6"/><circle cx="-10" cy="36" r="1.2"/><circle cx="-22" cy="48" r="1"/><circle cx="-30" cy="40" r="1.4"/></g>
    <path d="M62 38 Q90 30 112 30 M62 38 Q120 32 162 30" stroke="#facc15" stroke-width="1" fill="none"/>
    <circle cx="16" cy="28" r="10" fill="#92400e"/><path d="M12 19 q4 -5 8 0" stroke="#78350f" stroke-width="2" fill="none"/>
    <circle cx="38" cy="26" r="10" fill="#dc2626"/>
    <circle cx="40" cy="14" r="6" fill="#f6c9a8"/><path d="M34 15 Q35 25 40 25 Q46 25 46 15 Q43 19 40 18 Q37 19 34 15Z" fill="#fff"/>
    <path d="M34 11 Q38 1 46 4 Q50 6 50 11 L45 10Z" fill="#dc2626"/><circle cx="50" cy="11" r="2.2" fill="#fff"/><rect x="33.5" y="9" width="13" height="3.5" rx="1.7" fill="#fff"/>
    <path d="M4 30 Q3 50 22 50 L56 50 Q64 50 64 42 L64 32 L52 36 L18 36 Q12 24 4 30Z" fill="#b91c1c"/>
    <path d="M10 40 L58 40" stroke="#facc15" stroke-width="1.5"/>
    <path d="M14 50 l-2 7 M52 50 l2 7 M0 57 L60 57 Q70 57 70 49" stroke="#facc15" stroke-width="2.2" fill="none" stroke-linecap="round"/>
    ${rendier(108)}${rendier(158, true)}
  </svg>`;
  el.addEventListener('animationend', e => { if (e.target === el) el.remove(); });
  document.body.appendChild(el);
}
let sleeTimer;
function planSlee(wacht = 60000 + Math.random() * 90000) { // elke 1 à 2,5 minuut
  clearTimeout(sleeTimer);
  if (!isKerstTijd()) return;
  sleeTimer = setTimeout(() => { kerstSlee(); planSlee(); }, wacht);
}
function nieuwjaarIfNeeded() {
  if (!isNieuwjaar()) return false;
  const nu = new Date(), jaar = nu.getFullYear() + (nu.getMonth() === 11 ? 1 : 0); // test in december: komend jaar
  if (S.nyDone === jaar && feestTest !== 'nieuwjaar') return false;
  if (feestTest === 'nieuwjaar' && window.__nyShown) return false;
  window.__nyShown = true;
  if (feestTest !== 'nieuwjaar') { S.nyDone = jaar; save(); }
  vuurwerk();
  setTimeout(() => celebrate('🎆', `Gelukkig nieuwjaar ${jaar}!`, 'Op een gezond en sterk jaar 🥂'), 1200);
  return true;
}
function vuurwerk(duur = 7000) {
  const cv = document.createElement('canvas');
  cv.className = 'confetti';
  const dpr = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const colors = ['#facc15', '#ef4444', '#22c55e', '#3b82f6', '#ec4899', '#a855f7', '#f97316', '#ffffff'];
  const pick = () => colors[(Math.random() * colors.length) | 0];
  const rockets = [], sparks = [];
  const launch = () => rockets.push({
    x: W * (0.15 + Math.random() * 0.7), y: H, vx: (Math.random() - 0.5) * 1.5,
    vy: -Math.sqrt(2 * 0.12 * H * (0.45 + Math.random() * 0.35)), c: pick(),
  });
  const burst = r => {
    const n = 60 + ((Math.random() * 40) | 0), sp = 2.5 + Math.random() * 2.5, mix = Math.random() < 0.4;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, v = sp * (0.6 + Math.random() * 0.4);
      sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, fade: 0.01 + Math.random() * 0.01, c: mix && i % 2 ? pick() : r.c });
    }
  };
  const t0 = performance.now();
  let nextLaunch = 0;
  (function frame(now) {
    const el = now - t0;
    if (el < duur && el >= nextLaunch) { launch(); if (Math.random() < 0.35) launch(); nextLaunch = el + 280 + Math.random() * 450; }
    // vorige frame laten vervagen → staartjes
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,.22)'; ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.vy += 0.12; r.x += r.vx; r.y += r.vy;
      ctx.fillStyle = '#fde68a'; ctx.beginPath(); ctx.arc(r.x, r.y, 2.2, 0, 7); ctx.fill();
      if (r.vy >= -0.5) { burst(r); rockets.splice(i, 1); }
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i];
      p.vy += 0.045; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.life -= p.fade;
      if (p.life <= 0) { sparks.splice(i, 1); continue; }
      ctx.globalAlpha = p.life; ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.arc(p.x, p.y, 2, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (el < duur || rockets.length || sparks.length) requestAnimationFrame(frame); else cv.remove();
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

// ---------- eenmalige update-melding ----------
// Verander NEWS_ID bij een nieuwe update met nieuws; iedereen ziet het dan één keer.
// Per update een lijst kopjes; iedereen ziet alleen wat nieuw is sinds de laatste keer.
const NEWS_LOG = [
  ['1.5', [['🍽', 'Vaste maaltijden'], ['🔥', 'Streak & feestjes'], ['💬', 'Quote van de dag'], ['🔍', 'Offline zoeken in 146.000+ producten'], ['🥫', 'Vernieuwd Producten-tabblad']]],
  ['1.6', [['🌍', 'Milieudashboard: jouw CO₂ vs gemiddeld'], ['📊', 'Week heet nu Overzicht']]],
];
const NEWS_ID = NEWS_LOG.at(-1)[0];
const newsSince = seen => NEWS_LOG.filter(([id]) => !seen || id.localeCompare(seen, undefined, { numeric: true }) > 0).flatMap(([, items]) => items);
function showNewsIfNeeded() {
  if (S.seenNews === NEWS_ID) return false;
  const NEWS = newsSince(S.seenNews);
  const fresh = !Object.keys(S.diary).length && !Object.keys(S.foods).length;
  S.seenNews = NEWS_ID; save();
  if (fresh) return false; // nieuwe gebruikers hoeven geen 'wat is er nieuw'
  const el = document.createElement('div');
  el.id = 'news'; el.className = 'news';
  el.innerHTML = `<div class="news-card"><h2>✨ Nieuw in NutriLog</h2>
    <ul>${NEWS.map(([i, t]) => `<li><span>${i}</span>${esc(t)}</li>`).join('')}</ul>
    <button class="primary addbig">Top!</button></div>`;
  const close = () => { el.classList.add('out'); setTimeout(() => { el.remove(); afterRender(); }, 250); };
  el.querySelector('button').onclick = close;
  el.onclick = e => { if (e.target === el) close(); };
  document.body.appendChild(el);
  return true;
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
checkImport();
addEventListener('hashchange', checkImport);
setTimeout(loadDb, 400);
setTimeout(loadMilieu, 200);
planSlee(feestTest === 'kerst' ? 2000 : 15000 + Math.random() * 30000); // eerste vlucht kort na het openen
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => { });
// dag wisselt om middernacht terwijl de app open staat
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (tab === 'diary' && !sheetState && day !== today() && day === addDays(today(), -1)) day = today();
  showQuoteIfNeeded(); // nieuwe dag terwijl de app openstond
  render();
});
