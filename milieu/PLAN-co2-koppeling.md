# Plan: CO₂ van merkproducten correct berekenen

**Doel:** dagtotalen die op productgroep-niveau kloppen (zoals het RIVM aanraadt). Niet perfect per product,
wel zonder grove fouten (Pringles → Yakult, droge pasta als gekookte pasta).

**Aanpak:** merkproducten krijgen via hun Open Food Facts-categorie het gemiddelde van de juiste RIVM-productgroep;
voor een paar categorieën waar het verschil groot is (droge pasta, rijst, havermout e.d.) een specifiek RIVM-product.
Het koppelen op naam vervalt (bron van de fouten). Basisproducten (NEVO) blijven zoals nu.

| # | Stap | Wie | Kosten Claude-limiet |
|---|------|-----|----------------------|
| 1 | Open Food Facts-lijst opnieuw downloaden (~1,5 GB, streamen) en per product de categorieën bewaren; `koppelen/categorieen.csv` maken met de ~300 meest voorkomende categorieën (+ aantal producten, voorbeeldnamen, gemiddelde kcal/eiwit/koolh/vet) | Claude | laag (vooral wachttijd) |
| 2 | Opdracht `koppelen/PROMPT.md` aanpassen voor categorieën | Claude | laag |
| 3 | Categorieën koppelen aan RIVM-productgroep (`G:…`) of specifiek RIVM-product; ~300 regels, past in één antwoord → `koppelen/resultaat-categorieen.csv` | **Andere AI** (ChatGPT/Gemini/claude.ai), gestart door jou | geen |
| 4 | Resultaat inlezen en controleren: bestaan de codes, past de groep bij de gemiddelde voedingswaarden van de categorie? Afwijkers markeren | Claude | laag |
| 5 | Twijfelgevallen uit stap 4 laten herzien | **Andere AI** | geen |
| 6 | `data/off.json` opnieuw bouwen met per product de RIVM-groep/code; naamkoppeling uit de app halen | Claude | middel |
| 7 | Test op dezelfde 1.000 producten (500 populairste + 500 willekeurig): % in de juiste productgroep, % geschat; steekproef van 50 laten beoordelen | Claude + **andere AI** (steekproef beoordelen) | laag |
| 8 | Uitslag laten zien → bij akkoord online zetten + update-melding | Claude + jij | laag |

**Wanneer:** stap 1–2 kunnen nu al (weinig limiet). Stap 3 doe jij met de andere AI. Stap 4–8 zodra de Claude-limiet weer is aangevuld.

**Tot die tijd:** de live versie (1.6.1) werkt; CO₂ van een deel van de merkproducten is onnauwkeurig.
