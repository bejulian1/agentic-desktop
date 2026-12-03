import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  buildBranchUrl, buildCommitUrl, buildCompareUrl, detectGitRemote, GIT_HOST_CATALOG, parseGitReviewUrl,
  type CustomGitHostConfig, type GitHostId,
} from "../../shared/git-hosts.ts";
import { isGitHubLinkedPr, parseLinkedPr, parsePullUrl, pullKey, pullUrl } from "../../shared/linked-pr.ts";
import type { PullWatchStatus } from "../../shared/protocol.ts";
import { Store } from "../src/db.ts";
import { gitHostOverview } from "../src/git-hosts.ts";
import { ThreadInbox } from "../src/thread-inbox.ts";
import { startHarness, tempDir } from "./helpers.ts";

const customHosts: CustomGitHostConfig[] = [
  { id: "forge", hostId: "gitea", webBaseUrl: "http://forge.example.test:3000", sshHost: "forge-ssh.example.test", iconVariant: "forgejo", name: "Team Forge" },
  { id: "enterprise", hostId: "github-enterprise", webBaseUrl: "https://ghes.example.test" },
  { id: "gitlab", hostId: "gitlab-self-managed", webBaseUrl: "https://git.example.test/engineering/gitlab", sshHost: "git-ssh.example.test:2222" },
  { id: "gerrit", hostId: "gerrit", webBaseUrl: "https://review.example.test" },
];

interface Fixture {
  hostId: GitHostId;
  instance: string;
  repo: string;
  remoteWebUrl: string;
  remotes: string[];
  review: string;
  aliases?: string[];
}

const fixtures: Fixture[] = [
  {
    hostId: "github", instance: "github.com", repo: "Team/repo", remoteWebUrl: "https://github.com/Team/repo",
    remotes: ["https://demo:sample@github.com/Team/repo.git", "git@github.com:Team/repo.git", "ssh://git@ssh.github.com:443/Team/repo.git", "https://www.github.com/Team/repo.git"],
    review: "https://github.com/Team/repo/pull/42", aliases: ["https://www.github.com/Team/repo/pull/42?tab=files"],
  },
  {
    hostId: "gitlab", instance: "gitlab.com", repo: "team/sub/repo", remoteWebUrl: "https://gitlab.com/team/sub/repo",
    remotes: ["https://gitlab.com/team/sub/repo.git", "git@altssh.gitlab.com:team/sub/repo.git", "ssh://git@altssh.gitlab.com:443/team/sub/repo.git"],
    review: "https://gitlab.com/team/sub/repo/-/merge_requests/42", aliases: ["https://gitlab.com/team/sub/repo/merge_requests/42#note_7"],
  },
  {
    hostId: "bitbucket", instance: "bitbucket.org", repo: "Team/repo", remoteWebUrl: "https://bitbucket.org/Team/repo",
    remotes: ["https://demo@bitbucket.org/Team/repo.git", "git@altssh.bitbucket.org:Team/repo.git"],
    review: "https://bitbucket.org/Team/repo/pull-requests/42",
  },
  {
    hostId: "codeberg", instance: "codeberg.org", repo: "Team/repo", remoteWebUrl: "https://codeberg.org/Team/repo",
    remotes: ["https://codeberg.org/Team/repo.git", "git@codeberg.org:Team/repo.git"],
    review: "https://codeberg.org/Team/repo/pulls/42",
  },
  {
    hostId: "azure-devops", instance: "dev.azure.com", repo: "team/project space/repo", remoteWebUrl: "https://dev.azure.com/team/project%20space/_git/repo",
    remotes: ["https://demo:sample@dev.azure.com/team/project%20space/_git/repo", "git@ssh.dev.azure.com:v3/team/project%20space/repo",
      "ssh://git@ssh.dev.azure.com/v3/team/project%20space/repo", "https://team.visualstudio.com/project%20space/_git/repo",
      "https://team.visualstudio.com/DefaultCollection/project%20space/_git/repo"],
    review: "https://dev.azure.com/team/project%20space/_git/repo/pullrequest/42",
    aliases: ["https://team.visualstudio.com/project%20space/_git/repo/pullrequest/42?_a=files"],
  },
  {
    hostId: "gitea", instance: "forge.example.test:3000", repo: "Team/repo", remoteWebUrl: "http://forge.example.test:3000/Team/repo",
    remotes: ["http://demo:sample@forge.example.test:3000/Team/repo.git", "git@forge-ssh.example.test:Team/repo.git"],
    review: "http://forge.example.test:3000/Team/repo/pulls/42",
  },
  {
    hostId: "github-enterprise", instance: "ghes.example.test", repo: "Team/repo", remoteWebUrl: "https://ghes.example.test/Team/repo",
    remotes: ["https://ghes.example.test/Team/repo.git", "git@ghes.example.test:Team/repo.git"],
    review: "https://ghes.example.test/Team/repo/pull/42",
  },
  {
    hostId: "gitlab-self-managed", instance: "git.example.test/engineering/gitlab", repo: "team/sub/repo", remoteWebUrl: "https://git.example.test/engineering/gitlab/team/sub/repo",
    remotes: ["https://git.example.test/engineering/gitlab/team/sub/repo.git",
      "ssh://git@git-ssh.example.test:2222/team/sub/repo.git", "git@git.example.test:engineering/gitlab/team/sub/repo.git"],
    review: "https://git.example.test/engineering/gitlab/team/sub/repo/-/merge_requests/42",
    aliases: ["https://git.example.test/engineering/gitlab/team/sub/repo/merge_requests/42"],
  },
  {
    hostId: "gerrit", instance: "review.example.test", repo: "team/repo", remoteWebUrl: "https://review.example.test/admin/repos/team/repo",
    remotes: ["https://review.example.test/team/repo", "ssh://git@review.example.test:29418/team/repo.git",
      "git@review.example.test:team/repo.git", "https://demo:sample@review.example.test/a/team/repo.git"],
    review: "https://review.example.test/c/team/repo/+/42", aliases: ["https://review.example.test/c/team/repo/+/42/3"],
  },
];

