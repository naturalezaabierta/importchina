-- ============================================================================
-- CHINA FREIGHT SECRETS · esquema inicial
-- Ejecutar en el SQL Editor de Supabase (o con `supabase db push`).
-- Idempotente: se puede volver a ejecutar sin perder datos.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Configuración global (precio, tasa, datos de Pago Móvil, interruptores)
-- ---------------------------------------------------------------------------
create table if not exists public.app_settings (
  id                       int primary key default 1 check (id = 1),
  product_name             text        not null default 'China Freight Secrets',
  price_usd                numeric(10,2) not null default 9.99,
  regular_price_usd        numeric(10,2) not null default 19.99,
  rate_bs                  numeric(14,2) not null default 0,
  rate_updated_at          timestamptz,
  rate_source              text,
  pm_enabled               boolean     not null default true,
  pm_bank                  text        not null default 'Banco de Venezuela',
  pm_phone                 text        not null default '04128925431',
  pm_id                    text        not null default 'V-13161155',
  pm_holder                text        not null default '',
  pm_concept               text        not null default 'Pago Móvil',
  crypto_enabled           boolean     not null default true,
  nowpayments_enabled      boolean     not null default false,
  offer_ends_at            timestamptz,
  support_whatsapp         text        not null default '+584128925431',
  support_email            text        not null default 'usacelular2016@gmail.com',
  download_window_hours    int         not null default 72,
  updated_at               timestamptz not null default now()
);

insert into public.app_settings (id, offer_ends_at)
values (1, '2026-12-31 23:59:59-04')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Administradores del panel
-- ---------------------------------------------------------------------------
create table if not exists public.admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  email      text,
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------------
-- 3. Pedidos
-- ---------------------------------------------------------------------------
create table if not exists public.orders (
  id                 uuid primary key default gen_random_uuid(),
  code               text        not null unique,
  access_token       uuid        not null default gen_random_uuid(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  buyer_name         text        not null,
  email              text        not null,
  phone              text,
  method             text        not null check (method in ('pago_movil', 'crypto')),
  amount_usd         numeric(10,2) not null,
  amount_bs          numeric(14,2),
  rate_bs            numeric(14,2),
  reference          text,
  proof_path         text,
  status             text        not null default 'pending'
                     check (status in ('pending', 'verifying', 'approved', 'rejected', 'expired')),
  crypto_invoice_id  text,
  crypto_invoice_url text,
  crypto_status      text,
  crypto_amount      numeric(20,8),
  crypto_currency    text,
  admin_note         text,
  reviewed_by        uuid references auth.users (id),
  reviewed_at        timestamptz,
  approved_at        timestamptz,
  download_count     int         not null default 0,
  last_download_at   timestamptz,
  ip                 text,
  meta               jsonb       not null default '{}'::jsonb
);

create index if not exists orders_created_at_idx on public.orders (created_at desc);
create index if not exists orders_status_idx     on public.orders (status);
create index if not exists orders_email_idx      on public.orders (lower(email));
create index if not exists orders_code_idx       on public.orders (code);

create table if not exists public.order_events (
  id         bigserial primary key,
  order_id   uuid not null references public.orders (id) on delete cascade,
  created_at timestamptz not null default now(),
  type       text not null,
  message    text,
  actor      text
);

create index if not exists order_events_order_idx on public.order_events (order_id, created_at desc);

-- updated_at automático
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists orders_touch on public.orders;
create trigger orders_touch before update on public.orders
for each row execute function public.touch_updated_at();

drop trigger if exists settings_touch on public.app_settings;
create trigger settings_touch before update on public.app_settings
for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Configuración pública (lo que la landing puede leer sin autenticarse)
-- ---------------------------------------------------------------------------
create or replace function public.public_config()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'product_name',        s.product_name,
    'price_usd',           s.price_usd,
    'regular_price_usd',   s.regular_price_usd,
    'rate_bs',             s.rate_bs,
    'rate_updated_at',     s.rate_updated_at,
    'rate_source',         s.rate_source,
    'pm_enabled',          s.pm_enabled,
    'pm_bank',             s.pm_bank,
    'pm_phone',            s.pm_phone,
    'pm_id',               s.pm_id,
    'pm_holder',           s.pm_holder,
    'pm_concept',          s.pm_concept,
    'crypto_enabled',      s.crypto_enabled,
    'offer_ends_at',       s.offer_ends_at,
    'support_whatsapp',    s.support_whatsapp,
    'support_email',       s.support_email,
    'download_window_hours', s.download_window_hours
  )
  from public.app_settings s
  where s.id = 1;
$$;

