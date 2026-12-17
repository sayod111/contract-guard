#!/usr/bin/env node
import { open } from 'node:fs/promises';
import { analyze, examples } from './guard.mjs';

const help = [
  'Usage   node cli.mjs [--ci] <fixture.json | ->',
  '        node cli.mjs --example <1..' + examples.length + '>',
  'Supply one UTF-8 synthetic subscription trace, up to 64 KiB.',
  'Use --ci to require handler observations and a final expectation.',
  'Never use production webhooks, credentials or personal data.',
  'Exit    0 PASS, 1 FAIL/HOLD, 2 INVALID or input error.'
].join('\n');

async function boundedText(path) {
  const limit = 65536;
  const handle = path === '-' ? null : await open(path, 'r');
  try {
    if (handle) {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error();
    }
    const source = handle ? handle.createReadStream({ autoClose: false, highWaterMark: 8192 }) : process.stdin;
    const chunks = [];
    let size = 0;
    for await (const data of source) {
      size += data.length;
      if (size > limit) throw new Error();
      chunks.push(data);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } finally {
    if (handle) await handle.close();
  }
}

const args = process.argv.slice(2);
const ci = args[0] === '--ci';
if (ci) args.shift();
if (!ci && args.length === 1 && ['-h', '--help'].includes(args[0])) {
  console.log(help);
} else if (!ci && args.length === 2 && args[0] === '--example' && /^[1-9]$/.test(args[1]) && examples[Number(args[1]) - 1]) {
  console.log(JSON.stringify(examples[Number(args[1]) - 1].input, null, 2));
} else if (args.length === 1 && (!args[0].startsWith('-') || args[0] === '-')) {
  try {
    const report = analyze(await boundedText(args[0]), { ci });
    console.log(JSON.stringify(report));
    process.exitCode = report.status === 'PASS' ? 0 : report.status === 'INVALID' ? 2 : 1;
  } catch {
    const report = analyze('');
    report.findings[0].code = 'INPUT_UNREADABLE_OR_OVERSIZE';
    console.log(JSON.stringify(report));
    process.exitCode = 2;
  }
} else {
  console.error(help);
  process.exitCode = 2;
}
