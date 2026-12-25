import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ATTACK_SCENARIOS, attackRun, idleSample, normalizeConfig } from "../../lib/attack";
import { AttackCharts } from "./AttackCharts";

it("says what the percent axis means for stolen data", () => {
  const config = normalizeConfig({ kind: "exfil" });
  const samples = [idleSample(config), { ...idleSample(config), t: 0.5, impact: 15, impactPct: 20 }];
  const charts = renderToStaticMarkup(<AttackCharts run={attackRun(config, samples, 0.5, null)} clock={0.5} onSeek={() => {}} />);
  expect(charts).toContain("Data exfiltrated (100% = 75 GB) · availability");
  expect(charts).toContain("Impact (100% = 75 GB)");
});

it("names the capacity of an exfiltration after the link it is", () => {
  expect(ATTACK_SCENARIOS.exfil.capacityLabel).toBe("Egress bandwidth");
});
