import assert from "node:assert/strict";
import { test } from "node:test";
import type { AcpSessionPhase, AcpSessionState, DriverFailure, DriverFailureKind } from "../../shared/acp-session.ts";
import { translate } from "../../shared/i18n.ts";
import { bannerFor, contextMetrics, dismissalKey, statusLine, type BannerAction } from "../src/state/acp-session-view.ts";

const updatedAt = 10_000;
const driverName = "Testagent";

function session(phase: AcpSessionPhase, resumed = false): AcpSessionState {
  return {
    threadId: "tråd-1",
    engineId: "test",
    phase,
    sessionId: null,
    resumed,
    modes: [],
    currentModeId: null,
    commands: [],
    context: null,
    updatedAt,
  };
}

function failure(kind: DriverFailureKind, detail?: string): DriverFailure {
  return { kind, message: "Testfeil", retryable: false, detail };
}

test("statuslinjen viser oppstart, gjenopptak, avbrudd og krasj", () => {
  const starting = statusLine(session("starting"), driverName, updatedAt);
  assert.ok(starting);
  assert.equal(translate({}, starting.text, starting.values), "Starter Testagent…");
  assert.equal(starting.tone, "neutral");
  assert.equal(starting.spinner, true);
  assert.deepEqual(statusLine(session("loading"), driverName, updatedAt), {
    text: "Gjenopptar økten…", tone: "neutral", spinner: true,
  });
  assert.deepEqual(statusLine(session("cancelling"), driverName, updatedAt), {
    text: "Avbryter…", tone: "neutral", spinner: true,
  });
  assert.deepEqual(statusLine(session("crashed"), driverName, updatedAt), {
    text: "Agenten stoppet uventet", tone: "error", spinner: false,
  });
});

test("statuslinjen er skjult når økten kjører, er lukket eller mangler", () => {
  assert.equal(statusLine(undefined, driverName, updatedAt), null);
  assert.equal(statusLine(session("running", true), driverName, updatedAt), null);
  assert.equal(statusLine(session("closed", true), driverName, updatedAt), null);
});

test("gjenopptatt økt har statuslinje i tre sekunder hvis den er inaktiv", () => {
  const resumed = session("idle", true);
  const expected = { text: "Fortsatte forrige økt", tone: "neutral", spinner: false };
  assert.equal(statusLine(session("idle"), driverName, updatedAt), null);
  assert.deepEqual(statusLine(resumed, driverName, updatedAt), expected);
  assert.deepEqual(statusLine(resumed, driverName, updatedAt + 3000), expected);
  assert.equal(statusLine(resumed, driverName, updatedAt + 3001), null);
});

const expectedActions: Record<DriverFailureKind, BannerAction[]> = {
  auth: ["login"],
  "not-installed": ["setup"],
  crashed: ["restart", "retry"],
  protocol: ["restart", "new-session"],
  timeout: ["retry", "restart"],
  refused: ["new-session"],
  "max-tokens": ["new-session"],
  "agent-cancelled": ["retry"],
  busy: ["retry"],
  "usage-limit": ["retry"],
  unknown: ["retry", "restart"],
};

test("hver feiltype har en forklaring og relevante handlinger", () => {
  const titles = new Set<string>();
  for (const kind of Object.keys(expectedActions) as DriverFailureKind[]) {
    const view = bannerFor(failure(kind), driverName);
    titles.add(view.title);
    assert.ok(view.title.length, kind);
    assert.ok(translate({}, view.body, view.values).includes(driverName), kind);
    assert.deepEqual(view.actions, [...expectedActions[kind], "dismiss"], kind);
    const detailed = bannerFor(failure(kind, "Detaljer fra agenten"), driverName);
    assert.deepEqual(detailed.actions, [...expectedActions[kind], "details", "dismiss"], kind);
    assert.deepEqual(view.actions, [...expectedActions[kind], "dismiss"], kind);
  }
  assert.equal(titles.size, Object.keys(expectedActions).length);
});

test("bruksgrensen har eget hint om å vente eller bytte agent", () => {
  const view = bannerFor(failure("usage-limit"), driverName);
  assert.equal(view.title, "Bruksgrensen er nådd");
  assert.equal(view.hint, "Prøv igjen senere, eller bytt agent i en ny tråd");
});

test("lukkenøkkelen bruker tråd, feiltype og feilmelding", () => {
  const timeout = failure("timeout");
  const key = dismissalKey("tråd-1", timeout);
  assert.equal(key, "tråd-1:timeout:Testfeil");
  assert.equal(dismissalKey("tråd-1", { ...timeout, detail: "Ny detalj" }), key);
  assert.notEqual(dismissalKey("tråd-2", timeout), key);
  assert.notEqual(dismissalKey("tråd-1", failure("busy")), key);
  assert.notEqual(dismissalKey("tråd-1", { ...timeout, message: "Ny feil" }), key);
});

test("kontekstmåleren skjules ved manglende eller ugyldige tall", () => {
  assert.equal(contextMetrics(null), null);
  assert.equal(contextMetrics(undefined), null);
  assert.equal(contextMetrics({ used: 1, size: 0 }), null);
  assert.equal(contextMetrics({ used: 1, size: -1 }), null);
  assert.equal(contextMetrics({ used: 1, size: Infinity }), null);
  assert.equal(contextMetrics({ used: NaN, size: 100 }), null);
});

test("kontekstmåleren begrenser prosenten til 0–100 og varsler fra 80 prosent", () => {
  assert.deepEqual(contextMetrics({ used: -1, size: 100 }), { used: -1, size: 100, percent: 0, warn: false });
  assert.deepEqual(contextMetrics({ used: 0, size: 100 }), { used: 0, size: 100, percent: 0, warn: false });
  assert.deepEqual(contextMetrics({ used: 799, size: 1000 }), { used: 799, size: 1000, percent: 79.9, warn: false });
  assert.deepEqual(contextMetrics({ used: 80, size: 100 }), { used: 80, size: 100, percent: 80, warn: true });
  assert.deepEqual(contextMetrics({ used: 100, size: 100 }), { used: 100, size: 100, percent: 100, warn: true });
  assert.deepEqual(contextMetrics({ used: 125, size: 100 }), { used: 125, size: 100, percent: 100, warn: true });
});
