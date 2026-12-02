import assert from "node:assert/strict";
import { test } from "node:test";
import type { DriverAvailability, DriverListing, DriverSetupStatus } from "../../shared/protocol.ts";
// The Node test compiler should not follow the auto-detect client's lazy imports into the browser app.
const {
  acpSetupFocusDriver, acpView, closeAcpView, openAcpSetup, openAcpUsage,
  recommendedWizardStep, summarizeDriverReadiness,
} = await import(new URL("../src/state/acp-views.ts", import.meta.url).href);

const capabilities: DriverListing["capabilities"] = {
  streaming: true, thinking: false, planMode: false, steer: false,
  resumeSession: false, mcpForwarding: false, multiModel: false,
};

function listing(id: string, authState: DriverAvailability["authState"] | null, kind: DriverListing["kind"] = "acp"): DriverListing {
  const agent = { id, kind, name: id, capabilities };
  return {
    ...agent,
    availability: authState === null ? null : {
      ...agent, installed: authState !== "not-installed", authState, models: [], checkedAt: 0,
    },
  };
}

function setup(nextStep: DriverSetupStatus["nextStep"], state: DriverSetupStatus["auth"]["state"]): DriverSetupStatus {
  return {
    guided: true,
    cli: { ok: nextStep !== 1, binaries: [], canManagedInstall: true, installCommand: "install-agent" },
    auth: { state, loginCommand: "agent login" },
    probe: { ok: nextStep === null, modelCount: 0 },
    nextStep,
  };
}

test("readiness counts external agents and keeps authenticated agents separate from activated ones", () => {
  const agents = [
    listing("direct", "ready", "direct"),
    listing("pi", "ready", "pi"),
    listing("custom", "ready"),
    listing("sign-in", "needs-auth"),
    listing("missing", "not-installed"),
    listing("unscanned", null),
    listing("probe-error", "error"),
  ];
  assert.deepEqual(summarizeDriverReadiness(agents, ["pi", "sign-in", "removed"]), {
    total: 6, installed: 4, ready: 2, needsAuth: 1, missing: 2, readyNotEnabled: 1,
  });
});

test("readiness honors current setup status and setup embedded in older availability responses", () => {
  const embedded = listing("login", "ready");
  embedded.availability!.setup = setup(2, "needs-auth");
  const agents = [
    { ...listing("missing-adapter", "ready"), setup: setup(1, "authenticated") },
    { ...listing("unknown-auth", "ready"), setup: setup(3, "unknown") },
    { ...listing("failed-test", "ready"), setup: setup(3, "authenticated") },
    { ...listing("authenticated", "ready"), setup: setup(3, "configured") },
    embedded,
    { ...embedded, id: "activated", setup: setup(null, "authenticated") },
  ];
  assert.deepEqual(summarizeDriverReadiness(agents, ["failed-test", "activated"]), {
    total: 6, installed: 5, ready: 2, needsAuth: 1, missing: 1, readyNotEnabled: 1,
  });
});

test("the wizard starts at discovery when no external CLI is installed", () => {
  assert.equal(recommendedWizardStep([], [], 0), 1);
  assert.equal(recommendedWizardStep([listing("direct", "ready", "direct"), listing("missing", "not-installed")], [], 2), 1);
});

test("sign-in, verification and activation take priority over adding projects", () => {
  assert.equal(recommendedWizardStep([listing("agent", "needs-auth")], ["agent"], 1), 2);
  assert.equal(recommendedWizardStep([listing("agent", "error")], ["agent"], 0), 2);
  assert.equal(recommendedWizardStep([listing("agent", "ready")], [], 0), 2);
});

test("ready users without projects are sent to projects, otherwise to the overview", () => {
  const agents = [listing("ready", "ready"), listing("missing", "not-installed")];
  assert.equal(recommendedWizardStep(agents, ["ready"], 0), 3);
  assert.equal(recommendedWizardStep(agents, ["ready"], 1), 1);
});

test("opening usage or closing the workspace view clears the setup focus", () => {
  assert.equal(acpView(), null);
  assert.equal(acpSetupFocusDriver(), undefined);
  openAcpSetup("first");
  assert.equal(acpView(), "setup");
  assert.equal(acpSetupFocusDriver(), "first");
  openAcpSetup("second");
  assert.equal(acpSetupFocusDriver(), "second");
  openAcpUsage();
  assert.equal(acpView(), "usage");
  assert.equal(acpSetupFocusDriver(), undefined);
  openAcpSetup();
  assert.equal(acpView(), "setup");
  assert.equal(acpSetupFocusDriver(), undefined);
  openAcpSetup("third");
  closeAcpView();
  assert.equal(acpView(), null);
  assert.equal(acpSetupFocusDriver(), undefined);
});
