# Boss Split (mapleSCE)

Record MapleStory boss party clears, drops, and who owes whom after a drop sells.
Cloudflare Worker (Hono) + D1 + plain JS frontend in `public/`.

## Deploy (first time)

```bash
npm install
npx wrangler login
npx wrangler d1 create maple-sce          # copy the database_id it prints into wrangler.jsonc
npm run db:init:remote                    # create tables + built-in boss list
npx wrangler secret put ACCESS_KEY        # key you share with friends
npx wrangler secret put ADMIN_KEY         # key only you know
npm run deploy                            # -> https://maple-sce.<your-subdomain>.workers.dev
```

Then open the site, enter the admin key in **Admin**, and set the auction fee % and weekly reset.

## Update later

```bash
npm run deploy
```

`schema.sql` is safe to re-run (`npm run db:init:remote`) to add new built-in bosses.

## Local dev

```bash
npm run db:init:local
npm run dev            # http://localhost:8787, keys come from .dev.vars (dev-access / dev-admin)
npm test               # money math tests
```

## Rules the site follows

- Net = price × (1 − fee %), rounded down. Share = net × your shares ÷ total shares, rounded down. Leftover meso stays with the holder.
- Holder owes every other member their share until someone ticks **paid**.
- Fee is frozen when a drop is marked sold. Changing the global fee later does not change old drops.
- Pending (unsold) drops create no debt.
- Meso and SGD are never added together.
- Deletes are soft. Admin can restore. Every edit goes to the history log with the name the editor picked.

## Keys

- **Access key**: anyone with it can see and edit all parties. Rotate: `npx wrangler secret put ACCESS_KEY` (everyone re-enters the new one).
- **Admin key**: global fee, weekly reset, delete party/person, restore, export, edit history.

## Backup

Admin page: download full JSON or drops CSV. D1 Time Travel can also restore the database to any point in the last 7 days:
`npx wrangler d1 time-travel restore maple-sce --timestamp=<unix-or-iso>`.
