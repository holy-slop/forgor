import { runInThisContext } from 'node:vm';

/** Jest gives tests a copy of the environment; the clock follows the real one. */
const { env } = runInThisContext('process') as { env: Record<string, string | undefined> };

/** Runs the rest of the test in this time zone, until `restoreTimeZone`. */
export function setTimeZone(zone: string) {
  env.TZ = zone;
  const now = new Date();
  if (now.toLocaleString('en') !== now.toLocaleString('en', { timeZone: zone })) throw new Error('The time zone is not ' + zone);
}

const before = env.TZ;
export function restoreTimeZone() {
  if (before === undefined) delete env.TZ;
  else env.TZ = before;
}
