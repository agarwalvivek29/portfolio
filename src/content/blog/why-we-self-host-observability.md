---
title: "Why we self-host observability"
subtitle: "From ~$21k a month on Datadog and CloudWatch to ~$9k for metrics, logs and every single trace — and the constraints that decided it."
description: "Why Aspora, a multi-country fintech, moved off Datadog to a self-hosted observability stack (VictoriaMetrics, Quickwit, Tempo, Odigos, Grafana): data residency, 100% of traces, a bill that doesn't punish maturity, and the 7 criteria we judged every tool against."
author: "Vivek Agarwal"
date: "2026-12-01"
tags: ["observability", "opentelemetry", "datadog", "self-hosting", "sre"]
series: "aspora-observability-stack"
seriesPart: 1
---
When someone sends money home, they don't care about our dashboards. They care that it arrives — and when it doesn't, we need to know why before they do.

For a long time, knowing why got more expensive every month. Not because we were wasteful, but because we were getting better at it: every new dashboard, metric and instrumented service added to the bill. In production we were paying about **$21,000 a month** across Datadog (metrics and APM) and CloudWatch (logs). A one-month trial of moving our logs into Datadog cost about **$70,000** on its own.

Today our entire production observability stack — metrics, logs, traces and alerting, around 15 TB of logs a month, every single trace kept — runs for about **$9,000 a month**. It is built and run by one engineer: me.

This post is the first in a series about that stack. It covers why we decided to own our observability, the constraints that shaped every decision after that, and the scorecard we judged every tool against. The rest of the series goes one component at a time: what we picked, what we compared it to, how it performs, and how it works inside.

---

## TL;DR

- **Where we were:** Datadog for metrics and APM (~$10k/month), CloudWatch for logs (~$11k/month). Moving logs to Datadog would have taken us to ~$80k/month.
- **Where we are:** VictoriaMetrics, Quickwit, Tempo and Grafana, fed by open-source instrumentation (Odigos, the OpenTelemetry Collector, Vector, vmagent). About **$9k/month in production, ~57% less than before**.
- **What we gained:** 100% of traces, data that stays in its own region, one place to look, and a bill that no longer grows with every metric we add.
- **What we gave up:** we now own the pager for our own observability.
- **The idea that made it possible:** we migrated *ingestion* and *backends* as two separate fronts. Once ingestion speaks open standards, a backend is a detail you can swap without a single service owner noticing.

---

## Where we started

A year ago, observability at Aspora looked like it does at a lot of growing companies. It was a patchwork that worked well enough until you looked at the bill or had an incident that crossed three services.

- **Metrics and APM** lived in Datadog.
- **Logs** lived in CloudWatch.
- **Getting from a metric to its trace to its logs** was a manual job: copy an ID from one tab, paste it into another, adjust the time range, repeat.

None of these tools was bad. Datadog in particular is an excellent product. The problem was the shape of the whole thing, and where that shape was heading.

## The constraints

Before we looked at a single tool, we wrote down what any solution had to satisfy. These constraints did more to decide our stack than any benchmark.

### 1. Data has to stay where it belongs

Aspora operates in India, the UK and the UAE, and is expanding into markets where some data can't leave the country, some without an AWS region. SaaS vendors send telemetry to *their* infrastructure, in *their* regions, which some of our businesses aren't allowed to do. We found no managed vendor that would run inside our own cloud accounts, in any region we choose.

### 2. We need to see everything

Most tracing setups keep a sample, one request in ten or one in a hundred, because storing everything is expensive. On Datadog, a hundred customer requests would leave behind a trace for maybe ten or twenty of them.

For a payments company that trade is backwards. The request you didn't keep is exactly the one the customer calls about. We wanted **100% of traces**, and we wanted keeping them to be cheap.

### 3. The bill shouldn't punish us for getting better

Per-unit pricing is fair on paper. In practice, the bill follows how *mature* your observability is, not how big your business is.

Custom metrics are the clearest example. At list price they cost roughly $5 per hundred a month, and every unique combination of labels counts as a separate metric. At one point a single misconfigured collector in staging reported around 400,000 custom metrics a day. Our adoption of business and custom metrics was only just starting. Every team that did the right thing and instrumented its service would have made the bill bigger.

