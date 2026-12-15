// Helpers shared by activity and diagnostics.
export const $ = (id) => document.getElementById(id);
export const input = (id) => $(id);
export const select = (id) => $(id);
export function el(tag, props = {}, ...kids) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    node.append(...kids);
    return node;
}
export const HISTORY_MS = 5 * 60 * 1000;
export const MAX_HISTORY_ROWS = 5000;
