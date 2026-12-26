// Diagrams and charts for report.typ, drawn in Typst from assets/results.json.
#let ink = rgb("#191919")
#let soft = rgb("#666666")
#let grid-c = rgb("#dddddd")
#let c1 = rgb("#257de0")
#let c2 = rgb("#f47230")
#let c3 = rgb("#00b894")
#let small(body) = text(size: 8pt, fill: ink, body)

// ---- canvas helpers (all lengths in pt) ----
#let canvas(w, h, items) = align(center, box(width: w * 1pt, height: h * 1pt, {
	set par(justify: false, leading: 0.45em, first-line-indent: 0pt)
	items
}))
#let at(x, y, body) = place(top + left, dx: x * 1pt, dy: y * 1pt, body)
#let bx(x, y, w, h, body, fill: white, stroke: 0.8pt + ink, radius: 3pt, al: center + horizon) = at(x, y, rect(
	width: w * 1pt, height: h * 1pt, fill: fill, stroke: stroke, radius: radius, inset: 4pt, align(al, small(body)),
))
#let label(x, y, w, body, al: center, size: 7.5pt, fill: soft) = at(x, y, box(width: w * 1pt, align(al, text(size: size, fill: fill, body))))
#let seg(x1, y1, x2, y2, stroke: 0.8pt + ink) = place(top + left, line(start: (x1 * 1pt, y1 * 1pt), end: (x2 * 1pt, y2 * 1pt), stroke: stroke))
#let head(x, y, ang, color: ink) = {
	let p(d, a) = ((x + d * calc.cos(a)) * 1pt, (y + d * calc.sin(a)) * 1pt)
	place(top + left, polygon(fill: color, (x * 1pt, y * 1pt), p(6, ang + 155deg), p(6, ang - 155deg)))
}
#let arrow(x1, y1, x2, y2, both: false, color: ink, dash: none) = {
	let ang = calc.atan2(x2 - x1, y2 - y1)
	seg(x1, y1, x2, y2, stroke: (paint: color, thickness: 0.8pt, dash: dash))
	head(x2, y2, ang, color: color)
	if both { head(x1, y1, ang + 180deg, color: color) }
}

// ---- Figure: architecture ----
#let architecture = canvas(440, 262, {
	bx(120, 0, 200, 34, [*Browser GUI* (React, TypeScript) \ build a scenario, watch it live, read the report], fill: rgb("#eaf2fc"))
	arrow(220, 34, 220, 62, both: true)
	label(228, 42, 130, [HTTP and JSON, live events (SSE)], al: left)
	bx(120, 62, 200, 34, [*Gateway* (Go) \ validates, submits, tracks and stores runs], fill: rgb("#eaf2fc"))
	arrow(320, 79, 362, 79, both: true)
	bx(362, 62, 78, 34, [*SQLite* \ run history])
	at(0, 122, rect(width: 440pt, height: 140pt, stroke: (paint: soft, thickness: 0.8pt, dash: "dashed"), radius: 4pt))
	label(8, 126, 200, [Peer pool: every node runs the same program], al: left)
	arrow(220, 96, 220, 142)
	label(228, 104, 190, [run request to the node chosen as coordinator], al: left)
	for (i, x) in (12, 160, 308).enumerate() {
		bx(x, 142, 120, 42, [*Node #(i + 1)* (Go) \ coordinator or worker, \ limited simulation slots], fill: if i == 1 { rgb("#fdeee6") } else { white })
		bx(x + 8, 212, 104, 40, [SimPy subprocesses \ queue, network, campaign], fill: rgb("#e6f8f4"))
		arrow(x + 60, 184, x + 60, 212, both: true)
	}
	label(76, 192, 90, [JSON over stdio], al: left)
	arrow(132, 163, 160, 163, both: true)
	arrow(280, 163, 308, 163, both: true)
})

