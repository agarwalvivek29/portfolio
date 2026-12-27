---
title: "Who watches the watchers"
subtitle: "Your alerting can't tell you that it's dead. So something else has to."
description: "How an observability stack watches itself: health alerts for every tool, checks from outside, and heartbeats that page someone when the alerting goes silent."
author: "Vivek Agarwal"
date: "2026-12-28"
tags: ["observability", "monitoring", "alerting", "kubernetes", "sre"]
series: "aspora-observability-stack"
seriesPart: 8
cover: "../../assets/blog/observability/08-cover.png"
medium: "https://agarwalvivek29.medium.com/3f996e467189"
mediumDate: "2027-01-02T04:05:00Z"
---
Every alerting system has the same blind spot: **it can't tell you that it's dead.**

If the part that sends pages stops, you don't get a page about it. You get silence. And silence looks exactly like a good day.

We had a day like that in July, in staging. We had moved 12 of our Go services to new machines, set up for the eBPF tracing in [Part 5](/blog/why-we-chose-odigos-ebpf-tracing/). The services ran fine. Every health check was green. Our log collector showed 40 healthy copies out of 40.

About 14 hours later, a developer asked a simple question: *why are there no logs?*

The collector has to run on every machine, because it reads log files from that machine's disk. We had 47 machines. The 7 new ones were marked so that only chosen workloads could run there, and we hadn't put the collector on that list. So Kubernetes didn't count those machines at all. It wanted 40 copies, it had 40 copies, and it reported that everything was fine.

![The log collector ran on 40 of 47 machines and reported 40 out of 40 healthy](../../assets/blog/observability/08-forty-of-forty.png)

*Forty out of forty, and seven machines that nobody was reading.*

Nothing was broken, and no customer was affected. Every part did exactly what we had told it to do. The only sign was something missing, and we had no alert for missing.

> **A quiet day should be proven, not assumed.**

This post is about how we prove it.

---

## TL;DR

- **The stack monitors itself.** Compute, memory, disk, network and Kubernetes already had alerts. On top of that, I took each tool apart and asked it one question: how can you fail? That gave us 31 alerts, and they're all listed at the end for you to copy.
- **Gatus checks it from the outside.** It calls 28 parts of the stack every minute, without using our metrics or our alert rules.
- **Heartbeats go to incident.io, our paging tool.** If Alertmanager or Gatus stops saying "I'm alive", we get paged.
- **The rule behind all three:** healthy only means that a tool is running. You have to check that it's doing its job.

---

## First, the stack monitors itself

Our observability tools are services too. They publish metrics about themselves, and we write alerts on those metrics, like we do for any other service. This is called **meta-monitoring**.

A senior engineer once told me that whatever system you're looking at, you can think of it in four parts: **compute, memory, disk and network**. Everything runs on those four. I still start there, and we had all four covered before I wrote any of the alerts in this post:

- **Compute:** a machine isn't available, stops responding, or runs short of CPU.
- **Memory:** a pod or a machine is running out.
- **Disk:** storage is filling up, or a disk has reached its IOPS limit, which is how many reads and writes it can do each second.
- **Network:** connections are failing or slow.

Kubernetes sits on top of those four and adds its own ways to fail: a pod keeps crashing, an image can't be pulled, a rollout gets stuck. We had alerts for those too. The important tools also run more than one copy, and a PodDisruptionBudget (PDB) stops Kubernetes from taking down too many at once.

If you don't have these yet, start there. They're the same for every service you run.

But all four can look fine, with every pod healthy, and Quickwit can still have stopped storing logs. That kind of failure is different for every tool, and it's what the rest of this section is about.

So I took each tool apart, one at a time, and asked it: *how can you fail?* Vector, Kafka, Quickwit, the collectors, Tempo. What does it need? What fills up? What does it do when the tool after it is slow?

The answers were different for each tool, but they fell into five groups.

### 1. It's running, but nothing moves

This is the one that catches people. A health check asks a tool if it's alive. It doesn't ask if it's working.

We once set up a new metrics collector and gave it 1 GB of memory. We also gave it a safety limit of 400 MB, so it would refuse new data before it ran out. Then one large service sent it more than that limit allowed. The collector refused every batch from that service, with most of its memory still free. It never crashed and never restarted. Its health check stayed green.

So most of our alerts ask if the data is still moving. For Vector, we compare what goes in with what comes out. For Quickwit, we ask if any logs are being stored at all.

> **Healthy means it's running. It doesn't mean it's working.**

### 2. It's falling behind

Trouble often shows up as a queue first, and as lost data later. So we watch the queues while there's still time to act.

