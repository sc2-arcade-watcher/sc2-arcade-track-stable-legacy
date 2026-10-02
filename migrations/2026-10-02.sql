-- privilege model: retired Admin (0x0002), SuperModerator (0x0004), Moderator (0x0008) - see docs/api-access.md
-- note 0x0002 meant `Overseer` before 2026-01 (66575b2) - such rows are stranded pre-January Overseers

-- 1. audit, BEFORE deploying - note who held what, to decide on re-grants below
SELECT `a`.`id`, `b`.`battle_tag`, `a`.`privileges`, HEX(`a`.`privileges`) AS `privileges_hex`, `a`.`last_login_at`,
    (SELECT COUNT(*) FROM `app_account_token` `t` WHERE `t`.`account_id` = `a`.`id`) AS `tokens`
FROM `app_account` `a`
LEFT JOIN `bn_account` `b` ON `b`.`id` = `a`.`bn_account_id`
WHERE `a`.`privileges` <> 0;

-- 2. clear retired bits - nothing is converted automatically
UPDATE `app_account` SET `privileges` = `privileges` & ~0x000E WHERE `privileges` & 0x000E;

-- 3. re-grant explicitly, per reviewed account
-- UPDATE `app_account` SET `privileges` = `privileges` | 0x0800 WHERE `id` = ?; -- DataHoarder (privacy-piercing)
-- UPDATE `app_account` SET `privileges` = `privileges` | 0x0400 WHERE `id` = ?; -- Overseer (depth)

-- 4. revoke an account's API access entirely - tokens never expire, privilege changes alone leave them valid
-- DELETE FROM `app_account_token` WHERE `account_id` = ?;
