// Contract Guard 1.0 — synthetic subscription traces, no network or persistence.
// Numeric aliases are local to one fixture. No tenant, key or raw payload fields.
const MAX_BYTES = 65536;
const MAX_EVENTS = 128;
const accessValues = ['ACTIVE', 'NONE', 'EXPIRED', 'REVOKED', 'HOLD'];
const kinds = ['captured', 'refunded', 'disputed', 'failed', 'cancel_pending', 'unknown'];
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const natural = n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);
const positive = n => natural(n) && n > 0;
const currency = v => typeof v === 'string' && /^[A-Z]{3}$/.test(v);
const invalid = Symbol();
const requireThat = (ok, code, event = 0) => {
  if (!ok) throw { [invalid]: true, code, event };
};

// JSON.parse alone silently collapses duplicate keys and can round fractional
// amounts to integers. Check the wire grammar before creating the fixture.
function read(text) {
  requireThat(text.length <= MAX_BYTES && new TextEncoder().encode(text).length <= MAX_BYTES, 'BYTE_LIMIT');
  let i = 0;
  const expect = c => requireThat(text[i++] === c, 'JSON_SYNTAX');
  const ws = () => { while (' \r\n\t'.includes(text[i] ?? '!')) ++i; };
  function word() {
    const start = i;
    expect('"');
    while (i < text.length) {
      const char = text[i++];
      if (char === '"') {
        let value;
        try { value = JSON.parse(text.slice(start, i)); }
        catch { requireThat(false, 'JSON_SYNTAX'); }
        requireThat(value.length <= 32, 'STRING_LIMIT');
        return value;
      }
      if (char === '\\') ++i;
    }
    requireThat(false, 'JSON_SYNTAX');
  }
  function value(depth) {
    requireThat(depth <= 4, 'DEPTH_LIMIT');
    ws();
    if (text[i] === '"') return word();
    if (text[i] === '{' || text[i] === '[') {
      const array = text[i++] === '[';
      const obj = array ? [] : Object.create(null);
      const close = array ? ']' : '}';
      ws();
      let count = 0;
      if (text[i] !== close) for (;;) {
        requireThat(++count <= (array ? MAX_EVENTS : 10), array ? 'ARRAY_LIMIT' : 'FIELD_LIMIT');
        if (array) obj.push(value(depth + 1));
        else {
          const key = word();
          requireThat(!own(obj, key), 'DUPLICATE_KEY');
          ws(); expect(':');
          obj[key] = value(depth + 1);
        }
        ws();
        if (text[i] !== ',') break;
        ++i; ws();
      }
      expect(close);
      return obj;
    }
    const start = i;
    while (text[i] >= '0' && text[i] <= '9') ++i;
    requireThat(i > start && i - start <= 16 && (i - start === 1 || text[start] !== '0') &&
      !'.eE'.includes(text[i] ?? '!'), 'INTEGER_REQUIRED');
    const n = Number(text.slice(start, i));
    requireThat(natural(n), 'INTEGER_REQUIRED');
    return n;
  }
  const root = value(0);
  ws();
  requireThat(i === text.length, 'JSON_SYNTAX');
  return root;
}

function shape(o, required, optional = []) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const proto = Object.getPrototypeOf(o);
  if (proto !== null && proto !== Object.prototype) return false;
  const keys = Reflect.ownKeys(o);
  return required.every(k => own(o, k)) && keys.every(k =>
    (required.includes(k) || optional.includes(k)) && own(Object.getOwnPropertyDescriptor(o, k), 'value'));
}
function validState(o) {
  return shape(o, ['access', 'grants', 'renewal']) && accessValues.includes(o.access) &&
    natural(o.grants) && ['OFF', 'UNSPECIFIED'].includes(o.renewal);
}
function check(input) {
  const f = typeof input === 'string' ? read(input) : input;
  requireThat(shape(f, ['version', 'price', 'currency', 'asOf', 'events'], ['observed', 'expected']), 'FIXTURE_FIELDS');
  requireThat(f.version === 1, 'VERSION');
  requireThat(positive(f.price) && currency(f.currency) && natural(f.asOf), 'FIXTURE_TERMS');
  requireThat(Array.isArray(f.events) && f.events.length >= 1 && f.events.length <= MAX_EVENTS, 'EVENT_COUNT');
  if (own(f, 'expected')) requireThat(validState(f.expected), 'EXPECTED_STATE');
  if (own(f, 'observed')) requireThat(Array.isArray(f.observed) && f.observed.length === f.events.length, 'OBSERVED_COUNT');
  for (let i = 0; i < f.events.length; ++i) {
    const e = f.events[i], row = i + 1;
    const base = ['id', 'type', 'payment', 'at'];
    requireThat(own(f.events, i) && shape(e, base, ['amount', 'currency', 'until']) &&
      kinds.includes(e.type) && positive(e.id) && positive(e.payment), 'EVENT_FIELDS', row);
    requireThat(natural(e.at) && e.at <= f.asOf, 'EVENT_TIME', row);
    if (e.type === 'captured' || e.type === 'refunded') {
      base.push('amount', 'currency');
      requireThat(positive(e.amount) && currency(e.currency), 'PAYMENT_FIELDS', row);
    }
    if (e.type === 'captured') {
      base.push('until');
      requireThat(positive(e.until) && e.until > e.at, 'PAID_INTERVAL', row);
    }
    requireThat(shape(e, base), 'EVENT_FIELDS', row);
    if (own(f, 'observed')) requireThat(own(f.observed, i) && validState(f.observed[i]), 'OBSERVED_STATE', row);
  }
  return f;
}

