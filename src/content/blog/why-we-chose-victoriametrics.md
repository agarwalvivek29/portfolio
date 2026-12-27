---
title: "Why we chose VictoriaMetrics"
subtitle: "Thanos, Mimir and VictoriaMetrics are all good. Here's how we chose, and what we got wrong first."
description: "How we picked a metrics store: Thanos, Mimir and VictoriaMetrics compared by workload, how we run VictoriaMetrics in cluster mode, and how its storage engine works inside."
author: "Vivek Agarwal"
date: "2026-12-01"
updated: "2026-12-28"
tags: ["observability", "victoriametrics", "prometheus", "metrics", "sre"]
series: "aspora-observability-stack"
seriesPart: 2
cover: "../../assets/blog/observability/02-cover.png"
medium: "https://agarwalvivek29.medium.com/why-we-chose-victoriametrics-f87035d13a00"
---
Thanos, Mimir and VictoriaMetrics are all good at storing metrics. All three are open source, all three speak PromQL, and all three run at companies much bigger than ours. So comparing features didn't help us choose.

One question did: **where does each one keep your data?**

Thanos and Mimir keep the last couple of hours in memory, and move the rest to object storage. VictoriaMetrics writes everything to its own disks within seconds. That sounds like a small detail. But it decides how much memory you pay for, how many parts you have to run, and what breaks first as you grow.

For us, it pointed to VictoriaMetrics. This post covers why it won, what we got wrong while running it, how it performs and what we gave up. The second half goes inside the engine, for anyone who wants to know *why* it behaves the way it does.

---

## TL;DR

- **We chose VictoriaMetrics in cluster mode:** 3 storage nodes, every series stored twice, 90-day retention.
- **Why:** our workload is where a disk-first engine beats a memory-first one: recent dashboards, constant alerting, deploy churn and no need for years of history. It also has few parts, no outside dependencies, and memory that grows slowly as we grow.
- **How it performs:** query p95 under a second, and no gap when a storage node is replaced.
- **What we gave up:** the things Thanos and Mimir do best. That's object-storage durability, cheap multi-year retention, sharded heavy queries and real multi-tenancy.
- **What we learned the hard way:** two copies on two nodes is not sharding, and disk reads run out before disk space does.

---

## The job, and the constraints

At Aspora the metrics store holds four kinds of data:
- **Infrastructure and application metrics:** Kubernetes, nodes, databases, queues, JVM and Go runtimes.
- **Business metrics:** payments processed, payouts pending, errors by corridor.
- **RED metrics from traces:** request rate, errors and duration, which Tempo derives from every span ([Part 4](/blog/why-we-chose-tempo/)).
- **Recording and alerting rules**, evaluated every 20 seconds.

Data arrives from **vmagent** (scraping `/metrics`), the **OpenTelemetry Collector** (runtime metrics) and **Tempo** (trace-derived metrics).

We wanted three things from the store itself:
- It scales out as we grow, without a redesign.
- It runs without a team of its own.
- It speaks PromQL, so standard Prometheus exporters, dashboards and alert rules work without a rewrite.

We used the seven criteria from [Part 1](/blog/why-we-self-host-observability/). For metrics, three matter most: cost, operational load and room to grow. Query speed comes after those, because most of our queries are short and predictable.

---

## Three architectures: where the data lives

Plain Prometheus is where everyone starts, and where the other three came from. The real decision was between **Thanos, Mimir and VictoriaMetrics**. All three are horizontally scalable and Prometheus-compatible, and all three run in production at very large scale. What separates them is *where they put the data* while it's being written and queried.

**Thanos keeps Prometheus exactly as it is and adds object storage around it.**

![Inside Thanos: Prometheus and a sidecar write blocks to object storage, and queriers join recent and older data](../../assets/blog/observability/02-thanos.png)

