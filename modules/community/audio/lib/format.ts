export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "00:00";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");

  if (hours > 0) {
    const hh = String(hours).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function parseSeekPosition(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const parts = trimmed.split(":").map((part) => part.trim());
  if (parts.length === 0 || parts.length > 3) return null;
  if (parts.some((part) => !/^\d+$/.test(part))) return null;

  const values = parts.map(Number);
  if (parts.length === 1) return values[0]! * 1000;

  const seconds = values.at(-1)!;
  if (seconds >= 60) return null;
  if (parts.length === 2) return (values[0]! * 60 + seconds) * 1000;

  const minutes = values[1]!;
  if (minutes >= 60) return null;
  return (values[0]! * 3600 + minutes * 60 + seconds) * 1000;
}
