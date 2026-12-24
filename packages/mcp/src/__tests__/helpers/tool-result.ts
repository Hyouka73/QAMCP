/**
 * Narrows the result of an MCP tool call (`client.callTool` or a handler) to the
 * text of its first content item, failing loudly if the shape is different.
 */
export function toolText(result: unknown): string {
  const content: unknown = typeof result === 'object' && result !== null && 'content' in result
    ? result.content
    : undefined;
  const item: unknown = Array.isArray(content) ? content[0] : undefined;
  if (typeof item !== 'object' || item === null || !('type' in item) || item.type !== 'text'
    || !('text' in item) || typeof item.text !== 'string') {
    throw new Error(`Expected a text content item in the MCP tool result, got: ${JSON.stringify(result)}`);
  }
  return item.text;
}
