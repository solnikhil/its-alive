// The run screen and the frame's one "ready" (kiro-log, 5 Dec 2026): the
// frame host must be listening before the Locked_Frame can announce itself,
// however early the frame loads, and a host that never connects must end a
// Start press with the CABINET FAULT message, not silence.
//
// The frame is the real frame runtime and Harness, joined to the real frame
// host the screen creates through its environment (testing/in-process-frame.ts);
// it loads, posting "ready" at once, only when the test says. happy-dom's
// own iframe page loading is off, and nothing here reaches the network.

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunResponse } from "@its-alive/shared";
import type { UnloadedInProcessFrame } from "../testing/in-process-frame.ts";
import { prepareInProcessFrame } from "../testing/in-process-frame.ts";
import { LabServer } from "../testing/lab-server.ts";
import { SAMPLE_A, SECOND_A } from "../testing/run-facts.ts";
import type { DecodedImage, MediaDependencies } from "./frame-host-media.ts";
import type { RunScreenEnvironment } from "./run-screen.tsx";
import { FRAME_CONNECT_WAIT_MS, FRAME_NEVER_ANSWERED, RunScreen } from "./run-screen.tsx";

interface HappyDomSettings {
  disableIframePageLoading: boolean;
  handleDisabledFileLoadingAsSuccess: boolean;
  navigation: { disableChildFrameNavigation: boolean };
}
const happySettings = (): HappyDomSettings => (window as unknown as { happyDOM: { settings: HappyDomSettings } }).happyDOM.settings;
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };

// Card B is dead, so the Run is buried at fetch with no model call.
const BURIED_AT_FETCH: RunResponse = {
  runId: "run_frame_ready_1",
  inputs: [
    { record: { entryId: "usgs-earthquakes", source: "live", sample: SAMPLE_A, fetchedAt: "2026-12-01T09:30:00.000Z" }, secondSample: SECOND_A, creditLine: { text: "Earthquake data: U.S. Geological Survey (public domain)." } },
    { record: { entryId: "poetrydb", source: "failed", attemptedAt: "2026-12-01T09:30:00.000Z", errorText: "certificate has expired" }, secondSample: null, creditLine: { text: "Poems: PoetryDB." } },
  ],
};

const NO_MEDIA: MediaDependencies<DecodedImage> = {
  fetch: () => Promise.reject(new Error("this creature shows no image")),
  decode: () => Promise.reject(new Error("no image")),
  createCanvas: () => {
    throw new Error("no image");
  },
};

const frames: UnloadedInProcessFrame[] = [];
const roots: Root[] = [];
let saved: { iframes: boolean; quiet: boolean; frames: boolean; act: boolean | undefined };

beforeEach(() => {
  const settings = happySettings();
  saved = { iframes: settings.disableIframePageLoading, quiet: settings.handleDisabledFileLoadingAsSuccess, frames: settings.navigation.disableChildFrameNavigation, act: actEnvironment.IS_REACT_ACT_ENVIRONMENT };
  settings.disableIframePageLoading = true;
  settings.handleDisabledFileLoadingAsSuccess = true;
  settings.navigation.disableChildFrameNavigation = true;
});

afterEach(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = saved.act;
  for (const root of roots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
  for (const frame of frames.splice(0)) frame.close();
  document.body.replaceChildren();
  localStorage.clear();
  const settings = happySettings();
  settings.disableIframePageLoading = saved.iframes;
  settings.handleDisabledFileLoadingAsSuccess = saved.quiet;
  settings.navigation.disableChildFrameNavigation = saved.frames;
});

function environmentFor(frame: UnloadedInProcessFrame, server: LabServer, hosts: { created: number }): RunScreenEnvironment {
  return {
    createHost: (iframe) => {
      hosts.created += 1;
      return frame.createHost(iframe);
    },
    fetch: server.fetch,
    media: NO_MEDIA,
    clock: { now: () => frame.clock.now, setTimer: frame.clock.setTimer, clearTimer: frame.clock.clearTimer },
    scores: localStorage,
    sound: { host: null, storage: localStorage },
  };
}

/** Real-time polling with no act: lets React's scheduler run its own tasks, as in a browser. */
async function until(predicate: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function pick(user: ReturnType<typeof userEvent.setup>, id: string): Promise<void> {
  for (let i = 0; i < 20 && screen.getByTestId("deck-card").getAttribute("data-entry-id") !== id; i++) await user.click(screen.getByRole("button", { name: "Skip" }));
  await user.click(screen.getByRole("button", { name: "Pick" }));
}

async function startPair(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByTestId("press-start"));
  await pick(user, "usgs-earthquakes");
  await pick(user, "poetrydb");
  await user.click(screen.getByRole("button", { name: "Start experiment" }));
}

describe("the frame's ready", () => {
  it("connects and starts the Run when the frame announces itself right after the iframe is put in the document, before the screen's passive effects run", async () => {
    const frame = prepareInProcessFrame();
    frames.push(frame);
    const server = new LabServer({ run: BURIED_AT_FETCH, generate: [] });
    const hosts = { created: 0 };
    const container = document.createElement("div");
    document.body.append(container);
    // The frame loads in the first microtask after its iframe enters the
    // document: after React's commit, before any later task. A browser can
    // deliver the frame's "ready" no earlier than that.
    let loaded = false;
    new MutationObserver(() => {
      if (loaded || container.querySelector("iframe") === null) return;
      loaded = true;
      frame.load();
    }).observe(container, { childList: true, subtree: true });

    // Rendered outside act, so React schedules its effects as it does in a browser.
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    const root = createRoot(container);
    roots.push(root);
    root.render(<RunScreen environment={environmentFor(frame, server, hosts)} />);
    await until(() => loaded && hosts.created > 0 && screen.queryByTestId("press-start") !== null, "the frame to load and the screen to create its host");
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    const user = userEvent.setup();
    await startPair(user);
    await waitFor(() => {
      expect(screen.getByTestId("run-status").getAttribute("data-status")).toBe("buried");
    });
    expect(server.bodies("/api/run")).toHaveLength(1);
    expect(screen.queryByTestId("frame-unavailable")).toBeNull();
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
  });
});

describe("a frame that never answers", () => {
  it("shows the CABINET FAULT after FRAME_CONNECT_WAIT_MS, sends no Run, and releases Start", async () => {
    const frame = prepareInProcessFrame();
    frames.push(frame);
    const server = new LabServer({ run: BURIED_AT_FETCH, generate: [] });
    const user = userEvent.setup();
    render(<RunScreen environment={environmentFor(frame, server, { created: 0 })} />);
    await startPair(user);
    expect(screen.queryByTestId("frame-unavailable")).toBeNull();
    act(() => {
      frame.clock.advance(FRAME_CONNECT_WAIT_MS - 1);
    });
    expect(screen.queryByTestId("frame-unavailable")).toBeNull();
    act(() => {
      frame.clock.advance(1);
    });
    expect(screen.getByTestId("frame-unavailable").textContent).toBe(FRAME_NEVER_ANSWERED);
    expect(screen.getByTestId("run-status").getAttribute("data-status")).toBe("idle");
    expect(server.bodies("/api/run")).toEqual([]);

    // Start is no longer latched: once the frame does answer, the next press starts the Run.
    act(() => {
      frame.load();
    });
    await user.click(screen.getByRole("button", { name: "Start experiment" }));
    await waitFor(() => {
      expect(screen.getByTestId("run-status").getAttribute("data-status")).toBe("buried");
    });
    expect(server.bodies("/api/run")).toHaveLength(1);
    expect(screen.queryByTestId("frame-unavailable")).toBeNull();
  });
});
