# Fredy on SQLite or PostgreSQL, with a migration assistant

Status: approved by Chriz 2026-12-15, design and spec, with both recommendations under
"Answered by Chriz".

UI design: Claude Design canvas "Fredy database migration assistant"
(https://claude.ai/artifact/RKgX9raVywvbXA7LzeXrBa): Database page on SQLite and on PostgreSQL,
steps Target, Check, Overview, Copy, Done, the failed result, the way back, the first-run card, the
startup status page.

Template: the PostgreSQL move of pm2-hawkeye
(`~/dev/private/pm2-hawkeye/docs/superpowers/specs/2026-12-15-postgres-design.md`). Fredy follows
it where the two apps are alike and differs where Fredy differs (no `.env`, no supervisor it can
count on, backups that are a database file, a restore that already swaps the database in process).

## Why

A Fredy user should decide at the start whether Fredy keeps its data in SQLite or in PostgreSQL,
and be able to migrate later, in both directions, from the admin area. SQLite stays the default,
because a fresh install needs nothing for it.

## Goals

- Fredy runs on SQLite (default) or PostgreSQL. `conf/config.json` says which.
- A new admin page **Database** shows the database in use and opens the migration assistant:
  "Migrate to PostgreSQL", or back with "Migrate to SQLite". The UI says "migrate" and "migration",
  never "move".
- Fredy creates the PostgreSQL database when the login may, and runs every migration on it.
- Everything migrates: every table, every row, BLOBs (attachments, media) included. Row counts are
  compared before the switch.
- The switch happens in the running process, no restart. The source is removed only after the
  switch succeeded.
- A fresh install asks once, after the first admin sign-in, where the data should live
  (first-run card).
- An install can be pointed at PostgreSQL through `conf/config.json` alone (Docker, automation).
- Backups made on either database restore into either database, and every existing backup keeps
  working.

## Non-goals

- A dedicated PostgreSQL role created by Fredy (decided by Chriz). Fredy stores and uses the login
  it is given.
- Environment variables or a `.env` for the database. `conf/config.json` is the only place.
- PostgreSQL to PostgreSQL or SQLite to SQLite migrations. A new PostgreSQL host is reached through
  SQLite and back.
- A schema other than `public` of Fredy's own database.
- Several Fredy instances on one database.
- MCP tools for the database or the migration.
- Secure erasure of the SQLite file (plain unlink; the UI says so).
- A setup page before the first sign-in (whoever reaches the port first would configure it, and
  sign-in itself reads the database), and a terminal setup.
- Dropping the PostgreSQL database on the way back. Fredy drops only its own tables.

## Anti-goals (a failure even if it works)

- Data lost: a source removed before the target is live, or Fredy left on a half-filled target.
- The PostgreSQL password in the UI, in a backup, in a log line, or in an API answer.
- A restore that switches the database.
- The two databases behaving differently in a way the user sees: filter results, sort order, case,
  numbers arriving as strings, the place filter matching differently.
- Fredy starting on an empty PostgreSQL while its data still sits in an SQLite file, so that
  everything looks lost.
- Fredy freezing because the database is slow or away.

## Decided with Chriz (2026-12-15)

- Hawkeye's assistant is the template.
- Credentials live in `conf/config.json`; Fredy has no `.env`.
- Choice at install: first-run card after the first admin sign-in, plus `conf/config.json` alone.
- No dedicated role: Fredy uses the login it is given and creates nothing but the database (when
  allowed) and its tables.
- Everything else of the proposed plan: in-process switch, one copier for migration, backup and
  restore, the security points below, the database path moving off the System page, three PRs.

## Current state

- `lib/services/storage/SqliteConnection.js`: better-sqlite3 singleton, synchronous, WAL,
  statement cache, `execute`, `query`, `withTransaction`, `tableExists`, `close`. Named parameters
  (`@userId`). Registers the SQL function `fredy_address_has_place` (`sqlFunctions.js`).
- `conf/config.json` holds `sqlitepath` (a directory; `listings.db` inside). Written atomically by
  `updateConfigOnDisk`, with the default file mode. `refreshConfig` refuses to start on an
  unreadable file rather than resetting the path.
- 25 files touch the connection directly, 189 call sites, 20 transactions. 97 files import a storage
  module. 70 test files use the connection. Everything is synchronous; only network I/O is async.
  `listingsStorage.js` alone is about 3,000 lines.
- SQLite-only SQL: `json_each` (11), `json_extract` (6), `json_group_array`, `json_valid`,
  `json_type`, `group_concat`, `rowid` ordering in the notification feed, `datetime('now')` in
  `migrate.js`, `x IS NOT @param`, `LIKE` relying on SQLite's ASCII case folding, `sqlite_master`,
  pragmas, the custom function above.
- 64 migrations (`0.init.js` to `63.user-passkey.js`), synchronous `up(db)` on the raw
  better-sqlite3 handle, checksum-tracked in `schema_migrations`.
- Types: times in ms as INTEGER, booleans 0/1, JSON as TEXT, BLOBs for attachments and media.
- Backups: a zip with a copy of `listings.db` and `fredy-backup.json`
  (`formatVersion`, `dbMigration`, `fredyVersion`). Restore checkpoints the WAL, closes the
  connection, keeps the current file as `listings.db.bak-<ts>` next to it, copies the backup in,
  migrates it when older, reopens and refreshes the settings and similarity caches
  (`refreshCachesAfterRestore`). The `.bak-` copies are never cleaned up.
- The admin System page edits `sqlitepath` (routed to `conf/config.json` by
  `generalSettingsRoute.js`); it takes effect after a restart, and a wrong value points Fredy at an
  empty database.
- The SQLite notification adapter writes its own files inside the `sqlitepath` directory.
- `lib/mcp/stdio.js` opens the database in its own process.
- Identity confirmation exists: current password, or `confirmWithPasskey` (`passkeyRoute.js`).
- Docker: `/conf` and `/db` volumes, `restart: unless-stopped`. A bare `yarn start` has no
  supervisor.

## Approaches

### Storage layer (Claude's call)

1. **Own thin async adapter over both drivers (chosen).** One facade keeps the name and role of
   `SqliteConnection` (renamed to a neutral `db`), with `query`, `get`, `execute`, `iterate`,
   `withTransaction`. Queries keep `@name` placeholders; the PostgreSQL side rewrites them to
   `$1..$n`. The few dialect differences go into small helpers (JSON array membership, JSON field,
   case-insensitive LIKE, the place filter) or a `db.dialect` branch.
2. Kysely or another query builder: every query rewritten, a new dependency, far more churn than the
   differences need. Ruled out.
3. PostgreSQL made synchronous through a worker thread and `Atomics.wait`: would keep all code
   synchronous, but every query blocks the event loop for a network round trip, and a slow or
   unreachable database freezes Fredy (HTTP, SSE, running scrapers). Ruled out.

Either way every storage function and its callers become async, on SQLite too. That is the bulk of
the work.

### Switching (Claude's call, differs from Hawkeye)

1. **In process (chosen).** Pause writers, copy, compare, swap the driver behind the facade,
   refresh caches, resume. Restore already swaps the database in process. Works without Docker or
   PM2; a failure before the swap leaves Fredy on the source with nothing to undo.
2. Restart into the target (Hawkeye): needs a pending-migration file, a startup finisher with a
   fallback, and a "restart Fredy now" state for installs without a supervisor. Ruled out as more
   moving parts for Fredy.

### Backups (Claude's call)

1. **The SQLite file stays the backup format (chosen).** On PostgreSQL, a backup copies every
   table into a temporary SQLite file with the same copier the migration uses. A restore copies the
   zip's SQLite file (migrated up first when older) into whatever database runs. Old backups keep
   working; backups move between both databases.
2. A new logical format (JSON per table): a second format to maintain, and old backups need the old
   path anyway. Ruled out.

### Migrations (Claude's call)

- `0` to `63` stay untouched (their checksums are recorded) and run only on SQLite, synchronously,
  as today.
- PostgreSQL gets one baseline that creates the schema as of `63` and records `0` to `63` as
  applied.
- From `64` on every migration is async, written against the adapter, and runs on both. Where the
  DDL differs the migration carries both variants on `db.dialect`; the adapter translates
  placeholders, never DDL. This is a lasting cost for contributors: AGENTS.md and CONTRIBUTING.md
  say so, and CI runs both.
- Ruled out: translating `0` to `63` for PostgreSQL. Several reshape data that cannot exist in a
  fresh PostgreSQL database.

## Design

### Configuration

```json
{
  "sqlitepath": "/db",
  "database": {
    "client": "postgres",
    "host": "db.lan",
    "port": 5432,
    "name": "fredy",
    "user": "fredy",
    "password": "…",
    "sslmode": "require",
    "sslCa": "/conf/ca.pem"
  }
}
```

- No `database` block, or `client: "sqlite"`: SQLite in `sqlitepath`, as today.
- `sqlitepath` stays on PostgreSQL too: it is Fredy's data folder (SQLite notification adapter,
  temporary files for backups).
