-- 추가판매(반반냄비·코스업) 주차 집계 — 2026-12-23 적용
create table if not exists sf_addon_weekly (
  store_code text not null, period_start date not null, period_end date not null,
  adult_qty int not null default 0, banban_qty int not null default 0, banban_amt bigint not null default 0,
  course_qty int not null default 0, course_amt bigint not null default 0,
  uploaded_at timestamptz not null default now(), uploaded_by uuid default auth.uid(),
  primary key (store_code, period_end)
);
alter table sf_addon_weekly enable row level security;
revoke all on sf_addon_weekly from anon;
grant select, insert, update, delete on sf_addon_weekly to authenticated;
drop policy if exists sf_addon_weekly_read on sf_addon_weekly;
create policy sf_addon_weekly_read on sf_addon_weekly for select to authenticated using (true);
drop policy if exists sf_addon_weekly_write on sf_addon_weekly;
create policy sf_addon_weekly_write on sf_addon_weekly for all to authenticated using (ot_is_planner()) with check (ot_is_planner());
