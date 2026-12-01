---
title: "Why we chose VictoriaMetrics"
subtitle: "Thanos vs Mimir vs VictoriaMetrics, compared by the work each one actually does — and why replication is not sharding."
description: "How we picked a metrics store for a one-engineer observability platform: Thanos, Mimir and VictoriaMetrics compared by workload, why VictoriaMetrics won, how we run it in cluster mode, and how its LSM storage engine works inside."
author: "Vivek Agarwal"
date: "2026-12-01"
tags: ["observability", "victoriametrics", "prometheus", "metrics", "sre"]
series: "aspora-observability-stack"
seriesPart: 2
---
Metrics are the signal that wakes someone up at 2am. When a payment corridor slows down or a queue starts backing up, a metric is usually the first thing that notices. That makes the metrics store the one component in the stack we can't afford to babysit, especially when one engineer runs the whole platform.

So we wanted three things from it:
- It scales out as we grow, without a redesign.
- It runs without a team of its own.
- Every PromQL dashboard and alert we already had keeps working, unchanged.

This post covers how we chose. We compared Thanos, Mimir and VictoriaMetrics by the work each one actually does, then explain why VictoriaMetrics won, how we run it, how it performs and what we gave up. The second half goes inside the engine, for anyone who wants to know *why* it behaves the way it does.

---

## TL;DR

- **We chose VictoriaMetrics in cluster mode:** 4 storage nodes, every series stored twice, 30-day retention.
- **Why:** our workload is where a disk-first engine beats a memory-first one: recent dashboards, constant alerting, deploy churn and 30-day ranges. It also has three binaries and zero dependencies, memory that stays flat as we grow, and full PromQL compatibility.
- **How it performs:** query p95 under a second, no gap when a storage node dies, and about 5× headroom on disk.
- **What we gave up:** the things Thanos and Mimir do best. That's object-storage durability, cheap multi-year retention, sharded heavy queries and real multi-tenancy.
- **The lesson that shaped the design:** replication is not sharding.

---

## The job, and the constraints

At Aspora the metrics store holds four kinds of data:
- **Infrastructure and application metrics:** Kubernetes, nodes, databases, queues, JVM and Go runtimes.
- **Business metrics:** payments processed, payouts pending, errors by corridor.
- **RED metrics from traces:** request rate, errors and duration, which Tempo derives from every span (Part 4).
- **Recording and alerting rules**, evaluated every 20 seconds.

Data arrives from **vmagent** (scraping `/metrics`), the **OpenTelemetry Collector** (runtime metrics) and **Tempo** (trace-derived metrics).

The constraints, narrowed from Part 1:
- **PromQL compatibility.**
- **Horizontal scale.**
- **No gap when a node is lost.**
- **Low operational load.**
- **It runs in any region we operate in.**

## What we measured against

We used the seven criteria from Part 1. For metrics, three of them dominate:

| Criterion | Weight for metrics | Why |
|---|---|---|
| Cost at our scale | ●●● | Metrics grow with maturity: every new label, service and business metric adds series |
| Operational load | ●●● | This is the signal that pages us, so it can't be fragile itself |
| Scale headroom | ●●● | Cardinality grows faster than traffic, with every new label and service |
| Query experience | ●● | Dashboards have to be fast, but our queries are mostly well-known shapes |
| Durability & availability | ●● | No gap on node loss. Losing a week of history in a disaster is survivable |
| Open standards & exit | ●● | PromQL, Prometheus remote-write, Grafana |
| Deploy anywhere | ●● | Every self-hosted option we looked at can run in any region |

---

## Three architectures: where the data lives

Plain Prometheus is where everyone starts, and where the other three came from. The real decision was between **Thanos, Mimir and VictoriaMetrics**. All three are horizontally scalable and Prometheus-compatible, and all three run in production at very large scale. What separates them is *where they put the data* while it's being written and queried.

```mermaid
flowchart TB
  subgraph T["Thanos — Prometheus-first, object storage bolted on"]
    direction LR
    TP["Prometheus ×2 (HA pair)<br/>recent 2h in RAM + WAL"] --> TSC[sidecar]
    TSC -- "every 2h: upload block" --> TS[("object storage")]
    TS --> TC[compactor<br/>merges + downsamples]
    TQF[query-frontend<br/>split + cache] --> TQ[querier<br/>dedupes HA replicas]
    TQ --> TSC
    TQ --> TSG[store-gateway<br/>+ caches] --> TS
  end
  subgraph M["Mimir — memory-first, object-storage-native"]
    direction LR
    MD[distributor] --> MI["ingesters ×3 replicas<br/>recent 2h in RAM + WAL"]
    MI -- "every 2h: cut block, upload" --> MS[("object storage")]
    MS --> MC[compactor<br/>merges + dedupes replicas]
    MQF[query-frontend<br/>split + shard + cache] --> MQ[queriers]
    MQ --> MI
    MQ --> MSG[store-gateway<br/>+ caches] --> MS
  end
  subgraph V["VictoriaMetrics — disk-first"]
    direction LR
    VI[vminsert] -- "hash → 2 nodes" --> VS[("vmstorage<br/>parts on local disk")]
    VSEL[vmselect<br/>fan-out + merge + cache] --> VS
  end
  %% invisible links stack the three architectures vertically instead of side by side
  T ~~~ M ~~~ V
```

