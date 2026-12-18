-- 2026-12-18 피벗 계산 결과 저장 + 데이터 변경 감지 (원가 화면)
-- 기존 테이블·데이터는 바꾸지 않고 새 테이블 2개, 함수 1개, 변경 시각을 기록하는 트리거만 추가한다. (예전 pivot_snapshot 표는 그대로 둔다)
-- 롤백: drop table calc_snapshots, data_changes; drop function touch_data_change() cascade;

create table if not exists data_changes (
  source     text primary key,                 -- 바뀐 테이블 이름
  changed_at timestamptz not null default now()
);
alter table data_changes enable row level security;
create policy data_changes_sel on data_changes for select to authenticated using (true);
grant select on data_changes to authenticated;

-- 어떤 경로(화면 업로드·SQL)로 바뀌어도 변경 시각을 남긴다. 문장당 1번만 실행되어 업로드 속도에 거의 영향 없다.
create or replace function touch_data_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into data_changes(source, changed_at) values (tg_table_name, now())
  on conflict (source) do update set changed_at = excluded.changed_at;
  return null;
end $$;

create trigger trg_touch_material_usage       after insert or update or delete on material_usage       for each statement execute function touch_data_change();
create trigger trg_touch_store_sales          after insert or update or delete on store_sales          for each statement execute function touch_data_change();
create trigger trg_touch_recipe_items         after insert or update or delete on recipe_items         for each statement execute function touch_data_change();
create trigger trg_touch_material_aliases     after insert or update or delete on material_aliases     for each statement execute function touch_data_change();
create trigger trg_touch_material_fixed_price after insert or update or delete on material_fixed_price for each statement execute function touch_data_change();
create trigger trg_touch_menu_designs         after insert or update or delete on menu_designs         for each statement execute function touch_data_change();
create trigger trg_touch_seasons              after insert or update or delete on seasons              for each statement execute function touch_data_change();

create table if not exists calc_snapshots (
  season_id    bigint not null,
  period_unit  text   not null,
  period_start date   not null,
  period_end   date   not null,
  calc_version int    not null,                -- 계산 방식이 바뀌면 코드에서 올린다. 다르면 저장값을 쓰지 않고 다시 계산
  payload      jsonb  not null,                -- 메뉴별 매장 그램·손님수
  data_asof    timestamptz,                    -- 계산을 시작할 때의 마지막 데이터 변경 시각 (이후 변경이 있으면 "새 데이터 있음")
  computed_at  timestamptz not null default now(),
  computed_by  text default (auth.jwt() ->> 'email'),
  primary key (season_id, period_unit, period_start, period_end)
);
alter table calc_snapshots enable row level security;
create policy calc_snapshots_sel on calc_snapshots for select to authenticated using (true);
create policy calc_snapshots_ins on calc_snapshots for insert to authenticated with check (ot_is_planner());
create policy calc_snapshots_upd on calc_snapshots for update to authenticated using (ot_is_planner()) with check (ot_is_planner());
grant select, insert, update on calc_snapshots to authenticated;
