---
title: "Why we self-host observability"
subtitle: "How we brought metrics, logs and traces in-house, and went from around $35K a month to around $13K."
description: "Why Aspora, a multi-country fintech, moved off Datadog and CloudWatch to a self-hosted observability stack: data residency, no trace sampling, cost, and the seven criteria we judged every tool against."
author: "Vivek Agarwal"
date: "2026-12-01"
updated: "2026-12-28"
tags: ["observability", "opentelemetry", "datadog", "self-hosting", "sre"]
series: "aspora-observability-stack"
seriesPart: 1
cover: "../../assets/blog/observability/01-cover.png"
medium: "https://agarwalvivek29.medium.com/why-we-self-host-observability-393ba496efea"
---
When someone sends money home, they don't care about our dashboards. They care that it arrives, and when it doesn't, we need to know why before they do.

That gets harder as you grow. One transfer passes through many of our own services, plus banks and payment companies in several countries. To explain what happened to it, you need metrics, logs and traces from all of them, in one place.

It also gets expensive. Every new dashboard, metric and instrumented service added to our bill. The better we got at watching our systems, the more we paid. At its peak, Datadog (metrics and APM) plus CloudWatch (logs) came to around **$35K a month**. We also tried keeping our logs in Datadog, to have everything in one place. That put us on course for around **$85K**, so the logs went back to CloudWatch.

Today our entire self-hosted stack, production and staging, runs for around **$13K a month**. That covers metrics, logs, traces and alerting: more than 20 TB of production logs a month, with no trace sampling. One engineer builds and runs it: me.

This post is the first in a series about that stack. It covers why we decided to own our observability, the constraints that shaped every decision after that, and the scorecard we judged every tool against. The rest of the series takes one component at a time. Each post covers what we picked, what we compared it to, how it performs, and how it works inside.

---

## TL;DR

- **Where we were:** Datadog for metrics and APM (around $15K/month at peak), CloudWatch for logs (around $20K/month at peak). With our logs in Datadog too, we were on course for around $85K/month.
- **Where we are:** VictoriaMetrics, Quickwit, Tempo and Grafana, fed by open-source instrumentation (Odigos, the OpenTelemetry Collector, Vector, vmagent). The bill went **from around $35K a month to around $13K**.
- **What we gained:** traces with no sampling, and data that stays in its own region. We also have one place to look, and a bill that no longer grows with every metric we add.
- **What we gave up:** we now own the pager for our own observability.
- **The idea that made it possible:** we migrated *ingestion* and *backends* as two separate fronts. Once ingestion speaks open standards, a backend is a detail you can swap without any service team changing its code.

---

## Where we started

In our early years, we did what most startups should do: we paid for it. Metrics and traces went to Datadog, and logs went to CloudWatch. It took very little time to set up, there was nothing to run, and our engineers could keep building the product. If you're a small team, do the same. Datadog is an excellent product.

Then we grew, and the reasons changed. We had more services, more countries and more data. The bill started to follow how well we measured things, not how big we were. And our data was in separate tools, just when more and more questions needed all of it.

> **Buying was the right choice at the start. Owning became the right choice later. The skill is noticing when that changes.**

So how do you notice? For us, it came down to six needs that we couldn't meet by adding one more tool.

## The constraints

Before we looked at a single tool, we wrote down what any solution had to satisfy. These constraints did more to decide our stack than any benchmark.

### 1. Data has to stay where it belongs

Aspora operates in India, the UK and the UAE, and is expanding into new markets. In some of them, certain data can't leave the country. Some have no AWS region. SaaS vendors send telemetry to *their* infrastructure, in *their* regions. Some of our businesses aren't allowed to do that. Some vendors will run their platform inside your own cloud accounts, but none fitted us. Grafana's minimum commitment for that was more than our whole stack costs to run. SigNoz is built on ClickHouse, which we had no experience running.

### 2. We need to see everything

Most tracing setups keep a sample, one request in ten or one in a hundred, because storing everything is expensive. On Datadog, a hundred customer requests would leave behind a trace for maybe ten or twenty of them.

