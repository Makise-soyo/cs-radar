-- CS 雷达：清空全部云端档案 + 头像（保留账号、登录和站长身份，不用重新注册）
-- 用法：Supabase 控制台 → SQL Editor → 新建查询 → 全选粘贴 → Run
-- 幂等：重复跑多少次都没关系（空表删 0 行不报错）

-- 1) 先删头像（有外键级联，删档案也会连带删，这里写明顺序更稳）
delete from public.csr_photos;

-- 2) 再删全部档案
delete from public.csr_profiles;

-- 3) 核对：profiles_left / photos_left 应为 0，accounts_left 是保留的账号数
select
  (select count(*) from public.csr_profiles) as profiles_left,
  (select count(*) from public.csr_photos)   as photos_left,
  (select count(*) from public.csr_accounts) as accounts_left;

-- 如果连账号也一起清空（大家都要重新注册，第一个注册的人自动成为站长），
-- 再单独执行下面两行（取消注释）：
-- delete from public.csr_sessions;
-- delete from public.csr_accounts;
