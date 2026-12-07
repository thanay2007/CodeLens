alter table codelens_private.repositories add column if not exists url_hash text;

drop index if exists codelens_private.repositories_owner_url_hash_unique;
create index if not exists repositories_owner_url_hash
  on codelens_private.repositories (owner_id, url_hash);