For a payments company that trade is backwards. The request you didn't keep is exactly the one the customer calls about. We wanted **no sampling**, and we wanted that to be cheap.

### 3. The bill shouldn't punish us for getting better

Per-unit pricing is fair on paper. In practice, the bill follows how *mature* your observability is, not how big your business is.

Custom metrics are the clearest example. At list price they cost roughly $5 per hundred a month, and every unique combination of labels counts as a separate metric. At one point a single misconfigured collector in staging reported around 400,000 custom metrics a day. Our adoption of business and custom metrics was only just starting. Every team that did the right thing and instrumented its service would have made the bill bigger.

> **In a per-unit model, the only lever you have is to look at less.**

We didn't want to look at less.

### 4. One place to look

An incident rarely stays inside one signal. An alert fires on a metric. The explanation is in a log. The cause is three services upstream in a trace. We wanted a single interface where you can move between all three, in both directions, without copying IDs between tabs.

### 5. A lean team has to be able to run it

This is the constraint people underestimate. The real price of self-hosting is the **total cost of ownership (TCO)**: the bill, plus the engineering time to run, upgrade and debug the stack. I would be running it alongside everything else I do, so *operational load* was a first-class requirement. Every component had to earn its place: few moving parts, few dependencies, nothing that needs its own on-call. Where we could, we kept data in S3, so there are fewer disks to manage.

So what did it take? The build took me about six months. For the two months since, it has needed about a day a month, mostly to trim servers that I'd made too big on purpose.

> **A cheap bill that needs a full-time team isn't cheap. We optimised for TCO, not the invoice.**

### 6. Open standards, end to end

We didn't want to swap one lock-in for another. OpenTelemetry for instrumentation, PromQL for metrics, S3 for storage, Grafana for the interface. If a better backend comes along in two years, moving to it should be a configuration change, not a migration project.

### The targets

Our architecture council turned all of this into a short list of targets:

- **Log search in under a second.**
- **Total observability spend under 10% of our infrastructure costs, a limit set by leadership.**
- **Data kept regional**, with no central store.
- **Find and fix problems faster**, in hours at most, whichever service or partner they start in.

We did get faster, and the tools were only half the reason. The other half is what we measure:
- **Every traced service gets basic alerts by default.** Nobody has to ask for them.
- **Our partners are watched too**, because their outage is our outage.
- **Teams alert on business metrics**, such as payments completed, and not only on servers.
- **Every alert has an owner.**

A new tool won't give you any of these. You have to build them, whichever tool you pick. [Part 7](/blog/alerts-worth-waking-up-for/) shows how we did it.

---

## Buy or own?

With the constraints written down, the options narrowed quickly.

| Option | What it offered | Why it didn't fit |
|---|---|---|
| **Stay as we were** | Nothing to do | The bill grows with maturity. Logs, metrics and traces stay in separate tools. Residency stays unsolved |
| **Go all-in on Datadog** | One excellent product for everything | ~$85K/month with logs, still sampled traces, and our data in their regions |
| **Grafana Cloud** | The Grafana experience, managed | Running it inside our own accounts needs a minimum commitment larger than our whole bill. And its logs run on Loki, which only indexes labels, so searching for an ID or an error message is slow ([Part 3](/blog/why-we-chose-quickwit/)) |
| **SigNoz, SkyWalking and similar platforms** | Open source, all-in-one | Their UI is tied to their own backend, and for SigNoz that means ClickHouse. One view across regions means centralising the data, and that is exactly what we can't do |
| **Self-host on open standards** | Full control over cost, retention and location | We run it ourselves |

Self-hosting doesn't mean writing our own database. It means choosing open-source components that are each excellent at one job, and running them where our data is allowed to live.

> **We didn't build a database. We chose to run a few.**

### The tool I said no to

Many people expected us to pick ClickHouse, and for good reasons. It isn't only a log store. It can hold logs, traces and metrics in one database, and you can ask questions across all of them in SQL. It's also excellent at analytics, well beyond observability. It won a lot of our criteria, and several senior and staff engineers recommended it.

