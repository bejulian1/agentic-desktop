import type { Project, Thread } from "../../../shared/protocol";
import "../styles/acp-sidebar.css";

export function AcpRowMeta(_props: {
  thread: Thread;
  project?: Project;
  branch: string | null;
  listContext: boolean;
  whereTitle: string;
}) {
  return null;
}
