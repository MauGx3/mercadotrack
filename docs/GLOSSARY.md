# Glossary

Domain terms as the code uses them. This file defines vocabulary only; it adds no
requirements. Where a term has a fuller owner, follow the link.

| Term | Meaning | Source |
|---|---|---|
| Item | A tracked Mercado Livre listing (`items` table), identified by `ml_id`. | `lib/db.mjs`, [Data model](DATA-MODEL.md) |
| Snapshot | One recorded observation of an item's price and availability at a time (`snapshots` table). The history cannot be regenerated. | `lib/db.mjs`, [Data model](DATA-MODEL.md) |
| Source | The adapter that fetches a snapshot: `api` (official API, needs credentials) or `browser` (Playwright scraper). | `lib/sources/index.mjs`, [Sources](SOURCES.md) |
| Poll cycle | One pass over all active items, run by `runOnce()`. | `lib/poller.mjs` |
| Error streak | Consecutive failed checks for an item. At `maxErrorStreak` (default 8) the item is deactivated. | `lib/poller.mjs`, `lib/config.mjs` |
| Alert kinds | `new_low`, `target`, `drop`, `back_in`. | [Alerts](ALERTS.md), `lib/alerts.mjs` |
| Cooldown | Minimum gap between repeats of the same alert kind per item (`alertCooldownHours`, default 12). | `lib/alerts.mjs`, `lib/config.mjs` |
| Target price | A per-item price at or below which the `target` alert fires (`target_price`). | `lib/alerts.mjs` |
| Drop percentage | A per-item minimum fall versus the previous snapshot that fires `drop` (`drop_pct`). | `lib/alerts.mjs` |
| Median | The median of an item's recorded positive prices, computed in JavaScript. | `lib/db.mjs` (`medianPrice`) |
| Deal score | How far today's price sits below the median, as a percentage clamped to -100..100. | `server.mjs` (`withStats`) |
