// Helpers shared by activity and diagnostics.
export const $ = (id: string) => document.getElementById(id)!;
export const input = (id: string) => $(id) as HTMLInputElement;
export const select = (id: string) => $(id) as HTMLSelectElement;
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...kids);
  return node;
}

export const HISTORY_MS = 5 * 60 * 1000;
export const MAX_HISTORY_ROWS = 5000;
