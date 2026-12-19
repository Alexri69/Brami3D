-- ============================================================================
-- Brami3D — sql/035: enlace de reseñas del taller
-- ============================================================================
-- Ejecutar una sola vez. Es idempotente.
-- config.resena_url: enlace para que el cliente deje una reseña (Google u otro).
-- La app lo pone en la factura (con QR), en el mensaje de la factura y en el
-- botón ⭐ «Pedir reseña» de los pedidos entregados. Vacío = no sale nada.
-- ============================================================================

alter table public.config add column if not exists resena_url text;
