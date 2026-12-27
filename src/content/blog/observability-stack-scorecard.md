---
title: "The scorecard: what we got, what it costs, and what we'd do again"
subtitle: "The whole stack, marked against the seven criteria we started with, and what I'd do differently."
description: "The finished self-hosted observability stack scored against its seven criteria: performance, cost, what we gave up, what I'd do differently, and what comes next."
author: "Vivek Agarwal"
date: "2026-12-28"
tags: ["observability", "opentelemetry", "cost", "self-hosting", "sre"]
series: "aspora-observability-stack"
seriesPart: 9
cover: "../../assets/blog/observability/09-cover.png"
medium: "https://agarwalvivek29.medium.com/1bddbd38119a"
mediumDate: "2027-01-03T04:05:00Z"
---
Two days after we switched production to the new stack, I went on leave.

It wasn't as brave as it sounds. The new pipeline was already collecting everything, and it still sent a copy to our old tools. If something went wrong, people had somewhere to go.

I was away the whole time, and I didn't get a single call.

When I got back, everyone was already working in the new stack. They had been debugging real incidents in it, without me. So I switched off access to the old tool. Nobody complained.

That's how I knew it had worked. Not because a dashboard was green, and not because the bill went down. **It worked because people stopped needing me.**

This last post is the scorecard. It marks the whole stack against the seven criteria from [Part 1](/blog/why-we-self-host-observability/), and shows what it costs, where it falls short, what I'd do differently and what I learned.

---

## TL;DR

- **It costs around $13K a month.** At its peak, the old setup cost around $35K.
- **It meets five of our seven criteria.** Searching for traces is still slow, and we haven't yet run it in a country without AWS.
- **We're close to our spending target,** but not there yet.
- **What I'd change:** I'd study the trace stores as deeply as I studied metrics and logs.
- **What I learned:** reading, testing and writing things down matter as much as building.

---

## Where we ended up

![The finished stack, with the part of the series that covers each piece](../../assets/blog/observability/09-the-stack.png)

One store for each signal, one place to look, and something outside watching it all. It's built and run by one engineer, next to other work.

## The seven criteria, marked

These marks are my own, so read the reasons and not only the marks.

| Criterion | Mark | Why |
|---|---|---|
| **Cost at our scale** | Met | Down from around $35K a month to around $13K, and the bill no longer grows with every metric |
| **Operational load** | Met | One engineer runs it. Kafka and the database are managed, and most of the data sits on S3 |
| **Query experience** | Mostly | Metrics, logs and finding a trace by ID are fast. Searching for traces isn't |
| **Durability & availability** | Met | Metrics and traces are copied across zones, and logs sit on S3. Restoring metrics from a backup takes 30 to 60 minutes |
| **Scale headroom** | Met | The log store was designed for up to 250–300 TB a month. We store more than 20 today |
| **Open standards & exit** | Met | We changed every backend without asking a team to change its code |
| **Deploy anywhere** | Not proven | It runs in two AWS regions. We haven't yet run it in a country without AWS |

That last one is the most important gap. Most of the stack only needs Kubernetes and S3-style storage. But we also use managed Kafka and a managed database from AWS. Somewhere without AWS, we'd have to replace those or run them ourselves.

## How it performs

| | |
|---|---|
| **Metrics queries** | 95% finish in under a second |
| **Log searches** | About 0.3 seconds for a typical one. About 85% finish within a second |
| **Finding a trace by ID** | About 98% within 1.5 seconds |
| **Searching for traces** | About a third within a second, almost 90% within 10 |
| **Traces kept** | No sampling, for 30 days |
| **Logs kept** | 10 years, searchable |

In [Part 1](/blog/why-we-self-host-observability/) we also set some targets:
- **Log search in under a second.** Mostly. About 15% of searches take longer.
- **Observability under 10% of our infrastructure costs.** Not yet. We're close, and we're still trimming.
- **Data stays in its region.** Yes, each region stores its own data. People in other countries can still see it on their screens, and [Part 6](/blog/grafana-visualization-layer/) explains how we handle that.
- **Find and fix problems faster.** Yes. Every traced service now has alerts by default, we watch our partners too, and teams alert on what customers feel ([Part 7](/blog/alerts-worth-waking-up-for/)). I didn't measure detection time before we started, so I can't give you a percentage. Measure yours first.

## What it costs

| Per month | Before, at peak | Now |
|---|---|---|
| **Everything** | ~$35K | ~$13K |

That's over **$250K a year**. It covers production and staging. It doesn't include the long-term log storage that we keep for compliance, or my time. The build took me about six months, and for the two months since, it has needed about a day a month.

Here's roughly where the $13K goes:

| Part | Per month |
|---|---|
| **Logs:** Quickwit, Kafka, Vector, database | ~$4K |
| **Network and cluster fees** | ~$3K |
| **Metrics:** VictoriaMetrics | ~$1.5K |
| **Traces:** Tempo, Odigos, OpenTelemetry Collector | ~$1.5K |
| **Spare room on the servers** | ~$1.5K |
| **S3:** storage and requests | ~$1K |
| **Grafana and supporting tools** | ~$0.5K |

*Our estimate. AWS bills by server, not by tool, so the split is approximate.*

