---
title: "The visualization layer: Grafana and the tools around it"
subtitle: "Moving the data was the easy part. Then we had to move the engineers."
description: "One Grafana over many regions, with each region keeping its own data, plus the command-line tools and AI assistant our engineers use to query metrics, logs and traces."
author: "Vivek Agarwal"
date: "2026-12-28"
tags: ["observability", "grafana", "ai-agents", "data-residency", "sre"]
series: "aspora-observability-stack"
seriesPart: 6
cover: "../../assets/blog/observability/06-cover.png"
medium: "https://agarwalvivek29.medium.com/24ea5dd1bd39"
mediumDate: "2026-12-31T04:05:00Z"
---
We had moved the metrics, the logs and the traces. On paper, our engineers had lost nothing.

Then one of them told me what they missed. It wasn't a chart. In Datadog, there was an AI assistant called Bits AI. You could type a question about a broken service and it would go and look. **They missed being able to just ask.**

That changed how I saw the job. I had been thinking about where to store data. Our engineers never see any of that. They see the tools on top of it, and those tools decide whether they use the platform or work around it.

So this post is about that layer: one Grafana instead of many, dashboards people want to open, two command-line tools that our engineers and their AI agents use, and an assistant I built because someone asked for it. Some of it caught on straight away. Some of it didn't, and I'll say which.

---

## TL;DR

- **One Grafana for everything.** It reads seven environments. Each region keeps its own data, and only the answers travel.
- **One good dashboard that fits every service,** and a simple way for teams to add their own.
- **Two CLIs do most of the work.** `gcx` is how our engineers make dashboards. `quickwit-cli` is how they search logs, every day.
- **Lookout, an AI assistant inside Grafana.** It has found real bugs, but fewer people use it than I hoped.
- **The lesson that shaped all of it:** don't tell engineers which tool to adopt. Listen to what they miss, and give them that.

---

## One Grafana instead of many

Production, staging, QA and analytics each had their own Grafana, or were about to. Every new region would have added more.

In September 2026 we moved to one global Grafana. It has one address and one login, and it reads seven environments today.

The data didn't have to move. Grafana doesn't store telemetry. It sends a question to a store and draws the answer. So each region keeps its own data, and only the answers travel.

![One global Grafana reads from London, Mumbai, US Ohio and UAE, and each region keeps its own data](../../assets/blog/observability/06-one-grafana.png)

*The design. Each region keeps its own data, and a new region is a new data source, not another Grafana.*

Our Grafana runs in Mumbai. A query to London takes about 0.1 seconds longer than a local one, and the traffic between regions costs about $10 a month. In return, there's one Grafana to upgrade and secure, and one copy of each dashboard.

