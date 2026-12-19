-- ============================================================================
-- Brami3D — sql/036: precios con impuesto incluido
-- ============================================================================
-- Ejecutar una sola vez. Es idempotente.
-- config.impuesto_incluido: si es true, el precio del pedido ya lleva el
-- impuesto (IVA/IGIC). La factura lo desglosa hacia dentro (base = precio /
-- (1 + tipo)) en vez de sumarlo encima, y el presupuesto dice «incluido».
-- get_presupuesto_publico devuelve también impuesto_incluido para p.html.
-- ============================================================================

alter table public.config add column if not exists impuesto_incluido boolean not null default false;

CREATE OR REPLACE FUNCTION public.get_presupuesto_publico(tok text)
 RETURNS json
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    'impuesto_incluido', coalesce(cfg.impuesto_incluido, false),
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
$function$;
