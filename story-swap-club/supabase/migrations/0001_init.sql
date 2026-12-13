-- Story Swap Club: figures a play place lends out, and the rentals against them.
--
-- Who can do what:
--   guests (no account)  read the shelf and reserve through shelf() / checkout()
--   staff  (admin)       everything except settings and roles
--   staff  (superuser)   everything
-- Guests never touch rentals or payments directly; those hold names and phones.

create schema if not exists private;

-- --- Tables ---------------------------------------------------------------

create table public.settings (
  id               boolean primary key default true check (id),  -- one row only
  rental_days      int           not null default 3   check (rental_days between 1 and 30),
  due_hour         int           not null default 18  check (due_hour between 0 and 23),
  late_fee_per_day numeric(8,2)  not null default 1   check (late_fee_per_day >= 0),
  default_price    numeric(8,2)  not null default 3   check (default_price >= 0),
  hold_minutes     int           not null default 120 check (hold_minutes > 0),
  timezone         text          not null default 'America/Chicago'
);
insert into public.settings default values;

create table public.locations (
  id   uuid primary key default gen_random_uuid(),
  name text not null,
  note text not null default ''
);

create table public.figures (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  photo_url   text,
  price       numeric(8,2) not null check (price >= 0),
  location_id uuid not null references public.locations (id),
  retired     boolean not null default false,
  created_at  timestamptz not null default now()
);
create index on public.figures (location_id);

create sequence public.rental_code_seq start 1001;

-- A rental starts as a hold (reserved online, not yet handed over). Staff
-- hand it over at the desk; a hold nobody collects expires and frees the figure.
create table public.rentals (
  id           uuid primary key default gen_random_uuid(),
  code         text not null unique default 'R-' || nextval('public.rental_code_seq'),
  figure_id    uuid not null references public.figures (id),
  guest_name   text not null,
  guest_phone  text not null,
  reserved_at  timestamptz not null default now(),
  picked_up_at timestamptz,
  due_at       timestamptz not null,
  returned_at  timestamptz,
  cancelled_at timestamptz
);
-- A figure can be with one guest at a time.
create unique index rentals_one_open_per_figure
  on public.rentals (figure_id) where returned_at is null and cancelled_at is null;

create type public.payment_status as enum ('due_at_desk', 'paid', 'late_fee_due', 'refunded', 'void');

create table public.payments (
  id          uuid primary key default gen_random_uuid(),
  rental_id   uuid not null references public.rentals (id),
  description text not null,
  amount      numeric(8,2) not null check (amount >= 0),
  status      public.payment_status not null,
  created_at  timestamptz not null default now()
);
create index on public.payments (rental_id);

create type public.staff_role as enum ('admin', 'superuser');

-- Staff are listed by email, so someone can be added before they first sign in.
create table public.staff (
  email text primary key check (email = lower(email)),
  name  text not null,
  role  public.staff_role not null default 'admin'
);

-- --- Who is asking ----------------------------------------------------------

create function private.my_role() returns public.staff_role
language sql stable security definer set search_path = '' as $$
  select role from public.staff where email = lower(auth.jwt() ->> 'email')
$$;

create function private.is_staff() returns boolean
language sql stable set search_path = '' as $$ select private.my_role() is not null $$;

create function private.is_superuser() returns boolean
language sql stable set search_path = '' as $$ select private.my_role() = 'superuser' $$;

grant usage on schema private to authenticated, anon;

-- --- Row level security -----------------------------------------------------

alter table public.settings  enable row level security;
alter table public.locations enable row level security;
alter table public.figures   enable row level security;
alter table public.rentals   enable row level security;
alter table public.payments  enable row level security;
alter table public.staff     enable row level security;

create policy "anyone reads settings"    on public.settings  for select using (true);
create policy "superusers edit settings" on public.settings  for update to authenticated
  using ((select private.is_superuser())) with check ((select private.is_superuser()));

create policy "anyone reads locations"   on public.locations for select using (true);
create policy "staff manage locations"   on public.locations for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

create policy "anyone reads figures"     on public.figures   for select using (true);
create policy "staff manage figures"     on public.figures   for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

