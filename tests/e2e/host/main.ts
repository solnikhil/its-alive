// The end-to-end host page: the real LockedFrame embed and the real Page
// frame host (packages/page/src/run/frame-host.ts) with the browser
// environment, driven by the Playwright specs through window.__itsAliveE2E
// (api.ts). It is built only into the end-to-end assets directory
// (scripts/build-e2e-assets.ts), never into the shipped Page, and it is
// served under the same _headers as the app: the app CSP on this page and
// the Frame_Policy on /frame.
//
// Nothing here loosens the sandbox: the iframe is the LockedFrame component
// itself, and creature code reaches the frame only through the host's
// `init` over the Port.

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ExecutionFault } from "@its-alive/shared";
import { parseBundle } from "@its-alive/shared";
import { FRAME_PORT_MESSAGE } from "@its-alive/shared/frame-protocol";
import type { FrameHost } from "../../../packages/page/src/run/frame-host.ts";
import { LockedFrame, browserFrameHostEnvironment, createFrameHost } from "../../../packages/page/src/run/frame-host.ts";
import { replayBundle } from "../../../packages/page/src/run/replay.ts";
import type { E2eApi } from "./api.ts";
import { E2E_API_KEY } from "./api.ts";

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("the end-to-end host page has no #root");
const root = createRoot(rootElement);

let iframe: HTMLIFrameElement | null = null;
let host: FrameHost | undefined;
let transfers = 0;
const actions: string[] = [];
const idleFaults: ExecutionFault[] = [];

function startHost(): FrameHost {
  if (host !== undefined) throw new Error("a host is already running");
  const env = browserFrameHostEnvironment(window, () => iframe);
  const created = createFrameHost({
    ...env,
    transferPort(frameWindow, message, port) {
      transfers++;
      env.transferPort(frameWindow, message, port);
    },
  });
  created.onAction((action) => actions.push(action));
  created.onIdleFault((fault) => idleFaults.push(fault));
  host = created;
  return created;
}

function mount(): Promise<void> {
  return new Promise<void>((resolve) => {
    const ref = (element: HTMLIFrameElement | null): void => {
      iframe = element;
      element?.addEventListener(
        "load",
        () => {
          resolve();
        },
        { once: true },
      );
    };
    root.render(createElement(LockedFrame, { title: "The lab's locked frame", frameRef: ref }));
  });
}

function requireHost(): FrameHost {
  if (host === undefined) throw new Error("no host; call open() or attachHost() first");
  return host;
}

const api: E2eApi = {
  async open(timeoutMs) {
    const started = startHost();
    void mount();
    let timer: number | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = window.setTimeout(() => {
        reject(new Error(`the Locked_Frame did not connect within ${String(timeoutMs)} ms`));
      }, timeoutMs);
    });
    try {
      await Promise.race([started.connected, timeout]);
    } finally {
      window.clearTimeout(timer);
    }
  },
  mountFrameOnly: mount,
  attachHost() {
    startHost();
  },
  transfers: () => transfers,
  isConnected: () => host?.isConnected() ?? false,
  run(creatureCode, request, samples) {
    const running = requireHost();
    running.init(creatureCode);
    return running.execute(request, samples);
  },
  execute: (request, samples) => requireHost().execute(request, samples),
  render(blocks, images, mood) {
    requireHost().render(blocks, images, mood);
  },
  actions: () => [...actions],
  idleFaults: () => [...idleFaults],
  fetchLog: () => requireHost().fetchLog.entries(),
  iframeAttributes() {
    const attributes: Record<string, string> = {};
    for (const attribute of iframe?.attributes ?? []) attributes[attribute.name] = attribute.value;
    return attributes;
  },
  forgePortToFrame(creatureCode, waitMs) {
    const frameWindow = iframe?.contentWindow;
    if (frameWindow === null || frameWindow === undefined) return Promise.reject(new Error("no frame window"));
    const channel = new MessageChannel();
    const replies: unknown[] = [];
    channel.port1.addEventListener("message", (event: MessageEvent) => {
      replies.push(event.data);
    });
    channel.port1.start();
    frameWindow.postMessage(FRAME_PORT_MESSAGE, "*", [channel.port2]);
    channel.port1.postMessage({ type: "init", creatureCode });
    channel.port1.postMessage({ type: "exec", execId: 0, mode: "setup" });
    return new Promise((resolve) => {
      window.setTimeout(() => {
        channel.port1.close();
        resolve({ replies });
      }, waitMs);
    });
  },
  postReadyFromPage() {
    window.postMessage("ready", "*");
  },
  replay: (bundleText) => replayBundle(requireHost(), parseBundle(bundleText)),
};

Object.defineProperty(window, E2E_API_KEY, { value: Object.freeze(api) });
