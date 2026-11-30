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

## Lokaal testen op de PC
```
python -m http.server 5176
```
en open http://localhost:5176 (de camera werkt alleen op localhost of https).
