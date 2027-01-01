# Storage, Request and Traffic Cost Estimate

English | [中文](COST.zh.md)

> **Important:** The unit prices below are example mainland-China Aliyun OSS prices in CNY used to show the order of magnitude. Prices differ by region, billing mode, storage class, resource plan and date. Always confirm against the Aliyun billing console before relying on a budget. This file contains no account-specific usage data.

## 1. Example unit prices used in this document

| Item | Example unit price |
|---|---:|
| Standard storage (local redundant) | ¥0.12 / GiB-month |
| GET/HEAD/List-class requests | ¥0.01 / 10,000 requests |
| PUT/POST/COPY-class requests | ¥0.01 / 1,000 requests |
| DELETE-class requests | ¥0 (example assumption) |
| Outbound internet traffic | ¥0.50 / GiB |
| Inbound upload traffic | ¥0 (example assumption) |
| STS `AssumeRole`/RAM administration | Not an OSS request charge |

A month is treated as 30 days. 304 responses still count as GET-class requests, even though they carry no body.

## 2. What drives the cost

### 2.1 Phone polling

The Android app polls `index.json` every 2 seconds while visible:

```text
GET/List rate = 30 requests/min = 1,800 requests/hour
```

| Phone foreground time | GET requests / day | GET requests / month (30d) | Cost at ¥0.01/10k |
|---:|---:|---:|---:|
| 1 h | 1,800 | 54,000 | ¥0.054 |
| 4 h | 7,200 | 216,000 | ¥0.216 |
| 8 h | 14,400 | 432,000 | ¥0.432 |
| 24 h | 43,200 | 1,296,000 | ¥1.296 |

The app stops polling when its WebView/page is hidden or the process is not running, so foreground time is the main variable. Per additional paired phone, add another copy of this row.

### 2.2 Host command polling (largest fixed request cost)

The Host lists the commands prefix every 1.2 seconds while DSH is running:

```text
LIST rate = 50 requests/min = 3,000 requests/hour
```

| Host running time | GET/List requests / day | GET/List requests / month | Cost at ¥0.01/10k |
|---:|---:|---:|---:|
| 8 h | 24,000 | 720,000 | ¥0.72 |
| 24 h | 72,000 | 2,160,000 | ¥2.16 |

This happens even when no command is waiting. It is the first place to tune if request cost matters (for example, increase idle polling to 3–5s or add backoff; the current build uses a fixed 1.2s interval).

### 2.3 State/session PUTs

The Host writes:

