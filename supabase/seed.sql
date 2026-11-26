-- Fictional local demo data only. No real hotel, guest or staff information.
-- Demo password for every seeded user (local development only): Demo-Posada-2026

-- Properties ------------------------------------------------------------------
insert into public.properties (id, slug, name, timezone, default_currency, is_fixture) values
  ('10000000-0000-4000-8000-000000000001', 'demo-volcan', 'Hotel Demo Volcán',
   'America/Costa_Rica', 'USD', true),
  ('10000000-0000-4000-8000-000000000002', 'demo-lago', 'Posada Demo del Lago',
   'America/Costa_Rica', 'CRC', true);

-- Fictional demo currencies only. Real property currency enablement requires an
-- explicit owner configuration and is not inferred from default_currency.
insert into public.finance_currencies (property_id, currency, minor_unit_scale) values
  ('10000000-0000-4000-8000-000000000001', 'USD', 2),
  ('10000000-0000-4000-8000-000000000001', 'CRC', 2),
  ('10000000-0000-4000-8000-000000000002', 'CRC', 2)
on conflict (property_id, currency) do nothing;

-- Room types and rooms -----------------------------------------------------------
insert into public.room_types (id, property_id, code, name, max_occupancy, sort_order) values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
   'STD', 'Habitación Estándar', 2, 1),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
   'FAM', 'Cabina Familiar', 4, 2),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001',
   'SUI', 'Suite Vista al Volcán', 2, 3),
  ('20000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000002',
   'STD', 'Habitación Lago', 2, 1);

insert into public.rooms (id, property_id, room_type_id, code, name, sort_order) values
  ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001', '101', 'Estándar 101', 1),
  ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001', '102', 'Estándar 102', 2),
  ('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001', '103', 'Estándar 103', 3),
  ('30000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000002', 'C1', 'Cabina 1', 4),
  ('30000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000002', 'C2', 'Cabina 2', 5),
  ('30000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000003', 'S1', 'Suite Volcán', 6),
  ('30000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000002',
   '20000000-0000-4000-8000-000000000011', 'L1', 'Lago 1', 1);

-- Staff users (Supabase Auth). Public signup is disabled; staff are provisioned.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token
)
select
  '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email,
  extensions.crypt('Demo-Posada-2026', extensions.gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
  '', '', '', '', '', '', '', ''
from (values
  ('40000000-0000-4000-8000-000000000001'::uuid, 'propietaria@demo-volcan.test'),
  ('40000000-0000-4000-8000-000000000002'::uuid, 'recepcion@demo-volcan.test'),
  ('40000000-0000-4000-8000-000000000003'::uuid, 'recepcion@demo-lago.test')
) as u (id, email);

insert into auth.identities (
  id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
)
select gen_random_uuid(), u.id, u.id::text, 'email',
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  now(), now(), now()
from auth.users u
where u.id in (
  '40000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002',
  '40000000-0000-4000-8000-000000000003'
);

insert into public.memberships (property_id, user_id, role, display_name) values
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
   'owner', 'Ana Propietaria (demo)'),
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002',
   'reception', 'Luis Recepción (demo)'),
  ('10000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003',
   'reception', 'Marta Recepción Lago (demo)');