/** Strict parser for a synthetic trace. Throws a redacted TypeError on invalid input. */
export function parseFixture(text) {
  try {
    requireThat(typeof text === 'string', 'TEXT_REQUIRED');
    return check(text);
  } catch (err) {
    throw new TypeError(err?.[invalid] ? err.code : 'INVALID_FIXTURE');
  }
}

function result() {
  return {
    version: 1, status: 'INVALID', access: 'HOLD', grants: 0, renewal: 'UNSPECIFIED',
    counts: { events: 0, duplicates: 0, outOfOrder: 0 }, findings: [], trace: [],
    checks: {
      expected: 'NOT_CHECKED', observed: 'NOT_CHECKED', signature: 'NOT_CHECKED',
      provider: 'NOT_CHECKED', identity: 'NOT_CHECKED', settlement: 'NOT_CHECKED'
    }
  };
}

/** Compare arrival-order observations against a conservative paid-period policy. */
export function analyze(input, { ci = false } = {}) {
  const out = result();
  let f;
  try { f = check(input); }
  catch (err) {
    const known = err?.[invalid];
    out.findings.push({ level: 'ERROR', code: known ? err.code : 'INVALID_FIXTURE', event: known ? err.event : 0 });
    return out;
  }
  const ids = new Map(), payments = new Map(), captures = [];
  let watermark = 0, frozen = false, grants = 0;
  out.counts.events = f.events.length;
  const note = (level, code, event) => out.findings.push({ level, code, event });
  const hold = (code, event, level = 'HOLD') => { frozen = true; note(level, code, event); };
  const orphan = p => !p.captured && (p.refunded || p.cancel_pending);
  const held = () => frozen || Array.from(payments.values()).some(orphan);
  let latest;
  function snapshot(time) {
    const renewal = latest?.cancel_pending ? 'OFF' : 'UNSPECIFIED';
    const access = held() ? 'HOLD' : !latest ? 'NONE' : latest.refunded ? 'REVOKED'
      : time >= latest.captured.until ? 'EXPIRED' : latest.granted ? 'ACTIVE' : 'HOLD';
    return { access, grants, renewal };
  }
  function compare(actual, wanted, checkName, event) {
    const fields = ['access', 'grants', 'renewal'];
    const mismatch = fields.filter(k => actual[k] !== wanted[k]);
    for (const field of mismatch) note('ERROR', (checkName + '_' + field + '_MISMATCH').toUpperCase(), event);
    if (mismatch.length) out.checks[checkName] = 'FAIL';
    else if (out.checks[checkName] !== 'FAIL') out.checks[checkName] = 'PASS';
  }
  function apply(e, row) {
    const money = e.type === 'captured' || e.type === 'refunded';
    const semantics = JSON.stringify([e.type, e.payment, e.at, money ? e.amount : 0,
      money ? e.currency : '', e.type === 'captured' ? e.until : 0]);
    if (ids.has(e.id)) {
      if (ids.get(e.id) !== semantics) {
        hold('MUTATED_EVENT_ID', row, 'ERROR');
        return 'BLOCKED';
      }
      ++out.counts.duplicates;
      note('INFO', 'REDELIVERY', row);
      return 'REPLAY';
    }
    ids.set(e.id, semantics);
    if (e.at < watermark) {
      ++out.counts.outOfOrder;
      note('INFO', 'OUT_OF_ORDER', row);
    }
    watermark = Math.max(watermark, e.at);
    if (!payments.has(e.payment)) payments.set(e.payment, Object.create(null));
    const p = payments.get(e.payment);
    if (p[e.type]) {
      if (p[e.type].semantics !== semantics) {
        hold('CONFLICTING_TRANSACTION', row, 'ERROR');
        return 'BLOCKED';
      }
      ++out.counts.duplicates;
      note('INFO', 'SEMANTIC_REPLAY', row);
      return 'REPLAY';
    }
    p[e.type] = { ...e, semantics, row };
    if (money && e.currency !== f.currency) hold('CURRENCY_MISMATCH', row, 'ERROR');
    if (money && e.amount !== f.price) {
      if (e.type === 'refunded' && e.amount < f.price) hold('PARTIAL_REFUND', row);
      else hold('AMOUNT_MISMATCH', row, 'ERROR');
    }
    if (p.captured && p.failed) hold('PAYMENT_CONFLICT', row);
    if (e.type === 'unknown') hold('RECONCILE_UNKNOWN', row);
    if (e.type === 'disputed') hold('RECONCILE_DISPUTE', row);
    if (p.captured && p.refunded && p.refunded.at < p.captured.at) hold('REFUND_PRECEDES_PAYMENT', row);
    if (p.captured && p.cancel_pending && (p.cancel_pending.at < p.captured.at ||
      p.cancel_pending.at >= p.captured.until)) hold('CANCEL_OUTSIDE_PERIOD', row);
    if (e.type === 'captured') {
      if (captures.some(({ captured: c }) => e.at < c.until && c.at < e.until)) {
        hold('OVERLAPPING_PERIODS', row, 'ERROR');
      }
      if (captures.some(other => (other.cancel_pending && e.at >= other.captured.until) ||
          (p.cancel_pending && other.captured.at >= e.until))) hold('RENEWAL_AFTER_CANCEL', row);
      captures.push(p);
      if (!latest || e.at > latest.captured.at) latest = p;
    }
    if (e.type === 'cancel_pending' && p.captured && latest !== p) hold('RENEWAL_AFTER_CANCEL', row);
    if (orphan(p)) note('INFO', 'AWAITING_CAPTURE', row);
    if (held()) return 'HOLD';
    if (e.type === 'refunded') return 'REVERSE_PERIOD';
    if (e.type === 'cancel_pending') return 'KEEP_PERIOD';
    if (e.type !== 'captured') return 'NO_GRANT';
    if (p.refunded) return 'REVERSED';
    if (e.until <= watermark) return 'STALE';
    ++grants;
    p.granted = true;
    return 'GRANT';
  }
  for (const [i, e] of f.events.entries()) {
    const event = i + 1, decision = apply(e, event);
    const state = snapshot(watermark);
    out.trace.push({ event, decision, ...state });
    if (own(f, 'observed')) compare(state, f.observed[i], 'observed', event);
  }
  for (const p of payments.values()) {
    if (orphan(p)) note('HOLD', 'MISSING_CAPTURE', (p.refunded || p.cancel_pending).row);
  }
  Object.assign(out, snapshot(f.asOf));
  if (out.access === 'HOLD' && !held()) note('HOLD', 'MISSED_GRANT_REVIEW', 0);
  if (own(f, 'expected')) compare(out, f.expected, 'expected', 0);
  if (ci && !own(f, 'expected')) note('ERROR', 'CI_REQUIRES_EXPECTED', 0);
  if (ci && !own(f, 'observed')) note('ERROR', 'CI_REQUIRES_OBSERVED', 0);
  out.status = out.findings.some(x => x.level === 'ERROR') ? 'FAIL'
    : out.findings.some(x => x.level === 'HOLD') ? 'HOLD' : 'PASS';
  return out;
}

