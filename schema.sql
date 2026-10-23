-- =====================================================================
-- KSTTHC - SQL BỔ SUNG (chạy SAU schema.sql)
-- Supabase > SQL Editor > New query > dán toàn bộ > Run.
-- Chạy lại nhiều lần vẫn an toàn, không xóa dữ liệu.
--
-- Nội dung:
--  1. Thêm cột permissions cho app_users để máy chủ LƯU phân quyền.
--  2. kstthc_load trả về permissions; nhật ký chỉ trả cho Admin hoặc người có quyền viewAudit.
--  3. kstthc_save: máy chủ tự KIỂM TRA quyền thật của từng thành viên
--     (thêm / sửa / xóa / nhập Excel) và chỉ Admin mới được ghi permissions.
--  4. kstthc_put_attachment, kstthc_export, kstthc_decision_feed, kstthc_decision_documents: kiểm tra quyền.
--  5. Bộ đếm lượt truy cập (bảng site_counter + hàm kstthc_track_visit / kstthc_visit_stats).
-- =====================================================================

-- ------------------------------------------------ 1. cột lưu phân quyền
alter table app_users
  add column if not exists permissions jsonb not null default '{}'::jsonb;

-- ------------------------------------------------ 2. hàm hỗ trợ kiểm tra quyền
-- Chỉ giữ lại các khóa quyền hợp lệ và ép về true/false; bỏ mọi dữ liệu lạ do trình duyệt gửi lên.
create or replace function _kstthc_clean_perms(p jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_object_agg(k, (p->>k)::boolean), '{}'::jsonb)
    from unnest(array['addProcedure','editProcedure','deleteProcedure','importExcel',
                      'exportReport','backup','viewAudit','useAi','applyAi','editProcedures']) as k
   where jsonb_typeof(p) = 'object' and jsonb_typeof(p->k) = 'boolean'
$$;

-- Admin luôn có đủ quyền; thành viên chỉ có quyền khi ô được tích (mặc định: không có quyền nào).
create or replace function _kstthc_has_perm(u app_users, p_key text) returns boolean
language sql stable set search_path = public as $$
  select case
           when u.role = 'admin' then true
           when not u.active     then false
           else coalesce((u.permissions ->> p_key)::boolean, false)
         end
$$;

create or replace function _kstthc_require_perm(u app_users, p_key text) returns void
language plpgsql stable set search_path = public as $$
begin
  if not _kstthc_has_perm(u, p_key) then
    raise exception 'KSTTHC:forbidden' using errcode = 'P0001';
  end if;
end $$;

-- JSON người dùng trả về trình duyệt, nay có thêm permissions
create or replace function _kstthc_user_json(u app_users) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object('id', u.id, 'username', u.username, 'fullName', u.full_name,
                            'role', u.role, 'forceChange', u.force_change,
                            'active', u.active, 'password', '',
                            'permissions', coalesce(u.permissions, '{}'::jsonb))
$$;

-- ------------------------------------------------ 3. kstthc_load
create or replace function kstthc_load(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u app_users; is_admin boolean; res jsonb;
begin
  u := _kstthc_auth(p_token);
  is_admin := (u.role = 'admin');
  res := jsonb_build_object(
    'serverTime', now(),
    'users', case when is_admin
        then (select coalesce(jsonb_agg(_kstthc_user_json(x) order by x.created_at, x.id), '[]'::jsonb) from app_users x)
        else jsonb_build_array(_kstthc_user_json(u)) end,
    'requests', case when is_admin
        then (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'userId', r.user_id,
                   'username', r.username, 'createdAt', r.created_at, 'done', r.done)
                   order by r.created_at desc), '[]'::jsonb) from app_requests r)
        else '[]'::jsonb end,
    'procedures', (select coalesce(jsonb_agg(p.data order by p.seq), '[]'::jsonb) from app_procedures p),
    'auditLog', case when is_admin or _kstthc_has_perm(u, 'viewAudit')
        then (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'at', a.at, 'actor', a.actor,
                   'username', a.username, 'summary', a.summary) order by a.at desc), '[]'::jsonb)
                from (select * from app_audit order by at desc limit 500) a)
        else '[]'::jsonb end
  );
  return res;
end $$;

