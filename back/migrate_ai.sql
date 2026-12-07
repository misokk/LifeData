-- Apply once to an existing LifeData database before saving real model results.
-- New databases use schema.sql instead. Existing records are preserved.
begin;
alter table public.analyses drop constraint analyses_disease_id_check;
alter table public.analyses add constraint analyses_disease_id_check
  check (disease_id in ('ACNE','AD','PSO','ROS','SD','NORMAL'));
alter table public.analyses add constraint analyses_normal_matching_check
  check (disease_id <> 'NORMAL' or not matching_consent);
commit;
