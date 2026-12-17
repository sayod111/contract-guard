import { realpathSync, lstatSync, openSync, fstatSync, readSync, closeSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze } from './guard.mjs';

// Only a synthetic regular file in a trusted, stationary checkout. No subprocess or network.
function input() {
  const path = process.env.CONTRACT_GUARD_FIXTURE || '';
  if (path.length > 240 || !path.endsWith('.json')) throw Error();
  let file = realpathSync(process.env.GITHUB_WORKSPACE);
  for (const part of path.split('/')) {
    if (!/^[A-Za-z0-9_][a-zA-Z0-9._-]{0,79}$/.test(part)) throw Error();
    file = join(file, part);
    if (lstatSync(file).isSymbolicLink()) throw Error();
  }
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw Error();
  const fd = openSync(file, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 65536 || info.nlink !== 1) throw Error();
    const buf = Buffer.alloc(info.size + 1);
    let at = 0;
    while (at < buf.length) {
      const n = readSync(fd, buf, at, buf.length-at, at);
      if (!n) break;
      at += n;
    }
    if (at !== info.size) throw Error();
    return new TextDecoder('utf-8', {fatal:true}).decode(buf.subarray(0,at));
  } finally { closeSync(fd); }
}
let report;
try { report = analyze(input(), {ci:true}); }
catch { report = {status:'INVALID', findings:[{code:'FIXTURE_NOT_ACCEPTED',event:0}]}; }
const {status,findings,checks} = report;
const lines = ['### Contract Guard · ' + status];
if (checks) lines.push('Trace ' + checks.observed + ' / Final ' + checks.expected);
for (const f of findings.slice(0,12)) lines.push('- ' + (f.event || 'Fixture') + ' · ' + f.code);
if (findings.length > 12) lines.push('More findings available using the offline CLI.');
const summary = lines.join('\n') + '\n';
console.log(summary);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'verdict=' + status + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
process.exitCode = status === 'PASS' ? 0 : status === 'INVALID' ? 2 : 1;
