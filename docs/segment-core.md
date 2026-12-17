# Segment and search core (T-03)

Capture is still off. This pure TypeScript slice only accepts caller-supplied
visits; tests and the HTML report use invented data.

- The clusterer sorts by timestamp and stable ID. The incremental interface
  takes finalized dwell intervals in that order. Callers supply a civil-day
  key at ingestion, avoiding dependence on CI's timezone. A short switch to
  a recognized messaging or media domain becomes a detour. Idle, day and
  cap boundaries take precedence over semantic similarity.
- Topic lanes weight broad buckets by dwell and group related segments
  inside each bucket by title, heading and domain tokens. Editing and
  filtering the overview do not discard visits.
- Search ranks weighted fields with BM25 and bounded prefix expansion.
  Monthly shards are addressable and serializable; this ticket does not
  implement IndexedDB persistence. The after and before operators use
  inclusive civil dates, and bucket names with spaces can be quoted.
- Run pnpm test:core for fixture contracts and synthetic benchmark timings.
  Run pnpm inspect:segments to write tests/artifacts/segment-report.html.
  These measurements are not guarantees for real browser traces or devices.
