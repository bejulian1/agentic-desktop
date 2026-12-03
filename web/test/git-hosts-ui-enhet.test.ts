import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";
import { GIT_HOST_CATALOG, type CustomGitHostConfig, type DetectedGitHost, type LinkedPr } from "../../shared/git-hosts.ts";

type GitHostState = {
  GIT_HOST_ICON_KEYS: readonly string[];
  gitHostIconKey: (icon: string | null | undefined) => string | null;
  linkedPrHostIcon: (pr: LinkedPr | null | undefined, customHosts?: readonly CustomGitHostConfig[]) => string | null;
  linkedPrHostName: (pr: LinkedPr, customHosts?: readonly CustomGitHostConfig[]) => string;
  linkedPrTitle: (pr: LinkedPr, customHosts?: readonly CustomGitHostConfig[]) => string;
  splitGitHostTiers: <T extends { tier: string }>(hosts: readonly T[]) => { primary: T[]; extra: T[] };
  detectedGitHostFor: (projectId: string | null | undefined) => DetectedGitHost | null;
  primeGitHost: (projectId: string, host: DetectedGitHost | null) => void;
};
type IconModule = { GitHostIcon: (props: { host: string | null | undefined; size?: number; label?: string; title?: string }) => unknown };
type ThreadPullModule = { parseThreadPull: (value: string, customHosts?: readonly CustomGitHostConfig[]) => LinkedPr | null };

// The browser state is replaced: requests are counted and socket listeners kept, so the cache
// can be tested without a server.
const state = `
  export const app = { settings: { customGitHosts: [] } };
  export const report = () => {};
`;
const mocks = new Map([
  ["./app", state],
  ["../state/app", state],
  ["../lib/api", `
    const fake = globalThis.__gitHostsTest;
    export const patch = async () => ({});
    export const get = async (url) => { fake.calls.push(url); return { host: fake.host }; };
  `],
  ["../lib/socket", `
    const fake = globalThis.__gitHostsTest;
    export const on = (type, listener) => { fake.listeners.set(type, listener); return () => fake.listeners.delete(type); };
  `],
  ["./dialogs", "export const promptDialog = async () => null;"],
]);
type Fake = { calls: string[]; host: DetectedGitHost | null; listeners: Map<string, (message: { projectId: string }) => void> };
const fake: Fake = { calls: [], host: null, listeners: new Map() };
(globalThis as { __gitHostsTest?: Fake }).__gitHostsTest = fake;
const mockModules = new Map(Array.from(mocks, ([id, source]) => [`\0git-hosts-test:${id}.js`, source]));

async function load<T>(file: string): Promise<T> {
  const { module } = await runnerImport<T>(fileURLToPath(new URL(file, import.meta.url)), {
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    logLevel: "silent",
    plugins: [solid({ ssr: true }), {
      name: "git-hosts-test-state",
      enforce: "pre",
      resolveId(id) { return mocks.has(id) ? `\0git-hosts-test:${id}.js` : undefined; },
      load(id) { return mockModules.get(id); },
    }],
  });
  return module;
}

const hostState = await load<GitHostState>("../src/state/git-host.ts");
const { GitHostIcon } = await load<IconModule>("../src/ui/GitHostIcon.tsx");
const { parseThreadPull } = await load<ThreadPullModule>("../src/ui/thread-pull.ts");

test("alle ni Git-vertene i katalogen har et eget ikon, ikke reservemerket", () => {
  assert.equal(GIT_HOST_CATALOG.length, 9);
  for (const entry of GIT_HOST_CATALOG) {
    const key = hostState.gitHostIconKey(entry.icon);
    assert.ok(key && hostState.GIT_HOST_ICON_KEYS.includes(key), `${entry.id} har ikonnøkkel`);
    assert.equal(hostState.gitHostIconKey(entry.id), key, `${entry.id} kan også slås opp med verts-ID`);
    const html = renderToString(() => GitHostIcon({ host: entry.icon }) as never);
    assert.match(html, new RegExp(`data-host="${key}"`), `${entry.id} tegnes med sitt eget merke`);
    assert.doesNotMatch(html, /data-host="generic"/);
    assert.match(html, /aria-hidden="true"/, "uten navn er ikonet skjult for skjermlesere");
  }
  assert.match(renderToString(() => GitHostIcon({ host: "forgejo" }) as never), /data-host="forgejo"/);
  assert.match(renderToString(() => GitHostIcon({ host: "ukjent" }) as never), /data-host="generic"/);
  assert.equal(hostState.gitHostIconKey(undefined), null);
});

test("et ikon med navn får rolle og tilgjengelig navn", () => {
  const html = renderToString(() => GitHostIcon({ host: "gitlab", label: "GitLab MR", size: 11 }) as never);
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="GitLab MR"/);
  assert.match(html, /width="11"/);
  assert.doesNotMatch(html, /aria-hidden/);
});

