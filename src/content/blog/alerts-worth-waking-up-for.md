---
title: "Alerts worth waking up for"
subtitle: "It's 3am and your phone rings. It should be for something your customers can feel."
description: "How we design alerts: golden alerts, infrastructure, external partners and business alerts, who owns and gets each one, separate query nodes for alert rules, and SLOs and error budgets."
author: "Vivek Agarwal"
date: "2026-12-28"
tags: ["observability", "alerting", "slo", "on-call", "sre"]
series: "aspora-observability-stack"
seriesPart: 7
cover: "../../assets/blog/observability/07-cover.png"
medium: "https://agarwalvivek29.medium.com/e56b0f4fce11"
mediumDate: "2027-01-01T04:05:00Z"
---
It's 3am and your phone rings. Here are two ways it could wake you up:

> `POST /v2/orders`: error rate is above 5%

> Card payments in the UAE are failing. 4 out of 10 went through in the last 10 minutes. Normal is 9 out of 10.

It's the same problem, and I made up the numbers. But only one of these tells you what's going on. With the first one, you need to know what that endpoint does, who calls it, and whether it can wait until morning. Usually, one or two developers know that, and they may be asleep.

With the second one, anyone on the team knows: customers can't pay, and it can't wait until morning.

For years, alerting meant the first kind: CPU, memory, error rates, one endpoint at a time. Those alerts still matter. If an endpoint is failing, someone has to fix it, and ours still page us for that. But they tell you what a machine is doing. **They don't tell you what a customer is going through.**

So this post isn't about replacing the first kind. It's about giving the second kind the attention it deserves, because it matters even more, and it's the one that often gets missed. I'll show you how we do both, and how to help every team write the second kind.

---

## TL;DR

- **Start with the customer.** A good alert says who is affected and how badly, in words that anyone on call understands.
- **Keep the standard alerts.** CPU, memory, errors and slow endpoints tell you *why*. We write them once, and all of our traced services get them, around 70 today, without any code.
- **Make business alerts easy to write.** The platform team gives the tools. The product team knows what normal looks like, so it writes the rule.
- **Borrow Google's rules.** Their SRE books have simple tests for what should wake someone up.
- **Protect the alerts themselves.** Give them their own query pool, and make sure that "resolved" really means resolved.

---

## What the usual alerts can't tell you

Most teams start with three kinds of alerts. All of them are useful, and all of them leave out the same thing.

| Alert | What it tells you | What it can't tell you |
|---|---|---|
| **CPU, memory, disk** | A machine is working hard | Whether anyone noticed. High CPU can be a healthy service on a busy day |
| **Service errors and speed** | Some requests fail, or are slow | Which ones. A failed payment and a failed profile picture count the same |
| **One endpoint** | Exactly where it fails | What that endpoint means to a customer, unless you wrote it |

The person on call has to fill in that last column alone, at night, before they can decide if it's serious. That takes time, and it takes someone who knows the code.

There's a worse case too, and we've faced it more than once. A bank starts declining card payments. It answers fast, and it answers politely: "declined". There are no errors and nothing is slow. Every alert in that table stays quiet. **And customers can't pay.**

## Business alerts: say what the customer feels

A **business alert** watches what your customers came to do, not the machines that do it. For us, that's sending money. For a shop, it's checking out. For a food app, it's an order reaching the door.

For payments, these are the questions we ask:

- **Is the success rate falling?** We check it for each country. A sharp drop pages in 10 minutes. A slow decline posts a warning after 30. This is the one that catches those declined payments, while everything else is green.
- **Has it gone quiet?** Zero payments means zero failures, so an error alert stays silent. You need a separate alert for "nothing is happening".
- **Is anything stuck?** An order that never fails and never finishes shows up in no error rate.
- **Did the job run?** A scheduled job that doesn't start has no errors either.
- **Is the metric itself still there?** If the number disappears, every alert built on it goes silent.

Small countries need more patience. With five payments an hour, one failure is a 20% drop. There we wait up to an hour before we decide.

> **An alert should tell you who is hurt before it tells you what broke.**

### How to help every team write them

Only the payments team knows what a normal day of payments looks like. So the platform team can't write these alerts for them. What we can do is make it easy:

- **One number to start with.** Ask the team: *what did customers come here to do, and how do we count it?* The service publishes that count as a metric.
- **One place to put the rule.** It lives in the same file as the service's other settings. Adding one is a normal pull request, and we review it.
- **One sentence that anyone can read.** The message has to say what customers can't do, where, and how far it is from normal. If someone from another team can't understand it, it isn't finished.

Start with "has it gone quiet?". It's the easiest one to write, and it catches problems that no error rate can see.

## The standard alerts still matter: they tell you why

A business alert says that payments are failing. It doesn't say why. For that, you still need the usual ones, and nobody should have to write them twice.

We sort every alert by the question it answers. That also decides who writes it.