- Each Prometheus, usually run as a high-availability pair, still holds the last two hours in its in-memory head.
- A **sidecar** uploads every two-hour block to object storage.
- The **compactor** merges blocks and **downsamples** them: to 5-minute resolution after about two days, and to 1-hour after about ten.
- A **querier** fans each query out to the sidecars for recent data and to **store-gateways** for older data in object storage. It then removes the duplicate samples from the HA pair.

**Mimir holds recent data in memory too, but centrally.**

![Inside Mimir: ingesters keep recent data in memory and write blocks to object storage, and queriers join both](../../assets/blog/observability/02-mimir.png)

- Its ingesters embed the same in-memory head design Prometheus uses: every active series has its own structure in RAM, backed by a write-ahead log.
- Mimir keeps each series on three ingesters by default. This is its classic architecture. Since version 3.0, the preferred design puts Kafka between the distributors and the ingesters, so incoming data is safe in Kafka first. Ingesters still hold recent series in memory.
- Every two hours the ingesters cut a block and upload it to object storage. The compactor then merges blocks and removes the duplicate replica copies.
- A query goes to the **query-frontend**, which splits it by time range, shards it by series and caches the results. Queriers then read recent data from the ingesters, and older data from the **store-gateway** through its caches.

**VictoriaMetrics writes straight to disk.**

![Inside VictoriaMetrics: vminsert writes to vmstorage on local disk, and vmselect reads from it](../../assets/blog/observability/02-victoriametrics.png)

- `vminsert` hashes each series to its storage nodes.
- Each `vmstorage` node writes new samples to small on-disk parts within about five seconds. There's no in-memory head per series and no two-hour block cycle.
- A query goes to `vmselect`, which asks every storage node in parallel, merges the answers and caches the result. Recent data comes from the operating system's page cache, and older data from local disk.

Everything else follows from that one difference:

> **Thanos and Mimir make you budget memory per series. VictoriaMetrics makes you budget disk reads.**

Thanos and Mimir keep a per-series head in memory, so RAM tracks *active series × replicas*. That's two replicas per HA pair for Thanos, and three by default for classic Mimir. VictoriaMetrics' RAM grows much more slowly. Its CPU tracks ingestion and merge work, and its disks do the rest. That matters for cost. On Kubernetes, memory-heavy nodes are the expensive ones, and memory pressure is what gets pods killed.

### Pick a store that forgives mistakes

So why would we rather budget disk reads than memory? Because of where we are as a company.

As we mature, our teams are going back and fixing their instrumentation properly for the first time. Business metrics have come into play too, so we now measure payments and payouts, not only servers. That's a lot of change at once, and mistakes are part of it. Sooner or later, someone adds a user ID or a transaction ID as a label, and one metric turns into a million.

If every series costs memory, that one metric can push the store out of memory. Then everyone's dashboards and alerts go with it. When the budget is disk, the same mistake usually hurts more slowly. Queries slow down and the disk fills faster, so there's time to find the metric and fix it.

We do have alerts for when active series blow up. But an alert only tells you about the mistake. It doesn't stop the damage. We want that alert to start a conversation with one team, not an outage for everyone.

We could have asked for approval on every new metric. But that slows down the exact habit we wanted to build. And if the stack falls over because of one team's mistake, people stop trusting it, and then they stop improving their metrics.

> **Teams will make mistakes while they get their metrics right. Pick the store that survives them.**

This isn't a free pass. A bad enough metric can still hurt VictoriaMetrics, and we'll get stricter about active series as our teams get better at this. But the choice still holds after that. A store that needs less memory for each series is cheaper to run when your metrics are clean, too.

## The comparison, by workload

A feature table tells you what a system *has*, not what happens when *your* query hits it. So here's how each engine handles the kinds of work a metrics store does all day.

