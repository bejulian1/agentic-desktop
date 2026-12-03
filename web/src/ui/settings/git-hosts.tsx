// Innstillinger → Git → Git-leverandører: the six primary hosts, and behind a › the three extra
// ones. Self-hosted instances (Gitea / Forgejo, GitHub Enterprise, GitLab Self-Managed, Gerrit)
// are added here and saved in settings.customGitHosts. CLI status and the GitHub account are
// shown apart: an installed CLI does not mean the app is signed in.
import { createResource, createSignal, For, Show } from "solid-js";
import {
  normalizeGitHostSshHost, normalizeGitHostWebBase,
  type CustomGitHostConfig, type GitHostCatalogEntry, type GitHostId,
} from "../../../../shared/git-hosts";
import type { GitHubStatus } from "../../../../shared/protocol";
import { get } from "../../lib/api";
import { t } from "../../lib/i18n";
import { app, report, saveSettings, setSettingsOpen } from "../../state/app";
import { splitGitHostTiers } from "../../state/git-host";
import { confirmDialog } from "../dialogs";
import { GitHostIcon } from "../GitHostIcon";
import { IconChevron, IconPlus } from "../icons";
import { Select } from "../Select";
import { Group } from "./parts";
import "../../styles/git-hosts.css";

type HostOverview = GitHostCatalogEntry & { cliAvailable: boolean | null; configuredInstances: CustomGitHostConfig[] };
type CustomHostId = CustomGitHostConfig["hostId"];
const SELF_HOSTED: readonly GitHostId[] = ["gitea", "github-enterprise", "gitlab-self-managed", "gerrit"];