> **In a per-unit model, the only lever you have is to look at less.**

We didn't want to look at less.

### 4. One place to look

An incident rarely stays inside one signal. An alert fires on a metric; the explanation is in a log; the cause is three services upstream in a trace. We wanted a single interface where you can move between all three, in both directions, without copying IDs between tabs.

### 5. A lean team has to be able to run it

This is the constraint people underestimate. The real price of self-hosting is the **total cost of ownership (TCO)**: the bill, plus the engineering time to run, upgrade and debug the stack. I would be running it alongside everything else I do, so *operational load* was a first-class requirement. Every component had to earn its place: few moving parts, few dependencies, nothing that needs its own on-call. Where we could, we kept data in S3, so there are fewer disks to manage.

> **A cheap bill that needs a full-time team isn't cheap. We optimised for TCO, not the invoice.**

### 6. Open standards, end to end

We didn't want to swap one lock-in for another. OpenTelemetry for instrumentation, PromQL for metrics, S3 for storage, Grafana for the interface. If a better backend comes along in two years, moving to it should be a configuration change, not a migration project.

### The targets

Our architecture council turned all of this into a short list of targets:

- **Log search in under a second.**
- **Total observability spend at 5–8% of the AWS bill.**
- **Data kept regional**, with no central store.
- **Find and fix problems faster.** Cut the time to detect an issue from days to hours, and the time to resolve it from more than a day to under three or four hours. These targets aren't only about tooling. Detection got faster because teams also started instrumenting business metrics and alerting on them. The platform makes that cheap and easy; the teams are the ones who put the signals in.

---

## Buy or own?

With the constraints written down, the options narrowed quickly.

| Option | What it offered | Why it didn't fit |
|---|---|---|
| **Stay as we were** | Nothing to do | The bill grows with maturity; logs, metrics and traces stay in separate tools; residency stays unsolved |
| **Go all-in on Datadog** | One excellent product for everything | ~$80k/month with logs, still sampled traces, and our data in their regions |
| **Grafana Cloud** | The Grafana experience, managed | No option to run it inside our own accounts in any region, and still a per-unit bill |
| **SigNoz, SkyWalking and similar platforms** | Open source, all-in-one | Their UI is tied to their own backend, so one view across regions means centralising the data, which is exactly what we can't do |
| **Self-host on open standards** | Full control over cost, retention and location | We run it ourselves |

Once we'd written it down, the choice looked less dramatic than "build vs buy".

> **Both options are buy. The choice is the open standard, or a closed SaaS.**

Self-hosting doesn't mean writing our own database. It means choosing open-source components that are each excellent at one job, and running them where our data is allowed to live.

---

## Two fronts: ingestion and backends

This is the most important idea in the series, so it gets its own section.

When people say "we moved off Datadog", they usually mean they replaced the place the data goes. That's only half of it. Datadog, like most vendors, also owns how the data is *collected*: its agent runs in your pods, its libraries are in your code, and its conventions shape your data. If you only replace the backend, you're still locked in at the edge.

So we migrated on two separate fronts.

**Front 1: ingestion.** We moved every signal off the vendor's collection path and onto open source:

- **Traces:** Odigos auto-instruments every service. It injects the OpenTelemetry SDK into Java, Node and Python services, and uses eBPF to trace Go services, all without touching application code (Part 5).
- **Everything that speaks OTLP** goes through the **OpenTelemetry Collector**, which does batching, enrichment and fan-out.
- **Logs:** **Vector** collects container logs and shapes them.
- **Metrics:** **vmagent** scrapes Prometheus-style metrics.

**Front 2: backends.** We picked a store for each signal on its own merits:

- **VictoriaMetrics** for metrics and alerting (Part 2)
- **Quickwit** for logs (Part 3)
- **Tempo** for traces (Part 4)
- **Grafana** on top of all of them (Part 6)

The payoff is that the fronts are *independent*. Once ingestion is standardised on OpenTelemetry, a backend is just a destination. During the migration, the collector sent every signal to Datadog *and* to the new stack at the same time. Switching a service from one to the other was a change in one place. Service owners didn't change a line of code and didn't notice.

