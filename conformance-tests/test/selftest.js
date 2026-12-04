'use strict';

// Self-test: runs the conformance suite against the bundled mock server in
// several configurations and asserts the expected verdict for each.
// Usage: npm test

const { runSuite } = require('../lib/engine');

function withMock(env, port, fn) {
  return new Promise((resolve, reject) => {
    const prevBreak = process.env.MOCK_BREAK;
    const prevToken = process.env.MOCK_TOKEN;
    const prevLocale = process.env.MOCK_LOCALE;
    Object.assign(process.env, { MOCK_BREAK: '', MOCK_TOKEN: '', MOCK_LOCALE: '' }, env);
    // mock/server reads env at require time — bust the cache per scenario
    delete require.cache[require.resolve('../mock/server')];
    const { startMock } = require('../mock/server');
    const server = startMock(port, '127.0.0.1');
    server.on('listening', async () => {
      try {
        resolve(await fn());
      } catch (e) {
        reject(e);
      } finally {
        server.close();
        process.env.MOCK_BREAK = prevBreak || '';
        process.env.MOCK_TOKEN = prevToken || '';
        process.env.MOCK_LOCALE = prevLocale || '';
      }
    });
    server.on('error', reject);
  });
}

const SCENARIOS = [
  { name: 'compliant server', env: {}, config: {}, expect: 'Full 1.0 Compliance' },
  // Error title/detail are human-readable text, so a server answering them in German is just as
  // compliant. Guards against a check that matches English message wording.
  { name: 'German error messages', env: { MOCK_LOCALE: 'de' }, config: {}, expect: 'Full 1.0 Compliance' },
  { name: 'updates omitted', env: { MOCK_BREAK: 'omit-updates' }, config: {}, expect: '1.0 Compatible' },
  { name: 'primitive-only types', env: { MOCK_BREAK: 'primitive' }, config: {}, expect: '1.0 Compliance, Immature Type System' },
  { name: 'broken server', env: { MOCK_BREAK: 'reverseof,nullgood,nogzip,badbulk' }, config: {}, expect: 'Not Compliant' },
  { name: 'broken subscriptions', env: { MOCK_BREAK: 'noclearall,nosinglestream,noscope' }, config: {}, expect: 'Not Compliant' },
  {
    name: 'bearer auth',
    env: { MOCK_TOKEN: 'selftest-token' },
    config: { auth: { type: 'bearer', token: 'selftest-token' } },
    expect: 'Full 1.0 Compliance'
  },
  { name: 'wrong credentials', env: { MOCK_TOKEN: 'selftest-token' }, config: {}, expect: 'Not Compliant' },

  // ---- Regression scenarios for issue #370: writable-tag selection ----
  //
  // pump-station is the first object returned by GET /objects and is therefore
  // the first candidate findWritable() tries.  With MOCK_BREAK=readonlyfirst,
  // pump-station rejects writes with a per-item 403 Forbidden; pump-101 (second
  // object) remains writable.  This reproduces Tsera's RBAC topology.
  //
  // Scenario 9: no writable-id hint supplied.
  //   The suite cannot distinguish "server is broken for all writes" from
  //   "this specific tag is RBAC-protected", so it correctly reports Not
  //   Compliant.  This documents the false-failure described in #370.
  { name: 'rbac-first-read-only without hint (#370)', env: { MOCK_BREAK: 'readonlyfirst' }, config: {}, expect: 'Not Compliant' },

  // Scenario 10: writable-id hint points to pump-101.
  //   The suite should use pump-101 and achieve Full 1.0 Compliance.
  //   THIS FAILS before the fix because config.writableElementIds is not yet
  //   honoured by findWritable() — that is the regression being captured here.
  { name: 'rbac-first-read-only with writable-id hint (#370)', env: { MOCK_BREAK: 'readonlyfirst' }, config: { writableElementIds: ['pump-101'] }, expect: 'Full 1.0 Compliance' },

  // Scenario 11: out-of-sample writable-id hint (issue #370 — pre-fetch path).
  //   addextralast adds pump-102…pump-105 (all pump-type); sampleObjects(10) picks
  //   pump-102/103/104 as fill entries, leaving pump-105 as the 11th object outside
  //   the sample.  readonlyfirst makes pump-station RBAC-protected.  With hint
  //   pump-105 the fix pre-fetches its VQT, finds it writable, and passes.
  {
    name: 'out-of-sample writable-id hint (#370)',
    env: { MOCK_BREAK: 'addextralast,readonlyfirst' },
    config: { writableElementIds: ['pump-105'] },
    expect: 'Full 1.0 Compliance'
  },

  // Scenario 12: configured writable-id does not exist on the server.
  //   The pre-fetch returns a 404 for the bogus ID, so findWritable() returns
  //   null and UPD-01/03/04 skip as 'untestable'.  No MAY failures →
  //   Full 1.0 Compliance (with an unverifiedMay note in the summary).
  {
    name: 'nonexistent configured writable-id (#370)',
    env: { MOCK_BREAK: 'readonlyfirst' },
    config: { writableElementIds: ['does-not-exist-7f3a9c'] },
    expect: 'Full 1.0 Compliance',
    assertResults(results) {
      for (const id of ['UPD-01', 'UPD-03', 'UPD-04']) {
        const r = results.find((t) => t.id === id);
        if (!r) throw new Error(`${id} result missing`);
        if (r.status !== 'skip') throw new Error(`${id}: expected skip, got ${r.status}`);
        if (!r.message || !r.message.includes('not found on the server')) {
          throw new Error(`${id}: skip message should mention "not found on the server", got: ${JSON.stringify(r.message)}`);
        }
      }
    }
  },

  // Scenario 13: configured writable-id is itself RBAC-protected.
  //   pump-station is explicitly listed as writable but readonlyfirst makes it
  //   reject writes.  The write fails → Not Compliant (the user mis-configured
  //   the hint; the server correctly enforces its access rules).
  {
    name: 'configured writable-id is read-only (#370)',
    env: { MOCK_BREAK: 'readonlyfirst' },
    config: { writableElementIds: ['pump-station'] },
    expect: 'Not Compliant'
  },

  // Scenario 14: pre-fetch of configured writable-id returns a server error.
  //   addextralast pushes pump-105 outside the 10-object QRY-01 sample so a
  //   pre-fetch is required.  prefetchfail makes POST /objects/value return 500
  //   when pump-105 is requested, exercising the ensureWritableCandidates()
  //   error-surfacing path (the error must NOT be silently swallowed).
  //   Write tests skip as 'untestable'; no MAY failures → Full 1.0 Compliance.
  {
    name: 'failed pre-fetch of configured writable-id (#370)',
    env: { MOCK_BREAK: 'addextralast,prefetchfail' },
    config: { writableElementIds: ['pump-105'] },
    expect: 'Full 1.0 Compliance',
    assertResults(results) {
      for (const id of ['UPD-01', 'UPD-03', 'UPD-04']) {
        const r = results.find((t) => t.id === id);
        if (!r) throw new Error(`${id} result missing`);
        if (r.status !== 'skip') throw new Error(`${id}: expected skip, got ${r.status}`);
        if (!r.message || !(r.message.includes('Pre-fetch') && r.message.includes('failed'))) {
          throw new Error(`${id}: skip message should mention "Pre-fetch" and "failed", got: ${JSON.stringify(r.message)}`);
        }
      }
    }
  }
];

(async () => {
  let port = 18341;
  let failed = 0;
  for (const s of SCENARIOS) {
    const p = port++;
    const { verdict, results } = await withMock(s.env, p, async () => {
      const { summary, results } = await runSuite({ endpoint: `http://127.0.0.1:${p}`, ...s.config }, () => {});
      return { verdict: summary.verdict, results };
    });
    const ok = verdict === s.expect;
    let assertionError = null;
    if (ok && s.assertResults) {
      try { s.assertResults(results); } catch (e) { assertionError = e.message; }
    }
    if (!ok) failed++;
    if (assertionError) failed++;
    const statusOk = ok && !assertionError;
    console.log(`${statusOk ? '✓' : '✗'} ${s.name}: ${verdict}${ok ? '' : ` (expected ${s.expect})`}${assertionError ? ` — ${assertionError}` : ''}`);
  }
  if (failed) {
    console.error(`\n${failed} self-test scenario(s) failed`);
    process.exit(1);
  }
  console.log('\nAll self-test scenarios passed.');
  process.exit(0); // open keep-alive sockets from stream probes would otherwise hold the loop
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
