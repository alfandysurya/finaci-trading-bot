// Runs web/js/scan.js on a snapshot and prints JSON for test_web_export.py to compare.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [, , scanPath, snapPath] = process.argv;
const { runScan } = await import(pathToFileURL(scanPath).href);
const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
const p = snap.config.profiles[snap.reference.profile];
const res = runScan(snap, { toggles: p.toggles, weights: p.weights }, snap.config.start_equity);
console.log(JSON.stringify({
  blend: Object.fromEntries(res.ranked.map((r) => [r.ticker, r.blend])),
  rejected: res.rejected,
  top: res.picks.map((r) => ({ ticker: r.ticker, stop: r.stop, value: r.size.value, status: r.status,
    reasons: r.why.map(([t, v]) => `${t} ${Math.round(v)}`) })),
}));
