/**
 * Nextcloud account + HTTP helpers shared by the app and the Node scripts.
 * Platform-agnostic: only uses `fetch`, `TextEncoder` and plain JS (Hermes and Node 24 both have them).
 */

export interface NextcloudAccount {
  /** Base URL without trailing slash, e.g. https://cloud.example.com or https://example.com/nextcloud */
  server: string;
  loginName: string;
  appPassword: string;
  /** In-memory observer attached only to a mounted session. */
  session?: import('./session').WriteSession;
  report?: (error: unknown) => void;
  /** Session transport for mounted accounts only. */
  request?: typeof fetch;
}

export { HttpError } from './errors';

/** "cloud.example.com/" -> "https://cloud.example.com"; strips a trailing /index.php and slashes. */
export function normalizeServer(input: string): string {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  s = s.replace(/\/+$/, '').replace(/\/index\.php$/i, '').replace(/\/+$/, '');
  return s;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 of the UTF-8 bytes (btoa alone throws on non-Latin-1 login names). */
function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[b0 >> 2] + B64[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[b2 & 63] : '=';
  }
  return out;
}

export function authHeader(account: NextcloudAccount): string {
  return `Basic ${base64Utf8(`${account.loginName}:${account.appPassword}`)}`;
}

/** Replace the server origin in a message with "<server>", so logs never carry the URL. */
export function redact(message: string, account?: Pick<NextcloudAccount, 'server' | 'loginName'>): string {
  if (!account) return message;
  let out = message.split(account.server).join('<server>');
  try {
    const host = new URL(account.server).host;
    out = out.split(host).join('<host>');
  } catch {
    // not a URL: nothing more to hide
  }
  if (account.loginName) out = out.split(encodeURIComponent(account.loginName)).join('<user>');
  if (account.loginName) out = out.split(account.loginName).join('<user>');
  return out;
}
