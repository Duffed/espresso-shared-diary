create or replace function public.diary_brew_context(target_room uuid)
returns setof public.shots language sql stable security invoker set search_path = ''
as $$
  with visible as (
    select * from public.shots where room_id = target_room and deleted_at is null
  ), personal as (
    select * from visible where author_id = auth.uid()
  ), recipe_shots as (
    select id, bean_id, grinder_id, basket_id, dose, coalesce(profile, '') as profile, grind, brewed_at
    from visible where bean_id is not null and grinder_id is not null
  ), advice as (
    select id, row_number() over (
      partition by bean_id, grinder_id, basket_id, dose, profile order by brewed_at desc, id
    ) as rank
    from recipe_shots
  ), needed as (
    (select id from personal order by brewed_at desc, id limit 1)
    union (select distinct on (bean_id) id from personal order by bean_id, brewed_at desc, id)
    union (select distinct on (basket_id) id from personal order by basket_id, brewed_at desc, id)
    union (select distinct on (profile) id from personal order by profile, brewed_at desc, id)
    union (select distinct on (bean_id, basket_id) id from visible where dose > 0 and dose < 1000
           order by bean_id, basket_id, brewed_at desc, id)
    union (select distinct on (bean_id, grinder_id, basket_id, dose, profile) id from recipe_shots
           where grind is not null order by bean_id, grinder_id, basket_id, dose, profile, brewed_at desc, id)
    union select id from advice where rank <= 2
  )
  select visible.* from visible join needed using (id) order by brewed_at desc, id;
$$;
