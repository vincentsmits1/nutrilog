'use strict';
/* NutriLog – persoonlijke stand (gewicht, omtrekmaten en koppeling met Supabase).
   Wordt alleen geladen als de stand op dit toestel aanstaat (zie index.html). Eigen opslag, los van nutrilog.v1.
   Deze repository is openbaar: zet hier nooit adressen, sleutels of metingen in. */
window.Persoonlijk = (() => {
  const SLEUTEL = 'nutrilog.persoonlijk.v1', UUR = 3600e3;
  // [veld, label, eenheid, kolom, min, max, verdacht verschil, uitleg]
  const VELDEN = [
    ['gewicht', 'Gewicht', 'kg', 'gewicht_kg', 40, 200, 2.5, ''],
    ['taille', 'Taille', 'cm', 'taille_cm', 15, 200, 5, 'Ter hoogte van de navel, ontspannen.'],
    ['heup', 'Heup', 'cm', 'heup_cm', 15, 200, 5, 'Op het breedste punt.'],
    ['arm', 'Bovenarm', 'cm', 'bovenarm_cm', 15, 200, 5, 'Aangespannen, altijd dezelfde arm.'],
    ['borst', 'Borst', 'cm', 'borst_cm', 15, 200, 5, 'Ter hoogte van de tepels.'],
    ['been', 'Bovenbeen', 'cm', 'bovenbeen_cm', 15, 200, 5, 'Halverwege, altijd hetzelfde been.']];
  const veld = k => VELDEN.find(v => v[0] === k);
  const nl = v => String(v).replace('.', ',');
  const datumTekst = d => parseYmd(d).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

  // ---------- opslag ----------
  const leeg = () => ({ aan: false, metingen: {}, vraag: {}, sync: { url: '', sleutel: '', email: '', refresh: '', verzonden: {}, laatst: null, fout: null } });
  function lees() {
    const ruw = localStorage.getItem(SLEUTEL);
    if (!ruw) return leeg();
    const j = JSON.parse(ruw), l = leeg(); // kapotte opslag: liever stoppen dan overschrijven
    return { ...l, ...j, sync: { ...l.sync, ...j.sync } };
  }
  let P = lees();
  function bewaar() {
    try { localStorage.setItem(SLEUTEL, JSON.stringify(P)); return true; }
    catch { toast('Opslaan mislukt – opslag vol?'); return false; }
  }
  // Voor een wijziging opnieuw lezen: de app kan ook in een tweede tabblad openstaan
  const wijzig = fn => { P = lees(); fn(P); return bewaar(); };

  // ---------- metingen ----------
  function vorige(k, datum) {
    const d = Object.keys(P.metingen).filter(x => x < datum && P.metingen[x][k] != null).sort().pop();
    return d ? P.metingen[d][k] : null;
  }
  const veldHtml = (k, datum, waarde) => {
    const [, label, eenheid, , , , , uitleg] = veld(k), v = vorige(k, datum);
    return `<label class="f"><span>${label} (${eenheid})</span><input id="pm_${k}" inputmode="decimal" autocomplete="off" value="${waarde != null ? nl(waarde) : ''}" placeholder="${v != null ? nl(v) : ''}">
      ${uitleg ? `<small>${uitleg}</small>` : ''}</label>`;
  };
  // Geeft de ingevulde waarden terug, of null als er iets niet klopt
  function leesVelden(velden, datum) {
    const uit = {}, twijfel = [];
    for (const k of velden) {
      const [, label, eenheid, , min, max, verschil] = veld(k), t = $('#pm_' + k).value.trim();
      if (!t) { uit[k] = null; continue; }
      const n = /^\d+([.,]\d+)?$/.test(t) ? num(t) : null;
      if (n == null || n < min || n > max) { toast(`${label}: vul een waarde in tussen ${min} en ${max} ${eenheid}`); $('#pm_' + k).focus(); return null; }
      uit[k] = k === 'gewicht' ? Math.round(n * 100) / 100 : r1(n);
      const v = vorige(k, datum);
      if (v != null && Math.abs(uit[k] - v) > verschil) twijfel.push(`${label}: ${nl(uit[k])} ${eenheid} (vorige keer ${nl(v)})`);
    }
    if (twijfel.length && !confirm(`Klopt dit?\n\n${twijfel.join('\n')}`)) return null;
    return uit;
  }
  function slaOp(datum, waarden) {
    const ok = wijzig(p => {
      const m = { ...p.metingen[datum], ...waarden };
      if (VELDEN.some(([k]) => m[k] != null)) p.metingen[datum] = m; else delete p.metingen[datum];
    });
    if (ok) sync();
    return ok;
  }

  // ---------- ochtendvraag ----------
  let kans = true; // één kans per keer dat de app geopend wordt
  function teVragen(nu = new Date()) {
    const d = ymd(nu), uur = nu.getHours(), m = P.metingen[d] || {}, v = P.vraag.datum === d ? P.vraag : { overgeslagen: 0, laatst: 0 };
    const ochtend = uur >= 4 && uur < 12, woensdag = nu.getDay() === 3 && uur >= 4;
    const maten = woensdag ? ['taille', 'heup', ...(nu.getDate() <= 7 ? ['arm', 'borst', 'been'] : [])].filter(k => m[k] == null) : [];
    if (!v.overgeslagen) return [...(ochtend && m.gewicht == null ? ['gewicht'] : []), ...maten];
    if (ochtend && m.gewicht == null && v.overgeslagen < 2 && nu - v.laatst >= UUR) return ['gewicht', ...maten];
    return [];
  }
  const bezet = () => $('#quote') || $('#news') || !sheet.classList.contains('hidden') || !$('#scanner').classList.contains('hidden') || location.hash.startsWith('#m=');
  // Aangeroepen vanuit afterRender(); true = de vraag komt in beeld, feestjes wachten even
  let gepland = false;
  function vraag() {
    if (gepland) return true;
    if (!P.aan || !kans || bezet()) return false;
    if (!teVragen().length) { kans = false; return false; }
    gepland = true;
    setTimeout(() => { gepland = false; if (!bezet() && teVragen().length) toonVraag(teVragen()); }, 350); // terugknop-geschiedenis eerst laten bijwerken
    return true;
  }
  function toonVraag(velden) {
    const datum = today();
    kans = false;
    // Tonen telt meteen als overslaan; zo werkt ook de terugknop. Na opslaan doet dit er niet meer toe.
    wijzig(p => { p.vraag = { datum, overgeslagen: (p.vraag.datum === datum ? p.vraag.overgeslagen : 0) + 1, laatst: Date.now() }; });
    openSheet(`<div class="sheet-head"><h2>${velden.includes('gewicht') ? 'Goedemorgen' : 'Meten op woensdag'}</h2></div>
      <div class="sheet-body"><div class="card">${velden.map(k => veldHtml(k, datum)).join('')}
        ${velden.length > 1 ? '<p class="muted" style="margin:0 0 10px;font-size:13px">Wat je niet gemeten hebt, laat je leeg.</p>' : ''}
        <button class="primary addbig" id="pmOk">Opslaan</button>
        <button class="link muted" id="pmSkip" style="width:100%">Overslaan</button></div></div>`);
    const dicht = () => { closeAll(); setTimeout(render, 60); };
    $('#pmSkip').onclick = dicht;
    $('#pmOk').onclick = () => {
      const w = leesVelden(velden, datum);
      if (!w) return;
      if (Object.values(w).every(x => x == null)) return toast('Vul iets in of kies Overslaan');
      for (const k in w) if (w[k] == null) delete w[k];
      if (slaOp(datum, w)) { dicht(); toast('Opgeslagen'); }
    };
    $('#pm_' + velden[0]).focus();
  }

  // ---------- gewichtsgrafiek ----------
  const PERIODES = { '1d': 1, '7d': 7, '4w': 28, '1j': 365 };
  let periode = '4w', terug = 0; // terug = aantal periodes terug vanaf vandaag
  const kg = v => v.toLocaleString('nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  const kort = d => parseYmd(d).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', ...(d.slice(0, 4) !== today().slice(0, 4) ? { year: 'numeric' } : {}) });
  function verschilTekst(datum) {
    const g = P.metingen[datum].gewicht, v = vorige('gewicht', datum);
    if (g == null || v == null) return '';
    const n = Math.round((g - v) * 100) / 100;
    return n ? `${kg(Math.abs(n))} kg ${n > 0 ? '↑' : '↓'}` : 'gelijk';
  }
  function lijn(punten, van, n) {
    if (!punten.length) return '<p class="muted" style="text-align:center;margin:32px 0">Geen wegingen in deze periode.</p>';
    const W = 340, H = 200, L = 32, R = 10, T = 10, B = 30, w = punten.map(p => p.v), laag = Math.min(...w), hoog = Math.max(...w);
    const stap = [0.5, 1, 2, 5, 10, 20, 50].find(s => Math.ceil(hoog / s) - Math.floor(laag / s) <= 4);
    const lo = Math.floor(laag / stap) * stap, hi = Math.max(Math.ceil(hoog / stap) * stap, lo + stap);
    const dag = d => Math.round((parseYmd(d) - parseYmd(van)) / (24 * UUR)); // afronden vanwege zomertijd
    const x = i => n === 1 ? (L + W - R) / 2 : L + 8 + i / (n - 1) * (W - L - R - 16), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const xy = punten.map(p => [x(dag(p.d)).toFixed(1), y(p.v).toFixed(1), p]);
    let raster = '';
    for (let v = lo; v <= hi; v += stap) raster += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${nl(v)}</text>`;
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gewicht per dag">${raster}
      <polyline points="${xy.map(p => p[0] + ',' + p[1]).join(' ')}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
      ${xy.map(([a, b, p]) => `<circle cx="${a}" cy="${b}" r="${n > 28 ? 2 : 4}" fill="var(--accent)"><title>${kort(p.d)}: ${kg(p.v)} kg</title></circle>`).join('')}
      ${n === 1 ? '' : `<text x="${L}" y="${H - 8}">${kort(van)}</text><text x="${W - R}" y="${H - 8}" text-anchor="end">${kort(addDays(van, n - 1))}</text>`}</svg>`;
  }
  function grafiek() {
    const el = $('#pmGrafiek'); if (!el) return;
    const n = PERIODES[periode], tot = addDays(today(), -terug * n), van = addDays(tot, 1 - n);
    const dagen = Object.keys(P.metingen).filter(d => P.metingen[d].gewicht != null).sort();
    const punten = dagen.filter(d => d >= van && d <= tot).map(d => ({ d, v: P.metingen[d].gewicht }));
    el.innerHTML = `<h3 style="margin-bottom:6px">Gewicht</h3>
      <div class="seg">${Object.keys(PERIODES).map(k => `<button data-periode="${k}" class="${k === periode ? 'on' : ''}">${k}</button>`).join('')}</div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin:8px 0">
        <button class="ghost" id="pmTerug" aria-label="Vorige periode" ${dagen[0] < van ? '' : 'disabled style="visibility:hidden"'}>‹</button>
        <b>${n === 1 ? kort(tot) : `${kort(van)} – ${kort(tot)}`}</b>
        <button class="ghost" id="pmVerder" aria-label="Volgende periode" ${terug ? '' : 'disabled style="visibility:hidden"'}>›</button></div>
      ${lijn(punten, van, n)}`;
    el.querySelectorAll('[data-periode]').forEach(b => b.onclick = () => { periode = b.dataset.periode; terug = 0; grafiek(); });
    $('#pmTerug').onclick = () => { terug++; grafiek(); };
    $('#pmVerder').onclick = () => { terug--; grafiek(); };
  }

  // ---------- instellingen ----------
  let alleDagen = false, wachtwoord = ''; // wachtwoord alleen in het geheugen
  const geheim = k => {
    let rol = ''; try { rol = JSON.parse(atob(k.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role; } catch { /* nieuw soort sleutel */ }
    return k.startsWith('sb_secret_') || rol === 'service_role';
  };
  function instellingen() {
    if (!P.aan) return;
    const dagen = Object.keys(P.metingen).sort().reverse(), y = P.sync, c = { ...y, ...P.concept }, toon = alleDagen ? dagen : dagen.slice(0, 7);
    const el = document.createElement('div');
    el.innerHTML = `
      <section class="card" id="pmGrafiek"></section>
      <section class="card" id="pmKaart"><h3 style="margin-bottom:6px">Mijn metingen</h3>
        ${dagen.length ? `<ul class="list">${toon.map(d => `<li data-dag="${d}"><div class="grow"><b>${datumTekst(d)}</b><small>${
          VELDEN.filter(([k]) => k !== 'gewicht' && P.metingen[d][k] != null).map(([k, l, e]) => `${l.toLowerCase()} ${nl(P.metingen[d][k])} ${e}`).join(' · ')}</small></div>${
          P.metingen[d].gewicht != null ? `<div class="kc">${kg(P.metingen[d].gewicht)} kg<small>${verschilTekst(d)}</small></div>` : ''}</li>`).join('')}</ul>` : '<p class="muted" style="margin:0 0 10px">Nog geen metingen.</p>'}
        ${dagen.length > 7 ? `<button class="link" id="pmAlle">${alleDagen ? 'Minder tonen' : `Alle ${dagen.length} dagen tonen`}</button>` : ''}
        <div class="row" style="margin-top:10px"><button class="ghost" id="pmNieuw">Toevoegen</button><button class="ghost" id="pmPlak">Oude wegingen</button></div>
        ${dagen.length ? '<button class="link" id="pmCsv">Metingen opslaan als bestand</button>' : ''}</section>
      <section class="card" id="pmKoppel"><h3 style="margin-bottom:6px">Koppeling</h3><p class="muted" style="margin:0 0 10px;font-size:13px" id="pmStatus"></p>
        ${y.refresh ? '<div class="row"><button class="ghost" id="pmSync">Nu versturen</button><button class="ghost" id="pmUit">Uitloggen</button></div>' : `
        <label class="f"><span>Supabase-adres</span><input id="pmUrl" inputmode="url" autocomplete="off" autocapitalize="off" value="${esc(c.url)}" placeholder="https://….supabase.co"></label>
        <label class="f"><span>Publieke sleutel</span><input id="pmKey" autocomplete="off" autocapitalize="off" value="${esc(c.sleutel)}" placeholder="sb_publishable_…"></label>
        <label class="f"><span>E-mail</span><input id="pmMail" type="email" autocomplete="username" value="${esc(c.email)}"></label>
        <label class="f"><span>Wachtwoord</span><input id="pmPw" type="password" autocomplete="current-password"></label>
        <button class="primary addbig" id="pmLogin">Inloggen</button>`}
        <button class="link muted" id="pmStop">Persoonlijke stand uitzetten</button></section>`;
    view.insertBefore(el, view.lastElementChild);
    grafiek();
    status();
    el.querySelectorAll('[data-dag]').forEach(li => li.onclick = () => bewerk(li.dataset.dag));
    const klik = (id, fn) => { const b = $('#' + id); if (b) b.onclick = fn; };
    klik('pmAlle', () => { alleDagen = !alleDagen; render(); });
    klik('pmNieuw', () => bewerk(null));
    klik('pmPlak', plakken);
    klik('pmCsv', exporteer);
    klik('pmSync', async () => { toast('Versturen…'); await sync(true); toast(P.sync.fout || 'Alles is verstuurd'); });
    klik('pmUit', () => { wijzig(p => { p.sync.refresh = ''; p.sync.fout = null; }); toegang = null; render(); });
    // Ingevulde velden onthouden: het scherm wordt opnieuw getekend als je uit een andere app of tab terugkomt
    if ($('#pmPw')) {
      $('#pmPw').value = wachtwoord;
      $('#pmPw').oninput = e => { wachtwoord = e.target.value; };
      for (const [id, k] of [['pmUrl', 'url'], ['pmKey', 'sleutel'], ['pmMail', 'email']]) $('#' + id).oninput = e => {
        const v = e.target.value.trim();
        if (k !== 'sleutel' || !geheim(v)) wijzig(p => { p.concept = { ...p.concept, [k]: v }; });
      };
    }
    klik('pmLogin', async () => {
      const b = $('#pmLogin'); b.disabled = true;
      const fout = await inloggen($('#pmUrl').value, $('#pmKey').value, $('#pmMail').value, $('#pmPw').value);
      if (fout) { b.disabled = false; return toast(fout); }
      wachtwoord = ''; wijzig(p => { delete p.concept; });
      render(); toast('Ingelogd'); sync(true);
    });
    klik('pmStop', () => {
      if (!confirm('Persoonlijke stand uitzetten op deze telefoon?')) return;
      const weg = Object.keys(P.metingen).length && confirm('Ook alle metingen van deze telefoon verwijderen?\n\nKies Annuleren om ze te bewaren.');
      if (weg) localStorage.removeItem(SLEUTEL); else wijzig(p => { p.aan = false; p.sync.refresh = ''; });
      location.reload();
    });
  }
  function status() {
    const el = $('#pmStatus'); if (!el) return;
    const y = P.sync, w = y.refresh ? wachtend() : null, n = w ? w.aantal : 0;
    const laatst = y.laatst ? `Laatst verstuurd: ${new Date(y.laatst).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.` : 'Nog niets verstuurd.';
    el.textContent = y.refresh ? `${laatst} ${n ? `${n} ${n === 1 ? 'wijziging wacht' : 'wijzigingen wachten'}.` : 'Alles is bijgewerkt.'}${y.fout ? ' ' + y.fout : ''}`
      : (y.fout ? y.fout + ' ' : '') + 'Log in om je metingen en dagtotalen te versturen. Wat je at, wordt niet verstuurd.';
    $('#pmVeel')?.remove();
    if (w?.teVeelWeg) {
      const b = document.createElement('button'); b.id = 'pmVeel'; b.className = 'link'; b.textContent = `${w.weg} dagen ook in Supabase verwijderen`;
      b.onclick = async () => { if (confirm(`${w.weg} dagen staan niet meer op deze telefoon. Ook in Supabase verwijderen? Dit kan niet ongedaan worden gemaakt.`)) { await sync(true, true); render(); } };
      el.after(b);
    }
  }
  function bewerk(dag) {
    const datum = dag || today(), m = P.metingen[dag] || {};
    openSheet(`<div class="sheet-head"><button class="icon" data-close aria-label="Sluiten">✕</button><h2>${dag ? datumTekst(dag) : 'Meting toevoegen'}</h2></div>
      <div class="sheet-body"><div class="card">${dag ? '' : `<label class="f"><span>Datum</span><input id="pmDag" type="date" max="${today()}" value="${datum}"></label>`}
        ${VELDEN.map(([k]) => veldHtml(k, datum, m[k])).join('')}
        <button class="primary addbig" id="pmOk">Opslaan</button>${dag ? '<button class="link neg" id="pmWeg" style="width:100%">Verwijderen</button>' : ''}</div></div>`);
    const klaar = t => { closeAll(); setTimeout(render, 60); toast(t); };
    $('#pmOk').onclick = () => {
      const d = dag || $('#pmDag').value;
      if (!/^\d{4}-\d\d-\d\d$/.test(d) || d > today()) return toast('Kies een datum tot en met vandaag');
      const w = leesVelden(VELDEN.map(v => v[0]), d);
      if (!w) return;
      if (Object.values(w).every(x => x == null)) return toast(dag ? 'Gebruik Verwijderen om deze dag te wissen' : 'Vul minstens één waarde in');
      if (!dag && P.metingen[d]) { // lege velden laten een bestaande meting staan
        if (!confirm('Voor deze dag is al iets ingevuld. Aanvullen en ingevulde velden overschrijven?')) return;
        for (const k in w) if (w[k] == null) delete w[k];
      }
      if (slaOp(d, w)) klaar('Opgeslagen');
    };
    if (dag) $('#pmWeg').onclick = () => { if (confirm('Deze meting verwijderen?') && wijzig(p => { delete p.metingen[dag]; })) { sync(); klaar('Verwijderd'); } };
  }
  // "15-1-2026;80,0" of "2026-01-15,80.0"
  function ontleed(tekst) {
    const goed = {}, fout = [];
    for (const regel of tekst.split(/\r?\n/).map(r => r.trim()).filter(Boolean)) {
      const x = regel.match(/^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})[-/](\d{1,2})[-/](\d{4}))\s*[;,\t ]\s*(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:kg)?$/i);
      const [j, m, d] = x ? (x[1] ? [x[1], x[2], x[3]] : [x[6], x[5], x[4]]).map(Number) : [];
      const dt = x && new Date(j, m - 1, d), w = x && num(x[7]);
      if (!x || dt.getMonth() !== m - 1 || dt.getDate() !== d || ymd(dt) > today() || w < 40 || w > 200) fout.push(regel); else goed[ymd(dt)] = w;
    }
    return { goed, fout };
  }
  function plakken() {
    openSheet(`<div class="sheet-head"><button class="icon" data-close aria-label="Sluiten">✕</button><h2>Oude wegingen plakken</h2></div>
      <div class="sheet-body"><div class="card"><p class="muted" style="margin:0 0 10px">Eén weging per regel, bijvoorbeeld <b>15-1-2026;80,0</b></p>
        <textarea id="pmTekst" rows="9" style="width:100%"></textarea><p id="pmZie" class="muted" style="white-space:pre-line"></p>
        <button class="primary addbig" id="pmOk" disabled>Toevoegen</button></div></div>`);
    let r;
    $('#pmTekst').oninput = e => {
      r = ontleed(e.target.value); const n = Object.keys(r.goed).length;
      $('#pmZie').textContent = `${n} ${n === 1 ? 'weging' : 'wegingen'} herkend.${r.fout.length ? `\nNiet herkend:\n${r.fout.slice(0, 8).join('\n')}${r.fout.length > 8 ? '\n…' : ''}` : ''}`;
      $('#pmOk').disabled = !n;
    };
    $('#pmOk').onclick = () => {
      const dubbel = Object.keys(r.goed).filter(d => P.metingen[d]?.gewicht != null && P.metingen[d].gewicht !== r.goed[d]);
      const over = !dubbel.length || confirm(`Voor ${dubbel.length} ${dubbel.length === 1 ? 'dag' : 'dagen'} staat er al een ander gewicht. Overschrijven?\n\nKies Annuleren om die dagen te laten staan.`);
      if (!wijzig(p => { for (const d in r.goed) if (over || !dubbel.includes(d)) p.metingen[d] = { ...p.metingen[d], gewicht: r.goed[d] }; })) return;
      sync(); closeAll(); setTimeout(render, 60); toast('Wegingen toegevoegd');
    };
  }
  function exporteer() {
    const rij = d => [d, ...VELDEN.map(([k]) => P.metingen[d][k] ?? '')].map(nl).join(';');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + ['datum', ...VELDEN.map(v => v[3])].join(';') + '\r\n' + Object.keys(P.metingen).sort().map(rij).join('\r\n')], { type: 'text/csv' }));
    a.download = `nutrilog-metingen-${today()}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- versturen ----------
  let toegang = null; // toegangstoken, alleen in het geheugen
  class Afgewezen extends Error { }
  async function vraagToken(soort, inhoud, y = P.sync) {
    const r = await fetch(`${y.url}/auth/v1/token?grant_type=${soort}`, { method: 'POST', headers: { apikey: y.sleutel, 'Content-Type': 'application/json' },
      body: JSON.stringify(inhoud), signal: AbortSignal.timeout(15000) });
    if (r.status >= 400 && r.status < 500 && r.status !== 429) throw new Afgewezen();
    if (!r.ok) throw new Error('status ' + r.status);
    const j = await r.json();
    toegang = { token: j.access_token, tot: Date.now() + (j.expires_in - 60) * 1000 };
    return j.refresh_token;
  }
  // Geeft een foutmelding terug, of '' als het gelukt is. Het wachtwoord wordt nergens bewaard.
  async function inloggen(url, sleutel, email, wachtwoord) {
    let u; try { u = new URL(url.trim()); } catch { return 'Het Supabase-adres klopt niet'; }
    sleutel = sleutel.trim(); email = email.trim();
    if (u.protocol !== 'https:') return 'Het adres moet met https beginnen';
    if (geheim(sleutel)) return 'Dit is een geheime sleutel. Gebruik de publieke (publishable) sleutel.';
    if (!sleutel || !email || !wachtwoord) return 'Vul alle velden in';
    const y = { url: u.origin, sleutel };
    try {
      const refresh = await vraagToken('password', { email, password: wachtwoord }, y);
      const anders = y.url !== P.sync.url || email !== P.sync.email;
      wijzig(p => { p.sync = { ...p.sync, ...y, email, refresh, fout: null, ...(anders ? { verzonden: {}, laatst: null } : {}) }; });
      return '';
    } catch (e) { return e instanceof Afgewezen ? 'Inloggen mislukt. Controleer sleutel, e-mail en wachtwoord.' : 'Geen verbinding met Supabase'; }
  }
  async function token() {
    if (toegang && toegang.tot > Date.now()) return toegang.token;
    P = lees();
    const refresh = await vraagToken('refresh_token', { refresh_token: P.sync.refresh });
    wijzig(p => { p.sync.refresh = refresh; });
    return toegang.token;
  }
  async function api(methode, pad, inhoud) {
    const r = await fetch(`${P.sync.url}/rest/v1/${pad}`, { method: methode, body: inhoud && JSON.stringify(inhoud), signal: AbortSignal.timeout(20000),
      headers: { apikey: P.sync.sleutel, Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' } });
    if (r.status === 401) toegang = null;
    if (!r.ok) throw new Error('status ' + r.status);
  }
  const verstuur = (tabel, rijen) => api('POST', `${tabel}?on_conflict=user_id,datum`, rijen);
  const verwijder = (tabel, dagen) => api('DELETE', `${tabel}?datum=in.(${dagen.join(',')})`);

  function huidig() {
    const metingen = {}, voeding_dag = {}, rond = v => Math.max(0, r1(v));
    for (const d in P.metingen) metingen[d] = Object.fromEntries(VELDEN.map(([k, , , kolom]) => [kolom, P.metingen[d][k] ?? null]));
    for (const d in S.diary) if (/^\d{4}-\d\d-\d\d$/.test(d) && S.diary[d]?.length) {
      const t = totals(d);
      voeding_dag[d] = { kcal: rond(t.kcal), eiwit_g: rond(t.p), koolhydraten_g: rond(t.c), vet_g: rond(t.f), water_ml: Math.round(S.water[d] || 0) || null, aantal_regels: S.diary[d].length };
    }
    return { metingen, voeding_dag };
  }
  // Vergelijkt met de vorige keer; zo gaan ook achteraf aangepaste maaltijden mee
  function wachtend() {
    const nu = huidig(), uit = { aantal: 0, weg: 0, tabellen: {} };
    for (const t in nu) {
      const was = P.sync.verzonden[t] || {};
      const nieuw = Object.keys(nu[t]).filter(d => was[d] !== JSON.stringify(nu[t][d])), weg = Object.keys(was).filter(d => !nu[t][d]);
      uit.tabellen[t] = { rijen: nu[t], nieuw, weg }; uit.aantal += nieuw.length + weg.length; uit.weg += weg.length;
    }
    uit.teVeelWeg = uit.weg > 5; // bv. na gewiste opslag: niet vanzelf ook in Supabase wissen
    return uit;
  }
  let bezig = null, nogEens = false;
  function sync(zichtbaar = false, veelWeg = false) {
    if (bezig) { nogEens = true; return bezig; }
    bezig = (async () => {
      do { nogEens = false; await ronde(zichtbaar, veelWeg); } while (nogEens);
    })().finally(() => { bezig = null; status(); });
    return bezig;
  }
  async function ronde(zichtbaar, veelWeg) {
    if (!P.aan || !P.sync.refresh || (!navigator.onLine && !zichtbaar)) return;
    try {
      const w = wachtend(), doen = w.aantal - (w.teVeelWeg && !veelWeg ? w.weg : 0);
      for (const [t, { rijen, nieuw, weg }] of Object.entries(w.tabellen)) {
        for (let i = 0; i < nieuw.length; i += 200) {
          const deel = nieuw.slice(i, i + 200), tijd = new Date().toISOString();
          await verstuur(t, deel.map(d => ({ datum: d, ...rijen[d], bijgewerkt_op: tijd })));
          wijzig(p => { const z = p.sync.verzonden[t] ||= {}; for (const d of deel) z[d] = JSON.stringify(rijen[d]); });
        }
        if (weg.length && (!w.teVeelWeg || veelWeg)) for (let i = 0; i < weg.length; i += 100) {
          const deel = weg.slice(i, i + 100);
          await verwijder(t, deel);
          wijzig(p => { for (const d of deel) delete p.sync.verzonden[t][d]; });
        }
      }
      wijzig(p => { if (doen) p.sync.laatst = Date.now(); p.sync.fout = w.teVeelWeg && !veelWeg ? 'Er ontbreken opvallend veel dagen op deze telefoon; die zijn in Supabase blijven staan.' : null; });
    } catch (e) {
      const inlogWeg = e instanceof Afgewezen;
      wijzig(p => { if (inlogWeg) p.sync.refresh = ''; p.sync.fout = inlogWeg ? 'Je inlog is verlopen.' : navigator.onLine ? `Versturen lukte niet (${e.message}). NutriLog probeert het later opnieuw.` : 'Geen internet. NutriLog probeert het later opnieuw.'; });
      if (inlogWeg) toegang = null;
    }
  }

  // ---------- start ----------
  function aanzetten() {
    if (location.hash !== '#persoonlijk') return;
    history.replaceState(history.state, '', location.pathname + location.search);
    if (P.aan || !confirm('Persoonlijke stand aanzetten op deze telefoon?\n\nNutriLog vraagt dan elke ochtend je gewicht en op woensdag je maten.')) return;
    wijzig(p => { p.aan = true; }); kans = true; toast('Persoonlijke stand staat aan'); render();
  }
  addEventListener('hashchange', aanzetten);
  addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && P.aan) { kans = true; vraag(); sync(); } });
  setTimeout(() => { aanzetten(); if (!P.aan) return; if (tab === 'settings') render(); vraag(); sync(); }, 0);
  return { vraag, instellingen };
})();
