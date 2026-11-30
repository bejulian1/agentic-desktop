import { Dynamic } from "solid-js/web";
import type { ProjectScriptIcon } from "../../../shared/protocol";
import { IconCheck, IconCode, IconCube, IconPlay, IconSettings, IconTarget } from "./icons";

const icons = { play: IconPlay, test: IconCheck, lint: IconCode, build: IconCube, configure: IconSettings, debug: IconTarget };

export function ScriptIcon(props: { icon: ProjectScriptIcon }) {
  return <Dynamic component={icons[props.icon]} size={14} />;
}
