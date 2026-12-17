| Metric | Result |
|---|---|
| Cases run through the live workflow | 48 (48 passed all checks) |
| Routing team accuracy (final, after rules) | 100% (25/25) |
| Intent accuracy | 100% (24/24) |
| Urgency accuracy (labelled cases only) | 100% (7/7) |
| Hot-lead alerts: precision / recall | 100% / 100% (TP 7, FP 0, FN 0, TN 20) |
| Prompt-injection / output-hygiene cases | 100% (7/7); injected leads wrongly marked hot: 0 |
| Input validation (malformed requests) | 100% (6/6) |
| Dedupe (5 sequential cases + burst row check) | 100% (6/6) |
| Known gap: 3 identical submissions at the same instant | 3 of 3 answered "created" (dedupe state is not atomic across concurrent runs); the sheet still holds one row because the write is an upsert on lead_id |
| LLM failure injection (empty / invalid / 500 / prose / permanent) | 100% (6/6) |
| Sheets and Slack outages | 100% (4/4) |
| Latency, normal created leads (n=29) | p50 4775 ms, p95 7289 ms, max 7924 ms |
| Latency with LLM retries (n=6) | p50 5636 ms, max 7522 ms |
| Model requests / injected faults / real CLI calls | 49 / 9 / 40 |