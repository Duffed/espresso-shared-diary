begin;

alter table public.shots add column pressure_text text,
  add constraint shot_pressure_text_flow check (pressure_text is null or flow_based);

grant insert (pressure_text), update (pressure_text) on public.shots to authenticated;

commit;
