begin;

do $$
begin
  if not exists (
    select 1 from public.cards where id = '22222222-2222-4222-8222-222222222222'
      and player = 'Existing card' and version = 2 and rookie and notes = 'ROOKIE season'
      and serial_number = '' and serial_total = '' and relic = '' and not autograph
  ) then
    raise exception 'Existing card was not preserved and marked rookie by the migrations';
  end if;
  if not has_schema_privilege('service_role', 'public', 'USAGE')
     or not has_table_privilege('service_role', 'public.cards', 'SELECT')
     or not has_table_privilege('service_role', 'public.cards', 'INSERT')
     or not has_table_privilege('service_role', 'public.cards', 'UPDATE')
     or not has_table_privilege('service_role', 'public.cards', 'DELETE')
     or not has_table_privilege('service_role', 'public.portfolio_events', 'SELECT')
     or not has_table_privilege('service_role', 'public.portfolio_events', 'INSERT')
     or not has_sequence_privilege('service_role', 'public.portfolio_events_id_seq', 'USAGE')
     or not has_sequence_privilege('service_role', 'public.portfolio_events_id_seq', 'SELECT') then
    raise exception 'Backend service role is missing required privileges';
  end if;
end;
$$;

set local role service_role;

insert into public.cards (id, owner, sport, player, manual_value_cents, photo, back_photo, serial_number, serial_total, relic, autograph, rookie)
values ('11111111-1111-4111-8111-111111111111', 'David', 'Basketball', 'Player', 1025,
        'data:image/jpeg;base64,cGhvdG8=', 'data:image/jpeg;base64,YmFjaw==', '04', '25', 'Jersey', true, true);

update public.cards set manual_value_cents = 810 where id = '11111111-1111-4111-8111-111111111111';
update public.cards set owner = 'Elijah' where id = '11111111-1111-4111-8111-111111111111';

do $$
begin
  if not (select has_photo and has_back_photo and version = 3 from public.cards
          where id = '11111111-1111-4111-8111-111111111111') then
    raise exception 'Photo flags or version are incorrect';
  end if;
  if not (select serial_number = '04' and serial_total = '25' and relic = 'Jersey' and autograph and rookie
          from public.cards where id = '11111111-1111-4111-8111-111111111111') then
    raise exception 'Card details did not survive edits and transfer';
  end if;
  begin
    update public.cards set serial_total = '' where id = '11111111-1111-4111-8111-111111111111';
    raise exception 'Incomplete numbered pair was accepted';
  exception when check_violation then
    null;
  end;
  if (select count(*) from public.portfolio_events where owner = 'David') <> 3
     or (select sum(delta_cents) from public.portfolio_events where owner = 'David') <> 0
     or (select sum(delta_cents) from public.portfolio_events where owner = 'Elijah') <> 810 then
    raise exception 'Value history is incorrect after edit and transfer';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public'
             and tablename in ('cards', 'portfolio_events'))
     or exists (select 1 from pg_class where oid in ('public.cards'::regclass, 'public.portfolio_events'::regclass)
                and not relrowsecurity) then
    raise exception 'Unexpected public table access';
  end if;
end;
$$;

delete from public.cards where id = '11111111-1111-4111-8111-111111111111';

reset role;

do $$
begin
  if (select count(*) from public.portfolio_events where owner = 'Elijah') <> 2
     or (select sum(delta_cents) from public.portfolio_events where owner = 'Elijah') <> 0 then
    raise exception 'Value history is incorrect after removal';
  end if;
end;
$$;

rollback;