| Workload | Thanos | Mimir | VictoriaMetrics | Edge |
|---|---|---|---|---|
| **Alert evaluation.** Short windows, every 20s | Local rules are fast but see one Prometheus. Global rules take the full query path | Fans out to ingesters. Tail latency grows with load | Fans out to storage nodes, reads page cache | **VictoriaMetrics** |
| **High churn.** New `pod` series every deploy | Head entry in *each* Prometheus of the HA pair | Head entry on *three* ingesters | Index entries on disk. RAM barely moves | **VictoriaMetrics** |
| **Cold range.** Last 30 days | Object storage. Slow until caches warm | Same: store-gateway plus caches | Local disk. Predictable | **VictoriaMetrics** |
| **Heavy aggregation.** ~1M series over 7 days | Split by time. Downsampling helps | Split by time *and* sharded by series | Parallel scan, one merge | **Mimir** |
| **Many tenants with hard limits** | Basic | First-class limits and isolation | Tenants, little isolation | **Mimir** |
| **Losing an availability zone** | Blocks already in object storage | Object storage + zone-aware replication | Survives one zone if nodes and copies span three. The vendor recommends one cluster per zone | **Mimir**, Thanos close |
| **Year-long history** | Cheap and downsampled | Cheap, full resolution | Bound by local disk | **Thanos** |
| **Existing Prometheus fleet** | Add a sidecar. Replace nothing | Repoint remote-write | Repoint remote-write | **Thanos** |

Hot dashboards over the last few hours are fast on all three, so they don't separate anyone. Which one is right depends on which rows describe your workload. Here's ours:

- **Dashboards** mostly look at the last 1–6 hours.
- **Alerts** evaluate short windows every 20 seconds, around the clock.
- **We keep 90 days of history.** No year of high-resolution history.
- **Constant churn.** Services deploy many times a day, and every deploy mints new `pod` series.
- **One tenant**, and **one engineer** to run it.

> **Pick the engine whose strengths are the rows your workload lives in.**

## Narrowing it down: three to two to one

**Prometheus was never a finalist.** It's unbeatable on a single node, and *it would be our pick* for one cluster with modest cardinality. But every series lives in memory, HA means scraping everything twice, and sharding means splitting targets by hand.

### Thanos drops out

Thanos is the gentlest path *from* Prometheus: keep every server you run and add a sidecar. Its two winning rows, an existing fleet and year-long history, don't describe us. We had no Prometheus servers to keep. Thanos can also work without them, because its Receive component accepts metrics directly. But Receive is built on Prometheus' own storage engine, so recent data is back in memory. And we'd still run queriers, store-gateways, a compactor and a ruler. *It would win* for a company with dozens of Prometheus servers already running.

### Mimir vs VictoriaMetrics

I should be clear about how we decided. I had tried Thanos and Mimir on my own machine, to learn how they work. I didn't run either one with our data. This was a choice based on design, documentation and other people's tests.

That left the two strongest systems. Mimir is the most capable here at extreme scale, but its winning rows (sharded heavy queries, many tenants, zone loss) aren't where we live. Ours are alerting, churn and predictable reads from local disk, which are VictoriaMetrics' rows.

The architecture predicts what that costs: an in-memory head per series, times three replicas, should use far more RAM than appending to disk. The most-cited head-to-head, VictoriaMetrics' own [**"Grafana Mimir and VictoriaMetrics: performance tests"**](https://victoriametrics.com/blog/mimir-benchmark/), points the same way. Identical GKE nodes, 24 hours, ~5.5M active series, 360,000 samples/s and heavy churn:

| | VictoriaMetrics | Mimir |
|---|---|---|
| CPU (average) | ~13 cores | ~22 cores (~1.7×) |
| RAM (average) | ~40 GB | ~200 GB (~5×) |
| Disk after 24h | 49 GB | 369 GB local + 149 GB object storage |
| Query latency, p50 | 100–500 ms | 100–500 ms (slight edge to Mimir) |
| Query latency, p99 at its worst | ~20 s | ~47 s |
| At 5× load (29M series, 3 hours) | kept running, but queries got much slower | not attempted: ingesters already at 80–90% memory |

*All figures are theirs. We did not re-run it.* Read it with its caveats. It's **run by one of the two vendors**, on **2022 versions**, with **3 replicas for Mimir vs 2**. The window is **too short for Mimir's compaction**. It has **only alert-style queries**, not the long range queries where Mimir shines. So we don't take "5× less RAM" as a law. We trust the *direction*, because it follows from the architecture.

