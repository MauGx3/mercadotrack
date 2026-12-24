#!/usr/bin/env node

function fail(message, exitCode = 1) {
  process.stderr.write(`${message}\n`);
  process.exitCode = exitCode;
}

async function main(args) {
  const id = Number(args[0]);
  if (args.length !== 1 || !/^[1-9][0-9]*$/.test(args[0]) || !Number.isSafeInteger(id)) {
    fail('Uso: node --no-warnings bin/export.mjs ID', 2);
    return;
  }

  // DatabaseSync's readOnly option arrived in 22.12.0 and 23.2.0. Older versions
  // ignore it silently and would open the database for writing.
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) {
    fail('Use Node.js 22.12 ou superior (23.2 ou superior na linha 23) para exportar.');
    return;
  }

  try {
    const { readHistory } = await import('../lib/export-history.mjs');
    const history = readHistory(id);
    if (history === null) {
      fail('Item não encontrado. Confira o ID na lista.');
      return;
    }

    process.stdout.write(`${JSON.stringify(history)}\n`);
  } catch {
    fail('Não foi possível exportar o histórico. Verifique o banco e MT_DB.');
  }
}

await main(process.argv.slice(2));