- `sslmode`: `disable`, `require`, `verify-full`; `sslCa` only for `verify-full`. Default when
  absent: `disable` for `localhost`, `127.0.0.1`, `::1` or a socket path, else `require`.
- `conf/config.json` is written with mode 0600, and an existing file is set to 0600 on every write
  (`updateConfigOnDisk`).
- The `database` block is written only by the assistant and the first-run path. The general
  settings route ignores it; no API answer ever contains the password (`passwordSet: true`).
- Backups never contain `conf/config.json` (true today; kept so).

### Storage adapter

- The facade keeps today's method names so the refactor is mechanical: `query(sql, params)` (all
  rows), `get(sql, params)` (first row or undefined), `execute(sql, params)` returning
  `{ changes, rows }` (rows from `RETURNING`), `iterate(sql, params, batchSize)` (async generator
  for the copier), `withTransaction(async (tx) => ...)`, `tableExists(name)`, `dialect`.
- SQLite: better-sqlite3 behind promises. A transaction runs `BEGIN`/`COMMIT` on the one connection
  and holds an async lock, so no other call slips into it. The statement cache stays.
- PostgreSQL: `pg.Pool`, `types` set on the pool (int8 and float8 as Number), never the global
  `setTypeParser`. A transaction takes one client.
- Inserts that need the new id use `RETURNING id`.
- Booleans stay 0/1 integers and JSON stays TEXT, so rows look the same on both.
- Read-modify-write sequences that relied on synchronous execution being atomic (dedup in the
  pipeline, similarity cache, sharing updates, session rotation) run inside `withTransaction`.
  The builder lists them while converting each module.