*Mimir would win* with many isolated tenants, years of history, or teams that often run heavy queries across a very large number of series.

## Why we chose VictoriaMetrics

1. **It fits our workload.** Our rows are its strongest rows.
2. **Few parts.** Its cluster is three services with no outside dependencies. Mimir needs seven or more, plus object storage and caches. For a one-person platform, fewer parts beats more features.
3. **It works with everything that speaks PromQL.** Its own language, MetricsQL, is close to a superset. The one difference to know: on short windows, its `rate()` doesn't extrapolate to the window edges, so results can differ slightly from Prometheus.

We're not alone in this choice. CRED wrote about moving their [database monitoring onto a VictoriaMetrics cluster](https://engineering.cred.club/scaling-pmm-a-decoupled-architecture-story-fa23ee022ef9) at over 10 million active series. Our story is a different shape: a small platform running every signal, not just one.

---

## How we run it

![How we run VictoriaMetrics: three sources write through vminsert to three storage nodes, with separate vmselect pools for people and alerts](../../assets/blog/observability/02-how-we-run-it.png)

The design choices that matter:

- **Cluster mode, from day one.** The insert and query tiers are stateless, so they scale by adding replicas. We run three of each, plus two query nodes reserved for alerting. Storage is a fixed set of 3 nodes.
- **Every series stored twice (replication factor 2).**
  - `vminsert` writes each series to two different storage nodes, so losing any one node loses nothing.
  - Disruption budgets and spreading across hosts and zones keep at most one node down at a time.
- **Deduplication at query time.**
  - We set `-dedup.minScrapeInterval=30s` on both `vmstorage` and `vmselect`.
  - `vminsert` writes the two copies to different nodes. When you run a query, `vmselect` reads both and removes the duplicate.
- **Disks and memory sized for reads.**
  - Each storage node gets a 200 GiB gp3 volume provisioned at **8,000 IOPS**, on dedicated servers with plenty of memory. The next section explains why.
  - The disks are now about 80% full, so space is the next thing to watch.
- **Backups to S3.**
  - Every hour, each storage node sends an incremental snapshot to object storage.
  - If we ever need a restore, we lose about 30 minutes of data on average and an hour at worst. The restore takes 30–60 minutes. We accept both.
  - VictoriaMetrics recommends a separate cluster in each availability zone. We chose not to pay for that right now. Our three storage nodes sit in three different zones, so losing one zone still leaves a copy of every series. Backups cover anything worse.

Alerting sits on the same stack: vmalert evaluates rules against the query tier, and Alertmanager routes them. We cover it in [Part 7](/blog/alerts-worth-waking-up-for/). [Part 8](/blog/who-watches-the-watchers/) takes the harder question of what watches the alerting itself.

## Two things we got wrong first

### We thought two copies on two nodes was a cluster

Our first setup was simple: two storage nodes, and two copies of everything. The thinking was simple too. Don't put everything on one disk. Don't keep only one copy.

Then one day, every metrics dashboard in staging went blank. The first report said Tempo was down, because the dashboard that people noticed showed data that came from traces. Tempo was fine. Both metrics disks were full.

With two nodes and two copies, *every* series lives on *both* nodes. That's the same data twice, so two 50 GB disks held 50 GB. And they filled up at the same moment. VictoriaMetrics then did the safe thing and stopped accepting writes. No alert told us, because we hadn't written one yet.

Our main production cluster runs three nodes with two copies. Each series lands on two of the three, chosen by hash. The data is spread out, capacity grows with each node you add, and you can still lose any one node.

> **Two copies on two nodes is a mirror. Two copies on three nodes is a cluster.**

### We sized disks by space, not by reads

I had just finished a new dashboard for staging. I shared it in our engineering channel, and around 25 people opened it at once.

