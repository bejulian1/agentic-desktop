// Innstillinger → MCP-servere: the servers the user has added, with status, tools and the form to
// add or change one. Presets (GitHub, Playwright) only fill in the form; nothing connects until
// the user saves. Secret values are typed here and sent once; the server keeps them in the
// keyring and never sends them back, so an empty secret field means "keep what is stored".
import { createMemo, createSignal, createUniqueId, For, Index, onMount, Show } from "solid-js";
import { MCP_PRESETS, parseMcpImport, type McpImportCandidate, type McpPairView, type McpPreset, type McpServerInput, type McpServerView, type McpTestResult } from "../../../../shared/mcp";
import { report, toast } from "../../state/app";
import { createMcpServer, mcpState, reconnectMcpServer, refreshMcp, removeMcpServer, testMcpServer, updateMcpServer } from "../../state/mcp";
import { confirmDialog } from "../dialogs";
import { IconCheck, IconClose, IconPlus, IconTrash, IconWarn } from "../icons";
import { permissionLabel } from "../PermissionPicker";
import { SecretInput } from "../SecretInput";
import { Group, Page, Rich, Row, Segmented } from "./parts";
import "../../styles/mcp.css";

import { lookupMessage, plural, t } from "../../lib/i18n";
interface PairDraft {
  name: string;
  value: string;
  secret: boolean;
  set: boolean; // a secret is already stored under this name
}

interface Draft {
  id: string | null; // null for a new server
  preset?: McpPreset["id"];
  hint?: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string; // one per line
  env: PairDraft[];
  url: string;
  headers: PairDraft[];
  code: boolean;
  chat: boolean;
  approval: "ask" | "auto";
  timeoutSeconds: string;
}

// A function, so the labels follow the active language.
const statusLabel = (status: McpServerView["status"]): string => ({ disabled: t("Av"), connecting: t("Kobler til"), connected: t("Tilkoblet"), error: t("Feil") })[status];

function fromPreset(preset: McpPreset): Draft {
  const s = preset.server;
  const pairs = (list: McpServerInput["env"]) => (list ?? []).map((p) => ({ name: p.name, value: p.value ?? "", secret: p.secret, set: false }));
  return {
    id: null, preset: preset.id, hint: preset.hint, name: s.name, transport: s.transport, command: s.command ?? "", args: (s.args ?? []).join("\n"),
    env: pairs(s.env), url: s.url ?? "", headers: pairs(s.headers), code: s.code ?? true, chat: s.chat ?? false, approval: s.approval ?? "ask", timeoutSeconds: "120",
  };
}

function fromServer(server: McpServerView): Draft {
  const pairs = (list: McpPairView[]) => list.map((p) => ({ name: p.name, value: p.value, secret: p.secret, set: p.set }));
  return {
    id: server.id, name: server.name, transport: server.transport, command: server.command, args: server.args.join("\n"), env: pairs(server.env),
    url: server.url, headers: pairs(server.headers), code: server.code, chat: server.chat, approval: server.approval, timeoutSeconds: String(server.timeoutSeconds),
  };
}

function toInput(draft: Draft): McpServerInput {
  const pairs = (list: PairDraft[]) => list.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), secret: p.secret, ...(p.value ? { value: p.value } : {}) }));
  return {
    name: draft.name.trim(),
    transport: draft.transport,
    ...(draft.transport === "stdio"
      ? { command: draft.command.trim(), args: draft.args.split("\n").map((a) => a.trim()).filter(Boolean), env: pairs(draft.env) }
      : { url: draft.url.trim(), headers: pairs(draft.headers) }),
    code: draft.code,
    chat: draft.chat,
    approval: draft.approval,
    timeoutSeconds: Number(draft.timeoutSeconds) || 120,
  };
}