Measure the delay in time, not in messages. A busy Kafka topic can be 200,000 messages behind and only 20 seconds late.

### 3. It's about to fill up

Disks, buffers and memory all have an end. An alert at 100% is too late, because by then the tool has stopped taking data. We alert at around 80%. For the metrics disk, we ask a better question: at this speed, will it be full within 3 days?

### 4. It's throwing data away

Most of these tools drop data on purpose when they have to. That's better than crashing, but someone should know. Tempo is the one to watch closely. We build metrics from traces, and alerts from those metrics. If spans arrive too late to be counted, those alerts can be wrong, and nothing looks broken.

### 5. The number itself is gone

This one is easy to forget. If a metric disappears, an alert on it stays silent, because it has nothing to compare. "Zero logs stored" and "no idea how many logs were stored" are different problems, and you need an alert for each.

It's also what happened to us in July. So we now have two more alerts. One fires when a service is running but its logs have dropped to zero. The other fires when the collector runs on fewer machines than we have.

The second one matters more than it looks. **Don't ask a tool how many copies it should have.** Ask something else. Our collector would have said 40, and it would have been sure.

### Which ones should you start with?

I'd like to give you a top five, but I don't have one. I set up all of them. Each one is a real way for the stack to fail, and I don't want to find out in the middle of an incident which one I should have picked.

The list isn't finished either. Whenever we find a new way to fail, it gets a new alert.

These alerts have one weakness, though. They use the same metrics store and the same alerting that they're watching. If those die, these alerts die with them. The next two layers are for that.

## Gatus checks it from the outside