**Thanos keeps Prometheus exactly as it is and adds object storage around it.**
- Each Prometheus, usually run as a high-availability pair, still holds the last two hours in its in-memory head.
- A **sidecar** uploads every two-hour block to object storage.
- The **compactor** merges blocks and **downsamples** them: to 5-minute resolution after about two days, and to 1-hour after about ten.
- A **querier** fans each query out to the sidecars for recent data and to **store-gateways** for older data in object storage. It then removes the duplicate samples from the HA pair.

**Mimir holds recent data in memory too, but centrally.**
- Its ingesters embed the same in-memory head design Prometheus uses: every active series has its own structure in RAM, backed by a write-ahead log.
- Each series is kept on three ingesters by default.
- Every two hours the ingesters cut a block and upload it to object storage. The compactor then merges blocks and removes the duplicate replica copies.
- A query goes to the **query-frontend**, which splits it by time range, shards it by series and caches the results. Queriers then read recent data from the ingesters, and older data from the **store-gateway** through its caches.

**VictoriaMetrics writes straight to disk.**
- `vminsert` hashes each series to its storage nodes.
- Each `vmstorage` node appends to small on-disk parts within about a second. There's no in-memory head per series and no two-hour block cycle.
- A query goes to `vmselect`, which asks every storage node in parallel, merges the answers and caches the result. Recent data comes from the operating system's page cache, and older data from local disk.

Everything else follows from that one difference:

> **Thanos and Mimir are memory-bound first. VictoriaMetrics is CPU-bound first.**

Thanos and Mimir keep a per-series head in memory, so RAM tracks *active series × replicas*: two per HA pair for Thanos, three by default for Mimir. VictoriaMetrics' RAM stays mostly flat, while its CPU tracks ingestion and merge work. That matters for cost. On Kubernetes, memory-heavy nodes are the expensive ones, and memory pressure is what gets pods killed.

## The comparison, by workload

A feature table tells you what a system *has*, not what happens when *your* query hits it. So here's how each engine handles the kinds of work a metrics store does all day.

| Workload | Thanos | Mimir | VictoriaMetrics | Edge |
|---|---|---|---|---|
| **Alert evaluation.** Short windows, every 20s | Local rules are fast but see one Prometheus; global rules take the full query path | Fans out to ingesters; tail grows with load | Fans out to storage nodes, reads page cache | **VictoriaMetrics** |
| **High churn.** New `pod` series every deploy | Head entry in *each* Prometheus of the HA pair | Head entry on *three* ingesters | Index entries on disk; RAM barely moves | **VictoriaMetrics** |
| **Cold range.** Last 30 days | Object storage; slow until caches warm | Same: store-gateway plus caches | Local disk. Predictable | **VictoriaMetrics** |
| **Heavy aggregation.** ~1M series over 7 days | Split by time; downsampling helps | Split by time *and* sharded by series | Parallel scan, one merge | **Mimir** |
| **Many tenants with hard limits** | Basic | First-class limits and isolation | Tenants, little isolation | **Mimir** |
| **Losing an availability zone** | Blocks already in object storage | Object storage + zone-aware replication | Needs a backup restore | **Mimir**, Thanos close |
| **Year-long history** | Cheap and downsampled | Cheap, full resolution | Bound by local disk | **Thanos** |
| **Existing Prometheus fleet** | Add a sidecar; replace nothing | Repoint remote-write | Repoint remote-write | **Thanos** |

Hot dashboards over the last few hours are fast on all three, so they don't separate anyone. The pattern:
- **Thanos wins where Prometheus already exists**, and for years of cheap, downsampled history.
- **Mimir wins on scale and durability:** sharded heavy queries, many tenants, surviving a zone loss.
- **VictoriaMetrics wins on efficiency and predictability:** alerting, churn, tail latency, resource use.

Which one is right depends on which rows describe your workload. Here's ours:

