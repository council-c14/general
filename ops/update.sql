UPDATE forms SET data = json_set(data, '$.questions[15].maxMB', 5), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 'xydXZ' AND json_extract(data, '$.questions[15].id') = 'f2hq3as5';
