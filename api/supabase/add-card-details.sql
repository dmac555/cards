begin;

alter table public.cards
  add column serial_number text not null default '',
  add column serial_total text not null default '',
  add column relic text not null default '' check (char_length(relic) <= 120),
  add column autograph boolean not null default false,
  add constraint cards_serial_number_check check (
    (serial_number = '' and serial_total = '')
    or (serial_number ~ '^[0-9]{1,10}$' and serial_total ~ '^[0-9]{1,10}$')
  );

commit;
