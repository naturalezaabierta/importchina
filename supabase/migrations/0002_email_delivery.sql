-- ============================================================================
-- 0002: seguimiento del correo de entrega
-- ============================================================================
alter table public.orders
  add column if not exists delivery_email_sent_at timestamptz,
  add column if not exists delivery_email_error   text,
  add column if not exists delivery_email_to      text;
