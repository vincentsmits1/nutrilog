// Bouwt data/milieu.json: CO2-cijfers per NEVO-product + referentiewaarden per geslacht/leeftijd.
// Gebruik: node tools/build-milieu.js
// Bronnen (zie milieu/referentie-rivm-2024-0101.md):
//  - RIVM Database milieubelasting voedingsmiddelen, versie 23 september 2024 (CC BY 4.0), set "tot en met consumptie"
//    → milieu/src/rivm-lca-2024.xlsx
//  - RIVM-briefrapport 2024-0101, Appendix C, Tabel C.1.a en C.1.b (kg CO2-eq per persoon per dag)
//  - NEVO-online versie 2025/9.0, RIVM, Bilthoven (voor de productgroep van elk NEVO-product) → nevo/extract/NEVO2025_v9.0.csv
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const XLSX = path.join(ROOT, 'milieu', 'src', 'rivm-lca-2024.xlsx');
const NEVO = path.join(ROOT, 'nevo', 'extract', 'NEVO2025_v9.0.csv');
const OUT = path.join(ROOT, 'data', 'milieu.json');

// --- mini-unzip (xlsx is een zip-bestand) ---
function unzip(file) {
  const b = fs.readFileSync(file), out = {};
  let eocd = b.length - 22;
  while (eocd >= 0 && b.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  let p = b.readUInt32LE(eocd + 16);
  const n = b.readUInt16LE(eocd + 10);
  for (let i = 0; i < n; i++) {
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20);
    const nlen = b.readUInt16LE(p + 28), xlen = b.readUInt16LE(p + 30), clen = b.readUInt16LE(p + 32), loc = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nlen);
    const data = loc + 30 + b.readUInt16LE(loc + 26) + b.readUInt16LE(loc + 28);
    const raw = b.subarray(data, data + csize);
    out[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
const dec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function sheetRows(files, sheetName) {
  const wb = files['xl/workbook.xml'].toString();
  const rels = files['xl/_rels/workbook.xml.rels'].toString();
  const rid = wb.match(new RegExp(`<sheet[^>]*name="${sheetName}"[^>]*r:id="(rId\\d+)"`))[1];
  const target = rels.match(new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`))?.[1] || rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${rid}"`))[1];
  const ss = (files['xl/sharedStrings.xml'].toString().match(/<si>[\s\S]*?<\/si>/g) || [])
    .map(si => dec((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map(t => t.replace(/<[^>]+>/g, '')).join('')));
  const x = files['xl/' + target.replace(/^\/?xl\//, '')].toString();
  return (x.match(/<row[^>]*>[\s\S]*?<\/row>/g) || []).map(r => {
    const cells = {};
    for (const c of r.match(/<c [^>]*?(\/>|>[\s\S]*?<\/c>)/g) || []) {
      const ref = c.match(/r="([A-Z]+)\d+"/)[1], t = (c.match(/ t="(\w+)"/) || [])[1];
      let v = (c.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      if (v == null) { const is = c.match(/<t[^>]*>([\s\S]*?)<\/t>/); v = is ? dec(is[1]) : ''; } else if (t === 's') v = ss[+v];
      cells[ref] = v;
    }
    return cells;
  });
}

// --- NEVO: productgroep per NEVO-code ---
const L = fs.readFileSync(NEVO, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
const unq = s => (s || '').replace(/^"|"$/g, '').trim();
const H = L[0].split('|').map(unq);
const ci = H.indexOf('NEVO-code'), gi = H.indexOf('Voedingsmiddelgroep');
const groups = [], nevoGroup = {};
for (const l of L.slice(1)) {
  const c = l.split('|'), g = unq(c[gi]);
  if (!groups.includes(g)) groups.push(g);
  nevoGroup[unq(c[ci])] = groups.indexOf(g);
}

// --- RIVM LCA: kg CO2-eq per kg, gemiddeld per NEVO-code (verpakkingsvarianten) ---
const rows = sheetRows(unzip(XLSX), 'tot-en-met-consumptie');
const head = rows[0];
const col = re => Object.keys(head).find(k => re.test(head[k]));
const cCO2 = col(/Global warming/i), cNevo = col(/^NEVO code$/i);
const acc = {};
for (const r of rows.slice(1)) {
  const code = String(r[cNevo] || '').trim(), v = Number(r[cCO2]);
  if (!code || !Number.isFinite(v)) continue;
  (acc[code] ||= []).push(v);
}
const co2 = {};
for (const [code, vs] of Object.entries(acc)) co2[code] = Math.round(vs.reduce((a, b) => a + b, 0) / vs.length * 1000) / 1000;
// groepsgemiddelde (per NEVO-groep) voor NEVO-producten zonder eigen LCA-waarde
const gacc = {};
for (const [code, v] of Object.entries(co2)) if (nevoGroup[code] != null) (gacc[nevoGroup[code]] ||= []).push(v);
const groupAvg = {};
for (const [g, vs] of Object.entries(gacc)) groupAvg[g] = Math.round(vs.reduce((a, b) => a + b, 0) / vs.length * 1000) / 1000;

// --- NEVO-groep → productgroep uit het RIVM-rapport ---
const REPORT_KEY = {
  'Aardappelen en knolgewassen': 'aardappelen', 'Graanproducten en meelsoorten': 'brood', 'Brood': 'brood', 'Groente': 'groenten', 'Fruit': 'fruit',
  'Eieren': 'eieren', 'Vlees en gevogelte': 'vlees', 'Vleeswaren': 'vlees', 'Vis, schaal- en schelpdieren': 'vis', 'Peulvruchten': 'peulvruchten',
  'Hartige snacks en zoutjes': 'snacks', 'Kruiden en specerijen': 'sauzen', 'Noten en zaden': 'noten', 'Gebak en koek': 'koek',
  'Melk en melkproducten': 'zuivel', 'Vleesvervangers en zuivelvervangers': 'vervangers', 'Kaas': 'kaas', 'Vetten en oliën': 'vetten',
  'Samengestelde gerechten': 'overig', 'Suiker, snoep, zoet beleg en zoete sauzen': 'suiker', 'Alcoholische dranken': 'dranken',
  'Niet-alcoholische dranken': 'dranken', 'Hartige sauzen': 'sauzen', 'Diversen': 'overig', 'Hartig broodbeleg': 'overig', 'Soepen': 'overig',
  'Flesvoeding en preparaten': 'overig',
};
const reportKey = groups.map(g => REPORT_KEY[g] || 'overig');

// --- referentiewaarden RIVM-rapport 2024-0101, Tabel C.1.a (v) en C.1.b (m); leeftijdsgroepen 1-3, 4-11, 12-17, 18-50, 51-64, 65-79 ---
const AGES = [[1, 3], [4, 11], [12, 17], [18, 50], [51, 64], [65, 79]];
const T = {
  v: {
    totaal: [1.96, 2.66, 3.09, 3.33, 3.72, 3.68], brood: [0.16, 0.23, 0.26, 0.28, 0.23, 0.20], groenten: [0.10, 0.14, 0.15, 0.23, 0.24, 0.24],
    fruit: [0.16, 0.13, 0.10, 0.12, 0.15, 0.21], aardappelen: [0.06, 0.09, 0.13, 0.10, 0.10, 0.11], noten: [0.02, 0.02, 0.03, 0.04, 0.05, 0.04],
    peulvruchten: [0.00, 0.00, 0.01, 0.01, 0.02, 0.01], vervangers: [0.01, 0.01, 0.01, 0.03, 0.02, 0.02], zuivel: [0.55, 0.56, 0.48, 0.42, 0.54, 0.57],
    vlees: [0.44, 0.74, 0.97, 0.87, 1.05, 1.03], kaas: [0.11, 0.17, 0.21, 0.29, 0.32, 0.31], eieren: [0.02, 0.04, 0.04, 0.07, 0.06, 0.06],
    vis: [0.03, 0.05, 0.05, 0.09, 0.13, 0.13], koek: [0.06, 0.10, 0.14, 0.11, 0.12, 0.12], sauzen: [0.02, 0.03, 0.05, 0.07, 0.06, 0.06],
    suiker: [0.06, 0.13, 0.12, 0.09, 0.10, 0.09], vetten: [0.05, 0.05, 0.05, 0.07, 0.08, 0.08], snacks: [0.02, 0.04, 0.09, 0.08, 0.04, 0.03],
    overig: [0.00, 0.00, 0.00, 0.01, 0.01, 0.01], // bouillon + diversen
    dranken: [0.07, 0.11, 0.19, 0.36, 0.40, 0.38],
  },
  m: {
    totaal: [2.14, 2.88, 3.87, 4.53, 4.57, 4.35], brood: [0.16, 0.27, 0.34, 0.36, 0.31, 0.25], groenten: [0.12, 0.14, 0.15, 0.25, 0.23, 0.21],
    fruit: [0.16, 0.13, 0.07, 0.12, 0.13, 0.16], aardappelen: [0.07, 0.11, 0.18, 0.16, 0.15, 0.15], noten: [0.02, 0.03, 0.05, 0.07, 0.06, 0.04],
    peulvruchten: [0.00, 0.01, 0.01, 0.02, 0.01, 0.01], vervangers: [0.01, 0.01, 0.01, 0.02, 0.02, 0.01], zuivel: [0.60, 0.61, 0.62, 0.60, 0.64, 0.60],
    vlees: [0.52, 0.81, 1.30, 1.44, 1.59, 1.43], kaas: [0.12, 0.18, 0.24, 0.35, 0.34, 0.33], eieren: [0.03, 0.03, 0.04, 0.07, 0.05, 0.06],
    vis: [0.04, 0.04, 0.07, 0.10, 0.11, 0.14], koek: [0.06, 0.11, 0.14, 0.11, 0.11, 0.13], sauzen: [0.02, 0.03, 0.07, 0.08, 0.09, 0.07],
    suiker: [0.06, 0.13, 0.16, 0.13, 0.08, 0.11], vetten: [0.05, 0.06, 0.07, 0.10, 0.10, 0.12], snacks: [0.03, 0.06, 0.13, 0.08, 0.08, 0.06],
    overig: [0.00, 0.00, 0.00, 0.02, 0.02, 0.01], // bouillon + diversen
    dranken: [0.07, 0.13, 0.23, 0.46, 0.46, 0.46],
  },
};
const LABELS = { vlees: 'Vlees', zuivel: 'Zuivel', kaas: 'Kaas', vis: 'Vis', eieren: 'Eieren', brood: 'Brood, granen & pasta', groenten: 'Groenten',
  fruit: 'Fruit', aardappelen: 'Aardappelen', noten: 'Noten & zaden', peulvruchten: 'Peulvruchten', vervangers: 'Vlees-/zuivelvervangers',
  koek: 'Koek & gebak', sauzen: 'Sauzen & kruiden', suiker: 'Suiker & snoep', vetten: 'Vetten & oliën', snacks: 'Hartige snacks', dranken: 'Dranken', overig: 'Overig' };

const out = {
  sources: {
    lca: 'RIVM Database milieubelasting voedingsmiddelen, versie 23 september 2024 (CC BY 4.0), tot en met consumptie',
    ref: 'RIVM-briefrapport 2024-0101, Tabel C.1.a en C.1.b (VCP 2019-2021)',
    nevo: 'NEVO-online versie 2025/9.0, RIVM, Bilthoven',
  },
  co2, groups, groupAvg, nevoGroup, reportKey, ages: AGES, ref: T, labels: LABELS,
};
fs.writeFileSync(OUT, JSON.stringify(out));
const nevoTotal = Object.keys(nevoGroup).length, direct = Object.keys(nevoGroup).filter(c => co2[c] != null).length;
const viaGroup = Object.keys(nevoGroup).filter(c => co2[c] == null && groupAvg[nevoGroup[c]] != null).length;
console.log(`data/milieu.json: ${Object.keys(co2).length} NEVO-codes met CO2; van ${nevoTotal} NEVO-producten ${direct} direct, ${viaGroup} via groepsgemiddelde, ${nevoTotal - direct - viaGroup} zonder (${(fs.statSync(OUT).size / 1e3).toFixed(0)} kB)`);
console.log('groepsgemiddelden:', groups.map((g, i) => `${g}=${groupAvg[i] ?? '-'}`).join(' | '));
