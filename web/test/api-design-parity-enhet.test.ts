import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";
import type { ProviderConfig, Thread } from "../../shared/protocol.ts";

type Rendered = ReturnType<Parameters<typeof renderToString>[0]>;
type SidebarExports = {
  SidebarNav: (props: { inbox: boolean; attentionCount: number; afterPick: () => void }) => Rendered;
  InboxRows: (props: { threads: Thread[]; unread: ReadonlySet<string>; renderThread: (thread: Thread) => Rendered }) => Rendered;
  InboxTriage: (props: { thread: Thread }) => Rendered;
  countConfiguredApiProviders: (providers: readonly Pick<ProviderConfig, "kind" | "hasKey" | "localKind">[]) => number;
};

const mocks = new Map([
  ["../state/app", `
    export const app = { providers: [
      { kind: "mock", hasKey: false },
      { kind: "anthropic", hasKey: true },
      { kind: "openai-compatible", hasKey: false, localKind: "ollama" },
    ] };
    export const projectGroup = () => "project";
    export const report = () => {};
    export const saveSettings = async () => {};
    export const setProjectGroup = () => {};
    export const setSettingsOpen = () => {};
  `],
  ["../state/thread-actions", "export const setSnoozed = () => {}; export const toggleArchived = () => {};"],
  ["../state/home", "export const homeStats = () => undefined; export const loadHomeStats = () => {};"],
]);
const mockModules = new Map(Array.from(mocks, ([id, source]) => [`\0api-sidebar-test:${id}.js`, source]));

const { module: { SidebarNav, InboxRows, InboxTriage, countConfiguredApiProviders } } =
  await runnerImport<SidebarExports>(
    fileURLToPath(new URL("../src/ui/SidebarNav.tsx", import.meta.url)),
    {
      configFile: false,
      root: fileURLToPath(new URL("../", import.meta.url)),
      plugins: [solid({ ssr: true }), {
        name: "api-sidebar-test-state",
        enforce: "pre",
        resolveId(id) { return mocks.has(id) ? `\0api-sidebar-test:${id}.js` : undefined; },
        load(id) { return mockModules.get(id); },
      }],
    },
  );

function thread(id: string, mode: Thread["mode"]): Thread {
  return {
    id, mode, title: id, projectId: null, modelId: null, archived: false, createdAt: 0, updatedAt: 0,
    running: false, parentThreadId: null, origin: "user", permissionCap: null, pendingApprovals: 0,
    goal: null, goalSetAt: null, goalResumedAt: null, goalPausedAt: null, goalElapsedMs: 0,
    chapters: [], planMode: false, plan: null, reasoning: null, personality: null, lastStatus: null,
  };
}

test("leverandørtellingen inkluderer nøkkel og lokal kjøring, og utelater demo og uferdig oppsett", () => {
  assert.equal(countConfiguredApiProviders([]), 0);
  assert.equal(countConfiguredApiProviders([
    { kind: "mock", hasKey: true },
    { kind: "openai-compatible", hasKey: false },
    { kind: "openai-compatible", hasKey: false, localKind: "ollama" },
    { kind: "anthropic", hasKey: true },
    { kind: "openai-compatible", hasKey: true, localKind: "ollama" },
  ]), 3);
});

test("Direkte API viser tre visninger, Prosjekter som valgt og en teller for innboksen", () => {
  const html = renderToString(() => SidebarNav({ inbox: false, attentionCount: 3, afterPick() {} }));
  assert.match(html, /data-testid="sidebar-views"[^>]+aria-label="Sidepanelets visning"/);
  assert.match(html, /data-sidebar-view="inbox" aria-pressed="false".*?Innboks.*?class="sidebar-count">3</s);
  assert.match(html, /data-sidebar-view="threads" aria-pressed="false"/);
  assert.match(html, /data-sidebar-view="projects" aria-pressed="true"/);
  assert.match(html, /data-testid="api-nav-usage".*?Bruk.*?class="nav-count sidebar-count"[^>]*>–</s);
  assert.match(html, /data-testid="api-nav-providers".*?Leverandører.*?data-tone="ok">2</s);
});

test("innboksdelingen og hurtighandlingene fungerer for både Direkte API Chat og Kode", () => {
  const chat = thread("Chat med ulest svar", "chat");
  const code = thread("Forrige kodetråd", "code");
  const html = renderToString(() => InboxRows({
    threads: [code, chat],
    unread: new Set([chat.id]),
    renderThread: (current) => [current.title, InboxTriage({ thread: current })],
  }));
  assert.match(html, /Trenger deg.*?Chat med ulest svar.*?Nylig.*?Forrige kodetråd/s);
  assert.equal((html.match(/aria-label="Merk som ferdig og arkiver"/g) ?? []).length, 2);
  assert.equal((html.match(/aria-label="Utsett i 2 timer"/g) ?? []).length, 2);
});