export function McpPage() {
  const [draft, setDraft] = createSignal<Draft | null>(null);
  onMount(() => void refreshMcp().catch(report));
  const capped = () => {
    const s = mcpState();
    return s.capped.code || s.capped.chat;
  };
  const capText = () => {
    const s = mcpState();
    const values = { limit: s.limit, code: s.offered.code, chat: s.offered.chat };
    if (s.capped.code && s.capped.chat) return t("En tur får høyst {limit} MCP-verktøy. Kode får {code} og Chat får {chat}, og resten er utelatt. Slå av verktøy du ikke trenger, så får modellen dem som gjenstår.", values);
    if (s.capped.code) return t("En tur får høyst {limit} MCP-verktøy. Kode får {code}, og resten er utelatt. Slå av verktøy du ikke trenger, så får modellen dem som gjenstår.", values);
    return t("En tur får høyst {limit} MCP-verktøy. Chat får {chat}, og resten er utelatt. Slå av verktøy du ikke trenger, så får modellen dem som gjenstår.", values);
  };
  const [importing, setImporting] = createSignal(false);
  let importButton: HTMLButtonElement | undefined;
  const closeImport = () => {
    setImporting(false);
    requestAnimationFrame(() => importButton?.focus({ preventScroll: true }));
  };
  return (
    <Page title={t("MCP-servere")} intro={t("Koble modellen til verktøy fra MCP-servere, for eksempel GitHub eller en nettleser med Playwright. Verktøyene brukes gjennom de vanlige godkjenningene.")}>
      <Show when={capped()}>
        <p class="settings-intro mcp-cap" role="status">
          {capText()}
        </p>
      </Show>
      <Group title={t("Legg til server")}>
        <Row label={t("Velg et utgangspunkt")} text={t("Skjemaet fylles ut. Ingenting kobles til før du lagrer.")}>
          <div class="mcp-presets">
            <For each={MCP_PRESETS}>
              {(preset) => <button type="button" class="btn btn-small" onClick={() => setDraft(fromPreset(preset))}><Show when={preset.id === "custom"}><IconPlus size={13} /></Show>{lookupMessage(preset.label)}</button>}
            </For>
          </div>
        </Row>
        <Row label={t("Importer fra JSON")} text={t("Lim inn en .mcp.json eller mcpServers fra et annet program, eller velg filen. Du ser serverne før noe lagres.")}>
          <button type="button" ref={importButton} class="btn btn-small" aria-expanded={importing()} data-testid="mcp-import-open" onClick={() => setImporting(!importing())}>{t("Importer fra JSON")}</button>
        </Row>
        <Show when={importing()}>
          <div class="setting setting-block"><ImportPanel onDone={closeImport} /></div>
        </Show>
        {/* Keyed: choosing another preset while the form is open makes a new form with its values. */}
        <Show when={draft()?.id === null ? draft() : undefined} keyed>
          {(d) => <div class="setting setting-block"><ServerForm draft={d} onDone={() => setDraft(null)} /></div>}
        </Show>
      </Group>
      <Group title={t("Servere")}>
        <Show when={mcpState().servers.length} fallback={<Row label={t("Ingen MCP-servere ennå")} text={t("Legg til en over. Modellen får verktøyene i Kode, og i Chat hvis du slår det på.")} />}>
          <div class="mcp-list">
            <For each={mcpState().servers}>{(server) => <ServerCard server={server} editing={draft()?.id === server.id} onEdit={(open) => setDraft(open ? fromServer(server) : null)} draft={draft()} onDone={() => setDraft(null)} />}</For>
          </div>
        </Show>
      </Group>
      <McpGuide />
    </Page>
  );
}

