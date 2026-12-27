---
title: "Why we chose Tempo"
subtitle: "We keep every trace, with no sampling. Here's the store that makes it affordable."
description: "How we picked a trace store: why we don't sample and don't index every span, how Tempo compares with the alternatives, how we run it on S3, and how it works inside."
author: "Vivek Agarwal"
date: "2026-12-28"
tags: ["observability", "tempo", "distributed-tracing", "opentelemetry", "sre"]
series: "aspora-observability-stack"
seriesPart: 4
cover: "../../assets/blog/observability/04-cover.png"
medium: "https://agarwalvivek29.medium.com/e7a142f932eb"
mediumDate: "2026-12-29T04:05:00Z"
---
One afternoon in November, an alert told us that transfers through one of our partners had stopped. They hadn't. Money was moving as usual.

The dashboards agreed with the alert, though. For 22 minutes, the request count of every service had dropped to almost zero. Then we opened Tempo, our trace store. The traces from those same minutes were there, from the same services that looked dead on the dashboard.

Nothing was wrong with Tempo. We build our request metrics from our traces, and that day we learned the catch: **a trace can arrive late, but a metric can't.**

We'd still make the same choice. Most tracing setups keep one request in ten, or one in a hundred, because storing them all is expensive. We don't sample, because in payments, the request you didn't keep is the one the customer calls about. So we needed a store that could take every request, at a price we could afford, and still find the one we're looking for.

This post covers how we chose Tempo over Jaeger, Elastic APM, SigNoz, Quickwit's own tracing and VictoriaTraces, how it performs, what happened in those 22 minutes, and what we gave up. The second half explains how Tempo finds one trace among billions of spans with almost no index.

---

## TL;DR

- **We chose Tempo in distributed mode:** no sampling, with traces stored on S3 for 30 days.
- **Why:** our engineers usually know where to look before they open a trace. So we pay for cheap storage and fast lookup by ID, not for an index on every span.
- **How it performs:** about 98% of lookups by trace ID finish within 1.5 seconds. Searches are slower: about half finish within 5 seconds.
- **What it costs:** around $1K a month in production. Only about $100 of that is S3 storage.
- **What we gave up:**
  - fast search on any tag.
  - long retention.
  - a ready-made APM product.
- **What we learned the hard way:** if you build metrics from traces, late spans are a problem. Tempo stores them, but it doesn't count them.

---

## The job, and the constraints

At Aspora the trace store has to:
- **take every span** from around 70 services.
- **find a trace by its ID**, fast.
- **find traces for an endpoint**, such as slow or failing calls to one route.
- **produce APM metrics:** request rate, errors and latency for each service, plus a map of which service calls which.
- **link to logs** in Grafana, in both directions.

The constraints, narrowed from [Part 1](/blog/why-we-self-host-observability/):
- no sampling.
- traces stay in the region they come from.
- storage cheap enough to make the first constraint affordable.
- low operational load for one engineer.
- OpenTelemetry in, so the backend stays replaceable.

## What we measured against

| Criterion | Weight for traces | Why |
|---|---|---|
| Cost at our scale | ●●● | We don't sample, so every extra cost per span is multiplied by all of them |
| Operational load | ●●● | One engineer runs the platform |
| Open standards & exit | ●●● | OpenTelemetry in, so we can send traces to two backends at once and switch |
| Scale headroom | ●● | Span volume grows with services and traffic |
| Deploy anywhere | ●● | Traces must stay in their region |
| Query experience | ● | We usually arrive with an ID or an endpoint. Search on any tag is rarely the first step |
| Durability & availability | ● | Losing a few recent traces is bad, but it isn't losing money or audit records |

The low weight on query experience surprises people. It comes from how our engineers reach a trace. There are two ways in, and we use both all the time:
- **From a metric.** An alert says one endpoint is returning errors. They go straight to that endpoint's traces, and each trace takes them to its logs.
- **From a log.** Something is wrong in a service, or an alert fires that they haven't seen before. They read the logs first. The error line carries a trace ID, and that opens the trace, with every other service involved.

More and more, the one looking is an AI agent, not a person. Agents are now a big user of our traces, and they take the same two routes. We've even started to automate parts of incident response with them, but that's a topic for another day.

Both routes start with something you already know. From a log, it's an ID, so it's a direct lookup. From a metric, it's a search, but a narrow one: one service, one endpoint, a short time. Metrics and logs do the wide searching. The trace explains.

> **We index for the questions we ask, not every question we could.**

---

## Two architectures: index every span, or find it by ID

Every trace store makes the same choice: **do you index what's inside each span, or only where each trace lives?**

![Two ways to store traces: index every span on fast disks, or group by trace ID on S3](../../assets/blog/observability/04-two-ways-to-store.png)

