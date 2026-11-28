export function parsePrice(text: string): number {
  return Number(text.trim().replace(",", "."));
}
