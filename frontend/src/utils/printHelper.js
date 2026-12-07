/**
 * Ensures a dedicated direct child #print-portal container on document.body
 * and triggers single-page isolated printing so modals/slips never print
 * duplicated background content onto extra pages.
 */
export function getPrintPortalContainer() {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById('print-portal');
  if (!el) {
    el = document.createElement('div');
    el.id = 'print-portal';
    document.body.appendChild(el);
  }
  return el;
}

export function triggerPortalPrint() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  document.body.classList.add('has-print-portal');

  const cleanup = () => {
    document.body.classList.remove('has-print-portal');
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup);

  // Allow React portal flush before opening print dialog
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.print();
      // Fallback cleanup in case afterprint doesn't fire in some browsers
      setTimeout(cleanup, 1500);
    });
  });
}
