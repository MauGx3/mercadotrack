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

  const majorVersion = Number(process.versions.node.split('.')[0]);
  if (majorVersion < 24) {
    fail('Use Node.js 24 ou superior para exportar.');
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
