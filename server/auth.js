const encoder = new TextEncoder();
export const encode = value => btoa(String.fromCharCode(...new Uint8Array(value))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const json = value => encode(encoder.encode(JSON.stringify(value)));
export const now = () => Math.floor(Date.now() / 1000);

async function hmac(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
export async function seal(payload, secret) {
  const body = json(payload);
  return `${body}.${encode(await crypto.subtle.sign('HMAC', await hmac(secret), encoder.encode(body)))}`;
}
export async function unseal(token, secret) {
  try {
    const [body, signature, extra] = token.split('.');
    if (extra || !await crypto.subtle.verify('HMAC', await hmac(secret), decode(signature), encoder.encode(body))) return null;
    const payload = JSON.parse(new TextDecoder().decode(decode(body)));
    return Number.isFinite(payload.exp) && payload.exp > now() ? payload : null;
  } catch { return null; }
}
export function cookie(request, name) {
  return request.headers.get('cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(`${name}=`))?.slice(name.length + 1) || '';
}
export function setCookie(name, value, seconds) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;
}

let jwks;
let keysUntil = 0;
export async function verifyGoogle(credential, clientId, email, nonce, fetcher = fetch) {
  const [header, body, signature, extra] = String(credential).split('.');
  if (extra || !header || !body || !signature) throw new Error('Credencial inválida.');
  const algorithm = JSON.parse(new TextDecoder().decode(decode(header)));
  if (algorithm.alg !== 'RS256' || typeof algorithm.kid !== 'string') throw new Error('Firma inválida.');
  if (!jwks || keysUntil < now()) {
    const response = await fetcher('https://www.googleapis.com/oauth2/v3/certs');
    if (!response.ok) throw new Error('No se pudo verificar Google.');
    jwks = (await response.json()).keys; keysUntil = now() + 3600;
  }
  const jwk = jwks.find(key => key.kid === algorithm.kid);
  if (!jwk) { keysUntil = 0; throw new Error('Volvé a iniciar sesión.'); }
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(signature), encoder.encode(`${header}.${body}`))) throw new Error('Firma inválida.');
  const claims = JSON.parse(new TextDecoder().decode(decode(body)));
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || claims.aud !== clientId ||
      !Number.isFinite(claims.exp) || claims.exp <= now() || !Number.isFinite(claims.iat) || claims.iat > now() + 60 ||
      claims.email_verified !== true || claims.email?.toLowerCase() !== email.toLowerCase() ||
      claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub ||
      (claims.azp && claims.azp !== clientId)) throw new Error('Esta cuenta no está autorizada.');
  return claims;
}

let cachedToken;
let tokenUntil = 0;
let tokenAccount;
export async function serviceToken(rawAccount, fetcher = fetch) {
  if (cachedToken && tokenAccount === rawAccount && tokenUntil > now() + 60) return cachedToken;
  const account = JSON.parse(rawAccount);
  const header = json({ alg: 'RS256', typ: 'JWT' });
  const body = json({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token', iat: now(), exp: now() + 3600 });
  const pem = account.private_key.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', decode(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const assertion = `${header}.${body}.${encode(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(`${header}.${body}`)))}`;
  const response = await fetcher('https://oauth2.googleapis.com/token', { method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  if (!response.ok) throw new Error('No se pudo autorizar el servidor con Google. Revisá la cuenta de servicio.');
  const result = await response.json();
  if (!result.access_token || !Number.isFinite(result.expires_in)) throw new Error('Respuesta de Google inválida.');
  cachedToken = result.access_token; tokenUntil = now() + result.expires_in; tokenAccount = rawAccount;
  return cachedToken;
}
export function clearServiceToken() { cachedToken = null; }