const first = { id: 1, type: 'captured', payment: 1, at: 1, until: 31, amount: 2500, currency: 'GBP' };
const cancel = { id: 2, type: 'cancel_pending', payment: 1, at: 10 };
const once = { access: 'ACTIVE', grants: 1, renewal: 'UNSPECIFIED' };
const terms = { version: 1, asOf: 20, price: 2500, currency: 'GBP' };
export const examples = [
  { name: 'Cancellation preserves paid access', input: {
    ...terms, events: [{ ...first }, { ...cancel }],
    observed: [{ ...once }, { ...once, renewal: 'OFF' }], expected: { ...once, renewal: 'OFF' }
  } },
  { name: 'Catch a duplicate grant in a handler', input: {
    ...terms, events: [{ ...first }, { ...first, id: 2 }],
    observed: [{ ...once }, { ...once, grants: 2 }], expected: { ...once }
  } },
  { name: 'Refund delivered before capture', input: {
    ...terms, events: [{ id: 2, payment: 1, at: 10, type: 'refunded', amount: 2500, currency: 'GBP' }, { ...first }],
    expected: { access: 'REVOKED', grants: 0, renewal: 'UNSPECIFIED' }
  } },
  { name: 'Unknown renewal outcome', input: {
    ...terms, asOf: 34, events: [{ ...first }, { id: 2, payment: 2, at: 31, type: 'unknown' }]
  } }
];
