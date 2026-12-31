/** Read a property of a logged value without throwing: a getter or Proxy trap that throws yields `undefined`. */
export function safeRead(value: unknown, key: string): unknown {
  try {
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}
