// Capstone final report. Follows Capstone-Final-Report-Template_BAETE_v1.docx.
// Build: typst compile report.typ
// Red text marks what the authors must still fill in or confirm.
#import "figures.typ" as fig
#let data = json("assets/results.json")

// ===== FILL THESE IN =====
#let todo(body) = text(fill: rgb("#d00000"), body)
#let title = "A Peer-to-Peer Platform for Distributed Discrete-Event Network Simulation"
#let students = (
	(name: todo[STUDENT NAME 1], id: todo[ID\# 1]),
	(name: todo[STUDENT NAME 2], id: todo[ID\# 2]),
	(name: todo[STUDENT NAME 3], id: todo[ID\# 3]),
	(name: todo[STUDENT NAME 4], id: todo[ID\# 4]),
)
#let advisor = todo[Dr. Riasat Khan]              // from the template, confirm
#let advisor-rank = todo[Assistant Professor]     // from the template, confirm
#let chair = todo[Dr. Rajesh Palit]               // from the template, confirm
#let chair-rank = todo[Professor]                 // from the template, confirm
#let term = todo[Term, Year]
#let fixed(v, d) = { let s = str(calc.round(v, digits: d)); if "." not in s { s += "." }; s + "0" * (d - (s.len() - s.position(".") - 1)) }
#let n1(v) = fixed(v, 1)
#let n2(v) = fixed(v, 2)
#let n3(v) = fixed(v, 3)
#let int0(v) = { let s = str(v); let out = ""; for (i, c) in s.clusters().enumerate() { if i > 0 and calc.rem(s.len() - i, 3) == 0 { out += "," }; out += c }; out }
// =========================

#set document(title: title)
#set page(paper: "a4", margin: 1in, numbering: "1")
#set text(font: "Times New Roman", size: 12pt, lang: "en")
#set par(justify: true, leading: 0.95em, spacing: 1.25em)
#set heading(numbering: (..n) => {
	let p = n.pos()
	if p.len() == 1 { "Chapter " + str(p.at(0)) } else { p.map(str).join(".") }
}, supplement: none)
#show heading.where(level: 1): it => {
	pagebreak(weak: true)
	set align(center)
	set par(justify: false, leading: 0.6em)
	block(below: 1.2em, if it.numbering == none {
		text(size: 18pt, weight: "regular", it.body)
	} else {
		text(size: 18pt, weight: "bold", counter(heading).display() + " " + it.body)
	})
}
#show heading.where(level: 2): it => {
	set par(justify: false, leading: 0.6em)
	block(above: 1.4em, below: 0.9em, sticky: true, text(size: 16pt, weight: "regular", counter(heading).display() + " " + it.body))
}
#show figure.caption: it => text(size: 9pt, it)
#show figure.where(kind: image): set figure(supplement: "Figure")
#show figure.where(kind: image): set figure.caption(separator: ". ")
#show figure.where(kind: table): set figure(numbering: "I", supplement: "TABLE")
#show figure.where(kind: table): set figure.caption(position: top, separator: ". ")
#show figure.where(kind: table): set block(breakable: false)
#show figure.where(kind: table): it => { show figure.caption: upper; it }
#show table: set text(size: 9.5pt)
#show table: set par(justify: false, leading: 0.5em)
#set table(stroke: 0.6pt + rgb("#5b9bd5"), inset: 5pt)
#show table.cell.where(y: 0): strong
#set figure(gap: 0.8em)
#show figure: set block(above: 1.4em, below: 1.4em)
#show raw: set text(font: "DejaVu Sans Mono", size: 0.85em)
#show ref: it => {
	let el = it.element
	if el != none and el.func() == figure and el.kind == table {
		link(el.location(), [Table #numbering("I", ..counter(figure.where(kind: table)).at(el.location()))])
	} else { it }
}
#let front(body) = heading(level: 1, numbering: none, body)

// ---------- Title page ----------
#align(center)[
	#set par(justify: false)
	#v(0.3in)
	#image("assets/nsu-logo.jpg", width: 0.87in)
	*Department of Electrical and Computer Engineering \ North South University*
	#v(0.25in)
	#text(size: 16pt)[*Senior Design Project*]
	#v(0.1in)
	#text(size: 18pt, weight: "bold", title)
	#v(0.5in)
	#text(size: 14pt, weight: "bold", grid(columns: (2.2in, 1.2in), row-gutter: 1.1em, align: left,
		..students.map(s => (s.name, s.id)).flatten()))
	#v(0.5in)
	*Faculty Advisor: \ #advisor \ #advisor-rank \ ECE Department*
	#v(0.3in)
	*#term*
]

// ---------- Approval ----------
#front[APPROVAL]
#students.map(s => [#s.name (#s.id)]).join(", ", last: " and ") from the Electrical and Computer Engineering Department of North South University have worked on the Senior Design Project titled "*#title*" under the supervision of #advisor in partial fulfillment of the requirement for the degree of Bachelor of Science in Engineering, and it has been accepted as satisfactory.

#let sign(role, name, rank) = align(center)[
	#set par(justify: false)
	*#role*
	#v(0.5in)
	#box(width: 2.4in, line(length: 100%, stroke: (dash: "dotted"))) \
	*#name \ #rank* \
	Department of Electrical and Computer Engineering \ North South University \ Dhaka, Bangladesh.
]
#v(0.2in)
#sign([Supervisor's Signature], advisor, advisor-rank)
#v(0.3in)
#sign([Chairman's Signature], chair, chair-rank)