- **Dashboards** mostly look at the last 1–6 hours.
- **Alerts** evaluate short windows every 20 seconds, around the clock.
- **Our longest range is 30 days.** No year of high-resolution history.
- **Constant churn.** Services deploy many times a day, and every deploy mints new `pod` series.
- **One tenant**, and **one engineer** to run it.

> **Pick the engine whose strengths are the rows your workload lives in.**

## Narrowing it down: three to two to one

**Prometheus was never a finalist.** It's unbeatable on a single node, and *it would be our pick* for one cluster with modest cardinality. But every series lives in memory, HA means scraping everything twice, and sharding means splitting targets by hand.

### Thanos drops out

Thanos is the gentlest path *from* Prometheus: keep every server you run and add a sidecar. Its two winning rows, an existing fleet and year-long history, don't describe us. We had no Prometheus fleet to keep, and building one just to stack sidecars, queriers, store-gateways, a compactor and a ruler on top was the long way round. *It would win* for a company with dozens of Prometheus servers already running.

### Mimir vs VictoriaMetrics

That left the two strongest systems. Mimir is the most capable here at extreme scale, but its winning rows (sharded heavy queries, many tenants, zone loss) aren't where we live. Ours are alerting, churn and predictable 30-day reads, which are VictoriaMetrics' rows.

The architecture predicts what that costs: an in-memory head per series, times three replicas, should use far more RAM than appending to disk. The most-cited head-to-head, VictoriaMetrics' own [**"Grafana Mimir and VictoriaMetrics: performance tests"**](https://victoriametrics.com/blog/mimir-benchmark/), points the same way. Identical GKE nodes, 24 hours, ~5.5M active series, 360,000 samples/s and heavy churn:

| | VictoriaMetrics | Mimir |
|---|---|---|
| CPU (average) | ~13 cores | ~22 cores (~1.7×) |
| RAM (average) | ~40 GB | ~200 GB (~5×) |
| Disk after 24h | 49 GB | 369 GB local + 149 GB object storage |
| Query latency, p50 | 100–500 ms | 100–500 ms (slight edge to Mimir) |
| Query latency, p99 | ~20 s | ~47 s |
| At 5× load (29M series) | stable | not attempted: ingesters already at 80–90% memory |

*All figures are theirs; we did not re-run it.* Read it with its caveats: it's **run by one of the two vendors**, on **2022 versions**, with **3 replicas for Mimir vs 2**, a window **too short for Mimir's compaction**, and **only alert-style queries**, not the long range queries where Mimir shines. So we don't take "5× less RAM" as a law. We trust the *direction*, because it follows from the architecture.

*Mimir would win* with many isolated tenants, years of history, or aggregations across tens of millions of series.

## Why we chose VictoriaMetrics

1. **It fits our workload.** Our rows are its strongest rows.
2. **Its costs grow the way we grow.** RAM stays mostly flat; more load means more CPU and storage nodes, with no memory cliff.
3. **Three binaries, zero external dependencies.** Against Mimir's seven-plus components, object storage and caches, for a one-person platform fewer parts beats more features.
4. **Predictable queries.** Local disk and page cache, no cold object-storage reads.
5. **PromQL keeps working.** MetricsQL is a superset, so every dashboard and alert ported unchanged. The one difference to know: on short windows, MetricsQL's `rate()` doesn't extrapolate to the window edges, so results can differ slightly from Prometheus.

We're not alone in this choice. CRED wrote about moving their [database monitoring onto a VictoriaMetrics cluster](https://engineering.cred.club/scaling-pmm-a-decoupled-architecture-story-fa23ee022ef9) at over 10 million active series. Our story is a different shape: a small platform running every signal, not just one.

---

## How we run it

```mermaid
flowchart LR
  T["scrape targets<br/>(k8s, nodes, apps, DBs)"] --> VMA["vmagent<br/>durable disk queue"]
  OTC["OpenTelemetry Collector<br/>(app runtime metrics)"] --> INS
  TEMPO["Tempo metrics-generator<br/>(RED + service graph)"] --> INS
  VMA --> INS["vminsert ×2–6<br/>(autoscaled)"]
  INS --> S1[(vmstorage 1)]
  INS --> S2[(vmstorage 2)]
  INS --> S3[(vmstorage 3)]
  INS --> S4[(vmstorage 4)]
  S1 & S2 & S3 & S4 --> SEL["vmselect ×2–6<br/>(autoscaled)"]
  SEL --> GRAF[Grafana]
  SEL --> ALERT["vmalert → Alertmanager<br/>(Part 7)"]
```

The design choices that matter:

