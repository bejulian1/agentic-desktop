// Marks for the Git hosts in shared/git-hosts.ts: the official simple-icons paths (CC0), bundled in
// brand-icons.generated.ts so they work offline and stay sharp at 11–16 px. GitHub and Gerrit follow
// the text colour; the others use their brand colours, mid-tones that read on light and dark themes.
// Azure DevOps has no official mark in the bundled sets and keeps its drawing here.
import { Match, Show, Switch } from "solid-js";
import { gitHostIconKey } from "../state/git-host";
import { GIT_HOST_MARKS } from "./brand-icons.generated";

export function GitHostIcon(props: { host: string | null | undefined; size?: number; class?: string; title?: string; label?: string }) {
  const size = () => props.size ?? 15;
  const key = () => gitHostIconKey(props.host);
  const named = () => props.label ?? props.title;
  const common = () => ({
    class: `icon git-host-icon ${props.class ?? ""}`,
    "data-host": key() ?? "generic",
    width: size(),
    height: size(),
    role: named() ? ("img" as const) : undefined,
    "aria-label": named(),
    "aria-hidden": named() ? undefined : ("true" as const),
    focusable: "false" as const,
  });
  const mark = () => { const host = key(); return host ? GIT_HOST_MARKS[host] : undefined; };
  return (
    <Show when={mark()} fallback={
      <svg {...common()} viewBox="0 0 16 16" fill="none">
        <Show when={props.title}><title>{props.title}</title></Show>
        <Switch fallback={
          <g stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="4.5" cy="3.75" r="1.5" /><circle cx="4.5" cy="12.25" r="1.5" /><circle cx="11.5" cy="6.5" r="1.5" />
            <path d="M4.5 5.25v5.5M11.5 8c0 2-2.5 2.5-7 2.75" />
          </g>
        }>
          <Match when={key() === "azure-devops"}>
            <path fill="#0078D4" d="M15 3.65v8.4l-3.45 2.85-5.36-1.95v1.95L3.16 10.98l8.85.7V4.08ZM12.06 4.07 7.1 1v2.02L2.53 4.36 1.16 6.12v4l1.96.88V5.86Z" />
          </Match>
        </Switch>
      </svg>
    }>
      {(art) => <svg {...common()} viewBox={art().viewBox} innerHTML={(props.title ? `<title>${escapeText(props.title)}</title>` : "") + art().body.replaceAll("__UID__", "")} />}
    </Show>
  );
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
