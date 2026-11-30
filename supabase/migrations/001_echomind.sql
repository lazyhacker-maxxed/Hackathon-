-- EchoMind Supabase schema
-- Run this file in Supabase SQL Editor before deploying the app.
create extension if not exists pgcrypto;

create table if not exists public.meetings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  source_type text not null default 'upload' check (source_type in ('upload','live','demo')),
  status text not null default 'processing' check (status in ('recording','processing','ready','error')),
  created_at timestamptz not null default now(),
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  participants jsonb not null default '[]'::jsonb,
  summary text not null default '',
  audio_path text,
  audio_mime_type text,
  consent_accepted_at timestamptz not null,
  is_demo boolean not null default false,
  error_message text,
  language_preference text not null default 'auto' check (language_preference in ('auto','en','hi')),
  detected_language text,
  delete_audio_after_processing boolean not null default false,
  unique (id, user_id)
);

create table if not exists public.transcripts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  meeting_id uuid not null unique references public.meetings(id) on delete cascade,
  language text not null default 'unknown',
  source_text text not null,
  translation_en text,
  translation_hi text,
  created_at timestamptz not null default now(),
  unique (meeting_id, user_id)
);

create table if not exists public.transcript_segments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  meeting_id uuid not null references public.meetings(id) on delete cascade,
  speaker text not null default 'Speaker 1',
  timestamp text not null default '00:00',
  seconds integer not null default 0 check (seconds >= 0),
  text text not null,
  seq integer not null default 0,
  embedding jsonb,
  created_at timestamptz not null default now(),
  unique (meeting_id, seq)
);

create index if not exists transcript_segments_user_meeting_seq
  on public.transcript_segments(user_id, meeting_id, seq);

create table if not exists public.decisions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  meeting_id uuid not null references public.meetings(id) on delete cascade,
  text text not null,
  timestamp text not null default '00:00',
  seconds integer not null default 0,
  confidence text not null default 'confirmed' check (confidence in ('confirmed','uncertain')),
  source_quote text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.action_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  meeting_id uuid not null references public.meetings(id) on delete cascade,
  title text not null,
  owner text not null default 'Unassigned',
  deadline text,
  deadline_status text not null default 'none' check (deadline_status in ('explicit','uncertain','none')),
  priority text not null default 'Medium' check (priority in ('Low','Medium','High','Urgent')),
  status text not null default 'Pending' check (status in ('Pending','In Progress','Completed')),
  timestamp text not null default '00:00',
  seconds integer not null default 0,
  source_quote text not null default '',
  uncertainty_note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists action_items_user_status
  on public.action_items(user_id, status);

create table if not exists public.unresolved_questions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  meeting_id uuid not null references public.meetings(id) on delete cascade,
  question text not null,
  asked_by text not null default 'Unknown',
  timestamp text not null default '00:00',
  seconds integer not null default 0,
  context text not null default '',
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists unresolved_questions_user_open
  on public.unresolved_questions(user_id, resolved);

-- Composite foreign keys prevent a user from attaching a child row to another user's meeting.
do $
begin
  if not exists (select 1 from pg_constraint where conname = 'transcripts_owner_meeting_fk') then
    alter table public.transcripts add constraint transcripts_owner_meeting_fk
      foreign key (meeting_id, user_id) references public.meetings(id, user_id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'segments_owner_meeting_fk') then
    alter table public.transcript_segments add constraint segments_owner_meeting_fk
      foreign key (meeting_id, user_id) references public.meetings(id, user_id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'decisions_owner_meeting_fk') then
    alter table public.decisions add constraint decisions_owner_meeting_fk
      foreign key (meeting_id, user_id) references public.meetings(id, user_id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_owner_meeting_fk') then
    alter table public.action_items add constraint tasks_owner_meeting_fk
      foreign key (meeting_id, user_id) references public.meetings(id, user_id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'questions_owner_meeting_fk') then
    alter table public.unresolved_questions add constraint questions_owner_meeting_fk
      foreign key (meeting_id, user_id) references public.meetings(id, user_id) on delete cascade;
  end if;
end $;

-- Enable RLS for every user-owned table.
alter table public.meetings enable row level security;
alter table public.transcripts enable row level security;
alter table public.transcript_segments enable row level security;
alter table public.decisions enable row level security;
alter table public.action_items enable row level security;
alter table public.unresolved_questions enable row level security;

do $$
declare t text;
begin
  foreach t in array array['meetings','transcripts','transcript_segments','decisions','action_items','unresolved_questions']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
    execute format(
      'create policy %I on public.%I for all using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      t || '_owner_all', t
    );
  end loop;
end $$;

-- Private bucket. Object path must begin with the authenticated user's UUID.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('meeting-audio','meeting-audio',false,26214400,
  array['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/webm','audio/mp4','audio/ogg','audio/aac','audio/flac','video/webm'])
on conflict (id) do update set public = false, file_size_limit = 26214400;

drop policy if exists "meeting audio owner read" on storage.objects;
create policy "meeting audio owner read" on storage.objects for select
  using (bucket_id = 'meeting-audio' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "meeting audio owner upload" on storage.objects;
create policy "meeting audio owner upload" on storage.objects for insert
  with check (bucket_id = 'meeting-audio' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "meeting audio owner delete" on storage.objects;
create policy "meeting audio owner delete" on storage.objects for delete
  using (bucket_id = 'meeting-audio' and (storage.foldername(name))[1] = auth.uid()::text);

-- The Express server uses the service-role key only after validating the Supabase
-- access token and explicitly filtering every record by the authenticated user_id.