-- ---------------------------------------------------------------------------
-- 5. Crear pedido (única vía de escritura pública)
-- ---------------------------------------------------------------------------
create or replace function public.create_order(
  p_name       text,
  p_email      text,
  p_phone      text,
  p_method     text,
  p_reference  text default null,
  p_proof_path text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s           public.app_settings;
  v_ip        text;
  v_code      text;
  v_id        uuid;
  v_token     uuid;
  v_amount_bs numeric(14,2);
  v_recent    int;
  i           int;
begin
  select * into s from public.app_settings where id = 1;
  if s.id is null then
    raise exception 'not_configured';
  end if;

  p_name       := btrim(coalesce(p_name, ''));
  p_email      := lower(btrim(coalesce(p_email, '')));
  p_phone      := btrim(coalesce(p_phone, ''));
  p_reference  := nullif(btrim(coalesce(p_reference, '')), '');
  p_proof_path := nullif(btrim(coalesce(p_proof_path, '')), '');

  if length(p_name) < 2 or length(p_name) > 120 then
    raise exception 'invalid_name';
  end if;
  if length(p_email) > 160 or p_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$' then
    raise exception 'invalid_email';
  end if;
  if length(p_phone) < 6 or length(p_phone) > 32 then
    raise exception 'invalid_phone';
  end if;
  if p_method not in ('pago_movil', 'crypto') then
    raise exception 'invalid_method';
  end if;
  if p_method = 'pago_movil' and not s.pm_enabled then
    raise exception 'method_unavailable';
  end if;
  if p_method = 'crypto' and not s.crypto_enabled then
    raise exception 'method_unavailable';
  end if;
  if p_reference is not null and length(p_reference) > 500 then
    raise exception 'invalid_reference';
  end if;
  if p_proof_path is not null
     and p_proof_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|pdf)$' then
    raise exception 'invalid_proof';
  end if;

  v_ip := coalesce((current_setting('request.headers', true)::json ->> 'x-forwarded-for'), 'unknown');
  v_ip := split_part(v_ip, ',', 1);

  select count(*) into v_recent
  from public.orders o
  where o.ip = v_ip and o.created_at > now() - interval '30 minutes';
  if v_recent >= 6 then
    raise exception 'rate_limited';
  end if;

  select count(*) into v_recent
  from public.orders o
  where o.email = p_email and o.created_at > now() - interval '15 minutes';
  if v_recent >= 2 then
    raise exception 'duplicate_order';
  end if;

  if p_method = 'pago_movil' then
    if coalesce(s.rate_bs, 0) <= 0 then
      raise exception 'rate_missing';
    end if;
    v_amount_bs := round(s.price_usd * s.rate_bs, 2);
  end if;

  for i in 1..5 loop
    v_code := 'CFS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    begin
      insert into public.orders (code, buyer_name, email, phone, method, amount_usd, amount_bs, rate_bs, reference, proof_path, ip)
      values (v_code, p_name, p_email, p_phone, p_method, s.price_usd, v_amount_bs, s.rate_bs, p_reference, p_proof_path, v_ip)
      returning id, access_token into v_id, v_token;
      exit;
    exception when unique_violation then
      v_id := null;
    end;
  end loop;

  if v_id is null then
    raise exception 'could_not_create';
  end if;

  insert into public.order_events (order_id, type, message, actor)
  values (v_id, 'created', 'Pedido creado por el comprador', 'buyer');

  return jsonb_build_object(
    'code', v_code,
    'token', v_token,
    'status', 'pending',
    'method', p_method,
    'amount_usd', s.price_usd,
    'amount_bs', v_amount_bs,
    'rate_bs', s.rate_bs,
    'support_whatsapp', s.support_whatsapp,
    'download_window_hours', s.download_window_hours
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Consultar estado (por token secreto o por código + email)
-- ---------------------------------------------------------------------------
create or replace function public.order_status(
  p_code  text default null,
  p_email text default null,
  p_token uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  o public.orders;
begin
  if p_token is not null then
    select * into o from public.orders where access_token = p_token;
  else
    select * into o
    from public.orders
    where upper(code) = upper(btrim(coalesce(p_code, '')))
      and lower(email) = lower(btrim(coalesce(p_email, '')));
  end if;

  if o.id is null then
    return null;
  end if;

  return jsonb_build_object(
    'code', o.code,
    'status', o.status,
    'method', o.method,
    'amount_usd', o.amount_usd,
    'amount_bs', o.amount_bs,
    'rate_bs', o.rate_bs,
    'buyer_name', o.buyer_name,
    'created_at', o.created_at,
    'approved_at', o.approved_at,
    'crypto_status', o.crypto_status,
    'crypto_invoice_url', o.crypto_invoice_url,
    'download_count', o.download_count,
    'download_window_hours', (select download_window_hours from public.app_settings where id = 1)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6.b Enviar referencia / comprobante (segundo paso del comprador)
-- ---------------------------------------------------------------------------
create or replace function public.submit_payment_proof(
  p_token      uuid default null,
  p_reference  text default null,
  p_proof_path text default null,
  p_code       text default null,
  p_email      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
begin
  if p_token is not null then
    select * into o from public.orders where access_token = p_token;
  else
    select * into o
    from public.orders
    where upper(code) = upper(btrim(coalesce(p_code, '')))
      and lower(email) = lower(btrim(coalesce(p_email, '')));
  end if;

  if o.id is null then
    raise exception 'order_not_found';
  end if;
  if o.status in ('approved', 'rejected', 'expired') then
    raise exception 'order_closed';
  end if;
  if o.method <> 'pago_movil' then
    raise exception 'not_applicable';
  end if;

  p_reference  := nullif(btrim(coalesce(p_reference, '')), '');
  p_proof_path := nullif(btrim(coalesce(p_proof_path, '')), '');

  if p_reference is null and p_proof_path is null then
    raise exception 'missing_proof';
  end if;
  if p_reference is not null and length(p_reference) > 500 then
    raise exception 'invalid_reference';
  end if;
  if p_proof_path is not null
     and p_proof_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|pdf)$' then
    raise exception 'invalid_proof';
  end if;

  update public.orders
     set reference  = coalesce(p_reference, reference),
         proof_path = coalesce(p_proof_path, proof_path),
         status     = 'verifying'
   where id = o.id;

  insert into public.order_events (order_id, type, message, actor)
  values (o.id, 'proof_submitted', 'El comprador envió su referencia o comprobante', 'buyer');

  return jsonb_build_object('ok', true, 'status', 'verifying');
end;
$$;

revoke all on function public.submit_payment_proof(uuid, text, text, text, text) from public;
grant execute on function public.submit_payment_proof(uuid, text, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6.c Sello de revisión y bitácora automática al cambiar de estado
-- ---------------------------------------------------------------------------
create or replace function public.orders_before_update()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status then
    new.reviewed_at := now();
    if auth.uid() is not null then
      new.reviewed_by := auth.uid();
    end if;
    if new.status = 'approved' then
      new.approved_at := coalesce(new.approved_at, now());
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists orders_before_update on public.orders;
create trigger orders_before_update before update on public.orders
for each row execute function public.orders_before_update();

create or replace function public.orders_after_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    insert into public.order_events (order_id, type, message, actor)
    values (
      new.id,
      'status_' || new.status,
      'Estado: ' || old.status || ' → ' || new.status,
      case when auth.uid() is null then 'system' else 'admin' end
    );
  end if;
  return new;
end;
$$;

drop trigger if exists orders_after_update on public.orders;
create trigger orders_after_update after update on public.orders
for each row execute function public.orders_after_update();

-- ---------------------------------------------------------------------------
-- 7. RLS
-- ---------------------------------------------------------------------------
alter table public.app_settings enable row level security;
alter table public.admins       enable row level security;
alter table public.orders       enable row level security;
alter table public.order_events enable row level security;

drop policy if exists "settings_admin_all" on public.app_settings;
create policy "settings_admin_all" on public.app_settings
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins_self_read" on public.admins;
create policy "admins_self_read" on public.admins
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "orders_admin_all" on public.orders;
create policy "orders_admin_all" on public.orders
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "events_admin_all" on public.order_events;
create policy "events_admin_all" on public.order_events
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------------
-- 8. Storage: comprobantes privados + PDF del producto privado
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('proofs',  'proofs',  false, 5242880, array['image/jpeg','image/png','image/webp','application/pdf']),
  ('product', 'product', false, 52428800, array['application/pdf'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Los comprobantes suben con URL firmada emitida por la función proof-upload,
-- así que no existe política de inserción anónima en el bucket.
drop policy if exists "proofs_anon_insert" on storage.objects;

drop policy if exists "proofs_admin_read" on storage.objects;
create policy "proofs_admin_read" on storage.objects
  for select to authenticated using (bucket_id = 'proofs' and public.is_admin());

drop policy if exists "proofs_admin_delete" on storage.objects;
create policy "proofs_admin_delete" on storage.objects
  for delete to authenticated using (bucket_id = 'proofs' and public.is_admin());

drop policy if exists "product_admin_all" on storage.objects;
create policy "product_admin_all" on storage.objects
  for all to authenticated using (bucket_id = 'product' and public.is_admin())
  with check (bucket_id = 'product' and public.is_admin());

-- ---------------------------------------------------------------------------
-- 9. Permisos de ejecución
-- ---------------------------------------------------------------------------
revoke all on function public.create_order(text, text, text, text, text, text) from public;
grant execute on function public.create_order(text, text, text, text, text, text) to anon, authenticated;

revoke all on function public.order_status(text, text, uuid) from public;
grant execute on function public.order_status(text, text, uuid) to anon, authenticated;

grant execute on function public.public_config() to anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 10. Realtime para el panel (nuevos pedidos en vivo)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.orders;
    exception
      when duplicate_object then null;
      when undefined_object then null;
    end;
  end if;
end $$;
