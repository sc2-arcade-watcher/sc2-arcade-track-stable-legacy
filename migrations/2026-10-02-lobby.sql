-- s2_game_lobby.created_at index - backs the age limit on `/lobbies/history` (docs/api-access.md)
--
-- Only `s2_game_lobby` is altered; the other lobby tables are only read. It is InnoDB in production (122M rows,
-- 11G data, 5.5G secondary indexes as of 2026-10-02), which adds a secondary index online - concurrent reads and
-- writes continue. Expect an index of ~2G and a build of tens of minutes. No downtime is needed; pausing the
-- ingestion (`dataproc`) and the stats builder (`cron`) removes the two ways it can go wrong - metadata lock waits
-- and the online change log overflowing. Both catch up afterwards; the website and `webapi` stay up.
--
-- Apply the index BEFORE deploying the code that uses it - without it the age bound query scans the whole table.
--
-- RUNBOOK (from the repo root, in tmux - a dropped client connection can abort the ALTER)
--   connect:  zsh -ic 'dctx-khm0 compose --env-file .env.khm0 exec mariadb mariadb -u root -p sc2arcade'
--   pause:    zsh -ic 'dctx-khm0 compose --env-file .env.khm0 stop dataproc cron'
--   resume:   zsh -ic 'dctx-khm0 compose --env-file .env.khm0 start dataproc cron'
--   space:    zsh -ic 'dctx-khm0 compose --env-file .env.khm0 exec mariadb df -h /var/lib/mysql /tmp'

-- 1. pre-flight, with everything running ---------------------------------------------------------------------------

-- not there yet - expect an empty result
SHOW INDEX FROM `s2_game_lobby` WHERE `Key_name` = 'created_at_idx';

-- the API's result cache table - `/lobbies/history` caches its age bound there; expect one row
SHOW TABLES LIKE 'tmp_query_cache';

-- where the sort's temporary files go - check that location has a few G free (`space` above; empty innodb_tmpdir
-- means tmpdir is used)
SELECT @@tmpdir, @@innodb_tmpdir, @@innodb_online_alter_log_max_size;

-- 2. pause writers: run `pause` above, then confirm nothing long-running still holds the table ---------------------

-- expect no rows older than a few seconds
SELECT `trx_mysql_thread_id`, `trx_started`, LEFT(`trx_query`, 120) AS `query`
FROM `information_schema`.`INNODB_TRX` ORDER BY `trx_started` LIMIT 10;

-- 3. build the index ------------------------------------------------------------------------------------------------

-- give up after 10s instead of queueing every query on the table behind a pending metadata lock - on
-- "Lock wait timeout exceeded", re-check step 2 and retry
SET SESSION lock_wait_timeout = 10;

-- NOCOPY / LOCK=NONE make it fail upfront rather than rebuild or lock the table, should either be unavailable
-- https://mariadb.com/docs/server/reference/sql-statements/data-definition/alter/alter-table (ALGORITHM, LOCK)
-- https://mariadb.com/docs/server/server-usage/storage-engines/innodb/innodb-online-ddl/innodb-online-ddl-operations-with-the-nocopy-alter-algorithm
ALTER TABLE `s2_game_lobby` ADD INDEX `created_at_idx` (`created_at`), ALGORITHM=NOCOPY, LOCK=NONE;

-- progress: the `mariadb` client prints it in place ("Stage: 1 of 2 ... % of stage"); or from a second session
-- (STAGE / MAX_STAGE / PROGRESS within the stage) - see "Progress Reporting" in the ALTER TABLE docs above
-- SELECT `ID`, `TIME`, `STAGE`, `MAX_STAGE`, `PROGRESS`, `STATE` FROM `information_schema`.`PROCESSLIST` WHERE `INFO` LIKE 'ALTER TABLE%';

-- 4. verify ---------------------------------------------------------------------------------------------------------

SHOW INDEX FROM `s2_game_lobby` WHERE `Key_name` = 'created_at_idx';

-- expect type `range`, key `created_at_idx`, Extra `Using where; Using index`
EXPLAIN SELECT MIN(`id`) FROM `s2_game_lobby` WHERE `created_at` >= UTC_TIMESTAMP() - INTERVAL 90 DAY;

-- 5. resume writers: run `resume` above ---------------------------------------------------------------------------

-- ROLLBACK, if ever needed (interrupting step 3 instead rolls the build back on its own):
-- ALTER TABLE `s2_game_lobby` DROP INDEX `created_at_idx`, ALGORITHM=NOCOPY, LOCK=NONE;
