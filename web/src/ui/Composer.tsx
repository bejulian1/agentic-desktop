// The message field. The textarea is uncontrolled, so typing costs what typing costs in a plain
// textarea: nothing reactive runs on a keystroke unless the word under the caret starts with / or @.
import { lookupMessage, t } from "../lib/i18n";
import { Dictation } from './Dictation';
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ApiError, del, get, patch, post } from "../lib/api";
import { on as onSocket, onOpen } from "../lib/socket";
import type { Attachment, AttachmentRef, BusyMessages, CommandInfo, ContextUsage, MentionItem, QueueSnapshot, ReasoningEffort, Thread } from "../../../shared/protocol";
import { CHAT_PERSONALITIES, chatPersonalityId, effortSteps, MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_TEXT_UPLOAD_BYTES, PERSONALITIES } from "../../../shared/protocol";
import { composerLarge, composerSimple, composerTriggers } from "../state/workspace-look";
import { untitled } from "../state/app";
import { app, effectiveProjectOrder, scopeOf, codeScope, modelDisplayName, modelFor, modelName, report, setApp, setMode, mode, projectId as selectedProjectId, setProjectId, setSettingsOpen, sortedProjects, setFolderPickerOpen, settingsOpen, toast } from "../state/app";
import { actions, forkThread } from "../state/actions";
import { createModelComparison, sendComparison } from "../state/compare-models";
import { gridFor, MAX_PANES } from "../state/grid";
import { createThreadFor, newChatIn, newThreadIn, openThread } from "../state/navigate";
import { peekModel } from "../state/thread-model";
import { draftPaneModels, setDraftPaneModel, pendingModelSelection, selectThreadModel } from "../state/thread-model-selection";
import { showPanel } from "../state/panel";
import { revertLastTurn, startPlaytest, stopPlaytest, openVscode } from "../state/project-actions";
import { formatCost, formatTokens } from "../lib/format";
import {
  IconFile, IconFolder, IconBranch, IconSend, IconStop, IconCode, IconSpark, IconClose, IconTerminal, IconCheck, IconList, IconPlus,
  IconLaptop, IconBolt, IconSearch, IconImage, IconReset, IconBack, IconSliders,
  IconNewThread, IconBrain, IconInfo, IconTarget, IconBook, IconArchive, IconHelp, IconChat, IconPlay, IconUndo, IconEye, IconUsers, IconSplitRight,
  IconMonitor, IconWarn, IconDots, IconPencil, IconTrash, IconPaperclip, IconArrowUp, IconChevronUp, IconQuote, IconFolderOpen,
} from "./icons";
import { GoalLine } from "./Goal";
import { ChatToolButton, useChatTools } from "./ChatToolMenu";
import { ContextMenu, type MenuAnchor, type MenuEntry } from "./ContextMenu";
import "../styles/queue.css";
import { Popover } from "./Popover";
import { PermissionChoices, permissionIcon, permissionLabel } from "./PermissionPicker";
import { LinkedPrChip } from "./LinkedPrChip";
import { IconWorktree } from "./icons";
import { ModelMenu } from "./ModelMenu";
import { ComposerFavorites } from "./ComposerFavorites";
import { ProviderIcon } from "./ProviderIcon";
import "../styles/permissions.css";
import "../styles/composer-t3.css";
import "../styles/handoff-agents.css";
import { ProjectGlyph } from "./ProjectGlyph";
import { AttachmentChip, imageUrl, showImage } from "./rows";
import { FolderMissingBar } from "./FolderMissingBar";
import { gitInfo, loadGitInfo } from "../state/home";
import { displayKeys } from "../state/shortcuts";
import { registerChatPersonality } from "../state/chat-personality";
import { composerDeliveries, deliverToComposer, parseCodeCitation, setComposerDeliveries, withCitations } from "../state/composer-delivery";
import { beginNavigation, chatProjectPageId, currentNavigationGeneration, openPalette, openedFileContext } from "../state/nav";
import { closeProjectPicker, useProjectPicker } from "../state/project-picker";
import { openGitWorkspace } from "./dialog-state";
import { ProjectEnvironmentPicker } from "./ProjectEnvironmentPicker";
import { editChatProject } from "./chat-projects";
import { COMMAND_GROUPS, commandGroup, commandUnavailable, visibleCommands } from "../../../shared/slash-commands";
import { codeSlashActions } from "./slash-code";
import { threadSlashActions } from "./slash-thread";
import { babysit } from "./babysit";
import { CommandList, InlineCopy } from "./CommandList";
import type { ConversationTools } from "./Conversation";
import { openArtifacts } from "../state/artifacts";
import { startTemporaryChat } from "./ChatTools";
import { BtwPanel, createBtwController } from "./BtwPanel";
import { STATE_LABEL, threadState } from "../state/thread-status";
import "../styles/project-picker.css";
import { radioKeys, radioTabIndex } from "./radio-keys";
export { deliverToComposer, type ComposerDelivery } from "../state/composer-delivery";
export { openProjectPicker } from "../state/project-picker";

type Menu =
  | { kind: "command"; query: string; start: number; end: number }
  | { kind: "skill"; query: string; start: number; end: number }
  | { kind: "mention"; query: string; start: number; end: number }
  | { kind: "shell"; query: string };

interface Picker {
  title: string;
  items: Array<{ id: string; label: string; detail?: string; selected?: boolean }>;
  pick: (id: string) => void;
}

interface InfoCard {
  title: string;
  link?: { url: string; label: string };
  rows?: Array<[string, string]>;
  text?: string;
}

export const EFFORTS: Array<{ id: ReasoningEffort; label: string }> = [
  { id: "none", get label() { return t("Ingen"); } },
  { id: "low", get label() { return t("Lav"); } },
  { id: "medium", get label() { return t("Middels"); } },
  { id: "high", get label() { return t("Høy"); } },
  { id: "xhigh", get label() { return t("Ekstra høy"); } },
  { id: "max", get label() { return t("Maks"); } },
];

// An icon per command, by what it is about: the thread, the model, the project or the agent.
const COMMAND_ICONS: Record<string, (p: { size?: number }) => any> = {
  new: IconNewThread, fork: IconBranch, side: IconSplitRight, task: IconChat, compact: IconArchive, undo: IconUndo, review: IconEye,
  btw: IconChat, background: IconBranch, queue: IconList, steer: IconSend,
  agents: IconUsers, diff: IconCode, context: IconBrain, stop: IconStop,
  model: IconBolt, reasoning: IconBrain, personality: IconSliders, status: IconInfo,
  project: IconFolder, init: IconFile, playtest: IconPlay, vscode: IconCode,
  goal: IconTarget, plan: IconList, memories: IconBook, storage: IconArchive, help: IconHelp, mode: IconChat,
  sessions: IconSearch, find: IconSearch, retry: IconReset, temporary: IconChat, tools: IconSliders,
  palette: IconSearch, skills: IconBook, settings: IconSliders, config: IconSliders, shortcuts: IconHelp,
  version: IconInfo, browser: IconMonitor, files: IconFolder, terminal: IconTerminal, busy: IconList, babysit: IconEye,
  mcp: IconUsers, worktree: IconBranch,
};

// The arguments as the user can type them, in Norwegian where the app understands both.
const ARG_WORDS: Record<string, string> = { none: "ingen", low: "lav", medium: "middels", high: "høy", xhigh: "ekstra høy", max: "maks" };
function argsText(args: string): string {
  return args.replace(/[a-z]+/g, (word) => ARG_WORDS[word] ?? word).replace(/\|/g, " | ");
}

function matchScore(command: CommandInfo, query: string): number | null {
  if (!query) return 3;
  const names = [command.name, ...(command.aliases ?? [])].map((n) => n.toLowerCase());
  if (names.includes(query)) return 0;
  if (names.some((n) => n.startsWith(query))) return 1;
  if (names.some((n) => n.includes(query))) return 2;
  // Subsequence matches let /rvw find /review without weakening exact/prefix matches.
  const scores = names.flatMap((name) => {
    let at = -1;
    let gaps = 0;
    for (const char of query) {
      const next = name.indexOf(char, at + 1);
      if (next < 0) return [];
      gaps += next - at - 1;
      at = next;
    }
    return [3 + gaps / Math.max(1, name.length)];
  });
  return scores.length ? Math.min(...scores) : null;
}

type Chip = AttachmentRef & { label: string; key: string };

const IMAGE_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
// A pasted picture has no name of its own (or the browser's "image.png"): it is called image.png,
// image-2.png and so on in the draft, with the extension of its type. A real file keeps its name.
export function imageName(name: string, mime: string, taken: string[]): string {
  const extension = IMAGE_EXTENSIONS[mime] ?? "png";
  const given = name.trim();
  if (given && !/^(?:image|bilde|blob|clipboard|pasted|untitled)(?:[-_ ]?\d+)?(?:\.(?:png|jpe?g|webp|gif))?$/i.test(given)) return given;
  const used = new Set(taken.map((label) => label.toLowerCase()));
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `image.${extension}` : `image-${n}.${extension}`;
    if (!used.has(candidate)) return candidate;
  }
}
type Draft = { text: string; chips: Chip[]; skill: string | null; citations?: string[] };

const drafts = new Map<string, string>();
const draftParts = new Map<string, { chips: Chip[]; skill: string | null; citations?: string[] }>();
// Siter: how many quote cards one message can carry.
const MAX_CITATIONS = 10;
const draftOwners = new Map<string, symbol>();
const draftRestorers = new Map<string, (key: string, draft: Draft) => void>();

function mergeDraft(current: Draft, failed: Draft): Draft {
  if (!current.text && !current.chips.length && !current.skill && !current.citations?.length) return failed;
  const text = failed.skill && !/^[/$]/.test(failed.text.trimStart())
    ? `/${failed.skill}${failed.text ? ` ${failed.text}` : ""}` : failed.text;
  toast(t("Meldingen ble ikke sendt. Ny tekst er bevart, og den usendte teksten er lagt under utkastet."), "info");
  return {
    text: [current.text, text].filter(Boolean).join("\n\n"),
    chips: [...current.chips, ...failed.chips.filter((chip) => !current.chips.some((item) => item.key === chip.key))],
    skill: current.skill,
    citations: [...(current.citations ?? []), ...(failed.citations ?? []).filter((quote) => !current.citations?.includes(quote))],
  };
}

function restoreSentDraft(key: string, failed: Draft): void {
  const restore = draftRestorers.get(key);
  if (restore) return restore(key, failed);
  const parts = draftParts.get(key);
  const restored = mergeDraft({ text: drafts.get(key) ?? "", chips: parts?.chips ?? [], skill: parts?.skill ?? null, citations: parts?.citations ?? [] }, failed);
  drafts.set(key, restored.text);
  draftParts.set(key, { chips: restored.chips, skill: restored.skill, citations: restored.citations ?? [] });
}

// Round 11b (SPEC 25.1): images and text handed to a pane's field from outside, by Annoter in the
// Browser panel. The field with that key (the thread's id, or the empty pane's) takes them, now or
// when it mounts. The text goes under what is already typed, and nothing is sent.
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const limitText = () => t("Du kan legge ved maks {max} bilder og filer per melding.", { max: MAX_ATTACHMENTS });

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error(t("Kunne ikke lese filen")));
    reader.readAsDataURL(file);
  });
}

const localText = () => t("Appen og verktøyene kjører på denne maskinen: i prosjektmappen når du har valgt en, ellers i hjemmemappen din, der agenten kan lese filer og kjøre kommandoer med de vanlige godkjenningene. Modellforespørsler går til den valgte leverandøren eller endepunktet. Du kan ikke velge en annen vert over SSH eller i skyen ennå.");

// The picker opened from somewhere without a field of its own (Vis alle prosjekter on the start page).
export const NO_PROJECT_KEY = "no-project";
let carried: string | null = null;

// Picks a project for Kode. What was typed in the field the picker came from goes with it, into a
// new thread in the project.
export function chooseProject(id: string, fromKey: string = NO_PROJECT_KEY): void {
  closeProjectPicker();
  if (mode() === "code" && selectedProjectId() === id) return;
  carried = drafts.get(fromKey) || null;
  drafts.delete(fromKey);
  setProjectId(id);
  setMode("code");
}

// Ikke jobb i et prosjekt: Kode on Denne datamaskinen, without a folder and without tools.
export function chooseNoProject(): void {
  closeProjectPicker();
  setProjectId(null);
  setMode("code");
}

// "~/kode/agentic-desktop", and the start and the end of a long path: "~/…/klient/web".
export function shortPath(path: string, max = 42): string {
  const home = path.replace(/^\/home\/[^/]+(?=\/|$)/, "~").replace(/^\/root(?=\/|$)/, "~");
  if (home.length <= max) return home;
  const parts = home.split("/");
  const head = parts[0] === "" ? `/${parts[1]}` : parts[0];
  let tail = parts.at(-1)!;
  for (let i = parts.length - 2; i > 1; i--) {
    if (`${head}/…/${parts[i]}/${tail}`.length > max) break;
    tail = `${parts[i]}/${tail}`;
  }
  return `${head}/…/${tail}`;
}

const nb = (text: string) => text.toLocaleLowerCase("nb");

// Lower is better: the name starts with it, a word in the name does, the name has it, the path has it.
function projectScore(project: { name: string; path: string }, query: string): number | null {
  const name = nb(project.name);
  if (name.startsWith(query)) return 0;
  if (name.split(/[\s\-_.]+/).some((word) => word.startsWith(query))) return 1;
  if (name.includes(query)) return 2;
  if (nb(project.path).includes(query)) return 3;
  return null;
}

// With this many projects or more under the default order, Nylige shows the latest few and Alle prosjekter all of them.
const PICKER_SECTIONS_FROM = 5;
const PICKER_RECENT = 3;

type PickerEntry = { kind: "project"; project: ReturnType<typeof sortedProjects>[number] } | { kind: "new" } | { kind: "none" };

