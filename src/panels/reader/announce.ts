/**
 * Screen-reader announcement when the keyboard moves the verse selection (↑/↓ in the reader):
 * "Verse 16: For God so loved the world …". The text is the verse on screen, nothing more.
 */
export function verseAnnouncement(label: string, text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean ? `${label}: ${clean}` : label;
}
