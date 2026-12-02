# Carpark Finder

A mobile-first web app for finding a Singapore HDB carpark that probably has space when you arrive. Search a destination and get a ranked list of nearby carparks, each labelled **Likely**, **Risky** or **Unlikely**. Probably-full carparks sink to the bottom and the rest sort by distance.

No dependencies. Needs Node 22.13 or newer (it uses the built-in `node:sqlite`, which needs no flag from that version).

## Run it

```
npm start
```

Open http://127.0.0.1:3000. The server also records a snapshot of every carpark every 15 minutes into `data/carparks.db`. Predictions improve as that history builds up.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Interface to bind. Set `0.0.0.0` to reach it from a phone on your network. "Use my location" needs HTTPS (or localhost), so over plain HTTP on a LAN address only search works |
| `DB_PATH` | `data/carparks.db` | SQLite file for snapshots |
| `RECORD_INTERVAL_MIN` | `15` | Minutes between snapshots |
| `RECORD` | on | Set to `0` to run without the recorder |

Run only the recorder (for example on a small always-on machine): `npm run record`.

## How the prediction works

Each carpark's tier comes from its own data, not from traffic:

1. **Trend:** lots gained or lost per minute over the last 45 minutes of recorded snapshots plus the live reading.
2. **History:** the average lots at the same Singapore weekday and hour over the last 14 days, used once at least 3 distinct days have been recorded. Readings less than 10 minutes apart are ignored for the trend, and snapshots older than 15 days are deleted automatically.
3. **Horizon:** for Now, the live count is used. For 15 and 30 minutes ahead, the trend is extended and blended with history (history weight rises to 50% at 30 minutes).
4. **Tier:** Unlikely under 3 expected lots, Risky under 10, otherwise Likely. These use absolute counts, since a driver needs one space, not a share of the carpark.

Whether this predicts well is unproven. Compare recorded history against what actually happened before relying on it.

## Data and limits

- Live lots: `api.data.gov.sg/v1/transport/carpark-availability` (no key). This is a v1 endpoint with no announced replacement, so it could change.
- Carpark locations: the HDB Carpark Information dataset, converted from SVY21 coordinates.
- Search: HDB addresses first, then OpenStreetMap Nominatim (one request per second, cached). Postal codes resolve only to the area.
- HDB carparks only. LTA DataMall (malls, URA) needs a free key and is not wired in yet.

## Tests

```
npm test
```

## Attribution

Carpark data from data.gov.sg, made available under the [Singapore Open Data Licence version 1.0](https://data.gov.sg/open-data-licence). Not endorsed by any government agency. Search uses OpenStreetMap data, © OpenStreetMap contributors (ODbL).

## Licence

MIT
