create index shots_room_history on public.shots (room_id, brewed_at desc, id) where deleted_at is null;

-- Invoker rights keep the existing shots and beans RLS policies in force.
create function public.diary_history(
  target_room uuid, search_text text, bean_filter text, author_filter uuid,
  profile_filter text, from_time timestamptz, until_time timestamptz,
  page_offset integer, page_limit integer
) returns setof public.shots
language sql stable security invoker set search_path = ''
as $$
  select s.*
  from public.shots s
  left join public.beans b on b.id = s.bean_id and b.room_id = s.room_id
  where s.room_id = target_room and s.deleted_at is null
    and (bean_filter is null or coalesce(s.bean_id::text, 'none') = bean_filter)
    and (author_filter is null or s.author_id = author_filter)
    and (profile_filter is null or coalesce('profile:' || nullif(s.profile, ''), 'none') = profile_filter)
    and (from_time is null or s.brewed_at >= from_time)
    and (until_time is null or s.brewed_at < until_time)
    and not exists (
      select 1
      from regexp_split_to_table(
        regexp_replace(lower(normalize(trim(coalesce(search_text, '')), NFD)), U&'[\0300-\036F]', '', 'g'),
        '[[:space:]]+'
      ) as words(word)
      where word <> '' and strpos(
        regexp_replace(lower(normalize(concat_ws(' ', b.name, b.roaster, s.author_name, s.profile), NFD)), U&'[\0300-\036F]', '', 'g'),
        word
      ) = 0
    )
  order by s.brewed_at desc, s.id
  offset greatest(page_offset, 0) limit least(greatest(page_limit, 1), 21);
$$;

create function public.diary_history_options(target_room uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with visible as (
    select bean_id, author_id, author_name, profile, brewed_at, id
    from public.shots where room_id = target_room and deleted_at is null
  )
  select jsonb_build_object(
    'beans', coalesce((select jsonb_agg(distinct coalesce(bean_id::text, 'none')) from visible), '[]'::jsonb),
    'authors', coalesce((
      select jsonb_agg(jsonb_build_array(author_id, author_name)) from (
        select distinct on (author_id) author_id, author_name from visible
        order by author_id, brewed_at desc, id
      ) latest
    ), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(distinct coalesce(profile, '')) from visible), '[]'::jsonb)
  );
$$;

-- Return the records needed by the form's defaults, recent choices and recommendations.
create function public.diary_brew_context(target_room uuid)
returns setof public.shots language sql stable security invoker set search_path = ''
as $$
  with visible as (
    select * from public.shots where room_id = target_room and deleted_at is null
  ), personal as (
    select * from visible where author_id = auth.uid()
  ), advice as (
    select id, row_number() over (partition by bean_id, grinder_id, basket_id order by brewed_at desc, id) as rank
    from visible where bean_id is not null and grinder_id is not null
  ), needed as (
    (select id from personal order by brewed_at desc, id limit 1)
    union (select distinct on (bean_id) id from personal order by bean_id, brewed_at desc, id)
    union (select distinct on (basket_id) id from personal order by basket_id, brewed_at desc, id)
    union (select distinct on (profile) id from personal order by profile, brewed_at desc, id)
    union (select distinct on (basket_id) id from visible where dose > 0 and dose < 1000 order by basket_id, brewed_at desc, id)
    union (select distinct on (bean_id, grinder_id, basket_id) id from visible
           where bean_id is not null and grinder_id is not null and grind is not null
           order by bean_id, grinder_id, basket_id, brewed_at desc, id)
    union select id from advice where rank <= 2
  )
  select visible.* from visible join needed using (id) order by brewed_at desc, id;
$$;

revoke execute on function public.diary_history(uuid, text, text, uuid, text, timestamptz, timestamptz, integer, integer) from public;
revoke execute on function public.diary_history_options(uuid) from public;
revoke execute on function public.diary_brew_context(uuid) from public;
grant execute on function public.diary_history(uuid, text, text, uuid, text, timestamptz, timestamptz, integer, integer) to authenticated;
grant execute on function public.diary_history_options(uuid) to authenticated;
grant execute on function public.diary_brew_context(uuid) to authenticated;
