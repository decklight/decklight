// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { closeOnBackdrop, mountOverlay } from './overlay.js';
import { slideFacts } from './slide-facts.js';
import { writtenMarks } from '../../shared/sentences.mjs';

export function createReaderPanels({ root, instance, overlays, narration, notesDraftOf }) {
  let panel = null;
  let view = null;

  function close() {
    panel?.remove();
    panel = view = null;
  }
  function refresh() {
    if (!panel) return;
    const { slide } = instance.state;
    panel.querySelector('.reader-title').textContent = view + ' · slide ' + slide;
    if (view === 'Speaker notes') {
      panel.querySelector('textarea').value = writtenMarks(notesDraftOf(slide));
      return;
    }
    const steps = instance._records[slide - 1]?.groups.length ?? 0;
    const rows = slideFacts(instance._sections[slide - 1], slide, steps, narration.status());
    const list = panel.querySelector('dl');
    list.replaceChildren();
    for (const { key, value, extra } of rows) {
      const label = document.createElement('dt');
      label.textContent = key;
      const fact = document.createElement('dd');
      fact.textContent = extra ? value + ' · ' + extra : value;
      list.append(label, fact);
    }
  }
  function open(which) {
    if (view === which) { close(); return; }
    close();
    overlays.opening();
    view = which;
    panel = document.createElement('div');
    panel.className = 'decklight-narr dl-editor-region';
    panel.innerHTML = '<div class="narr-card" role="dialog"><div class="narr-head">'
      + '<span class="reader-title"></span><button type="button" class="narr-prev-btn" aria-label="Close">Close</button></div>'
      + (which === 'Inspector' ? '<dl></dl>' : '<textarea class="narr-input edit-notes" aria-label="Speaker notes" readonly></textarea>')
      + '</div>';
    panel.querySelector('button').addEventListener('click', close);
    closeOnBackdrop(panel, close);
    mountOverlay(root, panel, { label: which, dialog: () => panel?.querySelector('.narr-card') });
    refresh();
  }
  overlays.register({ isOpen: () => !!panel, close, keydown: (e) => e.key === 'Escape' && (close(), true) });
  return { inspector: { open: () => open('Inspector'), close, refresh, onSlide: refresh }, notes: () => open('Speaker notes') };
}