test("the nine hosts are ordered by tier and HTTPS and SSH remotes give credential-free web URLs", () => {
  assert.deepEqual(GIT_HOST_CATALOG.map(({ id }) => id), fixtures.map(({ hostId }) => hostId));
  assert.deepEqual(GIT_HOST_CATALOG.map(({ tier }) => tier), [
    "primary", "primary", "primary", "primary", "primary", "primary", "extra", "extra", "extra",
  ]);
  for (const { hostId, instance, repo, remoteWebUrl, remotes } of fixtures) {
    for (const remote of remotes) {
      const detected = detectGitRemote(remote, customHosts);
      assert.ok(detected, remote);
      assert.deepEqual({ hostId: detected.hostId, instance: detected.instance, repo: detected.repo, remoteWebUrl: detected.remoteWebUrl },
        { hostId, instance, repo, remoteWebUrl });
      assert.equal(detected.capabilities.prStatusPolling, hostId === "github", hostId);
    }
  }
  const forge = detectGitRemote(fixtures[5].remotes[0], customHosts);
  assert.equal(forge?.icon, "forgejo");
  assert.equal(forge?.hostName, "Team Forge");
  for (const remote of [
    "/local/repo.git", "file:///local/repo.git", "https://github.com.example.test/team/repo.git",
    "https://github.com/team/%2e%2e/repo.git", "ssh://git@git-ssh.example.test:2223/team/sub/repo.git",
    "https://git.example.test/engineering/gitlab-other/team/sub/repo.git", "https://git.example.test/engineering/gitlab/team",
  ]) assert.equal(detectGitRemote(remote, customHosts), null, remote);
  assert.equal(detectGitRemote(fixtures[5].remotes[0]), null, "custom hosts are opt-in");
});

