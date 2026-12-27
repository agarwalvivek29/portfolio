---
title: "Why we chose Quickwit"
subtitle: "One AI agent took down our log search. How we chose Quickwit, and how it works inside."
description: "How we picked a log store for more than 20 TB of logs a month: Quickwit compared with Loki, ClickHouse, Elasticsearch and CloudWatch, why Vector and Kafka sit in front, and how search on S3 works."
author: "Vivek Agarwal"
date: "2026-12-28"
tags: ["observability", "quickwit", "logging", "kafka", "sre"]
series: "aspora-observability-stack"
seriesPart: 3
cover: "../../assets/blog/observability/03-cover.png"
medium: "https://agarwalvivek29.medium.com/c2b0b0e7822b"
mediumDate: "2026-12-28T04:05:00Z"
---
One day in October, somebody's AI agent went looking for a single request ID in 30 days of logs. Two minutes later, most of our log search was down, for everyone.

The agent hadn't done anything strange. It had an ID, and it didn't know which service or which day to look in. That's how people use logs too. You're hunting for a transaction ID, a stack trace, or a string a customer read out over the phone. That one fact decided our whole log stack: **we needed a search engine, not a filing cabinet.** What we hadn't planned for was who would be doing most of the searching.

We write more than 20 TB of logs a month in production and keep them searchable for 10 years. At its peak, CloudWatch cost us around $20K a month. This post covers what we run instead: Vector and Kafka for collection, and Quickwit on S3 for storage and search. We cover how we chose it, what our engineers thought of the move, how those AI agents took it down, and what we gave up. The second half explains how a search engine can answer queries over data on S3 that it never fully downloads.

---

## TL;DR

- **We chose Quickwit** for logs: a real inverted index, stored as immutable files on S3 and searched by stateless nodes.
- **In front of it:** Vector collects and shapes logs, and managed Kafka buffers them. If the log store is slow, logs wait in Kafka, and our apps don't notice.
- **Why:** we search our logs by *content* (IDs, errors, stack traces), not just by label. That's exactly where an inverted index beats label-indexed chunk storage.
- **How it performs:** a typical search takes ~0.3s, and about 85% finish within a second. Zero restarts in 30 days. New logs are searchable in about 30 seconds.
- **What it costs:** around $4K a month for the log pipeline, plus S3, against ~$20K on CloudWatch at its peak.
- **What we gave up:**
  - logs can't be updated, and deletes are expensive.
  - freshness is slower than CloudWatch.
  - substring search inside a word works, but it's slow.
  - it's a younger project than the alternatives.
- **What we learned the hard way:** AI agents now do most of our log searching, and one wide search can use up every search node at once.

---

## The job, and the constraints

At Aspora the log store has to:
- **collect** container logs from every node, plus structured logs that applications send over OTLP.
- **search by content** across everything: a transaction ID, a request ID, a trace ID, an exception, an error string.
- **treat IDs as first-class fields.** We pull request, transaction and trace IDs out of request headers into every log line. That's what lets an engineer jump from a log to its trace and back ([Part 6](/blog/grafana-visualization-layer/)).
- **filter by label** (service, level, namespace), usually as a first step.
- **keep 10 years** of searchable history.
- **never block a producer.** A slow or broken backend must not slow down or drop logs at the source.

The constraints, narrowed from [Part 1](/blog/why-we-self-host-observability/):
- content search over more than 20 TB a month, with room to grow. We were designing for the next three years, so the solution had to work up to 250–300 TB a month.
- logs stay in the region they come from.
- cost well below CloudWatch.
- low operational load for one engineer.

We used the seven criteria from [Part 1](/blog/why-we-self-host-observability/). For logs, three matter most: how good search is, cost, and being able to run it in any region. We'd accept more parts to run if search was much better.

> **Worth knowing: the two questions you ask logs.**
> *"Show me errors from the payments service in the last hour"* is a **label filter**. You know where to look, and you want a window into one stream. *"Find anything, anywhere, that mentions `TXN-8841`"* is a **content search**. You don't know where to look yet. The first needs an index over a few labels. The second needs an index over *every word*. Which question your engineers ask most decides the whole architecture, and ours ask the second.

---

## Five architectures: where the data lives

Every log store makes the same choice somewhere: **how much to index at ingest, and where to keep it.** That one choice decides which searches are cheap and which are expensive.

