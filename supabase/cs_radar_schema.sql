-- =====================================================================
-- CS 雷达 · Supabase 后端初始化脚本（v26，只需执行一次；可重复执行，不会删已有数据）
--
-- 用法：Supabase Dashboard → SQL Editor → 整段粘贴 → Run。
-- 说明：
--   · 新建 csr_ 前缀的表（账号 / 登录会话 / 档案 / 照片），和 soyorin 的表完全分开、互不影响；
--   · 所有表都开启 RLS 且不给 anon / authenticated 直接读写权限，前端只通过下面几个
--     csr_ 开头的函数（RPC）访问，函数内部自己校验登录 token 和档案归属；
--   · 账号：昵称（唯一）+ 口令（bcrypt 散列存库，不存明文）；第一个注册的账号是站长（admin），
--     站长可以删除任何人的档案；其他人只能改 / 删自己名下的档案；
--   · 档案：整份档案 JSON 存在 csr_profiles.data；照片（压缩后的头像）存在 csr_photos.data；
--   · 只接受 2024 年及以后赛季的档案（服务端兜底校验 ext.year，或赛季文本里的年份）。
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- 表 ----------
create table if not exists public.csr_accounts (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  pass_hash   text not null,
  role        text not null default 'member' check (role in ('member', 'admin')),
  created_at  timestamptz not null default now()
);
create unique index if not exists csr_accounts_name_lower_idx on public.csr_accounts ((lower(name)));

create table if not exists public.csr_sessions (
  token       text primary key,
  account_id  uuid not null references public.csr_accounts(id) on delete cascade,
  created_at  timestamptz not null default now(),
  last_seen   timestamptz not null default now()
);
create index if not exists csr_sessions_account_idx on public.csr_sessions (account_id);