I was very nervous about saying no to them. But I had managed ClickHouse briefly, long enough to know how demanding it is, and I knew I didn't understand it well. So I asked around: if it goes down, who can help me find out why? Nobody else on the team had run it either.

I could have debugged it in the end. But it would have taken me much longer, and my first answer might have been wrong. While I was working it out, we'd have been blind to our own systems. For a payments company, a few hours of that is very expensive.

I was told more than once that the risk was acceptable. I didn't believe it would feel acceptable on the day production and observability were both down. So I kept saying no, and I offered another plan:

1. **Fix collection and alerting.** We need both, whatever we store the data in.
2. **Store the data in a stack we can manage today.** That's VictoriaMetrics, Quickwit and Tempo. Each one does a single job, keeps few moving parts, and is something I could learn well enough to fix under pressure.
3. **Come back to ClickHouse later, if we still want it.** By then we'll have had time to learn it properly. And because collection is open, it's one more place to send the data, not another migration.

So we didn't pick these three because they beat ClickHouse on features. We picked them because we could run them well from the first day, and because choosing them didn't close the door on anything else.

> **Don't pick a tool that nobody on your team can debug at 2am.**

---

## Two fronts: ingestion and backends

This is the most important idea in the series, so it gets its own section.

When people say "we moved off Datadog", they usually mean they replaced the place the data goes. That's only half of it. Datadog, like most vendors, also owns how the data is *collected*. Its agent runs in your pods, its libraries are in your code, and its conventions shape your data. If you only replace the backend, you're still locked in at the edge.

So we migrated on two separate fronts.

**Front 1: ingestion.** We moved every signal off the vendor's collection path and onto open source:

- **Traces:** Odigos auto-instruments every service. It injects the OpenTelemetry SDK into Java, Node and Python services, and uses eBPF to trace Go services, all without touching application code ([Part 5](/blog/why-we-chose-odigos-ebpf-tracing/)).
- **Everything that speaks OTLP** goes through the **OpenTelemetry Collector**, which does batching, enrichment and fan-out.
- **Logs:** **Vector** collects container logs and shapes them.
- **Metrics:** **vmagent** scrapes Prometheus-style metrics.

**Front 2: backends.** We picked a store for each signal on its own merits:

- **VictoriaMetrics** for metrics and alerting ([Part 2](/blog/why-we-chose-victoriametrics/))
- **Quickwit** for logs ([Part 3](/blog/why-we-chose-quickwit/))
- **Tempo** for traces ([Part 4](/blog/why-we-chose-tempo/))
- **Grafana** on top of all of them ([Part 6](/blog/grafana-visualization-layer/))

The payoff is that the fronts are *independent*. Once ingestion is standardised on OpenTelemetry, a backend is just a destination. During the migration, every signal went to the old tool *and* to the new stack at the same time. Switching a service from one to the other was a change in one place. Service owners didn't change a line of code.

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

The weights move by signal, and that's where the interesting decisions live. For metrics, operational load and headroom dominate: it's the signal that pages you, so it can't be fragile. For logs, query experience matters most, because logs are where you hunt. For traces we weighted query speed *low*, on purpose. [Part 4](/blog/why-we-chose-tempo/) explains why that single choice let us stop sampling.

---

## The stack

Here's the simple version. Logs, traces and metrics each have their own path, and they meet again in Grafana.

![Overview of the stack: services send logs, traces and metrics through collectors and buffers into Quickwit, Tempo and VictoriaMetrics, which feed Grafana and alerting](../../assets/blog/observability/stack-overview.png)

And here's what's inside each tool. Read it from top to bottom. Data comes in at the top, it's stored in the middle, and searches are answered at the bottom.

![Detailed view of the stack, showing the parts inside Vector, Odigos, vmagent, Quickwit, Tempo, VictoriaMetrics, Grafana and alerting](../../assets/blog/observability/stack-detail.png)

