# kijk-uit-data

Netherlands road tiles for [Kijk Uit](https://kijk-uit.vercel.app), published at https://babug01.github.io/kijk-uit-data/.

- `.github/workflows/tiles.yml` downloads the Geofabrik Netherlands extract monthly, keeps roads, cycle paths and rail (`osmium tags-filter`), and runs `build/build-tiles.mjs`.
- Tiles: `v1/t/{x}_{y}.json`, grid 0.03° lon × 0.02° lat (x = floor(lon / 0.03), y = floor(lat / 0.02)). `v1/meta.json` lists all tiles and the coverage box.
- Tile format v1: `n`/`a`/`o` = node id / lat×1e7 / lon×1e7, delta-encoded and sorted by id; `t` = `[nodeIndex, tags]`; `w` = `[wayId, [nodeIndex…], tags]`. Only the tags the app uses are kept.

Test: `node --test build/build-tiles.test.mjs`

## License

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/). The tiles are a derived database under the same license. Build scripts: MIT.
