create extension if not exists pgcrypto;

create table public.cards (
  id uuid primary key default gen_random_uuid(),
  owner text not null check (owner in ('David', 'Ezra', 'Elijah')),
  sport text not null check (sport in ('Baseball', 'Basketball')),
  player text not null check (char_length(player) between 1 and 120),
  year text not null default '',
  set_name text not null default '',
  card_number text not null default '',
  parallel text not null default '',
  grade text not null default '',
  notes text not null default '',
  pinned boolean not null default false,
  photo text not null default '' check (char_length(photo) <= 1000000),
  back_photo text not null default '' check (char_length(back_photo) <= 1000000),
  has_photo boolean generated always as (photo <> '') stored,
  has_back_photo boolean generated always as (back_photo <> '') stored,
  manual_value_cents bigint check (manual_value_cents between 0 and 100000000000),
  version integer not null default 1 check (version > 0),
  price_history jsonb not null default '[]'::jsonb,
  sold_history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.cards enable row level security;

create table public.portfolio_events (
  id bigint generated always as identity primary key,
  owner text not null check (owner in ('David', 'Ezra', 'Elijah')),
  at timestamptz not null default clock_timestamp(),
  delta_cents bigint not null
);

alter table public.portfolio_events enable row level security;
create index portfolio_events_owner_id on public.portfolio_events (owner, id);

create function public.increment_card_version() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.version := old.version + 1;
  return new;
end;
$$;

create trigger cards_increment_version
before update on public.cards
for each row execute function public.increment_card_version();

create function public.record_portfolio_change() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.manual_value_cents is not null then
        insert into public.portfolio_events(owner, delta_cents) values (new.owner, new.manual_value_cents);
    end if;
  elsif tg_op = 'DELETE' then
    if old.manual_value_cents is not null then
        insert into public.portfolio_events(owner, delta_cents) values (old.owner, -old.manual_value_cents);
    end if;
  elsif old.owner <> new.owner then
    if old.manual_value_cents is not null then
        insert into public.portfolio_events(owner, delta_cents) values (old.owner, -old.manual_value_cents);
    end if;
    if new.manual_value_cents is not null then
        insert into public.portfolio_events(owner, delta_cents) values (new.owner, new.manual_value_cents);
    end if;
  elsif old.manual_value_cents is distinct from new.manual_value_cents then
    insert into public.portfolio_events(owner, delta_cents)
        values (new.owner, coalesce(new.manual_value_cents, 0) - coalesce(old.manual_value_cents, 0));
  end if;
  return null;
end;
$$;

create trigger cards_portfolio_history
after insert or update or delete on public.cards
for each row execute function public.record_portfolio_change();

grant usage on schema public to service_role;
grant select, insert, update, delete on public.cards to service_role;
grant select, insert on public.portfolio_events to service_role;
grant usage, select on sequence public.portfolio_events_id_seq to service_role;
grant execute on function public.increment_card_version() to service_role;
grant execute on function public.record_portfolio_change() to service_role;

-- No anon/authenticated policies are created. The API's server-only service-role
-- key bypasses RLS; never put that key in the frontend.
