export interface ClipboardCopyResult {
  ok: boolean;
  message?: string;
}

export async function copyTextToClipboard(text: string): Promise<ClipboardCopyResult> {
  try {
    const { copyToClipboard } = await import("@earendil-works/pi-coding-agent");
    await copyToClipboard(text);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