// ---------- Declaration ----------
#front[DECLARATION]
This is to declare that this project is our original work. No part of this work has been submitted elsewhere partially or fully for the award of any other degree or diploma. All project related information will remain confidential and shall not be disclosed without the formal consent of the project supervisor. Relevant previous works presented in this report have been properly acknowledged and cited. The plagiarism policy, as stated by the supervisor, has been maintained.

#todo[\[Add any statement on the use of AI tools that the course or the supervisor requires, then delete this line.\]]

#v(0.2in)
Students' names & Signatures
#for (i, s) in students.enumerate() [
	#v(0.15in)
	*#(i + 1). #s.name*
	#v(0.3in)
	#line(length: 2in, stroke: (dash: "dashed"))
]

// ---------- Acknowledgements ----------
#front[ACKNOWLEDGEMENTS]
The authors would like to express their heartfelt gratitude towards their project and research supervisor, #advisor, #advisor-rank, Department of Electrical and Computer Engineering, North South University, Bangladesh, for the invaluable support, precise guidance and advice given during the experiments, the research and the preparation of this report.

Furthermore, the authors would like to thank the Department of Electrical and Computer Engineering, North South University, Bangladesh for facilitating the research. #todo[\[Name anyone else who helped, or delete this line.\]] The authors would also like to thank their loved ones for their countless sacrifices and continual support.

// ---------- Abstract ----------
#front[ABSTRACT]
#align(center, text(size: 14pt, weight: "bold", title))
#v(0.1in)
Network simulation helps engineers and students study a network before they build it. Reliable results need many repeated runs, and a large network can take too long on one computer. Existing fast simulators are aimed at data centers and expert users. This project presents a platform that shares simulation work among equal computers without a permanent central server, and it was deployed on three machines. Any node can accept a run, plan it and collect the results. The platform can run many independent copies of a model, or split one simulation across several nodes that advance together in safe time steps. It also models four kinds of cyber attack for teaching, without sending any real traffic. A browser interface lets the user draw a network, watch packets move and read reports.

The single queue model agreed with exact theory within four percent at every load tested. Every split run gave exactly the same results as the same simulation on one node. A batch that lost a node in the middle still finished with unchanged statistics. In the simulated attacks, late detection tripled the share of user requests lost to a traffic flood and more than quadrupled the spread of a worm. These results show that a small group of ordinary computers can support trustworthy simulation studies and safe security education.

// ---------- Lists ----------
#show outline.entry: set block(above: 0.85em)
#{
	show outline.entry: it => link(it.element.location(), it.indented(
		if it.element.numbering == none { none } else { it.prefix() }, it.inner(), gap: 0.5em))
	outline(title: [TABLE OF CONTENTS], depth: 2, indent: 1em)
}
#front[LIST OF FIGURES]
#outline(title: none, target: figure.where(kind: image))
#front[LIST OF TABLES]
#outline(title: none, target: figure.where(kind: table))

// ---------- Chapter 1 ----------
= Introduction

== Background and Motivation

Engineers use simulation to study a network before they build it, or when testing on the real network would be too costly or too risky. In a discrete-event simulation the state changes only at events such as a packet arriving, a transmission ending or a link failing. The simulator processes these events in time order. The method is exact with respect to its model, but it has two costs.

The first cost is statistical. One run of a random model is one sample. A mean with a useful confidence interval needs many independent runs with different seeds. A survey of more than 2,200 publications on telecommunication networks found that most of the published simulation results could not be relied on, and it proposed basic rules for credible studies @pawlikowski2002. The second cost is time. A single run of a large network must process every packet at every hop, and one processor core handles these events one after another.

Teaching laboratories usually own the computing power that would reduce both costs. It sits in ordinary desktop machines that are idle for much of the day. Volunteer computing has shown that consumer machines can do large scientific workloads if the software tolerates slow and unreliable members @anderson2020. This project applies the same idea to a small pool of machines that a class or a research group already controls.

A second motivation is security education. Cloudflare reported blocking 8.3 million distributed denial-of-service (DDoS) attacks in the third quarter of 2025 alone, with a peak of 29.7 Tbps @cloudflare2025. Students cannot practise against such attacks on a live network. A simulated campaign lets them change a defence and see the effect without sending any real traffic.

== Purpose and Goal of the Project

The goal is a platform that lets a user draw a network or choose a scenario in a browser, run it on a pool of equal machines, and read results that can be trusted. The project makes five contributions.

