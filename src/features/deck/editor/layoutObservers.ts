// Plain DOM code only: this is bundled into the DOM component's web view (no native imports).

/**
 * Calls `report` with the element's rounded-up height in CSS px: once now and after every change
 * (never twice with the same value). Returns the disconnect function.
 */
export function observeContentHeight(root: HTMLElement, report: (height: number) => void): () => void {
  let last = -1;
  const measure = () => {
    const height = Math.ceil(root.getBoundingClientRect().height);
    if (height !== last) {
      last = height;
      report(height);
    }
  };
  const observer = new ResizeObserver(measure);
  observer.observe(root);
  measure();
  return () => observer.disconnect();
}