function ServerCard(props: { server: McpServerView; editing: boolean; draft: Draft | null; onEdit: (open: boolean) => void; onDone: () => void }) {
  const server = () => props.server;
  const [busy, setBusy] = createSignal(false);
  const act = async (work: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    try {
      await work();
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  };
  // A stored entry the server could not read: shown in error and off, with only Rediger and Slett.
  // It cannot be switched on or reconnected (409) until it is saved again from the form.
  const broken = () => server().status === "error" && !server().enabled;
  const where = () => (server().transport === "stdio" ? [server().command, ...server().args].join(" ") : server().url);
  const modes = () => (server().code && server().chat ? t("Kode og Chat") : server().code ? t("Kode") : server().chat ? t("Chat") : t("ingen modus"));
  // Switches are never disabled while saving (a disabled control loses the keyboard focus), and
  // go back to the stored value when the change fails.
  const flip = (box: HTMLInputElement, stored: () => boolean, work: () => Promise<unknown>) => void work().catch((err) => {
    box.checked = stored();
    report(err);
  });
  const toggleTool = (box: HTMLInputElement, name: string) => {
    const off = new Set(server().disabledTools);
    if (box.checked) off.delete(name);
    else off.add(name);
    flip(box, () => !server().disabledTools.includes(name), () => updateMcpServer(server().id, { disabledTools: [...off] }));
  };
  const remove = async () => {
    const ok = await confirmDialog({ title: t("Slette {name}?", { name: server().name }), text: t("Serveren stoppes, og hemmelighetene som hører til den fjernes fra nøkkelringen. Dette kan ikke angres."), confirm: t("Slett"), danger: true });
    if (ok) void act(() => removeMcpServer(server().id));
  };
  return (
    <div class="card mcp-server" data-status={server().status}>
      <div class="card-head">
        <span class="mcp-dot" data-status={server().status} role="img" aria-label={statusLabel(server().status)} title={statusLabel(server().status)} />
        <div class="card-title">
          <strong>{server().name}</strong>
          <span class="muted">
            {[
              server().transport === "stdio" ? "stdio" : "HTTP",
              server().status === "connected" ? plural(server().tools.length, "{count} verktøy", "{count} verktøy") : statusLabel(server().status),
              modes(),
              server().approval === "auto" ? t("kjører uten å spørre") : "",
            ].filter(Boolean).join(" · ")}
          </span>
          <Show when={where()}><span class="muted mcp-where"><code>{where()}</code></span></Show>
          <Show when={server().slug}>
            <span class="muted mcp-slug"><Rich text={t("Kortnavn: {slug} · i hooks: {pattern}")} parts={{ slug: <code>{server().slug}</code>, pattern: <code>{`mcp__${server().slug}__*`}</code> }} /></span>
          </Show>
        </div>
        <div class="provider-actions">
          <Show when={!broken()}>
          <input type="checkbox" role="switch" class="switch" aria-label={t("Bruk {name}", { name: server().name })} checked={server().enabled} onChange={(e) => { const box = e.currentTarget; flip(box, () => server().enabled, () => updateMcpServer(server().id, { enabled: box.checked })); }} />
          </Show>
          <Show when={server().enabled}>
            <button type="button" class="btn btn-small" disabled={busy() || server().status === "connecting"} onClick={() => void act(() => reconnectMcpServer(server().id))}>{t("Koble til på nytt")}</button>
          </Show>
          <button type="button" class="btn btn-small btn-quiet" aria-expanded={props.editing} onClick={() => props.onEdit(!props.editing)}>{t("Rediger")}</button>
          <button type="button" class="btn btn-small btn-quiet" aria-label={t("Slett {name}", { name: server().name })} disabled={busy()} onClick={() => void remove()}><IconTrash size={13} /></button>
        </div>
      </div>
      <Show when={server().message}>
        <p class="test-result" classList={{ bad: server().status === "error", "mcp-message": server().status !== "error" }} role={server().status === "error" ? "alert" : "status"}>{server().message}</p>
      </Show>
      <Show when={server().stderr}>
        <details class="mcp-details">
          <summary>{t("Utdata fra serveren (stderr)")}</summary>
          <pre class="code-view">{server().stderr}</pre>
        </details>
      </Show>
      <Show when={props.editing && props.draft}>
        <div class="provider-edit"><ServerForm draft={props.draft!} onDone={props.onDone} /></div>
      </Show>
      <Show when={server().tools.length}>
        <details class="mcp-details">
          <summary>{t("Verktøy ({on} av {total} på)", { on: server().tools.filter((tool) => tool.enabled).length, total: server().tools.length })}</summary>
          <ul class="model-list" aria-label={t("Verktøy fra {name}", { name: server().name })}>
            <For each={server().tools}>
              {(tool) => {
                const left = () => tool.enabled && ((server().code && !tool.offered.code) || (server().chat && !tool.offered.chat));
                return (
                  <li class="model-row mcp-tool">
                    <label class="field-check">
                      <input type="checkbox" role="switch" class="switch" checked={tool.enabled} onChange={(e) => toggleTool(e.currentTarget, tool.name)} />
                      <span class="field-check-text">
                        <span>{tool.title ?? tool.name} <code class="model-id">{tool.exposed}</code><Show when={left()}> <span class="key-tag">{t("Over grensen")}</span></Show></span>
                        <Show when={tool.description}><span class="muted">{tool.description}</span></Show>
                      </span>
                    </label>
                  </li>
                );
              }}
            </For>
          </ul>
        </details>
      </Show>
    </div>
  );
}

function PairList(props: { label: string; kind: "env" | "header"; pairs: PairDraft[]; onChange: (pairs: PairDraft[]) => void }) {
  const update = (i: number, patch: Partial<PairDraft>) => props.onChange(props.pairs.map((p, k) => (k === i ? { ...p, ...patch } : p)));
  return (
    <div class="field" role="group" aria-label={props.label}>
      <span aria-hidden="true">{props.label}</span>
      <For each={props.pairs}>
        {(pair, i) => (
          <div class="field-row mcp-pair">
            <input class="input" aria-label={props.kind === "env" ? t("Navn på miljøvariabel") : t("Navn på header")} value={pair.name} placeholder={props.kind === "env" ? t("NAVN") : t("Header-navn")} spellcheck={false} onInput={(e) => update(i(), { name: e.currentTarget.value })} />
            <Show when={pair.secret} fallback={<input class="input" aria-label={pair.name ? t("Verdi for {name}", { name: pair.name }) : props.kind === "env" ? t("Verdi for variabelen") : t("Verdi for headeren")} value={pair.value} spellcheck={false} onInput={(e) => update(i(), { value: e.currentTarget.value })} />}>
              <SecretInput
                label={pair.name ? t("Verdi for {name}", { name: pair.name }) : t("Verdi for hemmeligheten")}
                value={pair.value}
                onInput={(value) => update(i(), { value })}
                placeholder={pair.set ? t("Lagret. Skriv for å bytte.") : pair.name.toLowerCase() === "authorization" ? "Bearer <token>" : t("Lagres i nøkkelringen")}
              />
            </Show>
            <label class="mcp-secret"><input type="checkbox" checked={pair.secret} onChange={(e) => update(i(), { secret: e.currentTarget.checked })} /> {t("Hemmelig")}</label>
            <button type="button" class="btn btn-small btn-quiet" aria-label={pair.name ? t("Fjern {name}", { name: pair.name }) : t("Fjern raden")} onClick={() => props.onChange(props.pairs.filter((_, k) => k !== i()))}><IconTrash size={13} /></button>
          </div>
        )}
      </For>
      <div><button type="button" class="btn btn-small" onClick={() => props.onChange([...props.pairs, { name: "", value: "", secret: props.kind === "header", set: false }])}><IconPlus size={13} />{props.kind === "env" ? t("Legg til variabel") : t("Legg til header")}</button></div>
    </div>
  );
}

function ServerForm(props: { draft: Draft; onDone: () => void }) {
  const [draft, setDraft] = createSignal<Draft>(structuredClone(props.draft));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [testing, setTesting] = createSignal(false);
  const [result, setResult] = createSignal<McpTestResult | null>(null);
  // A changed field makes an earlier test result stale, so it goes.
  const set = (patch: Partial<Draft>) => { setDraft({ ...draft(), ...patch }); setResult(null); };
  let testRun = 0;
  const test = async () => {
    if (testing()) return;
    const run = ++testRun;
    setTesting(true);
    setError("");
    setResult(null);
    try {
      const d = draft();
      const outcome = await testMcpServer({ ...toInput(d), ...(d.id ? { serverId: d.id } : {}) });
      if (run === testRun) setResult(outcome);
    } catch (err) {
      if (run === testRun) setError((err as Error).message);
    } finally {
      if (run === testRun) setTesting(false);
    }
  };
  // Explicit for/id pairs, so every field is named by its visible label, not its placeholder.
  const uid = createUniqueId();
  const ids = { name: `${uid}-name`, url: `${uid}-url`, command: `${uid}-command`, args: `${uid}-args`, timeout: `${uid}-timeout` };
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      const d = draft();
      if (d.id) await updateMcpServer(d.id, toInput(d));
      else await createMcpServer(toInput(d));
      props.onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="form" onSubmit={submit} aria-label={t("MCP-server")}>
      <Show when={draft().hint}><p class="muted">{lookupMessage(draft().hint)}</p></Show>
      <div class="field"><label for={ids.name}>{t("Navn")}</label><input id={ids.name} class="input" required maxLength={60} value={draft().name} onInput={(e) => set({ name: e.currentTarget.value })} placeholder={t("Min server")} /></div>
      <div class="field"><span>{t("Tilkobling")}</span>
        <Segmented label={t("Tilkobling")} value={draft().transport} options={[{ value: "stdio", label: t("Kommando (stdio)") }, { value: "http", label: t("Adresse (HTTP)") }]} onChange={(transport) => set({ transport })} />
      </div>
      <Show
        when={draft().transport === "stdio"}
        fallback={
          <>
            <div class="field"><label for={ids.url}>{t("Adresse")}</label><input id={ids.url} class="input" aria-describedby={`${ids.url}-hint`} value={draft().url} onInput={(e) => set({ url: e.currentTarget.value })} placeholder="https://api.githubcopilot.com/mcp/" spellcheck={false} />
              <span id={`${ids.url}-hint`} class="muted small">{t("Legg hemmeligheter i en hemmelig header, ikke i adressen. Adressen lagres og vises i klartekst.")}</span>
            </div>
            <PairList label={t("HTTP-hoder")} kind="header" pairs={draft().headers} onChange={(headers) => set({ headers })} />
          </>
        }
      >
        <div class="field"><label for={ids.command}>{t("Kommando")}</label><input id={ids.command} class="input" value={draft().command} onInput={(e) => set({ command: e.currentTarget.value })} placeholder="npx" spellcheck={false} /></div>
        <div class="field"><label for={ids.args}>{t("Argumenter, ett per linje")}</label><textarea id={ids.args} class="input code-input mcp-args" rows={4} value={draft().args} onInput={(e) => set({ args: e.currentTarget.value })} spellcheck={false} /></div>
        <PairList label={t("Miljøvariabler")} kind="env" pairs={draft().env} onChange={(env) => set({ env })} />
      </Show>
      <label class="field-check">
        <input type="checkbox" role="switch" class="switch" checked={draft().code} onChange={(e) => set({ code: e.currentTarget.checked })} />
        <span class="field-check-text"><span>{t("Bruk i Kode")}</span><span class="muted">{t("Spør før hvert kall i modusene «Spør» og «Godta redigeringer», med «Tillat alltid» per verktøy.")}</span></span>
      </label>
      <label class="field-check">
        <input type="checkbox" role="switch" class="switch" checked={draft().chat} onChange={(e) => set({ chat: e.currentTarget.checked })} />
        <span class="field-check-text"><span>{t("Bruk i Chat")}</span><span class="muted">{t("Chat spør før hvert kall, eller for resten av samtalen.")}</span></span>
      </label>
      <div class="field"><span>{t("Godkjenning")}</span>
        <Segmented label={t("Godkjenning")} value={draft().approval} options={[{ value: "ask", label: t("Spør") }, { value: "auto", label: t("Automatisk") }]} onChange={(approval) => set({ approval })} />
        <Show when={draft().approval === "auto"}><span class="muted">{t("Verktøyene kjører uten å spørre, også i Chat. Bruk det bare for servere du stoler på.")}</span></Show>
      </div>
      <div class="field"><label for={ids.timeout}>{t("Tidsgrense per kall (sekunder)")}</label><input id={ids.timeout} class="input" inputmode="numeric" value={draft().timeoutSeconds} onInput={(e) => set({ timeoutSeconds: e.currentTarget.value })} /></div>
      <Show when={error()}><p class="test-result bad" role="alert">{error()}</p></Show>
      <Show when={testing()}><p class="mcp-test-running" role="status"><span class="spinner" />{t("Tester tilkoblingen: initialize og tools/list …")}</p></Show>
      <Show when={result()}>{(outcome) => <TestResultBox result={outcome()} />}</Show>
      <div class="form-actions">
        <button type="button" class="btn" onClick={props.onDone}>{t("Avbryt")}</button>
        <button type="button" class="btn" data-testid="mcp-test" disabled={testing() || busy()} title={t("Kobler til én gang med verdiene i skjemaet og viser verktøyene. Ingenting lagres.")} onClick={() => void test()}>{testing() ? t("Tester…") : t("Test tilkobling")}</button>
        <button type="submit" class="btn btn-primary" disabled={busy()}>{busy() ? t("Lagrer…") : draft().id ? t("Lagre") : t("Lagre og koble til")}</button>
      </div>
    </form>
  );
}

