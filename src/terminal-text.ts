import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";

/** Preserve checklists in dialogs and summaries. Pi's Text component uses three spaces per tab. */
export function terminalText(text: string): string {
  return stripTerminalSequences(text)
    .replaceAll("\t", "   ")
    .split(/\r?\n/)
    .map(replaceControlCharacters)
    .join("\n");
}

export function terminalLine(text: string): string {
  return terminalText(text).replace(/\s+/g, " ").trim();
}
