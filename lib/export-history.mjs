import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = resolve(
  process.env.MT_DB || new URL('../data/mercado.db', import.meta.url).pathname
);

export function readHistory(itemId) {
  // Opening independently avoids the schema initialization in db.mjs.
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT items.id AS item_id, items.currency,
             snapshots.id AS snapshot_id, snapshots.ts, snapshots.price,
             snapshots.list_price, snapshots.available, snapshots.free_shipping,
             snapshots.rating, snapshots.reviews, snapshots.source
      FROM items
      LEFT JOIN snapshots ON snapshots.item_id = items.id
      WHERE items.id = ?
      ORDER BY snapshots.ts ASC, snapshots.id ASC
    `).all(itemId);

    const first = rows[0];
    if (!first) return null;

    return {
      item: { id: first.item_id, currency: first.currency },
      snapshots: rows.filter((row) => row.snapshot_id !== null).map((row) => ({
        id: row.snapshot_id,
        ts: row.ts,
        price: row.price,
        list_price: row.list_price,
        available: row.available,
        free_shipping: row.free_shipping,
        rating: row.rating,
        reviews: row.reviews,
        source: row.source,
      })),
    };
  } finally {
    db.close();
  }
}
