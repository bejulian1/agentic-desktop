import { createMemo, Show } from "solid-js";
import { formatTokens } from "../lib/format";
import { localizedFormat, t } from "../lib/i18n";
import { acpSession } from "../state/acp-session";
import { contextMetrics } from "../state/acp-session-view";
import "../styles/acp-session.css";

const percentFormat = localizedFormat((locale) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }));

export function AcpComposerStatus(props: { threadId: () => string | null }) {
  const session = () => acpSession(props.threadId());
  const metrics = createMemo(() => contextMetrics(session()?.context));
  const label = createMemo(() => {
    const m = metrics();
    return m ? t("Kontekst: {used} av {size} tokens ({pct} %)", {
      used: formatTokens(m.used),
      size: formatTokens(m.size),
      pct: percentFormat.format(m.percent),
    }) : "";
  });
  const hint = () => metrics()?.warn && session()?.commands?.some((command) => command.name === "compact")
    ? t("Vurder /compact")
    : undefined;

  return (
    <Show when={metrics()}>
      {(m) => (
        <span
          class="context-ring"
          tabindex="0"
          role="img"
          aria-label={label()}
          aria-description={hint()}
          data-level={m().warn ? "mid" : "low"}
          data-testid="acp-context-ring"
        >
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <circle cx="9" cy="9" r="7" class="ring-track" />
            <circle
              cx="9" cy="9" r="7" pathLength="100" class="ring-fill"
              stroke-dasharray={`${m().percent} 100`}
              transform="rotate(-90 9 9)"
              visibility={m().percent === 0 ? "hidden" : undefined}
            />
          </svg>
          <span class="ring-pop" role="tooltip">
            <strong>{label()}</strong>
            <Show when={hint()}>{(text) => <span class="acp-context-hint">{text()}</span>}</Show>
          </span>
        </span>
      )}
    </Show>
  );
}