It also means none of these choices is permanent. If we ever want ClickHouse, or whatever comes next, we add it as another destination behind the collector.

> **Standardise the ingestion, and the backend becomes a detail.**

---

## The scorecard: seven criteria

To keep the component decisions honest, we judged every candidate against the same seven criteria. Each later post shows how they're weighted for that signal, and why the weights differ.

| Criterion | The question we asked |
|---|---|
| **Cost at our scale** | What does it cost at our volume and growth, *including the people who run it*? For us, that's one engineer. |
| **Operational load** | How many components and external dependencies? How many ways can it page us at 2am? |
| **Query experience** | How fast and how expressive is it for the questions *we* actually ask? |
| **Durability & availability** | What happens when a pod, a node or a whole availability zone fails? |
| **Scale headroom** | How far past today's volume can it go before we have to redesign? |
| **Open standards & exit** | Does it speak OTel, PromQL, S3 and Grafana? Could we swap it without service owners noticing? |
| **Deploy anywhere** | Can it run inside any region we operate in, including countries with no AWS? |

The weights move by signal, and that's where the interesting decisions live. For metrics, operational load and headroom dominate: it's the signal that pages you, so it can't be fragile. For logs, query experience matters most, because logs are where you hunt. For traces we weighted query speed *low*, on purpose. Part 4 explains why that single choice let us keep every trace.

---

## The stack

```mermaid
flowchart LR
  subgraph Apps["65 services · Java, Go, Node, Python"]
    SVC[Services]
  end

  SVC -- "SDK injection / eBPF" --> OD[Odigos]
  OD --> OTC[OpenTelemetry Collector]
  SVC -- "container logs" --> VEC[Vector]
  SVC -- "/metrics" --> VMA[vmagent]

  OTC --> TEMPO[(Tempo · traces on S3)]
  OTC --> VM[(VictoriaMetrics)]
  VEC --> KAFKA[[Kafka · MSK]] --> QW[(Quickwit · logs on S3)]
  VMA --> VM
  TEMPO -- "RED metrics, service graph" --> VM
  VM --> ALERT[vmalert + Alertmanager] --> PAGE[On-call]

  GRAF[Grafana] --- VM
  GRAF --- QW
  GRAF --- TEMPO
```

A few design choices run through the whole stack:

- **One purpose-built backend per signal.** No single tool is best at metrics, logs *and* traces, so we didn't try to find one.
- **Object storage wherever possible.** Logs and traces live on S3, so durability is S3's problem and retention is a cost setting, not a capacity plan.
- **A buffer in front of logs.** Vector writes to Kafka, and Quickwit reads from it. If a backend slows down, producers never block and nothing is dropped.
- **Regional backends, one interface.** Each region keeps its own data. Grafana sends queries across regions, and the data stays where it is (Part 6).
- **Watch the watcher.** Our alerting pipeline can't page about its own death, so an independent health checker watches it from a different cluster.

> **Worth knowing: why keeping 100% of traces is cheap on object storage.**
> An indexed trace store (Jaeger on Elasticsearch, for example) builds an index entry for every attribute of every span, keeps that index on fast disks, and replicates it. The index is usually the biggest cost, and it grows with every span you keep. That's why indexed setups sample. Tempo writes traces as compressed columnar blocks straight to S3 and doesn't index span attributes at all. It finds a trace by ID using a small bloom filter per block. Storage on S3 costs a fraction of replicated SSD, so keeping everything stops being a budget decision.

---

## Migrating without a gap

We never had a day where the old tools went dark and the new ones had to work. Instead:

1. **Ship everything to both.** Ingestion moved to open source first, and the collector fanned every signal out to Datadog *and* the new stack.
2. **Prove parity continuously.** Hourly jobs compared the two sides (span counts, metric counts, trace overlap) and posted any drift to Slack. We looked for at least 95% trace overlap before trusting the new side.
3. **Move people, not just data.** Developer feedback drove the order of work. Search that behaves the way people expect, readable log formatting, and dashboards people already knew all mattered as much as the backend choice.
4. **Keep a fallback.** CloudWatch Logs was switched off in production once Quickwit had earned trust. Datadog APM stayed on longer, as a safety net while the new stack proved itself on real incidents.

