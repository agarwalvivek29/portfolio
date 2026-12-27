---
title: "Why we chose Odigos, and how our eBPF tracing works"
subtitle: "Around 70 services traced with no code changes, and what it took to get Go working."
description: "How we auto-instrumented around 70 services with Odigos, why Go needs eBPF, how a trace ID gets written into a running process, and the kernel protections that stood in the way."
author: "Vivek Agarwal"
date: "2026-12-28"
tags: ["observability", "ebpf", "odigos", "opentelemetry", "golang"]
series: "aspora-observability-stack"
seriesPart: 5
cover: "../../assets/blog/observability/05-cover.png"
medium: "https://agarwalvivek29.medium.com/a96b2c5e8909"
mediumDate: "2026-12-30T04:05:00Z"
---
When we turned on automatic tracing, our Java, Node and Python services lit up in minutes. Go stayed dark.

At first, there were no Go traces at all. We fixed that, and traces arrived, but they were broken. Every Go service showed up alone, cut off from the request that had called it.

Nothing was wrong with the tool. Our servers were doing their job. To trace a Go service without touching its code, you load a small program into the Linux kernel, and that program writes into the memory of a running service. **To a well-protected server, that looks a lot like an attack.**

It looks like one to a security team too. So the hardest part wasn't technical. It was sitting down with ours and explaining which protections we wanted to turn off, what an attacker could do with that, and how we'd keep it small.

This post covers how we chose Odigos over hand-written tracing, a vendor's agent, the OpenTelemetry Operator and OpenTelemetry's own eBPF tracer, what we told our security team, and what we gave up. It also covers the option I'd look at first if I were choosing for Go today. The second half explains how eBPF traces a Go service.

---

## TL;DR

- **We chose Odigos:** one install that traces around 70 services with no application code changes.
- **Why:** it manages two kinds of tracing for us. Where a language has a runtime (Java, Node, Python), it adds the OpenTelemetry SDK. Where it doesn't (Go), it runs OBI, OpenTelemetry's eBPF tracer. The output is plain OpenTelemetry, so nothing ties us to one backend.
- **How it performs:** a median of about 5m CPU and 75Mi of memory on each production node.
- **What it costs:** less than $1K a month in production.
- **What we gave up:**
  - the detail of hand-written spans.
  - some kernel protection on one small group of nodes.
  - independence from one company's project.
- **What has changed since:** OpenTelemetry can now instrument Go at build time. It's on my list to try, and we might move to it.
- **The lesson that shaped the design:** if you have to turn a protection off, turn it off in the smallest place you can.

---

## The job, and the constraints

At Aspora, instrumentation has to:
- **trace every service**, with no application code changes.
- **join the pieces together**, so one request through Java, Node and Go services is one trace.
- **describe things the same way** in every language, so one dashboard fits all of them.
- **send OpenTelemetry**, so the backend stays replaceable.

The constraints, narrowed from [Part 1](/blog/why-we-self-host-observability/):
- around 70 services: roughly 40 Java, 15 Go, 10 Node and 5 Python.
- EKS Auto Mode. AWS manages the nodes, they run Bottlerocket, and there's no SSH.
- opt-in for each service, so we can move them one at a time.
- one engineer running the platform. Asking 70 codebases to add tracing by hand isn't a plan. It's a wish.

## What we measured against

| Criterion | Weight for instrumentation | Why |
|---|---|---|
| Operational load | ●●● | One engineer can't chase 70 codebases |
| Open standards & exit | ●●● | We were removing one lock-in and didn't want another |
| Cost at our scale | ●● | An agent on every node is paid for on every node |
| Scale headroom | ●● | New services and nodes should be covered without extra work |
| Deploy anywhere | ●● | It has to run in every region, on managed nodes |
| Durability & availability | ● | If tracing stops, the service must carry on |
| Query experience | n/a | That's the backend's job ([Part 4](/blog/why-we-chose-tempo/)) |

---

## Three places to put the instrumentation

Every tracing tool answers one question first: **where does the measuring code live?**

![Three places tracing code can live: in the code, in the runtime, or in the kernel](../../assets/blog/observability/05-where-the-code-lives.png)

- **In the code.** Each team adds a library and writes spans. You get exactly what you want, one codebase at a time.
- **In the runtime.** An agent loads when the process starts and wraps common libraries. Java, Node and Python all have an official way to do this.
- **In the kernel.** Small programs watch the process from outside. The service doesn't know they're there.

Go is the reason the third one matters. A Go service is a single compiled file, with no virtual machine or interpreter for an agent to load into.

