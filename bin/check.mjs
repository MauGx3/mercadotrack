#!/usr/bin/env node
/**
 * One-shot check of every tracked item. Meant for cron:
 *
 *   0 * * * * cd /path/to/mercadotrack && /usr/bin/env node bin/check.mjs >> data/check.log 2>&1
 */

import { runOnce, state, stopAndExit } from '../lib/poller.mjs';
import { closeBrowser, pendingRefresh } from '../lib/sources/index.mjs';
import { config } from '../lib/config.mjs';
import { limits, withTimeout } from '../lib/util.mjs';

const brl = (v) =>
  v == null ? '—' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);

const stamp = () => new Date().toLocaleString('pt-BR');

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => {
    console.log(`[${stamp()}] interrompido, encerrando…`);
    stopAndExit(code);
  });
}

console.log(`[${stamp()}] checando itens (fonte: ${config.source})…`);

const res = await runOnce({ notifyUser: true });

if (res.skipped) {
  console.log(`[${stamp()}] pulado: ${res.reason}`);
} else {
  for (const r of res.results ?? []) {
    if (r.ok) {
      const alerts = r.alerts.length ? `  ⚡ ${r.alerts.map((a) => a.kind).join(', ')}` : '';
      console.log(`  ✓ ${r.title} — ${brl(r.snapshot.price)}${alerts}`);
    } else {
      console.log(`  ✗ ${r.title} — ${r.error}${r.disabled ? ' (desativado)' : ''}`);
    }
  }
  console.log(
    `[${stamp()}] ${res.ok}/${res.total} ok, ${res.failed} falhas, ${res.alerts} alertas, ` +
      `${(state.lastRunMs / 1000).toFixed(1)}s`
  );
}

await closeBrowser();

// process.exit() would kill a token refresh that is still in flight and could
// lose the rotated refresh token, so give it a last, bounded chance to land:
// 75 s, which with the 15 s already waited makes the 90 s (the item limit) it had before.
const refresh = pendingRefresh();
if (refresh) {
  console.log(`[${stamp()}] aguardando a renovação do token da API…`);
  await withTimeout(refresh, limits.refreshExitMs, 'renovação do token').catch((err) =>
    console.warn(`[${stamp()}] token não renovado: ${err.message}`)
  );
}

process.exit(res.failed > 0 && res.ok === 0 ? 1 : 0);