+ *A pool without a permanent coordinator.* Every node runs the same program. Any node can accept a run, share it out and collect the results.
+ *Replicated batches with checks.* Independent copies of a model run on all nodes, survive the loss of a worker, and are reported with 95% confidence intervals. The single-queue model is compared with its exact theory.
+ *One simulation split across machines.* A single network can be divided into parts that run on different nodes in lock-step. The merged result is compared with a one-node run and must be identical.
+ *Attack campaigns as event-driven models.* Four campaigns show how detection time, capacity and defence change the outcome. They exist only as numbers inside the simulator.
+ *A browser interface.* It covers drawing, live playback, reports, run history and the state of the pool.

The novelty lies in the combination. Fast parallel simulators exist, and so do general job schedulers. We found no tool that joins replication, exact splitting and a teaching interface on a pool that needs no head node, and that checks every split run against its own sequential baseline.

== Organization of the Report

Chapter 2 reviews related research and its limitations. Chapter 3 describes the design, the tools and the implementation. Chapter 4 presents the experiments and discusses the results. Chapter 5 covers the impact of the project on society and the environment. Chapter 6 gives the plan and the budget. Chapter 7 maps the project to complex engineering problems and activities. Chapter 8 concludes with the limitations and future work.

// ---------- Chapter 2 ----------
= Research Literature Review

== Existing Research and Limitations

*Network simulators.* The ns-3 simulator @riley2010 and OMNeT++ @varga2008 are the established open tools for packet-level studies. Both model protocols in detail and are written in C++. SimPy @simpy is a smaller Python library that describes a model as a set of processes. It runs on one core and has no network models of its own.

*Parallel discrete-event simulation.* Fujimoto @fujimoto1990 described the central problem. If parts of a model run on different processors, each part must still process its events in time order. Conservative methods let a part advance only when no earlier message can arrive. Chandy and Misra @chandy1979 gave the first such algorithm. Optimistic methods, introduced by Jefferson as virtual time @jefferson1985, let parts run ahead and roll back after a mistake. Nicol @nicol1993 analysed the cost of conservative synchronization. For all conservative methods the important quantity is the lookahead, which is the time a part can safely advance beyond its neighbours. In a network, link delay provides it.

*Recent fast simulators.* DONS @gao2023 redesigned a network simulator around data layout and automatic parallel execution. Its authors reported a 21-fold speedup over OMNeT++ on a laptop and 65-fold on a cluster. Unison @bai2024 added fine-grained partitioning and load-aware scheduling to ns-3. It reached a 40-fold speedup on 24 cores without changes to existing models. MimicNet @zhang2021 replaced the parts of a data center that are not observed with learned models. It ran more than one hundred times faster, with estimates within 5% of the true results. SimBricks @li2022 connected existing simulators of processors, devices and networks into one virtual testbed and scaled to 1,000 simulated hosts.

*Attack models.* Mirkovic and Reiher @mirkovic2004 classified denial-of-service attacks and defences. RFC 4987 @eddy2007 explained how half-open TCP connections exhaust a server and how to limit the damage. Zou _et al._ @zou2002 modelled the Code Red worm, including the effect of countermeasures on its spread. Yamin _et al._ @yamin2020 reviewed cyber ranges, which are environments built for security training and need dedicated infrastructure.

After studying these works, we made the following observations.

+ The fast simulators target data centers and expert users, not ordinary computers.
+ They focus on speed, and seldom offer the user a check against a sequential run.
+ Replication, splitting and the analysis of results are usually separate tools.
+ A typical compute cluster depends on one head node, which must be set up and kept running.
+ Cyber ranges give realistic practice but need infrastructure that many courses do not have.

This project therefore offers all of these functions on equal nodes, through a browser.

// ---------- Chapter 3 ----------
= Methodology

== System Design

@fig-arch shows the system. It has four layers. The browser interface sends requests to a gateway. The gateway checks each request, passes it to one node and stores the result. The chosen node becomes the coordinator of that run only. It plans the work and sends it to the other nodes. Each node starts Python simulators as subprocesses and limits how many run at once.

#figure(fig.architecture, caption: [Architecture of the platform. Node 2 is the coordinator in this example, and any node can take that role.]) <fig-arch>

The nodes read a fixed list of members when they start. There is no election and no shared state between runs. If a worker is lost during a batch, its copies go back into the queue and other nodes run them. If the coordinator is lost, the gateway marks the run and offers to submit it again. Because the seed fixes every random choice, the new run gives the same result as the lost one would have given.

=== Two ways to distribute work

*Replication.* A batch of $N$ copies is a queue of $N$ tasks, and copy $i$ uses seed $s + i$. Each node pulls tasks at its own speed, so a faster machine does more of them. The coordinator computes the mean, the standard deviation and the 95% confidence interval $macron(x) plus.minus 1.96 thin s \/ sqrt(N)$.

*Splitting.* One simulation is divided into $k$ parts. Every router, host and link direction belongs to exactly one part. Packets that cross between parts travel as records. If the smallest delay of a crossing link, including the transmission time, is $L$, then a packet sent at time $t$ cannot arrive before $t + L$. The value $L$ is the lookahead. All parts can therefore simulate a window of length $L$ on their own and exchange records afterwards.

@fig-round shows one round. Each part also reports the earliest time at which it could next send a record. The coordinator uses these times to cover many quiet windows in one round. If the smallest of these times is $E$, no unseen record can arrive before $E + L$, so every part may run to the last window boundary before that time.

