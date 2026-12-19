-- ============================================================================
-- Brami3D — sql/032: amortización por hora de impresora y condiciones de pago
-- ============================================================================
-- Ejecutar en Supabase SQL Editor una sola vez. Es idempotente y NO borra ni
-- altera datos existentes (usa valores por defecto compatibles con lo actual).
--
-- 1) impresoras.coste_hora: amortización / desgaste de máquina en €/h (por
--    defecto 0 para que los pedidos ya existentes conserven su cálculo).
-- 2) config.anticipo_pct (default 50), config.validez_dias (default 15) y
--    config.condiciones_pago (texto libre opcional) para presupuestos PDF,
--    mensajes y enlace público p.html.
-- 3) get_presupuesto_publico(tok): mantiene el saneado de líneas de sql/031
--    (sin exponer precioKg ni filamentoId) y añade anticipo_pct, validez_dias
--    y condiciones_pago del taller.
-- ============================================================================

alter table public.impresoras
  add column if not exists coste_hora numeric not null default 0;

alter table public.config
  add column if not exists anticipo_pct integer not null default 50,
  add column if not exists validez_dias integer not null default 15,
  add column if not exists condiciones_pago text;

create or replace function public.get_presupuesto_publico(tok text)
returns json
language sql
security definer
set search_path = public
as $$
  select json_build_object(
    'proyecto',         p.proyecto,
    'pres_num',         p.pres_num,
    'lineas',           case
                          when p.lineas is not null and jsonb_typeof(p.lineas::jsonb) = 'array' then (
                            select coalesce(json_agg(json_build_object(
                              'nombre', coalesce(elem->>'nombre', ''),
                              'qty',    case
                                          when (elem->>'qty') ~ '^[0-9]+$' and (elem->>'qty')::int > 0
                                            then (elem->>'qty')::int
                                          else 1
                                        end,
                              'peso',   case
                                          when (elem->>'peso') ~ '^[0-9]+(\.[0-9]+)?$' and (elem->>'peso')::numeric > 0
                                            then round((elem->>'peso')::numeric, 2)
                                          when jsonb_typeof(elem->'filamentos') = 'array' then (
                                            select nullif(round(coalesce(sum(
                                              case
                                                when (f->>'peso') ~ '^[0-9]+(\.[0-9]+)?$' then (f->>'peso')::numeric
                                                else 0
                                              end
                                            ), 0), 2), 0)
                                            from jsonb_array_elements(elem->'filamentos') as f
                                          )
                                          else null
                                        end
                            )), '[]'::json)
                            from jsonb_array_elements(p.lineas::jsonb) as elem
                          )
                          else '[]'::json
                        end,
    'material',         p.material,
    'peso',             p.peso,
    'notas',            p.notas,
    'precio',           coalesce(p.precio_publico, p.precio_final),
    'tipo_iva',         cfg.tipo_iva,
    'nombre_impuesto',  cfg.nombre_impuesto,
    'tipo_iva2',        cfg.tipo_iva2,
    'nombre_impuesto2', cfg.nombre_impuesto2,
    'moneda',           cfg.moneda,
    'aceptado',         p.aceptado,
    'aceptado_fecha',   p.aceptado_fecha,
    'estado',           p.estado,
    'fecha_entrega',    p.fecha_entrega,
    'cliente_nombre',   c.nombre,
    'empresa',          cfg.empresa,
    'logo',             cfg.logo,
    'telefono',         cfg.telefono,
    'email',            cfg.email,
    'web',              cfg.web,
    'anticipo_pct',     coalesce(cfg.anticipo_pct, 50),
    'validez_dias',     coalesce(cfg.validez_dias, 15),
    'condiciones_pago', cfg.condiciones_pago
  )
  from pedidos p
  left join clientes c   on c.id = p.cliente_id
  left join config   cfg on cfg.user_id = p.user_id
  where p.share_token = tok
  limit 1;
$$;

revoke all on function public.get_presupuesto_publico(text) from public;
grant execute on function public.get_presupuesto_publico(text) to anon, authenticated;

notify pgrst, 'reload schema';
