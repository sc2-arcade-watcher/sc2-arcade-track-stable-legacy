CREATE INDEX `review_date_idx` ON `s2_map_review_revision` (`review_id`, `date`);
CREATE INDEX `map_region_cdate_idx` ON `s2_map_review` (`map_id`, `region_id`, `created_at`);