| Kind | The question | Who writes it | What a service team does |
|---|---|---|---|
| **Business** | Can customers do what they came to do? | The team that owns the product | Everything |
| **Golden** | Is the service up, fast and free of errors? | Platform team | Adjusts the limits |
| **External partners** | Is a company we depend on failing? | Platform team | Lists its partners, adjusts the limits |
| **Infrastructure** | Are the queues, databases and Kubernetes healthy? | Platform team | Claims its queues, adjusts their limits |

**Golden alerts** are the usual checks, called **RED**: rate, errors and duration. We add one more, whether the service is up at all. All of our traced services get them, around 70 today, and nobody has to add code. The numbers come from the traces in [Part 5](/blog/why-we-chose-odigos-ebpf-tracing/), so a new service is covered as soon as it's traced and takes traffic.

Teams can't edit these shared rules. They can change the limits, or switch an alert off where it makes no sense. If every team copied the rules, we'd have 70 versions to fix. With one copy, a fix reaches everyone at once.

**Check each endpoint too, not only the whole service.** Say a service gets 10,000 requests, and 20 of them create a payment. All 20 fail. The service shows 0.2% errors, so nothing pages. The endpoint shows 100%. An average can hide the only number that matters.

**For partners, watch your own calls.** We move money through banks and payment companies. When one has a problem, our customers see it as our problem. A partner's status page tells you what they think. Your own failed calls tell you what your customers feel. Every call is already in our traces, so this needs no code either.

The full lists, with our limits, are at the end.

## What Google's SRE books taught me