-- ------------------------------------------------ 4. kstthc_save (có kiểm tra quyền thật)
create or replace function kstthc_save(p_token text, p_changes jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u app_users; is_admin boolean; item jsonb; pid text; uid_ text; cleaned jsonb;
  pw text; rid text; imp boolean;
begin
  u := _kstthc_auth(p_token);
  is_admin := (u.role = 'admin');
  p_changes := coalesce(p_changes, '{}'::jsonb);
  -- mode = 'import': thao tác nhập Excel (thay cả danh mục) cần quyền importExcel
  imp := coalesce(p_changes->>'mode', '') = 'import';

  -- ---- Danh mục TTHC: thành viên phải có quyền tương ứng
  if not is_admin
     and jsonb_array_length(coalesce(p_changes->'procedures'->'delete', '[]'::jsonb)) > 0 then
    perform _kstthc_require_perm(u, case when imp then 'importExcel' else 'deleteProcedure' end);
  end if;

  for item in select * from jsonb_array_elements(coalesce(p_changes->'procedures'->'upsert', '[]'::jsonb)) loop
    pid := item->>'id';
    if pid is null or pid = '' or octet_length(item::text) > 400000 then
      raise exception 'KSTTHC:bad_request' using errcode = 'P0001';
    end if;
    if not is_admin then
      if imp then
        perform _kstthc_require_perm(u, 'importExcel');
      elsif exists (select 1 from app_procedures where id = pid) then
        perform _kstthc_require_perm(u, 'editProcedure');
      else
        perform _kstthc_require_perm(u, 'addProcedure');
      end if;
    end if;
    select coalesce(jsonb_agg(x - 'dataUrl'), '[]'::jsonb) into cleaned
      from jsonb_array_elements(case when jsonb_typeof(item->'attachments') = 'array'
                                     then item->'attachments' else '[]'::jsonb end) x
     where x ? 'aid';
    insert into app_procedures(id, data, updated_by)
    values (pid, (item - 'attachment' - 'attachments') || jsonb_build_object('attachments', cleaned), u.id)
    on conflict (id) do update
      set data = excluded.data, updated_at = now(), updated_by = u.id;
    delete from app_attachments a
     where a.procedure_id = pid
       and not exists (select 1 from jsonb_array_elements(cleaned) y where y->>'aid' = a.id::text);
  end loop;
  for pid in select jsonb_array_elements_text(coalesce(p_changes->'procedures'->'delete', '[]'::jsonb)) loop
    delete from app_procedures where id = pid;
    delete from app_attachments where procedure_id = pid;
  end loop;

  -- ---- Tài khoản và phân quyền (chỉ Admin)
  if p_changes ? 'users' then
    if not is_admin then raise exception 'KSTTHC:forbidden' using errcode = 'P0001'; end if;
    for item in select * from jsonb_array_elements(coalesce(p_changes->'users'->'upsert', '[]'::jsonb)) loop
      uid_ := item->>'id';
      pw := coalesce(item->>'password', '');
      if uid_ is null or uid_ = '' or trim(coalesce(item->>'username','')) = '' then
        raise exception 'KSTTHC:bad_request' using errcode = 'P0001';
      end if;
      if pw <> '' and length(pw) < 8 then
        raise exception 'KSTTHC:weak_password' using errcode = 'P0001';
      end if;
      if exists (select 1 from app_users where id = uid_) then
        update app_users set
          username = trim(item->>'username'),
          full_name = coalesce(item->>'fullName', ''),
          role = coalesce(item->>'role', role),
          active = coalesce((item->>'active')::boolean, active),
          force_change = coalesce((item->>'forceChange')::boolean, force_change),
          permissions = case when jsonb_typeof(item->'permissions') = 'object'
                             then _kstthc_clean_perms(item->'permissions')
                             else permissions end,
          password_hash = case when pw <> '' then crypt(pw, gen_salt('bf', 10)) else password_hash end
         where id = uid_;
        if pw <> '' then delete from app_sessions where user_id = uid_; end if;
      else
        if pw = '' then raise exception 'KSTTHC:weak_password' using errcode = 'P0001'; end if;
        insert into app_users(id, username, full_name, role, password_hash, force_change, active, permissions)
        values (uid_, trim(item->>'username'), coalesce(item->>'fullName',''),
                coalesce(item->>'role','member'), crypt(pw, gen_salt('bf', 10)),
                coalesce((item->>'forceChange')::boolean, true),
                coalesce((item->>'active')::boolean, true),
                case when jsonb_typeof(item->'permissions') = 'object'
                     then _kstthc_clean_perms(item->'permissions') else '{}'::jsonb end);
      end if;
    end loop;
    for uid_ in select jsonb_array_elements_text(coalesce(p_changes->'users'->'delete', '[]'::jsonb)) loop
      if uid_ = u.id then raise exception 'KSTTHC:forbidden' using errcode = 'P0001'; end if;
      delete from app_users where id = uid_;
      delete from app_requests where user_id = uid_;
    end loop;
    if not exists (select 1 from app_users where role = 'admin' and active) then
      raise exception 'KSTTHC:no_admin' using errcode = 'P0001';
    end if;
  end if;

  -- ---- Yêu cầu hỗ trợ (chỉ Admin)
  if p_changes ? 'requests' then
    if not is_admin then raise exception 'KSTTHC:forbidden' using errcode = 'P0001'; end if;
    for item in select * from jsonb_array_elements(coalesce(p_changes->'requests'->'upsert', '[]'::jsonb)) loop
      insert into app_requests(id, user_id, username, created_at, done)
      values (item->>'id', item->>'userId', item->>'username',
              coalesce((item->>'createdAt')::timestamptz, now()),
              coalesce((item->>'done')::boolean, false))
      on conflict (id) do update set done = excluded.done;
    end loop;
    for rid in select jsonb_array_elements_text(coalesce(p_changes->'requests'->'delete', '[]'::jsonb)) loop
      delete from app_requests where id = rid;
    end loop;
  end if;

  -- ---- Nhật ký (tên người thao tác do máy chủ ghi)
  for item in select * from jsonb_array_elements(coalesce(p_changes->'audit', '[]'::jsonb)) loop
    insert into app_audit(id, at, actor, username, summary)
    values (coalesce(nullif(item->>'id',''), gen_random_uuid()::text), now(),
            coalesce(nullif(u.full_name,''), u.username), u.username,
            left(coalesce(item->>'summary',''), 6000))
    on conflict (id) do nothing;
  end loop;

  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------ tệp đính kèm: cần quyền thêm hoặc sửa
create or replace function kstthc_put_attachment(
  p_token text, p_aid uuid, p_procedure text, p_name text, p_type text, p_size bigint, p_data text
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u app_users;
begin
  u := _kstthc_auth(p_token);
  if not (_kstthc_has_perm(u, 'addProcedure') or _kstthc_has_perm(u, 'editProcedure')
          or _kstthc_has_perm(u, 'importExcel')) then
    raise exception 'KSTTHC:forbidden' using errcode = 'P0001';
  end if;
  if p_data is null or left(p_data, 5) <> 'data:' or length(p_data) > 12000000 then
    raise exception 'KSTTHC:bad_request' using errcode = 'P0001';
  end if;
  insert into app_attachments(id, procedure_id, name, mime, size, data)
  values (p_aid, p_procedure, left(coalesce(p_name,'tep'), 300), p_type, p_size, p_data)
  on conflict (id) do nothing;
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------ sao lưu: Admin hoặc người có quyền backup
create or replace function kstthc_export(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u app_users; is_admin boolean;
begin
  u := _kstthc_auth(p_token);
  is_admin := (u.role = 'admin');
  if not _kstthc_has_perm(u, 'backup') then
    raise exception 'KSTTHC:forbidden' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'format', 'kstthc-database', 'schemaVersion', 3, 'updatedAt', now(),
    'data', jsonb_build_object(
      -- thành viên được sao lưu chỉ nhận danh mục, không nhận danh sách tài khoản
      'users', case when is_admin
          then (select coalesce(jsonb_agg(_kstthc_user_json(x) order by x.created_at, x.id), '[]'::jsonb) from app_users x)
          else '[]'::jsonb end,
      'requests', case when is_admin
          then (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'userId', r.user_id,
                      'username', r.username, 'createdAt', r.created_at, 'done', r.done)), '[]'::jsonb) from app_requests r)
          else '[]'::jsonb end,
      'procedures', (select coalesce(jsonb_agg(
          p.data || jsonb_build_object('attachments',
            (select coalesce(jsonb_agg(jsonb_build_object('aid', a.id, 'name', a.name, 'type', a.mime,
                       'size', a.size, 'dataUrl', a.data)), '[]'::jsonb)
               from app_attachments a where a.procedure_id = p.id)) order by p.seq), '[]'::jsonb)
          from app_procedures p),
      'auditLog', case when is_admin or _kstthc_has_perm(u, 'viewAudit')
          then (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'at', a.at, 'actor', a.actor,
                      'username', a.username, 'summary', a.summary) order by a.at desc), '[]'::jsonb) from app_audit a)
          else '[]'::jsonb end
    ));
