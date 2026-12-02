# Finanzas personales — API

Backend privado en Cloudflare Workers Free para una sola cuenta y una planilla fija. Frontend independiente: [expense-tracker](https://github.com/juliancavallo/expense-tracker). Repositorio de esta API: [expense-tracker-api](https://github.com/juliancavallo/expense-tracker-api).

## Configurar Google

1. En tu proyecto de Google Cloud habilitá **Google Sheets API**. No hacen falta Drive API ni Picker API para esta versión.
2. En **IAM y administración → Cuentas de servicio**, creá una cuenta para gastos. No le asignes roles de administrador, editor del proyecto ni delegación de dominio: solo necesita acceso al archivo.
3. En esa cuenta, **Claves → Agregar clave → Crear clave → JSON**. Guardá el archivo fuera de los repositorios. No lo pegues en el chat ni lo subas a GitHub.
4. En Google Sheets compartí la planilla con el `client_email` de esa cuenta como **Editor**. Mantené el acceso general **Restringido**. Desactivá cualquier publicación CSV desde **Archivo → Compartir → Publicar en la Web → Detener publicación**.
5. Conservá el cliente OAuth web existente para el inicio de sesión del usuario. En **Google Auth Platform → Clientes**, agregá como origen JavaScript autorizado la URL de producción del frontend, por ejemplo `https://expense-tracker.TU-SUBDOMINIO.workers.dev`. No uses la URL de la API, una subruta ni una barra final. Para local agregá `http://localhost:8787` si usás ese puerto.
6. Configurá la pantalla de consentimiento y el usuario de prueba si el proyecto está en Testing. El login pide identidad, no autorización para Drive. No se usa el secreto OAuth del cliente web.

El `GOOGLE_CLIENT_ID` público está en `wrangler.jsonc`. La clave privada de la cuenta de servicio vive únicamente en Cloudflare Secrets y, si probás localmente, en `.dev.vars` ignorado por Git.

## Configurar secretos y desplegar

Requiere Node.js 22 o superior y una cuenta de Cloudflare en el plan Workers Free, compartida con el frontend.

```powershell
cd C:\Repos\expense-tracker-api
npm ci
npx wrangler login
node scripts/configure.mjs "C:\ruta\cuenta-de-servicio.json" "TU_CORREO" "ID_DE_LA_PLANILLA"
npm run deploy
node scripts/configure.mjs "C:\ruta\cuenta-de-servicio.json" "TU_CORREO" "ID_DE_LA_PLANILLA" --upload
```

El configurador valida el archivo, crea un secreto aleatorio de sesión y guarda la configuración local en `.dev.vars`. Con `--upload` envía los secretos a Wrangler por stdin: no imprime la clave, no la pone en argumentos y no genera un archivo de secretos para subir. Cada ejecución genera una clave de sesión nueva e invalida las sesiones anteriores si se sube. Para cambiar solo un valor sin cerrar todas las sesiones, usá `npx wrangler secret put NOMBRE`.

Los cuatro secretos son:

| Nombre | Contenido |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT` | JSON con `client_email` y `private_key` de la cuenta de servicio |
| `SHEET_ID` | ID del enlace `/spreadsheets/d/ID/edit`, no el ID `2PACX` del CSV público |
| `ALLOWED_EMAIL` | Único correo de Google autorizado |
| `SESSION_SECRET` | Valor aleatorio de al menos 32 caracteres |

También podés cargarlos desde **Workers & Pages → expense-tracker-api → Settings → Variables and Secrets**. Si falta cualquiera, la API falla cerrada con 503 y no expone datos.

La API tiene `workers_dev: false` y `preview_urls: false`; no debe tener un dominio/ruta pública. El Worker del frontend se conecta por Service Binding `API → expense-tracker-api`. Desplegá primero esta API y después el frontend. No requiere base de datos, KV ni un plan pago.

## Sesión y endpoints

La cookie de sesión está firmada, es HttpOnly, Secure y SameSite=Lax, y vence a los 30 días. Se conserva al cerrar una pestaña. Los POST requieren origen igual al del frontend y JSON. El login usa un nonce firmado de 10 minutos y verifica localmente la firma RS256 del ID token con las claves públicas de Google, además del correo, emisor, audiencia y vencimiento.

| Método/ruta | Uso |
|---|---|
| `GET /api/session` | Recuperar sesión o preparar login con nonce |
| `POST /api/login` | Verificar `{credential}` y crear sesión |
| `POST /api/logout` | Borrar cookie |
| `POST /api/connect` | Preparar pestañas faltantes y leer datos |
| `GET /api/data` | Leer movimientos y categorías |
| `POST /api/movements` | Guardar `{sheetId, movement: {id,date,category,amount,detail}}` |
| `POST /api/categories` | Agregar `{name}` |

La planilla se fija en el servidor; se rechaza cualquier otro ID. `amount` es número, `date` es `YYYY-MM-DD`, y `id` es un UUID estable creado una sola vez por el cliente. El mismo ID permite confirmar reintentos sin duplicar. La reserva de metadata y la fila se escriben en un batch atómico. Las categorías usan otra reserva atómica basada en su nombre normalizado.

`Movimientos` requiere encabezados `ID | Fecha | Categoría | Importe | Detalle`; `Categorías`, `Categoría`. Los datos existentes se validan antes de escribir y nunca se borran al reconectar. `Resumen` es opcional y no se modifica; los helpers históricos de fórmula se conservan con sus tests.

## Pruebas

```sh
npm test
npx wrangler deploy --dry-run
```

Las pruebas usan Google simulado y claves RSA efímeras de prueba; no acceden a Drive. Cubren validación de identidad y cookies, expiración y manipulación de sesiones, CSRF, planilla fija, estructuras incompatibles, importes, categorías, concurrencia y respuestas perdidas. La prueba real requiere configurar secretos, autorizar el origen OAuth, entrar con tu cuenta y comprobar una fila en Sheets.

Para desarrollo completo, ejecutá desde el repositorio del frontend `npx wrangler dev -c wrangler.jsonc -c ..\expense-tracker-api\wrangler.jsonc`, luego de `npm run prepare:deploy`. Los dos Workers deben estar activos para resolver el Service Binding. No expongas el servidor local a Internet.

La API valida importes, fechas y categorías por su cuenta. `lib/domain.js` y el módulo de dominio del frontend son copias autónomas; mantené sus reglas y pruebas coordinadas cuando cambie el contrato. La API no importa archivos del checkout del frontend.

Fuentes oficiales: [cuentas de servicio](https://developers.google.com/identity/protocols/oauth2/service-account), [verificación de ID tokens](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token), [Cloudflare Secrets](https://developers.cloudflare.com/workers/configuration/secrets/), [Service Bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/).
