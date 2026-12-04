import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validAppId } from './fetch-bundle.mjs';

export const publicSource = 'DrxmReal/WhoziaoHub';
export async function readPublicMapping(appId, commit, request = fetch) {
  if (!validAppId(appId) || !/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('Invalid source revision');
  const response = await request(`https://raw.githubusercontent.com/${publicSource}/${commit}/${appId}.lua`,
    { redirect: 'error', signal: AbortSignal.timeout(25_000) });
  if (!response.ok) throw new Error(`Public Lua returned HTTP ${response.status}`);
  const text = await limited(response, 2 * 1024 * 1024);
  const depots = {};
  const lua = text.toString('utf8').replace(/--\[\[[\s\S]*?\]\]|--[^\r\n]*/g, '');
  for (const match of lua.matchAll(/setmanifestid\(\s*([1-9][0-9]*)\s*,\s*["']?([1-9][0-9]*)["']?\s*(?:,\s*[0-9]+\s*)?\)/gi)) {
    if (depots[match[1]] && depots[match[1]] !== match[2]) throw new Error('Conflicting public depot mapping');
    depots[match[1]] = match[2];
  }
  return depots;
}
async function limited(response, limit) {
  if (Number(response.headers.get('content-length')) > limit || !response.body) throw new Error('Public bundle exceeds size limit');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) { size += chunk.length; if (size > limit) { await response.body.cancel().catch(() => {}); throw new Error('Public bundle exceeds size limit'); } chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks);
}
export async function fetchPublicBundle(appId, commit, directory, request = fetch) {
  if (!validAppId(appId) || !/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('Invalid source revision');
  const response = await request(`https://codeload.github.com/${publicSource}/zip/${commit}`,
    { redirect: 'error', signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`Public archive returned HTTP ${response.status}`);
  const bytes = await limited(response, 64 * 1024 * 1024);
  if (!bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) throw new Error('Public archive is not a ZIP');
  const path = join(directory, 'public-source.zip'); writeFileSync(path, bytes); return path;
}
export function providerDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function canDownloadHubcap(usage, dailyLimit, now = new Date()) {
  if (!Number.isInteger(dailyLimit) || dailyLimit <= 0) return false;
  return usage.day !== providerDay(now) || !usage.blocked && (usage.attempts ?? 0) < dailyLimit;
}
