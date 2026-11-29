-- UI6b: seed once, never again. The server seeds the areas/districts/landmarks only while this is false
-- and the nodes table is empty, then sets it. A wiped world (cli wipe-world) keeps it true, so a restart
-- leaves the island blank instead of refilling it.
ALTER TABLE settings ADD COLUMN world_seeded boolean NOT NULL DEFAULT false;
UPDATE settings SET world_seeded = EXISTS (SELECT 1 FROM nodes);
-- UI6b: the "Side sheet" place view was removed; everyone uses the in-map sheets.
UPDATE settings SET place_view = 'cards';
