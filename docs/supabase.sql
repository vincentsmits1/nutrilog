-- Tabellen voor de persoonlijke stand van NutriLog. Bevat geen persoonlijke gegevens.
-- Iedere ingelogde gebruiker ziet alleen zijn eigen rijen. Zet nieuwe aanmeldingen in Supabase uit.
create table public.metingen (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  datum date not null,
  gewicht_kg numeric(5,2) check (gewicht_kg between 40 and 200),
  taille_cm numeric(5,1) check (taille_cm between 15 and 200),
  heup_cm numeric(5,1) check (heup_cm between 15 and 200),
  bovenarm_cm numeric(5,1) check (bovenarm_cm between 15 and 200),
  borst_cm numeric(5,1) check (borst_cm between 15 and 200),
  bovenbeen_cm numeric(5,1) check (bovenbeen_cm between 15 and 200),
  bijgewerkt_op timestamptz not null default now(),
  primary key (user_id, datum)
);

create table public.voeding_dag (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  datum date not null,
  kcal numeric(7,1) not null check (kcal >= 0),
  eiwit_g numeric(6,1) not null check (eiwit_g >= 0),
  koolhydraten_g numeric(6,1) not null check (koolhydraten_g >= 0),
  vet_g numeric(6,1) not null check (vet_g >= 0),
  water_ml integer check (water_ml between 0 and 20000),
  aantal_regels integer not null check (aantal_regels > 0),
  bijgewerkt_op timestamptz not null default now(),
  primary key (user_id, datum)
);

alter table public.metingen enable row level security;
alter table public.voeding_dag enable row level security;

create policy "alleen eigen metingen" on public.metingen
  for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "alleen eigen voeding" on public.voeding_dag
  for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.metingen, public.voeding_dag from anon, authenticated;
grant select, insert, update, delete on public.metingen, public.voeding_dag to authenticated;
