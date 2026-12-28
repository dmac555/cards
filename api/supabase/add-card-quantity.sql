begin;

alter table public.cards
  add column quantity integer not null default 1 check (quantity between 1 and 100000),
  add constraint cards_quantity_value_check check (
    manual_value_cents is null or manual_value_cents * quantity <= 9007199254740991
  );

create or replace function public.record_portfolio_change() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.manual_value_cents is not null then
      insert into public.portfolio_events(owner, delta_cents)
      values (new.owner, new.manual_value_cents * new.quantity);
    end if;
  elsif tg_op = 'DELETE' then
    if old.manual_value_cents is not null then
      insert into public.portfolio_events(owner, delta_cents)
      values (old.owner, -(old.manual_value_cents * old.quantity));
    end if;
  elsif old.owner <> new.owner then
    if old.manual_value_cents is not null then
      insert into public.portfolio_events(owner, delta_cents)
      values (old.owner, -(old.manual_value_cents * old.quantity));
    end if;
    if new.manual_value_cents is not null then
      insert into public.portfolio_events(owner, delta_cents)
      values (new.owner, new.manual_value_cents * new.quantity);
    end if;
  elsif old.manual_value_cents is distinct from new.manual_value_cents
    or old.quantity is distinct from new.quantity then
    insert into public.portfolio_events(owner, delta_cents)
    values (new.owner,
      coalesce(new.manual_value_cents, 0) * new.quantity
      - coalesce(old.manual_value_cents, 0) * old.quantity);
  end if;
  return null;
end;
$$;

create function public.transfer_card(
  p_id uuid, p_source_owner text, p_destination_owner text,
  p_version integer, p_quantity integer, p_changes jsonb
) returns text
language plpgsql
set search_path = public, pg_temp
as $$
declare
  original public.cards%rowtype;
  edited public.cards%rowtype;
  saved public.cards%rowtype;
  remaining integer;
begin
  if p_source_owner not in ('David', 'Ezra', 'Elijah')
     or p_destination_owner not in ('David', 'Ezra', 'Elijah')
     or p_source_owner = p_destination_owner
     or p_quantity is null or p_quantity < 1
     or p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'Invalid transfer details';
  end if;

  select * into original from public.cards
    where id = p_id and owner = p_source_owner and version = p_version
    for update;
  if not found then
    return 'conflict';
  end if;

  edited := jsonb_populate_record(original, p_changes);
  if edited.quantity is null or p_quantity > edited.quantity then
    raise exception 'Transfer quantity exceeds available quantity';
  end if;
  remaining := edited.quantity - p_quantity;

  update public.cards set
    owner = case when remaining = 0 then p_destination_owner else p_source_owner end,
    sport = edited.sport, player = edited.player, year = edited.year,
    set_name = edited.set_name, card_number = edited.card_number, parallel = edited.parallel,
    serial_number = edited.serial_number, serial_total = edited.serial_total,
    relic = edited.relic, autograph = edited.autograph, rookie = edited.rookie,
    grade = edited.grade, notes = edited.notes, pinned = edited.pinned,
    photo = edited.photo, back_photo = edited.back_photo,
    manual_value_cents = edited.manual_value_cents,
    price_history = edited.price_history, sold_history = edited.sold_history,
    quantity = case when remaining = 0 then p_quantity else remaining end
  where id = p_id returning * into saved;

  if remaining > 0 then
    insert into public.cards (
      owner, sport, player, year, set_name, card_number, parallel,
      serial_number, serial_total, relic, autograph, rookie, grade, notes, pinned,
      photo, back_photo, manual_value_cents, price_history, sold_history, quantity
    ) values (
      p_destination_owner, saved.sport, saved.player, saved.year, saved.set_name,
      saved.card_number, saved.parallel, saved.serial_number, saved.serial_total,
      saved.relic, saved.autograph, saved.rookie, saved.grade, saved.notes, saved.pinned,
      saved.photo, saved.back_photo, saved.manual_value_cents, saved.price_history,
      saved.sold_history, p_quantity
    );
  end if;
  return 'transferred';
end;
$$;

revoke all on function public.transfer_card(uuid, text, text, integer, integer, jsonb) from public;
grant execute on function public.transfer_card(uuid, text, text, integer, integer, jsonb) to service_role;

commit;
