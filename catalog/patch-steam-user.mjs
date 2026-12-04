import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// steam-user 5.3.0 assumes every anonymous PICS response contains an app buffer.
// A missing-token record can have a null buffer. Treat it as unavailable metadata.
export function patchNullBuffers(source) {
  const original = "let appInfoVdf = app.buffer.toString('utf8');";
  const replacement = `let appInfoVdf = (app.buffer ?? Buffer.from('"appinfo" {}')).toString('utf8');`;
  const count = source.split(original).length - 1;
  if (count === 0 && source.includes(replacement)) return source;
  if (count !== 2) throw new Error('steam-user PICS parser changed; review the null-buffer compatibility patch');
  return source.replaceAll(original, replacement);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = new URL('./node_modules/steam-user/components/apps.js', import.meta.url);
  writeFileSync(file, patchNullBuffers(readFileSync(file, 'utf8')));
}
