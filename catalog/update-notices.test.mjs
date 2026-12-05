import test from 'node:test';
import assert from 'node:assert/strict';
import { noticeShards } from './update-notices.mjs';
const now = new Date('2026-12-04T12:00:00Z');
const builds = { 3527290: { buildId: '10', depots: { 3527291: '11' }, fingerprint: 'a'.repeat(64), checkedAt: now.toISOString(), name: 'PEAK' } };
const refs = new Map([['3527290', 'b'.repeat(40)]]);
test('notices distinguish actual exhausted quota, auth failure, reset and public-only mode', () => {
  const quota = usage => noticeShards(builds, refs, usage, 25, now)['35'].quota;
  assert.equal(quota({ day: '2026-12-04', attempts: 25 }).exhausted, true);
  assert.equal(quota({ day: '2026-12-04', attempts: 3, blocked: true, reason: 'rateLimited' }).exhausted, true);
  assert.equal(quota({ day: '2026-12-04', attempts: 3, blocked: true, reason: 'authenticationRequired' }).exhausted, false);
  assert.equal(quota({ day: '2026-12-03', attempts: 25 }).exhausted, false);
  assert.equal(noticeShards(builds, refs, { day: '2026-12-04', attempts: 25 }, 0, now)['35'].quota.exhausted, false);
});
test('notices require fresh Steam metadata and an actual source revision', () => {
  assert.deepEqual(noticeShards(builds, new Map(), {}, 25, now), {});
  assert.deepEqual(noticeShards(builds, refs, {}, 25, new Date('2026-12-06T12:00:00Z')), {});
  assert.equal(noticeShards(builds, refs, {}, 25, now)['35'].games['3527290'].revision, 'b'.repeat(40));
});
