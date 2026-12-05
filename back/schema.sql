-- Run once in the Supabase SQL Editor on a new project.
begin;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null check (username ~ '^[a-z0-9_]{4,20}$'),
  nickname text not null check (length(trim(nickname)) between 1 and 20),
  avatar text not null default 'ACNE' check (avatar in ('ACNE','AD','PSO','ROS','SD')),
  share_profile boolean not null default false,
  created_at timestamptz not null default now()
);
create function public.create_profile() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into profiles(id,username,nickname)
  values(new.id,lower(split_part(new.email,'@',1)),left(coalesce(nullif(new.raw_user_meta_data->>'nickname',''),split_part(new.email,'@',1)),20));
  return new;
end $$;
create trigger on_signup after insert on auth.users for each row execute function public.create_profile();

create table public.analyses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  questionnaire jsonb not null,
  direction text not null check (direction in ('front','side')),
  photo_consent_at timestamptz not null,
  disease_id text not null check (disease_id in ('ACNE','AD','PSO','ROS','SD','NORMAL')),
  candidates jsonb not null,
  severity text check (severity in ('clear','almost_clear','mild','moderate','severe')),
  findings jsonb,
  is_mock boolean not null default true,
  model_version text not null,
  score_label text not null,
  notice text not null,
  matching_consent boolean not null default false,
  matching_consent_at timestamptz,
  created_at timestamptz not null default now(),
  check (disease_id = 'AD' or (severity is null and findings is null)),
  constraint analyses_normal_matching_check check (disease_id <> 'NORMAL' or not matching_consent)
);
create index on analyses(user_id,created_at desc);
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references profiles(id) on delete cascade,
  disease_id text not null check (disease_id in ('ACNE','AD','PSO','ROS','SD')),
  title text not null check (length(trim(title)) between 1 and 100),
  content text not null check (length(trim(content)) between 1 and 1000),
  anonymous boolean not null default true,
  created_at timestamptz not null default now()
);
create index on posts(disease_id,created_at desc);
create table public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references posts(id) on delete cascade,
  author_id uuid not null references profiles(id) on delete cascade,
  parent_id uuid references comments(id) on delete cascade,
  content text not null check (length(trim(content)) between 1 and 500),
  anonymous boolean not null default true,
  created_at timestamptz not null default now()
);
create index on comments(post_id,created_at);
create table public.post_likes (
  post_id uuid not null references posts(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  primary key(post_id,user_id)
);
create table public.chat_rooms (
  id uuid primary key default gen_random_uuid(),
  kind text not null check(kind in ('group','direct')),
  name text not null check(length(name) between 1 and 50),
  disease_id text check(disease_id in ('ACNE','AD','PSO','ROS','SD')),
  owner_id uuid references profiles(id) on delete set null,
  direct_key text unique,
  created_at timestamptz not null default now(),
  check ((kind='group' and disease_id is not null and direct_key is null) or (kind='direct' and direct_key is not null))
);
create table public.chat_members (
  room_id uuid not null references chat_rooms(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  anonymous boolean not null default true,
  muted boolean not null default false,
  hidden boolean not null default false,
  last_read_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  primary key(room_id,user_id)
);
create index on chat_members(user_id);
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references chat_rooms(id) on delete cascade,
  sender_id uuid not null references profiles(id) on delete cascade,
  content text not null check(length(trim(content)) between 1 and 1000),
  client_id uuid not null,
  created_at timestamptz not null default now(),
  unique(sender_id,client_id)
);
create index on messages(room_id,created_at desc);
create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references profiles(id) on delete cascade,
  post_id uuid references posts(id) on delete cascade,
  message_id uuid references messages(id) on delete cascade,
  room_id uuid references chat_rooms(id) on delete cascade,
  path text unique not null,
  name text not null check(length(name) between 1 and 100),
  mime text not null check(mime in ('image/jpeg','application/pdf')),
  size integer not null check(size between 1 and 5242880),
  created_at timestamptz not null default now(),
  check(num_nonnulls(post_id,message_id)=1),
  check(post_id is null or mime='image/jpeg')
);
create index on attachments(post_id);
create index on attachments(message_id);
create index on attachments(room_id);