// The answer from Test tilkobling: status, what the server said about itself, and its tools.
function TestResultBox(props: { result: McpTestResult }) {
  const r = () => props.result;
  return (
    <div class="mcp-test" classList={{ ok: r().ok, bad: !r().ok }} role={r().ok ? "status" : "alert"} data-testid="mcp-test-result">
      <div class="mcp-test-head">
        <span class="mcp-test-icon" aria-hidden="true">{r().ok ? <IconCheck size={14} /> : <IconWarn size={14} />}</span>
        <strong>{r().ok ? t("Tilkoblingen virker") : t("Tilkoblingen feilet")}</strong>
        <span class="muted">{t("{ms} ms", { ms: r().ms })}</span>
      </div>
      <Show when={r().ok}>
        <dl class="mcp-test-facts">
          <Show when={r().serverName}><div><dt>{t("Server")}</dt><dd>{r().serverName}<Show when={r().serverVersion}> <span class="muted">{r().serverVersion}</span></Show></dd></div></Show>
          <Show when={r().protocolVersion}><div><dt>{t("MCP-versjon")}</dt><dd><code>{r().protocolVersion}</code></dd></div></Show>
          <div><dt>{t("Verktøy")}</dt><dd>{plural(r().tools.length, "{count} verktøy", "{count} verktøy")}</dd></div>
        </dl>
        <Show when={r().tools.length} fallback={<p class="muted">{t("Serveren svarte, men har ingen verktøy.")}</p>}>
          <details class="mcp-details" open>
            <summary>{t("Verktøy serveren tilbyr")}</summary>
            <ul class="mcp-test-tools" aria-label={t("Verktøy serveren tilbyr")}>
              <For each={r().tools}>{(tool) => (
                <li><code>{tool.name}</code><Show when={tool.title && tool.title !== tool.name}> <span>{tool.title}</span></Show><Show when={tool.description}><span class="muted">{tool.description}</span></Show></li>
              )}</For>
            </ul>
          </details>
        </Show>
      </Show>
      <Show when={!r().ok && r().error}><p class="mcp-test-error">{r().error}</p></Show>
      <Show when={r().stderr}>
        <details class="mcp-details">
          <summary>{t("Utdata fra serveren (stderr)")}</summary>
          <pre class="code-view">{r().stderr}</pre>
        </details>
      </Show>
    </div>
  );
}

