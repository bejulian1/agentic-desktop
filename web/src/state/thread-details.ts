import { createSignal } from "solid-js";
import { mode, settingsOpen } from "./app";
import { room } from "./artifacts";
import { chatProjectPageId, githubRoom, profileOpen } from "./nav";
import { skillsOpen } from "./skills-workspace";
import { studioOpen } from "./studio";

export const threadDetailsAvailable = () => !studioOpen() && !settingsOpen() && !room() && !githubRoom()
  && !profileOpen() && !skillsOpen() && !(mode() === "chat" && chatProjectPageId());
export const [threadDetailsOpen, setThreadDetailsOpen] = createSignal(false);
export const toggleThreadDetails = () => threadDetailsAvailable() && setThreadDetailsOpen(!threadDetailsOpen());
