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
  price_history jsonb not null default '[]'::jsonb,
  sold_history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.cards enable row level security;

-- No anon/authenticated policies are created. The API's server-only service-role
-- key bypasses RLS; never put that key in the frontend.
