// Environment for every child process: commands, terminals, playtest, Chrome and VS Code.

const SECRET_NAME =
  /^AD_|^npm_|API_?KEY|ACCESS_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|^OPENAI_|^ANTHROPIC_|^OPENROUTER_|^GROQ_|^AWS_|^GCP_|^AZURE_/i;
const ESSENTIAL = /^(?:PATH|HOME|USER|SHELL|TERM|LANG|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|XDG_DATA_HOME|DBUS_SESSION_BUS_ADDRESS)$/i;

export interface EnvScrub {
  names: Iterable<string>; // apiKeyEnv names configured on providers
  values: Iterable<string>; // known secret values, whatever variable they ended up in
}

export function childEnv(scrub: EnvScrub, extra: Record<string, string> = {}): Record<string, string> {
  const names = new Set(scrub.names);
  const values = new Set([...scrub.values].filter(Boolean));
  const credentials = [...values].filter(value => value.length >= 8);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || SECRET_NAME.test(name) || names.has(name) || values.has(value)) continue;
    if (!ESSENTIAL.test(name) && credentials.some(secret => value.includes(secret))) continue;
    env[name] = value;
  }
  return { ...env, ...extra };
}

export function githubCliEnv(source = childEnv({ names: [], values: [] })): Record<string, string> {
  const network = Object.entries(source).filter(([name]) => /^(?:(?:HTTPS?|NO|ALL)_PROXY|SSL_CERT_(?:FILE|DIR))$/i.test(name));
  return { ...helperEnv(source), ...Object.fromEntries(network) };
}

// Noninteractive desktop helpers need paths, locale and the session bus.
export function helperEnv(source = childEnv({ names: [], values: [] })): Record<string, string> {
  return Object.fromEntries(Object.entries(source).filter(([name]) =>
    /^(?:PATH|HOME|LANG|LANGUAGE|LC_.*|XDG_(?:DATA|CONFIG|CACHE|STATE)_HOME|XDG_(?:DATA|CONFIG)_DIRS|XDG_RUNTIME_DIR|GH_CONFIG_DIR|DBUS_SESSION_BUS_ADDRESS|SystemRoot)$/i.test(name)));
}