#figure(fig.split-round, caption: [One round of a split run with two parts, followed by the start of the next round.]) <fig-round>

The planner decides where to cut. It groups each host with its router and grows regions of similar size. It also tries plans that cut only the slowest links, because these give the largest lookahead. When the nodes are on different machines, it receives the measured round-trip time and chooses the plan with the least estimated wall time.

=== Run states and stored data

@fig-life shows the states of a run. The gateway keeps one row per run in a SQLite table, described in @tab-db. The gateway continues to track unfinished runs after it restarts.

#figure(fig.lifecycle, caption: [States of a split run. A batch has the same end states.]) <fig-life>

#figure(table(columns: (1.1fr, 0.6fr, 2.6fr), align: left,
	[Column], [Type], [Content],
	[`run_id`], [text, key], [Encodes the coordinator and the batch identifier],
	[`batch_id`, `coordinator`], [text], [Which node owns the run and under what name],
	[`params`], [JSON], [Everything needed to repeat the run, including the scenario and the seed],
	[`state`, `status`], [text, JSON], [Current state and the last progress snapshot],
	[`report`], [JSON], [Final results, stored when the run ends],
	[`created_at`, `updated_at`], [text], [Times in UTC. Creation time and state are indexed.],
), caption: [The runs table in the gateway database]) <tab-db>

== Hardware and/or Software Components

The project is software only. It runs on ordinary computers with Docker. @tab-tools lists the main tools and the reasons for choosing them.

#figure(table(columns: (0.95fr, 1.5fr, 1.1fr, 1.9fr), align: left,
	table.header([Tool], [Functions], [Other similar Tools (if any)], [Why selected this tool]),
	[Go 1.27], [Node and gateway services, scheduling, HTTP], [Java, Rust, Node.js], [Simple concurrency, a strong standard HTTP library, one static program per service],
	[Python 3.11 with SimPy 4.1.1], [Queue, network and campaign models], [ns-3, OMNeT++, SimEvents], [Short models that students can read and change],
	[SQLite], [Run history], [PostgreSQL, MySQL], [No server to install, one file to back up],
	[React 19 with TypeScript 5.7], [Browser interface], [Vue, Angular, Svelte], [Typed components and a large set of libraries],
	[Vite 8, Tailwind CSS 4], [Build and styling], [Webpack, Bootstrap], [Fast builds and small output],
	[Docker Compose], [Packaging and local pools], [Podman, Kubernetes], [One command starts the pool, and no cluster manager is needed],
	[Tailscale], [Encrypted links between machines], [Plain WireGuard, OpenVPN], [Connects machines behind different routers without port forwarding],
	[pytest, Vitest, Go test], [Automated tests], [unittest, Jest], [The usual tool of each language],
	[TLA+ with TLC], [Model check of the partition life cycle], [Spin, Alloy], [Explores every order of steps in a small model],
), caption: [Software tools used in the project]) <tab-tools>

== Hardware and/or Software Implementation

*Simulators (Python).* Three command-line programs read JSON and write JSON. `simulate.py` models a single queue with Poisson arrivals and exponential service, known as M/M/1. `netsim.py` models hosts, routers and links. Routers are first-in first-out queues with a service rate and a finite buffer. Links have a bandwidth, a delay and a buffer. Routes follow the least latency and are computed again after every failure and repair. Traffic can be steady, scheduled or bursty.

`attacksim.py` models four campaigns: a volumetric DDoS, a SYN flood, a ransomware worm and data theft. Only the schedules of the attacker and the defenders are scripted. Availability, load and spread emerge from queues, tables and hosts as events occur. One event stands for a burst of traffic or one abstract host, and the program contains no attack code.

*Random numbers.* A split run can equal a sequential run only if each entity draws the same random numbers in both. Separate streams for separate purposes are a known technique in simulation @lecuyer2002. Each flow and each router has its own generator, seeded from a SHA-256 hash of the run seed and the name of the entity. The order in which the parts run therefore has no effect.

*Node service (Go).* A node offers an HTTP interface for batches, split runs, live streams, health and resource use. Each simulation takes one slot, with one slot per processor core by default. A full node answers "busy", and the coordinator places the task elsewhere without counting a failure. Real failures are retried up to three times with increasing pauses. For a split run each node keeps a long-lived worker process per part, and it closes workers that a lost coordinator has left behind. That clean-up logic was checked with a TLA+ model of 3,454 states. The check confirmed that a worker is never closed during a step, and it caught three faults that we planted in the model on purpose.

*Gateway (Go).* The gateway is a single program that contains the built web pages. It validates requests, submits them, polls the coordinator, stores reports and forwards live events.

*Interface (React).* The user can draw a topology or open a sample, add flows and failures, and preview how the network would be split. During a run the page shows packets, link loads and progress. @fig-lab shows the network editor.

#figure(image("assets/network-editor.png", width: 80%), caption: [Network editor with the three-site sample and the controls for a split run.]) <fig-lab>

