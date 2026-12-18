import { readFileSync } from 'node:fs';
const log = readFileSync(process.argv[2] ?? 'C:/Users/saipeng/AppData/Roaming/Trae CN/ModularData/ai-agent/command-execution/baabf9e5fb865e4d070ebf1ce128c82c/output.log', 'utf8');
const rows = log.split(/\r?\n/).filter((line) => /error TS(2339|2694)/.test(line));
console.log('rows:', rows.length);
const shapes = new Map();
rows.forEach((row) => {
  const msg = row.replace(/^.*?: error TS\d+: /u, '').replace(/'[^']*'/gu, "'X'").replace(/"[^"]*"/gu, '"X"').slice(0, 90);
  shapes.set(msg, (shapes.get(msg) ?? 0) + 1);
});
[...shapes.entries()].sort((a, b) => b[1] - a[1]).forEach(([msg, n]) => console.log(`${n}x ${msg}`));
