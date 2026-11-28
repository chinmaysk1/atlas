-- UI round 4: the site theme (UI only) and the island style (the 3D world's colors) are separate settings.
ALTER TABLE settings ADD COLUMN theme text NOT NULL DEFAULT 'system' CHECK (theme IN ('light','dark','system'));
-- a preset id from the world's list, 'auto' (follows the theme) or 'custom' (island_custom)
ALTER TABLE settings ADD COLUMN island_style text NOT NULL DEFAULT 'auto';
ALTER TABLE settings ADD COLUMN island_custom jsonb;
-- keep today's look: the Night palette was the dark theme; any other palette keeps its island colors on a light UI
UPDATE settings SET
  theme = CASE WHEN palette = 'night' THEN 'dark' ELSE 'light' END,
  island_style = CASE WHEN palette = 'night' THEN 'auto' ELSE palette END;