test("all review URLs round-trip and legacy GitHub review keys remain unchanged", () => {
  const keys = new Set<string>();
  for (const { hostId, instance, repo, review, aliases = [] } of fixtures) {
    for (const input of [review, ...aliases]) {
      const rich = parseGitReviewUrl(input, customHosts);
      assert.ok(rich, input);
      assert.deepEqual(rich, { hostId, instance, repo, number: 42, url: review,
        label: GIT_HOST_CATALOG.find(({ id }) => id === hostId)!.reviewShortLabel });
      const linked = parseLinkedPr(input, customHosts);
      assert.ok(linked);
      assert.deepEqual(linked, hostId === "github" ? { repo, number: 42, url: review } : rich);
      assert.equal(pullUrl(linked), review);
      assert.deepEqual(parseLinkedPr(pullUrl(linked), customHosts), linked);
      assert.equal(isGitHubLinkedPr(linked), hostId === "github");
      const key = pullKey(linked);
      assert.equal(key, hostId === "github" ? "team/repo#42" : `${hostId}:${instance}:${repo.toLowerCase()}#42`);
      keys.add(key);
    }
  }
  assert.equal(keys.size, fixtures.length);
  const legacy = JSON.parse('{"repo":"Team/repo","number":42}');
  assert.equal(pullKey(legacy), "team/repo#42");
  assert.equal(pullUrl(legacy), "https://github.com/Team/repo/pull/42");
  assert.equal(isGitHubLinkedPr(legacy), true);
  assert.deepEqual(parsePullUrl("https://github.com/Team/repo/PULL/42?tab=files"), { ...legacy, url: pullUrl(legacy) });
  assert.equal(parsePullUrl(fixtures[1].review), null, "GitHub actions keep their dedicated parser");
  assert.equal(parseLinkedPr("https://demo:sample@gitlab.com/team/sub/repo/-/merge_requests/42?tab=files")?.url, fixtures[1].review);
  assert.equal(parseLinkedPr("https://gitlab.com/team/sub/repo/-/merge_requests/2147483648"), null);
  assert.equal(parseLinkedPr("https://gitlab.com/team/sub/repo/-/merge_requests/42/edit"), null);
  assert.equal(parseLinkedPr(fixtures[6].review), null);
  const otherInstance = { ...customHosts[0], id: "other", webBaseUrl: "https://other.example.test" };
  assert.notEqual(pullKey(parseLinkedPr(fixtures[5].review, customHosts)!),
    pullKey(parseLinkedPr("https://other.example.test/Team/repo/pulls/42", [otherInstance])!));
});

test("web links encode refs in the relevant path or query parameter", () => {
  const branches = ["tree", "-/tree", "branch", "src/branch", null, "src/branch", "tree", "-/tree"];
  const commits = ["commit", "-/commit", "commits", "commit", "commit", "commit", "commit", "-/commit"];
  const compares = ["compare/main...", "-/compare/main...", "branches/compare/", "compare/main...", null,
    "compare/main...", "compare/main...", "-/compare/main..."];
  const branch = "feat/my-branch";
  const ref = "feat%2Fmy-branch";
  for (const [i, fixture] of fixtures.entries()) {
    const host = detectGitRemote(fixture.remotes[0], customHosts)!;
    const url = fixture.remoteWebUrl;
    if (host.hostId === "gerrit") {
      assert.equal(buildCompareUrl(host, "main", branch), null);
      assert.equal(buildCommitUrl(host, "abc"), null);
      assert.equal(buildBranchUrl(host, branch), null);
    } else if (host.hostId === "azure-devops") {
      assert.equal(buildBranchUrl(host, branch), `${url}?version=GB${ref}`);
      assert.equal(buildCompareUrl(host, "release&a=b", branch), `${url}/branchCompare?baseVersion=GBrelease%26a%3Db&targetVersion=GB${ref}`);
      assert.equal(buildCommitUrl(host, "abc#def"), `${url}/commit/abc%23def`);
    } else {
      assert.equal(buildCompareUrl(host, "main", branch), `${url}/${compares[i]}${ref}${host.hostId === "bitbucket" ? "..main" : ""}`);
      assert.equal(buildCommitUrl(host, "abc#def"), `${url}/${commits[i]}/abc%23def`);
      assert.equal(buildBranchUrl(host, branch), `${url}/${branches[i]}/${ref}`);
    }
  }
});

