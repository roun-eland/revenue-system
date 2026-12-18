-- 실적 › 예상실적 › 브랜드 예상 (2026-12-18): 계산값을 사람이 고친 값 + 이유
-- 한 줄 = (예상 월, 대상, 계정). 대상 = 매장코드 | 'abr'(브랜드 안분비) | 'acorp'(법인 안분비) | 'special'(특이비용, 이유만)
-- amount 가 있으면 계산값 대신 이 값을 쓴다(계산값이 바뀌어도 유지). amount 가 비면 계산값을 그대로 쓰고 이유만 남긴다.
-- 권한: 조회 = 프로필이 있는 로그인 계정, 입력·수정 = 기획자만. 삭제 권한은 주지 않는다(되돌리기 = amount 비우기).
create table if not exists public.pnl_override (
  ym text not null,
  scope text not null,
  account_code text not null,
  amount numeric,
  reason text,
  updated_by uuid default auth.uid(),
  updated_at timestamptz default now(),
  primary key (ym, scope, account_code)
);
alter table public.pnl_override enable row level security;
create policy pnl_override_read on public.pnl_override for select to authenticated using (public.ot_has_profile());
create policy pnl_override_ins on public.pnl_override for insert to authenticated with check (public.ot_is_planner());
create policy pnl_override_upd on public.pnl_override for update to authenticated using (public.ot_is_planner()) with check (public.ot_is_planner());
grant select, insert, update on public.pnl_override to authenticated;
revoke all on public.pnl_override from anon;

create or replace function public.pnl_override_touch() returns trigger language plpgsql as $$
begin new.updated_by := auth.uid(); new.updated_at := now(); return new; end $$;
create or replace trigger pnl_override_touch before insert or update on public.pnl_override
  for each row execute function public.pnl_override_touch();