*Deployment on three machines.* The platform was deployed on three separate machines. Each machine runs one node in a container, and all machines share the same list of three members. Tailscale joins them into one private network, encrypts the traffic between them and works across different routers, so no router port has to be opened. A user opens the interface through a gateway and can choose any of the three nodes as coordinator. Each owner can switch sharing off, and the node then refuses new work from the other machines. If a machine is off, the pool page shows it as unreachable and runs use the remaining nodes.

*Security.* Containers run without root rights, with a read-only file system and without extra Linux capabilities. Ports are open only on the local machine by default. Both services check the host name and refuse requests from other web sites. An optional shared token protects traffic between nodes.

// ---------- Chapter 4 ----------
= Investigation/Experiment, Result, Analysis and Discussion

Five questions guided the experiments. Does the simulator agree with theory? Does splitting change the results? What limits a split run? What happens when a node fails? What do the attack campaigns show?

All experiments used the final version of the code and fixed seeds. The seed and the scenario fully determine the statistics below, so they are the same on every pool with the same processor type. Running times are different, because they depend on the machines and on the links between them. They are treated separately in @tab-time.

== Agreement with queueing theory

An M/M/1 queue with arrival rate $lambda$ and service rate $mu$ has load $rho = lambda \/ mu$. In steady state its mean time in the system is $W = 1 \/ (mu - lambda)$ and its mean number in the system is $L = rho \/ (1 - rho)$. The two are linked by Little's law, $L = lambda W$ @little1961. We ran 100 copies at each of seven loads with $mu = 1$. Each copy covered 10,000 time units, and the first 1,000 were discarded as warm-up.

#figure(grid(columns: (1fr, 1fr),
	fig.xy-chart((
		(fig.c1, range(30, 96).map(i => (i / 100, 1 / (1 - i / 100))), "line"),
		(fig.c2, data.mm1.map(r => (r.rho, r.w)), "dots")),
		(0.2, 1), (0, 25), (0.2, 0.4, 0.6, 0.8, 1), (0, 5, 10, 15, 20, 25), [Load $rho$], [Mean time in system, $W$], w: 160, title: [(a) Time in system]),
	fig.xy-chart((
		(fig.c1, range(30, 96).map(i => (i / 100, i / 100 / (1 - i / 100))), "line"),
		(fig.c2, data.mm1.map(r => (r.rho, r.l)), "dots")),
		(0.2, 1), (0, 25), (0.2, 0.4, 0.6, 0.8, 1), (0, 5, 10, 15, 20, 25), [Load $rho$], [Mean number in system, $L$], w: 160, title: [(b) Number in system]),
) + fig.legend(((fig.c1, [Theory]), (fig.c2, [Simulation, mean of 100 copies]))),
caption: [Single-queue results against theory at seven loads. @tab-mm1 gives the values.]) <fig-mm1>

#figure(table(columns: (0.7fr, 1fr, 1fr, 1.6fr, 1fr), align: center,
	[Load $rho$], [$W$, theory], [$W$, simulated], [95% confidence interval], [Error (%)],
	..data.mm1.map(r => (str(r.rho), n3(r.w_theory), n3(r.w), [#n3(r.w_lo) to #n3(r.w_hi)], n2(r.w_err))).flatten(),
), caption: [Mean time in the system, simulated and exact]) <tab-mm1>

@fig-mm1 and @tab-mm1 show close agreement. The theoretical value lies inside the interval at every load. The error is 0.15% at $rho = 0.3$ and reaches 3.99% at $rho = 0.95$, and the interval widens too. This is expected. Near full load the queue changes slowly, so successive customers are strongly related and one copy contains less independent information. All seven means are slightly below theory. The seven loads share the same seeds, so this is not seven separate pieces of evidence. A small negative bias is also plausible, because each copy starts empty and customers still waiting at the end are not counted.

== Equality of split and one-node runs

Each sample network was run in parts on different nodes and then again on one node with the same seed. The coordinator compared every value in the two reports: flows, links, routers, totals and time series. @tab-split shows the outcome.

#figure(table(columns: (1.75fr, 0.7fr, 0.55fr, 0.9fr, 0.85fr, 0.9fr, 0.85fr), align: (left, ..(center,) * 6),
	table.header([Network], [Hosts and routers], [Parts], [Packets sent], [Windows], [Packets per window], [Identical]),
	..data.split.map(r => (r.name, str(r.nodes), str(r.parts), int0(r.packets), int0(r.windows), n1(r.packets / r.windows), [Yes])).flatten(),
), caption: [Split runs compared with one-node runs, seed 2026, 300 s of simulated time]) <tab-split>

All 11 split runs were identical to their one-node runs. In a separate test during development, 192 fixed and random attack campaigns were compared in split, streamed and one-worker form, and all of them matched as well. The equality holds although packets cross between parts and links fail during the runs. It depends on three choices: one random stream per entity, sorted delivery of records, and failure events that every part applies at the same simulated time.

@fig-split shows how the planner divided the three-site network. It found the three sites without help and cut only the six long-distance links between them. During this run 14,462 packets crossed from one part to another.

