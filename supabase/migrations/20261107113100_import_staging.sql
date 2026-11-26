-- Private durable XLSX staging, accessed only through the staff JWT RPC below.
create table private.import_uploads (
  token uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  uploaded_by uuid not null references auth.users(id),
  file_name text not null check (length(file_name) between 1 and 255),
  bytes bytea not null check (octet_length(bytes) between 1 and 1048576),
  sha256 text not null,
  uploaded_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '2 hours'
);
alter table private.import_uploads enable row level security;
revoke all on private.import_uploads from public, anon, authenticated, posada_runtime;
create index import_uploads_expiry on private.import_uploads(expires_at);

create function public.import_upload(p_property_id uuid, p_action text, p_token uuid default null,
  p_name text default null, p_hex text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v private.import_uploads; v_bytes bytea;
begin
  if auth.uid() is null or not private.has_permission(p_property_id, 'migration.execute') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  -- Incremental cleanup is scoped to this uploader/property; global cleanup is a
  -- separately provisioned maintenance function. A read never purges another user.
  delete from private.import_uploads where property_id = p_property_id
    and uploaded_by = auth.uid() and expires_at <= now();
  if p_action = 'stage' then
    if p_hex is null or length(p_hex) not between 2 and 2097152 or
       p_hex !~ '^[0-9a-f]+$' or length(p_hex) % 2 <> 0 or
       p_name is null or length(p_name) not between 1 and 255 then
      raise exception using errcode = 'PT422', message = 'upload_invalid';
    end if;
    v_bytes := decode(p_hex, 'hex');
    insert into private.import_uploads(property_id, uploaded_by, file_name, bytes, sha256)
      values (p_property_id, auth.uid(), p_name, v_bytes, encode(sha256(v_bytes), 'hex')) returning * into v;
    return jsonb_build_object('token', v.token);
  elsif p_action = 'read' then
    select * into v from private.import_uploads where token = p_token and property_id = p_property_id
      and uploaded_by = auth.uid() and expires_at > now();
    if not found then return null; end if;
    return jsonb_build_object('token', v.token, 'fileName', v.file_name, 'sha256', v.sha256,
      'uploadedBy', v.uploaded_by, 'uploadedAt', v.uploaded_at, 'hex', encode(v.bytes, 'hex'));
  elsif p_action = 'discard' then
    delete from private.import_uploads where token = p_token and property_id = p_property_id
      and uploaded_by = auth.uid();
    return null;
  else
    raise exception using errcode = 'PT422', message = 'upload_action_invalid';
  end if;
end $$;
revoke all on function public.import_upload(uuid, text, uuid, text, text) from public, anon;
grant execute on function public.import_upload(uuid, text, uuid, text, text) to authenticated;
-- Bounded maintenance; schedule hourly from a trusted process. No health read calls it.
create function private.import_upload_cleanup() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare v_count integer;
begin
  delete from private.import_uploads where token in
    (select token from private.import_uploads where expires_at <= now() order by expires_at limit 1000);
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function private.import_upload_cleanup() from public, anon, authenticated;
grant execute on function private.import_upload_cleanup() to posada_runtime;
