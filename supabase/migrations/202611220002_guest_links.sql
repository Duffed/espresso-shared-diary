begin;
create table public.guest_links (
 room_id uuid primary key references public.rooms(id) on delete cascade,
 token uuid not null unique default gen_random_uuid()
);
alter table public.guest_links enable row level security;
revoke all on public.guest_links from public, anon, authenticated;
grant select, insert, delete on public.guest_links to authenticated;
create policy guest_links_admin on public.guest_links for all to authenticated using (public.in_room(room_id,true)) with check(public.in_room(room_id,true));
create function public.join_guest_link(link_token uuid, display_name text) returns uuid
language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
 if auth.uid() is null or not coalesce((auth.jwt()->>'is_anonymous')::boolean,false) then
  raise exception 'Bitte öffne diesen Link mit einer Gastanmeldung.';
 end if;
 if length(trim(display_name)) not between 1 and 80 then raise exception 'Bitte gib deinen Namen ein.'; end if;
 select room_id into target from public.guest_links where token=link_token for share;
 if target is null then raise exception 'Dieser Gastlink ist ungültig oder wurde widerrufen.'; end if;
 insert into public.members(room_id,user_id,name,admin) values(target,auth.uid(),trim(display_name),false) on conflict(room_id,user_id) do nothing;
 return target;
end $$;
revoke all on function public.join_guest_link(uuid,text) from public,anon;
grant execute on function public.join_guest_link(uuid,text) to authenticated;
commit;
