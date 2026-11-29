import { isIP } from 'node:net';

const MAX_MESSAGE_BYTES = 12 * 1024;

export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [\w -]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [\w -]*PRIVATE KEY(?: BLOCK)?-----|$)/gi, '[secret]')
    .replace(/^[ \t]*(?:export[ \t]+)?[A-Za-z_][\w]*[ \t]*=[^\r\n]*/gm, '[secret]')
    .replace(/\b(?:password|passwd|pwd|(?:api|access|private)[_-]?key|(?:access|auth|refresh)[_-]?token|client[_-]?secret|secret|token)\b["']?\s*[:=]\s*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;]+)|\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/gi, '[secret]')
    .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,}|xox[a-z0-9]*-[\w-]{8,}|(?:AKIA|ASIA|AIDA|AROA)[A-Z0-9]{16}|atl_[\w-]{16,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|AIza[\w-]{30,}|(?:sk|rk|pk)_(?:live|test)_[\w]{8,}|whsec_[\w]{8,}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|glpat-[\w-]{16,})(?![\w-])/g, '[secret]')
    // credentials inside URLs: scheme://user:pass@host -> scheme://[secret]@host
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s/@]+@/gi, '$1[secret]@')
    // long random-looking strings (keys, tokens, cookies): >= 32 chars of key alphabet with letters AND digits
    .replace(/(?<![\w+=-])(?=[A-Za-z0-9_+=-]*\d)(?=[A-Za-z0-9_+=-]*[A-Za-z])[A-Za-z0-9_+=-]{32,}(?![\w+=-])/g, '[secret]')
    .replace(/[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*/gu, '[email]')
    .replace(/(?<![\w:])(?:[\da-f]+(?=:)|(?=:)):[\da-f:.]+|(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?!\d|\.\d)/gi, (candidate) => {
      const address = candidate.replace(/[.]$/, '');
      return isIP(address) ? '[ip]' + candidate.slice(address.length) : candidate;
    });
}

const hidden = /<(system-reminder|system-instructions|developer-message|developer-instructions|local-command-caveat|local-command-stdout|command-name|command-message|command-args|hook-output|hook-result|task-notification|bash-input|bash-stdout|bash-stderr|ide_opened_file|ide_selection|environment_context|user_instructions|user_shell_command|tool_result|tool_output|attachment|image|external_[a-z_]+)(?=[\s/>])[^>]*?(?:\/>|>[\s\S]*?(?:<\/\1\s*>|$))/gi;

export function cleanText(text: string): string {
  if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) return '';
  // A truncated multiline value is still secret. Remove it before the line-level pass.
  const env = /^[ \t]*(?:export[ \t]+)?[A-Za-z_][\w]*[ \t]*=[ \t]*(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$))/gm;
  return redact(text.replace(hidden, '').replace(env, '[secret]').replaceAll('\u0000', '')).trim();
}

export const EXCERPT_BYTES = 2048;

export function splitText(text: string): string[] {
  const excerpts: string[] = [];
  // Buffer is used to count wire bytes. A continuation byte cannot start an excerpt.
  const bytes = Buffer.from(text);
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(start + EXCERPT_BYTES, bytes.length);
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    const excerpt = bytes.toString('utf8', start, end).trim();
    if (excerpt) excerpts.push(excerpt);
    start = end;
  }
  return excerpts;
}
