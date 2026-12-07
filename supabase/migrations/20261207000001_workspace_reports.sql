alter table codelens_private.repositories
  add column report_metadata text,
  add column source_index text;

create table codelens_private.analysis_requests (
  owner_id text not null,
  request_id text not null,
  repository_id text not null references codelens_private.repositories(id) on delete cascade,
  primary key (owner_id, request_id)
);

create table codelens_private.vector_cleanup (
  owner_id text not null,
  namespace text not null,
  primary key (owner_id, namespace)
);

alter table codelens_private.analysis_requests enable row level security;
alter table codelens_private.analysis_requests force row level security;
alter table codelens_private.vector_cleanup enable row level security;
alter table codelens_private.vector_cleanup force row level security;

create policy own_analysis_requests on codelens_private.analysis_requests for all to codelens_app
  using (owner_id = nullif(current_setting('codelens.owner_id', true), ''))
  with check (owner_id = nullif(current_setting('codelens.owner_id', true), '')
    and exists (
      select 1 from codelens_private.repositories r
      where r.id = repository_id and r.owner_id = analysis_requests.owner_id
    ));

create policy own_vector_cleanup on codelens_private.vector_cleanup for all to codelens_app
  using (owner_id = nullif(current_setting('codelens.owner_id', true), ''))
  with check (owner_id = nullif(current_setting('codelens.owner_id', true), ''));

revoke all on codelens_private.analysis_requests, codelens_private.vector_cleanup
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on codelens_private.analysis_requests to codelens_app;
grant select, insert, delete on codelens_private.vector_cleanup to codelens_app;
