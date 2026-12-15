-- Profiles for mass planning: fill, scheme-first, and no reshuffles.
-- Existing DEFAULT weights stay, except the original shift penalties, which were cheaper than a hangar change.

UPDATE "OptimizationProfile"
SET "description" = 'Осторожная расстановка. События на согласовании можно сдвинуть до 12 часов, согласованные — до 4 часов. Схема дешевле ангара, перенос дороже. В работе и завершённые не двигаются.',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'DEFAULT'
  AND "description" = 'Стартовые веса для массового планирования.';

UPDATE "OptimizationScoreRule" AS rule
SET "value" = -1500,
    "updatedAt" = CURRENT_TIMESTAMP
FROM "OptimizationProfile" AS profile
WHERE rule."profileId" = profile."id"
  AND profile."code" = 'DEFAULT'
  AND rule."code" = 'existing_event_shift_base'
  AND rule."value" = -300;

UPDATE "OptimizationScoreRule" AS rule
SET "value" = -50,
    "updatedAt" = CURRENT_TIMESTAMP
FROM "OptimizationProfile" AS profile
WHERE rule."profileId" = profile."id"
  AND profile."code" = 'DEFAULT'
  AND rule."code" = 'existing_event_shift_per_hour'
  AND rule."value" = -20;

INSERT INTO "OptimizationProfile" ("id", "code", "name", "description", "isDefault", "isActive", "updatedAt")
SELECT v.id, v.code, v.name, v.description, false, true, CURRENT_TIMESTAMP
FROM (
  VALUES
    (
      '8ed06f3e-0a98-42df-8d07-76005a9ef201',
      'FILL',
      'Максимальная укомплектованность',
      'Ставит как можно больше новых событий. На согласовании чужие события можно поправить с небольшим штрафом, согласованные — с большим, но не дальше недели. Схема дешевле ангара, перенос с сохранением TAT — самый дорогой. В работе и завершённые остаются на месте.'
    ),
    (
      '8ed06f3e-0a98-42df-8d07-76005a9ef203',
      'SCHEME',
      'Сначала схема',
      'В первую очередь меняет схему уже стоящих событий. Смена ангара дорогая, перенос ещё дороже и короткий: до суток на согласовании и до 8 часов у согласованных.'
    ),
    (
      '8ed06f3e-0a98-42df-8d07-76005a9ef202',
      'STABLE',
      'Без перестановок',
      'Уже расставленные события не двигаются. Новые ставятся только в свободные места вокруг них.'
    )
) AS v(id, code, name, description)
WHERE NOT EXISTS (SELECT 1 FROM "OptimizationProfile" p WHERE p.code = v.code);