| | What's indexed | Where data lives | How a search for `TXN-8841` is answered |
|---|---|---|---|
| **Loki** | Only labels (the stream's label set) | Compressed chunks + a small label index, on object storage | Labels narrow the search to streams. Then *every chunk* of those streams in the time range is downloaded, decompressed and scanned |
| **ClickHouse** | Columns, sorted by a key you choose. An inverted `text` index since 26.2 (GA, March 2026) | Column files in parts on local disk, or S3-backed | The sort key prunes blocks. With a `text` index, a dictionary lookup finds the matching rows. Without one, a bloom filter guesses or it scans |
| **Elasticsearch / OpenSearch** | Every word (Lucene inverted index) | Segments on local SSD, plus replica shards. Older data in a frozen tier on S3 (Enterprise licence for Elasticsearch, free in OpenSearch) | Term dictionary → postings, on every shard in parallel |
| **VictoriaLogs** | A bloom filter per block of each field. No inverted index | Columnar blocks on local disk. Object storage is still on the roadmap | Streams are filtered first. Then each block's bloom filter is asked "could this be here?", and only the "maybe" blocks are read |
| **Quickwit** | Every word (tantivy inverted index), plus columns for filtering | Immutable split files on S3. Searchers hold only caches | Prune splits by time, then byte-range reads: footer → term dictionary → postings → matching lines |

Read down the second column and a spectrum appears:
- **Loki** indexes almost nothing, so it's cheap to write and expensive to search by content.
- **Elasticsearch and Quickwit** index everything, so they're expensive to write and cheap to search.
- **ClickHouse and VictoriaLogs** sit in between. They're columnar engines that add probabilistic or (recently) inverted indexes on top.

Read the third column and the other axis appears: **replicated local disks, or object storage.**

> **Every log system pays for search. The only question is whether you pay at ingest or at query time, and on whose disks.**

## The comparison, by workload

| Workload | Loki | ClickHouse | ES / OpenSearch | VictoriaLogs | Quickwit | Edge |
|---|---|---|---|---|---|---|
| **Needle:** one transaction ID over 30 days | Scans every chunk of the matching streams | Fast *with* a `text` index. Otherwise, a bloom filter or a scan | Postings lookup per shard | Bloom check per block, reads the "maybes" | A few byte ranges per split | ES ≈ Quickwit ≈ ClickHouse ≫ Loki |
| **Label only:** errors from one service, last hour | Its best case | Sort-key pruning | Keyword postings | Stream filter | Term query per split | All fine |
| **Substring** inside a word | Regex over a scan | ngram tokenizer on the text index | Wildcard or ngram field (costly) | "May be quite slow" (its docs) | Works, but walks the whole term dictionary (slow) | ClickHouse, if you build for it |
| **Aggregation:** count by status per minute | CPU-heavy scans | Vectorised `GROUP BY`: its home turf | Column aggregations | `stats` over columns | Column aggregations, with limits | **ClickHouse** |
| **10 years of retention** | Object storage | Cheap if S3-backed | Replicated hot disk, or Enterprise frozen tier | Local disk, ×2 for HA | S3, no replicas | Loki ≈ Quickwit ≈ ClickHouse-on-S3 |
| **Freshness** (written → searchable) | Immediate | ~Immediate | ~1s | ~1s | Commit timeout (ours ~30s) | Everyone but Quickwit |
| **Live tail** | ✅ | ✅ (ClickStack) | UI polling | ✅ | ❌ | Loki, VictoriaLogs |
| **Deletes** (data-erasure requests) | Compactor-based | Lightweight deletes | `delete_by_query` | Async task | Rewrites whole splits. A few per day | ClickHouse, ES |

Which one is right depends on which rows describe your workload. Here's ours:

- **Most searches are for content:** transaction, request and trace IDs, exceptions, error strings. Often across days, sometimes weeks.
- **More than 20 TB a month, kept searchable for 10 years.**
- **~30 seconds of freshness is fine.** Nobody debugs a payment in the first half-minute.
- **Aggregations are modest**, and live tail and deletes are rare.
- **No in-house ClickHouse or Elasticsearch expertise**, and one engineer running everything.

> **Pick the engine whose cheap queries are the ones you run most.**

## Narrowing it down: five to one

**CloudWatch, the status quo, was out on cost.** There was nothing to run, but the bill peaked around $20K a month, and that was the bill we set out to remove.

### Round 1: no inverted index, no needle. Loki and VictoriaLogs drop out

Our most common search is a needle, and neither engine indexes every word. **Loki** answers needles by downloading and scanning chunks. Its blooms cover only structured metadata and are still experimental. **VictoriaLogs** asks a bloom filter per block, which is better. But it also stores data on local disk only, and its cluster mode shards without replicating. Ten years of 20 TB months on replicated local disks is the opposite of what we wanted.

The most relevant published head-to-head, Quickwit's own [**"Benchmarking Quickwit vs Loki"**](https://quickwit.io/blog/benchmarking-quickwit-loki), shows the size of that gap. One 16-vCPU machine, cloud storage, caches off, ~212 GB and 243 million lines:

| | Quickwit | Loki |
|---|---|---|
| Full-text search for one word | **0.6 s** (206 storage requests) | 9.3 s (14,821 requests) |
| Label-only query | 0.6 s | 1.0 s |
| Count by level, for lines containing that word | **0.4 s** | 565 s |
| Ingest time / CPU | 123 min / ~270 CPU-min | **55 min / ~151 CPU-min** |
| Storage used | 53 GiB | 55 GiB |

*All figures are Quickwit's.* It's **vendor-run**, it **predates Loki 3.x**, and it searched for a **common word, not a rare ID**. But the shape is what the architecture predicts. Quickwit is an order of magnitude faster on content and roughly even on labels. It uses about 80% more CPU at ingest, and the same storage.

*Loki would win* for a team whose searches are mostly label-scoped, or who live in live tail. *VictoriaLogs would win* at moderate volume and shorter retention, especially next to VictoriaMetrics. We'll watch its object-storage work closely.

### Round 2: a real index, but on whose disks? Elasticsearch and OpenSearch drop out

That left three engines with a real inverted index. **Elasticsearch** has the richest search of the lot, but it keeps its index on replicated hot SSD. At more than 20 TB a month for 10 years, that's the expensive way to store logs. The cheap S3 frozen tier needs an Enterprise licence. Shards, tiers and lifecycle policies are a job in themselves. *It would win* for search-heavy teams that need second-level freshness and mature deletes.

**OpenSearch** is the open-source fork, with the same index and free search over S3 snapshots. But recent logs still sit on the cluster's own disks, with shards, replicas and tiers to manage. We didn't want to spend our time on that, so we went with an engine built on S3. AWS will run OpenSearch for you, but at our volume it costs more than we wanted to pay. *It would win* for teams that already run it, or are happy to pay AWS to.

### Round 3: ClickHouse vs Quickwit

Both can keep data on S3 and both can answer a needle fast. **ClickHouse** is the more powerful engine, and it wins every analytics row. But I had only run ClickHouse briefly, and no one else on the team had run it at all. Building that skill wasn't a priority for a one-engineer platform. Its text index had only just become generally available, in March 2026, and I didn't look at it closely. **Quickwit** does the one thing we need most, out of the box, with stateless nodes and nothing to replicate.

Because our ingestion is standardised, ClickHouse stays a destination we could add later without touching a single service. *It would win* where logs are mainly analysed rather than searched, or on a team that already runs it.

## Why we chose Quickwit

1. **It indexes every word, and keeps the index on S3.** A content search reads a handful of small byte ranges instead of scanning whole chunks.
2. **Search nodes hold no state.** They scale up, scale down or get replaced without moving data. Storage costs what S3 costs, and nothing else.
3. **No replicas to pay for.** Durability comes from S3, not from keeping two or three copies of every index.
4. **Exactly-once from Kafka.** Each Kafka message is either in the index once or not there yet.
5. **Grafana-native, with an exit.** There's a Grafana datasource, an Elasticsearch-compatible API, and the data sits in an open format on S3.

Datadog acquired Quickwit in January 2025. The project moved to the Apache-2.0 licence soon after and is still releasing. Even so, the acquisition is a real roadmap risk for a component this central, so we planned for it. Our exit is standard. The data sits in S3, the API is Elasticsearch-compatible, and ingestion is open source and can point somewhere else tomorrow.

---

## How we run it

![How we run Quickwit: Vector sends logs to Kafka, indexers write to S3 and PostgreSQL, and searchers answer Grafana and the qw CLI](../../assets/blog/observability/03-how-we-run-it.png)

### Collection: Vector

**Vector** runs in two roles:
- an **agent** on every node, tailing container stdout.
- an **aggregator** that receives structured logs that applications send over OTLP. These arrive with their `trace_id` already attached.

We chose Vector over Fluent Bit and Fluentd for one reason: **VRL**, its typed, testable transform language. Our pipeline does real work before a log is stored:

- **Stitches multi-line records** (stack traces, banners) into one event.
- **Shapes every event:**
  - derives `service` and `level`.
  - parses JSON bodies.
  - lifts request, transaction and trace IDs to top-level fields, so they're searchable everywhere.
- **Drops noise:** health-check and probe lines. It matches whole path segments, so `/health` is dropped but `/healthcare` is kept.
- **Removes duplicates.** Some services send the same line twice, once through stdout and once through OTLP. We keep the richer OTLP copy.
- **Trims metadata.** Kubernetes labels and annotations were close to half of every log line's size. Keeping only an allowlist cut the average document by **31%**.

Each agent writes to Kafka through a **10 GiB on-disk buffer** that blocks when full rather than dropping. If Kafka slows down, Vector pauses reading for a while. It doesn't throw logs away. The limit is time: Kubernetes rotates old container logs off the node, so a very long pause can still lose some.

### Buffer: managed Kafka

Kafka sits between collection and indexing, so **producers never wait on the log store**. If indexing slows down, falls behind or restarts, logs pile up safely in Kafka and drain afterwards.

> **If it's in Kafka, it's safe, for as long as Kafka has room.**

That second half is a lesson too. In staging, Kafka's disks filled up again and again, on two clusters in a row. I'd guessed the size instead of working it out from how much we log and how long we keep it. We told Kafka to keep logs for less time, and hardly any space came back. Kafka only deletes a file once it has stopped writing to it, and ours could stay open for up to three days. We couldn't just add disk either, because AWS lets you grow it only once every six hours.

So check two settings, not one: how long you keep data, and how often Kafka starts a new file. And give it plenty of disk from the start. We ended up with 15 times our first guess.

We use **Amazon MSK** rather than running Kafka ourselves. It's the company standard, and none of us had run Kafka at scale. As a fintech, the last thing we want at 2am, when a payment service breaks, is to find that our observability broke with it.

### Storage and search: Quickwit

- **Indexers** consume from Kafka, build index **splits**, upload them to S3 and record them in the metastore.
- **The metastore** is PostgreSQL, running as a managed, multi-AZ database. It holds no logs, only metadata: which splits exist, the time range each one covers, and how far each Kafka partition has been indexed.
- **Searchers** are stateless and autoscale. Each has an **on-disk split cache** on a local volume, so hot ranges don't get fetched from S3 again.
- **Merges** combine small splits into bigger ones over the course of a week, so queries open fewer files.
- **The index is word-tokenised, with 10-year retention.** Every JSON field is indexed automatically. Timestamp, service and level are also stored as columns, for fast filtering and aggregation.
- **Search defaults** cover the message plus the request, transaction and requester ID fields, so pasting an ID into the search box just works.

## Moving our engineers over

At first, our engineers weren't happy. We moved staging first, and I hadn't sized Kafka properly. Its disks kept filling up, and one morning that stopped new logs for two to three hours. Quickwit wasn't the problem. But if you're an engineer looking for your logs, you don't care which part is broken. You only see that the old tool worked and the new one doesn't. They complained, and they were right.

> **Your engineers will judge the whole system by its weakest part. Size the boring parts first.**

Two things changed their minds.

**They could search every service at once.** In CloudWatch, each service had its own log group. You can query several groups together, but you have to pick them first. So you need to know which services to look in, and that's often the thing you're trying to find out. In practice, people checked one service at a time. In Quickwit, all our application logs are in one place. Paste a transaction ID, and you see what every service said about it.

**They got a command line.** I built a small CLI, `qw`, on top of Quickwit's search. You log in with your company account, and search from your terminal. So can your AI agent. [Part 6](/blog/grafana-visualization-layer/) shows how it works. Once it was out, the complaints stopped. Engineers still tell me how much they like it, including some who have left the company.

> **People don't move because the new tool is cheaper. They move when it does something the old one didn't.**

## Then the agents arrived

Within weeks, about **93% of all log searches came from `qw`**, and most of those were run by coding agents. Grafana was the other 7%.

Agents don't search like people. A person looks at the last hour, reads, and thinks. An agent asks for the last 30 days, sends several searches at the same time, and tries again if one fails. About 40% of `qw` searches covered a week or more. This wasn't one careless person, either. Almost everyone's agent did it.

And then log search started going down for a minute or two at a time, for everybody.

Here's what happened that day in October:

1. An agent searched 30 days for the *end* of a request ID, with a wildcard in front. The index can't help with that kind of search, so Quickwit had to look inside every file from those 30 days. Seconds later, a second person's agent sent another wide search.
2. Quickwit shares each search out across **all** the search nodes. That's what makes it fast. It also means that one heavy search reaches every node at the same moment.
3. By default, each node could work on 100 files at once. Memory went from about 5 GB to its 10 GB limit in under 30 seconds.
4. Nodes ran out of memory. Others were only busy, but they were too slow to answer their health check, so Kubernetes restarted them too.
5. They came back with empty caches, just as the agents were retrying. So it happened again.

More nodes wouldn't have fixed it. Each node had no real limit on how much work it accepted.

So we gave each one a limit: 16 files at a time instead of 100, a proper cap on memory, and a health check that's more patient with a busy node. Everything else waits in a queue. When we replayed real searches in staging, the old settings crashed at a bit under our normal production load. The new ones held at about four times that load.

We could have rejected the wide searches instead. We chose not to. An agent that gets an error tries again, which adds more work. And in the middle of an incident, a slow answer is much better than no answer.

It also took us weeks to notice. We had one alert for this, but it fired on every normal deploy too, so we'd learned to ignore it. Now we alert on the restarts themselves.

> **When one search reaches every node, more nodes won't save you. A limit on each node will.**

---

## How it performs

Quickwit has been in production for four and a half months. These numbers are from the last 30 days:

| | |
|---|---|
| **Volume** | More than 20 TB of logs a month |
| **Search latency** | Typical search ~0.3s, about 85% within a second |
| **Freshness** (log written → searchable) | p95 ~30 seconds |
| **Stability** | 0 restarts, 0 out-of-memory kills, 0 crash loops |
| **Search caches** | ~69% hit rate on split footers, ~78% on columns |
| **Retention** | 10 years, searchable |
| **Coverage** | nothing missing against CloudWatch. 0.0014% of documents rejected |

## What it costs

The log pipeline (Quickwit, Kafka, Vector and the metadata database) runs for around **$4K a month** across production and staging, plus S3. CloudWatch peaked at **around $20K a month**, and most of that spend is already gone.

Two things shape the bill:
- **S3 requests, not just S3 storage.** Before searchers had an on-disk cache, they re-fetched the same byte ranges again and again, and S3 read requests cost more than S3 storage did. The cache fixed that.
- **Retention.** We count the last three months of logs, the ones we actively query, as observability cost. We keep logs for 10 years because we're a regulated fintech, so storage beyond three months is a compliance cost and isn't in these numbers. Retention per log class is the next lever we'll pull.

## What we gave up

- **Append-only.** Logs can't be edited. Deletes, for example for data-erasure requests, are expensive batch jobs that can run a few times a day, not single-row operations.
- **Freshness.** A log becomes searchable in about 30 seconds, where CloudWatch took 5–15. Building a real search index takes a moment. For how we debug, it's been a fine trade.
- **Slow substring search.** The index splits on every punctuation character, so paths, `key=value` pairs, IDs and class names all search fast. A fragment in the middle of a longer word still works. But it has to scan the term dictionary instead of looking a word up, so it's far slower (Internals explains why). People rarely need it.
- **No live tail, and limited aggregations.** Date histograms only support fixed intervals, and bucket counts are capped. Heavy log analytics is ClickHouse's game, not Quickwit's.
- **More CPU at ingest.** Building a full index costs more than Loki's append-and-compress. Quickwit's own benchmark puts it at roughly 80% more CPU.
- **A younger project.** A smaller community than Elasticsearch or Loki, plus the roadmap risk after the acquisition.
- **PostgreSQL becomes critical.** If the metastore is down, new logs can't be published and searches can't list splits. That's exactly why we run it as a managed, multi-AZ database.

---

## If you're choosing too

1. **What do your engineers actually search for?** Mostly known labels → Loki is great and cheap. Mostly IDs, errors and strings → you want an inverted index.
2. **Where do you want to pay?** At ingest (index everything, fast search), or at query time (cheap ingest, scan on search)?
3. **Can you run the storage engine you pick?** ClickHouse and Elasticsearch are excellent, if someone on the team knows how to run them.
4. **Put a buffer in front of whatever you choose.** Kafka, ideally managed, turns every backend incident into a delay instead of data loss.
5. **Ask who will be searching.** If it's AI agents, set limits on each search node before you launch, and queue the extra work.
6. **Shape logs before you store them.** Lift IDs into fields, drop probe noise, trim metadata. Every byte you don't index is a byte you never pay to search.

---

*That's the decision, and you can stop here. The rest of this post is for the curious: how Quickwit works inside.*

## Internals

### The inverted index, from three log lines

Take three log lines:

```
doc 1: "payment failed for user u42: card declined"
doc 2: "login success for user u17"
doc 3: "payment retry succeeded for u42"
```

Split each one into words, then record, for every word, which documents contain it:

```
declined → [1]
payment  → [1, 3]
u42      → [1, 3]
user     → [1, 2]
...
```

That's an **inverted index**: word → documents, rather than document → words. To answer *"payment AND u42"*, you intersect two short lists, `[1, 3] ∩ [1, 3]`, and you're done. You don't read any log text until you fetch the matching lines.

### What counts as a word: tokenizing

Which searches are cheap is decided before anything is stored, by the **tokenizer**. Ours lowercases text and splits on every character that isn't a letter or a digit. So `GET /v1/payouts/TXN-8841?retry=true` becomes `get`, `v1`, `payouts`, `txn`, `8841`, `retry`, `true`.

That's why paths, `key=value` pairs, IDs and class names all search well. Each piece is a word in the dictionary, and the search box tokenizes your query the same way. Searching `TXN-8841` becomes a search for `txn` and `8841` together, so the ID matches however it's punctuated in the log.

### Why substring search works, but slowly

A search for a fragment *inside* a word, like `*8841*` to find `ABC88410`, does work. It's just a different kind of query.

The term dictionary is **sorted**, and stored in blocks with a small index of where each block starts. A whole word or a prefix (`txn*`) is cheap: jump to the right block and read a few KB. A fragment in the middle of a word gets no help from the sort order. The searcher has to read the field's *entire* term dictionary in every split in range. It tests every term against the pattern, then fetches postings for every term that matches.

On a field full of unique IDs, that dictionary is most of the index. So a substring search over a week can read far more from S3 than the needle search it looks like. That's the kind of search the agent sent that day.

> **Worth knowing:** a substring search isn't wrong, it's expensive. Search for the whole ID when you have it, and keep the time range short when you don't.

### From Kafka to searchable: why freshness is ~30 seconds

Each indexer runs a pipeline per Kafka partition:
1. **Read and parse** a batch of messages into documents.
2. **Index** them into an in-memory split.
3. **Commit** the split when it has been open for the **commit timeout** (ours is ~30 seconds) or reaches its target size.
4. **Upload** the finished split to S3.
5. **Publish** it in the metastore. Only now can it be searched.

Freshness is step 3. A shorter timeout means fresher logs but more, smaller splits. Every extra split is one more file that every search has to open, until a merge combines it with others. Thirty seconds is our trade between the two.

### A split, and why S3 makes it fast

Quickwit groups documents into **splits**. Each split is one immutable file on S3, holding a complete [tantivy](https://github.com/quickwit-oss/tantivy) index. (Tantivy is a Rust search library in the spirit of Lucene.) A split contains:
- **term dictionary:** every word, pointing into the postings.
- **postings:** for each word, the documents that contain it.
- **fast fields:** columns such as timestamp, level and service, for filters and aggregations.
- **doc store:** the original log lines, compressed.
- **hotcache (footer):** a tiny map of where everything else lives inside the file, less than 0.1% of the split.

The trick is **HTTP range requests**. S3 lets you fetch any byte range of an object. So a searcher opens a split by reading its tiny hotcache. Then it fetches *only* the slices of term dictionary, postings and doc store that the query needs.

> **Worth knowing: how little of a split a query touches.**
> Take a query like `service:api AND "declined"`. A searcher reads the footer (a few MB, and usually already cached) and the relevant slice of the term dictionary (tens of KB). Then it reads the postings for `declined` and `api` (tens of KB) and the matching log lines (tens of KB). Beyond the footer, that's roughly **200 KB out of a multi-GB split**, and the rest is never downloaded. Searchers read hundreds of splits this way in parallel. That's how a stateless node searches terabytes it doesn't store.

### How a search runs

1. **Prune.** The searcher that receives the query asks the metastore which splits could match, using each split's time range and tags. This usually cuts many thousands of splits to a few hundred.
2. **Fan out.** It spreads those splits across all searchers using **rendezvous hashing**, so the same split usually lands on the same searcher. That's what keeps each searcher's cache warm.
3. **Search.** Each searcher runs the query on its splits and returns only the top hits' *addresses* and any aggregation results. No log text yet.
4. **Fetch.** The first searcher merges those, picks the final top N, and only then fetches those N log lines from the doc stores.

Fetching text last is why a search that matches millions of lines but shows 100 stays cheap.

### Caches, and the S3 request bill

S3 charges for storage *and* for every request. Before our searchers had an on-disk cache, **S3 read requests cost us about three times as much as S3 storage.**

> **Worth knowing: why requests can outcost storage.**
> A search over 30 days might touch ~500 splits, at several range reads each: footer, dictionary, postings, docs. Call it 2,500 GETs. At $0.0004 per 1,000 GETs, that's a tenth of a cent. Now add Grafana panels refreshing every 30 seconds, all day, across a team. Storage is a flat rate per GB. Requests scale with how often you look. *(Illustrative arithmetic, not our exact traffic.)*

A searcher has four caches, from smallest to largest. The first three live in memory. The last is on disk.

| Cache | What it holds | Why it matters | Our hit rate |
|---|---|---|---|
| **Footer cache** | The hotcache of every recently opened split | Opening a split costs zero S3 requests instead of one | ~69% |
| **Fast-field cache** | Column data: timestamp, level, service | Filters, sorting and histograms skip S3 | ~78% |
| **Partial result cache** | One split's answer to one query | A dashboard refreshing the same query re-reads nothing from splits that haven't changed. Splits are immutable, so a cached answer never goes stale | ~4% |
| **Split cache (on disk)** | Whole split files, on a local volume | Hot time ranges are served from local disk with no S3 requests at all | ~10% |

The **split cache** is the one aimed at the S3 bill. The in-memory caches only remember the small pieces. Every term-dictionary block, postings list and doc-store block still came from S3, one GET each, every time. With the split cache:
- the first search that touches a split reads its byte ranges from S3 as usual. The searcher then **downloads the whole split to local disk in the background**.
- every later search on that split, from any query, reads locally.
- when the volume fills, the searcher evicts the least recently used splits first.

**Where it stands now: in staging, S3 requests went from over $1K a month to almost nothing. In production they cost around $200, about a third of what we pay for S3 storage.**

Because logs are immutable and searches cluster on recent hours, a modest volume can hold the splits people search most. The full history stays on S3, and only the part people actually look at sits on local disk.

**Rendezvous hashing is what makes all four work.** It sends the same split to the same searcher every time. Each searcher then caches *its* share of the splits instead of a little of everything. When a searcher is added or removed, only the splits that hashed to it move. Every other cache stays warm.

### Merges: fewer, bigger splits

Every search lists and opens every split that overlaps its time range, so the number of splits matters more than their size. A background **merge** process combines small splits into bigger ones over the course of a week. It works in tiers, so a split isn't rewritten over and over.

Fewer splits mean faster searches, fewer S3 requests and a lighter metastore. The metastore's load grows with the *number of splits*, not with the volume of logs.

### Exactly-once from Kafka

Step 5 above, publishing, is **one PostgreSQL transaction** that does two things together: marks the split searchable, and records the Kafka offsets it covers.

- If an indexer crashes before publishing, the split is simply never published, and the next indexer reads the same offsets again.
- If a replay tries to publish an overlapping range, the metastore rejects it.

So each Kafka message is indexed once. A duplicate created before Kafka, such as a retry from Vector, counts as a separate message and is indexed too.

### Retention is cheap, deletes are not

Both come from splits being immutable.
- **Retention** drops whole splits. Once a split's newest log is older than 10 years, the janitor deletes the file and its metastore row. No rewriting.
- **Deleting one log line** means rewriting every split that contains a match: download, rebuild without that line, upload, swap. A delete task over years of logs can rewrite a lot of data. That's why Quickwit suggests a few per day, not per second.

That's the right shape for logs, where expiring old data happens daily and erasure requests are rare.


---

## Next in the series

Logs tell you *what* happened. They don't tell you where the four seconds went across ten services. That's what traces are for, and **[Part 4](/blog/why-we-chose-tempo/)** is about how we keep all of them.
