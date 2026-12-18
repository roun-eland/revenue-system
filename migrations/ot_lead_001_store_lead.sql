-- 생산성 대시보드의 점장·셀 표시 (2026-12-18, 사용자 요청)
-- 정직원 맨파워 업로드에서 매장별 점장 이름과 셀만 저장한다 (다른 직원 이름은 저장하지 않는다).
-- 이름은 공개 저장소에 넣지 않고 이 표에만 둔다. 조회 = 프로필이 있는 로그인 계정, 입력·수정 = 기획자.
create table if not exists public.ot_store_lead (
  ym text not null,
  store_code text not null,
  lead_name text,
  cell int,
  updated_by uuid default auth.uid(),
  updated_at timestamptz default now(),
  primary key (ym, store_code)
);
alter table public.ot_store_lead enable row level security;
create policy ot_store_lead_read on public.ot_store_lead for select to authenticated using (public.ot_has_profile());
create policy ot_store_lead_write on public.ot_store_lead for all to authenticated using (public.ot_is_planner()) with check (public.ot_is_planner());
grant select, insert, update, delete on public.ot_store_lead to authenticated;
revoke all on public.ot_store_lead from anon;
