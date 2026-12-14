(() => {
  // Currency display formatting for Proposal + Kickoff monetary inputs.
  // Keep typing simple: add the dollar sign while entering a value, then add
  // thousands separators when the user leaves the field.
  const currencySelector = [
    '.price-value',
    '.basic-summary-amount',
    '#basicOverheadAmount',
    '.summary-division-amount',
    '.summary-sub-amount',
    '.summary-custom-amount',
    '.summary-extra-amount',
    '[data-kickoff-info="contractValue"]',
    '[data-kickoff-division-field="budget"]'
  ].join(',');

  function hasNumericValue(value) {
    return /\d/.test(String(value ?? ''));
  }

  function liveDollarPrefix(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    if (raw.includes('$')) return raw;
    if (raw.startsWith('-')) return `-$${raw.slice(1)}`;
    if (raw.startsWith('(') && raw.endsWith(')')) return `($${raw.slice(1, -1)})`;
    return `$${raw}`;
  }

  function formatCurrencyValue(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    if (!hasNumericValue(raw)) return raw;

    const parentheticalNegative = /^\(.*\)$/.test(raw);
    const negative = parentheticalNegative || /^\s*-/.test(raw);
    const numericText = raw.replace(/[^0-9.]/g, '');
    const firstDecimal = numericText.indexOf('.');
    const normalizedText = firstDecimal >= 0
      ? numericText.slice(0, firstDecimal + 1) + numericText.slice(firstDecimal + 1).replace(/\./g, '')
      : numericText;
    let amount = Number.parseFloat(normalizedText);
    if (!Number.isFinite(amount)) return liveDollarPrefix(raw);
    if (negative) amount = -Math.abs(amount);

    const decimalMatch = normalizedText.match(/\.(\d+)/);
    const enteredDecimals = decimalMatch ? decimalMatch[1].length : 0;
    const showCents = enteredDecimals > 0;
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: showCents ? 2 : 0,
      maximumFractionDigits: 2
    }).format(amount);
  }

  function refreshTotalsFor(input) {
    try {
      if (input.matches('.basic-summary-amount,#basicOverheadAmount') && typeof updateBasicSummaryTotal === 'function') updateBasicSummaryTotal();
      if (input.matches('.summary-division-amount,.summary-sub-amount,.summary-custom-amount,.summary-extra-amount') && typeof updateAdvancedSummaryTotals === 'function') updateAdvancedSummaryTotals();
    } catch (err) {
      console.warn('Currency total refresh failed.', err);
    }
  }

  document.addEventListener('input', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches(currencySelector)) return;
    const next = liveDollarPrefix(input.value);
    if (next !== input.value) {
      const wasAtEnd = input.selectionStart === input.value.length;
      input.value = next;
      if (wasAtEnd) {
        try { input.setSelectionRange(next.length, next.length); } catch {}
      }
    }
  });

  document.addEventListener('focusout', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches(currencySelector)) return;
    const next = formatCurrencyValue(input.value);
    if (next === input.value) return;
    input.value = next;
    refreshTotalsFor(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

  window.formatKoehnCurrencyValue = formatCurrencyValue;
})();

