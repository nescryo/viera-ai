const THINK_BLOCK_REGEX = /<think\b[^>]*>[\s\S]*?<\/think>/gi;
const UNCLOSED_THINK_REGEX = /<think\b[^>]*>[\s\S]*$/i;

/**
 * Strips `<think>...</think>` reasoning blocks (including unclosed trailing blocks) from LLM output.
 */
export function stripThinkBlocks(text: string): string {
  return text.replace(THINK_BLOCK_REGEX, '').replace(UNCLOSED_THINK_REGEX, '').trim();
}