// ---- Figure: one round of a split run ----
#let split-round = canvas(440, 218, {
	for (x, n) in ((60, [Coordinator]), (220, [Partition 0]), (380, [Partition 1])) {
		bx(x - 48, 0, 96, 20, strong(n), fill: rgb("#eaf2fc"))
		seg(x, 20, x, 216, stroke: (paint: soft, thickness: 0.6pt, dash: "dashed"))
	}
	arrow(60, 40, 220, 40)
	label(62, 29, 156, [step(until $T_1$, inbound records)])
	arrow(60, 58, 380, 58)
	label(224, 47, 152, [step(until $T_1$, inbound records)])
	bx(184, 64, 72, 28, [simulate up to $T_1$], fill: rgb("#e6f8f4"))
	bx(344, 64, 72, 46, [simulate up to $T_1$], fill: rgb("#e6f8f4"))
	arrow(220, 104, 60, 104)
	label(62, 93, 156, [outbound records, earliest output])
	arrow(380, 124, 60, 124)
	label(224, 113, 152, [outbound records, earliest output])
	bx(6, 134, 190, 40, [route records by owner, sort them, \ find the furthest safe time $T_2$ from the \ earliest outputs and the lookahead], fill: rgb("#fdeee6"))
	arrow(60, 190, 220, 190)
	label(62, 179, 156, [step(until $T_2$, records)])
	arrow(60, 208, 380, 208)
	label(224, 197, 152, [step(until $T_2$, records)])
})

// ---- Figure: run life cycle ----
#let lifecycle = canvas(440, 96, {
	bx(0, 30, 62, 26, [submitted])
	bx(92, 30, 56, 26, [planning])
	bx(178, 30, 56, 26, [running])
	bx(264, 30, 72, 26, [one-node \ baseline])
	bx(372, 30, 68, 26, [*complete*], fill: rgb("#e6f8f4"))
	arrow(62, 43, 92, 43)
	arrow(148, 43, 178, 43)
	arrow(234, 43, 264, 43)
	arrow(336, 43, 372, 43)
	seg(206, 30, 206, 14)
	seg(206, 14, 406, 14)
	arrow(406, 14, 406, 30)
	label(226, 3, 160, [baseline not requested])
	bx(120, 74, 62, 22, [*failed*], fill: rgb("#fdeee6"))
	arrow(190, 56, 166, 74)
	label(0, 80, 116, [a partition or its node is lost], al: right)
	bx(230, 74, 100, 22, [*coordinator lost*], fill: rgb("#fdeee6"))
	arrow(222, 56, 250, 74)
	label(334, 80, 106, [about 5 s without a reply], al: left)
})

// ---- charts ----
#let legend(items) = align(center, small(items.map(((c, n)) => [#box(width: 8pt, height: 8pt, fill: c, radius: 1.5pt, baseline: 1pt) #n]).join(h(14pt))))

// axes: returns plot content; x and y map data to pt inside a w by h plot area
#let axes(w, h, ox, oy, yticks, ymax, ylab, xlab, fmt: v => str(v)) = {
	for t in yticks {
		let y = oy + h - t / ymax * h
		seg(ox, y, ox + w, y, stroke: 0.5pt + if t == 0 { soft } else { grid-c })
		label(ox - 34, y - 4, 30, fmt(t), al: right)
	}
	at(ox - 48 - h / 2, oy + h / 2 - 5, rotate(-90deg, box(width: h * 1pt, align(center, text(size: 8pt, fill: ink, ylab)))))
	label(ox, oy + h + 16, w, xlab, size: 8pt, fill: ink)
}

