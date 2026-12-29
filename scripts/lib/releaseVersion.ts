/**
 * The app version of a release tag, and the versionCode Android orders updates by.
 *
 *   npx tsx scripts/lib/releaseVersion.ts v1.2.3    # writes both into app.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The largest versionCode Google Play takes; Android itself stops a little above it. */
const MAX_VERSION_CODE = 2_100_000_000;

export function releaseVersion(tag: string): { version: string; versionCode: number } {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  if (!match) throw new Error('Expected a release tag in vMAJOR.MINOR.PATCH format');
  const [major, minor, patch] = match.slice(1).map(Number);
  // Three digits each, so that a higher version always has a higher versionCode.
  if (minor > 999 || patch > 999) throw new Error('Minor and patch must be below 1000');
  const versionCode = major * 1_000_000 + minor * 1_000 + patch;
  if (versionCode < 1 || versionCode > MAX_VERSION_CODE)
    throw new Error(`The versionCode must be between 1 and ${MAX_VERSION_CODE}`);
  return { version: tag.slice(1), versionCode };
}

if (require.main === module) {
  const { version, versionCode } = releaseVersion(process.argv[2] ?? '');
  const file = join(__dirname, '../../app.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.expo.version = version;
  config.expo.android.versionCode = versionCode;
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`version ${version}, versionCode ${versionCode}`);
}
