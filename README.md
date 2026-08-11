# SkyTransit V5 Pro

SkyTransit V5 Pro is a mobile-first web app for predicting short-term aircraft transits across the Moon or Sun using live ADS-B data and the observer's GPS position.

## Included

- Moon / Sun / automatic target mode
- Live ADS-B aircraft feed through ADSB.lol
- Sun and Moon horizontal coordinates with Astronomy Engine
- Animated sky dial and transit-sphere visualization
- Live Leaflet / OpenStreetMap radar with aircraft and projected tracks
- Perfect Spot estimate: suggested movement direction/distance for a more central transit
- Photo Pro settings: focal length, sensor size, estimated apparent aircraft size and frame coverage
- 0-100 intelligence score based on alignment, elevation, ADS-B freshness, range, trajectory stability and weather
- Open-Meteo cloud cover, visibility and wind integration
- Saved photo spots using browser local storage
- Transit history using browser local storage
- Sound alert for imminent predicted hits

## Important

Aircraft movement is extrapolated from the latest ADS-B position, ground speed, track and vertical rate. Turns, wind, delayed ADS-B messages, missing data and GPS error can move the real transit away from the predicted line. Perfect Spot is therefore an estimate, not a surveying-grade position.

Never observe or photograph the Sun through optical equipment without a proper certified solar filter intended for the equipment being used.

## Run locally

Requires Node.js 18+.

```bash
npm start
```

Open `http://localhost:8787`.

## Render deployment

Use a Render **Web Service**.

- Language: Node
- Build command: `npm install`
- Start command: `npm start`
- Root Directory: blank when these files are in the repository root

The server respects Render's `PORT` environment variable automatically.

## Data sources

- Aircraft: ADSB.lol
- Weather: Open-Meteo
- Astronomy: Astronomy Engine
- Map: Leaflet + OpenStreetMap tiles