You don't need to remember these names. Each tool gets its own post. But notice that all three stores have the same shape: one part that writes, one part that stores, and one part that reads. So when one part gets busy, we can add more of that part and leave the rest alone.

A few design choices run through the whole stack:

- **The best tool for each signal.** Once I had ruled out ClickHouse, I looked at the other all-in-one stacks. Each one had a weak spot that mattered to us. So I stopped looking for one tool to do everything, and picked the one that fits us best for metrics, for logs and for traces. The price is three systems to run instead of one.
- **Object storage wherever possible.** Logs and traces live on S3, so durability is S3's problem and retention is a cost setting, not a capacity plan.
- **A buffer in front of every store.** Any backend can be slow or down for a while, and that shouldn't cost us data. So each signal has somewhere to wait:
  - **Logs** wait on the node's disk, and then in Kafka.
  - **Traces** wait on the OpenTelemetry Collector's disk. It keeps trying until Tempo is back.
  - **Metrics** wait on vmagent's disk. This is the one place we accept a small risk. If vmagent itself is down, nothing is read from the services, and those points are gone. A short gap in a graph is fine. A missing log or trace may be the one you need.
- **Regional backends, one interface.** Each region keeps its own data. Grafana sends queries across regions, and the data stays where it is ([Part 6](/blog/grafana-visualization-layer/)).
- **Watch the watcher.** Observability can fail too, and when it does, silence looks just like a good day. So we watch the whole stack, not only the alerts. Each tool has alerts on its own health. A separate health checker calls 28 parts of the stack every minute, from storage to Grafana. And if the alerting itself goes quiet, something outside our clusters pages us ([Part 8](/blog/who-watches-the-watchers/)).

> **Worth knowing: why not sampling is cheap on object storage.**
> An indexed trace store (Jaeger on Elasticsearch, for example) builds an index entry for every attribute of every span. It keeps that index on fast disks and replicates it. The index is usually the biggest cost, and it grows with every span you keep. That's why indexed setups sample. Tempo writes traces as compressed columnar blocks straight to S3 and doesn't index span attributes at all. It finds a trace by ID using a small bloom filter per block. Storage on S3 costs a fraction of replicated SSD, so keeping everything stops being a budget decision.

---

## Migrating without a gap

It took about six months from the first discussion to switching off the old path.

| When | What happened |
|---|---|
| **Month 1** | Exploring tools, writing down trade-offs, and reviews with staff engineers and leadership |
| **Month 2** | Building the first version |
| **Months 3 and 4** | Staging moves over completely, and we fix what breaks |
| **Months 4 and 5** | Production sends everything to both the old and new stacks |
| **Month 6** | The old path goes off |

**In staging, we cut over hard.** We switched the old tools off and left only the new stack. If we'd kept both, people would have gone back to the old one as soon as something looked wrong, and I'd never have heard about it. It was a hard few weeks, but it's how we found the problems.

> **Give people a fallback in production. Take it away in staging.**

**In production, we never had a day where the old tools went dark and the new ones had to work.** Instead:

1. **Ship everything to both.** We migrated logs first, and fanned them out to CloudWatch and Quickwit. Metrics and traces followed the same way, going to Datadog *and* the new stack.
2. **Prove parity continuously.** Hourly jobs compared the two sides (span counts, metric counts, trace overlap) and posted any drift to Slack. We looked for at least 95% trace overlap before trusting the new side.
3. **Move people, not just data.** Developer feedback drove the order of work. Search that behaves the way people expect, readable log formatting, and dashboards people already knew all mattered as much as the backend choice.
4. **Keep a fallback.** CloudWatch Logs stayed on in production until Quickwit had earned trust. Within a month we had validated the data, run our tests, worked through developer feedback and stopped sending logs to CloudWatch. Datadog APM stayed on longer, as a safety net while the new stack proved itself on real incidents.

### The number that was too neat

Those checks told us that all the data had arrived. They couldn't tell us if the graphs were right.

One day, an engineer questioned a latency graph. The slowest 5% of requests took 4.1 seconds. So did the slowest 1%. Both were exactly 4.1, and both were green.