-- P18 assistant: FICTIONAL hotel facts for the demo property and the deterministic
-- demonstration provider (no model, no API key, no spend). Keep in sync with
-- evals/assistant/hotel-facts.json (checked by tests/unit/assistant-facts.test.ts).
-- Posada Demo del Lago has no assistant settings: it shows the unavailable state.
insert into public.assistant_settings (property_id, hotel_facts, fixture_provider) values
  ('10000000-0000-4000-8000-000000000001', $facts$[
  {
    "key": "checkin",
    "topic": "checkin",
    "label": "Hora de entrada",
    "es": "La entrada (check-in) es a partir de las 15:00. Si llegan antes, guardamos el equipaje sin costo y la habitación se entrega en cuanto esté lista.",
    "en": "Check-in is from 15:00 (3 p.m.). If you arrive earlier we store your luggage free of charge and hand over the room as soon as it is ready."
  },
  {
    "key": "checkout",
    "topic": "checkout",
    "label": "Hora de salida",
    "es": "La salida (check-out) es hasta las 11:00. La salida tardía depende de la ocupación y se confirma en recepción el mismo día.",
    "en": "Check-out is until 11:00 (11 a.m.). Late check-out depends on occupancy and is confirmed at reception on the same day."
  },
  {
    "key": "parking",
    "topic": "parking",
    "label": "Parqueo",
    "es": "Tenemos parqueo gratuito dentro de la propiedad, sin necesidad de reservarlo.",
    "en": "We have free on-site parking; no reservation is needed."
  },
  {
    "key": "pets",
    "topic": "pets",
    "label": "Mascotas",
    "es": "No se admiten mascotas, con excepción de perros de asistencia.",
    "en": "Pets are not allowed, except assistance dogs."
  },
  {
    "key": "breakfast",
    "topic": "breakfast",
    "label": "Desayuno",
    "es": "El desayuno típico está incluido y se sirve de 6:30 a 9:30.",
    "en": "A traditional breakfast is included and served from 6:30 to 9:30."
  },
  {
    "key": "wifi",
    "topic": "wifi",
    "label": "Wi-Fi",
    "es": "El Wi-Fi es gratuito en las habitaciones y áreas comunes.",
    "en": "Wi-Fi is free in rooms and common areas."
  },
  {
    "key": "tours",
    "topic": "tours",
    "label": "Tours",
    "es": "Recepción puede coordinar tours al Parque del Mirador, puentes colgantes y aguas termales con operadores locales. El precio y el horario los confirma el operador antes de reservar.",
    "en": "Reception can arrange tours to Mirador Park, the hanging bridges and hot springs with local operators. The operator confirms price and schedule before booking."
  },
  {
    "key": "transport",
    "topic": "transport",
    "label": "Transporte",
    "es": "Podemos coordinar transporte privado desde los aeropuertos Sierra Clara y Valle Azul con un proveedor externo; la tarifa se confirma con el proveedor según la fecha y el número de personas.",
    "en": "We can arrange private transport from Sierra Clara and Valle Azul airports with an outside provider; the fare is confirmed with the provider for your date and group size."
  },
  {
    "key": "cancellation",
    "topic": "cancellation",
    "label": "Política de cancelación",
    "es": "Las reservas directas se pueden cancelar sin cargo hasta 72 horas antes de la llegada; después se cobra la primera noche. Las reservas de Booking.com o Expedia siguen la política de esa plataforma.",
    "en": "Direct bookings can be cancelled free of charge up to 72 hours before arrival; after that the first night is charged. Booking.com or Expedia bookings follow that platform's policy."
  },
  {
    "key": "payment",
    "topic": "payment",
    "label": "Formas de pago",
    "es": "Aceptamos tarjeta de crédito o débito y efectivo en recepción.",
    "en": "We accept credit or debit cards and cash at reception."
  },
  {
    "key": "location",
    "topic": "location",
    "label": "Ubicación",
    "es": "El hotel está a 6 km del centro de Volcán, camino al mirador; enviamos la ubicación exacta por mensaje al confirmar la reserva.",
    "en": "The hotel is 6 km from downtown Volcán, on the road to the lookout; we send the exact location by message when the booking is confirmed."
  },
  {
    "key": "children",
    "topic": "children",
    "label": "Niños",
    "es": "Los niños son bienvenidos. Hay cunas disponibles bajo solicitud, sujetas a disponibilidad.",
    "en": "Children are welcome. Cribs are available on request, subject to availability."
  },
  {
    "key": "complaints",
    "topic": "complaints",
    "label": "Quejas y atención",
    "es": "Recepción atiende las 24 horas; la gerencia da seguimiento personal a cada queja.",
    "en": "Reception is open 24 hours; management personally follows up on every complaint."
  }
]$facts$::jsonb, true);