// The project picker: search at the top, projects in the chosen order below, and Nytt prosjekt and
// Ikke jobb i et prosjekt at the bottom. The focus stays in the search field; the arrow keys move a
// marker through every row, Enter picks it and Esc closes.
export function ProjectPicker(props: { current: string | null; paneKey: string; onDone: () => void; onCancel: () => void }) {
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  let list: HTMLDivElement | undefined;
  const q = () => nb(query().trim());
  const sections = createMemo(() => {
    const all = sortedProjects();
    if (q()) {
      const hits = all.flatMap((project) => {
        const score = projectScore(project, q());
        return score === null ? [] : [{ project, score }];
      });
      hits.sort((a, b) => a.score - b.score || b.project.lastUsedAt - a.project.lastUsedAt);
      return [{ title: t("{count} treff", { count: hits.length }), projects: hits.map((h) => h.project) }];
    }
    if (!all.length) return [];
    if (effectiveProjectOrder() !== "recent") return [{ title: t("Prosjekter"), projects: all }];
    if (all.length < PICKER_SECTIONS_FROM) return [{ title: t("Nylige"), projects: all }];
    const byName = [...all].sort((a, b) => a.name.localeCompare(b.name, "nb", { sensitivity: "base" }));
    return [{ title: t("Nylige"), projects: all.slice(0, PICKER_RECENT) }, { title: t("Alle prosjekter"), projects: byName }];
  });
  const entries = createMemo<PickerEntry[]>(() => [
    ...sections().flatMap((s) => s.projects.map((project) => ({ kind: "project" as const, project }))),
    { kind: "new" },
    { kind: "none" },
  ]);
  // Where each section starts in the flat list, so a row knows its own index.
  const offsets = createMemo(() => {
    let at = 0;
    return sections().map((s) => {
      const start = at;
      at += s.projects.length;
      return start;
    });
  });
  const optionId = (index: number) => `project-option-${props.paneKey}-${index}`;
  createEffect(on(query, () => setSelected(0), { defer: true }));
  createEffect(() => {
    const index = selected();
    list?.querySelector(`#${CSS.escape(optionId(index))}`)?.scrollIntoView({ block: "nearest" });
  });
  const run = (entry: PickerEntry | undefined) => {
    if (!entry) return;
    // Round 12 (SPEC 26.1): no new threads in a project whose folder is gone.
    if (entry.kind === "project") {
      if (entry.project.folderMissing) return;
      if (entry.project.id === props.current) return props.onCancel();
      props.onDone();
      return chooseProject(entry.project.id, props.paneKey);
    }
    props.onDone();
    if (entry.kind === "new") setFolderPickerOpen(true);
    else chooseNoProject();
  };
  const onKey = (event: KeyboardEvent) => {
    const count = entries().length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSelected((selected() + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
    } else if ((event.key === "Home" || event.key === "End") && !query()) {
      event.preventDefault();
      setSelected(event.key === "Home" ? 0 : count - 1);
    } else if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      run(entries()[selected()]);
    } else if (event.key === "Escape") {
      // Before the popover's own listener, so the focus can go back to the chip.
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
  };
  const hover = (index: number) => {
    if (selected() !== index) setSelected(index);
  };
  return (
    <div class="project-picker" role="dialog" aria-label={t("Velg prosjekt")} data-testid="project-picker-menu" onFocusOut={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) props.onDone(); }}>
      <label class="picker-search">
        <IconSearch size={14} />
        <input
          class="search-input"
          placeholder={t("Søk på navn eller sti")}
          aria-label={t("Søk i prosjekter")}
          role="combobox"
          aria-expanded="true"
          aria-controls={`project-list-${props.paneKey}`}
          aria-activedescendant={optionId(selected())}
          autocomplete="off"
          spellcheck={false}
          value={query()}
          ref={(el) => requestAnimationFrame(() => el.focus())}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={onKey}
        />
      </label>
      <div class="menu-list picker-list" role="listbox" id={`project-list-${props.paneKey}`} aria-label={t("Prosjekter")} ref={list}>
        <Show
          when={sections().length && sections()[0].projects.length}
          fallback={
            <div class="menu-empty picker-empty">
              <Show when={q()} fallback={<>{t("Ingen prosjekter ennå. Velg en mappe med Nytt prosjekt.")}</>}>
                {t("Ingen prosjekter med «{query}» i navnet eller stien.", { query: query().trim() })}
              </Show>
            </div>
          }
        >
          <For each={sections()}>
            {(section, s) => (
              <div role="group" aria-label={section.title} class="picker-group">
                <div class="menu-heading" aria-hidden="true">{section.title}</div>
                <For each={section.projects}>
                  {(project, i) => {
                    const index = () => offsets()[s()] + i();
                    return (
                      <button
                        type="button"
                        role="option"
                        class="menu-item picker-project"
                        tabindex="-1"
                        aria-selected={project.id === props.current}
                        aria-disabled={project.folderMissing ? "true" : undefined}
                        title={project.folderMissing ? t("Fant ikke {path}. Åpne en tråd i prosjektet for å velge mappen på nytt.", { path: project.path }) : project.path}
                        id={optionId(index())}
                        classList={{ selected: selected() === index(), missing: !!project.folderMissing }}
                        onPointerMove={() => hover(index())}
                        onClick={() => run({ kind: "project", project })}
                      >
                        <ProjectGlyph project={project} size={16} />
                        <span class="menu-stack">
                          <span class="menu-name">{project.name}</span>
                          <Show when={project.folderMissing} fallback={<span class="picker-path">{shortPath(project.path)}</span>}>
                            <span class="picker-path picker-missing" data-testid="picker-missing"><IconWarn size={12} />{t("Mappen mangler")}</span>
                          </Show>
                        </span>
                        <span class="menu-check"><Show when={project.id === props.current}><IconCheck size={14} /></Show></span>
                      </button>
                    );
                  }}
                </For>
              </div>
            )}
          </For>
        </Show>
      </div>
      <div class="menu-sep" role="separator" />
      <button type="button" class="menu-item" tabindex="-1" id={optionId(entries().length - 2)} classList={{ selected: selected() === entries().length - 2 }} onPointerMove={() => hover(entries().length - 2)} onClick={() => run({ kind: "new" })}>
        <IconPlus size={14} /><span class="menu-name">{t("Nytt prosjekt")}</span>
      </button>
      <button type="button" class="menu-item" tabindex="-1" id={optionId(entries().length - 1)} classList={{ selected: selected() === entries().length - 1 }} onPointerMove={() => hover(entries().length - 1)} onClick={() => run({ kind: "none" })}>
        <IconMonitor size={14} /><span class="menu-stack"><span class="menu-name">{t("Ikke jobb i et prosjekt")}</span><span class="picker-path">{t("Denne datamaskinen, uten mappe og verktøy")}</span></span>
        <span class="menu-check"><Show when={!props.current}><IconCheck size={14} /></Show></span>
      </button>
    </div>
  );
}

// Context use as a small ring, with the numbers on hover: the thread's context, tokens and cost,
// and the project's total in Kode. The status bar had these before.
function ContextRing(props: { threadId: () => string | null; modelId: Accessor<string | null>; projectId: string | null }) {
  const usage = createMemo(() => {
    const id = props.threadId();
    return id ? (peekModel(id)?.usage() ?? null) : null;
  });
  const window_ = createMemo(() => modelFor(props.modelId())?.contextWindow ?? 0);
  const percent = createMemo(() => {
    const u = usage();
    return u && window_() ? Math.min(100, Math.round((u.contextTokens / window_()) * 100)) : 0;
  });
  const projectUsage = () => (props.projectId ? app.projectUsage[props.projectId] : undefined);
  const R = 7;
  const C = 2 * Math.PI * R;
  // An empty thread has used nothing, and an open grey ring there reads as loading.
  return (
    <Show when={usage()}>
    <span class="context-ring" tabindex="0" role="img" aria-label={t("Kontekst {percent} % brukt", { percent: percent() })} data-testid="context-ring" data-level={percent() >= 85 ? "high" : percent() >= 60 ? "mid" : "low"}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r={R} class="ring-track" />
        <circle cx="9" cy="9" r={R} class="ring-fill" stroke-dasharray={`${(percent() / 100) * C} ${C}`} transform="rotate(-90 9 9)" />
      </svg>
      <span class="ring-pop" role="tooltip">
        <strong>{t("Kontekst {percent} %", { percent: percent() })}</strong>
        <span>{usage() ? t("{used} av {total} tokens", { used: formatTokens(usage()!.contextTokens), total: formatTokens(window_()) }) : t("0 av {total} tokens", { total: formatTokens(window_()) })}</span>
        <Show when={usage()}>
          <span>{t("{input} inn, {output} ut", { input: formatTokens(usage()!.inputTokens), output: formatTokens(usage()!.outputTokens) })}</span>
          <Show when={usage()!.costUsd !== null}><span>{t("Kostnad {cost}", { cost: formatCost(usage()!.costUsd!) })}</span></Show>
        </Show>
        <Show when={projectUsage()}>{project =>
          <span class="ring-project" data-testid="project-usage">
            {project().costUsd === null
              ? t("Prosjekt: {tokens} tokens", { tokens: formatTokens(project().inputTokens + project().outputTokens) })
              : t("Prosjekt: {tokens} tokens, {cost}", { tokens: formatTokens(project().inputTokens + project().outputTokens), cost: formatCost(project().costUsd!) })}
          </span>
        }</Show>
      </span>
    </span>
    </Show>
  );
}

// Prosjektfiler og mapper: the project's files and folders from the mentions endpoint, with a
// filter (Alle, Filer, Mapper), search and arrow keys. A file becomes an @file chip, a folder an
// overview chip like @dokumenter/.
type PathFilter = "all" | "file" | "dir";
const PATH_FILTERS: Array<{ id: PathFilter; label: () => string }> = [
  { id: "all", label: () => t("Alle") },
  { id: "file", label: () => t("Filer") },
  { id: "dir", label: () => t("Mapper") },
];

