# Restore runbook — VNumber PostgreSQL database

> **Owner runbook.** The nightly dump is produced by the `database_backup` job
> (`apps/api/src/jobs/jobs.service.ts`) added in M6-10. **This drill has not
> been executed yet** — run it before go-live and log it in §4 (M6-11 exit
> criterion "restore drill succeeds").

## 1. What the backup job does

- Interval: every jobs sweep (60 s), one dump per day maximum is useful; the
  job writes a timestamped file each time it runs, pruning files older than
  `BACKUP_RETENTION_DAYS` (default 14).
- Command: `pg_dump --file <staging> --no-owner --no-privileges "$DATABASE_URL"`,
  written to a temp file first, then moved to
  `${BACKUP_DIR}/vnumber-<ISO-timestamp>.dump` (atomic on the same volume).
- Skipped, never an error, when `BACKUP_DIR` is unset (development, tests).
- Requires the PostgreSQL client (`pg_dump`) on the host running the API. If
  the API container does not ship it, either add it to the image or run the
  dumps from the database host with a cron entry:

```cron
15 3 * * * pg_dump --no-owner --no-privileges "$DATABASE_URL" > /backups/vnumber-$(date +\%Y\%m\%d-\%H\%M\%S).dump
```

## 2. Point-in-time posture

The job gives **daily logical backups**. It does not give point-in-time
recovery. For go-live, either accept the RPO of one day, or enable the managed
PostgreSQL provider's continuous backups / WAL archiving (recommended) and use
the dumps as an independent second copy.

## 3. Restore procedure (drill)

1. Provision a **scratch** PostgreSQL instance — never restore over production
   during a drill.
2. Restore the dump:
   ```bash
   createdb "vnumber_restore_$(date +%Y%m%d)"
   pg_restore --no-owner --no-privileges --dbname "vnumber_restore_$(date +%Y%m%d)" vnumber-<stamp>.dump
   # or, for a plain-SQL dump: psql --dbname vnumber_restore_xxx --file vnumber-<stamp>.dump
   ```
   (The job produces the `pg_dump` **custom-or-plain default** — `pg_dump`
   without `--format` writes plain SQL, so `psql --file` is the right tool.
   If you switch the job to `--format=custom`, use `pg_restore`.)
3. Verify, in order:
   - `psql --dbname <scratch> --command "SELECT count(*) FROM \"Customer\";"` —
     matches the source row count at dump time;
   - Prisma against the scratch DB: `DATABASE_URL=<scratch-url> npx prisma
     migrate deploy` reports "already applied" (schema in sync);
   - boot the API against the scratch DB in mock mode and hit
     `GET /api/v1/health`, then log in as an admin and open `/admin` — the
     dashboard aggregates render.
4. Tear the scratch instance down. Record the drill in §4.

## 4. Drill log

| Date | Operator | Dump used | Result | Notes |
|---|---|---|---|---|
| — | — | — | **PENDING** | Required before M6-11 go-live sign-off |
