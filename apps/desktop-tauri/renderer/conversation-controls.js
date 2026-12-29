"use strict";
window.wincmuxConversationControls = ({dialog, list, info, search, provider, fromDate, toDate, view, favoritesOnly,
  compact, pageSize, sortOrder, pageLabel, previous, next, marked, itemKey, render, getPage, setPage}) => {
  const layoutKey = 'wincmux.conversations.compact.v1';
  const sizeKey = 'wincmux.conversations.pageSize.v1';
  const sortKey = 'wincmux.conversations.sort.v1';
  const sortOptions = ['newest', 'oldest', 'largest', 'smallest'];
  function localDay(seconds) {
    if (!Number.isFinite(seconds)) return '';
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  // The dates stay as entered; a reversed range explains why the list is empty. The same day is valid.
  info.id ||= 'conversationInfo';
  info.setAttribute('role', 'status');
  function reversedDates() {
    const reversed = Boolean(fromDate.value && toDate.value && fromDate.value > toDate.value);
    for (const control of [fromDate, toDate]) {
      control.setAttribute('aria-invalid', String(reversed));
      control.setAttribute('aria-describedby', reversed ? info.id : '');
    }
    return reversed;
  }
  const timeValue = item => Number.isFinite(item.updated_at) ? item.updated_at : 0;
  const newestFirst = (a, b) => timeValue(b) - timeValue(a) || itemKey(a).localeCompare(itemKey(b));
  function compareConversations(a, b) {
    if (sortOrder.value === 'oldest') return timeValue(a) - timeValue(b) || itemKey(a).localeCompare(itemKey(b));
    if (sortOrder.value === 'largest' || sortOrder.value === 'smallest') {
      const left = Number.isFinite(a.size_bytes) ? a.size_bytes : null;
      const right = Number.isFinite(b.size_bytes) ? b.size_bytes : null;
      if (left === null) return right === null ? newestFirst(a, b) : 1;
      if (right === null) return -1;
      return (sortOrder.value === 'largest' ? right - left : left - right) || newestFirst(a, b);
    }
    return newestFirst(a, b);
  }
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} B`;
    const unit = bytes < 1024 * 1024 ? 'KiB' : 'MiB';
    const value = bytes / (unit === 'KiB' ? 1024 : 1024 * 1024);
    return `${new Intl.NumberFormat(window.wincmuxI18n?.language === 'ko' ? 'ko-KR' : 'en-US', { maximumFractionDigits: 1 }).format(value)} ${unit}`;
  }
  const t = key => window.wincmuxI18n.t(key);
  const scope = dialog.id || 'conversation';
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  let openOnly = null, openOnlyText = null;
  // Created on first use so callers that pass no open panes keep the original filters.
  function ensureOpenFilter() {
    const text = t('Open conversations only');
    if (openOnly) {
      if (openOnlyText.textContent !== text) openOnlyText.textContent = text;
      return;
    }
    const label = element('label', 'conversation-open-filter');
    openOnly = element('input');
    openOnly.type = 'checkbox';
    openOnly.id = `${scope}OpenOnly`;
    openOnly.dataset.conversation = 'open-only';
    openOnly.checked = false;
    if (list.id) openOnly.setAttribute('aria-controls', list.id);
    openOnlyText = element('span', '', text);
    label.append(openOnly, openOnlyText);
    const anchor = favoritesOnly.closest?.('label');
    if (anchor?.parentNode) anchor.after(label);
    else (dialog.querySelector('.conversation-filters') || dialog).append(label);
    openOnly.addEventListener('change', filterChanged);
    // Callers reset their own filters when the dialog opens; this one matches that.
    dialog.addEventListener('close', () => { if (!dialog.open) openOnly.checked = false; });
  }
  function pageItems(items, openPanes) {
    let page = getPage();
    const query = search.value.trim().toLowerCase();
    if (openPanes) ensureOpenFilter();
    const onlyOpen = Boolean(openOnly?.checked);
    const visible = items.filter(item => (!onlyOpen || Boolean(openPanes?.get(itemKey(item))))
      && (!provider.value || item.provider === provider.value)
      && `${item.title} ${item.id} ${item.cwd}`.toLowerCase().includes(query)
      && (view.value === 'all' || marked(item, 'hidden') === (view.value === 'hidden'))
      && (!favoritesOnly.checked || marked(item, 'favorite'))
      && (!fromDate.value || localDay(item.updated_at) >= fromDate.value)
      && (!toDate.value || (localDay(item.updated_at) && localDay(item.updated_at) <= toDate.value))).sort(compareConversations);
    const size = Number(pageSize.value), pages = Math.max(1, Math.ceil(visible.length / size));
    page = Math.min(page, pages);
    const start = (page - 1) * size;
    const hiddenCount = items.filter(item => marked(item, 'hidden')).length;
    info.textContent = reversedDates() ? window.wincmuxI18n.t('End date must be on or after the start date.')
      : `${visible.length}개 대화 · 숨김 ${hiddenCount}개 · 원본은 각 도구가 보관합니다.`;
    pageLabel.textContent = `${page} / ${pages} 페이지${visible.length ? ` · ${start + 1}–${Math.min(start + size, visible.length)} / ${visible.length}` : ''}`;
    previous.disabled = page <= 1; next.disabled = page >= pages;
    dialog.classList.toggle('conversation-compact', compact.checked);
    setPage(page);
    return visible.slice(start, start + size);
  }
  compact.checked = localStorage.getItem(layoutKey) === '1';
  pageSize.value = ['10', '20', '50'].includes(localStorage.getItem(sizeKey)) ? localStorage.getItem(sizeKey) : '10';
  sortOrder.value = sortOptions.includes(localStorage.getItem(sortKey)) ? localStorage.getItem(sortKey) : 'newest';
  const filterChanged = () => { setPage(1); render(); };
  search.addEventListener('input', filterChanged);
  for (const control of [provider, fromDate, toDate, view, favoritesOnly]) control.addEventListener('change', filterChanged);
  compact.addEventListener('change', () => { localStorage.setItem(layoutKey, compact.checked ? '1' : '0'); render(); });
  pageSize.addEventListener('change', () => { localStorage.setItem(sizeKey, pageSize.value); setPage(1); render(); });
  sortOrder.addEventListener('change', () => { localStorage.setItem(sortKey, sortOrder.value); setPage(1); render(); list.scrollTop = 0; });
  previous.addEventListener('click', () => { setPage(getPage() - 1); render(); list.scrollTop = 0; });
  next.addEventListener('click', () => { setPage(getPage() + 1); render(); list.scrollTop = 0; });
  const findButtons = row => Array.from(row.querySelectorAll('button'));
  const isResumeButton = node => String(node?.className || '').split(/\s+/).includes('conversation-resume');
  function captureFocus(fallback = null) {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active && active.dataset?.picker) return { type: 'picker', picker: active.dataset.picker };
    const rows = Array.from(list.querySelectorAll('.conversation-row'));
    if (active) {
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (findButtons(row).includes(active)) {
          return {
            type: 'row',
            provider: row.dataset?.provider,
            id: row.dataset?.id,
            action: active.dataset?.action || (isResumeButton(active) ? 'resume' : null),
            index: i
          };
        }
      }
    }
    if (fallback && fallback.type === 'row' && fallback.index == null) {
      const index = rows.findIndex(r => r.dataset?.provider === fallback.provider && r.dataset?.id === fallback.id);
      if (index >= 0) return { ...fallback, index };
    }
    return fallback;
  }
  function focusRow(row, action) {
    const buttons = findButtons(row).filter(button => !button.disabled);
    if (!buttons.length) return false;
    const match = action === 'resume'
      ? buttons.find(isResumeButton)
      : (action ? buttons.find(button => button.dataset?.action === action) : null);
    (match || buttons[0]).focus();
    return true;
  }
  function restoreFocus(snapshot) {
    if (!snapshot || !dialog.open) return false;
    const active = document.activeElement;
    if (active !== dialog && dialog.contains?.(active)) return false;
    if (snapshot.type === 'picker') {
      const picker = Array.from(dialog.querySelectorAll('[data-picker]'))
        .find(button => button.dataset?.picker === snapshot.picker && !button.disabled);
      (picker || search).focus();
      return true;
    }
    if (snapshot.type === 'row') {
      const rows = Array.from(list.querySelectorAll('.conversation-row'));
      const sameRow = rows.find(row => row.dataset?.provider === snapshot.provider && row.dataset?.id === snapshot.id);
      if (sameRow && focusRow(sameRow, snapshot.action)) return true;
      if (rows.length) {
        const nextIndex = Math.min(Math.max(0, snapshot.index ?? 0), rows.length - 1);
        if (focusRow(rows[nextIndex], snapshot.action)) return true;
      }
      search.focus();
      return true;
    }
    return false;
  }
  let openSequence = 0;
  function decorateOpen(row, details, button, entry) {
    if (!entry) return;
    const id = `${scope}-open-${++openSequence}`;
    const { current } = entry;
    row.className += current ? ' conversation-open conversation-current' : ' conversation-open';
    if (current) row.setAttribute('aria-current', 'true');
    const status = element('span', 'conversation-open-status');
    status.id = id;
    status.append(element('span', 'conversation-open-state', t(current ? 'Already open in this terminal' : 'Already open in another terminal')));
    // Flex drops whitespace-only text visually but keeps the words apart for screen readers.
    if (entry.working) status.append(' ', element('span', 'conversation-open-working', t('Working')));
    const location = typeof entry.location === 'string' ? entry.location.trim() : '';
    if (location) {
      const place = element('span', 'conversation-open-location', location);
      place.title = location;
      place.setAttribute('data-i18n-ignore', '');
      status.append(' ', place);
    }
    const heading = details.querySelector('.conversation-title');
    heading.id = id + '-title';
    heading.after(status);
    button.textContent = t(current ? 'Current conversation' : 'Go to terminal');
    button.dataset.openState = current ? 'current' : 'other';
    button.disabled = current || button.disabled;
    button.title = '';
    button.setAttribute('aria-describedby', `${heading.id} ${status.id}`);
  }
  return { pageItems, decorateOpen, formatBytes, captureFocus, restoreFocus };
};
