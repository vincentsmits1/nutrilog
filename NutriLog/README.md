# NutriLog – calorie- & eiwittracker voor je Android-telefoon

Een web-app die je op je beginscherm zet en die daarna werkt als een gewone app, ook offline.
Alle gegevens staan **alleen op je telefoon**. Onbekende barcodes worden opgezocht in Open Food Facts.

De app staat in de map `nutrilog/` (7 bestanden):
`index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png`

## Online zetten met GitHub Pages (eenmalig, ~5 minuten)
1. Log in op https://github.com (of maak een gratis account).
2. Klik rechtsboven op **+ → New repository**. Naam bijv. `nutrilog`, zet hem op **Public**, klik **Create repository**.
3. Klik op **uploading an existing file**, sleep de 7 bestanden uit de map `nutrilog/` erin (de bestanden zelf, niet de map) en klik **Commit changes**.
4. Ga naar **Settings → Pages**. Kies bij *Source* **Deploy from a branch**, branch **main**, map **/ (root)**, klik **Save**.
5. Na 1-2 minuten staat de app op `https://<jouw-gebruikersnaam>.github.io/nutrilog/`.

> Je gegevens komen níet op GitHub: daar staat alleen de app zelf. Je dagboek blijft op je telefoon.

## Installeren op je telefoon
1. Open het adres in **Chrome** op je Android-telefoon.
2. Tik op **⋮ → App installeren** (of *Toevoegen aan startscherm*).
3. Open NutriLog vanaf je beginscherm, tik op **📷 Scannen** en sta de camera toe.

## Updaten
Nieuwe versie? Upload de gewijzigde bestanden opnieuw in je GitHub-repository (zelfde namen → overschrijven).
De app haalt de nieuwe versie automatisch op zodra je telefoon online is.

## Gebruik in het kort
- **Scannen**: barcode in het kader → hoeveelheid kiezen (de app onthoudt je vorige hoeveelheid) → *Toevoegen*. 🔦 voor de zaklamp.
- **⚡ Snel**: favorieten (★), vaak gegeten bij die maaltijd en recent. Tik op **+** om in één tik toe te voegen.
- **↺ Zelfde als gisteren** onder een maaltijd kopieert die maaltijd van gisteren.
- **💧** + / − per glas (glasgrootte instelbaar).
- **Week**: gemiddelde kcal en eiwit, hoeveel dagen je je eiwitdoel haalde, water.
- **Instellingen**: gewicht × eiwit per kg = eiwitdoel; calorieën berekenen; **Back-up maken** (bewaar het bestand bijv. in Google Drive).

## Lokaal testen op de PC
```
python -m http.server 5174 --directory nutrilog
```
en open http://localhost:5174 (de camera werkt alleen op localhost of https).
