create table codelens_private.accounts (
  owner_id text primary key,
  created_at bigint not null,
  last_seen_at bigint not null
);

insert into codelens_private.accounts (owner_id, created_at, last_seen_at)
select owner_id, min(created_at), max(updated_at)
from codelens_private.repositories
group by owner_id;

create table codelens_private.conversations (
  repository_id text not null references codelens_private.repositories(id) on delete cascade,
  owner_id text not null,
  messages text not null,
  updated_at bigint not null,
  primary key (repository_id, owner_id)
);

alter table codelens_private.accounts enable row level security;
alter table codelens_private.accounts force row level security;
alter table codelens_private.conversations enable row level security;
alter table codelens_private.conversations force row level security;

create policy own_accounts on codelens_private.accounts for all to codelens_app
  using (owner_id = nullif(current_setting('codelens.owner_id', true), ''))
  with check (owner_id = nullif(current_setting('codelens.owner_id', true), ''));

create policy own_conversations on codelens_private.conversations for all to codelens_app
  using (owner_id = nullif(current_setting('codelens.owner_id', true), ''))
  with check (owner_id = nullif(current_setting('codelens.owner_id', true), '')
    and exists (
      select 1 from codelens_private.repositories r
      where r.id = repository_id and r.owner_id = conversations.owner_id
    ));

revoke all on codelens_private.accounts, codelens_private.conversations
  from public, anon, authenticated, service_role;
grant select, insert, update on codelens_private.accounts to codelens_app;
grant select, insert, update, delete on codelens_private.conversations to codelens_app;
