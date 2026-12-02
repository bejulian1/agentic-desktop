import type { AcpSlashCommand } from "../../../../shared/acp-session.ts";
import { sourceText } from "../../../../shared/i18n.ts";
import { record, type PiRpcClient } from "./client.ts";

const unsupportedCommand = /\b(?:unknown|unsupported|unrecognized)[\s-]+(?:rpc )?(?:command|method|get_commands)\b|\b(?:command|method|get_commands) (?:not supported|not implemented|not found)\b/i;

export async function piCommands(client: PiRpcClient, signal?: AbortSignal): Promise<AcpSlashCommand[]> {
  let entries: unknown[];
  try {
    entries = await client.getCommands(signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && unsupportedCommand.test(error.message)) return [];
    throw error;
  }

  const commands = entries.flatMap((entry): AcpSlashCommand[] => {
    const item = record(entry);
    if (typeof item?.name !== "string" || !/^[A-Za-z0-9][\w:.-]{0,63}$/.test(item.name)) return [];
    const description = typeof item.description === "string" ? item.description.slice(0, 300) : "";
    return [{ name: item.name, description, source: "pi" }];
  });
  if (!commands.some(({ name }) => name === "compact")) commands.unshift({
    name: "compact", description: sourceText("Oppsummer samtalen og frigjør kontekst"), hint: sourceText("[instruksjoner]"), source: "pi",
  });
  return commands;
}

export function parsePiCompact(text: string): { instructions?: string } | null {
  const match = /^\/compact(?:\s+([\s\S]+))?$/.exec(text.trim());
  if (!match) return null;
  return match[1] ? { instructions: match[1] } : {};
}
