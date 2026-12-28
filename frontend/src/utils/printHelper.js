import { SLIP_PRINT_CONFIG } from './printConfig';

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

/**
 * Prints a receipt/slip from an isolated hidden <iframe> sized strictly
 * to PAPER_WIDTH_CM x PAPER_HEIGHT_CM so app layout, sidebar, modals,
 * scroll position, and A4 @page rules cannot shift or clip it.
 */
export function triggerIsolatedReceiptPrint(elementId = 'printable-receipt', config = SLIP_PRINT_CONFIG) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const sourceEl = document.getElementById(elementId);
      if (!sourceEl) {
        triggerPortalPrint();
        return;
      }

      const prevFrame = document.getElementById('isolated-receipt-print-frame');
      if (prevFrame) prevFrame.remove();

      const iframe = document.createElement('iframe');
      iframe.id = 'isolated-receipt-print-frame';
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = `${config.PAPER_WIDTH_CM}cm`;
      iframe.style.height = `${config.PAPER_HEIGHT_CM}cm`;
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      document.body.appendChild(iframe);

      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc) {
        iframe.remove();
        triggerPortalPrint();
        return;
      }

      const headNodes = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
        .map((node) => node.outerHTML)
        .join('\n');

      const pageCss = `
        <style>
          @page {
            size: ${config.PAPER_WIDTH_CM}cm ${config.PAPER_HEIGHT_CM}cm;
            margin: 0;
          }
          html, body {
            width: ${config.PAPER_WIDTH_CM}cm !important;
            height: ${config.PAPER_HEIGHT_CM}cm !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .print-quarter-sheet, .print-quarter-sheet * {
            box-shadow: none !important;
          }
        </style>
      `;

      doc.open();
      doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8" />${headNodes}${pageCss}</head><body></body></html>`);
      doc.close();

      const cloned = doc.importNode(sourceEl, true);
      doc.body.appendChild(cloned);

      const runPrint = () => {
        const win = iframe.contentWindow;
        if (!win) return;

        // Auto-fit content inside the padded 9.44cm x 11.36cm receipt box (never below MIN_FIT_SCALE, never clip)
        const boxEl = doc.querySelector('[data-receipt-box="true"]');
        const contentEl = doc.querySelector('[data-receipt-content="true"]');
        if (boxEl && contentEl) {
          const cs = win.getComputedStyle(boxEl);
          const padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
          const availH = boxEl.clientHeight - padV;
          const actualH = contentEl.scrollHeight;
          if (availH > 0 && actualH > availH) {
            const scale = Math.max(config.MIN_FIT_SCALE, Math.min(1, availH / actualH));
            contentEl.style.transformOrigin = 'top left';
            contentEl.style.transform = `scale(${scale})`;
            contentEl.style.width = `${100 / scale}%`;
          }
        }

        const cleanup = () => {
          win.removeEventListener('afterprint', cleanup);
          setTimeout(() => {
            if (iframe.parentNode) iframe.remove();
          }, 300);
        };
        win.addEventListener('afterprint', cleanup);

        win.focus();
        win.print();
        setTimeout(cleanup, 60000);
      };

      // Wait briefly for cloned stylesheets to apply
      setTimeout(() => {
        requestAnimationFrame(() => {
          requestAnimationFrame(runPrint);
        });
      }, 60);
    });
  });
}
