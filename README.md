# NutriLog – calorie- & macrotracker voor je Android-telefoon

Een web-app die je op je beginscherm zet en die daarna werkt als een gewone app, ook offline.
Alle gegevens staan **alleen op je telefoon**. Onbekende barcodes worden opgezocht in Open Food Facts.

**Live:** https://vincentsmits1.github.io/nutrilog/

## Bestanden
- App: `index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png`
- `NutriLog/` – doorverwijzing van het oude adres (`/nutrilog/NutriLog/`) naar het nieuwe

> Je gegevens komen níet op GitHub: daar staat alleen de app zelf. Je dagboek blijft op je telefoon.

## Updaten
Deze map is gekoppeld aan de GitHub-repository `vincentsmits1/nutrilog`. Na een wijziging:
```
git add -A
git commit -m "beschrijving"
git push
```
GitHub Pages zet de nieuwe versie binnen 1-2 minuten online; de app haalt hem op zodra de telefoon online is.

## Installeren op je telefoon
1. Open het adres in **Chrome** op je Android-telefoon (niet DuckDuckGo: daar werkt de scanner niet).
2. Tik op **⋮ → App installeren**.
3. Open NutriLog vanaf je beginscherm, tik op **📷 Scannen** en sta de camera toe.

## Gebruik in het kort
- **Scannen**: barcode in het kader → hoeveelheid kiezen (de app onthoudt je vorige hoeveelheid) → *Toevoegen*. 🔦 voor de zaklamp.
- **⚡ Snel**: favorieten (★), vaak gegeten bij die maaltijd en recent. Tik op **+** om in één tik toe te voegen.
- **↺ Zelfde als gisteren** onder een maaltijd kopieert die maaltijd van gisteren.
- **💧** + / − per glas (glasgrootte instelbaar).
- **Week**: gemiddelde kcal en eiwit, hoeveel dagen je je eiwitdoel haalde, water.
- **Instellingen**: doelen voor kcal, eiwit, koolhydraten en vet (gram); calorieën berekenen; **Back-up maken**.

## Productdatabase (offline)
- `data/off.json` – Nederlandse en Belgische producten met barcode uit **Open Food Facts** (ODbL), gebouwd met `node tools/build-off.js`.
- `data/nevo.json` – basisproducten, **gebaseerd op gegevens van NEVO-online versie 2025/9.0, RIVM, Bilthoven**. Waarden ongewijzigd overgenomen (alleen kcal, eiwit, koolhydraten, vet, vezels, suikers), gebouwd met `node tools/build-nevo.js` uit het RIVM-bestand in `nevo/` (niet in de repository). Producten die je in de app zelf aanpast worden eigen producten.
- `data/milieu.json` – CO₂ per NEVO-product uit de **RIVM Database milieubelasting voedingsmiddelen 2024** (CC BY 4.0, tot en met consumptie)
  en referentiewaarden per geslacht/leeftijd uit **RIVM-rapport 2024-0101** (Tabel C.1.a/b). Gebouwd met `node tools/build-milieu.js`
  uit de bestanden in `milieu/src/` (niet in de repository). Zie `milieu/referentie-rivm-2024-0101.md`.
- Nieuwe versie van een bestand? Verhoog `?v=` in `DB_FILES` in `app.js`, dan downloaden telefoons hem opnieuw.

## Lokaal testen op de PC
```
node --test tools/app.test.js tools/sw.test.js
python -m http.server 5176
```
en open http://localhost:5176 (de camera werkt alleen op localhost of https).
