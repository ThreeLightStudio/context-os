-- "Memos attached to the page I was looking at" are looked up by the
-- normalized browser URL (tracking parameters, fragments, and YouTube
-- timestamp/share variants removed) that the Worker derives on ingest.
-- Records written before this field existed are still found through the
-- existing raw-URL index from migration 0003, which is left untouched.
CREATE INDEX IF NOT EXISTS records_browser_normalized_url_recorded_at_id_idx
  ON records (
    json_extract(data, '$.context.browser.normalizedUrl'),
    recorded_at DESC,
    id DESC
  )
  WHERE json_extract(data, '$.context.browser.normalizedUrl') IS NOT NULL;
