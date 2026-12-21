-- ============================================================================
-- Brami3D — sql/037: correcciones de solicitudes web y limpieza de archivos
-- ============================================================================
-- Ejecutar una sola vez. Es idempotente.
-- 1) aceptar_presupuesto(tok): cuando el cliente acepta online un presupuesto
--    nacido como 'solicitud' (formulario web), pasa automáticamente a
--    'pendiente' para entrar en Agenda, Dashboard y cola de producción.
-- 2) Normaliza cualquier pedido antiguo en 'solicitud' que ya estuviera aceptado.
-- 3) purgar_archivos_fantasma(p_uid): limpia filas de `public.archivos` de
--    solicitudes web (>2 min) cuyo PUT firmado a Storage no llegó a completarse.
-- ============================================================================

create or replace function public.aceptar_presupuesto(tok text)
returns json
language sql
security definer
set search_path = public
as $$
  update public.pedidos
     set aceptado = true,
         aceptado_fecha = coalesce(aceptado_fecha, now()),
         estado = case when estado = 'solicitud' then 'pendiente' else estado end
   where share_token = tok
  returning json_build_object('ok', true, 'aceptado_fecha', aceptado_fecha, 'estado', estado);
$$;

grant execute on function public.aceptar_presupuesto(text) to anon, authenticated;

update public.pedidos
   set estado = 'pendiente'
 where estado = 'solicitud'
   and aceptado = true;

create or replace function public.purgar_archivos_fantasma(p_uid uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  borrados integer := 0;
begin
  if auth.role() = 'service_role' and p_uid is not null then
    v_uid := p_uid;
  else
    v_uid := auth.uid();
  end if;
  if v_uid is null then
    return 0;
  end if;
  with d as (
    delete from public.archivos a
     where a.user_id = v_uid
       and a.storage_path like (v_uid::text || '/solicitudes/%')
       and a.created_at < now() - interval '2 minutes'
       and not exists (
         select 1
           from storage.objects s
          where s.bucket_id = 'archivos'
            and s.name = a.storage_path
       )
    returning 1
  )
  select count(*) into borrados from d;
  return borrados;
end;
$$;

grant execute on function public.purgar_archivos_fantasma(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