test("Git host overview checks fixed CLI names and caches availability", async (t) => {
  const bin = tempDir(t);
  const exe = path.join(bin, "tea");
  writeFileSync(exe, '#!/bin/sh\n[ "$1" = "--version" ]\n', { mode: 0o700 });
  const hosts = await gitHostOverview(customHosts, bin);
  assert.deepEqual(hosts.map(({ cliAvailable }) => cliAvailable), [false, false, null, true, false, true, false, false, null]);
  assert.deepEqual(hosts.find(({ id }) => id === "gitea")?.configuredInstances, [customHosts[0]]);
  unlinkSync(exe);
  assert.equal((await gitHostOverview([], bin)).find(({ id }) => id === "codeberg")?.cliAvailable, true);
});

test("Git host API validates and saves instances and detects a project's origin in workspace state", async (t) => {
  const h = await startHarness(t);
  const before = await h.api("GET", "/api/git-hosts");
  assert.equal(before.hosts.length, 9);
  assert.deepEqual(before.customHosts, []);
  const { customGitHosts } = await h.api("PATCH", "/api/settings", {
    customGitHosts: [{ ...customHosts[0], id: " forge ", name: " Team Forge ", sshHost: " FORGE-SSH.example.test ",
      webBaseUrl: " http://FORGE.example.test:3000/ " }, ...customHosts.slice(1)],
  });
  assert.deepEqual(customGitHosts, customHosts);
  assert.deepEqual((await h.api("GET", "/api/bootstrap")).settings.customGitHosts, customHosts);
  assert.deepEqual((await h.api("GET", "/api/git-hosts")).hosts.find(({ id }: { id: string }) => id === "gerrit").configuredInstances,
    [customHosts[3]]);
  const reopened = new Store(h.app.config.dataDir);
  try {
    assert.deepEqual(reopened.settings().customGitHosts, customHosts);
  } finally {
    reopened.close();
  }

  for (const value of [
    null, {}, Array(21).fill(customHosts[0]), [{ ...customHosts[0], hostId: "github" }],
    ...["ssh://example.test", "https://demo:sample@example.test", "https://example.test?query", "https://example.test#"].map(
      (webBaseUrl) => [{ ...customHosts[0], webBaseUrl }],
    ),
    [{ ...customHosts[0], sshHost: "git@bad.example.test" }],
    [{ ...customHosts[0], name: "bad\nname" }],
    [{ ...customHosts[0], iconVariant: "invalid" }],
    [customHosts[0], customHosts[0]],
  ]) await assert.rejects(h.api("PATCH", "/api/settings", { customGitHosts: value }), { status: 400 });
  assert.deepEqual((await h.api("GET", "/api/git-hosts")).customHosts, customHosts);

  const folder = tempDir(t);
  const repo = path.join(folder, "repo");
  mkdirSync(repo);
  const subfolder = path.join(repo, "subfolder");
  mkdirSync(subfolder);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], {
    env: { PATH: process.env.PATH, HOME: folder, XDG_CONFIG_HOME: folder, GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe",
  });
  git("init", "-b", "main");
  const project = await h.project(subfolder);
  const endpoint = `/api/projects/${project.id}/git`;
  assert.deepEqual(await h.api("GET", `${endpoint}/host`), { host: null });
  git("remote", "add", "origin", fixtures[5].remotes[0]);
  const { host } = await h.api("GET", `${endpoint}/host`);
  assert.equal(host.remoteWebUrl, fixtures[5].remoteWebUrl);
  assert.equal(host.icon, "forgejo");
  assert.equal(typeof host.cliAvailable, "boolean");
  const state = await h.api("GET", `${endpoint}/workspace`);
  assert.equal(state.branch, "main");
  assert.equal(state.repository, true);
  assert.deepEqual(state.gitHost, host);
  await h.api("PATCH", "/api/settings", { customGitHosts: [] });
  assert.deepEqual(await h.api("GET", `${endpoint}/host`), { host: null });
  const plain = await h.project();
  assert.deepEqual(await h.api("GET", `/api/projects/${plain.id}/git/host`), { host: null });
  // A project whose folder has been removed has no host, and asking is not an error: the top bar
  // asks for every project it names. Only a project that does not exist is a 404.
  rmSync(plain.path, { recursive: true });
  assert.deepEqual(await h.api("GET", `/api/projects/${plain.id}/git/host`), { host: null });
  await assert.rejects(h.api("GET", "/api/projects/missing/git/host"), { status: 404 });
});