Google has written two books about running large systems, and both are free to read online. If you read only one chapter, read [the one on monitoring](https://sre.google/sre-book/monitoring-distributed-systems/). These are the rules I'd borrow first.

**1. Alert on symptoms more than causes.** A symptom is what users feel. A cause is why. The book says "it's better to spend much more effort on catching symptoms than causes". It talks about users, not about business metrics. But a business alert is the same idea, taken one step further: the symptom, in your customer's words.

**2. Ask these questions before an alert can wake someone:**
- Does it mean that users are being hurt?
- Can I do something about it?
- Does it have to be now, or can it wait until morning?
- Will I ever look at it and ignore it?
- Is someone else already being woken up for the same thing?

**3. If the answer is always the same, automate it.** "If a page merely merits a robotic response, it shouldn't be a page." If you restart the same pod every time, let a machine do it.

**4. Count your pages.** [The book's limit](https://sre.google/sre-book/being-on-call/) is two incidents in a 12-hour shift, because handling one properly takes about six hours. If you get more than that, fix the alerts before you add new ones.

**5. Page on how fast you're failing, not only on a fixed limit.** This one needs three short words:

- **SLO** (objective): the target you set for yourself. For example, 99.9% of payment requests succeed.
- **SLA** (agreement): what you promise a customer, usually with a penalty. Keep your SLO stricter than your SLA, so you find out before they do.
- **Error budget**: what the SLO lets you lose. At 99.9%, that's about 43 minutes of full outage in 30 days.

The budget turns "is this bad?" into "how fast are we spending it?". That speed is called the **burn rate**. For a 99.9% target, [Google suggests](https://sre.google/workbook/alerting-on-slos/) starting here:

| You've used | In | What to do |
|---|---|---|
| **2% of the month's budget** | 1 hour | Page |
| **5%** | 6 hours | Page |
| **10%** | 3 days | Open a ticket |

A big failure wakes someone in minutes. A slow leak waits for the morning. Our golden alerts still use fixed limits, such as 1% errors. They're a good start, because they need no agreement from anyone. Once a team knows its real target, burn rate is the better alert.

## An alert has to be true

One morning, a green message appeared in a team's channel: **Resolved**. But the text under it said that thousands of messages were still stuck in the queue. An engineer read it properly, saw that both couldn't be true, and told me.

The problem had never gone away. Alertmanager is the tool that sends our alerts to people, and we run three copies of it, so that one can fail. But one of our rule checkers was sending its alerts through a load balancer, which picked one copy at a time. When it moved to another copy, the first one stopped hearing about the problem. After four minutes of silence, it decided that the problem was over, and said so.

The copies tell each other which messages they've sent. They don't share the alerts themselves. So the fix was simple: send every alert to all three copies, which is what [Alertmanager's own guide](https://github.com/prometheus/alertmanager#high-availability) tells you to do. They still send only one message.

No customer was affected. But a false "resolved" is worse than a noisy alert, because it tells people to stop looking.

> **If people can't trust "resolved", they can't trust "firing" either.**

## Give alerts their own query pool

This is the one that surprises people.

In VictoriaMetrics, a part called `vmselect` answers every query. It can only run a fixed number at once. The rest wait in line.

Now think about an incident. Everyone opens dashboards at the same moment, and each one sends dozens of queries. If alert rules share that line, they wait behind the dashboards. **Your alerts get slow exactly when you need them.**

So we run two pools over the same data:

![Two vmselect pools read the same storage: one for people and AI agents, one only for alert rules](../../assets/blog/observability/07-two-pools.png)

It's cheap, because `vmselect` stores nothing. It's two more small pods. And the rules are the bigger customer by far: in a normal week they send about 25 times as many queries as people and dashboards do.

Both pools also limit how much memory one query can use, and how many series it can touch. A careless query gets an error, and everyone else keeps working. The two pools still share the same storage, so this protects you from a long line, not from a storage problem.

## Who gets the alert

Every alert carries two labels: which service it's about, and how bad it is. That's all we need to send it to the right place:

![How an alert finds the right person, by owner and by how bad it is](../../assets/blog/observability/07-routing.png)

The list of services and owners is a set of small files in Git. To move a service to another team, you change one line. If an alert has no owner, the platform team gets it, and then finds out whose it is.

| | Platform team | Service team |
|---|---|---|
| **Shared rules** | Writes and fixes them | Adjusts the limits |
| **Business alerts** | Provides the metrics store, the format and the review | Writes and owns them |
| **Routing** | Runs the paging tool and the owner list | Keeps its services and rotation up to date |
| **When it fires** | Handles the cluster, and anything with no owner | Handles its own services |

## Keeping the noise down

1. **Page only if someone must act now.** Critical alerts page. Warnings go to the team's channel. Anything less isn't sent at all.
2. **Wait before firing, and need enough traffic.** Most of our pages need the problem to last 5 minutes. Our error alerts also need at least five failures, because one failure out of two requests is 50%.
3. **Let the big alert hide the small ones.** If a service is down, we don't also send its error and latency alerts. Alertmanager calls this *inhibition*. It turns one problem into one page.
4. **Try it on last week.** Run the rule on the past seven days before you ship it. If it would have fired 20 times, change it.
5. **Silences must end.** Silence a problem you already know about, for as long as the fix takes. If you need more than a week, the alert is wrong.
6. **Delete alerts nobody acts on.** If the answer is always "ignore it", it isn't an alert.

---

## If you're building this too

1. **Write one business alert per product.** Start with "has it gone quiet?".
2. **Read your alert messages out loud** to someone from another team. If they can't tell who is affected, rewrite them.
3. **Give every service the standard alerts for free.** A few good ones for every service beat fifty for one.
4. **Alert on each endpoint**, so an average can't hide a dead one.
5. **Send every alert to every copy of Alertmanager**, never through a load balancer.
6. **Separate the alert queries** before your first big incident, not after.
7. **Look at last month's pages.** For each one, ask what someone did. If the answer is nothing, change it or delete it.

---

*If you only wanted the ideas, you can stop here. The rest is our standard alerts, for when you're setting up your own.*

---

## The standard alerts, with our limits

### Golden alerts

| What went wrong | Fires when | What happens |
|---|---|---|
| **All copies are down** | None available for 5 minutes | Pages |
| **Errors** | Over 1% of requests fail for 5 minutes | Pages |
| **One endpoint is failing** | Over 5% of its requests fail for 5 minutes | Pages |
| **One endpoint is very slow** | The slowest 1% take over 5 seconds, for 5 minutes | Pages |
| **Slow** | The slowest 5% take over 2 seconds, for 10 minutes | Posts in the team's channel |
| **No traffic** | No requests for 10 minutes. Off until a team turns it on | Pages |

A team can raise or lower a limit for the whole service or for one endpoint. Limits must stay within a range, so nobody can set the error limit to 100% by mistake.

### External partners

| What we see | Fires when | What it usually means |
|---|---|---|
| **No answer, or a server error** | Over 1% for 10 minutes warns. Over 5% for 5 minutes pages | Their problem, or the network between us |
| **They reject our requests** | Over 10% for 10 minutes warns | Our problem: an expired key, a blocked address, or a rate limit |
| **One of their endpoints fails** | Over 5% for 15 minutes warns. Over 20% for 10 minutes pages | Part of their service is down, and the rest looks healthy |
| **They're slow** | The team picks the limit | Our requests start to pile up behind theirs |

The first two rows are separate on purpose. One means "call the partner". The other means "check what we changed".

Quiet partners are hard to watch this way. If you call someone ten times a day, a percentage tells you nothing. For those, count the failures instead.

### Infrastructure and Kubernetes

The Kubernetes ones come from the standard open-source rules, so you don't have to write them.

| What we watch | Alert when | Who hears about it |
|---|---|---|
| **Queues (SQS)** | Messages wait too long, pile up, or land in the failed-message queue | The team that reads the queue |
| **Kafka consumers** | A reader falls too far behind | The team that runs the reader |
| **Pods and rollouts** | A pod keeps crashing, runs out of memory, or a release gets stuck | The team that owns the service |
| **Nodes and the cluster** | A machine or the control plane is in trouble | Platform team |
| **Databases and Kafka itself** | Disk, CPU or connections run high, or a copy falls behind | Platform team |

A team claims a queue or a Kafka reader with one line, and can then set its own limits. **A queue that nobody claims still alerts.** It goes to the platform team, so a forgotten queue makes noise until someone owns it.

---

## Next in the series

Now you know which alerts are worth waking up for. In **[Part 8](/blog/who-watches-the-watchers/)** we ask an odd question about them: who tells you when the alerting itself dies?
