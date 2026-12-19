-- The retail request, one step per screen. Off until a Super Admin turns it on; the full form stays available.
INSERT INTO feature_switches (key, label, enabled, note) VALUES
  ('ARAF_JOURNEY', 'One-step request journey', false, 'Retail requests open one step per screen with the ARAF Team companion. The fields, rules and save path are the same as the full form, which stays available.')
ON CONFLICT DO NOTHING;
