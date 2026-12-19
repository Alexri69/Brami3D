-- ============================================================================
-- Brami3D — sql/031: correcciones de privacidad en presupuesto público y crons
-- ============================================================================
-- Ejecutar en Supabase SQL Editor una sola vez. Es idempotente.
--
-- 1) get_presupuesto_publico(tok):
--    congelarPreciosLineas() guarda en pedidos.lineas el coste real de compra
--    del filamento del taller (precioKg) y filamentoId. Antes se devolvía
--    p.lineas entero (y p.tiempo_impresion) al visitante anónimo de p.html.
--    Ahora se sanea cada línea en servidor dejando SOLO {nombre, qty, peso}
--    (sumando los gramos si es multifilamento) y sin tiempo_impresion.
--
-- 2) cron_heartbeat:
--    Quita la política SELECT pública sobre la tabla (exponía en `resultado`
--    conteos internos de usuarios y campañas) y publica en su lugar la RPC
--    `estado_crons()`, que devuelve únicamente `{nombre, ultimo}` para el
--    chequeo semanal de GitHub Actions (`scripts/verificar_crons.py`).
-- ============================================================================

-- 1) Presupuesto público sin costes internos del taller -----------------------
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
    'web',              cfg.web
  )
  from pedidos p
  left join clientes c   on c.id = p.cliente_id
  left join config   cfg on cfg.user_id = p.user_id
  where p.share_token = tok
  limit 1;
$$;

revoke all on function public.get_presupuesto_publico(text) from public;
grant execute on function public.get_presupuesto_publico(text) to anon, authenticated;

-- 2) Latido de crons sin exponer métricas internas de negocio -----------------
drop policy if exists "heartbeat_lectura_publica" on public.cron_heartbeat;

drop policy if exists "heartbeat_solo_admin" on public.cron_heartbeat;
create policy "heartbeat_solo_admin"
  on public.cron_heartbeat for select
  to authenticated
  using (public.is_admin());

create or replace function public.estado_crons()
returns json
language sql
security definer
set search_path = public
as $$
  select coalesce(
    json_agg(json_build_object('nombre', nombre, 'ultimo', ultimo) order by nombre),
    '[]'::json
  )
  from public.cron_heartbeat;
$$;

revoke all on function public.estado_crons() from public;
grant execute on function public.estado_crons() to anon, authenticated;

notify pgrst, 'reload schema';
