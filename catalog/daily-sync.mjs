import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { validAppId, fetchBundle } from './fetch-bundle.mjs';
import { publish } from './sync-bundles.mjs';
import { describeChange, refreshReadme } from './bundle-report.mjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const { HUBCAP_API_KEY, ...gitEnv } = process.env;
const git = args => execFileSync('git', args, { encoding: 'utf8', env: gitEnv, timeout: 90_000, maxBuffer: 32 * 1024 * 1024 }).trim();
const load = (name, fallback) => existsSync(join(directory, name)) ? JSON.parse(readFileSync(join(directory, name), 'utf8')) : fallback;
const save = (name, value) => { const path = join(directory, name); writeFileSync(path + '.tmp', JSON.stringify(value) + '\n'); renameSync(path + '.tmp', path); };
const digits = value => /^[1-9][0-9]{0,19}$/.test(String(value ?? ''));

export function steamBuild(info) {
  const branch = info?.depots?.branches?.public;
  if (!digits(branch?.buildid)) return null;
  const depots = {};
  for (const [id, depot] of Object.entries(info.depots)) {
    if (!validAppId(id) || !depot || typeof depot !== 'object') continue;
    const platforms = String(depot.config?.oslist ?? '').split(',');
    if (platforms[0] && !platforms.includes('windows')) continue;
    const manifest = depot.manifests?.public;
    const gid = typeof manifest === 'object' ? manifest?.gid : manifest;
    if (digits(gid)) depots[id] = String(gid);
  }
  if (!Object.keys(depots).length) return null;
  const ordered = Object.fromEntries(Object.entries(depots).sort(([a], [b]) => Number(a) - Number(b)));
  return { buildId: String(branch.buildid), depots: ordered, updated: Number(branch.timeupdated ?? 0),
    fingerprint: createHash('sha256').update(JSON.stringify(ordered)).digest('hex') };
}

export function matchesDepots(mapping, build) {
  return !!build && Object.keys(build.depots).length > 0 && Object.entries(build.depots).every(([id, gid]) => mapping[id] === gid);
}

export function enqueue(queue, appId, build, priority = false, now = Date.now()) {
  const old = queue[appId];
  queue[appId] = { ...old, firstSeen: old?.firstSeen ?? now, fingerprint: build.fingerprint,
    priority: priority || old?.priority || false, attempts: old?.attempts ?? 0,
    retryAfter: old?.fingerprint === build.fingerprint ? old?.retryAfter ?? 0 : 0 };
}

export function dueQueue(queue, now = Date.now()) {
  return Object.entries(queue).filter(([, q]) => (q.retryAfter ?? 0) <= now)
    .sort((a, b) => Number(b[1].priority) - Number(a[1].priority) || a[1].firstSeen - b[1].firstSeen || Number(a[0]) - Number(b[0]));
}

async function connection() {
  const SteamUser = (await import('steam-user')).default;
  const client = new SteamUser({ autoRelogin: false, enablePicsCache: false, dataDirectory: null, protocol: SteamUser.EConnectionProtocol.WebSocket });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { client.logOff(); reject(new Error('Steam metadata login timed out')); }, 60_000);
    client.once('loggedOn', () => { clearTimeout(timer); resolve(); });
    client.once('error', e => { clearTimeout(timer); reject(new Error('Steam metadata connection failed: ' + e.message)); });
    client.logOn({ anonymous: true });
  });
  client.on('error', () => {});
  return client;
}

async function productInfo(client, ids) {
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Steam product info timed out')), 45_000);
    client.getProductInfo(ids.map(Number), [], false, (error, apps) => {
      clearTimeout(timer); if (error) reject(error); else resolve(apps);
    });
  });
}

