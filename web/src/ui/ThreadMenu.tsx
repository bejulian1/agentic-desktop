// The thread menu, on right-click and on ⋯ in the sidebar: one list of entries for both, and for
// the cards in the smart sidebar.
import { t } from "../lib/i18n";
import { isGitHubLinkedPr, pullUrl } from "../../../shared/linked-pr";
import { editThreadPull, threadPullLabel, updateThreadPull } from "./thread-pull";
import { linkedPrHostName, linkedPrShortLabel } from "../state/git-host";
import type { Thread } from "../../../shared/protocol";
import { app, deleteThread, moveToSection, report, sectionsFor, sortedChatProjects } from "../state/app";
import { patch } from "../lib/api";
import { finished, markSeen, markUnread } from "../state/home";
import { newChatProject } from "./chat-projects";
import { chooseSnoozeTime, copyThread, copyThreadBranch, copyThreadPath, forkFromLast, forkWhole, openInPane, openInWindow, regenerateThreadTitle, setPinned, setSnoozed, sideChat, snoozeTimes, threadPath, toggleArchived } from "../state/thread-actions";
import { gitInfo, loadGitInfo } from "../state/home";
import { confirmDialog } from "./dialogs";
import { exportThread } from "./ChatTools";
import { newSection } from "./sidebar-sections";
import { IconArchive, IconAt, IconDownload, IconEye, IconBranch, IconChat, IconClose, IconCode, IconCopy, IconFile, IconFolder, IconGlobe, IconPin, IconPlus, IconPlusCircle, IconReload, IconSection, IconSplitRight, IconTrash } from "./icons";
import type { MenuEntry } from "./ContextMenu";
import { IconPencil, IconSnooze, IconWindow } from "./nav-icons";

// Chats move between Chat projects (round 9). Kode threads have a folder, or are Denne datamaskinen.
function moveEntries(thread: Thread): MenuEntry[] {
  if (thread.mode !== "chat" || thread.projectId || thread.temporary) return [];
  const move = (chatProjectId: string | null) => patch(`/api/threads/${thread.id}`, { chatProjectId }).catch(report);
  const current = thread.chatProjectId && app.chatProjects[thread.chatProjectId] ? thread.chatProjectId : null;
  return [{
    label: t("Flytt til prosjekt"),
    icon: IconFolder,
    children: [
      ...sortedChatProjects().map((p) => ({ label: p.name, chosen: p.id === current, run: () => move(p.id) })),
      ...(sortedChatProjects().length ? (["sep"] as MenuEntry[]) : []),
      {
        label: t("Nytt prosjekt…"),
        icon: IconPlus,
        run: async () => {
          const project = await newChatProject();
          if (project) await move(project.id);
        },
      },
      ...(current ? ([{ label: t("Ta ut av prosjektet"), icon: IconClose, run: () => move(null) }] as MenuEntry[]) : []),
    ],
  }];
}

// Round 11 (SPEC 24.6): a thread can be put in one of its mode's sections, or a new one.
function sectionEntries(thread: Thread): MenuEntry[] {
  if (thread.temporary) return [];
  const sections = sectionsFor(thread.mode);
  const current = thread.sectionId && app.sections[thread.sectionId] ? thread.sectionId : null;
  const move = (sectionId: string | null) => moveToSection(thread.id, sectionId).catch(report);
  return [{
    label: t("Flytt til seksjon"),
    icon: IconSection,
    children: [
      ...sections.map((section) => ({ label: section.name, chosen: section.id === current, run: () => move(section.id) })),
      ...(sections.length ? (["sep"] as MenuEntry[]) : []),
      {
        label: t("Ny seksjon…"),
        icon: IconPlus,
        run: async () => {
          const section = await newSection(thread.mode);
          if (section) await move(section.id);
        },
      },
      ...(current ? ([{ label: t("Ta ut av seksjonen"), icon: IconClose, run: () => move(null) }] as MenuEntry[]) : []),
    ],
  }];
}

export function threadMenuEntries(thread: Thread, startRename: () => void): MenuEntry[] {
  return [
    { label: t("Gi nytt navn"), icon: IconPencil, keys: "thread.rename", run: startRename },
    ...(!thread.temporary ? [{ label: t("Regenerer tittel"), icon: IconReload, title: t("Lager en ny tittel ut fra samtalen så langt"), run: () => void regenerateThreadTitle(thread) } as MenuEntry] : []),
    { label: thread.pinned ? t("Løsne") : t("Fest"), icon: IconPin, keys: "thread.pin", run: () => setPinned(thread, !thread.pinned) },
    ...(!thread.temporary ? [{ label: finished().includes(thread.id) ? t("Merk som lest") : t("Merk som ulest"), icon: IconEye, keys: "thread.unread", run: () => finished().includes(thread.id) ? markSeen(thread.id, true) : markUnread(thread.id) } as MenuEntry] : []),
    ...moveEntries(thread),
    ...(thread.projectId && !thread.worktreePath && !thread.running ? [{ label: t("Flytt tråd til nytt Git-arbeidstre…"), icon: IconBranch, run: () => import("./WorktreeHandoffDialog").then(m => m.openWorktreeHandoff(thread)) }] : []),
    ...sectionEntries(thread),
    "sep",
    { label: t("Ny sidechat"), icon: IconPlusCircle, keys: "thread.side", run: () => sideChat(thread), title: t("En ny tråd i samme prosjekt, med en lenke tilbake hit") },
    {
      label: t("Lag gaffel"),
      icon: IconBranch,
      children: [
        { label: t("Av hele tråden"), run: () => forkWhole(thread), title: t("En ny tråd med hele historikken. Tråden her er som før.") },
        { label: t("Fra siste melding"), run: () => forkFromLast(thread), title: t("En ny tråd med bare den siste meldingen og svaret") },
      ],
    },
    ...(!thread.temporary ? [{
      label: t("Utsett"),
      icon: IconSnooze,
      children: snoozeEntries(thread),
    } satisfies MenuEntry, ...pullEntries(thread)] : []),
    "sep",
    { label: t("Eksporter samtale…"), icon: IconDownload, title: t("Last ned samtalen som en Markdown-fil du kan dele selv"), run: () => exportThread(thread.id) },
    { label: t("Kopier"), icon: IconCopy, children: copyEntries(thread) },
    "sep",
    { label: t("Åpne i ny rute"), icon: IconSplitRight, run: () => openInPane(thread) },
    { label: t("Åpne i nytt vindu"), icon: IconWindow, run: () => openInWindow(thread) },
    "sep",
    { label: thread.archived ? t("Gjenopprett") : t("Arkiver"), icon: IconArchive, keys: "thread.archive", run: () => toggleArchived(thread) },
    {
      label: t("Slett"),
      icon: IconTrash,
      danger: true,
      run: async () => {
        if (await confirmDialog({ title: t("Slette tråden?"), text: t("«{title}» slettes for godt. Filer i prosjektet røres ikke.", { title: thread.title }), confirm: t("Slett"), danger: true })) deleteThread(thread.id).catch(report);
      },
    },
  ];
}

