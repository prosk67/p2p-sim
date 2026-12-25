import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiClient } from "../../api/client";
import {
  applyAttackEvents, attackRun, buildAttackScenario, followClock, initialAttackLive, resumeAt,
  type AttackConfig, type AttackLive, type AttackMetrics, type AttackStreamEvent,
} from "../../lib/attack";
import { prefersReducedMotion } from "../../lib/motion";

/**
 * idle: nothing has run. connecting and live: a node is simulating and
 * streaming. paused: the stream is closed, so no node works on it. complete:
 * every sample is here, and playing replays them.
 */
export type CampaignStage = "idle" | "connecting" | "live" | "paused" | "complete" | "error";

/**
 * Holds the campaign on screen. Live, it shows what a node is simulating right
 * now: pausing stops the node, and playing or seeking ahead starts the same
 * seed again from that moment.
 */
export function useCampaign(api: ApiClient, idleConfig: AttackConfig) {
  const [live, setLive] = useState<AttackLive>(initialAttackLive);
  const [stage, setStage] = useState<CampaignStage>("idle");
  const [clock, setClock] = useState(0);
  const [replaying, setReplaying] = useState(false);
  const [speed, setSpeedState] = useState(4);
  const [config, setConfig] = useState<AttackConfig | null>(null);
  const [reducedMotion] = useState(prefersReducedMotion);

  const node = useRef("");
  const close = useRef<(() => void) | null>(null);
  const buffer = useRef<AttackStreamEvent[]>([]);
  // The frame loop reads and writes these between renders.
  const liveNow = useRef(live);
  const clockNow = useRef(0);

  const showLive = useCallback((next: AttackLive) => { liveNow.current = next; setLive(next); }, []);
  const showClock = useCallback((next: number) => { clockNow.current = next; setClock(next); }, []);
  const stopStream = useCallback(() => {
    close.current?.();
    close.current = null;
    buffer.current = [];
  }, []);
  useEffect(() => stopStream, [stopStream]);

  const stream = (campaign: AttackConfig, from: number, atSpeed: number) => {
    stopStream();
    const start = Math.max(0, Math.min(from, campaign.duration - liveNow.current.step));
    showLive(resumeAt(liveNow.current, start));
    setStage("connecting");
    close.current = api.openAttackStream(node.current, buildAttackScenario(campaign), atSpeed, campaign.seed, start,
      (event) => { buffer.current.push(event); });
  };

  /** Has a node simulate the campaign live, from the beginning. */
  const start = (onNode: string, campaign: AttackConfig) => {
    node.current = onNode;
    setConfig(campaign);
    showLive(initialAttackLive);
    showClock(0);
    setReplaying(false);
    stream(campaign, 0, speed);
  };

  /** Shows a campaign the nodes have already simulated. */
  const show = useCallback((campaign: AttackConfig, metrics: AttackMetrics) => {
    stopStream();
    setConfig(campaign);
    showLive({ samples: metrics.samples, step: metrics.step, frontier: metrics.duration, summary: metrics.summary, error: null });
    showClock(0);
    setStage("complete");
    setReplaying(true);
  }, [showClock, showLive, stopStream]);

  const reset = useCallback(() => {
    stopStream();
    setConfig(null);
    showLive(initialAttackLive);
    showClock(0);
    setReplaying(false);
    setStage("idle");
  }, [showClock, showLive, stopStream]);

  const running = stage === "connecting" || stage === "live";
  const duration = config?.duration ?? idleConfig.duration;

  const togglePlay = () => {
    if (!config) return;
    if (running) {
      stopStream();
      setStage("paused");
    } else if (stage === "complete") {
      if (!replaying && clock >= duration) showClock(0);
      setReplaying(!replaying);
    } else {
      stream(config, clock, speed);
    }
  };

  const seek = (to: number) => {
    if (!config) return;
    const time = Math.max(0, Math.min(duration, to));
    const reached = live.samples.length ? live.samples[live.samples.length - 1].t : 0;
    showClock(time);
    if (stage === "complete") {
      setReplaying(false);
    } else if (time <= reached) {
      stopStream();
      setStage("paused");
    } else {
      stream(config, time, speed); // not simulated yet: the node runs ahead to it
    }
  };

  const restart = () => {
    if (!config) return;
    showClock(0);
    if (stage === "complete") setReplaying(true);
    else stream(config, 0, speed);
  };

  const setSpeed = (next: number) => {
    setSpeedState(next);
    if (config && running) stream(config, clock, next);
  };

  // One pass per frame: take in what the node sent, then move the shown time.
  const moving = running || (stage === "complete" && replaying);
  useEffect(() => {
    if (!moving) return;
    let frame = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - previous) / 1000;
      previous = now;
      const events = buffer.current.splice(0);
      const next = applyAttackEvents(liveNow.current, events);
      if (next !== liveNow.current) showLive(next);
      if (stage === "complete") {
        const time = Math.min(duration, clockNow.current + elapsed * speed);
        showClock(time);
        if (time >= duration) setReplaying(false);
      } else {
        showClock(reducedMotion ? next.frontier : followClock(clockNow.current, next.frontier, next.step, elapsed * speed));
        if (next.error) {
          stopStream();
          setStage("error");
        } else if (next.summary) {
          stopStream();
          setStage("complete");
          setReplaying(true); // let the shown time glide to the end
        } else if (stage === "connecting" && events.some((event) => event.type === "sample")) {
          setStage("live");
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [moving, stage, speed, duration, reducedMotion, showClock, showLive, stopStream]);

  const drawn = config ?? idleConfig;
  const run = useMemo(() => attackRun(drawn, live.samples, live.step, live.summary), [drawn, live]);

  return {
    // A frame already under way when the campaign is cleared may still move the clock.
    run, stage, clock: stage === "idle" ? 0 : clock, speed, running, replaying, error: live.error,
    start, show, reset, togglePlay, seek, restart, setSpeed,
  };
}
