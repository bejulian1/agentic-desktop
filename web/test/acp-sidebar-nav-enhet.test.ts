import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";
import type { Thread } from "../../shared/protocol.ts";

type SidebarExports = {
  acpSidebarMode: (inbox: boolean, grouping: "project" | "list") => string;
  partitionInboxAttention: (threads: readonly Thread[], unread: ReadonlySet<string>) => { attention: Thread[]; recent: Thread[] };
  AcpSidebarNav: (props: { inbox: boolean; attentionCount: number; afterPick: () => void }) => ReturnType<Parameters<typeof renderToString>[0]>;
};

// Render the real sidebar without booting the browser state or fetching usage data.
const mocks = new Map([
  ["../state/app", `
    export const app = { settings: { enabledExternalDrivers: ["ready"] } };
    export const projectGroup = () => "project";
    export const report = () => {};
    export const saveSettings = async () => {};
    export const setProjectGroup = () => {};
  `],
  ["../state/workspace-kind", `
    export const drivers = () => [
      { id: "ready", kind: "acp", availability: { installed: true, authState: "ready" } },
      { id: "login", kind: "pi", availability: { installed: true, authState: "needs-auth" } },
      { id: "unknown", kind: "acp", availability: null },
      { id: "direct", kind: "direct" },
    ];
  `],
  ["../state/thread-actions", "export const setSnoozed = () => {}; export const toggleArchived = () => {};"],
  ["./AcpUsageView", "export const AcpSidebarUsagePill = () => null;"],
  ["../styles/acp-taste.css", "export {};"],
]);
const mockModules = new Map(Array.from(mocks, ([id, source]) => [`\0sidebar-test:${id}.js`, source]));

const { module: { AcpSidebarNav, acpSidebarMode, partitionInboxAttention } } = await runnerImport<SidebarExports>(
  fileURLToPath(new URL("../src/ui/AcpSidebarNav.tsx", import.meta.url)),
  {
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    plugins: [solid({ ssr: true }), {
      name: "sidebar-test-state",
      enforce: "pre",
      resolveId(id) { return mocks.has(id) ? `\0sidebar-test:${id}.js` : undefined; },
      load(id) { return mockModules.get(id); },
    }],
  },
);

function thread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id, projectId: null, mode: "code", title: id, modelId: null, archived: false,
    createdAt: 0, updatedAt: 0, running: false, parentThreadId: null, origin: "user",
    permissionCap: null, pendingApprovals: 0, goal: null, goalSetAt: null, goalResumedAt: null,
    goalPausedAt: null, goalElapsedMs: 0, chapters: [], planMode: false, plan: null,
    reasoning: null, personality: null, lastStatus: null, ...overrides,
  };
}

test("innboks overstyrer prosjektgruppering, ellers bestemmer grupperingen visningen", () => {
  assert.equal(acpSidebarMode(true, "list"), "inbox");
  assert.equal(acpSidebarMode(true, "project"), "inbox");
  assert.equal(acpSidebarMode(false, "list"), "threads");
  assert.equal(acpSidebarMode(false, "project"), "projects");
});

test("godkjenninger, spørsmål, feil og ulest legges i oppmerksomhetsgruppen i samme rekkefølge", () => {
  const recent = thread("ordinary", { lastStatus: "done" });
  const approval = thread("approval", { running: true, pendingApprovals: 1 });
  const question = thread("question", { pendingQuestions: 2 });
  const running = thread("running", { running: true });
  const error = thread("error", { lastStatus: "error" });
  const unread = thread("unread", { lastStatus: "done", pendingQuestions: 0 });
  assert.deepEqual(partitionInboxAttention([recent, approval, question, running, error, unread], new Set([unread.id, approval.id])), {
    attention: [approval, question, error, unread], recent: [recent, running],
  });
  assert.deepEqual(partitionInboxAttention([], new Set()), { attention: [], recent: [] });
});

test("oppsett viser antall klare eksterne agenter og innboksen viser antall som trenger deg", () => {
  const html = renderToString(() => AcpSidebarNav({ inbox: true, attentionCount: 2, afterPick() {} })).replace(/<!--.*?-->/g, "");
  assert.match(html, /data-acp-view="inbox" aria-pressed="true"/);
  assert.match(html, /class="acp-sidebar-count">2</);
  assert.match(html, /data-tone="ok">1\/3</);
});
