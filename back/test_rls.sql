-- Run AFTER schema.sql in an isolated TEST project's SQL Editor.
-- All test users and content are rolled back. Do not run on production data.
begin;
insert into auth.users(id,email,raw_user_meta_data) values
 ('11111111-1111-4111-8111-111111111111','qa_user1@accounts.lifedata.invalid','{"nickname":"QA 사용자 1"}'),
 ('22222222-2222-4222-8222-222222222222','qa_user2@accounts.lifedata.invalid','{"nickname":"QA 사용자 2"}'),
 ('33333333-3333-4333-8333-333333333333','qa_user3@accounts.lifedata.invalid','{"nickname":"QA 사용자 3"}');
insert into analyses(id,user_id,questionnaire,direction,photo_consent_at,disease_id,candidates,is_mock,model_version,score_label,notice,matching_consent)
select ('aaaaaaaa-aaaa-4aaa-8aaa-'||lpad(n::text,12,'0'))::uuid,
  (array['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'])[n]::uuid,
  '{"age_group":"19-29"}','front',now(),'AD','[]',n=3,'QA','QA','TEST',true from generate_series(1,3) n;
insert into posts(id,author_id,disease_id,title,content,anonymous) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','AD','QA 비공개 작성자 테스트','TEST',true);

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$ declare found integer; begin
 select count(*) into found from analyses;
 if found<>1 then raise exception 'RLS: another analysis leaked'; end if;
 if (select count(*) from find_matches())<>1 then raise exception 'Matching: mock filtering failed'; end if;
end $$;
select room_action('create',room_kind=>'group',room_name=>'QA 그룹',disease=>'AD');
reset role;
select set_config('qa.room',(select id::text from chat_rooms where name='QA 그룹'),true);
set local role authenticated;
select send_message(current_setting('qa.room')::uuid,'QA 메시지','cccccccc-cccc-4ccc-8ccc-cccccccccccc');
select send_message(current_setting('qa.room')::uuid,'QA 메시지','cccccccc-cccc-4ccc-8ccc-cccccccccccc');
do $$ begin
 if (select count(*) from messages where room_id=current_setting('qa.room')::uuid)<>1 then raise exception 'Message idempotency failed'; end if;
end $$;
reset role;
insert into attachments(owner_id,post_id,path,name,mime,size)
values('11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','qa.jpg','QA image','image/jpeg',100);
do $$ declare blocked boolean=false; begin
 insert into attachments(owner_id,post_id,path,name,mime,size)
 select '11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'qa-'||n||'.jpg','QA image','image/jpeg',100 from generate_series(2,3) n;
 begin
  insert into attachments(owner_id,post_id,path,name,mime,size)
  values('11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','qa-4.jpg','QA image','image/jpeg',100);
 exception when raise_exception then blocked=true; end;
 if not blocked then raise exception 'Post photo limit failed'; end if;
end $$;
insert into attachments(owner_id,message_id,path,name,mime,size)
select '11111111-1111-4111-8111-111111111111',id,'qa.pdf','QA file','application/pdf',100
from messages where client_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
set local role authenticated;

select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
do $$ declare item jsonb; begin
 if exists(select 1 from messages where room_id=current_setting('qa.room')::uuid) then raise exception 'Non-member saw messages'; end if;
 if exists(select id from attachments where room_id=current_setting('qa.room')::uuid) then raise exception 'Non-member saw attachments'; end if;
 if not exists(select id from attachments where post_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') then raise exception 'Community attachment unreadable'; end if;
 begin
  perform owner_id,path from attachments;
  raise exception 'Attachment identity leaked';
 exception when insufficient_privilege then null; end;
 if exists(select 1 from posts where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') then raise exception 'Raw anonymous author leaked'; end if;
 select x into item from read_posts(target_post=>'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') x;
 if item->>'nickname'<>'익명' or item ? 'author_id' then raise exception 'Anonymous projection failed'; end if;
 begin
  perform send_message(current_setting('qa.room')::uuid,'금지된 메시지',gen_random_uuid());
  raise exception 'Non-member sent message';
 exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select room_action('join',target_room=>current_setting('qa.room')::uuid);
do $$ begin
 if (select count(*) from messages where room_id=current_setting('qa.room')::uuid)<>1 then raise exception 'Member cannot read messages'; end if;
 if (select count(id) from attachments where room_id=current_setting('qa.room')::uuid)<>1 then raise exception 'Member cannot read attachment'; end if;
 if exists(select 1 from read_members(current_setting('qa.room')::uuid) x where x->>'disease_id' is not null) then raise exception 'Private profile leaked'; end if;
end $$;
select room_action('create',room_kind=>'direct',target_user=>'11111111-1111-4111-8111-111111111111');
select room_action('create',room_kind=>'direct',target_user=>'11111111-1111-4111-8111-111111111111');
select set_matching_consent('aaaaaaaa-aaaa-4aaa-8aaa-000000000002',false);
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$ begin
 if (select count(*) from find_matches())<>0 then raise exception 'Matching consent withdrawal failed'; end if;
end $$;
select room_action('leave',target_room=>current_setting('qa.room')::uuid);
do $$ begin
 if exists(select 1 from messages where room_id=current_setting('qa.room')::uuid) then raise exception 'Former member can read messages'; end if;
end $$;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
do $$ begin
 if not exists(select 1 from chat_rooms where id=current_setting('qa.room')::uuid and owner_id=auth.uid()) then raise exception 'Owner transfer failed'; end if;
 if (select count(*) from chat_rooms where kind='direct')<>1 then raise exception 'Duplicate direct room created'; end if;
end $$;
reset role;
insert into analyses(id,user_id,questionnaire,direction,photo_consent_at,disease_id,candidates,is_mock,model_version,score_label,notice,created_at)
values('aaaaaaaa-aaaa-4aaa-8aaa-000000000004','11111111-1111-4111-8111-111111111111',
 '{}','front',now(),'NORMAL','[{"disease_id":"NORMAL","score":0.9}]',false,'QA','QA','TEST',now()+interval '1 second');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$ begin
 if exists(select 1 from find_matches()) then raise exception 'Normal result matched an earlier disease'; end if;
 begin
  perform set_matching_consent('aaaaaaaa-aaaa-4aaa-8aaa-000000000004',true);
  raise exception 'Normal result accepted matching consent';
 exception when check_violation then null; end;
end $$;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select set_matching_consent('aaaaaaaa-aaaa-4aaa-8aaa-000000000002',true);
do $$ begin
 if exists(select 1 from find_matches()) then raise exception 'Latest normal result exposed an earlier disease match'; end if;
end $$;
reset role;
rollback;
