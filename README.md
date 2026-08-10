# SkyTransit

Webes, mobilbarát Nap/Hold repülőgép-tranzit előrejelző.

## Mit tud?

- GPS pozíció a böngészőből.
- Élő repülőgép-adat az ADSB.lol API-ból.
- Nap és Hold azimut/magasság az Astronomy Engine segítségével.
- A repülőgépek rövid távú pálya-extrapolációja ground speed + track + vertical rate alapján.
- 3D WGS84/ECEF -> lokális ENU átszámítás, majd szögeltérés a Nap/Hold középpontjától.
- 0,1 másodperces finomítás a legjobb tranzit-idő körül.
- Találat / közeli jelölt lista, visszaszámláló, hangriasztás.
- Állítható keresési sugár, előrejelzési idő, találati ráhagyás, frissítési periódus.
- PWA manifest, mobilon kezdőképernyőre tehető (HTTPS-en).

## Indítás

Node.js 18+ szükséges. Nincs npm függőség.

```bash
npm start
```

Ezután: `http://localhost:8787`

A GPS böngészőben localhoston működik. Internetes telepítésnél HTTPS kötelező a geolocation miatt.

## Élő adat

A szerver proxyzza ezt a nyílt végpontot:

`https://api.adsb.lol/v2/lat/{lat}/lon/{lon}/dist/{radius}`

A proxy azért van, hogy a böngészős CORS ne legyen gond, és később könnyű legyen API-kulcsot vagy másik szolgáltatót bekötni.

## Pontossági megjegyzés

Ez fotós/megfigyelő előrejelző, nem légiforgalmi eszköz. A rövid távú jóslat egyenes pályát feltételez. Forduló, szél, ADS-B késés vagy pontatlan/missing track/vertical-rate miatt a tényleges tranzit eltolódhat. A legjobb találatok tipikusan az esemény előtti utolsó 30-90 másodpercben erősödnek meg.

## Telepítés publikus URL-re

Bármely Node.js host jó (Render, Railway, Fly.io, VPS, saját NAS). Start command: `npm start`, port: a host által adott `PORT` env változó automatikusan támogatott.

## Források / licencek

- ADSB.lol adatok: ODbL; használat előtt a szolgáltató aktuális feltételeit ellenőrizd.
- Astronomy Engine: MIT.
- SkyTransit appkód: saját projektalap, szabadon továbbfejleszthető személyes használatra.