// groups: (name, (v1, v2, ..)); one column per series
#let columns-chart(groups, colors, ymax, yticks, ylab, xlab, w: 160, h: 120, fmt: v => str(v), ref: none, bar: 20) = canvas(w + 56, h + 34, {
	let ox = 50
	axes(w, h, ox, 6, yticks, ymax, ylab, xlab)
	let band = w / groups.len()
	for (i, g) in groups.enumerate() {
		let n = g.at(1).len()
		let x0 = ox + band * i + (band - n * bar - (n - 1) * 3) / 2
		for (j, v) in g.at(1).enumerate() {
			let bh = v / ymax * h
			at(x0 + j * (bar + 3), 6 + h - bh, rect(width: bar * 1pt, height: bh * 1pt, fill: colors.at(j), radius: (top: 2pt)))
			label(x0 + j * (bar + 3) - 10, 6 + h - bh - 10, bar + 20, fmt(v), fill: ink)
		}
		label(ox + band * i, h + 10, band, g.at(0), fill: ink)
	}
	if ref != none {
		let y = 6 + h - ref.at(0) / ymax * h
		seg(ox, y, ox + w, y, stroke: (paint: soft, thickness: 1.2pt, dash: "dashed"))
		label(ox + 2, y - 11, w - 4, ref.at(1), al: ref.at(2, default: left))
	}
})

// series: (color, points, mode) where mode is "line", "dash" or "dots"
#let xy-chart(series, xr, yr, xticks, yticks, xlab, ylab, w: 170, h: 120, title: none, yfmt: v => str(v)) = canvas(w + 56, h + 34 + if title == none { 0 } else { 12 }, {
	let ox = 50
	let oy = if title == none { 6 } else { 18 }
	if title != none { label(ox, 2, w, strong(title), size: 8pt, fill: ink) }
	let X(v) = ox + (v - xr.at(0)) / (xr.at(1) - xr.at(0)) * w
	let Y(v) = oy + h - (v - yr.at(0)) / (yr.at(1) - yr.at(0)) * h
	for t in yticks {
		seg(ox, Y(t), ox + w, Y(t), stroke: 0.5pt + if t == yr.at(0) { soft } else { grid-c })
		label(ox - 34, Y(t) - 4, 30, yfmt(t), al: right)
	}
	for t in xticks { label(X(t) - 15, oy + h + 4, 30, str(t)) }
	at(ox - 48 - h / 2, oy + h / 2 - 5, rotate(-90deg, box(width: h * 1pt, align(center, text(size: 8pt, fill: ink, ylab)))))
	label(ox, oy + h + 16, w, xlab, size: 8pt, fill: ink)
	for (color, pts, mode) in series {
		if mode == "dots" {
			for p in pts {
				at(X(p.at(0)) - 3.5, Y(p.at(1)) - 3.5, circle(radius: 3.5pt, fill: color, stroke: 1pt + white))
			}
		} else {
			place(top + left, curve(
				stroke: (paint: color, thickness: 1.5pt, dash: if mode == "dash" { "dashed" } else { none }, join: "round"),
				curve.move((X(pts.at(0).at(0)) * 1pt, Y(pts.at(0).at(1)) * 1pt)),
				..pts.slice(1).map(p => curve.line((X(p.at(0)) * 1pt, Y(p.at(1)) * 1pt))),
			))
		}
	}
})

// ---- Gantt: rows of (task, colour, ((start, end), ..)) in days from the first day ----
#let gantt(rows, months, total) = {
	let lw = 150
	let w = 290
	let rh = 15
	canvas(lw + w, 16 + rows.len() * rh, {
		for (name, a, b) in months {
			label(lw + a / total * w, 2, (b - a) / total * w, name, fill: ink)
			seg(lw + a / total * w, 0, lw + a / total * w, 16 + rows.len() * rh, stroke: 0.5pt + grid-c)
		}
		for (i, r) in rows.enumerate() {
			let y = 16 + i * rh
			seg(0, y, lw + w, y, stroke: 0.4pt + grid-c)
			label(0, y + 3.5, lw - 4, r.at(0), al: left, fill: ink)
			for (a, b) in r.at(2) {
				at(lw + a / total * w, y + 3, rect(width: calc.max(3, (b - a) / total * w) * 1pt, height: (rh - 6) * 1pt, fill: r.at(1), radius: 1.5pt))
			}
		}
	})
}
