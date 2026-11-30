// Bouwt data/nevo.json uit het NEVO-online CSV-bestand van het RIVM.
// Gebruik: node tools/build-nevo.js [pad naar NEVO2025_v9.0.csv]
// Waarden worden ONGEWIJZIGD overgenomen (geen afronding), conform de NEVO-voorwaarden.
// Bron: NEVO-online versie 2025/9.0, RIVM, Bilthoven.
const fs = require('fs');
const path = require('path');

const SRC = process.argv[2] || path.join(__dirname, '..', 'nevo', 'extract', 'NEVO2025_v9.0.csv');
const OUT = path.join(__dirname, '..', 'data', 'nevo.json');

const lines = fs.readFileSync(SRC, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
const unq = s => (s || '').replace(/^"|"$/g, '').trim();
const head = lines[0].split('|').map(unq);
const col = name => { const i = head.indexOf(name); if (i < 0) throw new Error('Kolom ontbreekt: ' + name); return i; };
const I = {
  version: col('NEVO-versie/NEVO-version'), code: col('NEVO-code'), name: col('Voedingsmiddelnaam/Dutch food name'),
  qty: col('Hoeveelheid/Quantity'), kcal: col('ENERCC (kcal)'), p: col('PROT (g)'), c: col('CHO (g)'), f: col('FAT (g)'),
  fib: col('FIBT (g)'), sug: col('SUGAR (g)'),
};
// "1,8" → 1.8 (zelfde getal, alleen decimale komma → punt); leeg → null
const val = s => { s = unq(s); if (s === '') return null; const x = Number(s.replace(',', '.')); return Number.isFinite(x) ? x : null; };

const rows = [];
let version = '';
for (const line of lines.slice(1)) {
  const c = line.split('|');
  const kcal = val(c[I.kcal]);
  if (kcal == null) continue;
  version = unq(c[I.version]) || version;
  const ml = unq(c[I.qty]) === 'per 100ml';
  // [id, naam, merk, kcal, eiwit, koolh, vet, portie, populariteit, vezels, suikers, per100ml]
  rows.push([unq(c[I.code]), unq(c[I.name]), '', kcal, val(c[I.p]) ?? 0, val(c[I.c]) ?? 0, val(c[I.f]) ?? 0, 0, 0,
    val(c[I.fib]) ?? 0, val(c[I.sug]) ?? 0, ml ? 1 : 0]);
}
const source = 'NEVO-online versie 2025/9.0, RIVM, Bilthoven';
fs.writeFileSync(OUT, JSON.stringify({ source, version, rows }));
console.log(`${rows.length} NEVO-producten → data/nevo.json (${(fs.statSync(OUT).size / 1e3).toFixed(0)} kB) – ${version}`);
