# Kiko family sync

Each child's progress follows them between devices: it is saved to a small database in the family's own
Cloudflare account. Devices join the family with a short code made on a device that is already in it
(Grown-ups → Family and sync). There are no passwords or email addresses, and nothing secret is in this folder.

- `worker.js`: the sync service (`/api/...`), plus serving the site's files
- `schema.sql`: the whole database layout
- `../wrangler.jsonc`: tells Cloudflare which database to use (`kiko`)

## Backups

Grown-ups → Family and sync → **Download a backup** saves every child's progress as one JSON file.
From the command line: `npx wrangler d1 export kiko --remote --output kiko-backup.sql`.

## Moving off Cloudflare

The data is plain SQL: three small tables plus one JSON document per child.

1. Export it: `npx wrangler d1 export kiko --remote --output kiko.sql` (SQLite SQL).
2. Load it into the new place:
   - another SQLite host (Turso, a server with SQLite): run `schema.sql`, then `kiko.sql`
   - Postgres or Supabase: run `schema.sql` (it works as it is), then import the rows from `kiko.sql`
     (or load the **Download a backup** JSON file and insert one row per child into `kids`)
3. Run the same small API somewhere else (it is about 150 lines: Deno, Node or Supabase Edge Functions only need
   the database calls changed from `env.DB.prepare(...)` to that database's client).
4. In Kiko, change the sync address (Grown-ups → Family and sync → the address at the bottom), or keep using a
   custom domain and point it at the new place.
