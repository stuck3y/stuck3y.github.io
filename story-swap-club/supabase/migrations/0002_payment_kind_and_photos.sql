-- A payment is either the rental itself or a late fee on it.
create type public.payment_kind as enum ('rental', 'late_fee');
alter table public.payments add column kind public.payment_kind not null default 'rental';

-- Figure photos: anyone can view them by URL, only staff can add or replace them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('figures', 'figures', true, 2097152, array['image/jpeg', 'image/png', 'image/webp']);

create policy "staff upload figure photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'figures' and (select private.is_staff()));
