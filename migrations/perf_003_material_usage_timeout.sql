-- 2026-12-22 자재 사용량 "불러오기 실패"(statement timeout) 해결. 자료는 바꾸지 않는다.
-- 롤백: drop index material_usage_month_id_idx, material_usage_code_cls_idx;
--       drop function material_usage_period_summary(date), material_usage_classification(text[]),
--                     material_usage_unclassified(date, date), material_usage_replace(date, date, jsonb);
create index if not exists material_usage_month_id_idx on material_usage (usage_month, id);
create index if not exists material_usage_code_cls_idx on material_usage (material_code) where remark is not null;

-- 업로드 화면의 기간(주차)별 요약 — 행을 모두 받지 않고 DB에서 합계
create or replace function material_usage_period_summary(p_month date)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (
    select period_start, period_end, count(distinct store_code) as stores, count(*) as n,
           coalesce(sum(actual_usage_amount), 0) as amt, max(created_at) as at
    from material_usage
    where usage_month = p_month and period_start is not null and period_end is not null
    group by period_start, period_end
  ) t
$$;

-- 자재코드별 분류(비고·품목·과세여부) 1건씩. p_codes가 null이면 분류된 모든 코드
create or replace function material_usage_classification(p_codes text[] default null)
returns jsonb language sql stable set search_path = public as $$
  with recursive walk(code) as (
    (select material_code from material_usage
      where p_codes is null and remark is not null and material_code is not null order by material_code limit 1)
    union all
    select (select material_code from material_usage m
             where m.remark is not null and m.material_code > walk.code order by m.material_code limit 1)
    from walk where walk.code is not null
  ),
  codes as (
    select code from walk where code is not null
    union all
    select distinct unnest(p_codes)
  )
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
  from codes c
  cross join lateral (
    select material_code, material_name, remark, item_name, tax_status
    from material_usage m where m.remark is not null and m.material_code = c.code limit 1
  ) x
$$;

-- 기간 안의 미분류 자재(코드별 사용액)
create or replace function material_usage_unclassified(p_from date default null, p_to date default null)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (
    select material_code, max(material_name) as material_name, coalesce(sum(actual_usage_amount), 0) as amt
    from material_usage
    where (remark is null or remark = '') and material_code is not null and material_code <> ''
      and (p_from is null or period_end >= p_from) and (p_to is null or period_end <= p_to)
    group by material_code
  ) t
$$;

-- 같은 기간의 매장×자재를 교체 — 삭제와 저장이 한 트랜잭션이라 실패하면 이전 자료가 남는다
create or replace function material_usage_replace(p_start date, p_end date, p_rows jsonb)
returns integer language plpgsql security invoker set search_path = public as $$
declare n integer;
begin
  if not ot_is_planner() then raise exception '저장 권한이 없습니다(기획자 계정 필요)'; end if;
  delete from material_usage m
   using (select distinct coalesce(store_code, '') s, coalesce(material_code, '') c
            from jsonb_populate_recordset(null::material_usage, p_rows)) r
   where m.period_start = p_start and m.period_end = p_end
     and coalesce(m.store_code, '') = r.s and coalesce(m.material_code, '') = r.c;
  get diagnostics n = row_count;
  insert into material_usage (season_id, store_code, store_name, material_code, material_name, stock_unit, spec,
      conversion_factor, prev_stock_qty, prev_stock_amount, received_qty, received_amount, current_stock_qty,
      current_stock_amount, actual_usage_qty, actual_usage_amount, category, usage_month, remark, item_name,
      tax_status, period_start, period_end)
  select season_id, store_code, store_name, material_code, material_name, stock_unit, spec,
      conversion_factor, prev_stock_qty, prev_stock_amount, received_qty, received_amount, current_stock_qty,
      current_stock_amount, actual_usage_qty, actual_usage_amount, category, usage_month, remark, item_name,
      tax_status, period_start, period_end
  from jsonb_populate_recordset(null::material_usage, p_rows);
  return n;
end $$;

revoke execute on function material_usage_replace(date, date, jsonb) from public, anon;
grant execute on function material_usage_replace(date, date, jsonb) to authenticated;
analyze material_usage;
