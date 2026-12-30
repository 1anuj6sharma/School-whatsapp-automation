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
      const cleanId = String(elementId || 'printable-receipt').replace(/^#/, '');
      const sourceEl = document.getElementById(cleanId);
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

      const inlineStyleChunks = [];
      const externalLinkNodes = [];
      Array.from(document.styleSheets).forEach((sheet) => {
        try {
          const rules = Array.from(sheet.cssRules || [])
            .map((rule) => rule.cssText)
            .join('\n');
          if (rules) {
            inlineStyleChunks.push(`<style>${rules}</style>`);
          }
        } catch {
          if (sheet.href) {
            externalLinkNodes.push(`<link rel="stylesheet" href="${sheet.href}" />`);
          }
        }
      });
      const headNodes = [...externalLinkNodes, ...inlineStyleChunks].join('\n');

      const useA4CenteredA6 = Boolean(config.RECEIPT_PRINT_LEFT_OFFSET_CM);
      const pageSizeCss = useA4CenteredA6
        ? 'A4 portrait'
        : `${config.PAPER_WIDTH_CM}cm ${config.PAPER_HEIGHT_CM}cm`;

      const leftOffsetCss = useA4CenteredA6
        ? `
          @media print {
            html, body {
              width: 21cm !important;
              height: 29.7cm !important;
              margin: 0 !important;
              padding: 0 !important;
              overflow: hidden !important;
            }
            .print-quarter-sheet {
              width: 21cm !important;
              height: ${config.PAPER_HEIGHT_CM}cm !important;
              display: flex !important;
              justify-content: center !important;
              align-items: center !important;
              padding: 0 !important;
              margin: 0 !important;
              overflow: visible !important;
            }
            .print-quarter-sheet [data-receipt-box="true"] {
              flex-shrink: 0 !important;
            }
          }
        `
        : '';

      const pageCss = `
        <style>
          @page {
            size: ${pageSizeCss};
            margin: 0;
          }
          html, body {
            width: ${useA4CenteredA6 ? '21cm' : `${config.PAPER_WIDTH_CM}cm`} !important;
            height: ${useA4CenteredA6 ? '29.7cm' : `${config.PAPER_HEIGHT_CM}cm`} !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .print-quarter-sheet, .print-quarter-sheet * {
            box-shadow: none !important;
          }
          ${leftOffsetCss}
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

        const boxEl = doc.querySelector('[data-receipt-box="true"]');
        const contentEl = doc.querySelector('[data-receipt-content="true"]');
        if (boxEl && contentEl) {
          const cs = win.getComputedStyle(boxEl);
          const padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
          const availH = boxEl.clientHeight - padV;
          const isOnlineReceipt = contentEl.getAttribute('data-online-receipt') === 'true';

          if (availH > 0) {
            if (isOnlineReceipt) {
              // Step 1: Tighten row & section gaps if roomy defaults overflow
              if (contentEl.scrollHeight > availH) {
                contentEl.style.setProperty('--rcpt-row-gap', '0.07cm');
                contentEl.style.setProperty('--rcpt-section-gap', '0.14cm');
              }
              if (contentEl.scrollHeight > availH) {
                contentEl.style.setProperty('--rcpt-row-gap', '0.04cm');
                contentEl.style.setProperty('--rcpt-section-gap', '0.10cm');
              }

              // Step 2: Shrink signing space from 2.2cm down to 1.5cm -> 1.0cm -> 0.6cm minimum
              if (contentEl.scrollHeight > availH) {
                contentEl.style.setProperty('--rcpt-sign-space', '1.5cm');
              }
              if (contentEl.scrollHeight > availH) {
                contentEl.style.setProperty('--rcpt-sign-space', '1.0cm');
              }
              if (contentEl.scrollHeight > availH) {
                contentEl.style.setProperty('--rcpt-sign-space', '0.6cm');
              }

              // Step 3: Proportional font-size reduction (never below 6.2pt)
              if (contentEl.scrollHeight > availH) {
                const minFontPx = (6.2 * 96) / 72;
                const ratio = Math.max(0.88, availH / contentEl.scrollHeight);
                const allNodes = [contentEl, ...contentEl.querySelectorAll('*')];
                allNodes.forEach((node) => {
                  const fs = parseFloat(win.getComputedStyle(node).fontSize);
                  if (fs > minFontPx) {
                    node.style.fontSize = `${Math.max(minFontPx, fs * ratio).toFixed(2)}px`;
                  }
                });
              }

              // Step 4: Scale down proportionally if still needed (never below MIN_FIT_SCALE)
              const actualH = contentEl.scrollHeight;
              if (actualH > availH) {
                const scale = Math.max(config.MIN_FIT_SCALE, Math.min(1, availH / actualH));
                contentEl.style.transformOrigin = 'top left';
                contentEl.style.transform = `scale(${scale})`;
                contentEl.style.width = `${100 / scale}%`;
                contentEl.style.height = `${100 / scale}%`;
              }
            } else {
              // Cash at Counter & other slips: exact original auto-fit behavior
              const actualH = contentEl.scrollHeight;
              if (actualH > availH) {
                const scale = Math.max(config.MIN_FIT_SCALE, Math.min(1, availH / actualH));
                contentEl.style.transformOrigin = 'top left';
                contentEl.style.transform = `scale(${scale})`;
                contentEl.style.width = `${100 / scale}%`;
              }
            }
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

      // Wait for inline styles + fonts to settle before measuring & printing
      const triggerWhenReady = () => {
        requestAnimationFrame(() => {
          requestAnimationFrame(runPrint);
        });
      };

      const fontReady = doc.fonts?.ready;
      if (fontReady && typeof fontReady.then === 'function') {
        Promise.race([
          fontReady,
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]).then(triggerWhenReady);
      } else {
        setTimeout(triggerWhenReady, 60);
      }
    });
  });
}

/**
 * Prints a custom-sized slip (e.g. HDFC Bank Cash Deposit Slip 9.6in x 3.6in)
 * in an isolated hidden <iframe> without touching any existing receipt CSS.
 */
export function triggerIsolatedCustomSlipPrint(elementId, { width = '9.6in', height = '3.6in' } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const cleanId = String(elementId || '').replace(/^#/, '');
      const sourceEl = document.getElementById(cleanId);
      if (!sourceEl) return;

      const prevFrame = document.getElementById('isolated-custom-slip-frame');
      if (prevFrame) prevFrame.remove();

      const iframe = document.createElement('iframe');
      iframe.id = 'isolated-custom-slip-frame';
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = width;
      iframe.style.height = height;
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      document.body.appendChild(iframe);

      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc) {
        iframe.remove();
        return;
      }

      const headNodes = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
        .map((node) => node.outerHTML)
        .join('\n');

      const pageCss = `
        <style>
          @page {
            size: ${width} ${height};
            margin: 0;
          }
          html, body {
            width: ${width} !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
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

      setTimeout(() => {
        requestAnimationFrame(() => {
          requestAnimationFrame(runPrint);
        });
      }, 100);
    });
  });
}