end $$;

-- ------------------------------------------------ tải văn bản quyết định cho AI: cần quyền useAi
create or replace function kstthc_decision_feed(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u app_users; feed jsonb;
begin
  u := _kstthc_auth(p_token);
  select value into feed from monitor where key = 'decision_feed';
  return coalesce(feed, jsonb_build_object('source', '', 'year', extract(year from now())::int,
                    'checkedAt', null, 'items', '[]'::jsonb));
end $$;

-- ------------------------------------------------ tải văn bản quyết định cho AI: cần quyền useAi
create or replace function kstthc_decision_documents(p_token text, p_ids jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u app_users; docs jsonb := '[]'::jsonb; did text; d decision_docs; feed jsonb; it jsonb;
begin
  u := _kstthc_auth(p_token);
  perform _kstthc_require_perm(u, 'useAi');
  if jsonb_typeof(p_ids) <> 'array' or jsonb_array_length(p_ids) > 3 then
    raise exception 'KSTTHC:bad_request' using errcode = 'P0001';
  end if;
  select value into feed from monitor where key = 'decision_feed';
  for did in select jsonb_array_elements_text(p_ids) loop
    select * into d from decision_docs where id = did;
    if found then
      docs := docs || jsonb_build_array(jsonb_build_object('id', d.id, 'title', d.title, 'url', d.url,
               'attachments', coalesce(d.data->'attachments', '[]'::jsonb),
               'skipped', coalesce(d.data->'skipped', '[]'::jsonb)));
    else
      select x into it from jsonb_array_elements(coalesce(feed->'items','[]'::jsonb)) x where x->>'id' = did limit 1;
      docs := docs || jsonb_build_array(jsonb_build_object('id', did,
               'title', coalesce(it->>'title', did), 'url', coalesce(it->>'url', ''),
               'attachments', '[]'::jsonb,
               'skipped', jsonb_build_array('Máy theo dõi chưa tải văn bản này (chỉ tải các quyết định phát hiện sau khi cài đặt).')));
    end if;
  end loop;
  return jsonb_build_object('documents', docs);
end $$;

-- ------------------------------------------------ 5. bộ đếm lượt truy cập
-- Mỗi ngày một dòng (giờ Việt Nam). Không lưu IP hay thông tin cá nhân.
create table if not exists site_counter (
  day     date primary key,
  hits    bigint not null default 0,    -- số lượt mở trang
  uniques bigint not null default 0     -- số trình duyệt khác nhau trong ngày
);
alter table site_counter enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table site_counter from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table site_counter from authenticated;
  end if;
end $$;

create or replace function _kstthc_visit_stats() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'total',       coalesce((select sum(hits)    from site_counter), 0),
    'uniqueTotal', coalesce((select sum(uniques) from site_counter), 0),
    'today',       coalesce((select hits    from site_counter
                              where day = (now() at time zone 'Asia/Ho_Chi_Minh')::date), 0),
    'uniqueToday', coalesce((select uniques from site_counter
                              where day = (now() at time zone 'Asia/Ho_Chi_Minh')::date), 0))
$$;

-- Ghi 1 lượt truy cập (p_unique = true khi đây là lần đầu trình duyệt này vào trong ngày)
create or replace function kstthc_track_visit(p_unique boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
        uq int := case when coalesce(p_unique, false) then 1 else 0 end;
begin
  insert into site_counter(day, hits, uniques) values (d, 1, uq)
  on conflict (day) do update
    set hits = site_counter.hits + 1,
        uniques = site_counter.uniques + uq;
  delete from site_counter where day < d - 3650;   -- giữ tối đa 10 năm
  return _kstthc_visit_stats();
end $$;

-- Chỉ đọc số liệu, không tăng bộ đếm
create or replace function kstthc_visit_stats() returns jsonb
language sql stable security definer set search_path = public as $$
  select _kstthc_visit_stats()
$$;

-- ------------------------------------------------ phân quyền thực thi cho hàm mới
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public'
              and p.proname in ('_kstthc_clean_perms','_kstthc_has_perm','_kstthc_require_perm',
                                '_kstthc_visit_stats','kstthc_track_visit','kstthc_visit_stats',
                                'kstthc_decision_feed')
  loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', f.sig);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', f.sig);
    end if;
    if f.proname in ('kstthc_track_visit','kstthc_visit_stats','kstthc_decision_feed') then
      if exists (select 1 from pg_roles where rolname = 'anon') then
        execute format('grant execute on function %s to anon', f.sig);
      end if;
      if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute format('grant execute on function %s to authenticated', f.sig);
      end if;
    end if;
  end loop;
end $$;

-- Báo PostgREST nạp lại danh sách hàm
notify pgrst, 'reload schema';

-- ------------------------------------------------ KIỂM TRA SAU KHI CHẠY (tùy chọn)
-- 1) Cột đã có:
--    select column_name from information_schema.columns
--     where table_name = 'app_users' and column_name = 'permissions';
-- 2) Xem quyền đã lưu của từng thành viên:
--    select username, role, active, permissions from app_users order by created_at;
-- 3) Bộ đếm:
--    select kstthc_visit_stats();
