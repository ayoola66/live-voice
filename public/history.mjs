import { HISTORY_MS, MAX_HISTORY_ROWS } from './dom.mjs';
// Keep data, not thousands of DOM nodes. The newest page stays mounted.
// Older pages retain their measured height while outside the scroll area.
const PAGE = 50;
export class HistoryView {
    root;
    row;
    pages = [];
    frame;
    observer;
    filter = (_) => true;
    count = 0;
    constructor(root, row) {
        this.root = root;
        this.row = row;
        this.observer = new IntersectionObserver(entries => {
            for (const entry of entries) {
                const page = this.pages.find(p => p.node === entry.target);
                if (!page)
                    continue;
                page.visible = entry.isIntersecting;
                if (page === this.pages[0])
                    continue;
                if (page.visible)
                    this.mount(page);
                else
                    this.unmount(page);
            }
        }, { root, rootMargin: '600px 0px' });
    }
    mount(page) {
        page.node.style.height = '';
        page.node.replaceChildren(...page.items.map(this.row));
    }
    unmount(page) {
        const height = page.node.offsetHeight;
        if (height && page.node.childElementCount)
            page.node.style.height = height + 'px';
        page.node.replaceChildren();
    }
    add(item) {
        if (!this.filter(item))
            return;
        let page = this.pages[0];
        if (!page || page.items.length === PAGE) {
            page = { items: [], node: document.createElement('section'), visible: false };
            this.pages.unshift(page);
        }
        page.items.unshift(item);
        this.count++;
        if (this.count > MAX_HISTORY_ROWS)
            this.trim();
        if (this.frame !== undefined)
            return;
        this.frame = requestAnimationFrame(() => {
            this.frame = undefined;
            const fragment = document.createDocumentFragment();
            for (const p of this.pages) {
                if (p.node.parentNode)
                    break;
                p.node.style.height = (p.items.length * 38) + 'px';
                fragment.append(p.node);
                this.observer.observe(p.node);
            }
            this.root.prepend(fragment);
            for (const p of this.pages) {
                if (p === this.pages[0] || p.visible) {
                    if (p.node.childElementCount !== p.items.length)
                        this.mount(p);
                }
                else if (p.node.childElementCount)
                    this.unmount(p);
            }
        });
    }
    trim() {
        const cutoff = Date.now() - HISTORY_MS;
        while (this.count) {
            const page = this.pages.at(-1);
            if (this.count <= MAX_HISTORY_ROWS && page.items.at(-1).t >= cutoff)
                break;
            this.count--;
            page.items.pop();
            if (!page.items.length) {
                this.observer.unobserve(page.node);
                page.node.remove();
                this.pages.pop();
            }
            else if (page.node.childElementCount)
                this.mount(page);
            else
                page.node.style.height = (page.items.length * 38) + 'px';
        }
    }
    removeWhere(matches) {
        const remaining = this.pages.flatMap(p => p.items).filter(item => !matches(item));
        this.reset(remaining.reverse());
    }
    reset(entries = [], filter = this.filter) {
        this.observer.disconnect();
        this.pages = [];
        this.count = 0;
        this.root.replaceChildren();
        this.filter = filter;
        for (const item of entries)
            this.add(item);
    }
}