test("linkedPrHostIcon finner verten for eldre og nye PR-tilknytninger", () => {
  const forgejo: CustomGitHostConfig = { id: "f1", hostId: "gitea", webBaseUrl: "https://code.example.org", iconVariant: "forgejo", name: "Kodeverkstedet" };
  const gitea: CustomGitHostConfig = { id: "g1", hostId: "gitea", webBaseUrl: "https://gitea.example.net/git" };
  assert.equal(hostState.linkedPrHostIcon({ repo: "eksempel/demo", number: 12 }), "github");
  assert.equal(hostState.linkedPrHostIcon({ repo: "gruppe/app", number: 42, hostId: "gitlab", instance: "gitlab.com" }), "gitlab");
  assert.equal(hostState.linkedPrHostIcon({ repo: "eier/app", number: 7, hostId: "codeberg", instance: "codeberg.org" }), "codeberg");
  assert.equal(hostState.linkedPrHostIcon({ repo: "org/prosjekt/repo", number: 3, hostId: "azure-devops", instance: "dev.azure.com" }), "azure-devops");
  assert.equal(hostState.linkedPrHostIcon({ repo: "plattform/kjerne", number: 99, hostId: "gerrit", instance: "review.example.org" }), "gerrit");
  assert.equal(hostState.linkedPrHostIcon({ repo: "eier/app", number: 5, hostId: "gitea", instance: "code.example.org" }, [forgejo, gitea]), "forgejo");
  assert.equal(hostState.linkedPrHostIcon({ repo: "eier/app", number: 5, hostId: "gitea", instance: "gitea.example.net/git" }, [forgejo, gitea]), "gitea");
  assert.equal(hostState.linkedPrHostIcon({ repo: "eier/app", number: 5, hostId: "github-enterprise", instance: "ghe.example.com" }), "github");
  assert.equal(hostState.linkedPrHostIcon(null), null);

  assert.equal(hostState.linkedPrTitle({ repo: "gruppe/app", number: 42, hostId: "gitlab", instance: "gitlab.com" }), "GitLab MR #42");
  assert.equal(hostState.linkedPrTitle({ repo: "eier/app", number: 7, hostId: "codeberg", instance: "codeberg.org" }), "Codeberg PR #7");
  assert.equal(hostState.linkedPrTitle({ repo: "eksempel/demo", number: 12 }), "GitHub PR #12");
  assert.equal(hostState.linkedPrHostName({ repo: "eier/app", number: 5, hostId: "gitea", instance: "code.example.org" }, [forgejo]), "Kodeverkstedet");
});

test("katalogen deles i seks primære og tre ekstra leverandører", () => {
  const { primary, extra } = hostState.splitGitHostTiers(GIT_HOST_CATALOG);
  assert.deepEqual(primary.map(({ name }) => name), ["GitHub", "GitLab", "Bitbucket", "Codeberg", "Azure DevOps", "Gitea / Forgejo"]);
  assert.deepEqual(extra.map(({ name }) => name), ["GitHub Enterprise", "GitLab Self-Managed", "Gerrit"]);
});

test("lenkedialogen godtar gjennomganger fra alle verter og GitHub-kortformen", () => {
  assert.deepEqual(parseThreadPull("eksempel/demo#12"), { repo: "eksempel/demo", number: 12 });
  assert.equal(parseThreadPull("https://github.com/eksempel/demo/pull/12")?.hostId, undefined);
  assert.equal(parseThreadPull("https://gitlab.com/gruppe/app/-/merge_requests/42")?.hostId, "gitlab");
  assert.equal(parseThreadPull("https://bitbucket.org/team/app/pull-requests/3")?.hostId, "bitbucket");
  assert.equal(parseThreadPull("https://codeberg.org/eier/app/pulls/7")?.hostId, "codeberg");
  assert.equal(parseThreadPull("https://dev.azure.com/org/prosjekt/_git/repo/pullrequest/5")?.hostId, "azure-devops");
  const gerrit: CustomGitHostConfig = { id: "r", hostId: "gerrit", webBaseUrl: "https://review.example.org" };
  assert.equal(parseThreadPull("https://review.example.org/c/plattform/kjerne/+/99", [gerrit])?.hostId, "gerrit");
  assert.equal(parseThreadPull("https://review.example.org/c/plattform/kjerne/+/99"), null, "ukjent Gerrit krever oppsett");
  assert.equal(parseThreadPull("ikke en lenke"), null);
});

test("prosjektets vert hentes én gang og hentes på nytt når Git endres", async () => {
  const { calls, listeners } = fake;
  fake.host = { hostId: "gitlab", hostName: "GitLab", icon: "gitlab", repo: "gruppe/app" } as DetectedGitHost;
  assert.equal(hostState.detectedGitHostFor(null), null);
  assert.equal(hostState.detectedGitHostFor("p1"), null, "første kall starter hentingen");
  hostState.detectedGitHostFor("p1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls.filter((url) => url.includes("p1")), ["/api/projects/p1/git/host"]);
  assert.equal(hostState.detectedGitHostFor("p1")?.hostId, "gitlab");
  listeners.get("git.changed")?.({ projectId: "p1" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.filter((url) => url.includes("p1")).length, 2);
  hostState.primeGitHost("p2", null);
  assert.equal(hostState.detectedGitHostFor("p2"), null);
  assert.equal(calls.filter((url) => url.includes("p2")).length, 0, "kjent vert trenger ingen ny henting");
});
