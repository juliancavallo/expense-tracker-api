import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/index.js';
import { seal, unseal, encode, verifyGoogle, serviceToken, now } from '../server/auth.js';

const env = { SESSION_SECRET: 'a'.repeat(64), GOOGLE_CLIENT_ID: 'client-test', ALLOWED_EMAIL: 'owner@gmail.com', SHEET_ID: 'sheet-test', GOOGLE_SERVICE_ACCOUNT: '{}' };
const origin = 'https://gastos.example';
const req = (path, body, cookie = '') => new Request(`${origin}/api/${path}`, body === undefined ? { headers: { cookie } } : {
  method: 'POST', headers: { origin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
});
test('sesión firmada persiste entre requests, rechaza cambios y vencimiento', async () => {
  const payload = { purpose: 'session', sub: '123', email: env.ALLOWED_EMAIL, exp: now() + 300 };
  const token = await seal(payload, env.SESSION_SECRET);
  assert.deepEqual(await unseal(token, env.SESSION_SECRET), payload);
  assert.equal(await unseal(token + 'x', env.SESSION_SECRET), null);
  assert.equal(await unseal(await seal({ ...payload, exp: now() - 1 }, env.SESSION_SECRET), env.SESSION_SECRET), null);
  for (let i = 0; i < 2; i++) {
    const response = await worker.fetch(req('session', undefined, `__Host-gastos=${token}`), env);
    assert.deepEqual(await response.json(), { authorized: true, sheetId: 'sheet-test' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});
test('API sin sesión no expone datos y rechaza POST de otro origen', async () => {
  assert.equal((await worker.fetch(req('data'), env)).status, 401);
  const request = req('movements', {}); request.headers.set('origin', 'https://evil.example');
  assert.equal((await worker.fetch(request, env)).status, 403);
  const response = await worker.fetch(req('session'), env);
  const body = await response.json();
  assert.equal(body.authorized, false); assert.ok(body.nonce); assert.equal(body.sheetId, undefined);
  assert.match(response.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  assert.equal((await worker.fetch(req('login', { credential: 'bad' }), env)).status, 401);
});
test('no acepta cambiar la planilla ni un gasto inválido; logout borra cookie', async () => {
  const token = await seal({ purpose: 'session', sub: '123', email: env.ALLOWED_EMAIL, exp: now() + 300 }, env.SESSION_SECRET);
  const cookie = `__Host-gastos=${token}`;
  assert.equal((await worker.fetch(req('movements', { sheetId: 'another' }, cookie), env)).status, 400);
  const response = await worker.fetch(req('logout', {}, cookie), env);
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await worker.fetch(req('data'), {})).status, 503);
});
test('verifica firma Google, audiencia, email, nonce y vencimiento', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey); jwk.kid = 'test-key';
  const json = value => encode(new TextEncoder().encode(JSON.stringify(value)));
  const sign = async claims => {
    const data = `${json({ alg: 'RS256', kid: jwk.kid })}.${json(claims)}`;
    return `${data}.${encode(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(data)))}`;
  };
  const fetcher = async () => Response.json({ keys: [jwk] });
  const claims = { iss: 'https://accounts.google.com', aud: env.GOOGLE_CLIENT_ID, email: env.ALLOWED_EMAIL, email_verified: true, nonce: 'nonce', sub: '123', exp: now() + 300, iat: now() };
  assert.equal((await verifyGoogle(await sign(claims), env.GOOGLE_CLIENT_ID, env.ALLOWED_EMAIL, 'nonce', fetcher)).sub, '123');
  for (const invalid of [{ aud: 'other' }, { email: 'other@gmail.com' }, { nonce: 'wrong' }, { email_verified: false }, { exp: now() - 1 }, { iss: 'evil' }]) {
    await assert.rejects(verifyGoogle(await sign({ ...claims, ...invalid }), env.GOOGLE_CLIENT_ID, env.ALLOWED_EMAIL, 'nonce', fetcher));
  }
  await assert.rejects(verifyGoogle((await sign(claims)).slice(0, -10) + 'AAAAAAAAAA', env.GOOGLE_CLIENT_ID, env.ALLOWED_EMAIL, 'nonce', fetcher));
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const account = JSON.stringify({ client_email: 'test@project.iam.gserviceaccount.com', private_key: `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(pkcs8)))}\n-----END PRIVATE KEY-----` });
  let calls = 0;
  const exchange = async (url, options) => {
    calls++; assert.equal(url, 'https://oauth2.googleapis.com/token');
    const jwt = options.body.get('assertion'); assert.equal(jwt.split('.').length, 3);
    return Response.json({ access_token: 'mock-token', expires_in: 3600 });
  };
  assert.equal(await serviceToken(account, exchange), 'mock-token');
  assert.equal(await serviceToken(account, exchange), 'mock-token'); assert.equal(calls, 1);
});
