-- ============================================================================
-- Brami3D — sql/040: resumen diario de errores de la app por correo
-- ============================================================================
-- Todos los días a las 07:00 UTC → Edge Function avisar-errores (solo escribe si
-- hubo errores). Desplegar ANTES la función. Reutiliza la orden del cron mensual
-- para no escribir aquí el CRON_SECRET; si rota, volver a ejecutar este archivo.
do $$
declare orden text;
begin
  select replace(command, '/functions/v1/backup-mensual', '/functions/v1/avisar-errores') into orden
    from cron.job where jobname = 'brami3d-backup-mensual';
  if orden is null or orden not like '%/functions/v1/avisar-errores%' then
    raise exception 'No se pudo preparar la orden desde brami3d-backup-mensual';
  end if;
  -- pg_net corta a los 5 s por defecto y la función puede tardar algo más.
  orden := replace(orden, $a$'{}'::jsonb$a$, $b$'{}'::jsonb, timeout_milliseconds := 30000$b$);
  if orden not like '%timeout_milliseconds%' then
    raise exception 'No se pudo ampliar el tiempo de espera';
  end if;
  perform cron.schedule('brami3d-avisar-errores', '0 7 * * *', orden);
end $$;
