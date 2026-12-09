# China Freight Secrets · tienda + panel de ventas

## Estado actual (ya configurado)

- Tienda publicada: **https://naturalezaabierta.github.io/importchina/**
- Panel: **https://naturalezaabierta.github.io/importchina/admin/**
- Consulta de pedidos: **https://naturalezaabierta.github.io/importchina/pedido.html**
- Proyecto Supabase: **`hypcivovrhtaaqgxffxf`** (`https://hypcivovrhtaaqgxffxf.supabase.co`, us-east-1)
- Esquema, RLS, buckets privados (`proofs`, `product`), tasa inicial (Bs 936,96) y PDF cargado.
- Funciones desplegadas: `get-download`, `proof-upload`, `nowpayments-invoice`, `nowpayments-webhook`, `rate-bs`.
- NOWPayments conectado (API key + IPN secret) y probado con factura real y webhook firmado.
- Usuario administrador: **`usacelular2016@gmail.com`** (contraseña entregada en el chat; cámbiala en Ajustes → Seguridad).
- El PDF ya no está en el repositorio público: se entrega solo por Supabase Storage.

Landing de venta del PDF (`index.html`), página de estado del pedido (`pedido.html`) y panel privado
de administración (`admin/`). Todo estático en GitHub Pages, con Supabase como base de datos,
autenticación y almacenamiento privado del PDF.

```
index.html        Landing + checkout (Pago Móvil / cripto)
pedido.html       Consulta de pedido + descarga automática al aprobarse
admin/            Panel: login, resumen, pedidos, ajustes
assets/config.js  URL y clave pública de Supabase
vendor/           supabase-js (sin CDN, funciona en Venezuela)
supabase/
  migrations/0001_init.sql        Esquema, RLS, funciones y buckets
  functions/get-download/         Enlaces firmados del PDF
  functions/proof-upload/         URL firmada para subir comprobantes
  functions/send-delivery/        Correo con el enlace al aprobar
  functions/nowpayments-invoice/  Crear factura cripto
  functions/nowpayments-webhook/  Confirmar pago cripto (IPN)
  functions/rate-bs/              Traer tasa BCV y guardarla
```

## Flujo de una venta con Pago Móvil

1. El comprador completa nombre, correo y WhatsApp → se crea el pedido y se fija el monto exacto
   en bolívares con la tasa vigente.
2. Paga a **Banco de Venezuela · 0412-8925431 · V-13161155** y envía el número de referencia
   (y comprobante opcional) en la misma pantalla.
3. El pedido pasa a **En verificación** y aparece en el panel.
4. En el panel: **Aprobar y habilitar descarga**.
5. La página del comprador detecta la aprobación sola y descarga el PDF; el enlace firmado vence
   en 5 minutos y cada descarga queda registrada.

## Flujo con criptomonedas

1. El comprador elige cripto → el pedido se crea y se abre la pasarela **NOWPayments**.
2. Paga en USDT/BTC/ETH/BNB…
3. El webhook de NOWPayments (firma HMAC-SHA512) marca el pedido como **Aprobado**.
4. La descarga se habilita automáticamente.

## Puesta en marcha (una sola vez)

### 1. Proyecto de Supabase

Crear un proyecto gratuito en <https://supabase.com>. Anotar:

- **Project URL**: `https://<ref>.supabase.co`
- **anon / publishable key**
- **service_role key** (solo para secretos del servidor, nunca en el repo)
- **Personal Access Token** de <https://supabase.com/dashboard/account/tokens> (para automatizar)

### 2. Base de datos

Abrir **SQL Editor** y pegar el contenido completo de `supabase/migrations/0001_init.sql`.
Crea tablas, políticas RLS, funciones y los buckets privados `proofs` y `product`.

### 3. Usuario administrador

1. **Authentication → Users → Add user**: correo + contraseña (marca "Auto confirm").
2. En SQL Editor:

```sql
insert into public.admins (user_id, email)
select id, email from auth.users where email = 'usacelular2016@gmail.com'
on conflict (user_id) do nothing;
```

Entrar al panel en `https://<usuario>.github.io/<repo>/admin/`.

### 4. Archivo del producto

Subir el PDF al bucket **`product`** (privado), en la raíz, con cualquier nombre `.pdf`.
La función `get-download` toma el primer PDF del bucket. Para fijarlo:

```
PRODUCT_BUCKET=product
PRODUCT_FILE=guia-china-freight-secrets.pdf
```

**Importante:** borrar `guia-china-freight-secrets.pdf` del repositorio público. Mientras siga en el
repo, cualquiera puede descargarlo gratis desde GitHub Pages.

### 5. Funciones Edge y secretos

