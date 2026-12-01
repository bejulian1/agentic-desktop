import type { UserQuestion } from "../../../../shared/user-input.ts";
import type { DriverEventSink } from "../types.ts";
import type { PiRecord } from "./client.ts";

type Response = { value: string } | { confirmed: boolean } | { cancelled: true };
const cancelled = { cancelled: true } as const;
const questionId = "pi";
const yes = "Yes";
const no = "No";

export class PiExtensionUi {
  private readonly pending = new Set<string>();
  private closed = false;
  private readonly sink: DriverEventSink;
  private readonly send: (id: string, response: Response) => Promise<void>;
  private readonly setWaiting: (waiting: boolean) => void;

  constructor(sink: DriverEventSink, send: (id: string, response: Response) => Promise<void>, setWaiting: (waiting: boolean) => void) {
    this.sink = sink;
    this.send = send;
    this.setWaiting = setWaiting;
  }

  handle(event: PiRecord): void {
    switch (event.method) {
      case "notify":
        if (!this.closed && typeof event.message === "string") this.sink.onNotice?.(event.message);
        return;
      case "setStatus":
        if (!this.closed && typeof event.statusText === "string") this.sink.onNotice?.(event.statusText);
        return;
      case "setWidget":
        if (!this.closed && Array.isArray(event.widgetLines)) {
          this.sink.onNotice?.(event.widgetLines.filter((line) => typeof line === "string").join("\n"));
        }
        return;
      case "select":
      case "confirm":
      case "input":
      case "editor": {
        const { id } = event;
        if (typeof id !== "string" || !id || this.pending.has(id)) return;
        this.pending.add(id);
        if (this.closed) this.reply(id, cancelled);
        else {
          this.setWaiting(true);
          void this.ask(id, event).then((result) => this.reply(id, result), () => this.reply(id, cancelled));
        }
      }
    }
  }

  cancelAll(): void {
    this.closed = true;
    for (const id of this.pending) this.reply(id, cancelled);
  }

  private reply(id: string, response: Response): void {
    if (!this.pending.delete(id)) return;
    void this.send(id, response).catch(() => undefined);
    if (!this.pending.size) this.setWaiting(false);
  }

  private async ask(callId: string, event: PiRecord): Promise<Response> {
    const title = typeof event.title === "string" && event.title.trim() ? event.title : "Pi";
    const confirm = event.method === "confirm";
    const detail = confirm ? event.message : event.method === "editor" ? event.prefill : event.placeholder;
    // Pi's standard confirm has no severity metadata. Extensions that explicitly mark a request
    // destructive can use Runner's per-call approval UI.
    if (confirm && event.destructive === true) {
      const answer = await this.sink.onRequestApproval({
        callId, title: title.slice(0, 200), detail: typeof detail === "string" ? detail.slice(0, 1800) : title,
      });
      return answer === "cancelled" ? cancelled : { confirmed: answer !== "deny" };
    }

    const question: UserQuestion = {
      id: questionId, question: (typeof detail === "string" && detail ? `${title}\n\n${detail}` : title).slice(0, 2000),
    };
    const options = new Map<string, string>();
    if (event.method === "select") {
      if (!Array.isArray(event.options)) return cancelled;
      for (const option of event.options) {
        if (typeof option === "string" && option.trim()) options.set(option.trim().slice(0, 200), option);
      }
      if (!options.size) return cancelled;
      // UserInputs supports up to eight visible choices. For longer lists accept an exact
      // option via free text and show as many choices as fit in the question.
      if (options.size > 8) question.question = `${title}\n\n${[...options.keys()].join("\n")}`.slice(0, 2000);
      else question.options = [...options.keys()].map((label) => ({ label }));
    }
    if (confirm) question.options = [{ label: yes }, { label: no }];
    const result = await this.sink.onRequestUserInput({ callId, questions: [question] });
    const answer = result.answers.find(({ questionId: id }) => id === questionId);
    if (result.cancelled || !answer) return cancelled;
    const value = answer.selectedOptions[0] ?? answer.text;
    if (confirm) {
      if (value === yes) return { confirmed: true };
      if (value === no) return { confirmed: false };
      return cancelled;
    }
    if (event.method === "select") return options.has(value) ? { value: options.get(value)! } : cancelled;
    return { value };
  }
}