- **Cluster mode, from day one.** The insert and query tiers are stateless and autoscale from 2 to 6 replicas on CPU. Storage is a fixed set of 4 nodes.
- **Every series stored twice (replication factor 2).**
  - `vminsert` writes each series to two different storage nodes, so losing any one node loses nothing.
  - Disruption budgets and spreading across hosts and zones keep at most one node down at a time.
- **Deduplication at the storage layer.**
  - We set `-dedup.minScrapeInterval=30s` on both `vmstorage` and `vmselect`.
  - `vminsert` already routes every copy of a series to the same nodes, so duplicates meet there naturally. No extra coordination layer is needed.
- **Disks built for reads.**
  - Each storage node gets a 100 GiB gp3 volume provisioned at **8,000 IOPS**, on dedicated memory-optimised nodes.
  - gp3's default of **3,000 IOPS was not enough.** With no in-memory head, VictoriaMetrics serves almost everything from disk: ingestion flushes, background merges, index lookups and every query that misses the page cache.
  - So IOPS, not capacity, is the limit you hit first. We use about a fifth of each disk's space, but we pay for the extra IOPS.
- **Backups to S3.**
  - Every hour, each storage node sends an incremental snapshot to object storage.
  - That bounds data loss to about an hour, and a restore takes 30–60 minutes.
  - This is our answer to the one failure replication doesn't cover: losing a whole availability zone.

> **Size VictoriaMetrics disks for IOPS, not gigabytes.**

Alerting sits on the same stack: vmalert evaluates rules against the query tier, and Alertmanager routes them. We cover it in its own post (Part 7), along with the harder question of what watches the alerting itself.

### Replication is not sharding

With replication factor 2, every series lives on two nodes. Run exactly two storage nodes and *every* series lives on *both*. That's two full copies of the same data and no sharding at all. When one disk fills, the other fills at the same moment.

With four nodes and RF=2, each series lands on two of the four, chosen by hash. Data is genuinely spread out, capacity grows with every node you add, and you can still lose any one node without losing anything.

> **Replication is not sharding.** Two copies on two nodes is a mirror. Two copies on four nodes is a cluster.

---

## How it performs

| | |
|---|---|
| **Query latency** | p95 under 1 second |
| **Active series** | ~26,000 at a 20-second scrape interval |
| **Retention** | 30 days |
| **Disk used per storage node** | ~21 GiB of 100 GiB, about 5× headroom |
| **Losing one storage node** | no data loss, no gap in graphs |
| **Backup recovery target** | ≤1 hour of data lost, ~30–60 minutes to restore |

26,000 active series is not a big number, and we're not claiming it is. We sized for where we're going, not where we are. The same design takes several times this cardinality before a disk upgrade, and goes further by adding storage nodes.

## What it costs

On our staging cluster, VictoriaMetrics' compute costs about **$285 a month**. That covers the storage nodes, the insert and query tiers, and vmagent. Production has the same shape. Metrics are a small slice of the ~$9,000 a month the whole production stack costs, and the cost grows with storage nodes, not with every new series a team adds.

## What we gave up

Most of what we gave up is in the workload table: the rows where Thanos or Mimir win. That means object-storage durability, cheap multi-year retention, downsampling (Enterprise-only in VictoriaMetrics), and sharded heavy queries. Beyond those:

- **Open-core licensing.** The core is Apache-2.0, but some features (downsampling, managed backups) are commercial. We use the open-source tools and accept a little more scripting.
- **Multi-tenancy.** VictoriaMetrics has tenants, but not Mimir's per-tenant limits and isolation. We run a single tenant.
- **Scaling storage *down*.** Adding a storage node is easy. Removing one means moving its data off first, so we plan storage growth in one direction.

---

*If you only wanted the decision, you can stop here. The rest of this post is how VictoriaMetrics works inside, and why that explains the choices above.*

---

## Internals

### Labels multiply

A time series is a metric name plus a set of labels, with a stream of `(timestamp, value)` samples attached:

```
http_requests_total{service="payments", method="POST", route="/transfer", status="200"}
```

Change any one label value and you have a different series.

> **Worth knowing: cardinality is a product, not a sum.**
> 10 services × 4 methods × 50 routes × 5 status codes = **10,000 series** from one metric. Add a `pod` label with 20 values and it's 200,000. Add a `user_id` label and you've built a database of your users inside your metrics store. This is why a metrics server's memory, or a metrics bill, can explode without any change in traffic.

### How VictoriaMetrics writes: an LSM tree

VictoriaMetrics' storage engine is a **log-structured merge tree**, from the same family of designs as RocksDB, Cassandra and ClickHouse:

