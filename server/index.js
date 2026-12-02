import { SheetsStore } from '../lib/sheets.js';
import { prepareMovement } from '../lib/domain.js';
import { seal, unseal, cookie, setCookie, verifyGoogle, serviceToken, clearServiceToken, now } from './auth.js';

const SESSION = '__Host-gastos';
const CHALLENGE = '__Host-gastos-login';
const SESSION_SECONDS = 30 * 86400;
const reply = (body, status = 200, headers = {}) => Response.json(body, { status, headers: {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers,
} });
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    if (!env.GOOGLE_CLIENT_ID || !env.ALLOWED_EMAIL || !env.SHEET_ID || !env.GOOGLE_SERVICE_ACCOUNT || env.SESSION_SECRET?.length < 32 || !env.SESSION_SECRET) {
      return reply({ error: 'Falta configurar el servidor. Consultá la guía de Cloudflare.' }, 503);
    }
    try {
      if (!['GET', 'POST'].includes(request.method)) return reply({ error: 'Método no permitido.' }, 405);
      if (request.method === 'POST' && (request.headers.get('origin') !== url.origin || !request.headers.get('content-type')?.startsWith('application/json'))) {
        return reply({ error: 'Origen no permitido.' }, 403);
      }
      const session = await unseal(cookie(request, SESSION), env.SESSION_SECRET);
      const authorized = session?.purpose === 'session' && session.email === env.ALLOWED_EMAIL.toLowerCase() && typeof session.sub === 'string';
      if (url.pathname === '/api/session' && request.method === 'GET') {
        if (authorized) return reply({ authorized: true, sheetId: env.SHEET_ID });
        const nonce = crypto.randomUUID();
        const challenge = await seal({ nonce, purpose: 'login', exp: now() + 600 }, env.SESSION_SECRET);
        return reply({ authorized: false, clientId: env.GOOGLE_CLIENT_ID, nonce }, 200, { 'Set-Cookie': setCookie(CHALLENGE, challenge, 600) });
      }
      let body;
      if (request.method === 'POST') {
        const text = await request.text();
        if (text.length > 12000) return reply({ error: 'Solicitud demasiado grande.' }, 413);
        try { body = JSON.parse(text); } catch { return reply({ error: 'Solicitud inválida.' }, 400); }
      }
      if (url.pathname === '/api/login' && request.method === 'POST') {
        const challenge = await unseal(cookie(request, CHALLENGE), env.SESSION_SECRET);
        if (challenge?.purpose !== 'login') return reply({ error: 'Volvé a iniciar sesión.' }, 401);
        let identity;
        try { identity = await verifyGoogle(body?.credential, env.GOOGLE_CLIENT_ID, env.ALLOWED_EMAIL, challenge.nonce); }
        catch { return reply({ error: 'No pudimos validar tu cuenta. Usá el correo autorizado y volvé a intentar.' }, 401); }
        const token = await seal({ purpose: 'session', sub: identity.sub, email: env.ALLOWED_EMAIL.toLowerCase(), exp: now() + SESSION_SECONDS }, env.SESSION_SECRET);
        const response = reply({ authorized: true, sheetId: env.SHEET_ID });
        response.headers.append('Set-Cookie', setCookie(SESSION, token, SESSION_SECONDS));
        response.headers.append('Set-Cookie', setCookie(CHALLENGE, '', 0));
        return response;
      }
      if (url.pathname === '/api/logout' && request.method === 'POST') return reply({ authorized: false }, 200, { 'Set-Cookie': setCookie(SESSION, '', 0) });
      if (!authorized) return reply({ error: 'Iniciá sesión para continuar. Tu formulario se conserva.' }, 401);
      const route = `${request.method} ${url.pathname}`;
      if (!['GET /api/data', 'POST /api/connect', 'POST /api/movements', 'POST /api/categories'].includes(route)) return reply({ error: 'Ruta inexistente.' }, 404);
      let movement;
      if (route === 'POST /api/movements') {
        try {
          if (body?.sheetId !== env.SHEET_ID || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body?.movement?.id || '')) throw new Error('Planilla o ID inválido.');
          if (typeof body.movement.category !== 'string' || typeof body.movement.date !== 'string' || typeof body.movement.amount !== 'number' || typeof body.movement.detail !== 'string') throw new Error('Datos del gasto inválidos.');
          movement = prepareMovement(body.movement, body.movement.id);
        } catch (error) { return reply({ error: error.message }, 400); }
      }
      const token = await serviceToken(env.GOOGLE_SERVICE_ACCOUNT);
      const store = new SheetsStore({ getToken: () => token, clear: clearServiceToken }, env.SHEET_ID);
      if (route === 'GET /api/data' || route === 'POST /api/connect') {
        const { title, categories, movements } = await (route.startsWith('POST') ? store.connect() : store.read());
        return reply({ title, categories, movements, sheetId: env.SHEET_ID });
      }
      if (route === 'POST /api/categories') {
        if (typeof body?.name !== 'string' || body.name.length > 80) return reply({ error: 'Categoría inválida.' }, 400);
        return reply(await store.addCategory(body.name));
      }
      return reply(await store.saveMovement({ movement, metadataId: null }));
    } catch (error) {
      // No registrar tokens, cookies ni claves privadas.
      return reply({ error: error.name === 'StructureError' || error.name === 'SheetsError' ? error.message : 'No pudimos completar la operación. Reintentá; se conserva el mismo gasto.' }, 502);
    }
  },
};
