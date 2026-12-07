-- Viera: optional cloud saved memory sync table.
-- Applied automatically by `supabase start` / `supabase db reset` / `supabase db push`.

create table if not exists public.saved_memories (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id text not null,
  character_id text not null,
  content text not null default '',
  category text not null default 'profile',
  source text not null default 'manual',
  source_session_id text,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, id)
);

create index if not exists saved_memories_user_char_idx
  on public.saved_memories (user_id, character_id);

alter table public.saved_memories enable row level security;

drop policy if exists "saved_memories_own_rows" on public.saved_memories;
create policy "saved_memories_own_rows" on public.saved_memories
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.saved_memories from anon;
grant select, insert, update on public.saved_memories to authenticated;
