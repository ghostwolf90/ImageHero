-- Reversible operator hold: access is blocked immediately by Workers while the
-- original package and its shared assets are retained for a lawful review.
-- Only the authenticated Cloudflare operator can write these fields.
ALTER TABLE packs ADD COLUMN moderation_hold_at INTEGER;
ALTER TABLE packs ADD COLUMN moderation_case_ref TEXT;
