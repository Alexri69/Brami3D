-- ============================================================================
-- Brami3D — sql/038: control idempotente de aviso al aceptar presupuesto
-- ============================================================================
-- Ejecutar una sola vez. Es idempotente.
-- Marca en pedidos.aviso_aceptado si ya se envió el aviso (email + push) al
-- taller cuando el cliente aceptó el presupuesto en p.html, evitando duplicados.
-- ============================================================================

alter table public.pedidos add column if not exists aviso_aceptado boolean not null default false;

update public.pedidos
   set aviso_aceptado = true
 where aceptado = true
   and aviso_aceptado = false;

notify pgrst, 'reload schema';