-- P09 experiences: FICTIONAL suppliers and catalog. Names, phones and prices are invented
-- examples; no real operator is contacted. Prices are integer minor units.
insert into public.experience_suppliers (id, property_id, name, phone, email, notes) values
  ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
   'Aventuras Volcán Demo', '+506 0000-0001', 'reservas@aventuras-demo.test',
   'Proveedor ficticio de tours.'),
  ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
   'Transportes Volcán Demo', '+506 0000-0002', 'traslados@transportes-demo.test',
   'Proveedor ficticio de traslados.'),
  ('50000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000002',
   'Lago Tours Demo', '+506 0000-0011', null, 'Proveedor ficticio del lago.');

insert into public.experience_items (id, property_id, supplier_id, kind, name, description,
  price_minor, currency, pricing_unit, supplier_cost_minor, capacity, duration_minutes,
  default_pickup, pickup_notes, charge_policy) values
  ('51000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
   '50000000-0000-4000-8000-000000000001', 'tour', 'Caminata al mirador',
   'Caminata guiada por senderos de lava (ejemplo ficticio).', 6500, 'USD', 'per_person', 5000, 12, 240,
   'Recepción del hotel', 'Llevar zapatos cerrados y repelente.', 'on_confirmation'),
  ('51000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
   '50000000-0000-4000-8000-000000000001', 'tour', 'Aguas termales',
   'Entrada y traslado a aguas termales (ejemplo ficticio).', 4500, 'USD', 'per_person', 3500, 20, 180,
   'Recepción del hotel', null, 'on_confirmation'),
  ('51000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001',
   '50000000-0000-4000-8000-000000000001', 'tour', 'Catarata del Mirador',
   'Visita a la catarata con guía (ejemplo ficticio).', 3500, 'USD', 'per_person', null, 15, 150,
   'Recepción del hotel', null, 'manual'),
  ('51000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001',
   '50000000-0000-4000-8000-000000000002', 'transport', 'Traslado aeropuerto Sierra Clara',
   'Transporte privado desde/hacia el aeropuerto Sierra Clara (ejemplo ficticio).', 18000, 'USD',
   'per_booking', 14000, 6, 180, 'Aeropuerto Sierra Clara, salida de llegadas', 'Indicar número de vuelo.',
   'on_confirmation'),
  ('51000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000001',
   '50000000-0000-4000-8000-000000000002', 'transport', 'Traslado aeropuerto Valle Azul',
   'Transporte privado desde/hacia el aeropuerto Valle Azul (ejemplo ficticio).', 16000, 'USD',
   'per_booking', 12500, 6, 150, 'Aeropuerto Valle Azul, salida de llegadas', 'Indicar número de vuelo.',
   'on_confirmation'),
  ('51000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000002',
   '50000000-0000-4000-8000-000000000011', 'tour', 'Paseo en kayak (lago)',
   'Paseo ficticio en kayak.', 2500000, 'CRC', 'per_person', null, 8, 120, 'Muelle', null,
   'on_confirmation');

-- P11 e-mail: FICTIONAL sender account for the demo property (reserved .test domain). It only
-- enables sending when the server environment also configures the transport (local mode uses
-- the local mail catcher; see .env.example). Posada Demo del Lago has no e-mail account.
insert into public.channel_accounts (property_id, channel, provider, account_ref, address) values
  ('10000000-0000-4000-8000-000000000001', 'email', 'email', 'demo-volcan-correo',
   'reservas@demo-volcan.test');

-- P14/P15 OTA: FICTIONAL channel accounts for the demo property. They are not provider
-- credentials and grant nothing: without POSADA_BOOKING_*/POSADA_EXPEDIA_* runtime
-- configuration every outbound job parks as provider_unconfigured (needs-access).
insert into public.channel_accounts (property_id, channel, provider, account_ref) values
  ('10000000-0000-4000-8000-000000000001', 'booking', 'booking', 'demo-volcan-booking'),
  ('10000000-0000-4000-8000-000000000001', 'expedia', 'expedia', 'demo-volcan-expedia');
insert into public.ota_channel_settings (property_id, provider, access_state) values
  ('10000000-0000-4000-8000-000000000001', 'booking', 'application_prepared'),
  ('10000000-0000-4000-8000-000000000001', 'expedia', 'application_prepared');