INSERT INTO "OptimizationScoreRule" ("id", "profileId", "code", "name", "category", "scope", "value", "unit", "isActive", "updatedAt")
SELECT v.id, v."profileId", v.code, v.name, v.category::"OptimizationScoreCategory", v.scope::"OptimizationScoreScope", v.value, v.unit::"OptimizationScoreUnit", true, CURRENT_TIMESTAMP
FROM (
  VALUES
    ('8ed06f3e-0a98-42df-8d07-76005a9ef113', '8ed06f3e-0a98-42df-8d07-76005a9ef001', 'change_layout', 'Смена схемы существующего события', 'PENALTY', 'LAYOUT', -200::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef114', '8ed06f3e-0a98-42df-8d07-76005a9ef001', 'pending_adjustment_multiplier', 'Множитель штрафа для события на согласовании', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef115', '8ed06f3e-0a98-42df-8d07-76005a9ef001', 'approved_adjustment_multiplier', 'Множитель штрафа для согласованного события', 'LIMIT', 'EXISTING_EVENT', 3::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef116', '8ed06f3e-0a98-42df-8d07-76005a9ef001', 'allow_adjust_existing', 'Разрешить корректировку уже расставленных событий', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'BOOLEAN'),

    ('8ed06f3e-0a98-42df-8d07-76005a9ef201', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'placed_new_event', 'Размещено новое событие', 'REWARD', 'NEW_EVENT', 200000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef202', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'unplaced_new_event', 'Новое событие не размещено', 'PENALTY', 'NEW_EVENT', -20000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef203', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'change_layout', 'Смена схемы существующего события', 'PENALTY', 'LAYOUT', -200::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef204', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'change_hangar', 'Смена ангара существующего события', 'PENALTY', 'PLACEMENT', -1500::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef205', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'existing_event_shift_base', 'Факт сдвига существующего события', 'PENALTY', 'EXISTING_EVENT', -5000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef206', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'existing_event_shift_per_hour', 'Сдвиг существующего события за час', 'PENALTY', 'EXISTING_EVENT', -40::double precision, 'POINTS_PER_HOUR'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef207', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'max_existing_event_shift_hours', 'Максимальный сдвиг события на согласовании, часы', 'LIMIT', 'EXISTING_EVENT', 168::double precision, 'HOURS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef208', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'max_confirmed_event_shift_hours', 'Максимальный сдвиг согласованного события, часы', 'LIMIT', 'EXISTING_EVENT', 168::double precision, 'HOURS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef209', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'pending_adjustment_multiplier', 'Множитель штрафа для события на согласовании', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef210', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'approved_adjustment_multiplier', 'Множитель штрафа для согласованного события', 'LIMIT', 'EXISTING_EVENT', 4::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef211', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'allow_adjust_existing', 'Разрешить корректировку уже расставленных событий', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'BOOLEAN'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef212', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'wide_body_placement_priority', 'Приоритет размещения широкофюзеляжного ВС', 'REWARD', 'PRIORITY', 200::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef213', '8ed06f3e-0a98-42df-8d07-76005a9ef201', 'narrow_body_placement_priority', 'Приоритет размещения узкофюзеляжного ВС', 'REWARD', 'PRIORITY', 50::double precision, 'POINTS'),

    ('8ed06f3e-0a98-42df-8d07-76005a9ef301', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'placed_new_event', 'Размещено новое событие', 'REWARD', 'NEW_EVENT', 25000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef302', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'unplaced_new_event', 'Новое событие не размещено', 'PENALTY', 'NEW_EVENT', -20000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef303', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'change_layout', 'Смена схемы существующего события', 'PENALTY', 'LAYOUT', -100::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef304', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'change_hangar', 'Смена ангара существующего события', 'PENALTY', 'PLACEMENT', -8000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef305', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'existing_event_shift_base', 'Факт сдвига существующего события', 'PENALTY', 'EXISTING_EVENT', -9000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef306', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'existing_event_shift_per_hour', 'Сдвиг существующего события за час', 'PENALTY', 'EXISTING_EVENT', -80::double precision, 'POINTS_PER_HOUR'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef307', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'max_existing_event_shift_hours', 'Максимальный сдвиг события на согласовании, часы', 'LIMIT', 'EXISTING_EVENT', 24::double precision, 'HOURS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef308', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'max_confirmed_event_shift_hours', 'Максимальный сдвиг согласованного события, часы', 'LIMIT', 'EXISTING_EVENT', 8::double precision, 'HOURS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef309', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'pending_adjustment_multiplier', 'Множитель штрафа для события на согласовании', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef310', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'approved_adjustment_multiplier', 'Множитель штрафа для согласованного события', 'LIMIT', 'EXISTING_EVENT', 4::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef311', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'allow_adjust_existing', 'Разрешить корректировку уже расставленных событий', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'BOOLEAN'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef312', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'wide_body_placement_priority', 'Приоритет размещения широкофюзеляжного ВС', 'REWARD', 'PRIORITY', 500::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef313', '8ed06f3e-0a98-42df-8d07-76005a9ef203', 'narrow_body_placement_priority', 'Приоритет размещения узкофюзеляжного ВС', 'REWARD', 'PRIORITY', 50::double precision, 'POINTS'),

    ('8ed06f3e-0a98-42df-8d07-76005a9ef401', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'placed_new_event', 'Размещено новое событие', 'REWARD', 'NEW_EVENT', 10000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef402', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'unplaced_new_event', 'Новое событие не размещено', 'PENALTY', 'NEW_EVENT', -20000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef403', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'change_layout', 'Смена схемы существующего события', 'PENALTY', 'LAYOUT', -100000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef404', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'change_hangar', 'Смена ангара существующего события', 'PENALTY', 'PLACEMENT', -100000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef405', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'existing_event_shift_base', 'Факт сдвига существующего события', 'PENALTY', 'EXISTING_EVENT', -100000::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef406', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'existing_event_shift_per_hour', 'Сдвиг существующего события за час', 'PENALTY', 'EXISTING_EVENT', -1000::double precision, 'POINTS_PER_HOUR'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef407', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'max_existing_event_shift_hours', 'Максимальный сдвиг события на согласовании, часы', 'LIMIT', 'EXISTING_EVENT', 0::double precision, 'HOURS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef408', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'max_confirmed_event_shift_hours', 'Максимальный сдвиг согласованного события, часы', 'LIMIT', 'EXISTING_EVENT', 0::double precision, 'HOURS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef409', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'pending_adjustment_multiplier', 'Множитель штрафа для события на согласовании', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef410', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'approved_adjustment_multiplier', 'Множитель штрафа для согласованного события', 'LIMIT', 'EXISTING_EVENT', 1::double precision, 'MULTIPLIER'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef411', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'allow_adjust_existing', 'Разрешить корректировку уже расставленных событий', 'LIMIT', 'EXISTING_EVENT', 0::double precision, 'BOOLEAN'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef412', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'wide_body_placement_priority', 'Приоритет размещения широкофюзеляжного ВС', 'REWARD', 'PRIORITY', 99999::double precision, 'POINTS'),
    ('8ed06f3e-0a98-42df-8d07-76005a9ef413', '8ed06f3e-0a98-42df-8d07-76005a9ef202', 'narrow_body_placement_priority', 'Приоритет размещения узкофюзеляжного ВС', 'REWARD', 'PRIORITY', 50::double precision, 'POINTS')
) AS v(id, "profileId", code, name, category, scope, value, unit)
WHERE EXISTS (SELECT 1 FROM "OptimizationProfile" p WHERE p.id = v."profileId")
  AND NOT EXISTS (
    SELECT 1 FROM "OptimizationScoreRule" r
    WHERE r."profileId" = v."profileId" AND r.code = v.code
  );
