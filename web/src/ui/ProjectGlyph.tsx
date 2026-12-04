// A project's icon in its colour, for the sidebar and the settings. The icon is one the user picked
// (an icon, an emoji, a monogram badge or an uploaded image), else a favicon from the project or
// its main repository, else a folder. v1.4.0: the colour is the one the user picked (grey too),
// else one picked from the project's id, so every project has its own colour from the start.
import { createSignal, Show } from "solid-js";
import type { Project } from "../../../shared/protocol";
import { isProjectIcon, isProjectIconFile, PROJECT_COLORS, projectColorId } from "../../../shared/protocol";
import { favicons } from "../state/nav";
import { IconBranch, IconCode, IconFolder, IconFolderOpen, IconGamepad, IconGlobe, IconSpark, IconTerminal, IconUsers } from "./icons";
import { PICKER_ICONS } from "./nav-icons";
import "../styles/project-icons.css";

const ICONS: Record<string, (p: { size?: number }) => any> = {
  folder: IconFolder,
  code: IconCode,
  globe: IconGlobe,
  terminal: IconTerminal,
  spark: IconSpark,
  game: IconGamepad,
  branch: IconBranch,
  team: IconUsers,
  ...PICKER_ICONS,
};

export function iconFor(id: string): ((p: { size?: number }) => any) | undefined {
  return ICONS[id];
}

// seed: what the automatic colour is picked from when it is not the project's id (Chat projects,
// which have no favicon or icon routes of their own).
export function ProjectGlyph(props: {
  project: Pick<Project, "icon" | "color"> & { id?: string };
  fallbackProjectId?: string;
  size?: number;
  open?: boolean;
  seed?: string;
}) {
  const size = () => props.size ?? 14;
  const icon = () => props.project.icon ?? null;
  const emoji = () => (icon()?.startsWith("emoji:") ? icon()!.slice(6) : null);
  // A badge with one to three letters, in the project's colour.
  const mono = () => (icon()?.startsWith("mono:") && isProjectIcon(icon()!) ? icon()!.slice(5) : null);
  // An image the user picked, served by the project's own icon route. The file name is the
  // version, so a new image is never shown from the old cache.
  const file = () => (props.project.id && icon() && isProjectIconFile(icon()!) ? `/api/projects/${props.project.id}/icon?v=${encodeURIComponent(icon()!.slice(5))}` : null);
  const favicon = () => {
    if (icon()) return null;
    const versions = favicons();
    const projectId = props.project.id;
    const faviconProjectId = projectId && versions[projectId] != null ? projectId : props.fallbackProjectId;
    if (!faviconProjectId) return null;
    const version = versions[faviconProjectId];
    return version == null ? null : `/api/projects/${faviconProjectId}/favicon?v=${version}`;
  };
  const [brokenSrc, setBrokenSrc] = createSignal<string | null>(null);
  const imageSrc = () => {
    const src = file() ?? favicon();
    return src === brokenSrc() ? null : src;
  };
  const Icon = () => (props.open && (icon() ?? "folder") === "folder" ? IconFolderOpen : ICONS[icon() ?? "folder"] ?? IconFolder);
  const color = () => PROJECT_COLORS.find((c) => c.id === projectColorId({ color: props.project.color, id: props.seed ?? props.project.id }))?.value;
  const iconKind = () => mono() ? "mono" : emoji() ? "emoji" : imageSrc() ? (file() ? "file" : "favicon") : "icon";
  return (
    <span class="project-glyph" classList={{ "has-image": !!imageSrc(), "has-emoji": !!emoji(), "has-mono": !!mono() }} data-icon-kind={iconKind()} data-color={props.project.color ? "chosen" : color() ? "auto" : undefined} style={color() ? `color:${color()};--glyph-color:${color()}` : undefined}>
      <Show when={mono()}>
        {(text) => <span class="project-mono" data-length={Array.from(text()).length} style={`width:${size()}px;height:${size()}px;font-size:${Math.max(6, Math.round(size() * (Array.from(text()).length > 2 ? 0.4 : Array.from(text()).length > 1 ? 0.5 : 0.62)))}px`} aria-hidden="true">{text()}</span>}
      </Show>
      <Show when={!mono() && emoji()}>
        {(e) => <span class="project-emoji" style={`font-size:${Math.round(size() * 0.95)}px`}>{e()}</span>}
      </Show>
      <Show when={!mono() && !emoji()}>
        <Show when={imageSrc()} keyed fallback={Icon()({ size: size() })}>
          {(src) => <img class="project-favicon" classList={{ "project-file-icon": !!file() }} src={src} width={size()} height={size()} alt="" draggable={false} onError={() => {
            if (imageSrc() === src) setBrokenSrc(src);
          }} />}
        </Show>
      </Show>
    </span>
  );
}
