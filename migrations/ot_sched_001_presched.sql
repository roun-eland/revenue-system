-- 사전 스케줄 (2026-12-17) — 1단계: 업로드 + 진단. 사람 이름·사번은 저장하지 않고 파트별 일 합계 시간만 저장한다.
create table if not exists ot_sched_weeks (
  store_code   text not null,
  week_start   date not null,                       -- 주 시작일(월)
  exp_sales    jsonb not null default '{}'::jsonb,   -- 일별 예상 매출 {"2026-12-21": 6500000}; 매출 예측 대신 매장이 고친 값만 담는다
  foh_at       timestamptz,                          -- 홀 스케줄 업로드 시각
  boh_at       timestamptz,                          -- 주방 스케줄 업로드 시각
  status       text not null default 'draft',        -- draft | submitted (승인 단계는 2단계에서 추가)
  submitted_at timestamptz,
  updated_at   timestamptz not null default now(),
  updated_by   text,
  primary key (store_code, week_start)
);
create table if not exists ot_sched_days (
  store_code  text not null,
  work_date   date not null,
  part        text not null check (part in ('foh','boh')),
  ft_h        numeric not null default 0,            -- 정직원 계획 시간(OT 포함)
  mate_h      numeric not null default 0,            -- 메이트 계획 시간
  mate_ot_h   numeric not null default 0,            -- 메이트 계획 OT (사이트에서 직접 입력)
  updated_at  timestamptz not null default now(),
  primary key (store_code, work_date, part)
);
alter table ot_sched_weeks enable row level security;
alter table ot_sched_days  enable row level security;
create policy ot_sched_weeks_sel on ot_sched_weeks for select to authenticated using (true);
create policy ot_sched_weeks_ins on ot_sched_weeks for insert to authenticated with check (true);
create policy ot_sched_weeks_upd on ot_sched_weeks for update to authenticated using (true) with check (true);
create policy ot_sched_weeks_del on ot_sched_weeks for delete to authenticated using (true);
create policy ot_sched_days_sel on ot_sched_days for select to authenticated using (true);
create policy ot_sched_days_ins on ot_sched_days for insert to authenticated with check (true);
create policy ot_sched_days_upd on ot_sched_days for update to authenticated using (true) with check (true);
create policy ot_sched_days_del on ot_sched_days for delete to authenticated using (true);
grant select, insert, update, delete on ot_sched_weeks, ot_sched_days to authenticated;
