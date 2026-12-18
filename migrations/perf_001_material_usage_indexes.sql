-- 2026-12-18 속도 개선: 자재 사용량(34만 행)을 월·날짜로 찾을 때 전체를 훑던 것을 색인으로 바꿈. 롤백: drop index material_usage_month_start_idx, material_usage_period_end_idx;
create index if not exists material_usage_month_start_idx on material_usage (usage_month, period_start);
create index if not exists material_usage_period_end_idx on material_usage (period_end);
analyze material_usage;