test("thread PATCH accepts URLs and structured refs for every host and rejects mismatched identities", async (t) => {
  const h = await startHarness(t);
  await h.api("PATCH", "/api/settings", { customGitHosts: customHosts });
  const thread = await h.thread(null, "chat");
  const endpoint = `/api/threads/${thread.id}`;
  for (const { hostId, instance, repo, review } of fixtures) {
    const expected = parseLinkedPr(review, customHosts);
    for (const linkedPr of [review, { url: review }, { hostId, instance, repo, number: 42, url: review }]) {
      assert.deepEqual((await h.api("PATCH", endpoint, { linkedPr })).linkedPr, expected);
      assert.deepEqual(h.app.store.thread(thread.id)?.linkedPr, expected);
    }
    const structured = { hostId, instance, repo, number: 42 };
    assert.deepEqual((await h.api("PATCH", endpoint, { linkedPr: structured })).linkedPr,
      hostId === "github" ? { repo, number: 42 } : expected);
  }
  const gitlab = fixtures[1];
  for (const linkedPr of [
    { url: gitlab.review, hostId: "github" }, { url: gitlab.review, repo: "team/other" },
    { url: gitlab.review, number: 43 }, { url: gitlab.review, instance: "gitlab.example.test" },
    { hostId: "gitea", instance: "unknown.example.test", repo: "Team/repo", number: 42 },
    { hostId: "gitlab", repo: "team/\ud800", number: 42 },
  ]) await assert.rejects(h.api("PATCH", endpoint, { linkedPr }), { status: 400 });
  assert.equal((await h.api("PATCH", endpoint, { linkedPr: null })).linkedPr, null);
  const legacy = { repo: "Team/repo", number: 42 };
  assert.deepEqual((await h.api("PATCH", endpoint, { linkedPr: legacy })).linkedPr, legacy);
  assert.deepEqual(h.app.store.thread(thread.id)?.linkedPr, legacy);
});

test("GitLab links trigger neither single-thread nor batch GitHub inbox status checks", async (t) => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  store.updateSettings({ autoSettleOnPrClose: true });
  const gitlab = store.createThread(null, "chat", null);
  store.updateThread(gitlab.id, { linkedPr: parseLinkedPr("https://gitlab.com/Team/repo/-/merge_requests/42") });
  const legacy = store.createThread(null, "chat", null);
  store.updateThread(legacy.id, { linkedPr: { repo: "Team/repo", number: 42 } });
  const calls: string[] = [];
  const inbox = new ThreadInbox(store, () => {}, async (pull): Promise<PullWatchStatus> => {
    calls.push(pullKey(pull));
    return { ...pull, title: "PR", url: pullUrl(pull), state: "MERGED", draft: false, head: "abc", checks: null, review: null };
  });
  await inbox.checkThreadPull(gitlab.id);
  assert.deepEqual(calls, []);
  await inbox.checkPulls();
  assert.deepEqual(calls, ["team/repo#42"]);
  assert.equal(store.thread(gitlab.id)?.archived, false);
  assert.equal(store.thread(legacy.id)?.archived, true);
});