create policy "staff manage rentals"     on public.rentals   for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

create policy "staff manage payments"    on public.payments  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

create policy "staff read the team"      on public.staff     for select to authenticated
  using ((select private.is_staff()));
-- Admins may add or remove admins; only superusers touch superuser rows or roles.
create policy "staff add admins"         on public.staff     for insert to authenticated
  with check ((select private.is_superuser()) or ((select private.is_staff()) and role = 'admin'));
create policy "staff remove admins"      on public.staff     for delete to authenticated
  using ((select private.is_superuser()) or ((select private.is_staff()) and role = 'admin'));
create policy "superusers change roles"  on public.staff     for update to authenticated
  using ((select private.is_superuser())) with check ((select private.is_superuser()));

-- --- The guest's two doors --------------------------------------------------

-- Uncollected holds past the hold window stop counting.
create function private.release_expired_holds() returns void
language sql security definer set search_path = '' as $$
  with expired as (
    update public.rentals r set cancelled_at = now()
    from public.settings s
    where r.picked_up_at is null and r.returned_at is null and r.cancelled_at is null
      and r.reserved_at < now() - make_interval(mins => s.hold_minutes)
    returning r.id
  )
  update public.payments p set status = 'void'
  from expired where p.rental_id = expired.id and p.status = 'due_at_desk'
$$;

-- The shelf as a guest sees it: every figure, and when an out one is due back.
-- No names, no phones.
create function public.shelf()
returns table (id uuid, name text, photo_url text, price numeric, location_id uuid, back_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select f.id, f.name, f.photo_url, f.price, f.location_id, r.due_at
  from public.figures f
  cross join public.settings s
  left join public.rentals r
    on r.figure_id = f.id and r.returned_at is null and r.cancelled_at is null
   and (r.picked_up_at is not null or r.reserved_at >= now() - make_interval(mins => s.hold_minutes))
  where not f.retired
  order by f.created_at
$$;

-- Reserve figures to pay for and collect at the desk. All or nothing.
create function public.checkout(figure_ids uuid[], guest_name text, guest_phone text)
returns table (code text, figure_id uuid, due_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  s   public.settings;
  due timestamptz;
begin
  guest_name  := btrim(guest_name);
  guest_phone := btrim(guest_phone);
  if guest_name = '' or length(guest_name) > 80 then raise exception 'Please enter your name.'; end if;
  if length(regexp_replace(guest_phone, '\D', '', 'g')) not between 10 and 15 then
    raise exception 'Please enter a mobile number.';
  end if;
  if coalesce(cardinality(figure_ids), 0) not between 1 and 4 then
    raise exception 'Pick between one and four figures.';
  end if;

  perform private.release_expired_holds();
  select * into s from public.settings;

  -- Due at the closing hour, rental_days from today, in the play place's timezone.
  due := (date_trunc('day', now() at time zone s.timezone)
          + make_interval(days => s.rental_days, hours => s.due_hour)) at time zone s.timezone;

  return query
  with new_rentals as (
    insert into public.rentals (figure_id, guest_name, guest_phone, due_at)
    select f.id, checkout.guest_name, checkout.guest_phone, due
    from public.figures f
    where f.id = any (figure_ids) and not f.retired
    returning rentals.id, rentals.code, rentals.figure_id, rentals.due_at
  ), new_payments as (
    insert into public.payments (rental_id, description, amount, status)
    select n.id, 'Rental: ' || f.name, f.price, 'due_at_desk'
    from new_rentals n join public.figures f on f.id = n.figure_id
  )
  select n.code, n.figure_id, n.due_at from new_rentals n;

  if not found then raise exception 'That figure is not on the shelf.'; end if;
exception
  when unique_violation then raise exception 'Someone just took that one. Pick another story.';
end;
$$;

revoke execute on function public.shelf(), public.checkout(uuid[], text, text) from public;
grant  execute on function public.shelf(), public.checkout(uuid[], text, text) to anon, authenticated;
revoke execute on function private.release_expired_holds() from public, anon, authenticated;
