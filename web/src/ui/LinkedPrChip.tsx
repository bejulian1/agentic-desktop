import type { LinkedPr } from "../../../shared/protocol";
import { isGitHubLinkedPr } from "../../../shared/linked-pr";
import { t } from "../lib/i18n";
import { app } from "../state/app";
import { GitHostIcon } from "./GitHostIcon";
import { linkedPrHostIcon, linkedPrHostName, linkedPrShortLabel, linkedPrTitle } from "../state/git-host";

// The linked review on a sidebar row: the host's mark and #number. GitHub keeps its old title.
export function LinkedPrChip(props: { pr: LinkedPr }) {
  const customHosts = () => app.settings.customGitHosts ?? [];
  const github = () => isGitHubLinkedPr(props.pr);
  const title = () => github()
    ? t("Pull request {repo}#{number}", { repo: props.pr.repo, number: props.pr.number })
    : `${linkedPrTitle(props.pr, customHosts())} · ${props.pr.repo}`;
  return <span class="thread-pr" data-testid="thread-pr" data-host={linkedPrHostIcon(props.pr, customHosts()) ?? undefined} title={title()}>
    <GitHostIcon host={linkedPrHostIcon(props.pr, customHosts())} size={11} label={`${linkedPrHostName(props.pr, customHosts())} ${linkedPrShortLabel(props.pr)}`} />
    <span>#{props.pr.number}</span>
  </span>;
}