// Importer fra JSON: paste or open a .mcp.json, check the servers, then add the chosen ones.
interface ImportRow {
  key: number;
  include: boolean;
  candidate: McpImportCandidate;
  name: string;
  pairs: Array<{ name: string; value: string; secret: boolean }>;
  failed?: string;
}

function ImportPanel(props: { onDone: () => void }) {
  const [text, setText] = createSignal("");
  const [rows, setRows] = createSignal<ImportRow[]>([]);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const uid = createUniqueId();
  let fileInput!: HTMLInputElement;
  const read = (value: string) => {
    setText(value);
    if (!value.trim()) { setRows([]); setError(""); return; }
    const parsed = parseMcpImport(value);
    setError(parsed.error ? lookupMessage(parsed.error) : "");
    setRows(parsed.servers.map((candidate, key) => {
      const input = candidate.input;
      const pairs = (input.transport === "http" ? input.headers : input.env) ?? [];
      return { key, include: !candidate.error, candidate, name: input.name, pairs: pairs.map((p) => ({ name: p.name, value: p.value ?? "", secret: p.secret })) };
    }));
  };
  const openFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 512 * 1024) return setError(t("Filen er for stor. Maks 512 kB."));
    read(await file.text());
  };
  // Compute every final name once in O(N), against saved servers and earlier checked rows.
  const finalNames = createMemo(() => {
    const taken = new Set(mcpState().servers.map((s) => s.name.toLocaleLowerCase()));
    const resolved = new Map<number, string>();
    for (const row of rows()) {
      const trimmed = row.name.trim().slice(0, 60) || "server";
      let name = trimmed;
      if (taken.has(name.toLocaleLowerCase())) {
        for (let n = 2; ; n++) {
          const suffix = ` (${n})`;
          const candidate = `${trimmed.slice(0, Math.max(1, 60 - suffix.length))}${suffix}`;
          if (!taken.has(candidate.toLocaleLowerCase())) { name = candidate; break; }
        }
      }
      resolved.set(row.key, name);
      if (row.include && !row.candidate.error) taken.add(name.toLocaleLowerCase());
    }
    return resolved;
  });
  const finalName = (row: ImportRow): string => finalNames().get(row.key) ?? (row.name.trim().slice(0, 60) || "server");
  const chosen = createMemo(() => rows().filter((row) => row.include && !row.candidate.error));
  const update = (key: number, patch: Partial<ImportRow>) => setRows(rows().map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const run = async () => {
    if (busy() || !chosen().length) return;
    setBusy(true);
    let added = 0;
    for (const row of chosen()) {
      const input = row.candidate.input;
      const pairs = row.pairs.map((p) => ({ name: p.name, secret: p.secret, ...(p.value ? { value: p.value } : {}) }));
      try {
        await createMcpServer({ ...input, name: finalName(row), ...(input.transport === "http" ? { headers: pairs } : { env: pairs }) });
        added++;
        update(row.key, { include: false, failed: undefined });
      } catch (err) {
        update(row.key, { failed: (err as Error).message });
      }
    }
    setBusy(false);
    if (added) toast(plural(added, "La til {count} MCP-server.", "La til {count} MCP-servere."), "info");
    if (!rows().some((row) => row.failed)) props.onDone();
  };
  return (
    <div class="form mcp-import" role="region" aria-label={t("Importer fra JSON")} data-testid="mcp-import">
      <div class="field">
        <label for={`${uid}-json`}>{t("JSON")}</label>
        <textarea id={`${uid}-json`} class="input code-input mcp-args mcp-import-text" rows={6} spellcheck={false} value={text()} placeholder={'{ "mcpServers": { "navn": { "command": "npx", "args": ["-y", "pakke"] } } }'} onInput={(e) => read(e.currentTarget.value)} />
        <span class="muted small">{t("Støtter mcpServers (Claude, Cursor), servers (VS Code), en liste eller ett serverobjekt. Navn som ligner hemmeligheter (TOKEN, KEY, SECRET, PASSWORD, AUTH, PAT) merkes som hemmelige og lagres i nøkkelringen.")}</span>
      </div>
      <div class="mcp-import-file">
        <input ref={fileInput} type="file" class="composer-file" tabindex="-1" aria-hidden="true" accept=".json,application/json" data-testid="mcp-import-file" onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; void openFile(file); }} />
        <button type="button" class="btn btn-small" onClick={() => fileInput.click()}>{t("Velg .mcp.json-fil…")}</button>
      </div>
      <Show when={error()}><p class="test-result bad" role="alert">{error()}</p></Show>
      <Show when={rows().length}>
        <ul class="mcp-import-list" aria-label={t("Servere som kan importeres")}>
          <Index each={rows()}>{(row) => {
            const input = () => row().candidate.input;
            const renamed = () => finalName(row()) !== row().name.trim();
            return (
              <li class="mcp-import-row" classList={{ invalid: !!row().candidate.error }} data-testid="mcp-import-row">
                <div class="mcp-import-head">
                  <input type="checkbox" aria-label={t("Importer {name}", { name: row().name })} checked={row().include} disabled={!!row().candidate.error} onChange={(e) => update(row().key, { include: e.currentTarget.checked })} />
                  <input class="input mcp-import-name" aria-label={t("Navn på serveren")} value={row().name} maxLength={60} onInput={(e) => update(row().key, { name: e.currentTarget.value })} />
                  <span class="key-tag">{input().transport === "http" ? "HTTP" : "stdio"}</span>
                </div>
                <code class="mcp-import-where">{input().transport === "http" ? input().url : [input().command, ...(input().args ?? [])].join(" ")}</code>
                <Show when={row().include && renamed()}><span class="muted small">{t("Navnet finnes fra før, så serveren heter {name}.", { name: finalName(row()) })}</span></Show>
                <Show when={row().pairs.length}>
                  <ul class="mcp-import-pairs" aria-label={input().transport === "http" ? t("HTTP-hoder") : t("Miljøvariabler")}>
                    <Index each={row().pairs}>{(pair, i) => (
                      <li>
                        <code>{pair().name}</code>
                        <span class="muted">{pair().secret ? (pair().value ? t("skjult verdi") : t("uten verdi, skriv den inn etterpå")) : pair().value}</span>
                        <label class="mcp-secret"><input type="checkbox" aria-label={pair().name ? `${t("Hemmelig")}: ${pair().name}` : t("Hemmelig")} checked={pair().secret} onChange={(e) => update(row().key, { pairs: row().pairs.map((p, k) => (k === i ? { ...p, secret: e.currentTarget.checked } : p)) })} /> {t("Hemmelig")}</label>
                      </li>
                    )}</Index>
                  </ul>
                </Show>
                <Show when={row().candidate.error}><p class="test-result bad">{lookupMessage(row().candidate.error)}</p></Show>
                <Show when={row().failed}><p class="test-result bad" role="alert">{row().failed}</p></Show>
              </li>
            );
          }}</Index>
        </ul>
      </Show>
      <div class="form-actions">
        <button type="button" class="btn" onClick={props.onDone}><IconClose size={13} />{t("Lukk")}</button>
        <button type="button" class="btn btn-primary" data-testid="mcp-import-run" disabled={busy() || !chosen().length} onClick={() => void run()}>
          {busy() ? t("Importerer…") : plural(chosen().length, "Importer {count} server", "Importer {count} servere")}
        </button>
      </div>
    </div>
  );
}