[Gatus](https://github.com/TwiN/gatus) is a small open-source health checker that you set up with one config file. Every minute, it calls 28 parts of the stack directly, from the metrics store to Grafana. It doesn't use our metrics or our alert rules, so it still works when they don't.

The important parts page us, and the rest show up red on its status page. A check has to fail three times in a row first, so a normal restart doesn't wake anyone.

## A heartbeat to incident.io

That leaves one question. What if Alertmanager or Gatus goes down?

Neither can report its own death. So each one sends a regular "I'm alive" message, a **heartbeat**, to [incident.io](https://incident.io), the tool that pages us. It runs outside our clusters, so it's still there when they aren't.

![Gatus and Alertmanager each send a heartbeat to incident.io, outside our clusters, which pages the on-call engineer if one stops](../../assets/blog/observability/08-heartbeats.png)

- **Alertmanager** sends the **Watchdog**, an alert that's always firing on purpose. It comes with the standard Prometheus and VictoriaMetrics rule sets, so you may already have it. Many teams mute it, because it looks like noise. But it takes the same path as a real alert, so each one that arrives proves that rules are being checked and alerts are going out.
- **Gatus** sends its own heartbeat, so we know the health checker is still running.

**When either heartbeat stops, incident.io pages us.** This is often called a dead man's switch.

> **The watcher has to live outside the thing it watches.**

## What it doesn't catch

- **Up isn't the same as right.** Gatus knows that a part answers. It doesn't know that an alert has a bad threshold.
- **We depend on incident.io.** It carries both our alerts and our heartbeats. If it's down, no page arrives.
- **We only alert on the failures we've thought of.** Asking "how can you fail?" finds a lot of them. It won't find them all.

---

## If you're building this too

1. **Get the basics right first:** alerts for compute, memory, disk, network and Kubernetes, and more than one copy of anything important.
2. **Then take each tool apart and ask how it can fail.** Write an alert for every answer.
3. **Alert on data moving, not only on pods running.** Then add an alert for when the metric itself goes missing.
4. **Count your machines separately.** Compare that number with how many your collectors run on.
5. **Turn the Watchdog on, and send it out of the cluster.** It's one route in Alertmanager.
6. **Give your health checker a heartbeat too.** It can die like anything else.
7. **Make the waiting time longer than the sending time**, so one late message doesn't page anyone.
8. **Give each rule engine its own heartbeat.** One heartbeat only proves the path that it travels.
9. **Test it.** Stop Alertmanager in staging, and see if anyone gets paged. Then do the same with Gatus.

---

*If you only wanted the ideas, you can stop here. The rest is the full list, for when you're setting up your own.*

---

## All 31 alerts, tool by tool

These are the alerts we wrote for our own tools, on top of the basic ones for compute, memory, disk, network and Kubernetes. At the end, there are five more worth knowing that come with VictoriaMetrics. The limits are ours, so start there and adjust. Most need the problem to last 10 minutes. The ones marked **Pages** wake someone up. The rest go to our channel.

### Vector: collects the logs

| Watch | Alert when | What it tells you |
|---|---|---|
| **Sending to Kafka** | Nothing is sent while logs still come in. **Pages** | Kafka can't be reached, and logs are piling up on disk |
| **Disk buffer** | Over 80% full | At 100%, Vector stops taking new logs |
| **Dropped logs** | Over 50 in 5 minutes | These logs are gone for good |
| **Errors** | Over 10 in 5 minutes | Often, a service changed its log format |
| **Missing machines** | It runs on fewer machines than we have | Some machines have nobody reading their logs |
| **Silent services** | A service is running, but its logs have dropped to zero | We've lost its logs, or it's stuck |

### Kafka: holds the logs until they're stored

| Watch | Alert when | What it tells you |
|---|---|---|
| **Delay** | The newest logs are over 5 minutes late. Over 15: **Pages** | Quickwit can't keep up, or has stopped reading |

### Quickwit: stores and searches the logs

| Watch | Alert when | What it tells you |
|---|---|---|
| **Logs being stored** | None at all. **Pages** | New logs can't be searched |
| **The metric for that** | It's missing for 5 minutes. **Pages** | Every indexer is down, or we can't see them |
| **Rejected logs** | Over 5 in 5 minutes | A log doesn't fit the index, so it's dropped |
| **Reads from S3** | Over 3 in 5 minutes fail after every retry | Searches fail, or miss some results |
| **Search speed** | The slowest 5% take over 5 seconds | Slow S3, busy searchers, or too many small files |
| **Cluster size** | Fewer nodes have joined than we asked for | Less room to store and search |
| **Searcher restarts** | 2 or more in 15 minutes. **Pages** | Usually, a burst of very wide searches |

### OpenTelemetry Collector and Odigos: carry the traces

| Watch | Alert when | What it tells you |
|---|---|---|
| **Odigos queue** | Over 20% full for 3 minutes | The collector after it is slow. Normal is almost empty |
| **Collector queue** | Over 80% full | At 100%, it stops taking new spans, and everything before it backs up |
| **Collector backlog** | Over 200 MB on disk for 5 minutes | Tempo or VictoriaMetrics is slow. Normal is a few MB |
| **Failed sends** | Over 10 spans in 5 minutes | Tempo can't be reached, or is overloaded |
| **Memory** | It refuses spans for 15 minutes | It needs more memory, or more copies |
| **CPU** | Throttled over half the time, for 5 minutes | Spans will arrive late |

### Tempo: stores the traces

| Watch | Alert when | What it tells you |
|---|---|---|
| **Late spans** | Over 2% are too late to count, for 2 minutes. **Pages** | Metrics built from traces are too low |
| **Dropped spans** | Over 10 in 5 minutes | A limit was hit, or an ingester is in trouble |
| **Oversized traces** | Over 4% of a day's spans are cut for size | A service puts too much into one trace |
| **Writes to ingesters** | Over 40% fail | Up to a third is normal, because Tempo stops waiting after two of three copies |
| **Saves to S3** | Over 5 fail in 5 minutes, for 15 minutes | Recent traces are at risk |
| **Ingester memory** | Over 75% of its limit for 15 minutes | Each ingester holds every trace, so they fill up together |
| **Failed requests** | Over 5% | Traces can't be saved, or can't be read |
| **Compaction** | Over 5 errors in 5 minutes, for 30 minutes | Searches get slower, and storage grows |

### Shared by every tool

These three cover the parts that everything else needs.

| Watch | Alert when | What it tells you |
|---|---|---|
| **Every part of the stack** | We can't read its metrics. **Pages** | It's down, or we're blind to it |
| **Node agent memory** | Over 80% of its limit for 15 minutes | That machine's metrics are about to stop |
| **Node agent speed** | It takes over 2 seconds to answer | The machine itself is struggling |

### VictoriaMetrics: stores the metrics

We didn't write these. VictoriaMetrics ships a good set of alerts for itself, so we turned it on. These are the ones to know:

| Watch | Alert when | What it tells you |
|---|---|---|
| **Disk** | It will be full within 3 days. **Pages** | Add space now |
| **Alert rules** | A rule fails, or its check gets skipped | Some alerts aren't working |
| **Agent queue** | vmagent throws data away. **Pages** | The metrics store was out of reach for too long |
| **New series** | Too many new ones keep appearing | Often, someone put a changing value in a label |
| **Alertmanager** | It fails to send an alert | Someone didn't get told |

---

## Next in the series

That's the whole stack. In **[Part 9](/blog/observability-stack-scorecard/)** we go back to the seven criteria from [Part 1](/blog/why-we-self-host-observability/) and score it: how it performs, what it costs, and what comes next.