- `optimize()` and pragmas run on SQLite only.

Dialect points, each with a test that runs the same data through both databases:

| SQLite today | PostgreSQL |
|---|---|
| `json_each(col)` membership | `jsonb_array_elements_text(col::jsonb)` |
| `json_extract(col, '$.a.b')` | `col::jsonb #>> '{a,b}'` |
| `json_group_array` | `json_agg` / `jsonb_agg` |
| `json_valid`, `json_type` | a guarded cast (`CASE WHEN ... IS JSON`, PG 16) or JS filtering |
| `group_concat` | `string_agg` |
| `LIKE` (ASCII case-insensitive) | `ILIKE` |
| `x IS NOT @p` | `x IS DISTINCT FROM @p` (both support it; use it on both) |
| `rowid` ordering (feed) | an `id` column added by migration `64` on both |
| `fredy_address_has_place(addr, place)` | a PostgreSQL function created by the baseline with the same rule: the place as a whole word, case-insensitive, Unicode letters and digits as word characters, "no address found" never matches |
| `datetime('now')` | an ISO string from JS, on both |

Type mapping for the baseline: INTEGER to BIGINT, `INTEGER PRIMARY KEY AUTOINCREMENT` to
`BIGINT GENERATED BY DEFAULT AS IDENTITY`, REAL to DOUBLE PRECISION, TEXT to TEXT, BLOB to BYTEA.
Indexes and foreign keys stay the same.