function ProjectPathPicker(props: { projectId: string; onPick: (item: MentionItem) => void; onBack: () => void }) {
  const [query, setQuery] = createSignal("");
  const [filter, setFilter] = createSignal<PathFilter>("all");
  const [items, setItems] = createSignal<MentionItem[]>([]);
  const [selected, setSelected] = createSignal(0);
  const [loading, setLoading] = createSignal(true);
  const listId = createUniqueId();
  let search: HTMLInputElement | undefined;
  let listBox: HTMLDivElement | undefined;
  let request = 0;
  const optionId = (index: number) => `${listId}-opt-${index}`;
  createEffect(() => {
    const idx = selected();
    if (!items().length) return;
    requestAnimationFrame(() => listBox?.querySelector<HTMLElement>(`#${CSS.escape(optionId(idx))}`)?.scrollIntoView({ block: "nearest" }));
  });
  createEffect(() => {
    const q = query().trim();
    const kind = filter() === "all" ? "path" : filter();
    const id = ++request;
    setLoading(true);
    get<MentionItem[]>(`/api/projects/${props.projectId}/mentions?kind=${kind}&q=${encodeURIComponent(q)}`)
      .then((found) => {
        if (id !== request) return;
        const paths = found.filter((item) => item.kind !== "thread");
        setItems(!q && kind !== "file" ? [{ kind: "dir", label: "./", path: "." }, ...paths] : paths);
        setSelected(0);
      })
      .catch(report)
      .finally(() => { if (id === request) setLoading(false); });
  });
  const choose = (next: PathFilter) => {
    setFilter(next);
    search?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    const count = items().length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count) setSelected((selected() + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = items()[selected()];
      if (item) props.onPick(item);
    } else if (e.key === "Backspace" && !query()) props.onBack();
  };
  const tabKeys = (e: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const at = PATH_FILTERS.findIndex((f) => f.id === filter());
    const next = e.key === "Home" ? PATH_FILTERS[0].id
      : e.key === "End" ? PATH_FILTERS[PATH_FILTERS.length - 1].id
      : PATH_FILTERS[(at + (e.key === "ArrowRight" ? 1 : -1) + PATH_FILTERS.length) % PATH_FILTERS.length].id;
    setFilter(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(`[data-filter="${next}"]`)?.focus();
  };
  const empty = () => loading() ? t("Henter …")
    : query() ? (filter() === "dir" ? t("Ingen mapper med det navnet") : filter() === "file" ? t("Ingen filer med det navnet") : t("Ingen treff"))
    : filter() === "dir" ? t("Ingen mapper") : t("Ingen filer");
  return (
    <div class="attach-folders attach-paths" role="dialog" aria-label={t("Prosjektfiler og mapper")} data-testid="project-path-picker">
      <div class="folder-head">
        <button type="button" class="icon-button" title={t("Tilbake til menyen")} aria-label={t("Tilbake")} onClick={props.onBack}><IconBack size={14} /></button>
        <span>{t("Prosjektfiler og mapper")}</span>
      </div>
      <div class="path-filters" role="tablist" aria-label={t("Vis")} onKeyDown={tabKeys}>
        <For each={PATH_FILTERS}>{(item) => (
          <button type="button" role="tab" class="path-filter" data-filter={item.id} aria-selected={filter() === item.id} aria-controls={listId} tabindex={filter() === item.id ? 0 : -1} onClick={() => choose(item.id)}>{item.label()}</button>
        )}</For>
      </div>
      <label class="picker-search">
        <IconSearch size={14} />
        <input class="search-input" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-activedescendant={items().length ? optionId(selected()) : undefined} placeholder={t("Søk i filer og mapper")} aria-label={t("Søk i filer og mapper")} aria-controls={listId} ref={(el) => { search = el; requestAnimationFrame(() => el.focus()); }} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={onKey} />
      </label>
      <div class="menu-list" ref={listBox} role="listbox" id={listId} aria-label={filter() === "dir" ? t("Mapper") : filter() === "file" ? t("Filer") : t("Filer og mapper")} aria-busy={loading()}>
        <For each={items()} fallback={<div class="menu-empty">{empty()}</div>}>
          {(item, index) => (
            <button type="button" role="option" id={optionId(index())} tabindex="-1" class="menu-item" classList={{ selected: index() === selected() }} aria-selected={index() === selected()} data-kind={item.kind}
              title={item.kind === "dir" ? t("Legg ved en oversikt over {folder}", { folder: item.label }) : t("Legg ved {file}", { file: item.label })}
              onClick={() => props.onPick(item)}>
              {item.kind === "dir" ? <IconFolder size={14} /> : <IconFile size={14} />}<span class="menu-name">{item.label}</span>
            </button>
          )}
        </For>
      </div>
      <p class="folder-note">{t("En fil legges ved med innholdet. En mappe gir modellen en oversikt, ikke innholdet i filene.")}</p>
    </div>
  );
}

const effortLabel = (value: ReasoningEffort | null | undefined) => EFFORTS.find((e) => e.id === value)?.label ?? "";

function chipAttachment(chip: Chip): Attachment {
  if (chip.kind === "thread") return { kind: "thread", label: chip.label, threadId: chip.threadId };
  if (chip.kind === "image") return { kind: "image", label: chip.label, imageId: chip.imageId };
  if (chip.kind === "upload") return { kind: "upload", label: chip.label, uploadId: chip.uploadId };
  return { kind: chip.kind, label: chip.label, path: chip.path };
}

function chipRef(chip: Chip): AttachmentRef {
  if (chip.kind === "thread") return { kind: "thread", threadId: chip.threadId };
  if (chip.kind === "image") return { kind: "image", imageId: chip.imageId, name: chip.label };
  if (chip.kind === "upload") return { kind: "upload", uploadId: chip.uploadId, name: chip.label };
  return { kind: chip.kind, path: chip.path };
}

export function Composer(props: {
  paneKey: string;
  threadId: () => string | null;
  projectId: string | null;
  // Kode without a project (Denne datamaskinen): the project row shows, and a message makes a Kode
  // thread with no folder and no tools.
  code?: boolean;
  // Chat: a new thread goes into this Chat project (round 9).
  chatProjectId?: string | null;
  onThreadCreated: (thread: Thread) => void;
  onSent: () => void;
  // Navigation from a project landing happens only after the server accepted its first message.
  onAccepted?: (threadId: string) => void;
  autofocus?: boolean;
  detached?: boolean;
  conversationTools?: () => ConversationTools | undefined;
  registerFill?: (fill: (text: string) => void) => void;
}) {
  let textarea!: HTMLTextAreaElement;
  const draftOwner = Symbol("composer-draft");
  let draftRevision = 0;
  let projectChip: HTMLButtonElement | undefined;
  const [menu, setMenu] = createSignal<Menu | null>(null);
  const menuId = `composer-suggestions-${props.paneKey}`;
  const optionId = (index: number) => `${menuId}-${index}`;
  let composing = false;
  const completionClientId = crypto.randomUUID();
  const [completion, setCompletion] = createSignal("");
  const [completionPrefix, setCompletionPrefix] = createSignal("");
  const [completionRevision, setCompletionRevision] = createSignal(0);
  const [completionFocused, setCompletionFocused] = createSignal(false);
  let completionDismissed = false;
  let completionRequest = 0;
  let completionOverlay: HTMLDivElement | undefined;
  let completionFrame = 0;
  const [selected, setSelected] = createSignal(0);
  const [commands, setCommands] = createSignal<CommandInfo[]>([]);
  const [resolvingCommand, setResolvingCommand] = createSignal(false);
  const [mentions, setMentions] = createSignal<MentionItem[]>([]);
  const [chips, setChips] = createSignal<Chip[]>([]);
  const [citations, setCitations] = createSignal<string[]>([]);
  const [uploading, setUploading] = createSignal(0);
  const [acceptedThread, setAcceptedThread] = createSignal<string | null>(null);
  createEffect(() => {
    const id = acceptedThread();
    if (!id || uploading()) return;
    setAcceptedThread(null);
    if (sideAlive && props.threadId() === id) untrack(() => props.onAccepted?.(id));
  });
  let fileInput!: HTMLInputElement;
  let textInput!: HTMLInputElement;
  let attachMenu: HTMLDivElement | undefined;
  const [attachView, setAttachView] = createSignal<"menu" | "paths">("menu");
  const [skill, setSkill] = createSignal<string | null>(null);
  const [hasText, setHasText] = createSignal(false);
  const paneKey = props.paneKey;
  const draftModel = () => draftPaneModels[paneKey] ?? null;
  onCleanup(() => setDraftPaneModel(paneKey, undefined));
  const [modelOpen, setModelOpen] = createSignal(false);
  const [permissionOpen, setPermissionOpen] = createSignal(false);
  let modelButton!: HTMLButtonElement;
  const [helpQuery, setHelpQuery] = createSignal<string | null>(null);
  const [attachOpen, setAttachOpen] = createSignal(false);
  // Chosen before the thread exists: applied when the first message creates it.
  const [draftReasoning, setDraftReasoning] = createSignal<ReasoningEffort | null | undefined>(undefined);
  const [draftPlan, setDraftPlan] = createSignal(false);
  const [draftPersonality, setDraftPersonality] = createSignal<string | null>(null);
  const projectPicker = useProjectPicker(() => props.paneKey, "composer");
  const pickerOpen = projectPicker.open;
  const [picker, setPicker] = createSignal<Picker | null>(null);
  const [info, setInfo] = createSignal<InfoCard | null>(null);

  const thread = createMemo(() => {
    const id = props.threadId();
    return id ? app.threads[id] : undefined;
  });
  const running = createMemo(() => thread()?.running ?? false);
  const kode = () => !!(props.projectId || props.code);
  const chipsHidden = () => composerSimple() && !!thread() && !untitled(thread());
  // Kode threads choose a working style; a chat chooses among Chat's own personalities.
  const personalities = (): Array<{ id: string; label: string; prompt: string; text?: string }> => (kode() ? PERSONALITIES : CHAT_PERSONALITIES);
  const chatProject = createMemo(() => {
    const id = thread()?.chatProjectId ?? props.chatProjectId;
    return !kode() && id ? app.chatProjects[id] : undefined;
  });
  const inChatProject = () => !kode() && !!(thread()?.chatProjectId ?? props.chatProjectId);
  const commandScope = () => ({ code: kode(), project: !!props.projectId, chatProject: inChatProject(), detached: props.detached });
  const availableCommands = createMemo(() => visibleCommands(commands(), commandScope()));
  const [toolsOpen, setToolsOpen] = createSignal(false);
  const enterNewline = () => app.settings.enterKey === "newline";
  const sendKeys = () => (enterNewline() ? "Mod+Enter" : "Enter");
  const project = createMemo(() => (props.projectId ? app.projects[props.projectId] : undefined));
  // Round 12 (SPEC 26.1): the folder is gone. The thread can be read, but nothing is sent until the
  // folder is chosen again (the line above the field); then it opens again by itself.
  const locked = () => !!project()?.folderMissing;
  // When the folder is chosen again, the field is back and ready to write in.
  createEffect(on(locked, (now, before) => {
    if (before && !now) requestAnimationFrame(() => textarea?.focus({ preventScroll: true }));
  }));
  const modelId = createMemo(() => {
    const id = props.threadId();
    if (id) {
      const pending = pendingModelSelection(id);
      return pending ? pending.modelId : thread()?.modelId ?? null;
    }
    return draftModel() ?? (kode() ? project()?.defaultModelId ?? null : null);
  });
  const chooseSingleModel = (id: string) => {
    const current = props.threadId();
    if (current) selectThreadModel(current, id);
    else setDraftPaneModel(paneKey, id);
  };
  const comparison = createModelComparison(() => modelFor(modelId())?.id, chooseSingleModel);
  // Detached windows have no grid. The thread creation API cannot carry an agent thread's permission cap.
  const allowCompare = () => !props.detached && !thread()?.permissionCap;
  const comparing = () => allowCompare() && comparison.ids().length >= 2;
  const buttonLabel = () => comparing() ? t("Sammenlign ({count})", { count: comparison.ids().length }) : modelName(modelId());
  // Kontekstoverføring venter: the thread has answered with one model and the selector now shows
  // another. The next message hands the conversation over; until then a calm line says so, with
  // Angre to go back. It goes the moment the message is sent or the old model is chosen again.
  const [handoffSent, setHandoffSent] = createSignal("");
  const handoffKey = (threadId: string, next: string | null) => `${threadId}\u0000${next ?? ""}`;
  const handoff = createMemo(() => {
    const id = props.threadId();
    const current = thread();
    const next = modelId();
    if (!id || !current || !next || current.archived) return null;
    const last = peekModel(id)?.lastRunModel();
    if (!last || last.modelId === next || handoffSent() === handoffKey(id, next)) return null;
    const from = modelFor(last.modelId) ? modelName(last.modelId) : last.modelName ?? last.model ?? last.modelId;
    return { threadId: id, back: modelFor(last.modelId) ? last.modelId : null, from, to: modelName(next) };
  });
  const sideScope = createMemo(() => JSON.stringify([
    props.threadId(), mode(), props.projectId, project()?.path, thread()?.mode,
    thread()?.chatProjectId, thread()?.temporary, thread()?.archived,
    modelId() ?? app.settings.defaultModelId,
    chatProject()?.instructions, chatProject()?.memoryMode,
  ]));
  const btw = createBtwController(sideScope);
  const [backgrounds, setBackgrounds] = createSignal<Thread[]>([]);
  const visibleBackgrounds = createMemo(() => backgrounds().filter((item) => !!app.threads[item.id]));
  const [backgroundStarting, setBackgroundStarting] = createSignal(false);
  let backgroundRequest = 0;
  let sideAlive = true;
  onCleanup(() => { sideAlive = false; backgroundRequest++; });
  createEffect(on(sideScope, () => { backgroundRequest++; setBackgrounds([]); setBackgroundStarting(false); }));
  // Round 13 (SPEC 27.2): the tools of this chat, or the ones chosen before it exists.
  const chatTools = useChatTools(props.threadId, modelId);
  const draftKey = () => props.threadId() ?? (props.chatProjectId ? `${props.paneKey}:chat-project:${props.chatProjectId}` : props.paneKey);
  const branchInfo = () => (props.projectId ? gitInfo(props.projectId) : undefined);
  const branch = () => branchInfo()?.branch ?? null;
  const [pendingEffort, setPendingEffort] = createSignal<Record<string, ReasoningEffort | null>>({});
  const effortWrites = new Map<string, { value: ReasoningEffort | null; revision: number; done: Promise<unknown> }>();
  const chosenEffort = (): ReasoningEffort | null => {
    const current = thread();
    if (current) {
      const pending = pendingEffort();
      return Object.hasOwn(pending, current.id) ? pending[current.id] : current.reasoning;
    }
    // v1.3.0: a new Kode thread starts with the project's effort, or the app's default for new threads.
    // null is a choice too (the model's own); undefined is no choice yet.
    const draft = draftReasoning();
    if (draft !== undefined) return draft;
    return kode() ? project()?.defaultReasoningEffort ?? app.settings.defaultReasoningEffort ?? null : null;
  };
  // The steps the model takes (SPEC 21.3). A model that takes none has no effort button.
  const steps = createMemo(() => {
    const model = modelFor(modelId());
    const provider = app.providers.find((p) => p.id === model?.providerId);
    return model ? effortSteps(provider?.kind, model, provider?.baseUrl) : [];
  });
  // v1.6: one quiet line under the field in a Kode thread that has started: where it works
  // (the project folder or a worktree), the branch, a linked pull request and the permission.
  const effectivePermission = () => {
    const raw = project()?.permissionMode ?? app.settings.defaultPermissionMode;
    const cap = thread()?.permissionCap;
    const order = ["ask", "accept-edits", "full"] as const;
    return cap && order.indexOf(raw) > order.indexOf(cap) ? cap : raw;
  };
  const strip = () => kode() && !!project() && !!thread() && !untitled(thread()!) && !locked();
  const stripBranch = () => thread()?.worktreeBranch ?? branch();
  const visibleEffort = () => chosenEffort();
  const setEffort = (value: ReasoningEffort | null) => {
    const id = props.threadId();
    if (!id) return setDraftReasoning(value);
    setPendingEffort((pending) => ({ ...pending, [id]: value }));
    const active = effortWrites.get(id);
    if (active) {
      active.value = value;
      active.revision += 1;
      return;
    }
    const write = { value, revision: 0, done: Promise.resolve<unknown>(undefined) };
    effortWrites.set(id, write);
    // One PATCH at a time per thread. Coalesce further slider/reset choices and save the
    // newest one after this response, so an older request can never arrive last.
    write.done = (async () => {
      while (effortWrites.get(id) === write) {
        const revision = write.revision;
        let failure: unknown;
        try {
          const saved: Thread = await patch<Thread>(`/api/threads/${id}`, { reasoning: write.value });
          if (saved.id === id && app.threads[id]) setApp("threads", id, "reasoning", saved.reasoning);
        } catch (error) {
          failure = error;
          report(error);
        }
        if (revision !== write.revision) continue;
        effortWrites.delete(id);
        setPendingEffort((pending) => {
          const next = { ...pending };
          delete next[id];
          return next;
        });
        return failure;
      }
    })();
  };
  const personality = () => {
    const current = thread();
    const raw = (current ? current.personality : draftPersonality()) ?? "standard";
    // A chat saved with a name from before version 16 shows the personality the model now gets.
    return kode() ? raw : chatPersonalityId(raw) ?? "standard";
  };
  const setPersonality = async (value: string): Promise<void> => {
    const current = props.threadId();
    if (!current) {
      setDraftPersonality(value);
      return;
    }
    const saved = await patch<Thread>(`/api/threads/${current}`, { personality: value });
    // Apply only the saved field to the original chat; a delayed response must not recreate a
    // deleted thread or overwrite another pane's choice (or newer unrelated thread fields).
    if (saved.id === current && app.threads[current]) setApp("threads", current, "personality", saved.personality);
  };
  // Settings stays beside the mounted app, so this also preserves the pre-first-message choice.
  // Autofocus follows the pane selection, rather than DOM focus inside the Settings page.
  createEffect(() => {
    if (kode() || inChatProject() || chatProjectPageId() || !props.autofocus) return;
    onCleanup(registerChatPersonality({
      threadId: props.threadId,
      title: () => thread()?.title,
      personality,
      setPersonality,
    }));
  });
  // The global default applies to Chat and Code. Capture this queue before awaiting a
  // settings write, so navigating to another pane cannot retarget messages already waiting.
  const busyMode = (): BusyMessages => app.settings.busyMessages ?? "queue";
  const [busySaving, setBusySaving] = createSignal(false);
  const [queueAction, setQueueAction] = createSignal<string | null>(null);
  const [queueMenu, setQueueMenu] = createSignal<{ threadId: string; messageId: string; anchor: MenuAnchor } | null>(null);
  const [queueEdit, setQueueEdit] = createSignal<{ threadId: string; messageId: string; text: string } | null>(null);
  createEffect(on(() => props.threadId(), () => { setQueueMenu(null); setQueueEdit(null); }));
  createEffect(() => { if (settingsOpen()) setQueueMenu(null); });
  const setBusyMode = async (value: BusyMessages) => {
    if (busySaving() || busyMode() === value) return;
    const id = props.threadId();
    const waiting = queued().filter((q) => !q.from && q.steerable !== false).map((q) => ({ ...q }));
    setBusySaving(true);
    try {
      await patch("/api/settings", { busyMessages: value });
      setApp("settings", "busyMessages", value);
      const steer = value === "steer";
      if (!id) return;
      for (const q of waiting) {
        if (!!q.steer === steer) continue;
        try {
          await patch(`/api/threads/${id}/queue/${encodeURIComponent(q.messageId)}`, { steer });
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) toast(t("En melding forlot køen før valget kunne endres."), "info");
          else throw error;
        }
      }
    } catch (error) {
      report(error);
    } finally {
      setBusySaving(false);
    }
  };
  const steerOne = async (messageId: string) => {
    const id = props.threadId();
    if (!id || queueAction()) return;
    setQueueAction(messageId);
    try { await patch(`/api/threads/${id}/queue/${encodeURIComponent(messageId)}`, { steer: true }); }
    catch (error) { report(error); }
    finally { setQueueAction(null); }
  };
  const removeOne = async (id: string, messageId: string) => {
    if (queueAction()) return;
    setQueueAction(messageId);
    try { await del(`/api/threads/${id}/queue/${encodeURIComponent(messageId)}`); }
    catch (error) { report(error); }
    finally { setQueueAction(null); }
  };
  // «Flytt opp»: one place earlier in the queue, or first. The server's event carries the new
  // place, so every window shows the same order.
  const moveOne = async (id: string, messageId: string, to: "up" | "top") => {
    if (queueAction()) return;
    setQueueAction(messageId);
    try { await post(`/api/threads/${id}/queue/${encodeURIComponent(messageId)}/move`, { to }); }
    catch (error) { report(error); }
    finally { setQueueAction(null); }
  };
  const editQueued = (threadId: string, messageId: string, text: string) => {
    setQueueEdit({ threadId, messageId, text });
    requestAnimationFrame(() => {
      const field = document.querySelector<HTMLTextAreaElement>(".queue-editor textarea");
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    });
  };
  const saveQueueEdit = async () => {
    const edit = queueEdit();
    if (!edit || queueAction()) return;
    setQueueAction(edit.messageId);
    try {
      await patch(`/api/threads/${edit.threadId}/queue/${encodeURIComponent(edit.messageId)}`, { text: edit.text });
      if (queueEdit() === edit) setQueueEdit(null);
    } catch (error) { report(error); }
    finally { setQueueAction(null); }
  };
  const moveToSide = async (id: string, messageId: string) => {
    if (queueAction()) return;
    setQueueAction(messageId);
    try {
      const moved = await post<{ thread: Thread; text: string; attachments?: Attachment[] }>(`/api/threads/${id}/queue/${encodeURIComponent(messageId)}/side-draft`);
      deliverToComposer(moved.thread.id, { text: moved.text, images: [], attachments: moved.attachments });
      const targetGrid = gridFor(scopeOf(moved.thread));
      await targetGrid.loaded;
      const original = targetGrid.paneWith(id);
      if (!original || !targetGrid.split(original.id, "right", moved.thread.id)) await openThread(moved.thread);
      toast(t("Meldingen er flyttet fra køen til et utkast i sidesamtalen."), "info");
    } catch (error) { report(error); }
    finally { setQueueAction(null); }
  };
  const queueEntries = (): MenuEntry[] => {
    const menu = queueMenu();
    const item = menu && queued().find((q) => q.messageId === menu.messageId);
    if (!menu || !item) return [];
    const disabled = !!queueAction();
    return [
      { label: t("Rediger melding"), icon: IconPencil, disabled: disabled || item.editable === false, title: item.editable === false ? t("Flytt skills, gjennomganger og skallkommandoer til en sidesamtale for å redigere dem") : t("Endre teksten uten å endre plassen i køen"), run: () => editQueued(menu.threadId, menu.messageId, item.text) },
      { label: t("Flytt først i køen"), icon: IconArrowUp, disabled: disabled || !!item.from || queued()[0]?.messageId === item.messageId, title: t("Meldingen blir den neste som sendes"), run: () => moveOne(menu.threadId, menu.messageId, "top") },
      { label: t("Flytt til sidesamtale"), icon: IconSplitRight, disabled, title: t("Ta meldingen ut av køen og legg tekst og vedlegg i et usendt utkast i en ny sidesamtale"), run: () => moveToSide(menu.threadId, menu.messageId) },
      { label: t("Fjern fra køen"), icon: IconTrash, disabled, run: () => removeOne(menu.threadId, menu.messageId) },
      "sep",
      { label: busyMode() === "queue" ? t("Slå av kø") : t("Slå på kø"), icon: IconSend, disabled: busySaving(), title: t("Gjelder nye meldinger i Chat og Kode og dine ventende meldinger i denne tråden"), run: () => setBusyMode(busyMode() === "queue" ? "steer" : "queue") },
    ];
  };
  const mentionTip = () => props.projectId ? t("Referer til filer, mapper eller tråder") : t("Velg et prosjekt for å referere til filer med @");
  const insertTrigger = (char: "/" | "$" | "@") => {
    setAttachOpen(false);
    textarea.focus();
    if (char === "@" && !props.projectId) {
      closeMenu();
      return toast(mentionTip(), "info");
    }

    const value = textarea.value;
    // Slash commands are parsed at the start. Preserve the draft as their argument.
    const active = menu();
    const token = active && active.kind !== "shell" ? active : undefined;
    const prepend = (char === "/" && !!value.slice(0, token?.start ?? textarea.selectionStart).trim()) || value.startsWith("!");
    const start = prepend ? 0 : token?.start ?? textarea.selectionStart;
    const end = prepend ? 0 : token?.end ?? textarea.selectionEnd;
    const prefix = start && !/\s/.test(value[start - 1]) ? " " : "";
    const suffix = end < value.length && !/\s/.test(value[end]) ? " " : "";
    textarea.setRangeText(prefix + char + suffix, start, end);
    const caret = start + prefix.length + 1;
    textarea.setSelectionRange(caret, caret);
    onInput();
  };

  let commandRequest = 0;
  let commandsAlive = true;
  onCleanup(() => { commandsAlive = false; commandRequest += 1; });
  const loadCommands = async () => {
    const request = ++commandRequest;
    const url = props.projectId ? `/api/projects/${props.projectId}/commands?includeReserved=1` : `/api/commands?includeReserved=1${kode() ? "" : "&mode=chat"}${inChatProject() ? "&scope=project" : ""}`;
    try {
      const found = await get<CommandInfo[]>(url);
      if (commandsAlive && request === commandRequest) setCommands(found);
      return found;
    } catch { return null; /* Keep the last working menu. */ }
  };

  let mentionRequest = 0;
  onCleanup(() => { mentionRequest += 1; });
  const loadMentions = (query: string) => {
    if (!props.projectId) return;
    const id = ++mentionRequest;
    get<MentionItem[]>(`/api/projects/${props.projectId}/mentions?q=${encodeURIComponent(query)}`)
      .then((items) => {
        if (id === mentionRequest && menu()?.kind === "mention" && menu()?.query === query) {
          setMentions(items);
          setSelected(0);
        }
      })
      .catch(() => undefined);
  };

  const closeMenu = () => {
    mentionRequest += 1;
    if (menu()) setMenu(null);
  };

  // Runs on input and caret moves: a cheap look at the word under the caret.
  const inspect = () => {
    const value = textarea.value;
    const caret = textarea.selectionStart;
    setHasText(value.length > 0);
    if (composing || caret !== textarea.selectionEnd) return closeMenu();
    if (kode() && value.startsWith("!") && !value.slice(0, caret).includes("\n")) {
      setMenu({ kind: "shell", query: value.slice(1) });
      return;
    }
    const before = value.slice(0, caret);
    const match = /(?:^|\s)([/@$])([^\s@$]*)$/.exec(before);
    if (!match) return closeMenu();
    const query = match[2];
    const start = caret - query.length - 1;
    const kind = match[1] === "/" ? "command" : match[1] === "$" ? "skill" : "mention";
    if (kind !== "mention" && query.includes("/")) return closeMenu();
    if (kind === "command" && value.slice(0, start).trim()) return closeMenu();
    if (kind === "mention" && !props.projectId) return closeMenu();
    const previous = menu();
    const changed = !previous || previous.kind !== kind || previous.query !== query || previous.start !== start;
    if (changed) setSelected(0);
    let end = caret;
    const tokenChar = kind === "mention" ? /[^\s@$]/ : /[^\s/@$]/;
    while (end < value.length && tokenChar.test(value[end])) end += 1;
    setMenu({ kind, query, start, end });
    if (kind === "mention" && changed) {
      setMentions([]);
      loadMentions(query);
    }
    else if (kind !== "mention") mentionRequest += 1;
    if ((kind === "command" || kind === "skill") && !commands().length) loadCommands();
  };

  const exactCommandRestriction = (query: string) => {
    const exact = commands().find(command => command.kind === "builtin" && (command.name === query || command.aliases?.includes(query)));
    return exact && commandUnavailable(exact, commandScope(), lookupMessage);
  };

  const commandItems = createMemo(() => {
    const current = menu();
    if (current?.kind !== "command" && current?.kind !== "skill") return [];
    const query = current.query.toLowerCase();
    if (current.kind === "command" && exactCommandRestriction(query)) return [];
    const entries = availableCommands().filter((command) => current.kind === "skill" ? command.kind === "skill" : !command.slashReserved);
    if (!query) return Object.keys(COMMAND_GROUPS).flatMap(group => entries.filter(command => commandGroup(command) === group));
    return entries.flatMap((command) => {
      const score = matchScore(command, query) ?? (query.length >= 3 && (command.kind === "builtin" ? lookupMessage(command.description) : command.description).toLowerCase().includes(query) ? 5 : null);
      return score === null ? [] : [{ command, score }];
    }).sort((a, b) => a.score - b.score).map(item => item.command);
  });

  const itemCount = () => {
    const current = menu();
    if (current?.kind === "command" || current?.kind === "skill") return commandItems().length;
    if (current?.kind === "mention") return mentions().length;
    return 0;
  };
  const hasSuggestions = () => !!menu() && menu()?.kind !== "shell";

  // The preview shares the textarea's exact width and typography, including wrapped lines.
  // Only the suffix is visible; the existing draft remains the native textarea's text.
  const syncCompletionLayout = () => {
    if (!completionOverlay) return;
    const style = getComputedStyle(textarea);
    completionOverlay.style.width = `${textarea.clientWidth}px`;
    for (const property of ["font", "line-height", "letter-spacing", "word-spacing", "text-indent", "tab-size", "padding", "box-sizing"]) {
      completionOverlay.style.setProperty(property, style.getPropertyValue(property));
    }
    textarea.style.minHeight = `${Math.max(26, Math.min(completionOverlay.scrollHeight, innerHeight * 0.38))}px`;
    completionOverlay.scrollTop = textarea.scrollTop;
    completionOverlay.scrollLeft = textarea.scrollLeft;
  };
  createEffect(() => {
    completion(); completionPrefix();
    cancelAnimationFrame(completionFrame);
    if (!completion()) {
      if (textarea) textarea.style.removeProperty("min-height");
      return;
    }
    completionFrame = requestAnimationFrame(syncCompletionLayout);
  });
  onCleanup(() => cancelAnimationFrame(completionFrame));

  createEffect(() => {
    completionRevision();
    const enabled = app.settings.promptAutocomplete;
    const focused = completionFocused() && props.autofocus;
    const threadId = props.threadId();
    const projectId = props.projectId;
    const selectedModel = app.settings.promptAutocompleteModelId ?? modelId();
    const filePath = kode() && projectId ? openedFileContext(projectId, threadId) : undefined;
    // Persisted completed turns decide readiness; loaded/partial timeline rows cannot.
    const blocked = menu() || running() || locked() || thread()?.promptHistoryReady !== true || !enabled || !focused || composing || completionDismissed;
    const request = ++completionRequest;
    setCompletion("");
    if (blocked || !textarea) return;
    const text = textarea.value;
    if (text.trim().length < 3 || text.length > 4000 || textarea.selectionStart !== text.length || textarea.selectionEnd !== text.length) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/prompt-completion", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          signal: controller.signal,
          body: JSON.stringify({ clientId: completionClientId, threadId: threadId ?? undefined, projectId: projectId ?? undefined, mode: kode() ? "code" : "chat", modelId: selectedModel ?? undefined, text, filePath }),
        });
        if (!response.ok) return;
        const result = await response.json();
        if (request !== completionRequest || controller.signal.aborted || textarea.value !== text || document.activeElement !== textarea || textarea.selectionStart !== text.length || textarea.selectionEnd !== text.length) return;
        if (typeof result.completion !== "string" || !result.completion || result.completion.length > 400) return;
        setCompletionPrefix(text);
        setCompletion(result.completion);
      } catch { /* Suggestions are optional; failed requests never change the draft. */ }
    }, 650);
    onCleanup(() => { clearTimeout(timer); controller.abort(); });
  });

  let slashMenu: HTMLDivElement | undefined;
  let slashFrame = 0;
  onCleanup(() => cancelAnimationFrame(slashFrame));
  createEffect(() => {
    const count = itemCount();
    setSelected((index) => count ? Math.min(index, count - 1) : 0);
  });
  createEffect(() => {
    menu(); selected(); commandItems();
    cancelAnimationFrame(slashFrame);
    slashFrame = requestAnimationFrame(() => {
      const row = slashMenu?.querySelector<HTMLElement>(".menu-item.selected");
      if (!slashMenu || !row) return;
      const list = slashMenu.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < list.top) slashMenu.scrollTop -= list.top - item.top;
      else if (item.bottom > list.bottom) slashMenu.scrollTop += item.bottom - list.bottom;
    });
  });

  const replaceWord = (start: number, end: number, text: string) => {
    textarea.setRangeText(text, start, end, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.focus();
  };

  const patchThread = async (body: Record<string, unknown>): Promise<Thread> => {
    const id = await ensureThread();
    return patch<Thread>(`/api/threads/${id}`, body);
  };

  const showStatus = () => {
    const current = thread();
    const usage = current ? peekModel(current.id)?.usage() : null;
    const model = modelFor(modelId());
    const window_ = model?.contextWindow ?? 0;
    const provider = app.providers.find((p) => p.id === model?.providerId);
    setInfo({
      title: t("Status"),
      rows: [
        [t("Tråd-ID"), current?.id ?? t("Ingen ennå. Den lages når du sender første melding.")],
        [t("Modell"), provider ? t("{model} ({provider})", { model: model?.name ?? t("Ingen"), provider: provider.name }) : model?.name ?? t("Ingen")],
        [t("Kontekst"), usage && window_ ? t("{used} av {total} tokens ({percent} %)", { used: formatTokens(usage.contextTokens), total: formatTokens(window_), percent: Math.round((usage.contextTokens / window_) * 100) }) : t("0 av {total} tokens", { total: formatTokens(window_) })],
        [t("Tokens"), usage ? t("{input} inn, {output} ut", { input: formatTokens(usage.inputTokens), output: formatTokens(usage.outputTokens) }) : t("Ingen ennå")],
        [t("Kostnad"), usage?.costUsd != null ? formatCost(usage.costUsd) : t("Ingen pris satt")],
        [t("Tenkning"), effortLabel(current?.reasoning) || t("Modellens standard")],
        [inChatProject() ? t("Instruksjoner") : t("Personlighet"), inChatProject() ? t("Prosjektets egne instruksjoner") : lookupMessage(personalities().find((p) => p.id === personality())?.label) || t("Standard")],
        [t("Planmodus"), current?.planMode ? t("På") : t("Av")],
        [t("Grenser"), provider?.kind === "mock" ? t("Demo-modellen har ingen grenser") : t("Leverandøren rapporterer ikke grenser til appen ennå")],
      ],
    });
  };

  const openSide = async () => {
    const grid = gridFor(kode() ? codeScope(props.projectId) : "chat");
    await grid.loaded;
    const created = await createThreadFor(props.projectId, draftModel() ?? thread()?.modelId ?? null, { code: kode(), chatProjectId: thread()?.chatProjectId ?? props.chatProjectId });
    await patch(`/api/threads/${created.id}`, { title: "Sidesamtale" });
    const current = props.threadId();
    const pane = (current && grid.paneWith(current)?.id) || grid.focused();
    if (!grid.split(pane, "right", created.id)) {
      toast(t("Det er ikke plass til flere ruter. Sidesamtalen ligger i sidefanen."), "info");
    }
    if (chatProjectPageId() && inChatProject()) await openThread(created);
  };

  const panelPlan = () => kode() && (thread()?.planMode ?? draftPlan());
  const setPlan = async (next: boolean, message?: string) => {
    if (running()) return toast(t("Vent til kjøringen er ferdig, eller stopp den før du endrer planmodus."), "info");
    await patchThread({ planMode: next });
    toast(message ?? (next ? t("Planmodus er på. Modellen planlegger uten å endre filer.") : t("Planmodus er av.")), "info");
  };

  const runBuiltin = async (command: CommandInfo, args = "") => {
    const name = command.name;
    const id = props.threadId();
    const arg = args.trim();
    try {
      const codeAction = Object.hasOwn(codeSlashActions, name) ? codeSlashActions[name] : undefined;
      if (codeAction) return await codeAction({ projectId: props.projectId, threadId: id, arg });
      const threadAction = Object.hasOwn(threadSlashActions, name) ? threadSlashActions[name] : undefined;
      if (threadAction) return await threadAction({ thread: thread(), arg });
      switch (name) {
        case "sessions":
          openPalette("chats", arg);
          break;
        case "palette":
          openPalette("actions", arg);
          break;
        case "find": {
          const tools = props.conversationTools?.();
          if (!tools) return toast(t("Start en samtale for å søke i meldingene."), "info");
          tools.search();
          break;
        }
        case "retry": {
          const tools = props.conversationTools?.();
          if (!tools) return toast(t("Det finnes ikke et svar å prøve på nytt."), "info");
          await tools.retryLast();
          break;
        }
        case "temporary":
          await startTemporaryChat();
          break;
        case "tools":
          setToolsOpen(true);
          break;
        case "skills":
          actions.skills();
          break;
        case "usage":
          actions.settings("usage");
          break;
        case "settings":
          actions.settings(kode() ? "code" : "chat");
          break;
        case "config":
          actions.settings("config");
          break;
        case "shortcuts":
          actions.shortcuts();
          break;
        case "artifacts":
          openArtifacts();
          break;
        case "version": {
          const build = app.build;
          setInfo({ title: "Agentic Desktop", rows: [[t("Versjon"), build?.version ?? t("Ukjent")], [t("Bygg"), String(build?.build ?? t("Ukjent"))]] });
          break;
        }
        case "theme": {
          if (!arg) return actions.settings("appearance");
          switch (arg.toLowerCase()) {
            case "light": case "lys": return actions.theme("light");
            case "dark": case "mørk": return actions.theme("dark");
            case "system": return actions.theme("system");
            default: return toast(t("Bruk {light}, {dark} eller {system}.", { light: "/theme light", dark: "/theme dark", system: "/theme system" }), "info");
          }
        }
        case "babysit": {
          const status = await babysit(arg, thread(), props.projectId);
          if (textarea.isConnected) setInfo(status);
          break;
        }
        case "busy": {
          const value = arg.toLowerCase();
          if (value === "queue" || value === "steer") return await setBusyMode(value);
          if (value && value !== "status") return toast(t("Bruk /busy queue eller /busy steer."), "info");
          return setInfo({ title: t("Meldinger under kjøring"), text: busyMode() === "queue"
            ? t("Kø er standard i nye sendinger. /steer kan sende én melding ved neste steg.")
            : t("Straks er standard i nye sendinger. /queue kan legge én melding bak den aktive turen.") });
        }
        case "queue": {
          const items = id ? (await get<QueueSnapshot>(`/api/threads/${encodeURIComponent(id)}/queue`)).items : [];
          if (!textarea.isConnected || props.threadId() !== id) return;
          setInfo({ title: t("Kø"), ...(!items.length ? { text: t("Ingen meldinger venter i denne tråden.") } : {
            rows: items.map((item, index) => {
              const message = item.text || t("Melding med vedlegg");
              return [String(index + 1), item.steer ? t("Straks · {message}", { message }) : message];
            }),
          }) });
          break;
        }
        case "new": {
          const projectId = thread()?.chatProjectId ?? props.chatProjectId ?? null;
          if (arg) {
            const grid = gridFor(kode() ? codeScope(props.projectId) : "chat");
            const pane = grid.focused();
            const navigation = beginNavigation();
            const created = await createThreadFor(props.projectId, modelId(), { code: kode(), chatProjectId: projectId, title: arg });
            if (textarea.isConnected && navigation === currentNavigationGeneration() && pane === grid.focused()) await openThread(created);
          } else if (inChatProject()) await newChatIn(projectId);
          else await newThreadIn(props.projectId, kode());
          break;
        }
        case "mode":
          setMode(mode() === "code" ? "chat" : "code");
          break;
        case "model": {
          const query = arg.toLowerCase();
          if (!query) { setModelOpen(true); break; }
          const exact = app.models.filter(m => [m.id, m.name, m.model, modelDisplayName(m)].some(value => value.toLowerCase() === query));
          const matches = exact.length ? exact : app.models.filter(m => modelDisplayName(m).toLowerCase().includes(query));
          if (matches.length === 1) await setModel(matches[0].id);
          else {
            toast(matches.length ? t("Flere modeller passer «{arg}». Velg en i listen.", { arg }) : t("Fant ingen modell som heter «{arg}».", { arg }), "info");
            setModelOpen(true);
          }
          break;
        }
        case "reasoning": {
          const level = EFFORTS.find((e) => e.id === arg.toLowerCase() || ARG_WORDS[e.id] === arg.toLowerCase());
          const apply = async (value: ReasoningEffort | null) => {
            await patchThread({ reasoning: value });
            toast(value ? t("Tenkning: {effort}.", { effort: EFFORTS.find((e) => e.id === value)!.label }) : t("Tenkning: modellens standard."), "info");
          };
          if (level) await apply(level.id);
          else {
            setPicker({
              title: t("Tenkning"),
              items: [{ id: "", label: t("Modellens standard"), selected: !thread()?.reasoning }, ...EFFORTS.map((e) => ({ id: e.id, label: e.label, detail: e.id, selected: thread()?.reasoning === e.id }))],
              pick: (value) => void apply((value || null) as ReasoningEffort | null).catch(report),
            });
          }
          break;
        }
        case "agents":
          showPanel("agents");
          break;
        case "diff":
          showPanel("changes");
          break;
        case "stop":
          if (id) await post(`/api/threads/${id}/stop`);
          else toast(t("Ingen aktiv samtale å stoppe."), "info");
          break;
        case "context": {
          if (!id) return toast(t("Start en samtale for å se kontekstfordelingen."), "info");
          const usage = await get<ContextUsage>(`/api/threads/${id}/context`);
          if (props.threadId() !== id) return;
          setInfo({ title: t("Kontekst"), rows: [
            [t("Brukt"), usage.measured
              ? t("{used} av {total} tokens (leverandørmåling)", { used: formatTokens(usage.usedTokens), total: formatTokens(usage.contextWindow) })
              : t("{used} av {total} tokens (anslag)", { used: formatTokens(usage.usedTokens), total: formatTokens(usage.contextWindow) })],
            [t("Samtale"), t("{tokens} tokens", { tokens: formatTokens(usage.parts.messages) })],
            [t("Systeminstruksjoner"), t("{tokens} tokens", { tokens: formatTokens(usage.parts.system) })],
            [t("Verktøydefinisjoner"), t("{tokens} tokens · {tools} verktøy", { tokens: formatTokens(usage.parts.tools), tools: usage.tools })],
            [t("Komprimeringsreserve"), t("{tokens} tokens", { tokens: formatTokens(usage.parts.compactBuffer) })],
            [t("Ledig"), t("{tokens} tokens", { tokens: formatTokens(usage.parts.free) })],
          ] });
          break;
        }
        case "status":
          showStatus();
          break;
        case "compact":
          if (!id) return toast(t("Tråden er tom."), "info");
          await post(`/api/threads/${id}/compact`);
          break;
        case "fork":
          if (!id) return toast(t("Tråden er tom."), "info");
          if (running()) return toast(t("Vent til svaret er ferdig, eller stopp det før du forgrener tråden."), "info");
          await forkThread(id);
          break;
        case "goal":
          if (arg) {
            await patchThread({ goal: arg });
            toast(t("Målet er satt."), "info");
          } else if (thread()?.goal) setInfo({ title: t("Mål"), text: t("{goal}\n\nSkriv /goal med en ny tekst for å bytte det, eller fjern det i det festede sammendraget.", { goal: thread()!.goal! }) });
          else toast(t("Skriv målet etter kommandoen, for eksempel /goal Lag en kalkulator."), "info");
          break;
        case "plan": {
          const value = arg.toLowerCase();
          if (value === "status") return setInfo({ title: t("Planmodus"), text: thread()?.planMode ? t("På.") : t("Av.") });
          if (!value || value === "on" || value === "off") return await setPlan(value ? value === "on" : !thread()?.planMode);
          return toast(t("Bruk /plan on, /plan off eller /plan status."), "info");
        }
        case "worktree":
          if (props.projectId) openGitWorkspace(props.projectId, true);
          break;
        case "init":
          await actions.init();
          break;
        case "project":
          setPicker({
            title: t("Prosjekt for nye tråder"),
            items: [...sortedProjects().map((p) => ({ id: p.id, label: p.name, detail: p.path, selected: p.id === props.projectId })), { id: "", label: t("Velg en mappe…") }],
            pick: (value) => {
              if (!value) return setFolderPickerOpen(true);
              setProjectId(value);
              void newThreadIn(value);
            },
          });
          break;
        case "task":
          await newThreadIn(null);
          break;
        case "side":
          await openSide();
          break;
        case "personality": {
          const found = personalities().find((p) => p.id === arg.toLowerCase() || p.label.toLowerCase() === arg.toLowerCase() || lookupMessage(p.label).toLowerCase() === arg.toLowerCase());
          const apply = async (value: string) => {
            await patchThread({ personality: value });
            toast(t("Personlighet: {personality}.", { personality: lookupMessage(personalities().find((p) => p.id === value)!.label) }), "info");
          };
          if (found) await apply(found.id);
          else {
            setPicker({
              title: t("Personlighet"),
              items: personalities().map((p) => ({ id: p.id, label: lookupMessage(p.label), detail: !kode() && p.id === "standard" ? t("Følger standardvalget i Chat-personalisering") : p.text ? lookupMessage(p.text) : (p.prompt || t("Ingen ekstra stil")), selected: personality() === p.id })),
              pick: (value) => void apply(value).catch(report),
            });
          }
          break;
        }
        case "undo":
          await revertLastTurn(id);
          break;
        case "playtest":
          if (!props.projectId) break;
          if (arg.toLowerCase() === "stop") await stopPlaytest(props.projectId);
          else if (!arg || arg.toLowerCase() === "start") await startPlaytest(props.projectId);
          else toast(t("Bruk /playtest start eller /playtest stop."), "info");
          break;
        case "vscode":
          if (props.projectId) await openVscode(props.projectId);
          break;
        case "review":
        case "review-changes":
          if (!id) return toast(t("Tråden har ingen endringer å gjennomgå ennå."), "info");
          await post(`/api/threads/${id}/messages`, { text: arg, review: true });
          break;
        case "storage":
          actions.settings("storage");
          break;
        case "mcp":
          actions.settings("mcp");
          break;
        case "memories":
          if (chatProject()) await editChatProject(chatProject()!);
          else actions.settings("personalization");
          break;
        case "help":
          setHelpQuery(arg);
          if (!commands().length) loadCommands();
          break;
        default:
          toast(t("Kommandoen /{name} er ikke tilgjengelig.", { name }));
      }
    } catch (err) {
      report(err);
    }
  };

  const findCommand = (word: string, entries: CommandInfo[], skillOnly: boolean) => {
    const matches = (command: CommandInfo) => command.name === word || command.aliases?.includes(word);
    return entries.find(command => (skillOnly ? command.kind === "skill" : !command.slashReserved) && matches(command));
  };

  const pickCommand = (item: CommandInfo) => {
    const current = menu();
    if (current?.kind !== "command" && current?.kind !== "skill") return;
    setMenu(null);
    if (item.kind === "builtin") {
      const suffix = textarea.value.slice(current.end);
      if (item.args?.startsWith("<") || suffix.trim()) {
        replaceWord(current.start, current.end, `/${item.name}${suffix ? "" : " "}`);
        return;
      }
      replaceWord(current.start, current.end, "");
      void runBuiltin(item);
    } else {
      replaceWord(current.start, current.end, "");
      setSkill(item.name);
    }
  };

  const atLimit = () => chips().length + uploading() >= MAX_ATTACHMENTS;

  // Images from the disk, a paste or a drop. Each is uploaded on its own and becomes a chip.
  const addImages = async (files: File[]) => {
    for (const file of files) {
      if (!IMAGE_TYPES.includes(file.type)) {
        toast(t("{file} er ikke et bilde. Bare PNG, JPEG, WebP og GIF lastes opp her. Filer i prosjektet legger du ved med @.", { file: file.name || t("Filen") }), "info");
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        toast(t("{file} er for stort. Maks {max} MB per bilde.", { file: file.name || t("Bildet"), max: MAX_IMAGE_BYTES / 1024 / 1024 }), "info");
        continue;
      }
      if (atLimit()) return toast(limitText(), "info");
      setUploading((n) => n + 1);
      try {
        const data = await readBase64(file);
        const label = imageName(file.name, file.type, chips().flatMap((chip) => chip.kind === "image" ? [chip.label] : []));
        const { id } = await post<{ id: string }>("/api/images", { name: label, mime: file.type, data });
        setChips([...chips(), { kind: "image", imageId: id, name: label, label, key: id }]);
      } catch (err) {
        report(err);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const imagesFrom = (list: FileList | null | undefined) => [...(list ?? [])];

  // Text files from the disk: read here, checked for binary, and uploaded as text. Images that
  // come this way go to the image upload instead.
  const addTextFiles = async (files: File[]) => {
    for (const file of files) {
      if (IMAGE_TYPES.includes(file.type)) {
        await addImages([file]);
        continue;
      }
      const name = file.name || "fil";
      if (file.size > MAX_TEXT_UPLOAD_BYTES) {
        toast(t("{file} er for stor. Maks {max} kB per tekstfil.", { file: name, max: MAX_TEXT_UPLOAD_BYTES / 1024 }), "info");
        continue;
      }
      if (atLimit()) return toast(limitText(), "info");
      setUploading((n) => n + 1);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let text: string;
        try {
          if (bytes.subarray(0, 8192).includes(0)) throw new Error("binær");
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          toast(t("{file} er ikke en tekstfil, så den ble ikke lagt ved. Bilder legger du ved med Bilder.", { file: name }), "info");
          continue;
        }
        const { id } = await post<{ id: string }>("/api/uploads", { name, text });
        setChips([...chips(), { kind: "upload", uploadId: id, name, label: name, key: id }]);
      } catch (err) {
        report(err);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  // Siter: each excerpt becomes a quote card; the same excerpt twice is one card.
  const addCitations = (incoming: readonly string[]) => {
    const next = [...citations()];
    for (const quote of incoming) if (quote.trim() && !next.includes(quote)) next.push(quote);
    if (next.length > MAX_CITATIONS) toast(t("Du kan sitere maks {max} utdrag per melding.", { max: MAX_CITATIONS }), "info");
    setCitations(next.slice(0, MAX_CITATIONS));
  };

  // A file or folder from Prosjektfiler og mapper: the same chip as @ gives.
  const addPath = (item: MentionItem) => {
    closeAttach();
    textarea.focus();
    if (!item.path || chips().some((c) => c.key === item.path)) return;
    if (atLimit()) return toast(limitText(), "info");
    const kind = item.kind === "dir" ? "dir" : "file";
    setChips([...chips(), { kind, path: item.path, label: item.label, key: item.path }]);
  };

  const closeAttach = () => {
    setAttachOpen(false);
    setAttachView("menu");
  };

  // The + menu with the arrow keys: up and down, Home and End, and focus starts on the first row.
  const menuKeys = (event: KeyboardEvent) => {
    const items = [...(attachMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
      : event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : -1;
    if (next === -1) return;
    event.preventDefault();
    items[next].focus();
  };

  const pickMention = (item: MentionItem) => {
    const current = menu();
    if (current?.kind !== "mention") return;
    setMenu(null);
    if (atLimit()) {
      replaceWord(current.start, current.end, "");
      return toast(limitText(), "info");
    }
    const key = item.threadId ?? item.path ?? item.label;
    if (!chips().some((c) => c.key === key)) {
      const chip: Chip = item.kind === "thread"
        ? { kind: "thread", threadId: item.threadId!, label: item.label, key }
        : { kind: item.kind, path: item.path!, label: item.label, key };
      setChips([...chips(), chip]);
    }
    replaceWord(current.start, current.end, "");
  };

  // keepCitations: a command that does not use the quote cards (/btw, !shell) leaves them in place.
  const reset = (keepCitations = false) => {
    draftRevision++;
    if (!keepCitations) setCitations([]);
    setCompletion("");
    textarea.value = "";
    setCompletionRevision((revision) => revision + 1);
    drafts.delete(draftKey());
    setHasText(false);
    setChips([]);
    setSkill(null);
    setMenu(null);
  };

  const restoreHere = (key: string, failed: Draft) => {
    const restored = mergeDraft({ text: textarea.value, chips: chips(), skill: skill(), citations: citations() }, failed);
    draftRevision++;
    textarea.value = restored.text;
    drafts.set(key, restored.text);
    setHasText(restored.text.length > 0);
    setCompletionRevision((revision) => revision + 1);
    setChips(restored.chips);
    setSkill(restored.skill);
    setCitations(restored.citations ?? []);
  };

  const runSideCommand = async (name: "btw" | "background", args: string, raw: string, sourceChips: Chip[]) => {
    const id = props.threadId();
    if (!args.trim()) return toast(name === "btw"
      ? t("Skriv spørsmålet etter /btw. Utkastet er beholdt.")
      : t("Skriv oppgaven etter /background. Utkastet er beholdt."), "info");
    if (!id) return toast(t("/{name} bruker konteksten fra en samtale. Start samtalen først. Utkastet er beholdt.", { name }), "info");
    if (sourceChips.length) return toast(t("/{name} bruker samtalekonteksten. Fjern nye vedlegg før du sender denne kommandoen.", { name }), "info");
    const source = sideScope();
    const sourceDraftKey = draftKey();
    let acceptedRevision: number | undefined;
    const accepted = () => {
      // Text written while the request was starting belongs to the main conversation.
      if (sideAlive && sideScope() === source && textarea.value === raw && chips() === sourceChips && !skill()) { reset(true); acceptedRevision = draftRevision; }
      else if ((!sideAlive || sideScope() !== source) && draftOwners.get(sourceDraftKey) === draftOwner && drafts.get(sourceDraftKey) === raw) {
        drafts.delete(sourceDraftKey); draftParts.delete(sourceDraftKey);
      }
    };
    const failed = () => {
      if (sideAlive && sideScope() === source && acceptedRevision !== undefined && draftRevision === acceptedRevision && !textarea.value && !chips().length && !skill()) {
        textarea.value = raw; onInput();
      }
    };
    closeMenu();
    if (name === "btw") return btw.ask(id, args.trim(), accepted, failed);
    if (backgroundStarting()) return;
    const request = ++backgroundRequest;
    setBackgroundStarting(true);
    try {
      const result = await post<{ thread: Thread }>(`/api/threads/${id}/background`, { text: args });
      if (!result?.thread?.id) throw new Error(t("Serveren returnerte ingen bakgrunnsøkt."));
      const created = result.thread;
      if (!app.threads[created.id]) setApp("threads", created.id, created);
      accepted();
      if (sideAlive && sideScope() === source) setBackgrounds((list) => [created, ...list.filter((item) => item.id !== created.id)].slice(0, 8));
      toast(t("Bakgrunnsøkten er startet. Du kan fortsette her."), "info", { label: t("Åpne"), run: () => void openThread(app.threads[created.id] ?? created) });
    } catch (err) { report(err); }
    finally { if (backgroundRequest === request) setBackgroundStarting(false); }
  };

  // One thread per pane, also when a second message is sent before the first one has made it:
  // the second waits for the same promise instead of making a thread of its own.
  let creating: Promise<string> | null = null;
  let createdHere: string | null = null;
  const ensureThread = (sourceKey = draftKey(), selectedModel = draftModel()): Promise<string> => {
    const existing = props.threadId();
    if (existing) return Promise.resolve(existing);
    creating ??= (async () => {
      const projectId = props.projectId;
      const code = kode();
      const chatProjectId = props.chatProjectId;
      const reasoning = draftReasoning();
      const planMode = code && draftPlan();
      const chosen = draftPersonality();
      const tools = chatTools.draft();
      const created = await createThreadFor(projectId, selectedModel, { code, chatProjectId, planMode });
      if (reasoning !== undefined) await patch(`/api/threads/${created.id}`, { reasoning }).catch(report);
      if (chosen && !projectId && !chatProjectId) await patch(`/api/threads/${created.id}`, { personality: chosen }).catch(report);
      if (tools && !code) await patch(`/api/threads/${created.id}`, { chatTools: tools }).catch(report);
      if (!sideAlive || draftKey() !== sourceKey) return created.id;
      // Text or attachments entered while creation was pending belong to this new thread.
      // Transfer them before the parent changes threadId and mounts the thread's composer.
      createdHere = created.id;
      if (textarea.value) drafts.set(created.id, textarea.value);
      draftParts.set(created.id, { chips: chips().map(chip => ({ ...chip })), skill: skill(), citations: [...citations()] });
      draftOwners.set(created.id, draftOwner);
      draftRestorers.set(created.id, restoreHere);
      if (draftOwners.get(sourceKey) === draftOwner) { drafts.delete(sourceKey); draftParts.delete(sourceKey); draftOwners.delete(sourceKey); }
      props.onThreadCreated(created);
      return created.id;
    })().finally(() => (creating = null));
    return creating;
  };

  const [startingComparison, setStartingComparison] = createSignal(false);
  const submit = async () => {
    if (locked() || resolvingCommand() || startingComparison()) return;
    const sourceId = props.threadId();
    const sourceKey = draftKey();
    const raw = textarea.value;
    const text = raw.trim();
    if (uploading()) return toast(t("Vent til bildene er lastet opp."), "info");
    const startingChips = chips();
    const startingSkill = skill();
    const startingCitations = citations();
    const codeOnly = startingCitations.length > 0 && startingCitations.every((quote) => parseCodeCitation(quote));
    const cite = (value: string) => withCitations(startingCitations, value, codeOnly ? t("Kode fra prosjektet:") : t("Utdrag fra svaret:"));
    const attachments = startingChips.map(chipRef);
    if (attachments.length > MAX_ATTACHMENTS) return toast(limitText(), "info");
    let usedSkill = skill();
    let body: Record<string, unknown>;
    let deliveryOverride: boolean | undefined;

    if (kode() && !usedSkill && text.startsWith("!")) {
      const shell = text.slice(1).trim();
      if (!shell) return;
      if (!props.projectId) return toast(t("! krever Kode-modus og et prosjekt."));
      body = { text: "", shell };
    } else if (!usedSkill && /^[/$]\S+/.test(text)) {
      // Consume the command and one separator, retaining the user's remaining spaces/newlines.
      const invocation = /^[/$]([^\s/$]+)(?:[ \t]([\s\S]*)|\r?\n([\s\S]*))?$/.exec(raw.trimStart());
      const word = invocation?.[1].toLowerCase() ?? "";
      let args = invocation?.[2] ?? invocation?.[3] ?? "";
      // Hot reload keeps populated menus fresh; the server validates the skill again at send.
      // When initial loading is slow, do not send/reset an older snapshot over newer typing.
      let available = commands();
      if (!available.length) {
        setResolvingCommand(true);
        let found: CommandInfo[] | null;
        try { found = await loadCommands(); } finally { setResolvingCommand(false); }
        if (!commandsAlive || textarea.value !== raw || chips() !== startingChips || skill() !== startingSkill) return;
        if (!found) return toast(t("Kunne ikke hente kommandoene. Utkastet er beholdt."));
        available = found;
      }
      const known = findCommand(word, available, text.startsWith("$"));
      if (known) {
        const reason = commandUnavailable(known, commandScope(), lookupMessage);
        if (reason) { closeMenu(); return toast(reason, "info"); }
      }
      if (known?.kind === "builtin") {
        const name = known.name;
        const arg = args.trim();
        if (!known.args && arg) return toast(t("Bruk /{name} uten argumenter. Utkastet er beholdt.", { name }), "info");
        if (name === "btw" || name === "background") return runSideCommand(name, args, raw, startingChips);
        const hasArgSeparator = invocation?.[2] !== undefined || invocation?.[3] !== undefined;
        const listQueue = name === "queue" && (arg.toLowerCase() === "list" || !hasArgSeparator);
        if ((name === "queue" && !listQueue) || name === "steer") {
          if (name === "queue" && /^add(?:\s|$)/i.test(arg)) args = args.trimStart().replace(/^add(?:[ \t]|\r?\n)?/i, "");
          if (!args.trim()) return toast(t("Skriv meldingen etter /{name}. Utkastet er beholdt.", { name }), "info");
          body = { text: cite(args), attachments };
          deliveryOverride = name === "steer";
        } else {
          replaceWord(0, raw.length, "");
          return runBuiltin(known, args);
        }
      } else if (known?.kind === "skill") {
        usedSkill = known.name;
        body = { text: cite(args), skill: known.name, attachments };
      } else body = { text: cite(text), attachments };
    } else {
      // A quote card counts as text: a citation can be sent alone, or with a short comment.
      if (!text && !usedSkill && !attachments.length && !startingCitations.length) return;
      if (!text && attachments.length && !usedSkill && !startingCitations.length) return toast(t("Skriv en melding til vedleggene."), "info");
      body = { text: cite(usedSkill ? raw : text), attachments, ...(usedSkill ? { skill: usedSkill } : {}) };
    }

    // While the agent works, the setting decides whether the message waits or goes in at once.
    if (deliveryOverride !== undefined) body.steer = deliveryOverride;
    else if (running() && !("shell" in body)) body.steer = busyMode() === "steer";
    const models = comparing() && !/^[/$]/.test(text) && !("shell" in body) ? comparison.ids() : [];
    const grid = models.length ? gridFor(scopeOf({ projectId: props.projectId, mode: kode() ? "code" : "chat" })) : null;
    let paneId = "";
    if (grid) {
      setStartingComparison(true);
      try {
        await grid.loaded;
        if (!sideAlive || draftKey() !== sourceKey || textarea.value !== raw || chips() !== startingChips || skill() !== startingSkill || comparison.ids() !== models) return;
        if (!grid.canAddPanes(models.length - 1)) return toast(t("Det er plass til {count} ruter i et vindu.", { count: MAX_PANES }), "info");
        // The project landing opens its first accepted chat in the focused Chat pane.
        paneId = (sourceId && grid.paneWith(sourceId)?.id) || (props.onAccepted ? grid.focused() : props.paneKey);
      } finally { setStartingComparison(false); }
    }
    const usesCitations = !("shell" in body);
    const failedDraft = { text: raw, chips: startingChips, skill: startingSkill, citations: usesCitations ? startingCitations : [] };
    if (sourceId) setHandoffSent(handoffKey(sourceId, models[0] ?? modelId()));
    reset(!usesCitations);
    props.onSent();
    let saveFailed = false;
    let restoreKey = sourceKey;
    let accepted: string | null = null;
    const prepareFirst = async () => {
      const id = sourceId ?? await ensureThread(sourceKey, models[0] ?? draftModel());
      if (createdHere === id) restoreKey = id;
      if (models.length && (pendingModelSelection(id)?.modelId ?? app.threads[id]?.modelId) !== models[0]) {
        selectThreadModel(id, models[0]);
      }
      // The run must see the model and effort shown in the composer.
      for (;;) {
        const modelWrite = pendingModelSelection(id)?.saved;
        if (modelWrite) {
          try { await modelWrite; }
          catch (error) {
            if (!pendingModelSelection(id)) { saveFailed = true; throw error; }
          }
          continue;
        }
        const effortWrite = effortWrites.get(id);
        if (!effortWrite) break;
        const failure = await effortWrite.done;
        if (failure) { saveFailed = true; throw failure; }
      }
      return id;
    };
    if (grid) {
      const source = thread();
      const context = {
        projectId: props.projectId, mode: kode() ? "code" as const : "chat" as const,
        chatProjectId: source?.chatProjectId ?? props.chatProjectId,
        temporarySource: source?.temporary ? source.id : undefined,
        chatTools: kode() ? undefined : chatTools.tools(),
        planMode: source?.planMode ?? (kode() && draftPlan()), reasoning: chosenEffort(),
        personality: source?.personality ?? draftPersonality(),
      };
      setStartingComparison(true);
      const sent = await sendComparison({
        grid, paneId, modelIds: models, context, first: prepareFirst(), body,
        restoreDraft(index, threadId) {
          if (threadId || index === 0) restoreSentDraft(threadId ?? restoreKey, failedDraft);
          if (index === 0) setHandoffSent("");
        },
      }).finally(() => {
        if (comparison.ids() === models) comparison.clear();
        setStartingComparison(false);
      });
      // Even if the first send failed, reveal its draft beside any successful replies.
      if (sent.length && sideAlive && props.onAccepted) {
        accepted = props.threadId();
        if (!accepted && app.threads[sent[0]]) void openThread(app.threads[sent[0]]).catch(report);
      }
    } else {
      try {
        const id = await prepareFirst();
        await post(`/api/threads/${id}/messages`, body);
        accepted = id;
      } catch (err) {
        restoreSentDraft(restoreKey, failedDraft);
        setHandoffSent("");
        if (!saveFailed) report(err);
      }
    }
    // Keep a landing composer alive until attachments added during the request finish uploading.
    // Its cleanup can then hand the complete next draft to the opened thread.
    if (accepted && sideAlive && props.threadId() === accepted && props.onAccepted) setAcceptedThread(accepted);
  };

  const stop = () => {
    const id = props.threadId();
    if (id) post(`/api/threads/${id}/stop`).catch(report);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Tab" && (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)) return;
    if (event.key === "Escape" && app.settings.promptAutocomplete) {
      const visible = !!completion();
      completionDismissed = true;
      setCompletion("");
      setCompletionRevision((revision) => revision + 1);
      if (visible) { event.preventDefault(); return; }
    }
    if (event.key === "Tab" && completion() && textarea.value === completionPrefix() && textarea.selectionStart === textarea.value.length && textarea.selectionEnd === textarea.value.length) {
      event.preventDefault();
      const suffix = completion();
      setCompletion("");
      textarea.setRangeText(suffix, textarea.value.length, textarea.value.length, "end");
      onInput();
      return;
    }
    const current = menu();
    if (current && current.kind !== "shell" && itemCount() > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setSelected((selected() + delta + itemCount()) % itemCount());
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        if (event.key === "Tab" && (current.kind === "command" || current.kind === "skill")) {
          const item = commandItems()[selected()];
          const prefix = current.kind === "skill" ? "$" : "/";
          const separator = /\s/.test(textarea.value[current.end] ?? "") ? "" : " ";
          replaceWord(current.start, current.end, `${prefix}${item.name}${separator}`);
          // A pre-existing separator is retained, and the caret moves past it.
          if (!separator) textarea.setSelectionRange(textarea.selectionStart + 1, textarea.selectionStart + 1);
          closeMenu();
        }
        else if (current.kind === "command" || current.kind === "skill") pickCommand(commandItems()[selected()]);
        else pickMention(mentions()[selected()]);
        return;
      }
    }
    if (event.key === "Escape" && (current || picker() || info() || helpQuery() !== null)) {
      event.preventDefault();
      setMenu(null);
      setPicker(null);
      setInfo(null);
      setHelpQuery(null);
      return;
    }
    if (event.key === "Backspace" && !event.repeat && !textarea.value) {
      if (skill()) setSkill(null);
      else if (chips().length) setChips(chips().slice(0, -1));
      else if (citations().length) setCitations(citations().slice(0, -1));
      return;
    }
    // Enter sends, or with «Enter gir ny linje» Ctrl+Enter does (SPEC 21.8). Shift+Enter is a new line.
    if (event.key === "Enter" && !event.isComposing && (enterNewline() ? event.ctrlKey || event.metaKey : !event.shiftKey)) {
      event.preventDefault();
      void submit();
    }
  };

  const onInput = () => {
    draftRevision++;
    completionDismissed = false;
    setCompletionRevision((revision) => revision + 1);
    drafts.set(draftKey(), textarea.value);
    draftOwners.set(draftKey(), draftOwner);
    inspect();
  };

  const setModel = (id: string) => {
    setModelOpen(false);
    modelButton.focus({ preventScroll: true });
    comparison.clear();
    chooseSingleModel(id);
  };
  // The model menu and the favourite chips pick a model the same way. Shift adds it to a comparison.
  const pickModel = (id: string, shift: boolean, close = true) => {
    if (shift && allowCompare()) return comparison.toggle(id);
    if (close) return setModel(id);
    comparison.clear();
    chooseSingleModel(id);
  };
  onMount(() => {
    // Cleanup must retain this composer's original key even after the focused thread changes.
    const mountedDraftKey = draftKey();
    draftOwners.set(mountedDraftKey, draftOwner);
    draftRestorers.set(mountedDraftKey, restoreHere);
    const parts = draftParts.get(mountedDraftKey);
    if (parts) { setChips(parts.chips.map((chip) => ({ ...chip }))); setSkill(parts.skill); setCitations([...(parts.citations ?? [])]); }
    onCleanup(() => {
      const owner = createdHere ?? mountedDraftKey;
      for (const key of new Set([mountedDraftKey, owner])) if (draftRestorers.get(key) === restoreHere) draftRestorers.delete(key);
      if (!draftOwners.has(owner) || draftOwners.get(owner) === draftOwner) draftParts.set(owner, { chips: chips().map((chip) => ({ ...chip })), skill: skill(), citations: [...citations()] });
      if (createdHere && owner !== mountedDraftKey && draftOwners.get(mountedDraftKey) === draftOwner) { drafts.delete(mountedDraftKey); draftParts.delete(mountedDraftKey); draftOwners.delete(mountedDraftKey); }
    });
    const completionResize = new ResizeObserver(syncCompletionLayout);
    completionResize.observe(textarea);
    onCleanup(() => completionResize.disconnect());
    textarea.value = drafts.get(draftKey()) ?? "";
    if (carried && props.projectId && !props.threadId() && !textarea.value.trim()) {
      textarea.value = carried;
      drafts.set(draftKey(), carried);
      carried = null;
    }
    setHasText(textarea.value.length > 0);
    props.registerFill?.((text) => {
      textarea.value = text;
      textarea.focus();
      onInput();
    });
    if (props.autofocus && !matchMedia("(pointer: coarse)").matches) textarea.focus({ preventScroll: true });
    const subscriptions = [onSocket("skills.changed", () => void loadCommands()), onOpen(() => void loadCommands())];
    onCleanup(() => subscriptions.forEach((stop) => stop()));
    if (props.projectId) loadGitInfo(props.projectId);
  });

  createEffect(on(() => [props.projectId, kode(), inChatProject()], () => { setCommands([]); void loadCommands(); }));

  createEffect(() => {
    const key = props.threadId() ?? props.paneKey;
    const delivery = composerDeliveries()[key];
    if (!delivery) return;
    untrack(() => {
      draftRevision++;
      const { [key]: _taken, ...rest } = composerDeliveries();
      setComposerDeliveries(rest);
      const emptyBefore = !textarea.value.trim() && !chips().length && !skill() && !citations().length && !uploading();
      if (delivery.text) {
        const before = textarea.value;
        textarea.value = before ? `${before}\n\n${delivery.text}` : delivery.text;
      }
      if (delivery.citations?.length) addCitations(delivery.citations);
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      if (delivery.text) onInput();
      if (delivery.attachments?.length) {
        const incoming: Chip[] = [];
        for (const item of delivery.attachments) {
          const ref: AttachmentRef | undefined = item.kind === "image" && item.imageId ? { kind: "image", imageId: item.imageId, name: item.label }
            : item.kind === "upload" && item.uploadId ? { kind: "upload", uploadId: item.uploadId, name: item.label }
            : item.kind === "thread" && item.threadId ? { kind: "thread", threadId: item.threadId }
            : (item.kind === "file" || item.kind === "dir") && item.path ? { kind: item.kind, path: item.path } : undefined;
          if (ref) incoming.push({ ...ref, label: item.label, key: item.imageId ?? item.uploadId ?? item.threadId ?? item.path ?? item.label });
        }
        setChips([...chips(), ...incoming.filter((item) => !chips().some((current) => current.key === item.key))]);
      }
      void addImages(delivery.images);
      // One click asks: only from an empty field, on an idle thread with its folder in place.
      if (delivery.submit && emptyBefore && !delivery.images.length && !delivery.attachments?.length && !running() && !locked()) queueMicrotask(() => void submit());
    });
  });

  createEffect(on([chips, skill, citations], () => { draftRevision++; }, { defer: true }));

  // A moved queue message is recoverable even if its original move response was lost.
  // Local typing/deliveries win; the stored snapshot clears only when a message is accepted.
  createEffect(() => {
    const id = props.threadId();
    if (!id) return;
    let current = true;
    const revision = draftRevision;
    const off = onSocket("thread.event", ({ envelope }) => {
      if (envelope.threadId === id && envelope.event.type === "user.message" && !envelope.event.from) current = false;
    });
    void get<{ draft: { text: string; attachments?: Attachment[] } | null }>(`/api/threads/${id}/queued-draft`).then(({ draft }) => {
      if (!current || revision !== draftRevision || !draft || composerDeliveries()[id] || drafts.has(id) || draftParts.has(id) || textarea.value || chips().length || citations().length || uploading()) return;
      deliverToComposer(id, { text: draft.text, images: [], attachments: draft.attachments });
    }).catch(report);
    onCleanup(() => { current = false; off(); });
  });

  const queued = createMemo(() => {
    const id = props.threadId();
    return id ? (peekModel(id)?.queued() ?? []) : [];
  });
  createEffect(() => {
    const menu = queueMenu();
    if (menu && !queued().some((item) => item.messageId === menu.messageId)) setQueueMenu(null);
  });

  const modelControls = () => <>
    <Show when={steps().length} fallback={<div class="model-section"><div class="model-section-head">{t("Tenkeinnsats")}</div><p class="model-none">{t("Modellens standard")}</p></div>}>
      <div class="model-section" data-testid="model-effort">
        <div class="model-section-title"><span class="model-section-head" id={`${menuId}-effort-head`}>{t("Tenkeinnsats")}</span><span class="model-section-sub" title={buttonLabel()}>{buttonLabel()}</span></div>
        <div class="effort-pills" role="radiogroup" aria-labelledby={`${menuId}-effort-head`} onKeyDown={(e) => radioKeys(e)}>
          <button type="button" role="radio" class="effort-pill" aria-checked={visibleEffort() === null} tabindex={radioTabIndex(visibleEffort() === null, true, steps().some((step) => step === visibleEffort()))} onClick={() => setEffort(null)}>{t("Standard")}<span class="effort-check" aria-hidden="true"><Show when={visibleEffort() === null}><IconCheck size={13} /></Show></span></button>
          <For each={steps()}>{(step) => (
            <button type="button" role="radio" class="effort-pill" aria-checked={visibleEffort() === step} tabindex={visibleEffort() === step ? 0 : -1} onClick={() => setEffort(step)}>{effortLabel(step)}<span class="effort-check" aria-hidden="true"><Show when={visibleEffort() === step}><IconCheck size={13} /></Show></span></button>
          )}</For>
        </div>
      </div>
    </Show>
  </>;
  const permissionIconFor = () => permissionIcon(effectivePermission());

  return (
    <div class="composer-wrap">
      <BtwPanel controller={btw}/>
      <Show when={backgroundStarting()}><div class="background-starting" role="status">{t("Starter bakgrunnsøkt…")}</div></Show>
      <Show when={visibleBackgrounds().length}><div class="background-sessions" aria-label={t("Bakgrunnsøkter")} data-testid="background-sessions"><For each={visibleBackgrounds()}>{(snapshot) => {
        const child = () => app.threads[snapshot.id] ?? snapshot;
        return <button type="button" class="background-session" aria-label={t("Åpne bakgrunnsøkt: {title}", { title: child().title })} onClick={() => void openThread(child())}><IconBranch size={14}/><span>{child().title}</span><small>{STATE_LABEL[threadState(child())] || t("Ferdig")}</small></button>;
      }}</For></div></Show>
      <Show when={queued().length || running() || queueEdit()}>
        <div class="queue" data-testid="queue">
          <div class="queue-header">
            <span class="queue-label">{queued().length ? queued().every((q) => q.steer) ? t("Sendes inn i turen") : t("{count} i kø", { count: queued().length }) : t("Nye meldinger")}</span>
            <div class="queue-switch" role="group" aria-label={t("Meldinger mens agenten jobber")} data-testid="busy-switch">
              <button type="button" disabled={busySaving()} aria-pressed={busyMode() === "queue"} aria-label={t("Legg i kø")} title={t("Legg i kø: meldinger venter til turen er ferdig")} onClick={() => void setBusyMode("queue")}>{t("Kø")}</button>
              <button type="button" disabled={busySaving()} aria-pressed={busyMode() === "steer"} aria-label={t("Send med en gang")} title={t("Send med en gang: ved neste steg mellom verktøykall")} onClick={() => void setBusyMode("steer")}>{t("Straks")}</button>
            </div>
          </div>
          <For each={queued()}>{(q, index) => <div class="queue-entry" classList={{ editing: queueEdit()?.messageId === q.messageId }} data-message-id={q.messageId} data-steer={q.steer ? "" : undefined}>
            <span class="queue-order" aria-hidden="true">{index() + 1}</span>
            <span class="queue-item" classList={{ steer: !!q.steer }} title={q.steer ? t("Går inn i turen ved neste steg: {message}", { message: q.text }) : q.text}>{q.text}<Show when={q.attachments?.length}><span class="queue-attachments"> · {t("{count} vedlegg", { count: q.attachments!.length })}</span></Show></span>
            <Show when={q.steer}><span class="queue-tag" data-testid="queue-steer-tag">{t("Ved neste steg")}</span></Show>
            <Show when={!q.from}>
              {/* The quick actions: what is done to a waiting message, one click each. */}
              <span class="queue-actions" role="group" aria-label={t("Handlinger for kømeldingen")}>
                <Show when={!q.steer && q.steerable !== false}><button type="button" class="queue-now queue-steer" disabled={!!queueAction()} title={t("Styr turen: send akkurat denne inn i turen som kjører, ved neste steg")} aria-label={t("Send «{message}» med en gang", { message: q.text })} onClick={() => void steerOne(q.messageId)}><IconSend size={12} /><span>{t("Send nå")}</span></button></Show>
                <Show when={index() > 0}><button type="button" class="queue-now" disabled={!!queueAction()} title={t("Flytt opp")} aria-label={t("Flytt «{message}» opp i køen", { message: q.text })} onClick={() => { const id = props.threadId(); if (id) void moveOne(id, q.messageId, "up"); }}><IconChevronUp size={14} /></button></Show>
                <Show when={q.editable !== false}><button type="button" class="queue-now" disabled={!!queueAction()} title={t("Rediger")} aria-label={t("Rediger kømeldingen «{message}»", { message: q.text })} onClick={() => { const id = props.threadId(); if (id) editQueued(id, q.messageId, q.text); }}><IconPencil size={12} /></button></Show>
                <button type="button" class="queue-now queue-remove" disabled={!!queueAction()} aria-label={t("Fjern «{message}» fra køen", { message: q.text })} title={t("Fjern fra køen")} onClick={() => { const id = props.threadId(); if (id) void removeOne(id, q.messageId); }}><IconTrash size={12} /></button>
                <button type="button" class="queue-now" disabled={!!queueAction()} aria-label={t("Valg for kømeldingen «{message}»", { message: q.text })} aria-haspopup="menu" aria-expanded={queueMenu()?.messageId === q.messageId} onClick={(event) => { const id = props.threadId(); if (id) setQueueMenu({ threadId: id, messageId: q.messageId, anchor: { x: 0, y: 0, rect: event.currentTarget.getBoundingClientRect() } }); }}><IconDots size={14} /></button>
              </span>
            </Show>
          </div>}</For>
          <Show when={queueEdit()}>{(edit) => <div class="queue-editor">
            <label>{t("Rediger kømelding")}<textarea aria-label={t("Rediger kømelding")} value={edit().text} maxLength={200000} disabled={!!queueAction()} onInput={(event) => setQueueEdit({ ...edit(), text: event.currentTarget.value })} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setQueueEdit(null); } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void saveQueueEdit(); } }} /></label>
            <div><button type="button" class="btn btn-small" disabled={!!queueAction() || !edit().text.trim()} onClick={() => void saveQueueEdit()}>{t("Lagre melding")}</button><button type="button" class="btn btn-small" disabled={!!queueAction()} onClick={() => setQueueEdit(null)}>{t("Avbryt")}</button></div>
          </div>}</Show>
        </div>
      </Show>
      <Show when={!settingsOpen() && queueMenu()}>{(menu) => <ContextMenu anchor={menu().anchor} label={t("Kømelding")} entries={queueEntries()} onClose={() => setQueueMenu(null)} />}</Show>
      {/* v1.4.0, Enkelt meldingsfelt (Innstillinger → Utseende → Arbeidsflate): once the thread has
          started, the project, environment and branch chips are left out, so the field is one calm
          box. The start page keeps them, since that is where the project is chosen; a goal stays. */}
      <Show when={kode() && (!chipsHidden() || thread()?.goal)}>
      <div class="composer-context" classList={{ "composer-context-quiet": chipsHidden() }}>
        <Show when={!chipsHidden()}>
        <Popover
          class="context-anchor"
          fixed portal returnFocus
          open={pickerOpen()}
          onClose={projectPicker.close}
          trigger={
            <button type="button" class="context-chip" data-testid="project-picker" ref={projectChip} aria-haspopup="dialog" aria-expanded={pickerOpen()} title={project()?.path ?? t("Velg prosjekt")} onPointerDown={(event) => { if (pickerOpen()) event.preventDefault(); }} onClick={(event) => { const closing = pickerOpen(); projectPicker.toggle(); if (closing) event.currentTarget.focus({ preventScroll: true }); }} onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); projectPicker.show(); } }}>
              <Show when={project()} fallback={<IconFolder size={15} />}><ProjectGlyph project={project()!} size={15} /></Show>
              <span>{project()?.name ?? t("Velg prosjekt")}</span>
            </button>
          }
        >
          <ProjectPicker current={props.projectId} paneKey={props.paneKey} onDone={projectPicker.close} onCancel={() => { projectPicker.close(); projectChip?.focus({ preventScroll: true }); }} />
        </Popover>
        <Show when={project()}>{(current) => <ProjectEnvironmentPicker project={current()} paneKey={props.paneKey} />}</Show>
        <Show when={!strip()}>
        <button type="button" class="context-chip" title={t("Kjører på denne maskinen")} onClick={() => setInfo({ title: t("Lokal"), text: localText() })}>
          <IconLaptop size={15} /><span>{t("Lokal")}</span>
        </button>
        </Show>
        <Show when={!strip() && project() && branch()}>
          <span class="context-chip static" data-testid="branch" title={branchInfo()?.detached ? t("Ingen gren, HEAD peker på en commit. Lest fra .git/HEAD.") : t("Gjeldende gren. Bruk prosjektets tannhjul for grener og arbeidstrær.")}>
            <IconBranch size={15} /><span>{branch()}</span>
          </span>
        </Show>
        </Show>
        <Show when={thread()?.goal}>
          <GoalLine thread={thread()!} variant="composer" />
        </Show>
      </div>
      </Show>
      {/* Round 14 (SPEC 30.5): the folder is gone, so a bar takes the field's place. The form stays,
          hidden and locked, so its state and the draft are there again when the folder is back. */}
      <Show when={locked() ? project() : undefined}>{(p) => <FolderMissingBar project={p()} />}</Show>
      <Show when={!locked() && handoff()}>{(pending) => (
        <div class="context-handoff" role="status" data-testid="context-handoff">
          <span class="context-handoff-dot" aria-hidden="true" />
          <span class="context-handoff-text">
            <strong>{t("Kontekstoverføring venter")}</strong>
            <span class="context-handoff-detail">{t("Bytter fra {from} til {to} ved neste melding", { from: pending().from, to: pending().to })}</span>
          </span>
          <Show when={pending().back}>
            <button type="button" class="context-handoff-undo" title={t("Gå tilbake til {model}", { model: pending().from })} onClick={() => { selectThreadModel(pending().threadId, pending().back!); textarea?.focus({ preventScroll: true }); }}>{t("Angre")}</button>
          </Show>
        </div>
      )}</Show>
      <form
        class="composer"
        classList={{ busy: running(), locked: locked(), "composer-large": composerLarge() }}
        data-locked={locked() ? "true" : undefined}
        hidden={locked()}
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
        onDragOver={(e) => {
          if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          const files = imagesFrom(e.dataTransfer?.files);
          if (!files.length) return;
          e.preventDefault();
          void addTextFiles(files);
        }}
      >
        <Show when={comparing()}>
          <div class="compare-models" role="group" aria-label={buttonLabel()} data-testid="compare-models">
            <For each={comparison.ids()}>{id => {
              const model = () => modelFor(id);
              return <button type="button" class="compare-model-chip" aria-label={t("Fjern {name}", { name: modelName(id) })} onClick={() => comparison.toggle(id)}>
                <ProviderIcon provider={app.providers.find(p => p.id === model()?.providerId)} model={model()} size={14} decorative />
                <span>{modelName(id)}</span><IconClose size={10} />
              </button>;
            }}</For>
            <button type="button" class="compare-clear" onClick={comparison.clear}>{t("Avbryt")}</button>
          </div>
        </Show>
        <Show when={menu()}>
          <div ref={slashMenu} id={menuId} class="slash-menu" role={hasSuggestions() ? "listbox" : undefined} aria-label={t("Kommandoer, skills og vedlegg")} data-testid="composer-menu">
            <Show when={hasSuggestions() && itemCount() > 0}>
              <div class="menu-heading" aria-hidden="true"><InlineCopy text={t("{tab} fullfører · {arrows} velger · {escape} lukker")} parts={{ tab: <kbd>Tab</kbd>, arrows: <kbd>↑↓</kbd>, escape: <kbd>Esc</kbd> }} /></div>
            </Show>
            <Show when={menu()!.kind === "command" || menu()!.kind === "skill"}>
              <div class="menu-heading">{menu()!.kind === "skill" ? t("Skills") : t("Kommandoer")}</div>
              <For each={commandItems()} fallback={<div class="menu-empty">{menu()!.kind === "skill"
                ? t("Ingen skills funnet.")
                : exactCommandRestriction(menu()!.query.toLowerCase()) ?? t("Ingen treff")}</div>}>
                {(item, index) => (
                  <>
                  <Show when={!menu()!.query && (index() === 0 || commandGroup(commandItems()[index() - 1]) !== commandGroup(item))}>
                    <div class="menu-heading slash-category" aria-hidden="true">{lookupMessage(COMMAND_GROUPS[commandGroup(item)])}</div>
                  </Show>
                  <button
                    type="button"
                    role="option"
                    id={optionId(index())}
                    tabindex="-1"
                    class="menu-item command-item"
                    classList={{ selected: index() === selected() }}
                    aria-selected={index() === selected()}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => pickCommand(item)}
                  >
                    {(() => {
                      const Icon = item.kind === "skill" ? IconSpark : COMMAND_ICONS[item.name] ?? IconCode;
                      return <Icon size={14} />;
                    })()}
                    <span class="menu-name">{menu()!.kind === "skill" ? "$" : "/"}{item.name}</span>
                    <Show when={item.args && index() === selected()}><span class="menu-args">{item.kind === "skill" ? item.args : argsText(item.args!)}</span></Show>
                    <span class="menu-desc">{item.kind === "builtin" ? lookupMessage(item.description) : item.description}</span>
                    <Show when={item.kind === "skill"}><span class="menu-tag">{item.source === "project" ? t("prosjekt") : item.source === "app" ? t("app") : t("skill")}</span></Show>
                  </button>
                  </>
                )}
              </For>
            </Show>
            <Show when={menu()!.kind === "mention"}>
              <For each={mentions()} fallback={<div class="menu-empty">{t("Ingen treff")}</div>}>
                {(item, index) => (
                  <button
                    type="button"
                    role="option"
                    id={optionId(index())}
                    tabindex="-1"
                    class="menu-item"
                    classList={{ selected: index() === selected() }}
                    aria-selected={index() === selected()}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => pickMention(item)}
                  >
                    {item.kind === "thread" ? <IconBranch size={14} /> : item.kind === "dir" ? <IconFolder size={14} /> : <IconFile size={14} />}
                    <span class="menu-name">{item.label}</span>
                    <Show when={item.kind === "thread"}><span class="menu-tag">{item.running ? t("kjører") : t("tråd")}</span></Show>
                  </button>
                )}
              </For>
            </Show>
            <Show when={menu()!.kind === "shell"}>
              <div class="menu-item static">
                <IconTerminal size={14} />
                <span class="menu-desc">{props.projectId ? t("Kjør kommandoen i prosjektmappen, med vanlige tillatelser") : t("! krever Kode-modus og et prosjekt")}</span>
              </div>
            </Show>
          </div>
        </Show>
        <Show when={citations().length}>
          <ul class="composer-citations" aria-label={t("Sitater")} data-testid="composer-citations">
            <For each={citations()}>
              {(quote, index) => {
                const code = parseCodeCitation(quote);
                const full = code ? `${code.label}\n${code.code}` : quote;
                return (
                <li class="cite-card" classList={{ "cite-card-code": !!code }} data-testid="cite-card" data-cite-kind={code ? "code" : "text"} title={full.length > 600 ? `${full.slice(0, 600)}…` : full}>
                  <Show when={code} fallback={<><IconQuote size={14} /><span class="cite-text">{quote}</span></>}>
                    {(cited) => (
                      <>
                        <IconCode size={14} />
                        <span class="cite-body">
                          <span class="cite-label">{cited().label}</span>
                          <span class="cite-text cite-code">{cited().code}</span>
                        </span>
                      </>
                    )}
                  </Show>
                  <button type="button" class="cite-x" title={t("Fjern sitatet")} aria-label={t("Fjern sitat {number}", { number: index() + 1 })} onClick={() => {
                    setCitations(citations().filter((_, i) => i !== index()));
                    textarea.focus({ preventScroll: true });
                  }}><IconClose size={11} /></button>
                </li>
                );
              }}
            </For>
          </ul>
        </Show>
        <Show when={chips().length || skill() || uploading()}>
          <div class="chips composer-attachments" role="region" aria-label={t("Vedleggsrad")} tabindex="0" data-testid="attachment-strip" title={t("Rull bortover for å se alle vedlegg")}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              const row = event.currentTarget;
              if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); row.scrollLeft += event.key === "ArrowRight" ? 120 : -120; }
              else if (event.key === "Home" || event.key === "End") { event.preventDefault(); row.scrollLeft = event.key === "Home" ? 0 : row.scrollWidth; }
            }}
            on:wheel={{ passive: false, handleEvent: (event: WheelEvent) => {
              const row = event.currentTarget as HTMLDivElement;
              if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) > 0 || row.scrollWidth <= row.clientWidth) return;
              const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1);
              const next = Math.max(0, Math.min(row.scrollWidth - row.clientWidth, row.scrollLeft + delta));
              if (next !== row.scrollLeft) { event.preventDefault(); row.scrollLeft = next; }
            } }}>
            <Show when={skill()}>
              <span class="chip chip-skill"><IconSpark size={12} />/{skill()}
                <button type="button" class="chip-x" title={t("Fjern skillen")} aria-label={t("Fjern {name}", { name: `/${skill()}` })} onClick={() => setSkill(null)}><IconClose size={11} /></button>
              </span>
            </Show>
            <For each={chips()}>
              {(chip) => (
                <Show
                  when={chip.kind === "image" && chip}
                  keyed
                  fallback={
                    <span class="chip-wrap">
                      <AttachmentChip attachment={chipAttachment(chip)} />
                      <button type="button" class="chip-x" title={t("Fjern vedlegget")} aria-label={t("Fjern {name}", { name: chip.label })} onClick={() => setChips(chips().filter((c) => c.key !== chip.key))}><IconClose size={11} /></button>
                    </span>
                  }
                >
                  {(image) => (
                    <span class="chip-image" data-testid="image-chip" title={image.label}>
                      <button type="button" class="chip-image-view" title={t("Vis {label} i full størrelse", { label: image.label })} aria-label={t("Vis {label}", { label: image.label })} onClick={() => showImage(imageUrl(image.imageId), image.label)}>
                        <img src={imageUrl(image.imageId)} alt={image.label} />
                      </button>
                      <button type="button" class="chip-image-x" title={t("Fjern bildet fra meldingen")} aria-label={t("Fjern {name}", { name: image.label })} onClick={() => setChips(chips().filter((c) => c.key !== chip.key))}><IconClose size={10} /></button>
                    </span>
                  )}
                </Show>
              )}
            </For>
            <Show when={uploading()}>
              <span class="chip chip-uploading"><span class="spinner" />{t("Laster opp {count} vedlegg", { count: uploading() })}</span>
            </Show>
          </div>
        </Show>
        <Show when={chips().length >= MAX_ATTACHMENTS}>
          <div class="attach-limit" role="status" data-testid="attach-limit">{t("Du kan legge ved maks {max} bilder og filer per melding. Fjern et vedlegg for å legge til et nytt.", { max: MAX_ATTACHMENTS })}</div>
        </Show>
        <div class="composer-input">
          <textarea
            ref={textarea}
            rows={1}
            placeholder={locked() ? t("Mappen mangler. Velg mappen på nytt for å skrive her.") : kode() ? "" : enterNewline() ? t("Spør om hva som helst ({shortcut} sender)", { shortcut: displayKeys("Mod+Enter") }) : t("Spør om hva som helst")}
            aria-placeholder={locked() || !kode() ? undefined : composerTriggers()
              ? (enterNewline()
                ? t("Spør om hva som helst ({shortcut} sender)", { shortcut: displayKeys("Mod+Enter") })
                : t("Spør om hva som helst"))
              : (enterNewline()
                ? t("Spør om hva som helst. / for kommandoer, @ for filer, $ for skills. {shortcut} sender.", { shortcut: displayKeys("Mod+Enter") })
                : t("Spør om hva som helst. @ filer, $ skills, / kommandoer"))}
            aria-label={t("Melding")}
            aria-autocomplete="list"
            aria-describedby={completion() ? `${menuId}-completion-status` : undefined}
            aria-controls={hasSuggestions() ? menuId : undefined}
            aria-activedescendant={hasSuggestions() && itemCount() > 0 ? optionId(selected()) : undefined}
            disabled={locked()}
            spellcheck={false}
            onInput={onInput}
            onKeyDown={onKeyDown}
            onKeyUp={(event) => {
              if (!event.isComposing && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) inspect();
                setCompletionRevision((revision) => revision + 1);
              }
            }}
            onSelect={() => { if (textarea.selectionStart !== textarea.selectionEnd) { closeMenu(); setCompletionRevision((revision) => revision + 1); } }}
            onCompositionStart={() => { composing = true; closeMenu(); setCompletionRevision((revision) => revision + 1); }}
            onCompositionEnd={() => { composing = false; onInput(); }}
            onClick={() => { inspect(); setCompletionRevision((revision) => revision + 1); }}
            onFocus={() => setCompletionFocused(true)}
            onScroll={syncCompletionLayout}
            onPaste={(e) => {
              const files = imagesFrom(e.clipboardData?.files).filter((f) => f.type.startsWith("image/"));
              if (!files.length) return;
              e.preventDefault();
              void addImages(files);
            }}
            onBlur={() => { setCompletionFocused(false); setTimeout(() => {
              // A click in the menu blurs the field for a moment. A blur from before the menu opened
              // (focus went to the + menu and came back) must not close the menu that opened since.
              if (document.activeElement !== textarea) closeMenu();
            }, 120); }}
          />
          <Show when={completion()}>
            <div ref={completionOverlay} class="composer-completion" aria-hidden="true" data-testid="prompt-completion"><span class="composer-completion-prefix">{completionPrefix()}</span><span data-testid="prompt-completion-suffix">{completion()}</span></div>
            <span id={`${menuId}-completion-status`} class="sr-only" role="status">{t("Forslag: {suggestion}. Trykk Tab for å sette inn, eller Escape for å avvise.", { suggestion: completion() ?? "" })}</span>
          </Show>
          {/* The three helpers and what they do (SPEC 21.1). v1.4.1: one calm line in plain words, with
              no boxes around the keys; in a narrow pane it ends in an ellipsis instead of wrapping. */}
          <Show when={kode() && !hasText() && !locked()}>
            <div class="composer-hint" aria-hidden="true" data-testid="composer-hint">
              <span class="hint-main">{composerTriggers() ? t("Spør om hva som helst") : t("Spør om hva som helst. @ filer, $ skills, / kommandoer")}</span>
              <Show when={enterNewline()}>
                <span class="hint-send">{t("{shortcut} sender", { shortcut: displayKeys("Mod+Enter") })}</span>
              </Show>
            </div>
          </Show>
        </div>
        <input
          ref={fileInput}
          type="file"
          class="composer-file"
          tabindex="-1"
          aria-hidden="true"
          data-testid="image-input"
          accept={IMAGE_TYPES.join(",")}
          multiple
          onChange={(e) => {
            const files = imagesFrom(e.currentTarget.files);
            e.currentTarget.value = "";
            void addImages(files);
          }}
        />
        <input
          ref={textInput}
          type="file"
          class="composer-file"
          tabindex="-1"
          aria-hidden="true"
          data-testid="text-file-input"
          multiple
          onChange={(e) => {
            const files = imagesFrom(e.currentTarget.files);
            e.currentTarget.value = "";
            void addTextFiles(files);
          }}
        />
        {/* Arbeidsflate → Snarveiknapper i meldingsfeltet. Off in Rolig: typing /, $ or @ and the +
            menu do the same, so the row is only there for those who want the buttons. */}
        <Show when={composerTriggers()}>
        <div class="composer-triggers" role="group" aria-label={t("Kommandoer, skills og vedlegg")}>
          <For each={[
            { kind: "command", symbol: "/" as const, label: () => t("Kommandoer"), tip: () => t("Åpne listen over /-kommandoer") },
            { kind: "skill", symbol: "$" as const, label: () => t("Skills"), tip: () => t("Velg en skill for meldingen") },
            { kind: "mention", symbol: "@" as const, label: () => t("Filer"), tip: mentionTip },
          ]}>{item =>
            <button type="button" class="composer-trigger" data-testid={`composer-trigger-${item.kind}`}
              disabled={locked()} title={item.tip()} aria-haspopup={item.kind !== "mention" || props.projectId ? "listbox" : undefined}
              // @ without a project only explains itself: it stays in the row, quieter, and says why.
              data-unavailable={item.kind === "mention" && !props.projectId ? "" : undefined}
              aria-description={item.kind === "mention" && !props.projectId ? mentionTip() : undefined}
              aria-expanded={menu()?.kind === item.kind} aria-controls={menu()?.kind === item.kind ? menuId : undefined}
              onPointerDown={e => e.preventDefault()} onClick={() => insertTrigger(item.symbol)}>
              <span class="trigger-symbol" aria-hidden="true">{item.symbol}</span><span class="trigger-label">{item.label()}</span>
            </button>
          }</For>
        </div>
        </Show>
        <ComposerFavorites
          chosen={comparing() ? comparison.ids() : [modelFor(modelId() ?? app.settings.defaultModelId)?.id ?? ""]}
          disabled={locked()}
          onPickModel={(id, shift) => pickModel(id, shift, false)}
        />
        <div class="composer-foot">
          {/* The attach button: the + in Standard, a paperclip in Romslig (T3-stil). Both open the
              same menu: project files and folders (Kode), files from the machine, images and the
              slash commands. */}
          <Popover
            open={attachOpen()}
            onClose={closeAttach}
            returnFocus
            trigger={
              <button
                type="button"
                class="foot-icon"
                classList={{ "attach-clip": composerLarge() }}
                data-testid={composerLarge() ? "attach-files" : "attach-plus"}
                title={kode()
                  ? t("Legg ved prosjektfiler, mapper, filer eller bilder, eller åpne kommandoene (maks {max} vedlegg)", { max: MAX_ATTACHMENTS })
                  : t("Legg ved filer eller bilder, eller åpne kommandoene (maks {max} vedlegg)", { max: MAX_ATTACHMENTS })}
                aria-label={composerLarge() ? t("Legg ved filer eller bilder") : t("Legg ved")}
                aria-haspopup="menu"
                aria-expanded={attachOpen()}
                disabled={composerLarge() && locked()}
                onClick={() => (attachOpen() ? closeAttach() : setAttachOpen(true))}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    setAttachOpen(true);
                  }
                }}
              >
                <Show when={composerLarge()} fallback={<IconPlus size={18} />}><IconPaperclip size={17} /></Show>
              </button>
            }
          >
            <Show
              when={attachView() === "menu"}
              fallback={<ProjectPathPicker projectId={props.projectId!} onPick={addPath} onBack={() => setAttachView("menu")} />}
            >
              <div
                class="menu-list attach-menu"
                role="menu"
                aria-label={t("Legg ved")}
                ref={(el) => {
                  attachMenu = el;
                  requestAnimationFrame(() => el.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus());
                }}
                onKeyDown={menuKeys}
              >
                <Show when={kode()}>
                  <button type="button" role="menuitem" class="menu-item" disabled={!props.projectId || atLimit()} title={!props.projectId ? t("Krever et prosjekt") : atLimit() ? limitText() : t("Velg filer og mapper fra prosjektet")} onClick={() => setAttachView("paths")}>
                    <IconFolderOpen size={15} /><span class="menu-name">{t("Prosjektfiler og mapper")}</span><kbd class="menu-keys">@</kbd>
                  </button>
                </Show>
                <button type="button" role="menuitem" class="menu-item" disabled={atLimit()} title={atLimit() ? limitText() : t("Tekstfiler fra maskinen, maks {max} kB per fil", { max: MAX_TEXT_UPLOAD_BYTES / 1024 })} onClick={() => { closeAttach(); textInput.click(); }}>
                  <IconFile size={15} /><span class="menu-name">{t("Last opp filer fra maskinen")}</span>
                </button>
                <button type="button" role="menuitem" class="menu-item" disabled={atLimit()} title={atLimit() ? limitText() : t("PNG, JPEG, WebP eller GIF, maks 3 MB per bilde")} onClick={() => { closeAttach(); fileInput.click(); }}>
                  <IconImage size={15} /><span class="menu-name">{t("Bilder")}</span>
                </button>
                <div class="menu-sep" role="separator" />
                <button type="button" role="menuitem" class="menu-item" title={inChatProject() ? t("Åpne listen over /-kommandoer") : t("Åpne listen over /-kommandoer og skills")} onClick={() => { closeAttach(); insertTrigger("/"); }}>
                  <IconCode size={15} /><span class="menu-name">{t("Skråstrekkommandoer")}</span><kbd class="menu-keys">/</kbd>
                </button>
                <div class="menu-foot">{t("{count} av {max} vedlegg", { count: chips().length, max: MAX_ATTACHMENTS })}</div>
              </div>
            </Show>
          </Popover>
          <Show when={!kode()}>
            <ChatToolButton state={chatTools} chatProject={chatProject()} open={toolsOpen} setOpen={setToolsOpen} />
          </Show>
          <span class="composer-spacer" />
          <Popover
            open={modelOpen()}
            onClose={() => setModelOpen(false)}
            align="right"
            stable
            class="model-anchor"
            fixed
            portal
            returnFocus
            trigger={
              <button type="button" ref={modelButton} class="foot-chip model-button" data-testid="model-button" title={t("{model}: velg modell", { model: buttonLabel() })} aria-label={t("Velg modell: {model}", { model: buttonLabel() })} aria-haspopup="dialog" aria-expanded={modelOpen()} onClick={() => setModelOpen(!modelOpen())} onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                event.preventDefault();
                setModelOpen(true);
              }}>
                <Show when={modelFor(comparison.ids()[0] ?? modelId())}>{(chosen) => <ProviderIcon provider={app.providers.find((p) => p.id === chosen().providerId)} model={chosen()} size={14} decorative />}</Show>
                <span class="model-label">{buttonLabel()}</span>
                <Show when={panelPlan() || (!comparing() && steps().length)}><span class="model-effort" data-testid="model-button-effort">{panelPlan() ? t("Plan") : effortLabel(visibleEffort()) || t("Standard")}</span></Show>
              </button>
            }
          >
            <ModelMenu
              chosen={modelId() ?? app.settings.defaultModelId}
              comparing={comparison.ids()}
              allowCompare={allowCompare()}
              onPick={pickModel}
              onManage={() => { setModelOpen(false); setSettingsOpen("models"); }}
              permission={kode() ? { mode: effectivePermission(), onOpen: () => { setModelOpen(false); setPermissionOpen(true); } } : undefined}
            >{modelControls()}</ModelMenu>
          </Popover>
          {/* Kode: the permission sits beside the model and opens the compact Tillatelser popover. */}
          <Show when={kode()}>
            <Popover
              open={permissionOpen()}
              onClose={() => setPermissionOpen(false)}
              align="right"
              stable
              class="permission-anchor"
              panelClass="permission-panel"
              fixed
              portal
              returnFocus
              trigger={
                <button type="button" class="foot-chip permission-button" data-testid="permission-button" data-mode={effectivePermission()}
                  title={t("Tillatelse: {mode}", { mode: permissionLabel(effectivePermission()) })}
                  aria-label={t("Tillatelse: {mode}", { mode: permissionLabel(effectivePermission()) })}
                  aria-haspopup="dialog" aria-expanded={permissionOpen()} onClick={() => setPermissionOpen(!permissionOpen())}>
                  <Dynamic component={permissionIconFor()} size={15} />
                  <span>{permissionLabel(effectivePermission())}</span>
                </button>
              }
            >
              <PermissionChoices project={project()} cap={thread()?.permissionCap} plan={panelPlan()}
                planDisabled={running()}
                onPlan={(next) => { if (props.threadId()) void setPlan(next).catch(report); else setDraftPlan(next); }} />
            </Popover>
          </Show>
          <ContextRing threadId={props.threadId} modelId={modelId} projectId={props.projectId} />
          <Dictation draft={draftKey()} disabled={locked()} error={text => setInfo({ title: t("Diktering"), text })} insert={text => { textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, 'end'); onInput(); textarea.focus(); }} />
          <Show when={running()}>
            <button type="button" class="send-button stop" title={t("Stopp kjøringen")} aria-label={t("Stopp")} onClick={stop}><IconStop size={14} /></button>
          </Show>
          <Show when={!running() || hasText() || citations().length > 0}>
            <button type="submit" class="send-button" title={t("Send meldingen ({shortcut})", { shortcut: displayKeys(sendKeys()) })} data-keys={displayKeys(sendKeys())} aria-label={t("Send")} disabled={locked() || startingComparison() || (!hasText() && !skill() && !citations().length)}><IconSend /></button>
          </Show>
        </div>
      </form>
      <Show when={strip()}>
        <div class="composer-strip" data-testid="composer-strip">
          <span class="composer-strip-item" title={thread()?.worktreePath ?? project()?.path}>
            {thread()?.worktreePath ? <IconWorktree size={13} /> : <IconFolder size={13} />}
            <span>{thread()?.worktreePath ? t("Arbeidstre") : t("Gjeldende mappe")}</span>
          </span>
          <Show when={stripBranch()}>
            {(name) => <span class="composer-strip-item composer-strip-branch" data-testid="composer-strip-branch" title={t("Gren: {name}", { name: name() })}><IconBranch size={13} /><span>{name()}</span></span>}
          </Show>
          <Show when={thread()?.linkedPr}>{(pr) => <LinkedPrChip pr={pr()} />}</Show>
        </div>
      </Show>
      <Show when={helpQuery() !== null}>
        <div class="help-card" role="dialog" aria-label={t("Hjelp")} onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          setHelpQuery(null);
          textarea.focus();
        }}>
          <div class="help-head"><strong>{t("Kommandoer og skills")}</strong>
            <button type="button" class="icon-button" title={t("Lukk")} aria-label={t("Lukk")} onClick={() => { setHelpQuery(null); textarea.focus(); }}><IconClose size={14} /></button>
          </div>
          <CommandList commands={availableCommands()} initialQuery={helpQuery() ?? ""} focusSearch />
        </div>
      </Show>
      <Show when={picker()} keyed>
        {(current) => (
          <div class="help-card picker-card" role="dialog" aria-label={current.title} onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setPicker(null);
              textarea.focus();
              return;
            }
            // Up and down move between the choices, as in the other menus.
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
            if (!options.length) return;
            event.preventDefault();
            const at = options.indexOf(document.activeElement as HTMLElement);
            options[at < 0 ? 0 : (at + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length].focus();
          }}>
            <div class="help-head"><strong>{current.title}</strong>
              <button type="button" class="icon-button" title={t("Lukk")} aria-label={t("Lukk")} onClick={() => { setPicker(null); textarea.focus(); }}><IconClose size={14} /></button>
            </div>
            <div class="menu-list" role="listbox" aria-label={current.title}>
              <For each={current.items}>
                {(item) => (
                  <button type="button" role="option" class="menu-item" aria-selected={item.selected ?? false} onClick={() => { setPicker(null); current.pick(item.id); textarea.focus(); }}>
                    <span class="menu-check">{item.selected ? <IconCheck size={13} /> : null}</span>
                    <span class="menu-name">{item.label}</span>
                    <Show when={item.detail}><span class="menu-desc">{item.detail}</span></Show>
                  </button>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>
      <Show when={info()} keyed>
        {(card) => (
          <div class="help-card info-card" role="dialog" aria-label={card.title} data-testid="info-card" onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setInfo(null);
            textarea.focus();
          }}>
            <div class="help-head">
              <strong>{card.title}</strong>
              <button type="button" class="icon-button" title={t("Lukk")} aria-label={t("Lukk")} onClick={() => { setInfo(null); textarea.focus(); }}><IconClose size={14} /></button>
            </div>
            <Show when={card.link}>{link => (
              <a class="link-button" href={link().url} target="_blank" rel="noopener noreferrer">{link().label}</a>
            )}</Show>
            <Show when={card.text}><p class="info-text">{card.text}</p></Show>
            <Show when={card.rows}>
              <dl>
                <For each={card.rows}>{([k, v]) => <><dt class="plain">{k}</dt><dd>{v}</dd></>}</For>
              </dl>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
