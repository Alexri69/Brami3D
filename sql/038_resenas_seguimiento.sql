-- ============================================================================
-- Brami3D — sql/038: a quién pedir reseña y a quién ya se le pidió
-- ============================================================================
-- Ejecutar una sola vez. Es idempotente.
-- pedidos.entregado_en: cuándo pasó a «entregado». Lo pone el trigger, así vale
--   desde cualquier pantalla (ficha, Agenda, cambio en grupo, sin conexión).
-- clientes.resena_estado: null (sin pedir) | 'pedida' | 'descartada'.
-- config.resena_firma: nombre de quien firma el mensaje («Soy Alex, de …»).
-- ============================================================================

alter table public.pedidos  add column if not exists entregado_en  timestamptz;
alter table public.clientes add column if not exists resena_estado text;
alter table public.clientes add column if not exists resena_fecha  timestamptz;
alter table public.config   add column if not exists resena_firma  text;

alter table public.clientes drop constraint if exists clientes_resena_estado_ok;
alter table public.clientes add constraint clientes_resena_estado_ok
  check (resena_estado is null or resena_estado in ('pedida','descartada'));

create or replace function public.marcar_entregado_en()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.estado is distinct from 'entregado' then
    new.entregado_en := null;
  elsif new.entregado_en is null then
    if tg_op = 'INSERT' then
      -- Alta directa como entregado (o copia restaurada): la fecha que se conozca.
      new.entregado_en := coalesce(new.fecha_cobrado::timestamptz, new.fecha::timestamptz, now());
    elsif old.estado is distinct from 'entregado' then
      new.entregado_en := now();
    else
      new.entregado_en := old.entregado_en;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_marcar_entregado_en on public.pedidos;

-- Pedidos ya entregados: solo los de los últimos 60 días (los antiguos se quedan
-- en null y no salen en la lista). El trigger se crea después para no interferir.
update public.pedidos
   set entregado_en = coalesce(fecha_cobrado::timestamptz, created_at)
 where estado = 'entregado' and entregado_en is null
   and coalesce(fecha_cobrado::timestamptz, created_at) > now() - interval '60 days';

create trigger trg_marcar_entregado_en
  before insert or update on public.pedidos
  for each row execute function public.marcar_entregado_en();
