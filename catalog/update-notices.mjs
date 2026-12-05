import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { providerDay } from './public-bundle.mjs';

// Small public shards let the reporting relay validate a request without loading
// the entire Steam catalog. These contain metadata only, never provider keys.
export function noticeShards(builds, refs, usage, dailyLimit, now = new Date(), names = {}) {
  const quota = { day: providerDay(now), checkedAt: now.toISOString(), exhausted: dailyLimit > 0 && usage.day === providerDay(now) &&
    (usage.attempts >= dailyLimit || usage.blocked === true && usage.reason === 'rateLimited') };
  const shards = {};
  for (const [id, build] of Object.entries(builds)) {
    const revision = refs.get(id);
    if (!/^[1-9][0-9]{0,9}$/.test(id) || !/^[a-f0-9]{40}$/.test(revision ?? '') || !build.depots ||
        now - new Date(build.checkedAt) > 36 * 3600_000 || !/^[a-f0-9]{64}$/.test(build.fingerprint ?? '')) continue;
    const shard = shards[id.slice(0, 2)] ??= { schema: 1, quota, games: {} };
    shard.games[id] = { revision, buildId: build.buildId, depots: build.depots, fingerprint: build.fingerprint,
      name: build.name || names[id] || `AppID ${id}`, checkedAt: build.checkedAt };
  }
  return shards;
}

export function saveNoticeShards(directory, builds, refs, usage, dailyLimit, now = new Date()) {
  const folder = join(directory, 'update-notices'); mkdirSync(folder, { recursive: true });
  const storePath = join(directory, 'steam-apps.json');
  const names = existsSync(storePath) ? Object.fromEntries((JSON.parse(readFileSync(storePath, 'utf8')).apps ?? []).map(app => [app.appId, app.name])) : {};
  const shards = noticeShards(builds, refs, usage, dailyLimit, now, names);
  // Write empty shards too, so expired games cannot remain addressable indefinitely.
  for (const prefix of [...Array.from({ length: 90 }, (_, i) => String(i + 10)), ...Array.from({ length: 9 }, (_, i) => String(i + 1))])
    writeFileSync(join(folder, prefix + '.json'), JSON.stringify(shards[prefix] ?? { schema: 1, quota: { day: providerDay(now), checkedAt: now.toISOString(), exhausted: false }, games: {} }) + '\n');
}
