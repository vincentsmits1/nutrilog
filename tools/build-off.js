// Bouwt data/off.json: compacte offline productdatabase uit de Open Food Facts CSV-dump.
// Gebruik:  node tools/build-off.js [--countries=netherlands,belgium] [--src=<url of pad naar .csv.gz>] [--header]
// Formaat (per product één array): [barcode, naam, merk, kcal, eiwit, koolh, vet, portie_g, populariteit]
// Bron: Open Food Facts (ODbL) – https://world.openfoodfacts.org
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const { Readable } = require('stream');

const arg = (k, d) => (process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const SRC = arg('src', 'https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz');
const COUNTRIES = arg('countries', 'netherlands,belgium').split(',').map(c => 'en:' + c.trim());
const HEADER_ONLY = process.argv.includes('--header');
const OUT = path.join(__dirname, '..', 'data', 'off.json');

const n = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
const r1 = x => Math.round(x * 10) / 10;
const ENT = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
const decode = s => {
  let o;
  do { o = s; s = s.replace(/\\?&#0*39;/g, "'").replace(/&(amp|quot|#39|apos|lt|gt|nbsp);/g, m => ENT[m]); } while (s !== o);
  return s.replace(/\\(['"])/g, '$1');
};
const clean = s => decode(String(s || '')).replace(/\s+/g, ' ').trim();

async function open() {
  if (/^https?:/.test(SRC)) {
    const res = await fetch(SRC, { headers: { 'User-Agent': 'NutriLog-build/1.0 (personal offline food database)' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    console.log(`Download gestart (${Math.round(Number(res.headers.get('content-length') || 0) / 1e6)} MB gzip)…`);
    return Readable.fromWeb(res.body).pipe(zlib.createGunzip());
  }
  return fs.createReadStream(SRC).pipe(zlib.createGunzip());
}

(async () => {
  const rl = readline.createInterface({ input: await open(), crlfDelay: Infinity });
  let idx, lines = 0;
  const t0 = Date.now();
  const best = new Map(); // barcode -> rij (bij dubbelen de populairste)
  for await (const line of rl) {
    if (!idx) {
      const h = line.split('\t'); idx = {}; h.forEach((k, i) => idx[k] = i);
      if (HEADER_ONLY) { console.log(h.join(' ')); process.exit(0); }
      continue;
    }
    if (++lines % 500000 === 0) console.log(`  ${(lines / 1e6).toFixed(1)}M regels gelezen, ${best.size} bewaard (${Math.round((Date.now() - t0) / 1000)}s)`);
    const c = line.split('\t');
    const g = k => idx[k] == null ? '' : (c[idx[k]] || '');
    const ct = g('countries_tags');
    if (!COUNTRIES.some(t => ct.includes(t))) continue;
    const code = g('code').replace(/\D/g, '');
    if (code.length < 8 || code.length > 14) continue;
    const name = clean(g('product_name'));
    if (!name || name.length > 90) continue;
    let kcal = n(g('energy-kcal_100g'));
    if (kcal == null) { const kj = n(g('energy-kj_100g')) ?? n(g('energy_100g')); if (kj != null) kcal = kj / 4.184; }
    const p = n(g('proteins_100g')), cb = n(g('carbohydrates_100g')), f = n(g('fat_100g'));
    if (kcal == null || kcal < 0 || kcal > 900) continue;
    if ([p, cb, f].some(v => v != null && (v < 0 || v > 100))) continue;
    if (p == null && cb == null && f == null) continue;
    if ((p || 0) + (cb || 0) + (f || 0) > 105) continue;
    const brand = clean(g('brands').split(',')[0]).slice(0, 40);
    const serv = n(g('serving_quantity'));
    const pop = Math.round(n(g('unique_scans_n')) || 0);
    const row = [code, name, brand, Math.round(kcal), r1(p || 0), r1(cb || 0), r1(f || 0), serv > 0 && serv < 2000 ? r1(serv) : 0, pop];
    const prev = best.get(code);
    if (!prev || pop > prev[8]) best.set(code, row);
  }
  const rows = [...best.values()].sort((a, b) => b[8] - a[8]);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ source: 'Open Food Facts (ODbL)', built: new Date().toISOString().slice(0, 10), countries: COUNTRIES, rows }));
  const size = fs.statSync(OUT).size, gz = zlib.gzipSync(fs.readFileSync(OUT)).length;
  console.log(`\nKlaar: ${rows.length} producten uit ${lines} regels → data/off.json (${(size / 1e6).toFixed(1)} MB, gzip ${(gz / 1e6).toFixed(1)} MB) in ${Math.round((Date.now() - t0) / 1000)}s`);
})().catch(e => { console.error('Fout:', e.message); process.exit(1); });