- `index.json` only when its plaintext content hash changes;
- `sessions/<id>.json` only when the session payload hash changes;
- `bootstrap.json` after an STS refresh: the plugin requests the configured STS duration (`stsDurationHours`, default 12h, range 0.25–12h, matching Aliyun's 43200s limit) and refreshes when less than 15 minutes remain. Aliyun caps the actual lifetime at the RAM role's `MaxSessionDuration` (3600–43200s), so a 1h role produces roughly 45-minute refreshes, while a 12h role produces roughly 11h45m refreshes. Startup/reloads and retries after a failed bootstrap write add a few extra PUTs.

In practice an active turn can produce multiple changed index/session writes as tool steps, Assistant messages, live-phase changes, queue changes, token usage and approvals occur. The exact number depends on tool/step frequency; the Live-phase publisher has an 800ms throttle, while ordinary session events use a 450ms debounce and publish only when hashes differ.

Example estimate: **30–80 PUTs per active turn** for index + session writes (adjust to your workload).

| Active turns / month | PUTs (at 50/turn) | Cost at ¥0.01/1k |
|---:|---:|---:|
| 600 | 30,000 | ¥0.30 |
| 3,000 | 150,000 | ¥1.50 |
| 10,000 | 500,000 | ¥5.00 |

Additional PUTs: each phone message writes one command object (PUT); each phone answer writes one command object (PUT); each upload writes one upload object (PUT); artifact creation may write one artifact object (PUT) and any HEAD checks (GET/HEAD).

### 2.4 Command and upload lifecycle requests

Per user action (approximate):

| Action | OSS requests (excluding state PUTs/polls) |
|---|---|
| Send/answer/steer/model/permission/cancel command | 1 PUT (phone) + 1 LIST detection (host poll, already counted) + 1 GET (host) + 1 DELETE (host) + index GETs by phones |
| Upload a file | 1 PUT (phone) + 1 GET (host) + 1 DELETE (host) + artifact/session updates |
| Open/download an artifact | 1 GET for a single-object artifact (small or legacy); 1 GET per 4 MiB chunk for a new chunked artifact over 8 MiB (large body = outbound traffic) |

Command/upload objects are normally deleted by the Host shortly after processing.

### 2.5 Storage

Storage is driven by sessions, index, artifacts and temporarily pending uploads/commands, plus old content-addressed artifacts that are no longer referenced (the Host does not garbage-collect them automatically).

Approximate monthly storage cost at ¥0.12/GiB-month:

| Total stored | Cost / month |
|---:|---:|
| 100 MiB | ¥0.012 |
| 500 MiB | ¥0.059 |
| 1 GiB | ¥0.12 |
| 5 GiB | ¥0.60 |
| 10 GiB | ¥1.20 |
| 50 GiB | ¥6.00 |

Artifacts dominate once users present files. A single 1 GiB artifact stored for a month is about ¥0.12, but 1000 such artifacts (the default per-session limit) are ~1 TiB (~¥120/month) and can grow without cleanup; chunking adds only per-chunk encryption overhead, not a separate copy.

### 2.6 Outbound traffic

| Downloaded data / month | Cost at ¥0.50/GiB |
|---:|---:|
| 100 MiB | ¥0.05 |
| 1 GiB | ¥0.50 |
| 5 GiB | ¥2.50 |
| 20 GiB | ¥10.00 |

304-poll responses carry headers only (no body), and index/session JSON objects are small. Artifact previews/downloads and large session timelines are the main outbound consumers.

## 3. Scenario estimates

These are illustrative and exclude Aliyun resource-plan discounts, tax and any non-OSS services.

| Scenario | Phone foreground | Host running | Active turns / month | Stored data | Outbound data | Rough monthly request/storage/traffic cost |
|---|---:|---:|---:|---:|---:|---:|
| Light | 1 h/day, 1 phone | 8 h/day | ~600 | 0.2 GiB | 0.2 GiB | ~¥1.1 |
| Regular | 4 h/day, 1 phone | 24 h/day | ~900 | 1 GiB | 1 GiB | ~¥3.5 |
| Heavy | 8 h/day, 2 phones | 24 h/day | ~3,000 | 5 GiB | 5 GiB | ~¥8–10 |

Component sketch for the **Regular** example:

- phone GETs: 216,000 → ¥0.22
- host command LISTs: 2,160,000 → ¥2.16
- state PUTs (~900 turns × 50): 45,000 → ¥0.45
- command/upload/bootstrap PUTs: a few thousand → ~¥0.03
- storage 1 GiB → ¥0.12
- outbound 1 GiB → ¥0.50
- **total ≈ ¥3.5/month** (before any free tier or resource plan).

The two largest controllable items are the host's fixed 1.2s command LIST and the phone's 2s visible poll. For heavy users, session/artifact storage and downloaded artifacts become the dominant terms.

## 4. Practical ways to reduce cost

1. **Tune polling intervals**: the current command poll is fixed at 1.2s. Backing off to 3–10s while idle, or adaptive polling when the phone is not active, cuts the host LIST cost (which is roughly ¥0.72 per 8h-day or ¥2.16 per 24h-day at the example price).
2. **Close the Android app / move it to background** when not used; it skips polling while hidden.
3. **Limit polling per phone**: each extra paired phone adds its own 2s visible polling stream.
4. **Control PUT volume**: avoid unnecessary repeated turns and live-phase churn; the current code already throttles/debounces and skips unchanged hashes.
5. **Clean old artifacts/upload objects**: content-addressed artifacts are not garbage-collected. Add a lifecycle rule or periodically delete objects under `artifacts/` that are no longer needed. Uploads and commands are normally deleted after handling.
6. **Use larger artifact storage planning**: keep the bucket in a region near users and consider a storage plan/resource package if usage is predictable.
7. **Set billing alerts** in Aliyun to catch unexpected request/traffic growth; check the OSS bill for List/Get/Put request counts and internet traffic separately.
8. **STS/RAM setup itself is not the cost driver**; the main recurring cost is OSS request/traffic/storage usage. `AssumeRole` and RAM administration are not part of OSS request billing.

## 5. How to get an exact estimate

1. In Aliyun Billing Center, read the actual OSS prices for your region and billing mode.
2. Estimate your own factors:
   - `phone_foreground_hours_per_day × 1,800 × 30` GETs per phone;
   - `host_running_hours_per_day × 3,000 × 30` LIST requests;
   - `active_turns × observed_PUTs_per_turn` PUTs;
   - `stored_bytes / 1024³` GiB storage;
   - `downloaded_bytes / 1024³` GiB outbound traffic.
3. Multiply by the official unit prices and add any non-OSS charges.