(() => {
  if (!document.querySelector('script[data-proposal-alternate-controls]')) {
    const script = document.createElement('script');
    script.src = 'proposal-alternate-controls.js?v=20260904-2';
    script.async = false;
    script.dataset.proposalAlternateControls = 'true';
    script.onerror = () => console.error('Proposal alternate controls failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  if (!document.querySelector('script[data-scope-site-controls]')) {
    const script = document.createElement('script');
    script.src = 'scope-site-controls.js?v=20260909-1';
    script.async = false;
    script.dataset.scopeSiteControls = 'true';
    script.onerror = () => console.error('Scope site usability controls failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  if (!document.querySelector('script[data-underline-space-fix]')) {
    const script = document.createElement('script');
    script.src = 'underline-space-fix.js?v=20260916-2';
    script.async = false;
    script.dataset.underlineSpaceFix = 'true';
    script.onerror = () => console.error('Continuous PDF underline fix failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  if (!window.ScopeProjectJournal && !document.querySelector('script[data-archive-tombstone-fix]')) {
    const script = document.createElement('script');
    script.src = 'archive-tombstone-fix.js?v=20261214-3';
    script.async = false;
    script.dataset.archiveTombstoneFix = 'true';
    script.onerror = () => console.error('Durable archive tombstone protection failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  if (!document.querySelector('script[data-kickoff-ui-repairs]')) {
    const script = document.createElement('script');
    script.src = 'kickoff-ui-repairs.js?v=20260916-1';
    script.async = false;
    script.dataset.kickoffUiRepairs = 'true';
    script.onerror = () => console.error('Kickoff UI repairs failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  // Safe workflow tools: no MutationObserver loop on Kickoff.
  if (!document.querySelector('script[data-scope-workflow-safe]')) {
    const script = document.createElement('script');
    script.src = 'scope-workflow-tools-safe.js?v=20260917-2';
    script.async = false;
    script.dataset.scopeWorkflowSafe = 'true';
    script.onerror = () => console.error('Safe scope workflow tools failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  // Drag-and-drop ordering for Kickoff divisions and quote PDFs.
  if (!document.querySelector('script[data-kickoff-drag-page-order]')) {
    const script = document.createElement('script');
    script.src = 'kickoff-drag-page-order.js?v=20260917-1';
    script.async = false;
    script.dataset.kickoffDragPageOrder = 'true';
    script.onerror = () => console.error('Kickoff drag-and-drop page ordering failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  // Proposal dashboard latest issue + selectable Internal Notes divisions.
  if (!document.querySelector('script[data-workflow-card-notes-enhancements]')) {
    const script = document.createElement('script');
    script.src = 'workflow-card-notes-enhancements.js?v=20260917-1';
    script.async = false;
    script.dataset.workflowCardNotesEnhancements = 'true';
    script.onerror = () => console.error('Proposal issue card / internal notes enhancements failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  // Kickoff shortcut for browsing proposal-side Internal Notes by division.
  if (!document.querySelector('script[data-kickoff-internal-notes-reference]')) {
    const script = document.createElement('script');
    script.src = 'kickoff-internal-notes-reference.js?v=20260917-1';
    script.async = false;
    script.dataset.kickoffInternalNotesReference = 'true';
    script.onerror = () => console.error('Kickoff Internal Notes reference shortcut failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  // Make Revision Comparison show the exact changed wording at a glance.
  if (!document.querySelector('script[data-revision-highlight-enhancement]')) {
    const script = document.createElement('script');
    script.src = 'revision-highlight-enhancement.js?v=20260917-2';
    script.async = false;
    script.dataset.revisionHighlightEnhancement = 'true';
    script.onerror = () => console.error('Revision comparison highlighting failed to load.');
    document.head.appendChild(script);
  }
})();

(() => {
  // Keep both revision columns synchronized so corresponding scope lines stay level.
  if (!document.querySelector('script[data-revision-row-alignment]')) {
    const script = document.createElement('script');
    script.src = 'revision-row-alignment.js?v=20260917-1';
    script.async = false;
    script.dataset.revisionRowAlignment = 'true';
    script.onerror = () => console.error('Revision comparison row alignment failed to load.');
    document.head.appendChild(script);
  }
})();


(() => {
  // Reduce downloaded Proposal PDF size while preserving full-resolution artwork.
  if (!document.querySelector('script[data-pdf-lossless-size-optimization]')) {
    const script = document.createElement('script');
    script.src = 'pdf-lossless-size-optimization.js?v=20260921-2';
    script.async = false;
    script.dataset.pdfLosslessSizeOptimization = 'true';
    script.onerror = () => console.error('Proposal PDF lossless size optimization failed to load.');
    document.head.appendChild(script);
  }
})();
