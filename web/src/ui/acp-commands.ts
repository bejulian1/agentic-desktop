import type { AcpSlashCommand } from "../../../shared/acp-session.ts";

export function rankAgentCommands(commands: readonly AcpSlashCommand[], query: string, atStart: boolean): AcpSlashCommand[] {
  if (!atStart) return [];
  const search = query.toLowerCase();
  return commands.flatMap((command) => {
    const name = command.name.toLowerCase();
    let score: number;
    if (name === search) score = 0;
    else if (name.startsWith(search)) score = 1;
    else if (["-", "_", ":"].some((separator) => name.includes(separator + search))) score = 2;
    else if (name.includes(search)) score = 3;
    else if (command.description.toLowerCase().includes(search)) score = 4;
    else return [];
    return [{ command, name, score }];
  }).sort((a, b) => a.score - b.score || a.name.localeCompare(b.name) || a.command.name.localeCompare(b.command.name))
    .slice(0, 12).map(({ command }) => command);
}