> **For Go, tracing without code changes meant working from inside the kernel.**

## The comparison, by workload

| Workload | SDK by hand | A vendor's agent | OpenTelemetry Operator | OBI on its own | Odigos (SDK + OBI) |
|---|---|---|---|---|---|
| **Java, Node, Python** | Code changes in each service | No code changes | No code changes | No code changes, seen from outside | No code changes, SDK inside the process |
| **Go** | Code changes in each service | Depends on the vendor | eBPF, off by default, one privileged agent in each pod | eBPF, one agent on each node | OBI, one agent on each node |
| **One trace across languages** | Yes, if every team does it | Yes, in the vendor's format | Yes | Yes, with limits on encrypted traffic | Yes |
| **Custom business spans** | Its best case | With the vendor's library | Add the SDK on top | Add the SDK on top | Add the SDK on top |
| **Output** | OpenTelemetry | Often the vendor's own | OpenTelemetry | OpenTelemetry | OpenTelemetry |
| **What you run** | Nothing extra | The vendor's agent | An operator | A DaemonSet | Operator, DaemonSet and collectors |

OBI is [OpenTelemetry eBPF Instrumentation](https://opentelemetry.io/docs/zero-code/obi/), the OpenTelemetry project's own eBPF tracer. Odigos isn't a rival to it. Odigos runs OBI, and manages it next to the SDKs.

---

## Narrowing it down: five to one

We made this choice in April and May 2026, and some of these tools have moved since. I say so where it matters.

### Round 1: no code changes. The SDK by hand drops out

**The OpenTelemetry SDK, added by hand,** gives the best spans. But for us it meant about 70 codebases, four languages and months of work across teams. *It would win* for a handful of services, or for a team starting fresh. Nothing stops a team adding its own spans later, on top of what we do.

### Round 2: no new lock-in. The vendor's agent drops out

**A vendor's own agent** is often the fastest way to a full trace. But the agent sits inside every service, so leaving the vendor means touching every service again. We were in the middle of doing exactly that. *It would win* for a team that's happy with its vendor and its bill.

### Round 3: Go on every node, not in every pod. The Operator drops out

**The OpenTelemetry Operator** is the official Kubernetes option, and it's solid for Java, Node, Python and .NET. It can trace Go with eBPF too, but [its docs](https://opentelemetry.io/docs/platforms/kubernetes/operator/automatic/) list some limits:
- Go support is off by default.
- it adds an agent to each Go pod, and that agent must be privileged and run as root.
- Go pods with more than one container aren't supported.

We'd rather have one agent on the node than a privileged one next to every Go service. *It would win* for a fleet without Go.

### Round 4: OBI for everything, or only for Go? OBI on its own drops out

**OBI** can trace Java, Node and Python too, not only Go. It needs no restarts and puts nothing inside the process. So why not use it everywhere and skip the SDKs?

Because where a language has a runtime, the SDK does a better job:
- **It sees more.** The SDK wraps the framework and its libraries, so it can show steps inside the service. OBI mostly sees the requests going in and out.
- **It keeps the trace together.** The SDK knows which request each piece of work belongs to. OBI has to work that out from outside, across threads and event loops, and [its docs](https://opentelemetry.io/docs/zero-code/obi/distributed-traces/) list limits for each language.
- **It handles encrypted calls.** The SDK adds the trace header before the request is encrypted. OBI can do that for Go. For other languages it adds the header on the network, where it can't change an encrypted request.

The SDK has a price: a restart to join, and some work inside the process. We think that's worth it for better traces. Go has no runtime to load an SDK into, so that's where OBI fits.

So we want both, and something has to manage them. That's the job Odigos does. It sets up the SDK or OBI for each service, and collects the output in one place. We didn't run a formal bake-off, so this is a judgment about design, not a benchmark. *It would win* on its own for a fleet that's mostly compiled languages, or for services you can't restart.

## Why we chose Odigos

1. **One tool manages both kinds of tracing.** The SDK where there's a runtime, OBI where there isn't.
2. **No code changes.** Teams didn't have to learn a tracing library or find time for it.
3. **The output is plain OpenTelemetry.** Our collector receives it and can send it anywhere.
4. **It's opt-in for each service.** We could move one service, check it, and move the next.
5. **The pieces are standard.** Our Java services run the OpenTelemetry Java agent, and our Go services run OBI. If we ever drop Odigos, we keep the format and most of the parts.

---

## What I'd look at first today

If I were choosing for Go now, I'd give a hard look at **OpenTelemetry's compile-time instrumentation for Go**.

It adds the tracing code while the service is being built. You run `otelc go build` where you used to run `go build`, and the tracing is compiled into the binary. There are no source changes, and nothing to attach at runtime.

That's a fourth place to put the instrumentation: **in the build**. For us it could remove a lot of what the second half of this post explains. No eBPF for Go means no special nodes and no kernel trade-off.

I didn't evaluate it in April and May. It wasn't widely known, and it hadn't reached a stable release. [Version 1 came out in July 2026](https://opentelemetry.io/blog/2026/go-compile-time-instrumentation-v1/), after we'd made our choice. There are things to check first:
- **Coverage.** Version 1 supports a focused set of libraries, including `net/http`, `database/sql`, gRPC and Redis. Ours all have to be on the list.
- **Builds.** Every Go service has to be rebuilt through the new tool, and so does every upgrade of it. With eBPF we upgrade one agent.
- **Overhead.** The tracing code runs inside the service, so we'd measure it.

It looks impressive. I haven't tried it on a service yet, but it's on my list. If it does what it promises, we might move our Go services to it. It's also an OpenTelemetry project, so no single company can close it. Everything downstream would stay the same, because it also speaks OpenTelemetry.

---

## How we run it

![How we run Odigos: SDKs on most nodes and eBPF on Go nodes, both sending through a gateway and the OpenTelemetry Collector to Tempo](../../assets/blog/observability/05-how-we-run-it.png)

- **Services opt in through our Helm library.** It's a setting, not a code change.
- **We run our own build of Odigos.** It's the open-source version, plus a few small changes we needed. Apache 2.0 allows that. Every change is one more thing for us to maintain, so we keep them few.
- **One Odigos pod on every node.** It holds the agent and a small collector.
- **Three gateways** add cluster and environment names, then pass traces to our own OpenTelemetry Collector.
- **Only traces go this way.** Metrics and logs have their own paths (Parts 2 and 3). Turning them on in Odigos would also make the node agent fully privileged.
- **Go services get their own nodes.** That's 7 of our 51 nodes in the main production cluster. Kernel lockdown is off there, and a taint keeps everything else away.

That last point is the main design decision in this post, and it's the one we had to explain to our security team.

---

## What we told our security team

"We need to turn off a kernel protection" is a bad way to start that conversation. These four questions worked better.

**1. What does the tool need?** There are four separate protections between an eBPF program and the kernel, and the second half of this post goes through each one. Two had to change on every node: the agent gets a fixed list of kernel powers, and its own security label. A third, running as fully privileged, stays off everywhere. Only the fourth, **kernel lockdown**, had to be turned off, and only for Go.

**2. What do we lose?** Lockdown stops even the root user from changing the running kernel. It doesn't keep an attacker out. It matters after someone has already broken out of a container and become root on the machine. With lockdown on, they still can't load their own kernel module or swap in their own kernel. Without it, they can, and that lets them hide and stay.

**3. How do we keep it small?** Lockdown is off on 7 of our 51 nodes. Only services that ask for those nodes can run there. SELinux, the system that limits what each process may touch, stays on. And nodes are replaced regularly, so nobody gets to stay on one for long.

**4. What did we refuse to do?**
- **Run the agent as privileged on every node.** It's the usual advice, and it's the quickest fix. It also gives one tool almost full control of every machine.
- **Turn SELinux off.** It protects everything on the node, not only the agent.
- **Turn lockdown off everywhere.** Our Java, Node and Python services don't need it off.

The honest answer to "are we as secure as before?" is no, not on those 7 nodes. We can say exactly what we gave up, where, and why. That's a conversation a security team can work with.

> **If you have to turn a protection off, turn it off in the smallest place you can, and write down what you lost.**

One trap to know about. On EKS Auto Mode, AWS turns lockdown on in its default node settings. When we made our own settings, leaving that line out didn't keep AWS's value. It turned lockdown **off**, without a warning. So if you have custom node settings, check this today, even if you never use eBPF.

---

## How it performs

Measured in production:

| | |
|---|---|
| **Coverage** | Around 70 services, with no application code changes |
| **Sampling** | None |
| **Typical node** | About 5m CPU and 75Mi of memory, for the agent and its collector |
| **Highest in a week** | Under 100m CPU and 600Mi, for one agent |
| **Joined-up traces** | One request through Java, Node and Go services is one trace |

`5m` is 0.5% of one CPU core. This is what Odigos uses on the node. The SDK also does some work inside each Java, Node and Python process, and we haven't measured that separately.

## What it costs

We estimate Odigos at **less than $1K a month** in production, from the CPU and memory it reserves at US list prices. The software itself is free.

The word that matters is *reserves*. With the default settings, the Odigos pod on each node reserved 750m CPU and 768Mi of memory. It used about 5m. Kubernetes keeps reserved CPU away from everything else, so we were paying for about 150 times what we used, on every node.

After watching real use for a few weeks, we cut the reservation in our main cluster to 90m and 640Mi. Nothing else changed. We left plenty of memory, because the busiest nodes do need it.

> **Check what you reserve, not just what you use.**

### The cost we didn't expect: slower scaling

No service broke or slowed down when it joined. But new pods took longer to start.

Before a Java, Node or Python service starts, a small setup container copies the tracing agent into its pod. That container's image is 107 MB. Our production runs in London, and the image was coming from our registry in Mumbai. On a new node, that took **28 seconds**. It's worst when you can least afford it, because a traffic spike is exactly when you get new nodes.

We now keep a copy of the image in London, where the same pull takes about 4 seconds.

> **Anything you add to every pod becomes part of how fast you can scale.** Measure it on a brand-new node, where nothing is cached yet.

## What we gave up

- **Detail.** Automatic spans show calls between services, databases and queues. They don't show what your business logic was doing. Teams can add their own spans where it matters.
- **Some kernel protection on the Go nodes.** It's a small group, but the loss is real.
- **A powerful agent on every node.** It isn't privileged, but it does have broad permissions. We treat it as part of the platform, not as another app.
- **Restarts to join.** Java, Node and Python services pick up the SDK when they start, so opting in means a rollout.
- **Independence from one company's project.** In November 2026, the company behind Odigos made its GitHub repository private, and new versions now need a customer token. The version we run is still Apache 2.0, and we already had our own copy, so nothing broke. We're staying on our own build, but security fixes are now our job. Before you depend on an open-source tool, check who owns it: a foundation or one company.

We accept these because the alternative was partial tracing, months later. And because the output is OpenTelemetry, we can change this layer without changing anything after it.

---

## If you're choosing too

1. **Count your languages first.** No Go → the OpenTelemetry Operator may be all you need. Mostly Go → look at build-time instrumentation before eBPF.
2. **Choose the output before the tool.** If it speaks OpenTelemetry, you can change the tool later.
3. **Roll out one service at a time.** Start with one that calls many others, so you can check that traces join up.
4. **Ask which kernel features your eBPF tool needs.** Reading and writing are different permissions. Check your nodes for lockdown before you start.
5. **Bring your security team in early.** Tell them what you need, what you lose and how you'll contain it. If you must loosen a node, make it a separate pool with a taint, so nothing lands there by accident.
6. **Check the hidden costs.** Lower the default reservations once you've seen real use, and time a new pod on a new node.
7. **Check who owns the tool, and keep your own copy.** One company can close a project. Keep the source and images of anything that runs on every node.

---

*That's the decision, and you can stop here. The rest of this post is for the curious: how the tracing works inside.*

## Internals

### How two services end up in one trace

[Part 4](/blog/why-we-chose-tempo/) described a trace as a parcel with a tracking number. The number travels between services in an HTTP header:

```
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
```

The long part is the trace ID. The shorter part is the ID of the calling span. So every instrumented service has two jobs:
1. **Read** the header on the way in, and time the work.
2. **Write** the header on the way out, on every call to another service.

If a service does only the first job, you still get spans, but the trace breaks in two. The second job is the hard one for eBPF.

### Java, Node and Python: load an agent at start-up

These languages all have a hook that runs before your code does. In Java it's the `-javaagent` option. In Node it's `--require`. In Python it's the module search path.

Odigos uses those hooks through Kubernetes:
1. A service opts in, and its pods restart.
2. As each pod is created, a Kubernetes **webhook** lets Odigos edit it before it runs.
3. Odigos adds a small step that copies the agent files in, plus the environment variables that point to them.
4. The runtime starts, sees the variables and loads the agent. The agent wraps common libraries, such as HTTP clients and database drivers.

Both jobs are easy from here, because the agent is ordinary code inside the process.

### Go: attach from the kernel

A Go service has no such hook. But the kernel can watch any process, and **eBPF** lets you load small programs into it. OBI supplies those programs, and Odigos runs OBI.

> **Worth knowing: what eBPF is.**
> A way to run small, checked programs inside the Linux kernel without changing the kernel. Before a program loads, the kernel's **verifier** reads every path through it. The program must always finish, and must never touch memory it isn't allowed to. If the verifier can't prove that, the program doesn't load.

The program needs a trigger. For tracing a service, that's a **uprobe**: a marker on one instruction in the service's own code.
1. The agent opens the Go binary and finds functions it knows, such as the one in `net/http` that handles a request.
2. It asks the kernel to put a probe at that function's address.
3. When the service reaches that address, the CPU switches to the kernel for a moment. The kernel runs the eBPF program and then lets the service continue.
4. The program notes the time and reads the function's arguments, such as the route.
5. A second probe where the function returns gives the end time. Now there's a span.

Go makes this harder in a few ways:
- **Arguments live in registers.** Go has its own rules for passing them, so the program has to know which register holds what.
- **Field positions move.** To read a URL, the program needs its exact place inside a struct. That can change between library versions.
- **Goroutines aren't threads.** One request can hop between threads, and one thread serves many requests. So the program follows the goroutine, not the thread.
- **Stacks move.** Go copies a goroutine's stack when it grows, which breaks the usual way of catching a function's return. Tools put a probe on each return instruction instead.

### Writing the header from outside

Reading is the safe half. To join two traces, the outgoing request needs a `traceparent` header that the service never wrote.

![How eBPF probes read the trace ID from an incoming request and write it into the outgoing one](../../assets/blog/observability/05-writing-the-header.png)

So the probe adds it. While the service is preparing the request, the eBPF program writes the header into the service's own memory, with a kernel helper called `bpf_probe_write_user`. The service then sends it like any other header.

Because the write happens before encryption, it works for HTTPS too. There's also a way to add the header later, on the network, and it doesn't need this helper. But the network can't change what's inside an encrypted request.

HTTP/2, which gRPC uses, adds one more problem. Its headers are compressed, and both ends keep a shared table of the headers they've already sent. The probe can't just paste text in. It has to write a correctly encoded header at the right moment.

### Four locks between eBPF and the kernel

Think about what that helper does. It lets a program in the kernel change the memory of any running process. For tracing, that's one header. For an attacker, it's a way to change what a program does without touching its files.

These are the four protections we took to our security team. Each is a separate lock with its own key, and they're set in different places:

| Lock | What it controls | Set on | What we use |
|---|---|---|---|
| **Privileged mode** | Turns off most container isolation | The pod | Off |
| **Capabilities** | Which kernel powers a process has | The pod | A fixed list, including BPF, PERFMON and SYS_ADMIN |
| **SELinux label** | What that kind of process may touch, even as root | The pod | super_t, for the node agent only |
| **Kernel lockdown** | What nobody may do, not even root | The node | Off, on the Go nodes only |

A few things worth knowing about them:
- **They're independent.** We kept privileged mode off and opened only the other three. If any one of those three stays closed, Go tracing doesn't work properly.
- **Not privileged doesn't mean harmless.** SYS_ADMIN is a very broad capability, and this helper needs it. A fixed list is still better than everything.
- **The SELinux label is specific to Bottlerocket.** Its default container label can't call `bpf()` at all. This is why we had no Go traces in the beginning: the program never loaded. Charts often assume the label used on Red Hat systems, which isn't the right one here.
- **Lockdown can't be set from a pod.** It belongs to the kernel, so the only way to change it is on the node.

Bottlerocket turns lockdown on in its **integrity** mode. In that mode the kernel [refuses this helper](https://lkml.iu.edu/hypermail/linux/kernel/2108.1/06543.html). Probes that only read can still load. So the failure is quiet: spans arrive, but Go services don't join the traces they belong to. That was our second problem.

On EKS Auto Mode, node settings live in a **NodeClass**. AWS manages the default one and undoes any change you make to it, so we made our own:

```
apiVersion: eks.amazonaws.com/v1
kind: NodeClass
metadata:
  name: workload-unlocked
spec:
  advancedSecurity:
    kernelLockdown: None
```

A node pool uses that class and carries a taint. A Go service needs two settings to land there: a **toleration**, which allows it onto those nodes, and a **node selector**, which sends it there. With only the first, the scheduler could still place it on a normal node.

### How to check that it works

Each symptom points to a different lock:

| What you see | Look at |
|---|---|
| No Go spans at all | Capabilities or the SELinux label |
| Go spans, but each service starts its own trace | Kernel lockdown |
| One Go service is missing, the others are fine | Its Go version, its libraries, or which node it's on |

The best single test is one request that crosses a Java service, then a Go service, then another. If it's one trace from end to end, the three locks you need are open.

---

## Next in the series

Now every service sends metrics, logs and traces, and some of that data can't leave its country. In **[Part 6](/blog/grafana-visualization-layer/)** we explain how engineers still get one place to look.