- **Index every span.** Any tag is quick to search. But the index grows with every span you keep, and it sits on fast disks, usually with replicas. If you don't sample, the index becomes the expensive part.
- **Find it by ID.** Spans go to object storage in large files, with a small filter that says which trace IDs a file might hold. Lookup by ID is quick. Search on anything else reads through the files.

Tempo was built around the second idea. Its [launch post](https://grafana.com/blog/announcing-grafana-tempo-a-massively-scalable-distributed-tracing-system/) asked why you'd pay to index your traces *and* your logs *and* your metrics, when the other two can already lead you to the trace. That's how we work too.

> **Worth knowing: what storing everything costs on S3.**
> Our 30 days of production traces take about 3.7 TB. S3 costs $0.023 per GB a month at US list prices, so that's about $85. The same data on cloud disks at $0.08 per GB, with one replica, is about $590 before you add an index. *(Illustrative arithmetic, not a benchmark.)*

## The comparison, by workload

This table comes from each tool's documentation, as of September 2026, not from tests of our own. I studied trace stores less deeply than metrics and logs. [Part 9](/blog/observability-stack-scorecard/) says what I'd do differently.

| Workload | Jaeger + Elasticsearch | SigNoz | Quickwit tracing | VictoriaTraces | Tempo |
|---|---|---|---|---|---|
| **One trace, by ID** | Fast | Fast | Fast | Fast | Fast |
| **Search on any tag** | Its best case. Every tag is indexed | Fast on ClickHouse | Fast. Every field is indexed | Scans columns, with filters | Scans files. Slower over long ranges |
| **Service metrics and map** | Needs extra parts | Built in | Not built in | Service map only | Built in |
| **In Grafana** | Built-in data source | Its own UI | Plugin, installed by hand | Through the Jaeger data source | Built-in data source, plus Traces Drilldown |
| **Where data lives** | Replicated disks | ClickHouse | S3 | Local disk | S3 |
| **What you run** | Jaeger and Elasticsearch | SigNoz and ClickHouse | Quickwit | VictoriaTraces | Tempo |

Almost every tool here is the right answer for somebody. Here's how we got to ours.

---

## Narrowing it down: six to one

### Round 1: the cost of a full index. Jaeger and Elastic APM drop out

**Jaeger** is the project most engineers think of first, and its tag search is excellent. For large production setups it stores spans in Elasticsearch, OpenSearch or Cassandra. Every tag is indexed, so at full volume we'd pay most for a search we rarely start with. Jaeger can show service metrics, but it needs a separate connector and a metrics store. *It would win* for teams that sample, or that already run Elasticsearch well.

**Elastic APM** has the strongest free-form search here, on the same kind of index and the same kind of cost. *It would win* for a team already on the Elastic stack.

### Round 2: one more thing to run, or one more UI. SigNoz and Quickwit tracing drop out

**SigNoz** is a complete product with a good UI. But that UI is tied to its own backend, and that backend is ClickHouse, which we had hardly any experience running. *It would win* for a team that wants one product and knows ClickHouse.

**Quickwit tracing** was the closest call, because we already run Quickwit and it also stores data on S3. We ruled it out on paper, without running it. It indexes every span, just like Jaeger with Elasticsearch. That's what we want for logs, because we search them by content. We rarely search traces that way, so why pay to index them? It also has a few gaps:
- it works as a storage backend for Jaeger, so the usual trace UI is Jaeger's, one more thing to run.
- it doesn't produce service metrics or a service map.
- it has no query language built for traces.
- its Grafana trace plugin has to be installed by hand.

*It would win* if tag search mattered more to us than service metrics.

### Round 3: VictoriaTraces vs Tempo

We already run VictoriaMetrics, so its sister project is the obvious question. **VictoriaTraces** is light and simple, and its team's own tests show it using less memory and CPU than Tempo. But it was still before version 1.0 when we chose. It also keeps data on local disk, and we wanted S3 to be the only place we look after. *It would win* for teams that prefer local disks and the fewest moving parts. We'll keep watching it.

## Why we chose Tempo

1. **It takes every trace without indexing every span.** S3 holds the traces, and there's no index cluster to run.
2. **It fits how we debug.** Metric to trace to logs, or log to trace, without leaving Grafana.
3. **There's no new UI to learn.** Our engineers already live in Grafana.
4. **APM metrics come with it.** Tempo turns spans into request, error and latency metrics for every service, and sends them to VictoriaMetrics ([Part 2](/blog/why-we-chose-victoriametrics/)).
5. **It takes open formats.** OpenTelemetry, Jaeger and Zipkin all work, so nothing upstream depends on Tempo.

> **Cheap storage is the reason we don't sample.**

---

## How we run it

![How we run Tempo: the OpenTelemetry Collector feeds distributors, ingesters and S3, and queriers answer Grafana](../../assets/blog/observability/04-how-we-run-it.png)

- **One way in.** Every trace goes through the OpenTelemetry Collector, which can send it to more than one backend. That's how we ran the old and new tools side by side.
- **Three ingesters, one in each zone.** Each trace is written to all three, and each keeps a write-ahead log on disk. Losing one loses nothing.
- **S3 for everything else.** Traces are kept for 30 days, then deleted.
- **No sampling.** We keep a trace for every request. The one limit is on size: a single trace can't grow past 5 MB, so one runaway trace can't slow down everyone else's.
- **Version 2.9.** Tempo 3.0 changes the design and needs Kafka in distributed mode. We treat it as a migration, not an upgrade. If you're starting today, read the 3.0 docs first.

## The 22 minutes when our metrics disappeared

So how can the traces be there and the metrics be gone?

Every span, the small steps that make up a trace, goes through the OpenTelemetry Collector on its way to Tempo. That afternoon there was a sudden spike in traffic, and the Collector ran out of CPU. It did the safe thing. It saved the spans to disk and sent them on when it could. So they weren't lost. They were a few minutes late.

Tempo does two jobs with each span, and being late only matters for one of them:

- **It stores the span.** A span carries its own start time, so it lands in the right place in its trace even if it's late.
- **It counts the span**, to make the request, error and latency metrics. Here Tempo uses the time the span *arrives*, not the time it happened. A late span would be counted in the wrong minute. So by default, Tempo doesn't count any span that's more than 30 seconds late.

During the spike, most spans were more than 30 seconds late. Tempo stored them and didn't count them. Every dashboard and alert built on those counts saw a system with no traffic. And we couldn't fill the gap in later, because the counting only happens once, as spans arrive.

We gave the Collector more CPU and let it add copies of itself when it's busy. We also added an alert that pages us when more than 2% of spans are too late to count. While testing the fix, we found one more default. If Tempo is down, the Collector gives up on a batch after five minutes of retrying, even when that batch is safe on disk. In a 14-minute test outage, that lost 7,600 spans. We removed the time limit.

If you build metrics from traces, I'd do three things:

1. **Watch for late spans, not only lost ones.** Late looks fine in the trace store, so nobody notices.
2. **When every service drops to zero at once, open the traces first.** If they're still coming in, the problem is in your pipeline, not your product.
3. **Check how long your Collector keeps retrying.** A queue on disk doesn't help if the data in it is thrown away after five minutes.

> **A trace can arrive late. A metric can't.**

---

## How it performs

Measured in production:

| | |
|---|---|
| **Lookup by trace ID** | About 80% within a second, 98% within 1.5 seconds |
| **Tag and endpoint search** | About a third within a second, half within 5 seconds, almost 90% within 10 |
| **Volume** | More than 25 billion spans a month |
| **Stored** | About 3.7 TB for 30 days |
| **Sampling** | None |

Both latencies cover seven days and are measured inside Tempo. Most of the ID lookups came from scripts, not people. Network time and Grafana's own drawing come on top. The gap between the first two rows shows the design: we made the lookup we depend on fast, and accepted a slower search.

## What it costs

We estimate production tracing at **around $1K a month**, from the CPU and memory it reserves at US list prices. S3 storage is only about $100 of that. The rest is compute: receiving spans, building files, merging them and answering queries.

So the traces themselves are cheap to keep. An indexed store would add the index on top, on fast disks, with extra copies. We didn't test what that would cost at our volume, but it's the bill we chose to avoid.

It also means longer retention is cheap. Doubling it to 60 days would add about $100 of storage, and give each lookup more files to check.

Not sampling is a choice that depends on scale. If we were many times bigger, we'd look at it again.

## What we gave up

- **Search reads files instead of an index.** Its cost grows with how much data and time you cover, not with how rare the match is. We limit one search to a 24-hour window, so a wide query can't slow everyone down.
- **Long retention.** After 30 days a trace is gone. Logs stay for years, so the record of what happened survives. The timing of each call doesn't.
- **Metrics that depend on timing.** Getting service metrics from traces is free and easy, but they're only right when spans arrive on time.
- **It isn't a ready-made APM.** We put Tempo, VictoriaMetrics and Grafana together ourselves, and built the dashboards.
- **No jump from a point on a metric chart to a trace.** That feature, exemplars, needs a metrics store that keeps them, and VictoriaMetrics doesn't. We go through the endpoint instead.
- **The licence is AGPL-3.0**, where Jaeger and Quickwit are Apache-2.0. We run it unmodified and only inside the company, so it doesn't affect us. Check with your legal team.

We accept these because opening a trace by its ID stays fast, and both routes end there. Coming from a metric, finding the right trace can take a few seconds first. We can live with that.

---

## If you're choosing too

1. **How do your engineers reach a trace?** From an ID in a log → find-by-ID is enough. From a failing endpoint → a scan is usually fine, if you keep the time range short. By searching any tag → you want an index.
2. **What does a missing trace cost you?** If it's one unanswered customer question about money, don't sample. If it's one data point among millions, sampling is fine.
3. **Put the trace ID in every log line first.** It helps with any backend, and it makes a simple trace store far more useful.
4. **Check what you'd have to run.** The trace store you see is often the small part. The database behind it is the real work.
5. **Building metrics from traces? Watch for late spans.** They'll be in your traces and missing from your metrics.

---

*That's the decision, and you can stop here. The rest of this post is for the curious: how Tempo works inside.*

## Internals

This is how version 2.9 works, the one we run.

### A trace is a parcel with a tracking number

A **span** is one piece of work: an HTTP call, a database query. It has a start time, a duration and some tags. A **trace** is every span from one request.

What ties them together is the **trace ID**. The first service creates it and passes it on in a header called `traceparent`. Each service scans the same number, like depots handling a parcel. No service knows the full route. The trace store puts it together later, by collecting every span with the same number.

### The write path: from span to S3

1. **Route.** A distributor hashes the trace ID to choose ingesters. The same ID always goes to the same place, so spans from different services meet there. We have three ingesters and keep three copies, so for now each one gets every trace. This starts to matter when you add more.
2. **Log.** Each ingester writes the spans to a log on disk. If it restarts, it replays that log.
3. **Build.** The ingester groups spans by trace, then packs many traces into one **block**.
4. **Flush.** Roughly every 30 minutes, the block goes to S3.

A block uses **Parquet**, a column format. All the service names sit together, then all the durations, and so on. A search for slow calls can read the duration column and skip the rest. Early versions of Tempo stored whole traces in rows, and could only look them up by ID. Columns are what made search possible.

### Finding one trace among billions of spans

There's no index from trace ID to file. So how does Tempo avoid reading every block? It asks each block a cheap question first.

Every block has a **bloom filter**, a small summary of the trace IDs inside. It can answer "definitely not here" or "maybe here". It's never wrong about "not here". It's sometimes wrong about "maybe".

> **Worth knowing: the arithmetic.**
> We have about 770 blocks. With a 1% false-alarm rate, a lookup opens the block that holds the trace, plus about 8 that don't. The other 760 or so are ruled out by a small filter, often already cached in memory. That's why a lookup takes about a second on a store with no central index.

Inside the right block, traces are sorted by ID. So Tempo can jump to the right section and read only that, not the whole file.

Traces from roughly the last half hour may not be on S3 yet, so queriers ask the ingesters at the same time.

### Why search is slower

A search such as this one has no ID to check against the filters:

```
{ resource.service.name = "payments" && span.http.route = "/v1/payouts" && duration > 2s }
```

Tempo takes every block in the time range, cuts the work into small jobs and spreads them over all the queriers. Each job reads only the columns it needs. That's much better than reading whole traces, but it's still a scan. Twice the time range is about twice the work.

So the best way to speed up a search is to narrow the time range. A failing metric already tells you when to look.

### Metrics from spans

Each span already holds a service, an operation, a duration and a status. The **metrics generator** reads spans as they arrive and counts them:
- **Request, error and latency metrics** for each service and operation.
- **A service map.** When a client span in one service matches a server span in another, that's one line on the map.

It writes both to VictoriaMetrics. This is the part that needs spans on time. The upside is that a service gets a dashboard as soon as it's traced, with no metrics code of its own.

The price is more time series. Ours come to about a quarter of a million. Every extra tag you add as a label multiplies that number, so we allow only a short list, such as database type and queue name.

### Merging and expiry

Small blocks mean more filters to check and more files to open. **Compactors** merge them into larger ones in the background, and remove most of the extra copies that the three ingesters wrote. They also delete blocks older than 30 days. As with our logs, expiring data means deleting whole files, so it's cheap.

### From a trace to its logs

Every log line carries its trace ID ([Part 3](/blog/why-we-chose-quickwit/)). So the link is one search. In Grafana, a click on a span runs this against Quickwit, from an hour before the span to an hour after:

```
trace_id:<the trace's ID>
```

It returns the logs of *every* service in that request, not just the one you clicked. This is where the two stores fit together. The log store indexes every word, so the trace store doesn't have to.

---

## Next in the series

A trace store is only as good as the traces that reach it. In **[Part 5](/blog/why-we-chose-odigos-ebpf-tracing/)** we explain how we traced around 70 services without changing their code, and how eBPF does it for Go.