create table if not exists public.csr_profiles (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.csr_accounts(id) on delete cascade,
  nickname    text not null default '',
  client_key  text,                       -- 本机档案 id，用于首次上传幂等（同一份不重复建）
  data        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists csr_profiles_owner_idx on public.csr_profiles (owner_id);
create unique index if not exists csr_profiles_owner_client_key_idx on public.csr_profiles (owner_id, client_key) where client_key is not null;

create table if not exists public.csr_photos (
  profile_id  uuid primary key references public.csr_profiles(id) on delete cascade,
  data        text not null,
  updated_at  timestamptz not null default now()
);

-- 锁死直接访问：开 RLS 且不建任何 policy；收回 anon / authenticated 的表权限
alter table public.csr_accounts enable row level security;
alter table public.csr_sessions enable row level security;
alter table public.csr_profiles enable row level security;
alter table public.csr_photos   enable row level security;
revoke all on public.csr_accounts, public.csr_sessions, public.csr_profiles, public.csr_photos from anon, authenticated;

-- ---------- 内部工具 ----------
create or replace function public.csr_err(p_msg text) returns void
language plpgsql as $$
begin
  raise exception using message = p_msg, errcode = 'P0001';
end $$;
revoke all on function public.csr_err(text) from public, anon, authenticated;

-- 校验 token → 返回账号 id；失败抛「登录已过期，请重新登录」
create or replace function public.csr_auth_uid(p_token text) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid;
begin
  if p_token is null or length(p_token) < 16 then perform public.csr_err('登录已过期，请重新登录'); end if;
  select s.account_id into v_uid from public.csr_sessions s where s.token = p_token;
  if v_uid is null then perform public.csr_err('登录已过期，请重新登录'); end if;
  update public.csr_sessions set last_seen = now() where token = p_token;
  return v_uid;
end $$;
revoke all on function public.csr_auth_uid(text) from public, anon, authenticated;

create or replace function public.csr_acct_json(p_uid uuid) returns jsonb
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select jsonb_build_object('id', a.id, 'name', a.name, 'role', a.role, 'created', a.created_at)
  from public.csr_accounts a where a.id = p_uid;
$$;
revoke all on function public.csr_acct_json(uuid) from public, anon, authenticated;

-- ---------- 对外 RPC ----------

-- 注册（昵称 2~16 字、口令 ≥4 位）；第一个注册的人是站长 admin
create or replace function public.csr_register(p_name text, p_pass text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_pass text := coalesce(p_pass, '');
  v_uid uuid; v_role text; v_token text;
begin
  if char_length(v_name) < 2 or char_length(v_name) > 16 then perform public.csr_err('昵称要 2~16 个字'); end if;
  if char_length(v_pass) < 4 or char_length(v_pass) > 64 then perform public.csr_err('口令至少 4 位'); end if;
  if exists (select 1 from public.csr_accounts a where lower(a.name) = lower(v_name)) then
    perform public.csr_err('这个昵称已经被注册了，直接登录或换个昵称');
  end if;
  select case when count(*) = 0 then 'admin' else 'member' end into v_role from public.csr_accounts;
  insert into public.csr_accounts(name, pass_hash, role)
    values (v_name, extensions.crypt(v_pass, extensions.gen_salt('bf', 8)), v_role)
    returning id into v_uid;
  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.csr_sessions(token, account_id) values (v_token, v_uid);
  delete from public.csr_sessions where account_id = v_uid and created_at < now() - interval '90 days';
  return jsonb_build_object('token', v_token, 'account', public.csr_acct_json(v_uid));
exception when unique_violation then
  perform public.csr_err('这个昵称已经被注册了，直接登录或换个昵称');
end $$;

-- 登录
create or replace function public.csr_login(p_name text, p_pass text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_account public.csr_accounts;
  v_token text;
begin
  select * into v_account from public.csr_accounts a where lower(a.name) = lower(v_name) limit 1;
  if v_account.id is null then perform public.csr_err('没有这个昵称的账号，先点「注册」'); end if;
  if v_account.pass_hash <> extensions.crypt(coalesce(p_pass, ''), v_account.pass_hash) then
    perform public.csr_err('口令不对');
  end if;
  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.csr_sessions(token, account_id) values (v_token, v_account.id);
  delete from public.csr_sessions where account_id = v_account.id and created_at < now() - interval '90 days';
  return jsonb_build_object('token', v_token, 'account', public.csr_acct_json(v_account.id));
end $$;

-- 退出登录
create or replace function public.csr_logout(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  delete from public.csr_sessions where token = p_token;
  return jsonb_build_object('ok', true);
end $$;

-- 恢复登录态：只校验 token 是否还有效
create or replace function public.csr_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid;
begin
  v_uid := public.csr_auth_uid(p_token);
  return jsonb_build_object('account', public.csr_acct_json(v_uid));
end $$;

-- 全站共享状态：我的账号 + 所有档案（不含照片正文，照片走 csr_photos）
create or replace function public.csr_state(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid;
begin
  v_uid := public.csr_auth_uid(p_token);
  return jsonb_build_object(
    'account', public.csr_acct_json(v_uid),
    'profiles', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'owner_id', p.owner_id,
        'owner_name', a.name,
        'nickname', p.nickname,
        'client_key', p.client_key,
        'data', p.data,
        'updated_at', p.updated_at,
        'has_photo', exists (select 1 from public.csr_photos ph where ph.profile_id = p.id)
      ) order by p.updated_at desc)
      from public.csr_profiles p join public.csr_accounts a on a.id = p.owner_id
    ), '[]'::jsonb)
  );
end $$;

-- 所有成员的头像照片：{ "<profile_id>": "data:image/jpeg;base64,..." }
create or replace function public.csr_photos(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid;
begin
  v_uid := public.csr_auth_uid(p_token);
  return coalesce((select jsonb_object_agg(ph.profile_id::text, ph.data) from public.csr_photos ph), '{}'::jsonb);
end $$;

-- 新建 / 修改档案：
--   p_id 为空 → 新建（若同一 owner 下已有相同 p_client_key 则改为更新，保证重传幂等）
--   p_id 有值 → 只能改自己名下的档案
-- 返回 { id, updated_at, client_key }
create or replace function public.csr_profile_save(p_token text, p_id uuid default null, p_data jsonb default null, p_client_key text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid; v_data jsonb; v_name text; v_pid uuid; v_updated timestamptz; v_ckey text; v_year text;
begin
  v_uid := public.csr_auth_uid(p_token);
  if p_data is null or jsonb_typeof(p_data) <> 'object' then perform public.csr_err('档案数据不对'); end if;
  v_name := btrim(coalesce(p_data->>'name', ''));
  if char_length(v_name) < 1 or char_length(v_name) > 24 then perform public.csr_err('昵称要 1~24 个字'); end if;
  if p_data->'raw' is null or jsonb_typeof(p_data->'raw') <> 'object' then perform public.csr_err('档案缺少 raw 数据'); end if;
  -- 只收 2024 年及以后（兼容 ext.year、'2025 S4' 以及 '25 S4' 这种两位年份写法）
  v_year := coalesce(p_data->'ext'->>'year', '');
  if v_year = '' then
    v_year := coalesce(substring(coalesce(p_data->'ext'->>'season', '') || ' ' || coalesce(p_data->>'note', '') from '(20[0-9]{2})'), '');
  end if;
  if v_year = '' then
    v_year := coalesce(substring(coalesce(p_data->'ext'->>'season', '') from '(2[0-9])[[:space:]]*[Ss][1-5]'), '');
    if v_year <> '' then v_year := '20' || v_year; end if;
  end if;
  if v_year !~ '^20[0-9]{2}$' or v_year::int < 2024 then perform public.csr_err('只保留 2024 年及以后的赛季数据'); end if;
  if pg_column_size(p_data) > 150000 then perform public.csr_err('档案数据太大'); end if;

  v_data := p_data - 'id' - 'local' - 'cloudId' - 'ownerName' - 'owner' - 'client_key';
  v_data := jsonb_set(v_data, '{owner}', to_jsonb(v_uid::text), true);
  v_data := jsonb_set(v_data, '{updated}', to_jsonb(now()), true);

  if p_id is null and p_client_key is not null then
    select id into p_id from public.csr_profiles where owner_id = v_uid and client_key = p_client_key limit 1;
  end if;

  if p_id is null then
    -- 先防重：同一 owner 下，同昵称同赛季同数据（rawSig 由前端算在 data.rawSig 里，有就比）不重复建
    if p_client_key is not null then
      insert into public.csr_profiles(owner_id, nickname, client_key, data)
        values (v_uid, v_name, p_client_key, v_data)
        on conflict (owner_id, client_key) where client_key is not null
        do update set nickname = excluded.nickname, data = excluded.data, updated_at = now()
        returning id, updated_at, client_key into v_pid, v_updated, v_ckey;
    else
      insert into public.csr_profiles(owner_id, nickname, client_key, data)
        values (v_uid, v_name, null, v_data)
        returning id, updated_at, client_key into v_pid, v_updated, v_ckey;
    end if;
  else
    update public.csr_profiles
       set nickname = v_name, data = v_data, updated_at = now(),
           client_key = coalesce(client_key, p_client_key)
     where id = p_id and owner_id = v_uid
     returning id, updated_at, client_key into v_pid, v_updated, v_ckey;
    if v_pid is null then perform public.csr_err('只能修改自己账号下的档案'); end if;
  end if;
  return jsonb_build_object('id', v_pid, 'updated_at', v_updated, 'client_key', v_ckey);
end $$;

-- 删除档案：本人或站长（admin）
create or replace function public.csr_profile_delete(p_token text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid; v_role text;
begin
  v_uid := public.csr_auth_uid(p_token);
  select role into v_role from public.csr_accounts where id = v_uid;
  delete from public.csr_profiles p
   where p.id = p_id and (p.owner_id = v_uid or v_role = 'admin');
  if not found then perform public.csr_err('只能删除自己账号下的档案'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- 设置 / 清除头像照片（只能改自己名下的档案）
create or replace function public.csr_photo_set(p_token text, p_profile uuid, p_data text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid; v_owner uuid;
begin
  v_uid := public.csr_auth_uid(p_token);
  select owner_id into v_owner from public.csr_profiles where id = p_profile;
  if v_owner is null then perform public.csr_err('档案不存在'); end if;
  if v_owner <> v_uid then perform public.csr_err('只能给自己名下的档案换照片'); end if;
  if p_data is null or p_data = '' then
    delete from public.csr_photos where profile_id = p_profile;
    return jsonb_build_object('ok', true, 'cleared', true);
  end if;
  if p_data not like 'data:image/%' then perform public.csr_err('照片格式不对'); end if;
  if length(p_data) > 500000 then perform public.csr_err('照片太大'); end if;
  insert into public.csr_photos(profile_id, data, updated_at)
    values (p_profile, p_data, now())
    on conflict (profile_id) do update set data = excluded.data, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

-- 改昵称（自己的账号 + 昵称与自己旧账号名相同的自己档案）
create or replace function public.csr_rename(p_token text, p_name text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid; v_new text := btrim(coalesce(p_name, '')); v_old text;
begin
  v_uid := public.csr_auth_uid(p_token);
  if char_length(v_new) < 2 or char_length(v_new) > 16 then perform public.csr_err('昵称要 2~16 个字'); end if;
  select name into v_old from public.csr_accounts where id = v_uid;
  if exists (select 1 from public.csr_accounts a where a.id <> v_uid and lower(a.name) = lower(v_new)) then
    perform public.csr_err('这个昵称别的账号在用');
  end if;
  update public.csr_accounts set name = v_new where id = v_uid;
  update public.csr_profiles
     set nickname = v_new, data = jsonb_set(data, '{name}', to_jsonb(v_new), true), updated_at = now()
   where owner_id = v_uid and nickname = v_old;
  return jsonb_build_object('account', public.csr_acct_json(v_uid));
exception when unique_violation then
  perform public.csr_err('这个昵称别的账号在用');
end $$;

-- 改口令
create or replace function public.csr_change_pass(p_token text, p_new text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid;
begin
  v_uid := public.csr_auth_uid(p_token);
  if char_length(coalesce(p_new, '')) < 4 or char_length(coalesce(p_new, '')) > 64 then perform public.csr_err('口令至少 4 位'); end if;
  update public.csr_accounts set pass_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 8)) where id = v_uid;
  return jsonb_build_object('ok', true);
end $$;

-- 删除账号（连带名下档案、照片、会话）
create or replace function public.csr_delete_account(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_uid uuid;
begin
  v_uid := public.csr_auth_uid(p_token);
  delete from public.csr_accounts where id = v_uid;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- 函数权限：只放行前端要调的这几个 RPC ----------
revoke all on function public.csr_register(text, text) from public;
revoke all on function public.csr_login(text, text) from public;
revoke all on function public.csr_logout(text) from public;
revoke all on function public.csr_me(text) from public;
revoke all on function public.csr_state(text) from public;
revoke all on function public.csr_photos(text) from public;
revoke all on function public.csr_profile_save(text, uuid, jsonb, text) from public;
revoke all on function public.csr_profile_delete(text, uuid) from public;
revoke all on function public.csr_photo_set(text, uuid, text) from public;
revoke all on function public.csr_rename(text, text) from public;
revoke all on function public.csr_change_pass(text, text) from public;
revoke all on function public.csr_delete_account(text) from public;

grant execute on function public.csr_register(text, text) to anon, authenticated;
grant execute on function public.csr_login(text, text) to anon, authenticated;
grant execute on function public.csr_logout(text) to anon, authenticated;
grant execute on function public.csr_me(text) to anon, authenticated;
grant execute on function public.csr_state(text) to anon, authenticated;
grant execute on function public.csr_photos(text) to anon, authenticated;
grant execute on function public.csr_profile_save(text, uuid, jsonb, text) to anon, authenticated;
grant execute on function public.csr_profile_delete(text, uuid) to anon, authenticated;
grant execute on function public.csr_photo_set(text, uuid, text) to anon, authenticated;
grant execute on function public.csr_rename(text, text) to anon, authenticated;
grant execute on function public.csr_change_pass(text, text) to anon, authenticated;
grant execute on function public.csr_delete_account(text) to anon, authenticated;

-- 让 PostgREST 立刻认识新函数
notify pgrst, 'reload schema';

-- ---------- 验证（只读，可选择性执行） ----------
-- select proname, proacl from pg_proc where proname like 'csr_%' order by proname;
-- select relname, relrowsecurity from pg_class where relname like 'csr_%' and relkind = 'r';