async function main() {
  const requested = process.argv[2];
  if (process.argv.length > 3 || requested && !validAppId(requested)) throw new Error('Invalid AppID');
  if (!HUBCAP_API_KEY?.trim()) throw new Error('Set HUBCAP_API_KEY; daily synchronization cannot run without it');
  const refs = new Map(git(['ls-remote', '--heads', 'origin']).split('\n').flatMap(line => {
    const m = /^([0-9a-f]{40})\s+refs\/heads\/([0-9]+)$/.exec(line); return m ? [[m[2], m[1]]] : [];
  }));
  const revisions = load('hubcap-revisions.json', {}), builds = load('steam-builds.json', {}), queue = load('update-queue.json', {});
  const index = load('game-updates.json', { schema: 1, checkedAt: null, games: {} });
  const priority = new Set([...Object.keys(revisions), ...load('watched-apps.json', ['619880', '3527290']).map(String), ...(requested ? [requested] : [])]);
  const ids = requested ? [requested] : [...new Set([...priority, ...refs.keys()])];
  let scanned = 0, unavailable = 0, failed = 0;
  const client = await connection();
  try {
    for (let offset = 0; offset < ids.length; offset += 200) {
      const batch = ids.slice(offset, offset + 200), apps = await productInfo(client, batch);
      for (const id of batch) {
        const next = steamBuild(apps[id]?.appinfo);
        if (!next) { unavailable++; continue; }
        const previous = builds[id];
        if (requested || !previous || previous.fingerprint !== next.fingerprint || index.games[id]?.state === 'waitingSource')
          enqueue(queue, id, next, priority.has(id) || !!previous && previous.fingerprint !== next.fingerprint);
        builds[id] = { ...next, checkedAt: new Date().toISOString() }; scanned++;
        const known = index.games[id];
        if (known) index.games[id] = { ...known, state: matchesDepots(known.depots, next) ? 'ready' : 'waitingSource',
          steamBuildId: next.buildId, requiredDepots: next.depots, checkedAt: builds[id].checkedAt };
      }
      save('steam-builds.json', builds); save('update-queue.json', queue);
      console.log(`Steam scan: ${offset + batch.length}/${ids.length}; valid ${scanned}; unavailable ${unavailable}`);
      await pause(350);
    }
  } finally { client.logOff(); }
  index.checkedAt = new Date().toISOString();
  index.scan = { requested: ids.length, scanned, unavailable, completed: true };
  save('game-updates.json', index);
  if (process.env.SYNC_CHECK_ONLY === 'true') {
    index.pending = Object.keys(queue).length;
    save('game-updates.json', index);
    const report = `Steam metadata scan completed: ${scanned}/${ids.length} available; ${unavailable} unavailable; bundle downloads not requested.`;
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n', { flag: 'a' });
    return;
  }
  const limit = Number(process.env.HUBCAP_SYNC_LIMIT || 1000);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error('HUBCAP_SYNC_LIMIT must be 1–5000');
  let downloaded = 0;
  index.sourceStatus = 'available';
  for (const [id, item] of dueQueue(queue).slice(0, limit)) {
    const temp = mkdtempSync(join(tmpdir(), 'aversehub-daily-'));
    try {
      const archive = await fetchBundle(id, temp, HUBCAP_API_KEY.trim()); downloaded++;
      const files = join(temp, 'files');
      execFileSync(process.env.PYTHON || 'python', [join(directory, 'validate-bundle.py'), archive, id, files], { env: gitEnv, stdio: 'inherit', timeout: 60_000 });
      const mapping = JSON.parse(readFileSync(join(files, id + '.json'), 'utf8')).depot;
      const depots = Object.fromEntries(Object.entries(mapping).map(([depot, row]) => [depot, String(row.manifests.public.gid)]));
      const commit = publish(id, refs.get(id), files, join(temp, 'index'));
      const change = describeChange(id, refs.get(id), commit, git);
      if (change) change.title = revisions[id]?.change?.title;
      revisions[id] = { ...revisions[id], commit, checkedAt: new Date().toISOString(), ...(change && { change }) };
      refs.set(id, commit);
      const ready = matchesDepots(depots, builds[id]);
      index.games[id] = { revision: commit, state: ready ? 'ready' : 'waitingSource', depots,
        steamBuildId: builds[id].buildId, requiredDepots: builds[id].depots, checkedAt: builds[id].checkedAt };
      if (ready) delete queue[id];
      else queue[id] = { ...item, priority: false, attempts: item.attempts + 1, retryAfter: Date.now() + 3600_000, reason: 'Hubcap bundle is behind Steam' };
      console.log(`AppID ${id}: ${ready ? 'current' : 'waiting for Hubcap'}; revision ${commit}`);
    } catch (error) {
      failed++; queue[id] = { ...item, priority: false, attempts: item.attempts + 1, retryAfter: Date.now() + 3600_000, reason: `Sync failed${error.status ? ' HTTP ' + error.status : ''}` };
      console.error(`AppID ${id}: ${error.message}`);
      if ([401, 403, 429].includes(error.status)) {
        index.sourceStatus = error.status === 429 ? 'rateLimited' : 'authenticationRequired';
        index.sourceCheckedAt = new Date().toISOString();
        save('game-updates.json', index);
        console.error('Authentication or quota blocked; remaining queue retained.'); break;
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
      save('hubcap-revisions.json', revisions); save('update-queue.json', queue); save('game-updates.json', index);
    }
    await pause(2200);
  }
  index.pending = Object.keys(queue).length; index.failed = failed; save('game-updates.json', index);
  refreshReadme(revisions);
  const report = `Daily scan: ${scanned} Steam apps checked; ${downloaded} bundles fetched; ${index.pending} queued; ${failed} failed.`;
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n', { flag: 'a' });
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().catch(e => { console.error(e.message); process.exitCode = 1; });
