// Running a program through Windows cmd.exe with its arguments escaped: the rules of cross-spawn 7.1.2
// (lib/util/escape.js, lib/parse.js), which fixed command injection through batch files (BatBadBut). Older rules
// (^ before every meta character) let a `.cmd` / `.bat` that re-reads its arguments with %* run `&calc`, and
// expanded %VAR% inside arguments. Pure string code, no imports, so main-process modules and tests can share it.

const CMD_META = /([()\][!^"`<>&|;, *?])/g;

/** cmd.exe treats CR / LF as command separators and they cannot be escaped. */
export const hasLineBreak = (s: string) => /[\r\n]/.test(s);

function noLineBreaks(s: string): void {
  if (hasLineBreak(s)) throw new Error('A command run through cmd.exe cannot contain line breaks in its name or arguments.');
}

/** %VAR% expands even inside quotes or after ^; `%cd:~,%` (an empty substring of %cd%) breaks the expansion. */
const escapePercent = (s: string) => s.replace(/%/g, '%%cd:~,%');

/** Microsoft C runtime quoting: backslashes are only special before a double quote (or the closing quote). */
function quoteArgument(arg: string, escapedQuote: string): string {
  let quoted = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++;
      continue;
    }
    quoted += ch === '"' ? '\\'.repeat(backslashes * 2) + escapedQuote : '\\'.repeat(backslashes) + ch;
    backslashes = 0;
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`;
}

/** The program name, quoted so cmd.exe takes it as one name (names cannot contain double quotes). */
function cmdCommand(c: string): string {
  noLineBreaks(c);
  return `"${escapePercent(c.replace(/"/g, ''))}"`;
}

/**
 * One argument. A batch file re-parses its arguments (%*, "%~1") after cmd.exe has eaten the ^ escapes, so for
 * batch files the argument is only quoted (inner quotes doubled), which keeps meta characters literal in both parses.
 */
function cmdArgument(arg: string, batch: boolean): string {
  noLineBreaks(arg);
  if (batch) return escapePercent(quoteArgument(arg, '""'));
  return escapePercent(quoteArgument(arg, '\\"').replace(CMD_META, '^$1'));
}

/** Windows drops trailing dots and spaces from file names, so `foo.bat ` runs `foo.bat`. */
export const isBatchFile = (name: string) => /\.(?:bat|cmd)$/i.test(name.replace(/[. ]+$/, ''));

/**
 * `cmd.exe` arguments that run `program` with `args`, each escaped. Spawn them with
 * `windowsVerbatimArguments: true` (they are pre-quoted). Throws on a line break in the program or an argument.
 */
export function cmdSpawn(program: string, args: string[], comspec?: string): { file: string; args: string[]; verbatim: true } {
  const batch = isBatchFile(program);
  const line = [cmdCommand(program), ...args.map((a) => cmdArgument(a, batch))].join(' ');
  // /e:on for the %cd:~,% trick (extensions can be off in the registry); /v:off so !VAR! is never expanded.
  return { file: comspec || 'cmd.exe', args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${line}"`], verbatim: true };
}