create function public.is_member(target_room uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists(select 1 from chat_members where room_id=target_room and user_id=auth.uid())
$$;

alter table profiles enable row level security;
alter table analyses enable row level security;
alter table posts enable row level security;
alter table comments enable row level security;
alter table post_likes enable row level security;
alter table chat_rooms enable row level security;
alter table chat_members enable row level security;
alter table messages enable row level security;
alter table attachments enable row level security;

revoke all on profiles,analyses,posts,comments,post_likes,chat_rooms,chat_members,messages,attachments from anon,authenticated;
grant select on profiles,analyses,posts,comments,chat_rooms,chat_members,messages to authenticated;
grant select(id,post_id,message_id,room_id,name,mime,size,created_at) on attachments to authenticated;
grant update(nickname,avatar,share_profile) on profiles to authenticated;
grant insert(author_id,disease_id,title,content,anonymous) on posts to authenticated;
grant insert(post_id,author_id,parent_id,content,anonymous) on comments to authenticated;
grant all on profiles,analyses,posts,comments,post_likes,chat_rooms,chat_members,messages,attachments to service_role;

create policy profile_self on profiles for select to authenticated using(id=auth.uid());
create policy profile_update on profiles for update to authenticated using(id=auth.uid()) with check(id=auth.uid());
create policy analysis_self on analyses for select to authenticated using(user_id=auth.uid());
-- Public-facing community reads go through projections that omit author IDs.
create policy post_self on posts for select to authenticated using(author_id=auth.uid());
create policy post_insert on posts for insert to authenticated with check(author_id=auth.uid());
create policy comment_self on comments for select to authenticated using(author_id=auth.uid());
create policy comment_insert on comments for insert to authenticated with check(author_id=auth.uid());
create policy room_read on chat_rooms for select to authenticated using(kind='group' or is_member(id));
create policy member_read on chat_members for select to authenticated using(is_member(room_id));
create policy message_read on messages for select to authenticated using(is_member(room_id));
create policy attachment_read on attachments for select to authenticated using(
  post_id is not null or exists(select 1 from messages m where m.id=message_id and is_member(m.room_id))
);

create function public.validate_child() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_table_name='comments' then
    if new.parent_id is not null and not exists(select 1 from comments where id=new.parent_id and post_id=new.post_id and parent_id is null) then
      raise exception '대상을 찾을 수 없습니다.';
    end if;
  else
    if new.post_id is not null then
      new.room_id=null;
      perform 1 from posts where id=new.post_id for update;
      if not exists(select 1 from posts where id=new.post_id and author_id=new.owner_id) then raise insufficient_privilege; end if;
      if (select count(*) from attachments where post_id=new.post_id)>=3 then raise exception '게시글에는 사진을 3장까지 첨부할 수 있습니다.'; end if;
    else
      select room_id into new.room_id from messages where id=new.message_id;
      perform 1 from chat_rooms where id=new.room_id for update;
      if not exists(select 1 from messages where id=new.message_id and sender_id=new.owner_id)
         or not exists(select 1 from chat_members where room_id=new.room_id and user_id=new.owner_id) then raise insufficient_privilege; end if;
      perform 1 from messages where id=new.message_id for update;
      if (select count(*) from attachments where message_id=new.message_id)>=1 then raise exception '메시지에는 파일을 1개까지 첨부할 수 있습니다.'; end if;
    end if;
  end if;
  return new;
end $$;
create trigger validate_comment before insert on comments for each row execute function validate_child();
create trigger validate_attachment before insert on attachments for each row execute function validate_child();

create function public.set_matching_consent(analysis_id uuid, enabled boolean) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  update analyses set matching_consent=enabled,matching_consent_at=case when enabled then now() else null end
  where id=analysis_id and user_id=auth.uid();
end $$;

create function public.find_matches() returns setof jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare mine analyses;
begin
  select * into mine from analyses where user_id=auth.uid() and not is_mock order by created_at desc,id desc limit 1;
  if mine.id is null or not mine.matching_consent then return; end if;
  return query
  with latest as (select distinct on(user_id) * from analyses where not is_mock order by user_id,created_at desc,id desc)
  select jsonb_build_object('user_id',p.id,'nickname',p.nickname,'avatar',p.avatar,'disease_id',a.disease_id,
    'same_severity',a.disease_id='AD' and a.severity is not null and a.severity=mine.severity)
  from latest a join profiles p on p.id=a.user_id
  where a.user_id<>auth.uid() and a.matching_consent and a.disease_id=mine.disease_id
  order by (a.disease_id='AD' and a.severity=mine.severity) desc nulls last,a.created_at desc limit 20;
end $$;

create function public.read_posts(filter_disease text default null, only_mine boolean default false, page_offset integer default 0, target_post uuid default null)
returns setof jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id',p.id,'disease_id',p.disease_id,'title',p.title,'content',p.content,'anonymous',p.anonymous,
    'nickname',case when p.anonymous then '익명' else u.nickname end,'avatar',case when p.anonymous then 'ACNE' else u.avatar end,
    'created_at',p.created_at,'is_mine',p.author_id=auth.uid(),
    'comment_count',(select count(*) from comments c where c.post_id=p.id),
    'like_count',(select count(*) from post_likes l where l.post_id=p.id),
    'liked',exists(select 1 from post_likes l where l.post_id=p.id and l.user_id=auth.uid()))
  from posts p join profiles u on u.id=p.author_id
  where auth.uid() is not null and (filter_disease is null or p.disease_id=filter_disease)
  and (not only_mine or p.author_id=auth.uid()) and (target_post is null or p.id=target_post)
  order by p.created_at desc,p.id desc limit 20 offset greatest(page_offset,0)
