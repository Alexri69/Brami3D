-- ============================================================================
-- Brami3D — sql/039: correo de bienvenida con el vídeo tutorial, automático
-- ============================================================================
-- Cuando un usuario confirma su cuenta → Edge Function `bienvenida` (una sola vez).
-- Desplegar ANTES la función. Es idempotente.
-- El CRON_SECRET no se escribe aquí (repo público): se copia del trigger
-- notificar_nuevo_usuario (sql/025). Si el secreto rota, actualizar aquel y
-- volver a ejecutar este archivo.
-- ============================================================================

-- Sin email a propósito: con el user_id basta y no se duplican datos personales.
create table if not exists public.bienvenida_enviado (
  user_id uuid primary key references auth.users(id) on delete cascade,
  sent_at timestamptz not null default now()
);
alter table public.bienvenida_enviado enable row level security;
drop policy if exists "bienvenida_select_admin" on public.bienvenida_enviado;
create policy "bienvenida_select_admin" on public.bienvenida_enviado
  for select to authenticated using (public.is_admin());

-- Los usuarios confirmados antes de activar esto ya lo recibieron a mano.
do $mig$
declare
  secreto text;
begin
  if not exists (select 1 from pg_trigger where tgname = 'on_auth_user_confirmado_bienvenida') then
    insert into public.bienvenida_enviado (user_id)
      select id from auth.users where email_confirmed_at is not null
      on conflict do nothing;
  end if;

  select (regexp_match(prosrc, '''x-cron-secret'',\s*''([^'']+)'''))[1] into secreto
    from pg_proc where oid = 'public.notificar_nuevo_usuario()'::regprocedure;
  if secreto is null or secreto like '<%' then
    raise exception 'No se encontró el CRON_SECRET en notificar_nuevo_usuario';
  end if;

  execute replace($fn$
    create or replace function public.enviar_bienvenida()
    returns trigger language plpgsql security definer set search_path = public
    as $body$
    begin
      if TG_OP = 'UPDATE' then
        if OLD.email_confirmed_at is not null then return NEW; end if;
      end if;
      if NEW.email_confirmed_at is null then return NEW; end if;
      perform net.http_post(
        url     := 'https://uzgzfxizpoigzcnlunpr.supabase.co/functions/v1/bienvenida',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', @@SECRETO@@),
        body    := jsonb_build_object('user_id', NEW.id),
        timeout_milliseconds := 15000
      );
      return NEW;
    exception when others then
      -- La bienvenida jamás debe romper un registro.
      return NEW;
    end;
    $body$;
  $fn$, '@@SECRETO@@', quote_literal(secreto));
end
$mig$;

revoke all on function public.enviar_bienvenida() from public, anon, authenticated;

drop trigger if exists on_auth_user_confirmado_bienvenida on auth.users;
create trigger on_auth_user_confirmado_bienvenida
  after insert or update of email_confirmed_at on auth.users
  for each row execute function public.enviar_bienvenida();

notify pgrst, 'reload schema';

-- Quitar: drop trigger if exists on_auth_user_confirmado_bienvenida on auth.users;
