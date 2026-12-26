begin;

alter table public.cards add column rookie boolean not null default false;

update public.cards set rookie = true where notes ilike '%rookie%';

commit;
