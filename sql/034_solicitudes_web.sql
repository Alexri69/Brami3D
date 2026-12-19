-- ============================================================================
-- Brami3D — sql/034: solicitudes de presupuesto desde la web (brami3d.app)
-- ============================================================================
-- Ejecutar en Supabase SQL Editor una sola vez. Es idempotente y NO toca datos.
--
-- El formulario «Solicitud de presupuesto» de WordPress (CF7 810) llama a la
-- Edge Function `solicitud-web`, que crea (o reutiliza) el cliente y un pedido
-- en estado 'solicitud' en la cuenta del taller, y deja los archivos del
-- cliente en Storage (`archivos/{uid}/solicitudes/{pedido}/…`).
--
-- archivos.pedido_id une cada archivo a su pedido para mostrarlo en la ficha.
-- Si se borra el pedido, el archivo queda suelto en «Archivos» (no se pierde).
-- ============================================================================

alter table public.archivos
  add column if not exists pedido_id uuid references public.pedidos(id) on delete set null;

create index if not exists archivos_pedido_id_idx on public.archivos (pedido_id)
  where pedido_id is not null;
