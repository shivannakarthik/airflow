-- The document being read. One row, id 'main', replaced on every upload.
create table if not exists documents (
  id text primary key,
  markdown text not null,
  saved_at timestamptz not null,
  uploaded_at timestamptz not null default now(),
  uploaded_by text not null default ''
);

-- Comments on the document. The public id is 'fb-' || number; numbers are never reused.
create table if not exists comments (
  number bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'open',
  kind text not null,
  section_number text,
  section_heading text,
  section_anchor text,
  quote text,
  context_before text,
  context_after text,
  comment text not null,
  document_saved_at timestamptz,
  response text,
  author_sub text not null,
  author_name text not null default ''
);

create index if not exists comments_author_idx on comments (author_sub);
