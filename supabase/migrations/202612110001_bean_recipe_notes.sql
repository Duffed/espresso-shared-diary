begin;

alter table public.beans add column recipe_note text
  constraint bean_recipe_note_length check (char_length(recipe_note) <= 2000);
grant insert (recipe_note), update (recipe_note) on public.beans to authenticated;

create function public.create_bean_with_package(
  bean_key uuid, target_room uuid, bean_name text, bean_roaster text, bean_photo text,
  package_key uuid, grams numeric, opened timestamptz, bean_recipe_note text
)
returns public.beans language plpgsql security definer set search_path = '' as $$
declare b public.beans;
begin
  if not public.in_room(target_room) then raise exception 'Nur Raummitglieder können Bohnen anlegen.'; end if;
  perform id from public.rooms where id = target_room for update;
  select * into b from public.beans where id = bean_key;
  if found then
    if b.room_id <> target_room then raise exception 'Ungültige Bohne.'; end if;
    return b;
  end if;

  insert into public.beans (id, room_id, name, roaster, photo_path, recipe_note)
  values (bean_key, target_room, trim(bean_name), trim(bean_roaster), bean_photo, nullif(trim(bean_recipe_note), ''))
  returning * into b;
  perform public.open_bean_package(b.id, package_key, grams, opened, null, 'finished');
  return b;
end;
$$;

revoke all on function public.create_bean_with_package(uuid, uuid, text, text, text, uuid, numeric, timestamptz, text) from public, anon;
grant execute on function public.create_bean_with_package(uuid, uuid, text, text, text, uuid, numeric, timestamptz, text) to authenticated;

-- Keep the existing RPC signature usable by clients with an older app version.
create or replace function public.create_bean_with_package(
  bean_key uuid, target_room uuid, bean_name text, bean_roaster text, bean_photo text,
  package_key uuid, grams numeric, opened timestamptz
)
returns public.beans language sql security invoker set search_path = '' as $$
  select public.create_bean_with_package(bean_key, target_room, bean_name, bean_roaster, bean_photo, package_key, grams, opened, null::text);
$$;

commit;