#figure(image("assets/split-map.png", width: 72%), caption: [Division of the three-site network into three parts, as shown in the report page. Dashed lines are the links that were cut.]) <fig-split>

== What limits a split run

In every round the coordinator must wait for the slowest part and for the network between the machines. If a run needs $R$ rounds, each round trip takes $r$, and the busiest part needs computing time $C$, then the wall time is at least about $C + R r$. The one-node time does not contain the second term. Splitting therefore helps only when a window holds much more computing than one round trip.

The packets per window in @tab-split indicate this ratio. The ring and campus networks have between one and three packets per window, because their links are fast and the lookahead is short. The three-site network has 40 and the backbone has 850. The backbone is the kind of model that justifies splitting. The small networks should stay on one node.

This effect was clear when the pool first ran on separate machines. An early split between two machines took 55 s, against 2.5 s on one node, because it waited for a round trip in tens of thousands of windows. Two changes followed. The planner now considers the measured round-trip time, and one round can cover several quiet windows. For a 30 s version of the three-site network in two parts and an emulated round trip of 20 ms, the number of rounds fell from 20,000 to 286, and the result remained identical.

@tab-time is reserved for the running times on the three-machine deployment.

#figure(table(columns: (1.8fr, 1fr, 1fr, 1fr, 1fr), align: (left, ..(center,) * 4),
	table.header([Network], [One machine (s)], [Three machines (s)], [Speedup], [Round trip (ms)]),
	..([Regional ISP], [Three-site WAN], [Multi-region backbone]).map(n => (n, ..(todo[measure],) * 4)).flatten(),
), caption: [Running time on the three-machine deployment]) <tab-time>

#todo[\[Run the three samples on the deployed machines, copy the values from the report page, and add one or two sentences of discussion.\]]

== Behaviour when a node fails

*During a batch.* One of three nodes was stopped while a batch of 120 copies was running. It had finished 13 copies and was working on four more. The coordinator returned those four to the queue, and the other two nodes ran them with the remaining copies. All 120 copies completed. The mean, deviation and interval of every metric were exactly equal to those of an undisturbed batch, because each copy depends only on its seed.

*During a split run.* The same fault during a split of the backbone network ended the run. The coordinator reported a failure, named the lost node and closed the remaining parts. This is the intended behaviour. A part holds state that no other node has, so continuing would give a wrong result. The user can repeat the run on the surviving nodes with the same seed.

== Attack campaigns

@tab-attack gives the default campaigns. Each lasts 300 s of simulated time and uses a defence level of 60%.

#figure(table(columns: (1.25fr, 1.15fr, 0.95fr, 0.95fr, 1.4fr, 1.1fr), align: (left, ..(center,) * 5),
	table.header([Campaign], [Size], [Peak load / capacity], [Requests served (%)], [Main effect], [Recovery]),
	[Volumetric DDoS], [48,000 bots], [2.24], [80.9], [161 s above capacity], [35.5 s],
	[SYN flood], [32,000 bots], [1.31], [99.7], [122.5 s above capacity], [19.0 s],
	[Ransomware worm], [12,000 hosts], [0.71], [67.9], [9,536 hosts infected at peak], [Not reached],
	[Data theft], [9,000 hosts], [0.74], [100], [11.8 GB taken], [Never failed],
), caption: [Results of the four default campaigns, seed 2026]) <tab-attack>

The campaigns differ in what they damage. The DDoS fills a queue, and one in five requests is lost. The SYN flood fills a connection table. Refused clients try again after one and two seconds, and almost all of them succeed in the end. The worm never exceeds the capacity of the network, but it takes hosts out of service, and the service does not recover before the campaign ends. Data theft is the quietest. Every request is served while the data leaves. A monitor that watches only load or availability would miss it.

We then varied the time at which the defenders react and ran 20 seeds at each point. @fig-detect shows the result.

#figure(grid(columns: (1fr, 1fr),
	fig.xy-chart(((fig.c1, data.sweep.ddos.map(p => (p.at(0), p.at(1))), "line"), (fig.c1, data.sweep.ddos.map(p => (p.at(0), p.at(1))), "dots")),
		(25, 75), (0, 30), (30, 40, 50, 60, 70), (0, 10, 20, 30), [Detection time (% of campaign)], [Requests lost (%)], w: 160, title: [(a) Volumetric DDoS]),
	fig.xy-chart(((fig.c1, data.sweep.worm.map(p => (p.at(0), p.at(1))), "line"), (fig.c1, data.sweep.worm.map(p => (p.at(0), p.at(1))), "dots")),
		(25, 75), (0, 100), (30, 40, 50, 60, 70), (0, 25, 50, 75, 100), [Detection time (% of campaign)], [Peak infected hosts (%)], w: 160, title: [(b) Ransomware worm]),
), caption: [Effect of detection time, mean of 20 seeds. The 95% confidence half-width is at most 0.16 points in (a) and 4.7 points in (b).]) <fig-detect>

