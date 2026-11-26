import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
const admin='00000000-0000-0000-0000-000000000001', guest='00000000-0000-0000-0000-000000000002', stranger='00000000-0000-0000-0000-000000000003'
test('anonymous guests are read-only until room admin permits shots',async()=>{const db=new PGlite({extensions:{pgcrypto}});try{
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema storage;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated;
      create table storage.buckets (id text, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
      create table storage.objects (bucket_id text, name text);
      create function storage.foldername(text) returns text[] language sql as
        $$ select string_to_array($1, '/') $$;
      alter table storage.objects enable row level security;
      grant usage on schema storage to authenticated;
      grant select, insert, delete on storage.objects to authenticated;
      create publication supabase_realtime;
      insert into auth.users values ('${admin}'), ('${guest}'), ('${stranger}');
    `)
    await db.exec(await readFile(new URL('../supabase/migrations/202611110001_diary.sql', import.meta.url), 'utf8'))
    await db.exec(await readFile(new URL('../supabase/migrations/202611110003_beans.sql', import.meta.url), 'utf8'))
    await db.exec(await readFile(new URL('../supabase/migrations/202611110004_bean_photos.sql', import.meta.url), 'utf8'))
    await db.exec(await readFile(new URL('../supabase/migrations/202611120001_shot_ratings.sql', import.meta.url), 'utf8'))
    await db.exec(await readFile(new URL('../supabase/migrations/202611120002_profile_management.sql', import.meta.url), 'utf8'))

 await db.exec(await readFile(new URL('../supabase/migrations/202611130001_shared_profiles_shot_feedback.sql', import.meta.url), 'utf8'))
 await db.exec(await readFile(new URL('../supabase/migrations/202611140001_bean_packages.sql', import.meta.url), 'utf8'))
 await db.exec(await readFile(new URL('../supabase/migrations/202611140002_edit_bean_packages.sql', import.meta.url), 'utf8'))
 await db.exec(await readFile(new URL('../supabase/migrations/202611140003_package_history.sql', import.meta.url), 'utf8'))
 await db.exec(await readFile(new URL('../supabase/migrations/202611140004_edit_history_delete_packages.sql', import.meta.url), 'utf8'))
 await db.exec(await readFile(new URL('../supabase/migrations/202611140005_delete_unused_beans.sql', import.meta.url), 'utf8'))

 await db.exec("alter table auth.users add column is_anonymous boolean default false; create function auth.jwt() returns jsonb language sql as $$ select jsonb_build_object('is_anonymous',coalesce(current_setting('request.guest',true),'false')='true') $$;")
 await db.exec(await readFile(new URL('../supabase/migrations/202611220001_guest_access.sql',import.meta.url),'utf8'))
 await db.exec(await readFile(new URL('../supabase/migrations/202611220002_guest_links.sql',import.meta.url),'utf8'))
 await db.exec("set role authenticated; set request.jwt.claim.sub='"+admin+"'")
 const room=(await db.query<{id:string}>("select create_room('Room','Admin') id")).rows[0].id
 const link=(await db.query<{token:string}>('insert into guest_links(room_id) values($1) returning token',[room])).rows[0].token
 const invite=(await db.query<{id:string}>('insert into invites(room_id) values($1) returning id',[room])).rows[0].id
 await db.exec("reset role; update auth.users set is_anonymous=true where id='"+guest+"'; set role authenticated; set request.jwt.claim.sub='"+guest+"'; set request.guest='true'")
 await db.query('select join_guest_link($1,$2)',[link,'Guest'])
 await db.query('select join_guest_link($1,$2)',[link,'Guest'])
 await db.query("select accept_invite($1,'Guest')",[invite])
 assert.equal((await db.query('select * from rooms')).rows.length,1)
 await assert.rejects(db.query('insert into shots(id,room_id,dose,brewed_at) values(gen_random_uuid(),$1,18,now())',[room]))
 await assert.rejects(db.query("select create_room('Bad','Guest')"))
 await db.exec("set request.jwt.claim.sub='"+admin+"'; set request.guest='false'")
 await db.query('update rooms set guests_can_write=true where id=$1',[room])
 await db.query('delete from guest_links where room_id=$1',[room])
 await assert.rejects(db.query('select promote_room_member($1,$2)',[room,guest]))
 await db.exec("set request.jwt.claim.sub='"+guest+"'; set request.guest='true'")
 await assert.rejects(db.query('select join_guest_link($1,$2)',[link,'Guest']))
 await db.query('insert into shots(id,room_id,dose,brewed_at) values(gen_random_uuid(),$1,18,now())',[room])
 await assert.rejects(db.query("insert into beans(room_id,name) values($1,'Forbidden')",[room]))
 }finally{await db.close()}})
