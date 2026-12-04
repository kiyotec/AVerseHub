import test from 'node:test';
import assert from 'node:assert/strict';
import { steamBuild, matchesDepots, enqueue, dueQueue } from './daily-sync.mjs';
import { patchNullBuffers } from './patch-steam-user.mjs';
test('Anonymous app without a PICS buffer does not crash the scanner', () => {
  const line = "let appInfoVdf = app.buffer.toString('utf8');";
  const patched = patchNullBuffers(line + '\n' + line);
  assert.equal(patchNullBuffers(patched), patched);
  const result = new Function('app', patched.split('\n')[0] + '; return appInfoVdf;')({ buffer: null });
  assert.equal(result, '"appinfo" {}');
  assert.throws(() => patchNullBuffers('changed upstream parser'));
});
test('Steam build selects public Windows depots and preserves 64-bit GIDs as text', () => {
  const build = steamBuild({ depots: { branches: { public: { buildid: '27117046', timeupdated: 123 } },
    1: { manifests: { public: { gid: '18446744073709551615' } } },
    2: { config: { oslist: 'linux' }, manifests: { public: { gid: '3' } } } } });
  assert.deepEqual(build.depots, { 1: '18446744073709551615' });
  assert.equal(steamBuild({}), null);
  assert.equal(matchesDepots({ 1: '4' }, build), false);
  assert.equal(matchesDepots({ 1: '18446744073709551615' }, build), true);
});
test('Build ID alone cannot mark stale manifests current', () => {
  const b = { buildId: '5', depots: { 10: '111', 11: '222' } };
  assert.equal(matchesDepots({ 10: '111' }, b), false);
  assert.equal(matchesDepots({ 10: '111', 11: '100' }, b), false);
  assert.equal(matchesDepots({ 10: '111', 11: '222', 99: '9' }, b), true);
});
test('Queue retries survive days and new content bypasses old backoff', () => {
  const q = {};
  enqueue(q, '1', { fingerprint: 'a' }, false, 100);
  q['1'].retryAfter = 500;
  enqueue(q, '1', { fingerprint: 'a' }, true, 200);
  assert.equal(dueQueue(q, 300).length, 0);
  enqueue(q, '1', { fingerprint: 'b' }, true, 300);
  assert.equal(q['1'].firstSeen, 100);
  assert.equal(dueQueue(q, 300)[0][0], '1');
});