$$;
create function public.read_comments(target_post uuid, page_offset integer default 0) returns setof jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id',c.id,'parent_id',c.parent_id,'content',c.content,'anonymous',c.anonymous,
    'nickname',case when c.anonymous then '익명' else p.nickname end,'avatar',case when c.anonymous then 'ACNE' else p.avatar end,'created_at',c.created_at)
  from comments c join profiles p on p.id=c.author_id where c.post_id=target_post and auth.uid() is not null
  order by c.created_at,c.id limit 30 offset greatest(page_offset,0)
$$;
create function public.set_like(target_post uuid, enabled boolean) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if enabled then insert into post_likes values(target_post,auth.uid()) on conflict do nothing;
  else delete from post_likes where post_id=target_post and user_id=auth.uid(); end if;
end $$;

create function public.read_members(target_room uuid) returns setof jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('user_id',p.id,'nickname',case when m.anonymous then '익명 '||left(p.id::text,4) else p.nickname end,
    'avatar',case when m.anonymous then 'AD' else p.avatar end,'is_me',p.id=auth.uid(),
    'disease_id',case when p.share_profile and not m.anonymous then a.disease_id end,
    'age_group',case when p.share_profile and not m.anonymous then a.questionnaire->>'age_group' end,
    'gender',case when p.share_profile and not m.anonymous then a.questionnaire->>'gender' end,
    'is_mock',case when p.share_profile and not m.anonymous then a.is_mock end)
  from chat_members m join profiles p on p.id=m.user_id
  left join lateral(select * from analyses where user_id=p.id order by created_at desc,id desc limit 1) a on true
  where m.room_id=target_room and is_member(target_room) order by m.joined_at,p.id
$$;

create function public.read_rooms(discover boolean default false, search_text text default '', page_offset integer default 0, target_room uuid default null)
returns setof jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id',r.id,'kind',r.kind,'name',case when r.kind='direct' then coalesce(other.nickname,'1:1 대화') else r.name end,
    'avatar',coalesce(other.avatar,r.disease_id,'AD'),'disease_id',r.disease_id,'owner_id',r.owner_id,'created_at',r.created_at,
    'member_count',(select count(*) from chat_members where room_id=r.id),'joined',me.user_id is not null,'muted',coalesce(me.muted,false),
    'unread',case when me.user_id is null or me.muted then 0 else (select count(*) from messages where room_id=r.id and sender_id<>auth.uid() and created_at>me.last_read_at) end,
    'last_message',(select content from messages where room_id=r.id and me.user_id is not null order by created_at desc,id desc limit 1))
  from chat_rooms r left join chat_members me on me.room_id=r.id and me.user_id=auth.uid()
  left join lateral(select case when m.anonymous then '익명 '||left(p.id::text,4) else p.nickname end nickname,
    case when m.anonymous then 'AD' else p.avatar end avatar from chat_members m join profiles p on p.id=m.user_id
    where m.room_id=r.id and m.user_id<>auth.uid() limit 1) other on r.kind='direct'
  where auth.uid() is not null and
    (case when target_room is not null then r.id=target_room and me.user_id is not null
          when discover then r.kind='group' else me.user_id is not null and not me.hidden end)
    and (search_text='' or r.name ilike '%'||search_text||'%' or r.disease_id=search_text)
  order by r.created_at desc,r.id desc limit 20 offset greatest(page_offset,0)
$$;