That's too neat, so we opened the traces. Some of those requests had taken far longer.

Here's why. Tempo turns traces into latency graphs by sorting each request into a set of time ranges, called **buckets**: up to 1 second, up to 2 seconds, and so on. With the settings it came with, our last bucket ended at 4.1 seconds. Anything slower goes into one pile marked "more than that". So a request could take five seconds or five minutes, and the graph would still say 4.1. An alert set at 5 seconds could never have fired.

The traces were right all along. Only the graph was wrong, and it looked perfectly healthy. We added buckets up to five minutes, and the fix was one setting. If you use Tempo, check yours today.

> **When you move to a new tool, you also move to its defaults. Read them.**

---

## Where we ended up

| | All-in on Datadog | Hybrid: Datadog + CloudWatch | Self-hosted |
|---|---|---|---|
| **Cost per month** | **~$85K** (where we were heading) | **~$35K** (at peak) | **~$13K** (today) |

That **saves us over $250K a year**, compared with Datadog and CloudWatch at their peak. It covers the whole stack across production and staging. It doesn't include the long-term log storage we keep for compliance, or what's left on CloudWatch while we wind it down. [Part 9](/blog/observability-stack-scorecard/) has the full split, the performance numbers and an honest score for each of the seven criteria.

What changed most, day to day, is that the signals now point at each other:

- **Top-down:** a metric shows *which endpoint* is failing. You open that endpoint's traces, and each trace takes you to its logs.
- **Bottom-up:** an error log carries the trace ID. One click takes you to the trace, and from there to every other service involved.

> **Metrics tell you where to look. Logs and traces tell you what happened.**

## What we gave up

Owning the stack has real costs, and we'd rather say them plainly:

- **We own the pager.** When observability breaks, nobody else is fixing it. That's why the stack is built from few, boring, well-understood parts, and why something independent watches all of it.
- **One engineer owns it.** That's by design. The constraint forced simplicity. Everything lives in Git, is reviewed, and is documented. The stack doesn't live in my head, and our DevOps team can step in.
- **Some polish.** Datadog's APM experience is genuinely excellent. Grafana, Tempo and VictoriaMetrics together get us most of the way, and we assembled that ourselves.
- **Some freshness.** A log line becomes searchable in about 30 seconds, where CloudWatch took 5–15 seconds. For how we debug, that has been a fine trade.

> **Built and run by one engineer. That was a requirement, not an accident.**

---

## If you're deciding too

Self-hosting isn't right for everyone. Eight questions we'd ask first:

1. **How big are you?** If you're early, you probably don't need to self-host yet. Instrument with OpenTelemetry from day one, so moving off a vendor later is a backend change and not a migration project. At a larger scale, the questions below start to matter.
2. **Where is your bill going?** If it grows with how well you instrument, rather than with how big you are, the model will keep fighting you.
3. **Do you have residency constraints?** If some of your data can't leave a country, check whether a vendor can actually run inside your accounts. Check every region you need, not just the ones they support today.
4. **Do you need every trace?** If one missed trace can mean one unresolved customer complaint about money, sampling is a real cost, not a saving.
5. **Can you run it lean?** Count the components and external dependencies before you count features. If a tool needs a team of its own, it isn't cheaper.
6. **Do you have the infrastructure experience?** Someone has to be comfortable with Kubernetes, storage, upgrades and capacity planning, and with debugging all of it during an incident. For us, ClickHouse failed on this question and not on its features.
7. **Is your ingestion already open?** If your services emit OpenTelemetry, most of the lock-in is already gone and the backend becomes a choice you can revisit. If not, start there. It pays off even if you never leave your vendor.
8. **Are you willing to own the pager?** If the answer is no, pay the vendor. That's a legitimate answer.

---

## Next in the series

Next is metrics. **[Part 2](/blog/why-we-chose-victoriametrics/)** is about why we chose VictoriaMetrics, and what 25 engineers opening one dashboard taught me about it.