Two lines are easy to miss. **The network and the clusters cost more than metrics or traces do.** Each copy we keep in another zone has to travel there, and AWS charges for the trip. And we pay for room that we don't use. Some of that is on purpose, because an incident is a bad time to run out.

> **Pick the tool for its design. Then check the bill for everything around it.**

## What we gave up, and if I'd do it again

| We gave up | In return | Again? |
|---|---|---|
| **Years of metrics** ([Part 2](/blog/why-we-chose-victoriametrics/)) | A simple store that one person can run | Yes. 90 days is enough for us |
| **Logs searchable within seconds** ([Part 3](/blog/why-we-chose-quickwit/)) | Real text search on S3. New logs take about 30 seconds | Yes |
| **Fast search on any trace tag** ([Part 4](/blog/why-we-chose-tempo/)) | No sampling, for about $1K a month | Yes. We nearly always start from an ID or an endpoint |
| **Some kernel protection on a few nodes** ([Part 5](/blog/why-we-chose-odigos-ebpf-tracing/)) | Go traces with no code changes | For now. Go can do this at build time today, and I'd look at that first |
| **A polished product** ([Part 6](/blog/grafana-visualization-layer/)) | A stack we can shape, down to our own AI assistant | Yes, but plan the dashboards from the start |
| **Someone else's pager** ([Part 8](/blog/who-watches-the-watchers/)) | Full control | Yes, as long as something outside is watching |

The dashboards needed a second try. Engineers don't see the storage. They see the screen, and that's what they judge.

## What I'd do differently

**I'd go as deep on traces as I did on metrics and logs.** For those two, I read the internals and studied other people's benchmarks until I understood why each tool behaves the way it does. I didn't test them all with our own data, but I knew exactly what I was choosing, and what I was giving up.

By the time I got to traces, I was tired. Tempo did what we needed and I was comfortable with it, so I picked it. I only read the documentation for the others.

Tempo has done its job, and [Part 4](/blog/why-we-chose-tempo/) explains why it fits us. But I can't explain the other trace stores the way I can explain the ones for metrics and logs. Next time, I'd take a break before the third decision, not after it.

> **Your last decision deserves as much energy as your first.**

## What I learned

This is the largest project I've worked on, and the one with the most at stake. It was also my first time doing anything like it. No single part was too hard. All of it at once was overwhelming.

If you're about to start something like this, here's what I'd want you to know:

1. **Ask for reviews early.** Senior and staff engineers reviewed my decisions, and they stopped me from going far in the wrong direction. One engineer can run this stack. I wouldn't let one engineer design it alone.
2. **Read how it works inside.** A feature list tells you what a tool can do. The internals tell you what it will do on a bad day.
3. **Load test before you promise a number.** Until you've tested it, it's a guess.
4. **Know how you'll get the data back.** Plan the backups before you need them, and practise restoring one.
5. **Make the work visible.** Many engineers do great work that nobody hears about. Share what you're doing, what changed and what's next, all the way through. It's how people learn to trust a system before they have to use it.
6. **Write everything down.** Every big decision got a short document that says what we chose and why. Every incident got a review. Developers got guides, command-line tools and skills for their AI agents. I think that's a big part of why nobody had to call me.

> **If it only works when you're there, it isn't finished.**

## What's next

- **AI agents that help with incidents.** We're building this on our own agent platform. The idea is simple: when an alert fires, an agent starts looking at the metrics, logs and traces before a person has opened a laptop.
- **One setup instead of several.** Different parts of the business run their own copies of this stack today. I want to find out if they can share one, with each one's data kept apart. That's called *multi-tenancy*, and I didn't look at it closely enough the first time.
- **Go tracing at build time.** If it works, the special nodes from [Part 5](/blog/why-we-chose-odigos-ebpf-tracing/) can go.

After that: keeping each type of log only as long as we need it, moving from fixed limits to error budgets, planning for Tempo 3.0, and running the stack somewhere without AWS.

---

## If you're deciding too

1. **Fix the collection first.** Collect everything with tools built on open standards, even if you stay with your vendor. It makes every later choice easier to undo.
2. **Write your criteria before you see a demo.** Ours removed more options than any benchmark did.
3. **Choose for the person who will run it.** The best tool that nobody can operate is the wrong tool.
4. **Run the old and the new side by side,** and compare them every hour. Switch when the numbers agree, not when the date arrives.
5. **Write down your numbers before you start:** the bill, and how long it takes to find and fix a problem. We have a clean before and after for the first one only.
6. **Start with too much room, then cut.** But put a date on the cutting.

And if you're small, or nobody wants the pager, pay a vendor. It's a good answer. Just keep the collection open, so you can change your mind.

> **You don't have to own the whole stack. Own the way your data leaves your services.**

---

## That's the series

Eight posts ago, the question was how a payments company could see everything, keep its data at home, and afford it. For us, the answer was a few open-source tools, each good at one job, on top of an open standard.

When someone sends money home, they still don't care about our dashboards. But if it doesn't arrive, we can now find out why. And it doesn't have to be me who looks.

Thank you for reading. If you're building something like this, or you think we got something wrong, I'd like to hear about it.