```bash
supabase login
supabase link --project-ref <ref>
supabase functions deploy get-download      --no-verify-jwt
supabase functions deploy proof-upload      --no-verify-jwt
supabase functions deploy nowpayments-invoice --no-verify-jwt
supabase functions deploy nowpayments-webhook --no-verify-jwt
supabase functions deploy rate-bs           --no-verify-jwt

supabase secrets set \
  NOWPAYMENTS_API_KEY=... \
  NOWPAYMENTS_IPN_SECRET=... \
  SITE_URL=https://<usuario>.github.io/<repo>
```

- `get-download` y `nowpayments-invoice` no usan JWT: validan el token secreto del pedido en la base.
- `nowpayments-webhook` valida la firma con `NOWPAYMENTS_IPN_SECRET`.
- `rate-bs` valida el JWT del administrador contra la tabla `admins`.

### 6. Configuración del frontend

Editar `assets/config.js`:

```js
window.CFS_CONFIG = {
  SUPABASE_URL: "https://<ref>.supabase.co",
  SUPABASE_ANON_KEY: "<anon key>",
  ADMIN_PATH: "admin/",
  PRODUCT_FILE: "guia-china-freight-secrets.pdf"
};
```

### 7. NOWPayments

1. Crear cuenta en <https://nowpayments.io>, sección **API keys** → generar una.
2. **Payment settings → IPN secret** → generar.
3. IPN callback URL: `https://<ref>.supabase.co/functions/v1/nowpayments-webhook`.
4. Añadir ambos valores con `supabase secrets set`.

### 8. Publicar

Subir `index.html`, `pedido.html`, `admin/`, `assets/`, `vendor/` al repositorio.
GitHub Pages ya está activo en la rama `main`.

## Entrega al comprador (sin correo)

No hace falta proveedor de correo. Al aprobar un pago:

1. La descarga se habilita al instante en la página del pedido (si la tiene abierta, se descarga sola).
2. El enlace personal `pedido.html?t=…` queda guardado en el navegador del comprador y funciona 7 días.
3. En el panel, **📲 Enviar mi guía por WhatsApp** abre la conversación con el mensaje y el enlace listos.

El correo es opcional: actívalo en **Ajustes → Enviar el PDF por correo al aprobar** solo cuando tengas
un proveedor configurado (Brevo o Resend).

## Correo de entrega (opcional)

Al aprobar un pago (o al confirmarse un pago cripto), la función `send-delivery` envía al comprador
un correo con el enlace de descarga firmado (7 días). Soporta **Brevo**, **Resend** o SMTP.

```bash
supabase secrets set \
  BREVO_API_KEY=xxxxx \
  EMAIL_FROM=usacelular2016@gmail.com \
  EMAIL_FROM_NAME="China Freight Secrets" \
  SUPPORT_WHATSAPP=+584128925431
```

En Brevo: crear cuenta gratis (300 correos/día) → *Senders* → verificar el correo remitente →
*SMTP & API* → API Keys → crear clave v3. Sin clave configurada, el panel muestra el error y el
comprador puede descargar igual desde su página de pedido.

## Operación diaria

- **Resumen**: ingresos del mes, pedidos, pendientes por revisar, conversión, gráfico de 14 días.
- **Pedidos**: buscar por código/correo/teléfono/referencia, filtrar por estado, método y fechas,
  exportar CSV, abrir el detalle con comprobante e historial.
- **Aprobar** un pago: habilita la descarga al instante (el comprador no necesita recargar).
- **Rechazar**: el comprador ve el aviso y el botón de WhatsApp.
- **Registrar venta manual**: para pagos recibidos por fuera de la web; queda aprobada de una vez.
- **Ajustes**: precio, oferta, datos de Pago Móvil, tasa (botón "Traer tasa BCV"), interruptores de
  métodos, contactos y ventana de descarga.

## Seguridad

- El navegador solo usa la clave **pública**; la `service_role` vive en secretos de Supabase.
- RLS: sin sesión de administrador, nadie puede leer pedidos, comprobantes ni el PDF.
- El comprobante se sube a un bucket privado; el panel genera enlaces firmados de 10 minutos.
- La descarga exige pedido aprobado + token secreto (o código + correo) y está limitada a 30 por pedido.
- Los pedidos públicos pasan por `create_order`, con validación y límite por IP.

## Estructura de datos

`orders` · pedido con estado (`pending`, `verifying`, `approved`, `rejected`, `expired`), monto USD,
monto Bs con la tasa aplicada, referencia, comprobante, datos cripto y contadores de descarga.
`order_events` · bitácora automática de cada cambio.
`app_settings` · precio, oferta, tasa, datos de Pago Móvil, contactos e interruptores.
`admins` · quién puede entrar al panel.
