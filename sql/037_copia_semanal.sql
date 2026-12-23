-- ============================================================================
-- Brami3D — sql/037: copia semanal del taller por correo (fuera de Supabase)
-- ============================================================================
-- Lunes 06:30 UTC → Edge Function backup-mensual con body {"semanal":true}.
-- Reutiliza la orden del cron mensual para no escribir aquí el CRON_SECRET.
-- Si el secreto rota, volver a ejecutar este archivo tras actualizar el mensual.
select cron.schedule(
  'brami3d-copia-semanal-taller',
  '30 6 * * 1',
  (select replace(command, $a$'{}'::jsonb$a$, $b$'{"semanal":true}'::jsonb$b$)
     from cron.job where jobname = 'brami3d-backup-mensual')
);