---

## How it performs

The component posts go into detail. The headline numbers from production:

| | |
|---|---|
| **Metrics query latency** | p95 under 1 second |
| **Log search latency** | p50 0.28s · p95 1.37s, across ~15 TB of logs a month |
| **Trace lookup by ID** | p95 ~0.6s for recent traces, ~0.8s for traces a day old and read back from S3 |
| **Trace retention** | 100% of spans, no sampling |
| **Log stack stability** | 0 restarts, 0 out-of-memory kills over 30 days |
| **Staging** | 52 days with zero observability incidents |

And the part that matters most for the "one place to look" constraint is that moving between signals works in both directions:

- **Top-down:** a metric shows *which endpoint* is failing → you open that endpoint's traces → each trace takes you to its logs.
- **Bottom-up:** an error log carries the transaction ID and trace ID from the request headers → one click takes you to the trace → from there to every other service involved.

> **Metrics tell you where to look. Logs and traces tell you what happened — and they point at each other.**

## What it costs

| Production, per month | Before | All-in on Datadog | **Now** |
|---|---|---|---|
| Metrics + APM | ~$10,000 (Datadog) | ~$10,000 | |
| Logs | ~$11,000 (CloudWatch) | ~$70,000 | |
| **Total** | **~$21,000** | **~$80,000** | **~$9,000** |

That's **about 57% less than where we started, roughly $144,000 a year**. Compared with the all-in Datadog path we'd have otherwise taken, it's about 89% less, or roughly $850,000 a year. The $9,000 covers the whole production stack: compute, S3, managed Kafka and Grafana.

Two things surprised us when we broke the bill down, and both come up again later in the series. Before we added a disk cache to our log searchers, **S3 read requests cost more than S3 storage**. And the instrumentation agent looked like our biggest compute line, even though it barely uses any CPU. Part 5 explains why.

## What we gave up

Owning the stack has real costs, and we'd rather say them plainly:

- **We own the pager.** When observability breaks, nobody else is fixing it. That's why the stack is built from few, boring, well-understood parts, and why the alerting pipeline has its own independent watcher.
- **It depends on one engineer.** That's by design. The constraint forced simplicity. It also means everything lives in Git, is reviewed, and is documented, so the stack doesn't live in my head.
- **Some polish.** Datadog's APM experience is genuinely excellent. Grafana, Tempo and VictoriaMetrics together get us most of the way, and we assembled that ourselves.
- **Some freshness.** A log line becomes searchable in about 30 seconds, where CloudWatch took 5–15 seconds. For how we debug, that has been a fine trade.

> **Built and run by one engineer. That was a requirement, not an accident.**

---

## If you're deciding too

Self-hosting isn't right for everyone. Six questions we'd ask first:

1. **Where is your bill going?** If it grows with how well you instrument, rather than with how big you are, the model will keep fighting you.
2. **Do you have residency constraints?** If some of your data can't leave a country, check whether a vendor can actually run inside your accounts in every region you need, not just the ones they support today.
3. **Do you need every trace?** If one missed trace can mean one unresolved customer complaint about money, sampling is a real cost, not a saving.
4. **Can you run it lean?** Count the components and external dependencies before you count features. If a tool needs a team of its own, it isn't cheaper.
5. **Is your ingestion already open?** If your services emit OpenTelemetry, most of the lock-in is already gone and the backend becomes a choice you can revisit. If not, start there. It pays off even if you never leave your vendor.
6. **Are you willing to own the pager?** If the answer is no, pay the vendor. That's a legitimate answer.

---

## Next in the series

Metrics are the signal that wakes someone up at 2am, so the metrics store is the one component you can't afford to babysit. In **Part 2** we compare Prometheus, Thanos, Mimir and VictoriaMetrics against the seven criteria. We explain why VictoriaMetrics won, why replication is not the same as sharding, and why at our scale the index, not the data, is what fills the disk.
