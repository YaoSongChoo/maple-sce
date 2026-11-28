-- 001: add bosses.kind, to tell sectors (BMF) apart from bosses.
--
-- RUN THIS ONCE, AND ONLY ON A DATABASE THAT ALREADY EXISTS.
--
-- Unlike schema.sql this is NOT safe to re-run: SQLite has no
-- "ADD COLUMN IF NOT EXISTS", so a second run fails with
-- "duplicate column name: kind". That failure is harmless -- it means the
-- column is already there and you can skip straight to schema.sql.
--
-- A brand-new database does not need this file at all: schema.sql's
-- CREATE TABLE already includes `kind`.
--
--   npx wrangler d1 execute maple-sce --remote --file=migrations/001-boss-kind.sql
--   npm run db:init:remote      # then the usual schema re-run, for the new rows
--
-- Order matters: schema.sql inserts a row with an explicit `kind`, so running it
-- first against an unmigrated database fails with "table bosses has no column named kind".

ALTER TABLE bosses ADD COLUMN kind TEXT NOT NULL DEFAULT 'boss';