1. Incoming samples go into a **small shared in-memory buffer**, as flat rows. There's no per-series object.
2. About every second, the buffer is flushed to disk as a small, sorted, immutable **part**.
3. **Background merges** keep combining small parts into bigger ones. Bigger blocks compress better and read faster.
4. **Parts are never edited.** A merge writes a new part, then atomically deletes the old ones.

Think of it as a notebook you never erase. You only ever write new pages, and every so often someone staples small notebooks together into bigger volumes.

That immutability pays off in three ways:
- **Snapshots are nearly free.** A snapshot is just a set of hard links to the current parts.
- **Backups are cheap and incremental.** Only the parts that are new since the last backup get uploaded.
- **Compression is excellent.** Timestamps use delta-of-delta encoding, which is almost free at a fixed scrape interval. Values are XOR-encoded, and merges re-compress larger blocks down to below a byte per sample.

### Why it's fast without holding everything in memory

VictoriaMetrics' data lives in **files**. Linux caches recently read file blocks in otherwise unused RAM: the **page cache**. So a query that touches recent data and common labels is served at memory speed, even though VictoriaMetrics' own process never holds that data. The page cache grows and shrinks with free memory, isn't counted against the process, and survives a process restart.

Prometheus, Thanos and Mimir can't do this for recent data, because their in-memory head isn't a file yet. VictoriaMetrics flushes to disk within about a second. That moves the cost of hot data from "process memory I have to budget for" to "memory the kernel manages for me".

### The index is the disk

Each storage node holds two things:
- **the data:** compressed samples in parts;
- **the index** (`indexdb`): an inverted index from every `label=value` to the series that carry it. The index is itself an LSM mergeset.

The capacity math surprised us:

```
raw samples  ≈ active_series × (86,400 / scrape_interval) × retention_days × bytes_per_sample × RF
             ≈ 26,000 × 4,320 × 30 × ~0.5 B × 2
             ≈ 3.4 GB across the whole cluster

index        ≈ ~20 GiB per storage node
```

At our scale, the samples are tiny and the index dominates. The index grows with **churn**, the number of series that have ever existed within the retention window, not with how many samples you write.

> **At our scale, the index is the disk.** The capacity lever isn't scrape volume. It's how many new series you create.

VictoriaMetrics runs the index in two generations. When retention rolls over, it starts a fresh one and drops the old, which sheds the entries of series that churned away. Data is partitioned **by month**, so enforcing retention means deleting whole partitions. That's why cutting retention frees space almost instantly.

### What VictoriaMetrics doesn't solve

It buys you runway. It doesn't change the rules.

- **Cardinality still costs disk and index.** Every unique series leaves index entries until retention drops them.
- **Churn still costs CPU.** New series mean index inserts, which mean flushes and merges.
- **A bad query is still slow.** `{status=~".+"}` on a high-cardinality metric is expensive on any engine.
- **Bad label design is still bad label design.** Because process memory no longer warns you, the problems stay hidden longer. The alerts below are the replacement early warning.

---

## If you're choosing too

**Choosing a metrics store:**

1. **Do you already run a fleet of Prometheus servers?** → Look hard at Thanos.
2. **Do you need strong multi-tenancy, or heavy aggregations across tens of millions of series?** → Look hard at Mimir.
3. **Is operational simplicity your binding constraint, with churn and constant alerting?** → VictoriaMetrics.
4. **Is your cardinality modest, in one cluster?** → Plain Prometheus is fine. Don't over-build.
5. **Whatever you pick:** run **more storage nodes than your replication factor**, provision disk **IOPS** (not just size), and budget memory for the index, not the samples.

**The six alerts to set on day one:**

| Alert | What it catches |
|---|---|
| `vm_storage_is_read_only` | A storage node stopped accepting writes (usually a full disk) |
| `TooHighChurnRate` | New series are being created faster than normal, your early cardinality warning |
| `PersistentQueueIsDroppingData` | vmagent's buffer is full and it's discarding samples |
| `RowsRejectedOnIngestion` | Writes are being rejected (label limits, bad data) |
| `DiskRunsOutOfSpace` | Disk runway is short. Act before the read-only flag trips |
| Disk IOPS near the provisioned limit | Everything is served from disk, so this is where query latency and ingestion lag start. Watch it as closely as disk space |

---

## Next in the series

Metrics tell you *something* is wrong. Logs tell you *what*. In **Part 3** we compare Loki, ClickHouse, Elasticsearch and Quickwit for ~15 TB of logs a month. We explain why content search decided everything, why Kafka sits in front of the log store, and how Quickwit searches data on S3 that it never fully downloads.