create function public.room_action(action text, target_room uuid default null, room_kind text default 'group', room_name text default '',
  disease text default null, target_user uuid default null, is_anonymous boolean default true, mute boolean default null, mark_read boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare room chat_rooms; new_room_id uuid; pair_key text;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if action='create' then
    if room_kind='group' then
      insert into chat_rooms(kind,name,disease_id,owner_id) values('group',trim(room_name),disease,auth.uid()) returning id into new_room_id;
      insert into chat_members(room_id,user_id,anonymous) values(new_room_id,auth.uid(),is_anonymous);
    elsif room_kind='direct' then
      if target_user=auth.uid() or target_user is null or not exists(select 1 from profiles where id=target_user) then raise exception '대화할 수 없는 사용자입니다.'; end if;
      if not exists(select 1 from chat_members a join chat_members b on a.room_id=b.room_id where a.user_id=auth.uid() and b.user_id=target_user)
         and not exists(select 1 from find_matches() x where (x->>'user_id')::uuid=target_user) then raise exception '대화할 수 없는 사용자입니다.'; end if;
      pair_key=least(auth.uid()::text,target_user::text)||':'||greatest(auth.uid()::text,target_user::text);
      insert into chat_rooms(kind,name,direct_key) values('direct','1:1 대화',pair_key)
      on conflict(direct_key) do update set direct_key=excluded.direct_key returning id into new_room_id;
      insert into chat_members(room_id,user_id,anonymous) values(new_room_id,auth.uid(),is_anonymous),(new_room_id,target_user,true)
      on conflict on constraint chat_members_pkey do nothing;
      update chat_members set hidden=false where chat_members.room_id=new_room_id and user_id=auth.uid();
    else raise exception '대상을 찾을 수 없습니다.'; end if;
    return jsonb_build_object('id',new_room_id);
  end if;
  select * into room from chat_rooms where id=target_room for update;
  if room.id is null then raise exception '대상을 찾을 수 없습니다.'; end if;
  if action='join' then
    if room.kind<>'group' then raise insufficient_privilege; end if;
    if is_member(target_room) then return jsonb_build_object('id',target_room); end if;
    if (select count(*) from chat_members where chat_members.room_id=target_room)>=50 then raise exception '방이 가득 찼습니다.'; end if;
    insert into chat_members(room_id,user_id,anonymous) values(target_room,auth.uid(),is_anonymous);
  else
    if not is_member(target_room) then raise exception '참여 중인 방이 아닙니다.'; end if;
    if action='leave' then
      if room.kind='direct' then
        update chat_members set hidden=true,last_read_at=now() where chat_members.room_id=target_room and user_id=auth.uid();
      else
        delete from chat_members where chat_members.room_id=target_room and user_id=auth.uid();
        if not exists(select 1 from chat_members where chat_members.room_id=target_room) then delete from chat_rooms where id=target_room;
        elsif room.owner_id=auth.uid() then update chat_rooms set owner_id=(select user_id from chat_members where chat_members.room_id=target_room order by joined_at,user_id limit 1) where id=target_room; end if;
      end if;
    elsif action='settings' then
      update chat_members set muted=coalesce(mute,muted),last_read_at=case when mark_read then now() else last_read_at end
      where chat_members.room_id=target_room and user_id=auth.uid();
    else raise exception '대상을 찾을 수 없습니다.'; end if;
  end if;
  return jsonb_build_object('id',target_room);
end $$;

create function public.send_message(target_room uuid, message_text text, request_id uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare item messages;
begin
  perform 1 from chat_rooms where id=target_room for update;
  if not is_member(target_room) then raise insufficient_privilege; end if;
  select * into item from messages where sender_id=auth.uid() and client_id=request_id;
  if item.id is not null then
    if item.room_id<>target_room then raise insufficient_privilege; end if;
    return to_jsonb(item);
  end if;
  insert into messages(room_id,sender_id,content,client_id) values(target_room,auth.uid(),trim(message_text),request_id) returning * into item;
  update chat_members set hidden=false where room_id=target_room;
  return to_jsonb(item);
end $$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('attachments','attachments',false,5242880,array['image/jpeg','application/pdf']);
-- Files are uploaded and signed by the server after user-scoped authorization.
-- No anon/authenticated storage.objects policies are granted for this bucket.

revoke all on function public.create_profile(),public.validate_child() from public,anon,authenticated;
do $$ declare fn record; begin
  for fn in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('is_member','set_matching_consent','find_matches','read_posts','read_comments','set_like','read_members','read_rooms','room_action','send_message')
  loop
    execute format('revoke all on function %s from public, anon',fn.signature);
    execute format('grant execute on function %s to authenticated',fn.signature);
  end loop;
end $$;
alter publication supabase_realtime add table public.messages, public.attachments;
commit;
