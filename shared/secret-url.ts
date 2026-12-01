export function secretSetupUrl(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value) || /[\\\u0000-\u0020\u007f]/.test(value)) return undefined;
  const url = URL.parse(value);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined;
  return url.href;
}
