import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPublicMapping, providerDay, canDownloadHubcap } from './public-bundle.mjs';
import { matchesDepots } from './daily-sync.mjs';

test('Reads an immutable public Lua without executing script text', async () => {
  const result = await readPublicMapping('42', 'a'.repeat(40), async url => {
    assert.equal(url, 'https://raw.githubusercontent.com/DrxmReal/WhoziaoHub/' + 'a'.repeat(40) + '/42.lua');
    return new Response('-- setManifestid(43,"1")\nsetManifestid(43,"9999999999999999999")\nmalicious_function()');
  });
  assert.equal(result['43'], '9999999999999999999');
  assert.equal(matchesDepots(result, { depots: { 43: '9999999999999999999' } }), true);
  assert.equal(matchesDepots(result, { depots: { 43: '1' } }), false);
});
test('Hubcap budget resets at midnight Eastern, including DST', () => {
  assert.equal(providerDay(new Date('2026-12-05T04:59:59Z')), '2026-12-04');
  assert.equal(providerDay(new Date('2026-12-05T05:00:00Z')), '2026-12-05');
  assert.equal(providerDay(new Date('2026-07-05T03:59:59Z')), '2026-07-04');
  assert.equal(providerDay(new Date('2026-07-05T04:00:00Z')), '2026-07-05');
  const used = { day: '2026-12-04', attempts: 25, blocked: true };
  assert.equal(canDownloadHubcap(used, 25, new Date('2026-12-05T04:59:59Z')), false);
  assert.equal(canDownloadHubcap(used, 25, new Date('2026-12-05T05:00:00Z')), true);
  assert.equal(canDownloadHubcap(used, 0, new Date('2026-12-05T05:00:00Z')), false);
  assert.equal(canDownloadHubcap({ day: '2026-12-04', attempts: 24 }, 25, new Date('2026-12-04T10:00:00Z')), true);
});
test('Normalizes public payloads and rejects ZIP traversal', () => {
  const temp = mkdtempSync(join(tmpdir(), 'public-source-test-'));
  try {
    const input = join(temp, 'input.zip'), output = join(temp, 'flat.zip');
    execFileSync('python', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1],"w");z.writestr("Repo-commit/42.lua","addappid(42)");z.writestr("Repo-commit/README.md","ignored");z.writestr("Repo-commit/.github/workflows/ignored.yml","ignored");z.close()', input]);
    const normalize = fileURLToPath(new URL('./normalize-public.py', import.meta.url));
    execFileSync('python', [normalize, input, output, '42']);
    const names = execFileSync('python', ['-c', 'import sys,zipfile;print(",".join(zipfile.ZipFile(sys.argv[1]).namelist()))', output], { encoding: 'utf8' }).trim();
    assert.equal(names, '42.lua');
    execFileSync('python', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1],"a");z.writestr("Repo-commit/../outside.lua","bad");z.close()', input]);
    assert.throws(() => execFileSync('python', [normalize, input, join(temp, 'bad.zip'), '42'], { stdio: 'pipe' }));
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