For the DDoS, lost requests rise from 7.0% to 22.2% as detection moves from 30% to 70% of the campaign. The growth is almost linear up to 60%, since each extra second of flood costs about the same. It flattens at the end, when the attack is already fading. The worm behaves differently. Its peak rises from 21.7% to 93.3% of the hosts, with the steepest step between 50% and 60%. Every infected host searches for more hosts, so a delay has a compounding effect until few targets remain. Early detection is therefore worth more against a worm. These values describe the model and are not predictions for a real organization.

== Software tests

@tab-tests lists the automated tests on the final code. All of them passed.

#figure(table(columns: (1.6fr, 1fr, 2.6fr), align: (left, center, left),
	[Part], [Tests passed], [Coverage],
	[Simulators (pytest)], [199], [Theory, conservation of packets, equality of split and whole runs, rejected input],
	[Interface (Vitest)], [194], [Calculations, validation, playback and page behaviour],
	[Node (Go test)], [13 packages], [Scheduling, retries, coordination, limits and timeouts],
	[Gateway (Go test)], [6 packages], [Tracking, storage, validation and request checks],
), caption: [Automated tests on the final code]) <tab-tests>

A security audit in November 2026 combined manual review, live probes and automated scanners. It found no critical issue in the application code. The main findings were that a hostile web page could start runs and that nodes had no shared secret. Host checks, cross-site checks and an optional pool token were added in response.


// ---------- Chapter 5 ----------
= Impacts of the Project

== Impact of this project on societal, health, safety, legal and cultural issues

*Societal and educational.* The platform uses computers that a laboratory already owns and software that is free. A department without a cluster can still run replicated studies with confidence intervals. The browser interface also lowers the entry barrier for students who do not write C++.

*Health and safety.* Hospitals, banks and public services depend on networks. A planner can test how a design behaves when a link fails before anyone relies on it. The models are simplified, so they should support a decision and not replace a test on real equipment. The platform handles no personal or medical data.

*Legal.* Testing an attack on a network without permission is a crime in most countries. Here a campaign is only a set of numbers in a simulator. It sends no packets to any network and contains no exploit. Teachers can discuss attacks without legal risk to the students. The open-source components keep their own licences.

*Cultural.* The interface is in English only. A Bangla version would make it easier to use in colleges and is a reasonable next step.

*Misuse.* The security audit considered how the platform itself could be abused. The main risk is that an outsider starts work on the nodes. The default setup is reachable only from the same machine, and a pool across machines should use the shared token and an encrypted network.

== Impact of this project on environment and sustainability

Computation uses electricity, and its footprint depends on the running time, the hardware and the source of the power @lannelongue2021. The project affects this in three ways.

First, it uses existing machines, which avoids the manufacture of new servers. Second, splitting saves time but not energy. All packets must still be processed, and the coordination between the parts adds work. The platform therefore tells the user before a run whether a split is likely to be slower, and one node remains the better choice for small networks. Third, seeds make results repeatable, so a stored run does not need to be computed again to be checked by eye. We did not measure electrical power, so we make no numerical claim about emissions.

// ---------- Chapter 6 ----------
= Project Planning and Budget

@fig-gantt shows the schedule, taken from the dates of the commits in the project repository. The work went in short cycles. Each cycle added one capability and ended with tests. Security and usability work ran between the feature cycles.

#figure(fig.gantt((
	([Node pool and queue batches], fig.c1, ((0, 10),)),
	([First interface and network editor], fig.c1, ((10, 15),)),
	([Gateway and run history], fig.c1, ((31, 34),)),
	([Split runs: design and first version], fig.c2, ((32, 34),)),
	([Attack campaigns: first version], fig.c2, ((41, 42),)),
	([Security audit and hardening], fig.c3, ((42, 45), (54, 55), (62, 64))),
	([Deployment on several machines], fig.c3, ((57, 58), (70, 73))),
	([Interface redesign], fig.c1, ((44, 45), (66, 73))),
	([Split runs: large networks], fig.c2, ((67, 68),)),
	([Split runs: fewer round trips], fig.c2, ((74, 82),)),
	([Attack campaigns: event-driven model], fig.c2, ((91, 95),)),
	([Measurements and report], fig.c3, ((94, 95),)),
), (([Sep], 0, 8), ([Oct], 8, 39), ([Nov], 39, 69), ([Dec 2026], 69, 95)), 95),
caption: [Gantt chart of the project, 23 September to 26 December 2026. Blue is the platform, orange the simulation methods, and green assurance and delivery.]) <fig-gantt>

@tab-budget lists the cost. All software has a free licence or a free plan. The project needed no new hardware. #todo[\[Confirm or replace the figures marked in red. Each member's responsibilities can be added here as a RACI chart.\]]

#figure(table(columns: (2.2fr, 0.7fr, 1fr, 1fr, 1.8fr), align: (left, center, right, right, left),
	[Item], [Quantity], [Unit price (BDT)], [Total (BDT)], [Remark],
	[Go, Python, SimPy, React, SQLite and test tools], [1 set], [0], [0], [Free and open source],
	[Docker Engine and Compose], [1], [0], [0], [Free on Linux],
	[Tailscale], [1 network], [0], [0], [Free plan],
	[Development computers], todo[3], todo[existing], [0], [Owned by the members, no purchase],
	[Electricity and internet], todo[4 months], todo[amount], todo[amount], [Shared with normal use],
	[Printing and binding], todo[copies], todo[amount], todo[amount], [Final report],
	[*Total*], [], [], todo[*amount*], [],
), caption: [Project budget]) <tab-budget>