function newId(hostId: string): string {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${hostId}-${random}`;
}

function instanceName(custom: CustomGitHostConfig): string {
  return custom.name || custom.webBaseUrl.replace(/^https?:\/\//, "");
}

export function GitHostsSettings() {
  const [overview, { refetch }] = createResource(() => get<{ hosts: HostOverview[]; customHosts: CustomGitHostConfig[] }>("/api/git-hosts").catch(report));
  const [github] = createResource(() => get<GitHubStatus>("/api/github").catch(() => undefined));
  const customHosts = () => app.settings.customGitHosts ?? overview()?.customHosts ?? [];
  const tiers = () => splitGitHostTiers(overview()?.hosts ?? []);
  const configuredExtra = () => customHosts().filter(({ hostId }) => tiers().extra.some(({ id }) => id === hostId)).length;
  const [more, setMore] = createSignal((app.settings.customGitHosts ?? []).some(({ hostId }) => hostId !== "gitea"));

  const save = async (next: CustomGitHostConfig[]) => {
    try {
      await saveSettings({ customGitHosts: next });
      void refetch();
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  };

  const row = (host: HostOverview) => <GitHostRow host={host} customHosts={customHosts()} github={host.id === "github" ? github() : undefined} save={save} />;

  return (
    <Group title={t("Git-leverandører")}>
      <div class="git-hosts" data-testid="git-hosts">
        <p class="muted git-hosts-intro">{t("Agentic Desktop kjenner igjen repoet ut fra origin og kan knytte tråder til kodegjennomganger hos disse leverandørene. Bare GitHub har innebygd PR-oppretting; de andre åpnes i nettleseren.")}</p>
        <Show when={overview()} fallback={<p class="muted" role="status">{overview.loading ? t("Leser Git-leverandører…") : t("Kunne ikke lese Git-leverandørene.")}</p>}>
          <For each={tiers().primary}>{row}</For>
          <button type="button" class="git-hosts-more" data-testid="git-hosts-more" aria-expanded={more()} aria-controls="git-hosts-extra" onClick={() => setMore(!more())}>
            <IconChevron size={13} />
            <span>{t("Flere Git-leverandører ({count})", { count: tiers().extra.length })}</span>
            <Show when={configuredExtra()}>
              {/* The space is for the button's name: without it a screen reader says «(3)1 satt opp». */}
              {" "}<span class="pill pill-accent git-host-configured">{t("{count} satt opp", { count: configuredExtra() })}</span>
            </Show>
          </button>
          <div id="git-hosts-extra" class="git-hosts-extra" hidden={!more()}>
            <For each={tiers().extra}>{row}</For>
          </div>
        </Show>
      </div>
    </Group>
  );
}

function GitHostRow(props: { host: HostOverview; customHosts: CustomGitHostConfig[]; github?: GitHubStatus; save: (next: CustomGitHostConfig[]) => Promise<boolean> }) {
  const host = () => props.host;
  const selfHosted = () => SELF_HOSTED.includes(host().id);
  const instances = () => props.customHosts.filter(({ hostId }) => hostId === host().id);
  const [editing, setEditing] = createSignal<CustomGitHostConfig | "new" | null>(null);

  const cli = () => {
    const command = host().cliCommand;
    if (!command) return { state: "none", text: t("Ingen CLI trengs") };
    if (host().cliAvailable === true) return { state: "ok", text: t("{command} installert", { command }) };
    if (host().cliAvailable === false) return { state: "missing", text: t("{command} ikke funnet", { command }) };
    return { state: "unknown", text: t("{command}: ukjent", { command }) };
  };

  const remove = async (custom: CustomGitHostConfig) => {
    const ok = await confirmDialog({
      title: t("Fjerne {name}?", { name: instanceName(custom) }),
      text: t("Tråder som er knyttet til gjennomganger her, beholder lenken, men appen kjenner ikke lenger igjen nye lenker fra instansen."),
      confirm: t("Fjern"), danger: true,
    });
    if (ok) await props.save(props.customHosts.filter(({ id }) => id !== custom.id));
  };

  return (
    <div class="git-host-row" data-host-id={host().id} data-testid={`git-host-${host().id}`}>
      <span class="git-host-mark"><GitHostIcon host={host().icon} size={18} /></span>
      <div class="git-host-text">
        <div class="git-host-head">
          <strong>{host().name}</strong>
          <span class="muted git-host-review">{host().reviewLabel}</span>
          <Show when={selfHosted() && instances().length}>
            <span class="pill pill-accent git-host-configured">{t("{count} satt opp", { count: instances().length })}</span>
          </Show>
        </div>
        <div class="git-host-pills">
          <span class="pill">{t("{review}-lenking", { review: host().reviewShortLabel })}</span>
          <Show when={host().capabilities.webCompare}><span class="pill">{t("Sammenligning")}</span></Show>
          <Show when={host().capabilities.inAppPrCreate}><span class="pill">{t("Innebygd PR")}</span></Show>
          <Show when={host().capabilities.prStatusPolling}><span class="pill">{t("PR-status")}</span></Show>
          <Show when={selfHosted()}><span class="pill">{t("Selvdriftet")}</span></Show>
        </div>
      </div>
      <div class="git-host-status">
        <span class="git-host-badge" data-state={cli().state} title={t("Kommandolinjeverktøy")}>{cli().text}</span>
        <Show when={host().id === "github"}>
          <span class="git-host-badge" data-state={props.github?.connected ? "ok" : "missing"} title={t("Konto i Agentic Desktop")}>
            {props.github?.connected ? t("Konto: {login}", { login: props.github.login ?? t("ukjent konto") }) : t("Konto ikke tilkoblet")}
          </span>
          <button type="button" class="btn btn-small btn-ghost" onClick={() => setSettingsOpen("github")}>{t("GitHub-innstillinger")}</button>
        </Show>
      </div>
      {/* Under the whole row, not in the text column: the form and the instance rows need the width. */}
      <Show when={selfHosted()}>
        <div class="git-host-instances">
          <For each={instances()}>{(custom) =>
            <div class="git-host-instance">
              <GitHostIcon host={custom.iconVariant ?? host().icon} size={14} />
              <span class="git-host-instance-name" title={custom.webBaseUrl}>{instanceName(custom)}</span>
              <Show when={custom.name}><code class="muted">{custom.webBaseUrl.replace(/^https?:\/\//, "")}</code></Show>
              <span class="git-host-instance-actions">
                <button type="button" class="btn btn-small btn-ghost" onClick={() => setEditing(custom)}>{t("Endre")}</button>
                <button type="button" class="btn btn-small btn-quiet-danger" onClick={() => void remove(custom)}>{t("Fjern")}</button>
              </span>
            </div>
          }</For>
          <Show when={editing()} keyed fallback={
            <button type="button" class="btn btn-small git-host-add" onClick={() => setEditing("new")}><IconPlus size={13} />{t("Legg til instans")}</button>
          }>{(current) =>
            <InstanceForm
              hostId={host().id as CustomHostId}
              hostName={host().name}
              initial={current === "new" ? undefined : current}
              others={props.customHosts.filter(({ id }) => current === "new" || id !== current.id)}
              cancel={() => setEditing(null)}
              save={async (custom) => {
                const next = current === "new" ? [...props.customHosts, custom] : props.customHosts.map((item) => item.id === custom.id ? custom : item);
                if (await props.save(next)) setEditing(null);
              }}
            />
          }</Show>
        </div>
      </Show>
    </div>
  );
}

function InstanceForm(props: {
  hostId: CustomHostId; hostName: string; initial?: CustomGitHostConfig; others: CustomGitHostConfig[];
  cancel: () => void; save: (custom: CustomGitHostConfig) => Promise<void>;
}) {
  const [name, setName] = createSignal(props.initial?.name ?? "");
  const [web, setWeb] = createSignal(props.initial?.webBaseUrl ?? "");
  const [ssh, setSsh] = createSignal(props.initial?.sshHost ?? "");
  const [variant, setVariant] = createSignal<"gitea" | "forgejo">(props.initial?.iconVariant ?? "gitea");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy()) return;
    const webBaseUrl = normalizeGitHostWebBase(web());
    if (!webBaseUrl) return setError(t("Bruk en nettadresse som starter med https:// eller http://, uten innlogging, ? eller #."));
    const instance = webBaseUrl.replace(/^https?:\/\//, "");
    if (props.others.some((other) => normalizeGitHostWebBase(other.webBaseUrl)?.replace(/^https?:\/\//, "") === instance)) {
      return setError(t("Denne adressen er allerede lagt til."));
    }
    const sshHost = ssh().trim() ? normalizeGitHostSshHost(ssh()) : undefined;
    if (sshHost === null) return setError(t("Bruk et vertsnavn for SSH, eventuelt med port, som git.example.com:2222."));
    const custom: CustomGitHostConfig = {
      id: props.initial?.id ?? newId(props.hostId), hostId: props.hostId, webBaseUrl,
      ...(name().trim() ? { name: name().trim() } : {}),
      ...(sshHost ? { sshHost } : {}),
      ...(props.hostId === "gitea" ? { iconVariant: variant() } : {}),
    };
    setBusy(true);
    setError("");
    try { await props.save(custom); } finally { setBusy(false); }
  };

  return (
    <form class="git-host-form" aria-label={t("Selvdriftet {host}", { host: props.hostName })} onSubmit={submit}>
      <label><span>{t("Nettadresse")}</span>
        <input class="input" required placeholder="https://git.example.com" value={web()} maxlength="2048" disabled={busy()} onInput={(e) => { setWeb(e.currentTarget.value); setError(""); }} />
      </label>
      <label><span>{t("Navn (valgfritt)")}</span>
        <input class="input" placeholder={props.hostName} value={name()} maxlength="120" disabled={busy()} onInput={(e) => setName(e.currentTarget.value)} />
      </label>
      <label><span>{t("SSH-vert (valgfritt)")}</span>
        <input class="input" placeholder="ssh.git.example.com" value={ssh()} maxlength="260" disabled={busy()} onInput={(e) => { setSsh(e.currentTarget.value); setError(""); }} />
      </label>
      <Show when={props.hostId === "gitea"}>
        <label><span>{t("Ikon")}</span>
          <Select label={t("Ikon")} value={variant()} options={[{ value: "gitea", label: "Gitea" }, { value: "forgejo", label: "Forgejo" }]} onChange={(value) => setVariant(value as "gitea" | "forgejo")} />
        </label>
      </Show>
      <Show when={error()}><p class="field-error" role="alert">{error()}</p></Show>
      <div class="git-host-form-actions">
        <button type="button" class="btn btn-small" disabled={busy()} onClick={props.cancel}>{t("Avbryt")}</button>
        <button type="submit" class="btn btn-small btn-primary" disabled={busy() || !web().trim()}>{busy() ? t("Lagrer…") : t("Lagre")}</button>
      </div>
    </form>
  );
}