The catch is that staging and production now sit behind the same login. Open source Grafana [can't set permissions on each data source](https://grafana.com/docs/grafana/latest/administration/data-source-management/), so check that first if you need hard walls between them.

**What about data that can't leave its country?** Where data is *stored* and who can *see* it are two different questions. Our data is stored in its own region and stays there. We're a global team, though, so an engineer in London can look at a chart of data held in India. The answer is drawn on their screen, and we don't keep a second copy of the data. We've also started masking personal information in our logs, so there's less to worry about in any answer. Rules differ by country, so ask your compliance team both questions, not only the first.

**One Grafana also means one shared door.** Someone once opened a dashboard that covered 90 days and refreshed every 5 seconds. Each refresh asked for 90 days again. For about four minutes, it slowed the metrics store down for everyone. Nobody did anything wrong. We just hadn't set a limit, and now we have.

> **When everyone shares one Grafana, limit the time range and the refresh rate before someone finds out why.**

> **Engineers pick an environment, not a Grafana.**

## Dashboards people want to open

Our engineers were used to Datadog's dashboards, which are some of the best you can get. They didn't like the usual Grafana dashboard, which is one long page of charts. So we didn't build that.

**Tabs, not one long page.** Every service gets the same dashboard, split into ten tabs. Each tab answers one question: is it healthy, which endpoint is slow, what changed, what does it call, what is failing. A click on a trace ID opens the full trace, with its logs underneath.

**Golden dashboards.** We build these once, and they work for every service in every environment. The numbers come from traces, so a new service has a full dashboard as soon as it's traced. Its team does nothing. Others cover logs, queues, Kafka consumers and the outside services we call.

**Team dashboards.** A golden dashboard can't know what a failed gold order means. The orders team does. So teams build their own, in their own folders, next to the golden ones.

**Backed by Git.** You edit a shared dashboard in the browser and press save. Grafana's [Git Sync](https://grafana.com/whats-new/2026-04-20-git-sync-for-grafana-dashboards-and-folders-now-generally-available/) commits it to a repository. So every shared dashboard has a history and a way back, and nobody has to write one as code.

## Two CLIs, for engineers and their agents

Our engineers are Claude maxxers. They don't build dashboards by hand. In Datadog, they rarely had to, because so much was already built for them.

If we had told them to go and build their own in Grafana, most would rather have had no dashboard at all. So we didn't ask them to click more. We gave their agents a command.

### gcx: describe the dashboard, and get it

A very dear friend recommended [gcx](https://github.com/grafana/gcx), Grafana's own open-source CLI. Today, it's how our engineers make almost every dashboard.

You tell Claude what you want to see. It uses gcx to find the right metrics, write the dashboard and save it to Grafana. It can also render the dashboard as an image, look at it, and fix what's wrong. gcx comes with skills that teach an agent these steps.

```
# How busy is this service?
gcx metrics query -d <metrics> 'sum(rate(traces_spanmetrics_calls_total{service="checkout"}[5m]))' --since 1h
# Show me its failed requests
gcx traces query -d <traces> '{ resource.service.name = "checkout" && status = error }' --since 1h
# Create a dashboard, then render it as an image
gcx dashboards create -f checkout.yaml
gcx dashboards snapshot <dashboard>
```

It goes through the global Grafana, so one setup reaches every environment. Add `--share-link` to a query, and it also prints a Grafana link, so a person can check what the agent found.

### quickwit-cli: the same idea, for logs

gcx's log commands are made for Loki, and our logs are in Quickwit. So I took what I learned from gcx, built [quickwit-cli](https://github.com/agarwalvivek29/quickwit-cli), and open-sourced it. The command is `qw`:

```
# Install it, then sign in with your company account
curl -fsSL https://raw.githubusercontent.com/agarwalvivek29/quickwit-cli/main/install.sh | sh
qw login
```

Then search from any terminal:

```
# Find errors from one service
qw search <index> 'level:error AND service:checkout' --since 1h
# When did they start?
qw histogram <index> 'level:error AND service:checkout' --since 6h --interval 15m
# Follow new logs as they arrive
qw tail <index> 'service:checkout'
```

Each environment is a context, like in `kubectl`. You switch with `qw context use <name>`. The repository also has a [skill](https://github.com/agarwalvivek29/quickwit-cli/tree/main/skills) that teaches a coding agent to use it.

**The other half is a proxy.** Open-source Quickwit has no login, so anyone who can reach it can search it. Our proxy, `qwproxy`, sits in front and adds what's missing:
- **Login.** People sign in with their company account. Agents and bots can get their own keys, which expire or can be revoked.
- **An audit trail.** It records who searched for what, and when. It never records the results.
- **Control.** Only searching and reading are allowed. Nobody can change or delete logs through it.

That's what lets us give agents access to logs. An engineer can ask Claude why checkout is failing. Claude searches the logs, finds the trace, and comes back with an answer and a link. The engineer doesn't have to learn three query languages, or leave the terminal.

This is the tool that caught on. Our engineers use it every day. Within weeks of launch, about 93% of all log searches came from `qw`, and coding agents ran most of them ([Part 3](/blog/why-we-chose-quickwit/)).

## Lookout: just ask

Back to the engineer who missed being able to ask. Good dashboards help if you know where to look. Often you only have a question: *is this error hurting customers?*

So I built [Lookout](https://github.com/agarwalvivek29/grafana-lookout), an open-source AI assistant for self-hosted Grafana, inspired by Bits AI. It opens beside any dashboard, and knows which service and time range you're looking at.

On the day we launched it, errors on one of our services were up about ten times, from 0.3% of requests to 3.3%. We asked Lookout one question: *real, or noise?* It read the failing requests and found the cause. A new value had started arriving in the data, and the code's list of allowed values didn't have it. It was a real bug.

![Lookout answering a question on the demo shop, with links and live charts](../../assets/blog/observability/06-lookout-answer.png)

*Lookout on its demo shop. The question was: "Checkout is failing for customers. What's going on?" It took nine steps and 35 seconds.*

You can ask it to find the cause of a problem, explain a chart, write a query, or build and change a dashboard. Three things make it safe to use:
- **It runs as you.** It uses your Grafana login, so it can't show you anything you couldn't open yourself.
- **It shows its work.** Answers come with links to the panels and queries behind them.
- **It can't save anything.** It proposes a dashboard change with a preview. You click Apply.

You choose the model, and your questions and the query results go to it. If nothing may leave your network, run your own.

It needs Grafana 13.2 or newer, and no cloud account. The repository has a demo shop you can start with Docker and break on purpose. If you try it, tell me what it gets wrong.

**It hasn't caught on the way the CLIs have.** It has helped a few times, but most of our engineers don't open it every day. They already have an assistant in the terminal, and `qw` and `gcx` gave it access to our data. I'm still glad I built it, because it's there for the moments when you're already looking at a chart. But it taught me that the best place for a tool is where people already work.

> **It can look at everything you can. It can't press the button.**

---

## What I learned about moving engineers

If you tell engineers "this is what you use now", most of them won't. They'll push back, quietly keep the old way, and in the end you'll be the one who goes back.

So let them come to you with problems. Ask what they miss. Then come back with something that solves it well. When I did that, people moved on their own. Our engineers never had to be told to use `qw`.

Engineers have habits and opinions, and changing tools is always some friction. That's fine. If the new way is better for them, you'll get there.

> **Don't make engineers learn your platform. Listen to what they need, and build that.**

---

## If you're building this too

1. **Start with one global Grafana.** Merging many later is more work.
2. **Name every data source the same way.** That's what lets one menu switch a dashboard between environments.
3. **Limit the time range and refresh rate** on shared dashboards from day one.
4. **Build one good service dashboard first,** and organise it by the questions people ask.
5. **Give agents a command,** with a login and a record.
6. **Put tools where people already work,** and check whether they get used.
7. **Ask your engineers what they miss,** and start there.

---

## Next in the series

All of this helps when someone is looking. When nobody is, alerts take over. In **[Part 7](/blog/alerts-worth-waking-up-for/)** we look at which ones are worth waking up for.
