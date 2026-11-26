-- Separate inbox visibility from the existing explicit-send capability.
insert into public.role_permissions (role, permission) values
  ('owner', 'messages.view'),
  ('reception', 'messages.view')
on conflict (role, permission) do nothing;