The baseline is written by hand, column by column, from what Fredy actually stores, not from the
declared SQLite type. SQLite keeps any value in any column, and Fredy relies on that:
`listings.price`, `listings.size` (migration 1) and `listings.rooms` (migration 16) are declared
INTEGER but hold 2.5 rooms or 65.5 m². Those become DOUBLE PRECISION. (Claude's call, from the
builder check; the builder lists every such column while writing the baseline, by reading the
writers, and a parity test stores a fractional value in each.)

### Startup

1. Read config. `client: "postgres"`: connect. While the server is unreachable, retry every 10 s
   and log the reason (never the password). The HTTP server starts and answers every page with one
   plain status page and the API with 503 ("Fredy is waiting for its database"); no details, no
   action, no sign-in needed. Details go to the log.
2. The database is missing: create it when the login has CREATEDB or is superuser, otherwise stay on
   the status page and log the missing right.
3. Run the migrations (baseline on an empty PostgreSQL database).
4. Stay on the status page, with a log message pointing at the assistant, when the config points at
   a PostgreSQL database without Fredy's tables while `listings.db` in `sqlitepath` holds data.
   Fredy never starts empty next to its old data.
5. `lib/mcp/stdio.js` reads the same config and uses the same facade; it fails with a clear message
   when the database is away. It runs migrations only on a database that already holds
   `schema_migrations`: it never creates a PostgreSQL database or runs the baseline, so it cannot
   defeat rule 4. (Claude's call, from the builder check.)

### The migration marker (Claude's call, from the builder check)

A run writes `conf/.db-migration.json` (mode 0600) before it touches the target and removes it when
it is done or cleaned up. It holds the direction, the target without the password
(host:port/name or the file path), whether this run created the database, and the start time. It
serves two purposes:

- **Another process.** The stdio MCP server is its own process with its own connection, and the
  server's maintenance gate does not reach it. On every message it checks the marker and the
  `database` block of `conf/config.json`: while the marker exists it refuses tool calls ("Fredy is
  migrating its database, try again in a few minutes"); when the database in the config differs
  from the one it started on, it exits with a message to restart the MCP client. So it never writes
  into a source that is being copied or already deleted.
- **A run that was killed** (out of memory, a container restart). At startup Fredy runs on whatever
  `conf/config.json` says, which is the source until the counts were compared and the target after.
  With a marker left over:
  - config still on the source: the Database page shows "A migration was interrupted and left data
    in <target>" with "Remove leftovers", which drops Fredy's tables there (and the database, when
    the marker says the run created it). The Check step recognises the same leftovers and offers
    the same button instead of the plain "not empty" error.
  - config already on the target: the page shows "Old data could not be removed" with "Delete", as
    for a failure in step 10.
  Nothing is dropped automatically, only on the admin's click.

### The Database page (admin)

Under Administration, next to Backup. Hidden in demo mode.

**At rest.** A card for the database in use. SQLite: file path, size, the `.bak-` files left by
earlier restores (with "Delete"). PostgreSQL: host:port/name, user, TLS mode, server version, size.
Below it the last migration (when, direction, rows, what was removed, or the error), and one
button: "Migrate to PostgreSQL" or "Migrate to SQLite". The assistant replaces the page content
while it runs.

The database path field leaves the System page. It is shown read only on the Database page; a
different folder is set in `conf/config.json` by hand (README says how).

**Step 1, Target.**
- PostgreSQL: host, port, database (default `fredy`), user, password, TLS (`disable`, `require`,
  `verify-full` plus CA path). "Paste a URL" fills the fields. TLS default as in Configuration.
- SQLite: the folder is `sqlitepath`; shown, not edited.

**Step 2, Check.** `POST /api/admin/database/check` answers a checklist; each item ok, warning or
error:
- reachable, login accepted
- TLS in use; warning when the host is not local and TLS is off
- server version 14 or newer
- database exists and is empty (ok), exists with tables (error, names a few), missing and the login
  may create it (ok), missing and it may not (error, names the right)
- login is superuser: warning ("Fredy will keep using this login; a login with rights on this one
  database only is safer"), no action
- SQLite target: folder writable, no `listings.db` with data there, free disk at least the source
  size

"Continue" stays disabled while an error is left. Warnings need no action.

**Step 3, Overview.** Rows per table and size, a rough duration, and in plain words:
- jobs and background tasks pause during the copy; a job run in progress is waited for (with a
  visible "waiting for job X"); nothing is lost
- after the switch these are deleted: the exact file paths (`listings.db`, `-wal`, `-shm`), or the
  table list in the PostgreSQL database
- optionally also the `.bak-` files of earlier restores (checkbox, default on, with the list)
- the database now holds Fredy's secrets in plain text (notification tokens and passwords, MCP
  tokens, password hashes, sessions); everyone with access to that database or its dumps can read
  them
- the way back is this assistant in the other direction

Then the identity check (current password, or passkey when password sign-in is off) and
"Start migration".

**Step 4, Copy.** Progress per table over SSE, then "Comparing row counts", then "Switching".
"Cancel" works until the counts are compared: it drops what this run created on the target (tables,
and the database when this run created it) and resumes.

**Step 5, Done.** "Fredy now runs on PostgreSQL" with what was removed. Sign-in stays valid (sessions
were copied). If anything failed: "Fredy still runs on SQLite", the error, and what was cleaned up.

### The migration on the server

`POST /api/admin/database/migrate` (admin, identity confirmed, not in demo mode):

1. 409 while a migration, a backup or a restore runs.
2. Enter maintenance: the scheduler starts no job, crons skip their ticks, and the migration waits
   for running job executions to finish. Routes that write answer 503 "Database migration in
   progress", which the UI shows like any error. Reads go on against the source. Session touches
   are skipped, not refused, so the admin stays signed in. The debug log sink drops lines and counts
   them.
3. Create the database when it is missing and the check said the login may.
4. Run all migrations on the target (baseline on PostgreSQL).
5. Copy table by table, parents first (order from the foreign keys), in batches through `iterate`,
   keeping ids. On PostgreSQL set every identity to `max(id)` afterwards.
6. Compare `count(*)` per table.
7. Write `conf/config.json` (the `database` block for PostgreSQL, or remove it for SQLite).
8. Swap the driver behind the facade, clear the statement cache, refresh settings and similarity
   caches (`refreshCachesAfterRestore`), run one read on every table.
9. Leave maintenance.
10. Remove the source: SQLite unlinks `listings.db`, `-wal`, `-shm` (never the folder) and, when
    ticked, the `.bak-` files; PostgreSQL drops Fredy's tables and `schema_migrations`, never the
    database. Record the migration (`database.lastMigration` in settings) on the target.

Failure before step 7: drop what this run created on the target, leave maintenance, Fredy stays on
the source, the error is recorded. Failure in steps 7 or 8: write the config back, keep the source
driver, same cleanup. Failure in step 10: Fredy runs on the target; the page shows "Old data could
not be removed" with "Try again".

### First-run card

- Shown to admins at the top of the start page while `database.choiceMade` is unset and Fredy runs
  on SQLite.
- Migration `64` sets `database.choiceMade` on installs that already have a job or a listing, so only
  fresh installs see it. Shown before the onboarding tour.
- Text: Fredy keeps its data in SQLite in `<path>`. Buttons "Keep SQLite" (sets the key) and
  "Use PostgreSQL" (opens Administration, Database, step 1). The migration is the same run as above.

### `conf/config.json` alone

`client: "postgres"` plus the fields: Fredy creates the database when missing and allowed, and runs
the migrations. Startup rule 4 keeps it from starting empty next to an SQLite file with data. README
documents the block, and a commented PostgreSQL service in `docker-compose.yml`.

### Backups

- Backup on PostgreSQL: copy every table into a temporary SQLite file (same schema, built by running
  the SQLite migrations), zip it with `fredy-backup.json` as today.
- Restore on PostgreSQL: extract, migrate the SQLite file up when older, then in one transaction
  truncate Fredy's tables and copy every table in, reset identities, refresh caches. A failure rolls
  back and leaves the data as it was.
- Restore on SQLite: as today, through the facade.
- `formatVersion` stays 1; the format is unchanged.

### Security

- The password travels only in POST bodies, never in URLs, logs or answers.
- `check` needs an admin session. `migrate` also needs the identity check. No MCP tool reaches any of
  this. Demo mode hides the page and refuses the routes.
- pg errors shown to the admin never echo the password (sanitised like the Puppeteer connect error).
- `conf/config.json` mode 0600.
- The page warns about secrets in the database (Overview) and about the plain unlink.

### Availability on PostgreSQL

- Start: the status page while retrying (Startup).
- Running: the pool reconnects. A route whose query fails answers 503 "Database not reachable";
  crons log and skip; the job run fails and is retried at the next interval; the debug log sink
  drops lines with one warning per minute.
- Sign-in needs the database (users, sessions); while it is away the status page answers.

### Tests

- The suite runs against SQLite in memory as today, and against PostgreSQL when `TEST_PG_URL` is
  set. CI gets a `postgres:16` service and runs the suite once per database.
- Dialect parity: every helper in the table above, the place filter with umlauts and word
  boundaries, LIKE with mixed case, sort order.
- Migration: SQLite to PostgreSQL to SQLite, every table equal (BLOB, REAL, large ints, fractional
  rooms/size/price included); cancel; failure before and during the swap; source removed only after
  a good swap; writes refused during maintenance; a running job is waited for; a leftover marker
  after a killed run; the stdio MCP server refusing during a run and exiting after a switch.
- Backup made on SQLite restores on PostgreSQL and the other way round; an old backup (migration
  older than the current) restores on PostgreSQL.
- Startup rule 4.

### Docs

README (database section, the config block, the assistant, Docker example), AGENTS.md (storage
adapter, migrations on both dialects), CONTRIBUTING.md (how to write a migration, running tests
against PostgreSQL).

## Delivery

Three PRs, each shippable on its own:

1. Async facade on SQLite only; every storage module and caller async; no behaviour change.
2. PostgreSQL driver, baseline, dialect helpers, startup rules, CI on both databases.
3. Database page, assistant, first-run card, backup/restore on PostgreSQL, docs.

## Answered by Chriz (2026-12-15, both recommendations taken)

1. **How much of the test suite runs on PostgreSQL.** 68 test files build their own SQLite schema in
   memory with hand-written `CREATE TABLE`; 3 run the migrations. Running everything on PostgreSQL
   means moving all of them onto the migrated schema first (likely its own PR, weeks). The
   alternative runs only the tests that exercise SQL (storage modules, dialect parity, migration,
   backup/restore) on both, through a new helper that hands out a migrated database of either kind,
   and leaves the logic tests on SQLite. **Decided:** the alternative; storage tests move to the
   helper as their module is converted in PR 1.
2. **A stored value that does not fit its PostgreSQL column: stop or convert?** After the baseline
   follows real data (above), what is left are values Fredy never meant to write (text in a number
   column from an old bug, say). **Decided:** the Check scans for them and lists them as an error
   with the rows; the list offers "Store these N values as empty", which the admin ticks
   explicitly. Nothing changes silently, and nobody is stuck.

## Left to the builder

- Batch size, pool size, retry intervals, the duration estimate.
- `iterate` through `pg-cursor` or keyset paging by id.
- The order inside PR 1 (facade first, then module by module, tests green after each).
- UI wording, English, with the existing locales (de, fr, es, it, tr) filled.