// How MCP works here: the transports, where secrets go, and what each permission mode means for
// MCP tools. Static text, kept short enough to scan.
function McpGuide() {
  return (
    <Group title={t("Slik fungerer MCP her")}>
      <div class="mcp-guide" data-testid="mcp-guide">
        <section aria-labelledby="mcp-guide-transport">
          <h3 id="mcp-guide-transport">{t("Transportstøtte")}</h3>
          <dl>
            <div><dt><code>stdio</code> · {t("lokal prosess")}</dt><dd>{t("Appen starter kommandoen på denne maskinen og snakker MCP over stdin og stdout. Hele prosessgruppen stoppes når serveren slås av, slettes eller appen lukkes.")}</dd></div>
            <div><dt>{t("Streamable HTTP")}</dt><dd>{t("Appen gjør initialize og tools/list mot adressen, holder sesjons-ID-en (Mcp-Session-Id) og henter verktøylisten på nytt når serveren sender tools/list_changed. Bare https, eller http til denne maskinen. Den eldre SSE-transporten støttes ikke.")}</dd></div>
            <div><dt>{t("Hemmeligheter")}</dt><dd>{t("Verdier merket Hemmelig lagres i nøkkelringen, aldri i databasen, og sendes aldri tilbake til skjermen. De skjules også i feilmeldinger og stderr.")}</dd></div>
          </dl>
        </section>
        <section aria-labelledby="mcp-guide-permission">
          <h3 id="mcp-guide-permission">{t("Tillatelsesmodus for MCP-verktøy")}</h3>
          <dl>
            <div><dt>{permissionLabel("ask")} · {t("Kode")}</dt><dd>{t("Spør før hvert MCP-kall. «Tillat alltid» gjelder ett verktøy i prosjektet.")}</dd></div>
            <div><dt>{permissionLabel("accept-edits")} · {t("Kode")}</dt><dd>{t("MCP-verktøy regnes som kommandoer, ikke filendringer, så appen spør fortsatt før hvert kall.")}</dd></div>
            <div><dt>{permissionLabel("full")} · {t("Kode")}</dt><dd>{t("MCP-verktøy kjører uten å spørre.")}</dd></div>
            <div><dt>{t("Chat")}</dt><dd>{t("Chat har ingen tillatelsesmodus: den spør før hvert kall, eller én gang for resten av samtalen.")}</dd></div>
            <div><dt>{t("Automatisk")} · {t("servervalg")}</dt><dd>{t("Verktøyene fra denne serveren kjører uten å spørre i alle moduser, også i Chat. Bruk det bare for servere du stoler på.")}</dd></div>
          </dl>
          <p class="muted small">{t("Hint fra serveren, som readOnlyHint, brukes aldri til å hoppe over en godkjenning.")}</p>
        </section>
      </div>
    </Group>
  );
}