// Utsett, T3-style: each choice shows the local time it wakes, then a custom time, and Hent tilbake
// while the thread is snoozed.
function snoozeEntries(thread: Thread): MenuEntry[] {
  const snoozed = !!thread.snoozedUntil && thread.snoozedUntil > Date.now();
  return [
    ...snoozeTimes().map(({ id, label }) => ({ label, run: () => {
      // The time is worked out again when chosen, so a menu left open still means «from now».
      const time = snoozeTimes().find((item) => item.id === id) ?? snoozeTimes().find((item) => item.id === "tomorrow")!;
      return setSnoozed(thread, time.at);
    } }) satisfies MenuEntry),
    "sep",
    { label: t("Velg tidspunkt…"), keys: "thread.snooze", run: () => chooseSnoozeTime(thread) },
    ...(snoozed ? (["sep", { label: t("Hent tilbake"), run: () => setSnoozed(thread, null) }] as MenuEntry[]) : []),
  ];
}

// Kopier: where the thread works (folder and branch), the conversation, and its id.
function copyEntries(thread: Thread): MenuEntry[] {
  const where = threadPath(thread);
  // The branch chip already reads .git/HEAD for the project; read it now if it is not known yet.
  if (thread.projectId && !thread.worktreeBranch) loadGitInfo(thread.projectId);
  const cached = thread.projectId ? gitInfo(thread.projectId) : undefined;
  // A Git worktree always has a branch. For the project's folder: shown while it is not known yet,
  // and then only when the folder is a Git checkout.
  const branch = !!thread.worktreeBranch || (!!thread.projectId && !!app.projects[thread.projectId] && (cached === undefined || !!cached.branch));
  const workplace: MenuEntry[] = [
    ...(where ? [{ label: t("Sti"), icon: IconFolder, title: where, run: () => copyThreadPath(thread) } satisfies MenuEntry] : []),
    ...(branch ? [{ label: t("Gren"), icon: IconBranch, title: thread.worktreeBranch || cached?.branch || undefined, run: () => copyThreadBranch(thread, thread.projectId ? gitInfo(thread.projectId) : undefined) } satisfies MenuEntry] : []),
  ];
  return [
    ...workplace,
    ...(workplace.length ? (["sep"] as MenuEntry[]) : []),
    { label: t("Som tekst"), icon: IconFile, title: t("Hele tråden som ren tekst"), run: () => copyThread(thread, "text") },
    { label: t("Som Markdown"), icon: IconCode, title: t("Hele tråden som Markdown"), run: () => copyThread(thread, "markdown") },
    { label: t("Siste svar"), icon: IconChat, run: () => copyThread(thread, "last") },
    "sep",
    { label: t("Tråd-ID"), icon: IconAt, run: () => copyThread(thread, "id") },
  ];
}

function pullEntries(thread: Thread): MenuEntry[] {
  const linked = thread.linkedPr;
  const link = {
    label: threadPullLabel(thread),
    icon: IconBranch,
    run: () => editThreadPull(thread),
  };
  if (!linked) return [link];
  const customHosts = app.settings.customGitHosts ?? [];
  const github = isGitHubLinkedPr(linked);
  const openUrl = linked.url ?? pullUrl(linked, customHosts);
  const host = linkedPrHostName(linked, customHosts);
  return [{
    label: github ? t("Tilknyttet PR #{number}", { number: linked.number }) : t("Tilknyttet {review} #{number}", { review: linkedPrShortLabel(linked), number: linked.number }),
    title: github ? linked.repo : `${host} · ${linked.repo}`,
    icon: IconBranch,
    children: [
      ...(openUrl ? [{ label: github ? t("Åpne på GitHub") : t("Åpne på {host}", { host }), icon: IconGlobe, run: () => { window.open(openUrl, "_blank", "noopener,noreferrer"); } } as MenuEntry] : []),
      link,
      { label: t("Fjern PR-tilknytning"), run: () => updateThreadPull(thread.id, null) },
    ],
  }];
}