It fell over. Graphs took 10 to 30 seconds to load, and some never did. My queries were bad, but that wasn't the interesting part. The metrics servers were barely using their CPU. They weren't busy. They were waiting.

Slow queries with an idle CPU usually mean one thing: the disk can't keep up. We found three limits, one behind the other:

1. **The disk's own limit.** A standard gp3 disk gives you 3,000 reads and writes a second. VictoriaMetrics needs them for new data, for background merges, for index lookups, and for every query that isn't already in memory. We raised the limit, and let more queries run at once. Together, that removed about 90% of the slowness.
2. **The server's limit.** One node still struggled. Every AWS server has its own cap on how fast it can talk to its disks, whatever you pay for the disk. Smaller servers can go above it only for a short time, and ours had used that up.
3. **The real cause: not enough memory for the index.** Each node's index was about 20 GB, but only about 2.4 GB of it could be kept in memory. So most index lookups went to the disk.

So the lasting fix wasn't a faster disk. It was servers with more memory, which gave each node about four times the cache. Reads that come from memory never reach the disk. The slow queries went away.

> **An idle CPU and a slow query? Look at the disk. Then ask why you're reading from it at all.**

---

## How it performs

| | |
|---|---|
| **Query latency** | p95 under 1 second |
| **Active series** | ~1.4 million at a 20-second scrape interval |
| **Retention** | 90 days |
| **Disk used per storage node** | ~155 GiB of 200 GiB, about 80% full |
| **Replacing a storage node** | no gap in graphs |
| **Backup recovery target** | ≤1 hour of data lost, ~30–60 minutes to restore |

1.4 million active series is a mid-sized setup, not a giant one.

We know that node replacement works because it happens all the time. AWS replaces our servers every couple of weeks, one at a time, and nobody notices. Those are planned replacements, though. In a sudden failure, the other two nodes would each take about half as much again in writes until the third comes back.

**Growing has a catch.** VictoriaMetrics doesn't move old data when you add a storage node. The new node only takes its share of *new* data. So when disks are 80% full, the quick fix is a bigger disk. A new node helps slowly, as old data expires.

## What it costs

Around **$1.5K a month** for metrics, across production and staging. [Part 9](/blog/observability-stack-scorecard/) shows how that compares with everything else. The cost grows with storage nodes, not with every new series a team adds.

## What we gave up

Most of what we gave up is in the workload table: the rows where Thanos or Mimir win. That means object-storage durability, cheap multi-year retention, downsampling (Enterprise-only in VictoriaMetrics), and sharded heavy queries. Beyond those:

- **Open-core licensing.** The core is Apache-2.0, but some features (downsampling, managed backups) are commercial. We use the open-source tools and accept a little more scripting.
- **Multi-tenancy.** VictoriaMetrics has tenants, but not Mimir's per-tenant limits and isolation. We run a single tenant.
- **Scaling storage *down*.** Adding a storage node is easy. Removing one means moving its data off first, so we plan storage growth in one direction.

---

## If you're choosing too

**Choosing a metrics store:**

1. **Do you already run a fleet of Prometheus servers?** → Look hard at Thanos.
2. **Do you need strong multi-tenancy, or often run heavy queries across a very large number of series?** → Look hard at Mimir.
3. **Is operational simplicity your binding constraint, with churn and constant alerting?** → VictoriaMetrics.
4. **Is your cardinality modest, in one cluster?** → Plain Prometheus is fine. Don't over-build.
5. **Whatever you pick:** run **more storage nodes than your replication factor**. VictoriaMetrics needs at least 2N-1 nodes to keep N copies when nodes fail: three nodes for two copies, five for three. Provision disk **IOPS** (not just size). Give the index enough memory, so that common lookups don't reach the disk.

**Before you go live, set three alerts:** disk space running out, a storage node that has stopped accepting writes (`vm_storage_is_read_only == 1`), and disk reads close to their limit. We learned the first two from a blank dashboard and the third from a slow one. [Part 8](/blog/who-watches-the-watchers/) covers the rest.

---

