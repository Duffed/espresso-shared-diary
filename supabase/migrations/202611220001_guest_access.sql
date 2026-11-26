begin;
alter table public.rooms add column guests_can_write boolean not null default false;
grant update (guests_can_write) on public.rooms to authenticated;
create or replace function public.in_room(target uuid, admins_only boolean default false)
returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.members where room_id=target and user_id=auth.uid()
 and (not admins_only or (admin and not coalesce((auth.jwt()->>'is_anonymous')::boolean,false))));
$$;
create function public.guard_guest_write() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if coalesce((auth.jwt()->>'is_anonymous')::boolean,false) then
  if tg_table_name='members' then
   if tg_op='INSERT' and new.user_id=auth.uid() and not new.admin then return new; end if;
  end if;
  if tg_table_name='shots' then
   if tg_op in ('INSERT','UPDATE') and exists(select 1 from public.rooms where id=new.room_id and guests_can_write) then return new; end if;
  end if;
  -- A shot's existing trigger marks its profile as used.
  if tg_table_name='profiles' and tg_op='UPDATE' and pg_trigger_depth()>1
    and (to_jsonb(new)-'ever_used')=(to_jsonb(old)-'ever_used') then return new; end if;
  raise exception 'Gäste dürfen hier keine Änderungen vornehmen.';
 end if;
 if tg_table_name='members' then
 if tg_op in ('INSERT','UPDATE') and new.admin
   and exists(select 1 from auth.users where id=new.user_id and is_anonymous) then
   raise exception 'Gäste können keine Adminrechte erhalten.';
 end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end; $$;
revoke all on function public.guard_guest_write() from public, anon, authenticated;
do $$ declare tab text; begin
 foreach tab in array array['rooms','members','shots','profiles','beans','grinders','baskets','bean_packages','package_adjustments','package_shot_moves'] loop
 execute format('create trigger guest_write_guard before insert or update or delete on public.%I for each row execute function public.guard_guest_write()',tab);
 end loop;
end $$;
commit;
