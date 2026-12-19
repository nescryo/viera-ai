-- Viera: add backend-only priority column to saved_memories (1 = low, 2 = normal, 3 = high).
-- Applied automatically by `supabase start` / `supabase db reset` / `supabase db push`.

alter table public.saved_memories
  add column if not exists priority smallint not null default 2;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'saved_memories_priority_check'
      and conrelid = 'public.saved_memories'::regclass
  ) then
    alter table public.saved_memories
      add constraint saved_memories_priority_check
      check (priority between 1 and 3);
  end if;
end $$;