*That's the decision, and you can stop here. The rest of this post is for the curious: how VictoriaMetrics works inside, and why that explains the choices above.*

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
2. New samples become searchable within about a second. At least every five seconds, VictoriaMetrics flushes them to disk as a small, sorted, immutable **part**.
3. **Background merges** keep combining small parts into bigger ones. Bigger blocks compress better and read faster.
4. **Parts are never edited.** A merge writes a new part, then atomically deletes the old ones.

Think of it as a notebook you never erase. You only ever write new pages, and every so often someone staples small notebooks together into bigger volumes.

That immutability pays off in three ways:
- **Snapshots are nearly free.** A snapshot is just a set of hard links to the current parts.
- **Backups are cheap and incremental.** Only the parts that are new since the last backup get uploaded.
- **Compression is excellent.** Timestamps use delta-of-delta encoding, which is almost free at a fixed scrape interval. Values are stored as integers, delta-encoded and then compressed with ZSTD, and merges re-compress larger blocks down to below a byte per sample.

### Why it's fast without holding everything in memory

VictoriaMetrics' data lives in **files**. Linux caches recently read file blocks in otherwise unused RAM: the **page cache**. So a query that touches recent data and common labels is served at memory speed, even though VictoriaMetrics' own process never holds that data. The page cache grows and shrinks with free memory. In Kubernetes it does count towards the container's memory, but the kernel can take it back when memory runs short.

Prometheus, Thanos and Mimir can only do part of this for recent data. They [move full chunks to disk](https://grafana.com/blog/new-in-prometheus-v2-19-0-memory-mapping-of-full-chunks-of-the-head-block-reduces-memory-usage-by-as-much-as-40/) too, but every active series, its labels and its newest chunk stay in the process's own memory. VictoriaMetrics flushes to disk within about five seconds. That moves the cost of hot data from "process memory I have to budget for" to "memory the kernel manages for me".

### What fills the disk

Each storage node holds two things:
- **the data:** compressed samples in parts.
- **the index** (`indexdb`): an inverted index from every `label=value` to the series that carry it. The index is itself an LSM mergeset.

Here is the capacity math for our cluster:

```
raw samples  ≈ active_series × (86,400 / dedup_interval) × retention_days × bytes_per_sample × RF
             ≈ 1.4M × 2,880 × 90 × ~0.55 B × 2
             ≈ 400 GB across the cluster, or ~125 GiB per node

measured     ≈ ~110 GiB of samples + ~45 GiB of index per node
```

We scrape every 20 seconds, but 30-second deduplication keeps one sample per window, which is 2,880 a day. The measured figure is a little lower because we had fewer active series three months ago. Samples take about 70% of the space, and the index about 30%.

The two grow for different reasons. Samples grow with active series and retention. The index grows with **churn**, the number of series that have ever existed within the retention window, not with how many samples you write. We create more than a million new series a day on average, about as many as are active at any one time.

> **Samples fill most of the disk. Churn fills the rest.** Deduplication shrinks the samples, but it does nothing for the index.

VictoriaMetrics partitions data **by month**, and since v1.133 each partition carries its own index. Enforcing retention means deleting whole months, index included, so series that churned away disappear with them. It also means that you can hold up to a month more than your retention setting. For 90 days, plan disk space for about 120.

### What VictoriaMetrics doesn't solve

It buys you runway. It doesn't change the rules.

- **Cardinality still costs disk and index.** Every unique series leaves index entries until retention drops them.
- **Churn still costs CPU.** New series mean index inserts, which mean flushes and merges.
- **A bad query is still slow.** `{status=~".+"}` on a high-cardinality metric is expensive on any engine.
- **Bad label design is still bad label design.** Because process memory no longer warns you, the problems stay hidden longer. Alerts have to be the early warning instead.


---

## Next in the series

Metrics tell you *something* is wrong. Logs tell you *what*. **[Part 3](/blog/why-we-chose-quickwit/)** is about how we chose our log store, and the day an AI agent took it down.
