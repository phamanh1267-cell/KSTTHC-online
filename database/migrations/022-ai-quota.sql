begin;
create table if not exists public.app_ai_quota (
 user_id text not null references public.app_users(id) on delete cascade,
 day date not null, calls integer not null default 0, last_call timestamptz not null,
 primary key(user_id,day)
);
alter table public.app_ai_quota enable row level security;
revoke all on public.app_ai_quota from public,anon,authenticated;
create or replace function public.kstthc_ai_reserve(p_token text) returns boolean
language plpgsql security definer set search_path=public,extensions as $$
declare u app_users; n integer; d date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
 u := _kstthc_auth(p_token);
 if not coalesce(u.active,false) or coalesce(u.force_change,true) or not _kstthc_has_perm(u,'useAi') then raise exception 'KSTTHC:forbidden'; end if;
 insert into app_ai_quota(user_id,day,calls,last_call) values(u.id,d,1,clock_timestamp())
 on conflict(user_id,day) do update set calls=app_ai_quota.calls+1,last_call=clock_timestamp()
 where app_ai_quota.calls<100 and app_ai_quota.last_call<=clock_timestamp()-interval '10 seconds'
 returning calls into n;
 return n is not null;
end $$;
revoke all on function public.kstthc_ai_reserve(text) from public,anon,authenticated;
grant execute on function public.kstthc_ai_reserve(text) to service_role;
commit;
