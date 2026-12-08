-- ============================================================
-- Estabilidade do banco (08/12/2026) — incidente "servidor sem resposta"
--
-- Causa: banco Nano (0,5 GB de RAM) sem memória. A consulta mais cara de
-- todas era a carga das views leves (transactions_boot: ~0,9 s CADA, 8.849
-- vezes): para tirar o PDF de dentro do jsonb, o Postgres precisava ler e
-- descompactar os 45 MB de boletos a cada carga. Quando a view demorava, o
-- app caía para a TABELA COMPLETA (com os PDFs) — e o banco travava de vez.
--
-- Este script (idempotente, pode rodar de novo):
--  1. views *_boot ganham updated_at — a sincronização incremental passa a
--     usar a view (antes buscava as linhas alteradas na tabela com o PDF);
--  2. view sync_state: 1 consulta pequena diz o que mudou em todas as
--     tabelas (antes eram ~8 consultas por aparelho a cada 15 s);
--  3. remove os índices GIN de "data" sem uso (aplicado à parte, 08/12);
--  4. cria o bucket "anexos" no Storage: os arquivos saem do banco.
-- ============================================================

-- 1. views leves com updated_at (coluna nova no fim: compatível com o app antigo)
do $$
declare vt text;
begin
  foreach vt in array array['transactions', 'occurrences', 'commissionPayouts'] loop
    if to_regclass('public.' || quote_ident(vt)) is null then continue; end if;
    execute format('
      create or replace view public.%I as
      select id, (data #- ''{attachment,dataUrl}''::text[]) as data, updated_at
      from public.%I;', vt || '_boot', vt);
    execute format('grant select on public.%I to anon, authenticated;', vt || '_boot');
  end loop;
end $$;

create or replace view public."timeClockEntries_boot" as
select
  id,
  case
    when nullif(data->>'selfieDataUrl', '') is not null
      then (data - 'selfieDataUrl') || '{"hasSelfie": true}'::jsonb
    else data - 'selfieDataUrl'
  end as data,
  updated_at
from public."timeClockEntries";
grant select on public."timeClockEntries_boot" to anon, authenticated;

-- 2. sync_state: maior updated_at e quantidade de linhas de cada tabela
do $$
declare
  t text;
  parts text[] := '{}';
begin
  foreach t in array array[
    'employees','clients','costCenters','categories','services','products','stockMovements',
    'transactions','appointments','bankLines','commissionPayouts','settings','users','activityLog',
    'commissionBonuses','occurrences','cardMachines','productConsumptions','notifications',
    'approvals','chamados','timeClockEntries','timeSheets','payslips'
  ] loop
    if to_regclass('public.' || quote_ident(t)) is not null then
      parts := parts || format('select %L::text as t, max(updated_at) as m, count(*)::int as n from public.%I', t, t);
    end if;
  end loop;
  execute 'create or replace view public.sync_state as ' || array_to_string(parts, ' union all ');
  execute 'grant select on public.sync_state to anon, authenticated';
end $$;

-- 3. APLICADO em 08/12/2026 (autorizado pelo João): índices GIN de "data" removidos (0 usos,
--    ~9 MB, só pesavam a cada gravação). Comando usado:
--    do $$ declare r record; begin for r in select schemaname, indexname from pg_indexes
--      where schemaname = 'public' and indexname ilike '%\_data\_gin\_idx' loop
--      execute format('drop index if exists %I.%I', r.schemaname, r.indexname); end loop; end $$;

-- 4. Storage: bucket privado "anexos" (boletos, comprovantes, atestados, fotos de nota)
insert into storage.buckets (id, name, public, file_size_limit)
values ('anexos', 'anexos', false, 10485760)
on conflict (id) do nothing;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'anexos_ler') then
    create policy anexos_ler on storage.objects for select to anon, authenticated using (bucket_id = 'anexos');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'anexos_enviar') then
    create policy anexos_enviar on storage.objects for insert to anon, authenticated with check (bucket_id = 'anexos');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'anexos_substituir') then
    create policy anexos_substituir on storage.objects for update to anon, authenticated using (bucket_id = 'anexos') with check (bucket_id = 'anexos');
  end if;
end $$;
-- (sem política de DELETE: ninguém apaga arquivo pelo app)
