begin;
create table if not exists public.app_ai_credentials (
 user_id text not null references public.app_users(id) on delete cascade,
 provider text not null check(provider in ('gemini','openai')),
 encrypted_key text not null,
 model text not null,
 updated_at timestamptz not null default now(),
 primary key(user_id,provider)
);
alter table public.app_ai_credentials enable row level security;
revoke all on public.app_ai_credentials from public, anon, authenticated;
grant select,insert,update,delete on public.app_ai_credentials to service_role;
create or replace function public.kstthc_ai_identity(p_token text) returns jsonb
language plpgsql security definer set search_path=public,extensions as $$
declare u app_users;
begin
 u := _kstthc_auth(p_token);
 if not coalesce(u.active,false) or coalesce(u.force_change,true) or not _kstthc_has_perm(u,'useAi') then
 raise exception 'KSTTHC:forbidden';
 end if;
 return jsonb_build_object('id',u.id);
end $$;
revoke all on function public.kstthc_ai_identity(text) from public,anon,authenticated;
grant execute on function public.kstthc_ai_identity(text) to service_role;
commit;