// ---------- Chapter 7 ----------
= Complex Engineering Problems and Activities

== Complex Engineering Problems (CEP)

@tab-cep relates the project to the attributes of complex engineering problems. #todo[\[Discuss both tables with the supervisor.\]]

#figure(table(columns: (0.4fr, 1.2fr, 4fr), align: (center + horizon, left + horizon, left),
	table.header(table.cell(colspan: 2, align: center)[Attributes], [Addressing the complex engineering problems (P) in the project]),
	[P1], [Depth of knowledge required (K3-K8)], [Queueing theory and probability (K3), distributed systems and computer networks (K4), system design (K5), Go, Python, TypeScript and Docker (K6), effects on society and the environment (K7), and research on parallel simulation (K8).],
	[P2], [Range of conflicting requirements], [Speed conflicts with exact results. A larger number of parts adds computing power but shortens the lookahead and adds waiting. Open access inside a pool conflicts with security.],
	[P3], [Depth of analysis required], [There is no single correct way to divide a network. Several plans were compared by estimated wall time, and results were checked against theory and a sequential run.],
	[P4], [Familiarity of issues], [Conservative synchronization, random streams per entity and model checking are not part of ordinary course work.],
	[P5], [Extent of applicable codes], [Standards exist for the parts, such as HTTP, JSON and the TCP guidance in RFC 4987. No standard covers a distributed teaching simulator.],
	[P6], [Extent of stakeholder involvement], [Students, teachers, researchers and laboratory administrators have different needs: ease of use, trust in results, and control over the machines.],
	[P7], [Interdependence], [The simulators, nodes, gateway and interface depend on shared formats. A change to a limit or a record must be made in several parts at once.],
), caption: [Complex engineering problem attributes]) <tab-cep>

== Complex Engineering Activities (CEA)

@tab-cea does the same for complex engineering activities.

#figure(table(columns: (0.4fr, 1.2fr, 4fr), align: (center + horizon, left + horizon, left),
	table.header(table.cell(colspan: 2, align: center)[Attributes], [Addressing the complex engineering activities (A) in the project]),
	[A1], [Range of resources], [People, several computers, three programming languages, container tools, an encrypted network, security scanners and a model checker.],
	[A2], [Level of interactions], [Members worked on separate branches and joined their work through pull requests. Decisions had to balance the interface, the services and the models.],
	[A3], [Innovation], [A pool of equal nodes that splits one simulation and proves on request that the result equals a one-node run.],
	[A4], [Consequences to society / Environment], [Gives access to credible simulation and safe security practice on existing machines. Relates to UN SDG 4 (quality education) and SDG 9 (industry, innovation and infrastructure).],
	[A5], [Familiarity], [Required learning beyond earlier courses in parallel simulation, statistics of simulation output, web security and formal verification.],
), caption: [Complex engineering activity attributes]) <tab-cea>

// ---------- Chapter 8 ----------
= Conclusions

== Summary

This project built a platform that runs network simulations on a pool of equal computers. It was deployed on three machines joined by an encrypted network. Any node can coordinate a run. The platform supports repeated copies for statistical confidence, exact splitting of one large simulation, four simulated attack campaigns, and a browser interface for the whole process.

The single-queue model matched theory within 4% at loads up to 0.95. All 11 split runs equalled their one-node runs. A batch survived the loss of a node with unchanged statistics. The analysis showed that a split is worthwhile only when each window holds much more work than one network round trip. The attack campaigns showed that late detection costs more against a worm than against a flood.

== Limitations

+ The list of nodes is fixed when the pool starts. A new machine requires a change to the list on every node.
+ A run is lost if its coordinator fails, and a split run is lost if any of its nodes fails. The user must start it again with the same seed.
+ The speed of a split run is bounded by the delay of the links between the parts. Networks with only fast links do not benefit.
+ Traffic models are simple. There is no TCP congestion control, so the network results describe offered traffic and not the reaction of real applications.
+ Attack campaigns are abstract. They show trends and are not calibrated against recorded incidents. Splitting them is slower than using one node.
+ Every node trusts the results of the others, and the browser interface cannot yet send the gateway's access token.

== Future Improvement

+ Let nodes exchange records directly, which would remove the trip through the coordinator in every round.
+ Save checkpoints so that a split run can continue after a failure.
+ Discover nodes automatically and support joining and leaving.
+ Add TCP behaviour and import of real topologies and traffic traces.
+ Test larger pools, with machines of different speed and longer delays between them.
+ Add login to the interface, a Bangla translation and a study with students to measure how well the platform teaches.

// ---------- References ----------
#show bibliography: set heading(numbering: none)
#{
	show heading.where(level: 1): it => { pagebreak(weak: true); align(center, block(below: 1.2em, text(size: 18pt, weight: "bold", it.body))) }
	bibliography("assets/references.bib", title: [References], style: "ieee")
}
