// Local marks for the Git hosts in shared/git-hosts.ts. Drawn here, not fetched, so they work
// offline and stay sharp at 11–16 px. GitHub and Gerrit's frame follow the text colour; the others
// use their brand colours, which are mid-tones that read on both light and dark themes.
import { Match, Show, Switch } from "solid-js";
import { gitHostIconKey } from "../state/git-host";

export function GitHostIcon(props: { host: string | null | undefined; size?: number; class?: string; title?: string; label?: string }) {
  const size = () => props.size ?? 15;
  const key = () => gitHostIconKey(props.host);
  const named = () => props.label ?? props.title;
  return (
    <svg
      class={`icon git-host-icon ${props.class ?? ""}`}
      data-host={key() ?? "generic"}
      width={size()}
      height={size()}
      viewBox="0 0 16 16"
      fill="none"
      role={named() ? "img" : undefined}
      aria-label={named()}
      aria-hidden={named() ? undefined : "true"}
    >
      <Show when={props.title}><title>{props.title}</title></Show>
      <Switch fallback={
        <g stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="4.5" cy="3.75" r="1.5" /><circle cx="4.5" cy="12.25" r="1.5" /><circle cx="11.5" cy="6.5" r="1.5" />
          <path d="M4.5 5.25v5.5M11.5 8c0 2-2.5 2.5-7 2.75" />
        </g>
      }>
        <Match when={key() === "github"}>
          <path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
        </Match>
        <Match when={key() === "gitlab"}>
          <path fill="#E24329" d="M8 14.7 10.62 6.6H5.38Z" />
          <path fill="#FC6D26" d="M8 14.7 5.38 6.6H1.7Z" />
          <path fill="#FCA326" d="M1.7 6.6.9 9.05a.55.55 0 0 0 .2.62L8 14.7Z" />
          <path fill="#E24329" d="M1.7 6.6h3.68L3.8 1.74a.28.28 0 0 0-.53 0Z" />
          <path fill="#FC6D26" d="M8 14.7 10.62 6.6h3.68Z" />
          <path fill="#FCA326" d="m14.3 6.6.8 2.45a.55.55 0 0 1-.2.62L8 14.7Z" />
          <path fill="#E24329" d="M14.3 6.6h-3.68l1.58-4.86a.28.28 0 0 1 .53 0Z" />
        </Match>
        <Match when={key() === "bitbucket"}>
          <path fill="#2684FF" d="M1.12 1.25a.5.5 0 0 0-.5.58l2.1 12.76a.68.68 0 0 0 .66.56h9.32a.5.5 0 0 0 .5-.42l2.18-12.9a.5.5 0 0 0-.5-.58Zm8.73 9.2H6.16l-1-5.24h5.62Z" fill-rule="evenodd" />
        </Match>
        <Match when={key() === "codeberg"}>
          <path fill="#2185D0" opacity="0.45" d="M8 1.6.7 14.4h14.6Z" />
          <path fill="#2185D0" d="M8 1.6 13.1 14.4H6.4l1.1-3.6L6.2 9.4Z" />
        </Match>
        <Match when={key() === "azure-devops"}>
          <path fill="#0078D4" d="M15 3.65v8.4l-3.45 2.85-5.36-1.95v1.95L3.16 10.98l8.85.7V4.08ZM12.06 4.07 7.1 1v2.02L2.53 4.36 1.16 6.12v4l1.96.88V5.86Z" />
        </Match>
        <Match when={key() === "gitea"}>
          <path fill="#609926" d="M1.6 4.6h10.6l-1.05 6.15a2.1 2.1 0 0 1-2.07 1.75H4.72a2.1 2.1 0 0 1-2.07-1.75Z" />
          <path stroke="#609926" stroke-width="1.4" stroke-linecap="round" d="M12.1 5.6h1.05a1.55 1.55 0 0 1 0 3.1h-1.6" />
          <g stroke="#fff" stroke-width="1" stroke-linecap="round">
            <path d="M5.4 6.4v3.6M5.4 8.2c1.6 0 2.6-.4 2.6-1.8" />
          </g>
          <circle cx="8" cy="6.2" r=".85" fill="#fff" />
        </Match>
        <Match when={key() === "forgejo"}>
          <g fill="none" stroke-width="1.8">
            <path stroke="#FF6600" d="M4.4 12.2V6a3.6 3.6 0 0 1 3.6-3.6H10" />
            <path stroke="#D40000" d="M4.4 12.2v-.4a3.6 3.6 0 0 1 3.6-3.6H10" />
            <circle stroke="#FF6600" cx="11.2" cy="2.4" r="1.2" />
            <circle stroke="#D40000" cx="11.2" cy="8.2" r="1.2" />
            <circle stroke="#D40000" cx="4.4" cy="13.4" r="1.2" />
          </g>
        </Match>
        <Match when={key() === "gerrit"}>
          <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2.5" stroke="currentColor" stroke-width="1.5" />
          <path stroke="#2E9E4E" stroke-width="1.6" stroke-linecap="round" d="M4.6 5.6h3.2M6.2 4v3.2" />
          <path stroke="#D23B3B" stroke-width="1.6" stroke-linecap="round" d="M8.2 10.6h3.2" />
        </Match>
      </Switch>
    </svg>
  );
}
