(function () {
  'use strict';
  function createNotice() {
    const node = document.createElement('p');
    node.className = 'fm-notice';
    node.setAttribute('role', 'status');
    node.hidden = true;
    document.body.append(node);
    let timer, fade;
    return (message, error = false) => {
      clearTimeout(timer);
      fade?.cancel();
      node.dataset.error = String(error);
      node.textContent = message;
      node.hidden = false;
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        fade = node.animate?.([{ opacity: 1 }, { opacity: 1, offset: 0.86 }, { opacity: 0 }], 2200);
      }
      timer = setTimeout(() => { node.hidden = true; node.textContent = ''; }, 2200);
    };
  }
  function create({ host, open, choose, report, notify = createNotice(), settings, closeSettings = () => {}, close,
    onRecords = () => {}, onImported, seek, recordActions, annotationFrame, persistent = false, sharedDock = false }) {
    const make = (tag, className, text) => { const node = document.createElement(tag); node.className = className || ''; if (text !== undefined) node.textContent = text; return node; };
    const icon = (name, label, action) => { const b = make('button', 'fm-icon'); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.innerHTML = window.EVAIcons.svg(name); b.onclick = action; return b; };
    const root = make('section', 'framilo-management'); root.id = 'management'; root.setAttribute('aria-label', '视频管理');
    const isHome = () => !root.hidden && root.dataset.player !== 'true';
    const sidebar = make('nav', 'fm-sidebar'); sidebar.setAttribute('aria-label', '视频分类');
    sidebar.hidden = true;
    const dock = make('nav', 'shell-dock fm-dock');
    dock.setAttribute('aria-label', '管理工具');
    dock.dataset.open = 'true';
    const edge = make('div', 'fm-category-edge');
    const categoryTool = icon('category', '分类', toggleCategories);
    const recordsTool = icon('records', '记录（B）', () => toggleRecords());
    dock.append(categoryTool, recordsTool, icon('settings', '设置', settings));
    let dragDrawer = false, held, pointed, suppressCategoryClick = false, categoryExit;
    const categoryOpen = () => !sidebar.hidden && !sidebar.inert;
    const categoryAnchor = () => sharedDock ? document.querySelector('.fm-shared-dock [aria-label="分类"]') : categoryTool;
    function positionCategories() {
      const anchor = categoryAnchor(), rect = anchor?.getBoundingClientRect?.(), surface = root.getBoundingClientRect?.();
      if (!rect || !surface) return;
      sidebar.style.left = rect.left + rect.width / 2 - surface.left + 'px';
      sidebar.style.bottom = surface.bottom - rect.top + 8 + 'px';
      sidebar.style.maxHeight = Math.max(38, rect.top - surface.top - 52) + 'px';
    }
    function showCategories(show) {
      if (show) {
        if (categoryOpen()) return true;
        closeSettings();
        positionCategories();
        categoryExit?.cancel();
        categoryExit = null;
        sidebar.hidden = false;
        sidebar.inert = false;
      } else {
        stopCategoryGesture();
        dragDrawer = false;
        if (categoryOpen()) {
          sidebar.inert = true;
          if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && sidebar.animate) {
            const animation = sidebar.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 5px' }],
              { duration: 140, easing: 'ease-in', fill: 'forwards' });
            categoryExit = animation;
            animation.finished.then(() => {
              if (categoryExit !== animation) return;
              sidebar.hidden = true;
              categoryExit = null;
              animation.cancel();
            }, () => {});
          } else sidebar.hidden = true;
        }
      }
      categoryAnchor()?.setAttribute('aria-expanded', String(show));
      return true;
    }
    function toggleCategories(event) {
      closeSettings();
      if (suppressCategoryClick && event?.detail) {
        suppressCategoryClick = false;
        return;
      }
      return showCategories(!categoryOpen());
    }
    function markPointed(target) {
      if (pointed) delete pointed.dataset.pointed;
      pointed = target;
      if (pointed) pointed.dataset.pointed = 'true';
    }
    function stopCategoryGesture() {
      const gesture = held;
      held = null;
      markPointed(null);
      if (gesture?.anchor.hasPointerCapture?.(gesture.id)) gesture.anchor.releasePointerCapture(gesture.id);
    }
    function bindCategoryGesture(anchor) {
      const hit = event => document.elementFromPoint(event.clientX, event.clientY);
      const targetAt = event => {
        const node = hit(event);
        return node && [...dropTargets].find(button => button.contains(node));
      };
      anchor.onpointerdown = event => {
        suppressCategoryClick = false;
        if (held || event.button !== 0 || event.pointerType !== 'mouse') return;
        const wasOpen = categoryOpen();
        if (!showCategories(true)) return;
        held = { anchor, id: event.pointerId, wasOpen };
        anchor.setPointerCapture?.(event.pointerId);
      };
      anchor.onpointermove = event => {
        if (held?.id === event.pointerId) markPointed(targetAt(event));
      };
      anchor.onpointerup = event => {
        if (held?.id !== event.pointerId) return;
        const target = targetAt(event), { wasOpen } = held;
        const overAnchor = anchor.contains(hit(event) || null);
        stopCategoryGesture();
        suppressCategoryClick = true;
        if (target) target.click();
        else if (!overAnchor || wasOpen) showCategories(false);
      };
      anchor.onpointercancel = anchor.onlostpointercapture = event => {
        if (held?.id === event.pointerId) showCategories(false);
      };
      anchor.onkeydown = event => {
        if (event.key === 'Escape' && categoryOpen()) {
          showCategories(false);
          event.preventDefault();
        }
      };
    }
    if (!sharedDock) bindCategoryGesture(categoryTool);
    window.addEventListener?.('blur', () => { if (held) showCategories(false); });
    function revealDragDrawer() {
      if (!categoryOpen()) dragDrawer = showCategories(true);
    }
    function revealDrop(event) {
      if (!dragging || !event.dataTransfer.types.includes('application/x-framilo-media')) return;
      event.preventDefault();
      revealDragDrawer();
    }
    edge.ondragover = revealDrop;
    dock.ondragover = revealDrop;
    root.addEventListener('pointerdown', event => {
      if (categoryOpen() && !event.target.closest('.fm-sidebar,.fm-dock,.fm-shared-dock,.fm-scope,.context-wheel')) showCategories(false);
    });
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape' && categoryOpen()) {
        showCategories(false);
        categoryAnchor()?.focus();
        event.preventDefault();
      } else if (event.key === 'Escape' && pane === 'exchange' && showPane(null)) {
        event.preventDefault();
      }
    });
    window.addEventListener?.('resize', () => { if (!sidebar.hidden) positionCategories(); });
    window.addEventListener?.('keydown', event => {
      if (!isHome() || event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
          document.querySelector('dialog[open]') || event.target?.closest?.('input,textarea,select,[contenteditable]')) return;
      if (event.code === 'KeyB') { event.preventDefault(); toggleRecords(); }
      if (event.code === 'KeyO') { event.preventDefault(); settings(); }
    });
    const content = make('div', 'fm-content'), body = make('div', 'fm-body'), gallery = make('div', 'fm-gallery'), records = make('aside', 'fm-records');
    records.hidden = true; records.setAttribute('aria-label', '视频记录');
    let state, view = 'all', mode = 'list', selected = null, dragging = null;
    const dropTargets = new Set();
    let playingId = null, activeRecord = null;
    let clickIntent = null, lastDouble = null, selectTimer, openingRow = null;
    function cancelClick() {
      clearTimeout(selectTimer);
      clickIntent = null;
    }
    const doubleClickMs = () => host.doubleClickDelay?.() || host.doubleClickMs || 500;
    function doubleOpen(row, event) {
      const at = event?.timeStamp ?? Date.now();
      if (lastDouble?.id === row.id && at >= lastDouble.at && at - lastDouble.at <= doubleClickMs()) return;
      lastDouble = { id: row.id, at }; cancelClick(); return activate(row);
    }
    // Opening the sidebar can move a cover beneath the pointer. Resolve the
    // second physical click by its stable position, before the new target acts.
    root.addEventListener('click', event => {
      const previous = clickIntent; cancelClick();
      if (!previous || !event.detail || event.timeStamp <= previous.at || event.timeStamp - previous.at > doubleClickMs() || Math.abs(event.clientX - previous.x) > 4 || Math.abs(event.clientY - previous.y) > 4) return;
      event.preventDefault(); event.stopImmediatePropagation(); doubleOpen(previous.row, event);
    }, true);
    let sortKey = 'name', ascending = true;
    const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
    const browse = () => { cancelClick(); mode = mode === 'list' ? 'covers' : 'list'; render(); };
    const scope = make('div', 'fm-scope');
    const scopeButton = make('button', 'fm-nav', '全部视频');
    scopeButton.type = 'button';
    scopeButton.onclick = () => showCategories(sidebar.hidden);
    const viewButton = icon('records', '切换浏览模式', browse);
    scope.append(scopeButton, viewButton);
    const sharedHeader = sharedDock && document.querySelector('.fm-shared-header');
    const header = sharedHeader || make('header', 'fm-top shell-header');
    if (sharedHeader) {
      content.classList.add('fm-below-caption');
    } else {
      const windows = make('div', 'shell-windows');
      windows.append(icon('minimize', '最小化', () => host.windowAction('minimize')),
        icon('fullscreen', '全屏 / 退出全屏（F11）', () => host.windowAction('fullscreen')), icon('close', '关闭', close));
      for (const button of windows.children) button.className = 'shell-icon';
      header.append(windows);
      content.append(header);
    }
    header.classList.add('fm-standalone-header');
    const logoSlot = make('div', 'fm-title-logo');
    logoSlot.setAttribute('aria-label', 'Framilo');
    logoSlot.innerHTML = '<svg viewBox="0 0 128 128" aria-hidden="true"><path fill="#f5f7f8" d="M24 112V49C24 27 40 14 63 14H108V34H65C51 34 44 41 44 53V58H93V78H44V112Z"/><path fill="#9ebfd8" d="M65 14H108V34H65Z"/></svg>';
    header.prepend(logoSlot, scope);
    body.append(gallery, records);
    content.append(body);
    root.append(content, edge, sidebar);
    if (!sharedDock) root.append(dock);
    document.body.append(root);
    function nav(symbol, label, target) {
      const button = icon(symbol, label, () => {
        cancelClick();
        if (target === 'delete') {
          const row = state.media.find(row => row.id === selected);
          if (row) confirmRemoval(row);
          else notify('请先选择视频，或将视频拖到此处');
          return;
        }
        showCategories(false);
        view = target;
        selectRow(null);
        gallery.scrollTop = 0;
        render();
      });
      button.dataset.active = String(view === target);
      button.setAttribute('aria-pressed', button.dataset.active);
      dropTargets.add(button);
      button.ondragover = event => { if (event.dataTransfer.types.includes('application/x-framilo-media')) { event.preventDefault(); button.dataset.drop = 'true'; } };
      button.ondragleave = () => { delete button.dataset.drop; };
      button.ondrop = async event => {
        const id = event.dataTransfer.getData('application/x-framilo-media');
        if (!id || dragging?.mediaId !== id || dragging.applied) return;
        event.preventDefault();
        delete button.dataset.drop;
        dragging.applied = true;
        const patch = target === 'favorites' ? { favorite: true } : target === 'all' ? { favorite: false, categoryId: null } : { categoryId: target };
        const previous = state.media.find(row => row.id === id);
        if (dragDrawer) showCategories(false);
        if (target === 'delete') { if (previous) confirmRemoval(previous); return; }
        try {
          await host.organize(id, patch);
          notify(target === 'favorites' ? '已收藏' : target !== 'all' ? `已移入${label}` : previous?.favorite ? '已取消收藏' : '已移出分类');
          await refresh();
        } catch (e) { report(e); }
      };
      return button;
    }
    function confirmRemoval(row) {
      const revision = state.revision;
      const dialog = make('dialog', 'fm-dialog fm-remove-video');
      const message = host.proxyAction ? (row.managedByEagle||row.eagleSource?
        '移除本机记录、圈画及独占缓存和代理？保留 Eagle 原片和文字标注。':
        '移除本机视频记录、标注及独占缓存和代理？原片会保留。') : row.managedByEagle || row.eagleSource ? '该视频由 Eagle 管理，是否仅删除视频圈画记录？确认后将从 Framilo 列表移除，Eagle 原片和文字标注会保留。' : '是否删除该视频记录，原文件不会被删除。';
      dialog.setAttribute('aria-label', message);
      const cancel = make('button', '', '取消'), confirm = make('button', '', '确认删除');
      cancel.onclick = () => dialog.close();
      confirm.onclick = async () => {
        if (confirm.disabled) return;
        confirm.disabled = true;
        try {
          if (await host.removeVideo(row.id, revision, row.removalToken) && selected === row.id) selectRow(null);
          report(null); dialog.close();
          await refresh();
        } catch (error) { dialog.close(); report(error); await refresh(); }
      };
      const actions = make('div', 'fm-dialog-actions');
      actions.append(cancel, confirm);
      dialog.append(make('strong', '', row.name), make('p', '', message), actions);
      document.body.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      dialog.showModal();
      cancel.focus();
    }
    function draggable(node, mediaId) {
      node.draggable = true;
      node.ondragstart = event => {
        dragging = { mediaId, applied: false };
        event.dataTransfer.clearData();
        event.dataTransfer.setData('application/x-framilo-media', mediaId);
        event.dataTransfer.effectAllowed = 'move';
        node.dataset.dragging = 'true';
        revealDragDrawer();
      };
      node.ondragend = () => {
        dragging = null;
        delete node.dataset.dragging;
        for (const target of dropTargets) delete target.dataset.drop;
        if (dragDrawer) showCategories(false);
        if (state && isHome()) renderGallery(visibleRows());
      };
    }
    const cards = new Map(), recordCards = new Map();
    const recordList = make('div', 'fm-record-list');
    const exchangeBody = make('section', 'fm-exchange');
    const exchange = window.FramiloExchange?.create({ host, mount: exchangeBody, onImported });
    const exchangeTitle = make('span', '', '标注导入与导出');
    exchangeTitle.hidden = true;
    const recordHeader = make('div', 'fm-records-head');
    const closePanel = icon('close', '关闭记录', () => showPane(null));
    recordHeader.append(exchangeTitle, closePanel);
    recordList.hidden = exchangeBody.hidden = true;
    records.append(recordHeader, recordList, exchangeBody);
    if (persistent) {
      const grip = make('div', 'shell-record-grip fm-record-grip');
      grip.tabIndex = 0;
      grip.setAttribute('role', 'separator');
      grip.setAttribute('aria-label', '调整记录栏宽度');
      grip.setAttribute('aria-orientation', 'vertical');
      const resize = value => {
        const width = Math.round(Math.max(180, Math.min(560, window.innerWidth - 240, value)));
        document.documentElement.style.setProperty('--record-width', width + 'px');
        grip.setAttribute('aria-valuenow', String(width));
      };
      let pointer;
      grip.onpointerdown = event => {
        if (event.button !== 0) return;
        pointer = event.pointerId;
        grip.setPointerCapture(pointer);
        root.dataset.resizingRecords = 'true';
        event.preventDefault();
      };
      grip.onpointermove = event => { if (event.pointerId === pointer) resize(window.innerWidth - event.clientX); };
      grip.onlostpointercapture = () => { pointer = undefined; delete root.dataset.resizingRecords; };
      grip.onkeydown = event => {
        const change = event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0;
        if (!change) return;
        resize(records.clientWidth + change);
        event.preventDefault();
        event.stopPropagation();
      };
      records.append(grip);
    }
    let recordSource = null, recordsKey = null, overlaySequence = 0, pane = null, paneAnimation;
    function currentVideo() {
      const id = (isHome() ? selected : openingRow?.id || playingId || selected) || state?.lastOpened;
      return state?.media.find(row => row.id === id);
    }
    function showPane(next) {
      if (pane === next) return true;
      if (pane === 'records' && recordList.querySelector?.('.fm-record-delete .shell-delete-confirm:not([hidden])')) return false;
      if (pane === 'exchange' && !exchange.close()) return false;
      const wasOpen = pane !== null;
      pane = next;
      recordList.hidden = pane !== 'records';
      exchangeBody.hidden = pane !== 'exchange';
      const isExchange = pane === 'exchange';
      records.setAttribute('aria-label', isExchange ? '标注导入与导出' : '视频记录');
      const closeLabel = isExchange ? '关闭标注导入与导出' : '关闭记录';
      closePanel.setAttribute('aria-label', closeLabel);
      closePanel.title = closeLabel;
      exchangeTitle.hidden = !isExchange;
      if (isExchange) {
        exchange.setCurrent(currentVideo());
      }
      setRecordVisibility(pane !== null);
      paneAnimation?.cancel();
      if (pane && (wasOpen || isExchange) && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        paneAnimation = (isExchange ? exchangeBody : recordList).animate?.(
          [{ opacity: 0, transform: 'translateX(6px)' }, { opacity: 1, transform: 'translateX(0)' }],
          { duration: 160, easing: 'ease-out' });
      }
      return true;
    }
    function selectRow(row, reveal = true) {
      selected = row?.id || null;
      for (const [id, card] of cards) card.setAttribute('aria-pressed', String(id === selected));
      if (pane === 'exchange') { exchange.setCurrent(currentVideo()); return; }
      if (row) {
        closeSettings();
      }
      // Gallery covers survive text-only revisions. Resolve their selection
      // against the latest library snapshot before rendering the record cards.
      if (reveal) showRecords(state?.media.find(item => item.id === selected));
    }
    function toggleRecords() {
      closeSettings();
      const media = currentVideo();
      if (pane === 'records' || !media) showPane(null);
      else if (showPane('records')) selectRow(media);
    }
    function markRecord(id) {
      activeRecord = id;
      for (const entry of recordCards.values()) entry.button.setAttribute('aria-pressed', String(entry.notes.some(note => note.id === id)));
    }
    function setRecordVisibility(visible) {
      const changed = records.hidden === visible;
      const before = changed && isHome() && mode === 'covers' ? captureCards() : null;
      records.hidden = !visible;
      root.dataset.records = body.dataset.records = String(visible);
      const tool = sharedDock ? document.querySelector('.fm-shared-dock [aria-label^="记录"]') : recordsTool;
      tool?.setAttribute('aria-expanded', String(visible));
      onRecords(visible);
      if (before && state) {
        renderGallery(visibleRows());
        animateCards(before);
      }
    }
    function showRecords(row) {
      if (!row) {
        showPane(null);
        return;
      }
      showPane('records');
      if (recordSource !== row.id) {
        recordSource = row.id;
        activeRecord = null;
        recordsKey = null;
        for (const entry of recordCards.values()) unobserve(entry.preview);
        recordCards.clear();
        recordList.scrollTop = 0;
      }
      const notes = row.records.filter(note => !note.deleted && (!note.drawingId || note.text.trim() || note.objects?.length))
        .sort((a, b) => a.frame.time - b.frame.time || a.frame.ordinal - b.frame.ordinal);
      const knownFrames = new Map(notes.filter(note => Number.isSafeInteger(note.frame.ordinal)).map(note => [note.frame.time, note.frame.ordinal]));
      const groups = new Map();
      for (const note of notes) {
        const ordinal = note.frame.ordinal ?? knownFrames.get(note.frame.time) ?? annotationFrame?.(row.id, note.frame.time);
        const frameKey = Number.isSafeInteger(ordinal) ? 'frame:' + ordinal : 'time:' + note.frame.time;
        if (!groups.has(frameKey)) groups.set(frameKey, { ordinal, notes: [] });
        groups.get(frameKey).notes.push(note);
      }
      const key = JSON.stringify([row.sha256, row.filePath, row.missing, [...groups].map(([frame, group]) => [frame, group.notes.map(note => [note.id, note.revision])])]);
      if (key === recordsKey) return;
      recordsKey = key;
      const scroll = recordList.scrollTop;
      if (row.missing) {
        for (const entry of recordCards.values()) unobserve(entry.preview);
        recordCards.clear();
        recordList.replaceChildren();
        const explanation = make('p','fm-source-notice','找不到原视频，标注仍在。');
        const relink = make('button', 'fm-record', '定位原片');
        const results = make('div', 'fm-source-results');
        const chooseFile = (label, index) => {
          const button = make('button', 'fm-record', label);
          button.onclick = async () => {
            button.disabled = true;
            try { if (await host.relink(row.id, index)) await refresh(); }
            catch (e) { report(e); }
            finally { button.disabled = false; }
          };
          return button;
        };
        relink.onclick = async () => {
          if (relink.disabled) return;
          relink.disabled = true;
          results.replaceChildren(make('p', 'fm-source-notice', '正在查找原片…'));
          try {
            const result = await host.locateMedia(row.id);
            results.replaceChildren();
            if (result.status === 'linked') await refresh();
            else if (result.status === 'choose') results.append(
              make('p', 'fm-source-notice', '找到多个相同的视频，请选择一个位置。'),
              ...result.files.map((file, index) => chooseFile(file, index)));
            else if (result.status !== 'cancelled') {
              results.append(make('p', 'fm-source-notice', result.status === 'limited'
                ? '目录较大，请缩小范围或直接选择文件。' : '在此目录找不到原片。'), chooseFile('选择视频文件'));
            }
          }
          catch (e) { results.replaceChildren(); report(e); }
          finally { relink.disabled = false; }
        };
        recordList.append(explanation, relink, results);
        const clear = make('button', 'fm-record', '清除本机标注');
        clear.onclick = () => {
          const confirmation = make('dialog', 'fm-dialog'), message = make('p', '', '清除“' + row.name + '”的文字和圈画记录？源视频不受影响。');
          const actions = make('div', 'fm-dialog-actions'), no = make('button', '', '取消'), yes = make('button', '', '确认清除');
          no.onclick = () => confirmation.close();
          yes.onclick = async () => { yes.disabled = true; try { await host.clearMissingRecords(row.id, state.revision); confirmation.close(); selected = null; await refresh(); } catch (e) { report(e); } finally { yes.disabled = false; } };
          actions.append(no, yes); confirmation.append(message, actions); document.body.append(confirmation); confirmation.addEventListener('close', () => confirmation.remove(), { once: true }); confirmation.showModal();
        }; recordList.append(clear);
        recordList.scrollTop = scroll;
        return;
      }
      const live = new Set();
      const nodes = [...groups].map(([frameKey, { ordinal, notes: frameNotes }], index) => {
        const note = frameNotes[0];
        const targetNote = Number.isSafeInteger(ordinal) && note.frame.ordinal !== ordinal
          ? { ...note, frame: { ...note.frame, ordinal } } : note;
        live.add(frameKey);
        const imageKey = previewKey(row, note);
        let entry = recordCards.get(frameKey);
        if (!entry || entry.imageKey !== imageKey) {
          if (entry) unobserve(entry.preview);
          const preview = make('img', 'fm-record-preview');
          preview.alt = '';
          entry = { ...window.EVAGraphite.createRecordCard(make, preview), preview, imageKey };
          recordCards.set(frameKey, entry);
          const status = make('div', 'fm-preview-status'), message = make('span');
          const retry = make('button', 'fm-preview-retry', '重新加载缩略图');
          retry.type = 'button';
          status.append(message, retry);
          entry.picture.append(status);
          image(preview, row, note, false, () => paintOverlay(entry), index < 4, { status, message, retry });
        }
        entry.notes = frameNotes;
        entry.card.dataset.media = row.id;
        entry.card.dataset.record = note.id;
        const frameLabel = Number.isSafeInteger(ordinal) ? `第${ordinal + 1}帧` : note.frame.time.toFixed(3) + ' 秒';
        const objects = frameNotes.flatMap(value => value.objects || []);
        const drawingText = objects.find(object => object.kind === 'text')?.text.split('\n')[0].trim();
        entry.label.textContent = frameNotes.map(value => value.text.trim()).filter(Boolean).join('\n') || drawingText || frameLabel;
        const itemKey = JSON.stringify(frameNotes.map(value => [value.id, value.revision]));
        if (entry.itemKey !== itemKey) {
          entry.itemKey = itemKey;
          if (recordActions) entry.actions.replaceChildren(...frameNotes.flatMap(value => {
            const label = frameNotes.length > 1 ? '：' + (value.text.trim() || frameLabel) : '';
            const action = (kind, event) => recordActions(kind, row.id, value.id, entry.deleteMount, event?.currentTarget,
              !value.text && value.objects?.length ? { id: value.drawingId, ordinal, time: value.frame.time } : null);
            return [icon('note', '编辑这条标注' + label, () => action('edit')),
              icon('close', '删除这条标注' + label, event => action('delete', event))];
          }));
          entry.objects = objects;
          paintOverlay(entry);
        }
        entry.button.setAttribute('aria-label', entry.label.textContent);
        entry.button.setAttribute('aria-pressed', String(frameNotes.some(value => value.id === activeRecord)));
        entry.button.onclick = () => {
          markRecord(note.id);
          if (!isHome() && playingId === row.id) seek?.(row.id, targetNote);
        };
        entry.button.ondblclick = () => {
          markRecord(note.id);
          if (isHome() || playingId !== row.id) activate(row, targetNote);
        };
        entry.button.onkeydown = event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            markRecord(note.id);
            if (!isHome() && playingId === row.id) seek?.(row.id, targetNote);
            else activate(row, targetNote);
          }
        };
        return entry.card;
      });
      for (const [id, entry] of recordCards) {
        if (live.has(id)) continue;
        unobserve(entry.preview);
        recordCards.delete(id);
      }
      if (!nodes.length) nodes.push(make('p', 'fm-record-empty', '暂无标注'));
      recordList.replaceChildren(...nodes);
      recordList.scrollTop = scroll;
    }
    function paintOverlay(entry) {
      entry.overlay?.remove();
      const { naturalWidth: width, naturalHeight: height } = entry.preview;
      if (!entry.objects?.length || !width || !height || !window.EVAGraphite) return;
      entry.overlay = window.EVAGraphite.createRecordOverlay(document, entry.objects, width, height, 'local-still-' + (++overlaySequence) + '-');
      entry.picture.append(entry.overlay);
    }
    async function activate(row, note = null) {
      cancelClick();
      const intent = { id: row.id };
      openingRow = intent;
      selectRow(row, !!note || pane === 'records');
      if (note) markRecord(note.id);
      try {
        const result = await open(row.id, note?.frame.time ?? 0, note?.frame.ordinal);
        if (openingRow === intent && result?.status === 'ready') playingId = row.id;
        if (openingRow === intent && result?.status === 'missing') {
          await refresh();
          if (openingRow === intent) selectRow(state.media.find(item => item.id === row.id));
        }
        return result;
      } finally {
        if (openingRow === intent) openingRow = null;
      }
    }
    const previewKey = (row, note) => JSON.stringify([row.id, row.sha256, row.filePath, !!row.missing, note?.frame.ordinal ?? note?.frame.time ?? 0]);
    const awaiting = new WeakMap();
    const visibleImages = [new Map(), new Map()];
    let ongoingImages = 0;
    function loadVisibleImages() {
      // A fast scroll can expose hundreds of cards before an earlier still finishes.
      // Keep only intersecting work and give the open records panel priority.
      while (ongoingImages < 6) {
        const target = visibleImages[1].entries().next().value || (isHome() && visibleImages[0].entries().next().value);
        if (!target) return;
        const [node, task] = target;
        visibleImages[0].delete(node);
        visibleImages[1].delete(node);
        if (!node.isConnected || !awaiting.has(node)) continue;
        ongoingImages++;
        task().finally(() => { ongoingImages--; loadVisibleImages(); });
      }
    }
    const observers = [gallery, recordList].map((viewport, index) =>
      typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
        for (const entry of entries) {
          const task = awaiting.get(entry.target);
          if (entry.isIntersecting && task) visibleImages[index].set(entry.target, task);
          else visibleImages[index].delete(entry.target);
        }
        loadVisibleImages();
      }, { root: viewport, rootMargin: '100px 0px' }) : null);
    function unobserve(node) {
      if (!node) return;
      for (const observer of observers) observer?.unobserve(node);
      for (const images of visibleImages) images.delete(node);
      awaiting.delete(node);
    }
    function image(node, row, record, measure = false, loaded, eager = false, feedback) {
      if (!host.preview) return;
      const observer = observers[measure ? 0 : 1];
      let busy = false;
      function setState(state, reason = '') {
        node.dataset.previewState = state;
        const failed = state === 'failed', ready = state === 'ready';
        if (feedback) {
          feedback.status.hidden = ready;
          feedback.message.textContent = failed ? '缩略图暂不可用' : '正在加载缩略图…';
          feedback.status.title = failed ? reason : '';
          feedback.retry.hidden = !failed;
        } else {
          node.alt = ready ? '' : failed ? '缩略图加载失败 · 点击重试' : '缩略图加载中';
          node.tabIndex = failed ? 0 : -1;
        }
      }
      async function load(regenerate = false) {
        if (busy) return;
        busy = true;
        observer?.unobserve(node);
        awaiting.delete(node);
        setState('loading');
        let failure;
        try {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const value = await host.preview(row.id, record?.id || null, regenerate);
              if (!value) throw Error('没有返回图片。');
              if (window.Image) {
                const probe = new window.Image();
                probe.src = value;
                try { await probe.decode(); } catch (error) { regenerate = true; throw error; }
              }
              node.onload = () => {
                loaded?.();
              };
              node.src = value;
              setState('ready');
              return;
            } catch (error) {
              failure = error;
              if (attempt === 0 && node.isConnected) await new Promise(resolve => setTimeout(resolve, 250));
              else break;
            }
          }
          setState('failed', failure?.message);
        } finally { busy = false; }
      }
      function retry(event) {
        if (node.dataset.previewState !== 'failed' || event.type === 'keydown' && event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        load(true);
      }
      if (feedback) {
        setState('queued');
        feedback.retry.onclick = retry;
      } else {
        node.addEventListener('click', retry);
        node.addEventListener('keydown', retry);
      }
      if (!observer) { load(); return; }
      awaiting.set(node, load);
      observer.observe(node);
      if (eager) {
        visibleImages[measure ? 0 : 1].set(node, load);
        setTimeout(loadVisibleImages, 0);
      }
    }
    const cardAnimations = new Map();
    function captureCards() {
      const result = new Map();
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return result;
      for (const card of gallery.querySelectorAll?.('.fm-card,.fm-note') || []) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom >= 0 && rect.top <= window.innerHeight + 100) result.set(card, rect);
      }
      return result;
    }
    function animateCards(before) {
      for (const animation of cardAnimations.values()) animation.cancel();
      cardAnimations.clear();
      const changes = [];
      for (const [card, previous] of before) {
        if (!card.isConnected) continue;
        const actual = card.getBoundingClientRect();
        if (!actual.width || !actual.height) continue;
        const x = previous.left - actual.left, y = previous.top - actual.top;
        const sx = previous.width / actual.width, sy = previous.height / actual.height;
        if (Math.abs(x) + Math.abs(y) > .5 || Math.abs(sx - 1) + Math.abs(sy - 1) > .005) changes.push({ card, x, y, sx, sy });
      }
      for (const { card, x, y, sx, sy } of changes) {
        const animation = card.animate([{ transformOrigin: 'top left', transform: `translate(${x}px,${y}px) scale(${sx},${sy})` },
          { transformOrigin: 'top left', transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' });
        cardAnimations.set(card, animation);
        animation.finished.catch(() => {}).finally(() => { if (cardAnimations.get(card) === animation) cardAnimations.delete(card); });
      }
    }
    function visibleRows() {
      return state.media.filter(row => view === 'all' || (view === 'favorites' ? row.favorite : !row.favorite && row.categoryId === view));
    }
    let galleryKey = null;
    function renderGallery(rows) {
      if (dragging) return;
      const key = JSON.stringify([view, mode, sortKey, ascending, rows.map(row =>
        [row.id, row.name, row.sha256, row.filePath, row.missing, row.duration, row.bytes, row.lastViewedAt, liveCount(row),row.proxy?.phase,row.proxy?.enabled,row.proxy?.token])]);
      if (key === galleryKey) return;
      galleryKey = key;
      const scroll = gallery.scrollTop;
      const fragment = make('div', 'fm-gallery-content');
      populateGallery(fragment, rows);
      gallery.replaceChildren(fragment);
      gallery.scrollTop = scroll;
      pruneCards(cards);
    }
    function pruneCards(entries) {
      if (entries.size <= 160) return;
      for (const [key, card] of entries) {
        if (card.isConnected) continue;
        unobserve(card.querySelector('img'));
        entries.delete(key);
        if (entries.size <= 160) break;
      }
    }
    function render() {
      if (!state) return;
      wheel?.update();
      if (!sidebar.children.length) sidebar.append(nav('all-videos', '全部视频', 'all'),
        nav('favorite', '收藏', 'favorites'), nav('delete-video', '删除视频记录', 'delete'));
      ['all', 'favorites'].forEach((target, index) => {
        const button = sidebar.children[index];
        button.dataset.active = String(view === target);
        button.setAttribute('aria-pressed', button.dataset.active);
      });
      scopeButton.textContent = view === 'all' ? '全部视频' : '收藏';
      viewButton.title = mode === 'list' ? '封面浏览' : '列表浏览';
      viewButton.setAttribute('aria-label', viewButton.title);
      if (pane === 'records') showRecords(state.media.find(row => row.id === selected));
      else if (pane === 'exchange') exchange.setCurrent(currentVideo());
      if (isHome()) renderGallery(visibleRows());
    }
    const columns = [['name','名称'], ['count','标注数量'], ['duration','时长'], ['lastViewedAt','上次浏览时间'], ['bytes','大小']];
    const liveCount = row => row.records.filter(note => !note.deleted).length;
    const valueOf = (row, key) => key === 'count' ? liveCount(row) : row[key];
    function compareRows(a, b) {
      const x = valueOf(a, sortKey), y = valueOf(b, sortKey);
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (ascending ? 1 : -1) * (sortKey === 'name' ? collator.compare(x, y) : x - y);
    }
    function cells(row) {
      const seconds = Math.floor(row.duration || 0);
      const duration = (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') +
        String(Math.floor(seconds / 60) % 60).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
      const unit = row.bytes >= 2 ** 30 ? 3 : row.bytes >= 2 ** 20 ? 2 : row.bytes >= 1024 ? 1 : 0;
      return [row.name, liveCount(row), row.duration == null ? '—' : duration,
        row.lastViewedAt == null ? '—' : new Date(row.lastViewedAt).toLocaleString('zh-CN', {hour12:false}),
        row.bytes == null ? '—' : (row.bytes / 1024 ** unit).toFixed(unit ? 1 : 0) + ' ' + ['B','KiB','MiB','GiB'][unit]];
    }
    function coverGrid(gallery, rows) {
      if (!rows.length) return;
      const list = mode === 'list';
      const grid = make('div', list ? 'fm-video-list' : 'fm-covers'); gallery.append(grid);
      if (list) {
        const head = make('div', 'fm-list-head');
        head.append(make('span', '', '封面'));
        for (const [key, label] of columns) {
          const button = make('button', '', label);
          const nextAscending = key === sortKey ? !ascending : key === 'name';
          button.dataset.tooltip = '按' + label + (nextAscending ? '升序排列' : '降序排列');
          button.dataset.direction = key === sortKey ? (ascending ? 'ascending' : 'descending') : '';
          button.setAttribute('aria-label', label + (key === sortKey ? (ascending ? '，当前升序' : '，当前降序') : '，排序'));
          button.onclick = () => {
            ascending = key === sortKey ? !ascending : key === 'name';
            sortKey = key;
            render();
            gallery.parentElement?.querySelectorAll('.fm-list-head button')[columns.findIndex(item => item[0] === key)]?.focus();
          };
          head.append(button);
        }
        grid.append(head);
        rows = rows.slice().sort(compareRows);
      }
      for (const [index, row] of rows.entries()) {
        const key = previewKey(row,null);
        let card = cards.get(row.id);
        if (!card || card.dataset.previewKey !== key) {
          if (card) unobserve(card.querySelector('img'));
          card = make('button','fm-card');
          const preview = row.missing
            ? make('div','fm-cover-image fm-source-unavailable','找不到原视频')
            : make('img','fm-cover-image');
          if (!row.missing) preview.alt = '';
          card.dataset.media = row.id;
          card.dataset.previewKey = key;
          card.append(preview);
          draggable(card,row.id);
          cards.set(row.id,card);
          if (!row.missing) image(preview,row,null,true,null,index < 6);
        }
        card.className = list ? 'fm-card fm-list-row' : 'fm-card';
        const labels = list ? cells(row) : [row.name];
        card.replaceChildren(card.children[0], ...labels.map(value => make('span', '', String(value))));
        if(row.proxy?.phase==='ready'){
          const badge=make('i','fm-proxy-badge');
          badge.dataset.enabled=String(!!row.proxy.enabled);
          badge.innerHTML=window.EVAIcons.svg(row.proxy.enabled?'proxy':'proxyOff');
          badge.setAttribute('aria-hidden','true');card.append(badge);
        }
        card.setAttribute('aria-label',row.name+(row.proxy?.phase==='ready'?(row.proxy.enabled?'，已有代理，已开启':'，已有代理，已关闭'):''));
        card.setAttribute('aria-pressed',String(selected === row.id));
        card.onclick = event => {
          if (event.detail > 1) return;
          cancelClick();
          if (event.detail && Number.isFinite(event.clientX) && Number.isFinite(event.timeStamp)) clickIntent = { row, x:event.clientX, y:event.clientY, at:event.timeStamp };
          if (!pane && event.detail) {
            selectRow(row, false);
            selectTimer = setTimeout(() => {
              const current = state?.media.find(item => item.id === row.id);
              if (isHome() && !pane && selected === row.id && current) selectRow(current);
            }, doubleClickMs());
          } else selectRow(row);
        };
        card.ondblclick = event => doubleOpen(row,event);
        card.onkeydown = event => {
          if(host.proxyAction&&event.altKey&&['ArrowUp','ArrowRight'].includes(event.key)){
            event.preventDefault();if(event.repeat)return;
            if(event.key==='ArrowUp')confirmProxy(row,card);else togglePreview(row);return;
          }
          if (event.key === 'Enter') { event.preventDefault(); activate(row); } };
        grid.append(card);
      }
    }
    function populateGallery(target, rows) {
      delete root.dataset.fileOver;
      if (rows.length) return coverGrid(target, rows);
      if (view !== 'all' || state.media.length) {
        target.append(make('div','fm-empty','暂无视频'));
        return;
      }
      const welcome = make('div','fm-first-video');
      const mark = make('div','fm-first-mark');
      mark.setAttribute('aria-hidden','true');
      mark.innerHTML = '<svg viewBox="0 0 180 73" fill="currentColor">' +
        '<path opacity=".08" d="M13 15H31V45H13Z M149 15H167V45H149Z"/>' +
        '<path opacity=".18" d="M34 15H59V45H34Z M121 15H146V45H121Z"/>' +
        '<path opacity=".32" d="M62 15h56v30H62Z"/><path d="M85 21v18l14-9Z"/>' +
        '<path fill="none" stroke="currentColor" opacity=".47" d="M12 53.5h156M18 53v5m12-5v3m12-3v3m12-3v5m12-5v3m12-3v3m24-3v3m12-3v3m12-3v5m12-5v3m12-3v3m12-3v5"/>' +
        '<path d="M86 50h8l-3.5 5v9h-1v-9Z"/></svg>';
      const prompt = make('div','fm-first-prompt');
      const action = make('button','fm-first-open','点击打开');
      action.type = 'button';
      action.setAttribute('aria-label','点击打开视频');
      action.onclick = choose;
      prompt.append(make('span','','将视频拖到这里，或'),action);
      welcome.append(mark,prompt,make('div','fm-first-drop','松开以打开视频'));
      target.append(welcome);
    }
    // Only reflect external drag state here. Preload owns file validation and opening.
    const clearDrop = () => { delete root.dataset.fileOver; };
    window.addEventListener?.('dragover', event => {
      const types = event.dataTransfer?.types;
      if (isHome() && view === 'all' && state?.media.length === 0 && types?.includes('Files') &&
          !types.includes('application/x-framilo-media')) root.dataset.fileOver = 'true';
    });
    window.addEventListener?.('dragleave', event => { if (!event.relatedTarget) clearDrop(); });
    for (const type of ['drop','dragend','blur']) window.addEventListener?.(type,clearDrop);
    let refreshVersion = 0;
    async function refresh(checkAvailability = false) {
      const version = ++refreshVersion;
      let next;
      try { next = await (checkAvailability || !host.library ? host.refreshLibrary() : host.library()); }
      catch (error) {
        if (version !== refreshVersion) return;
        if (!state?.media.length) { gallery.replaceChildren(); galleryKey = null; state = null; }
        throw error;
      }
      if (version !== refreshVersion) return;
      state = next;
      render();
    }

    let wheelTile, wheelInGallery;
    const targetForWheel = () => {
      const row = wheelTile?.isConnected && state?.media.find(media => media.id === wheelTile.dataset.media);
      return row ? { row, note: row.records.find(note => note.id === wheelTile.dataset.record) } : null;
    };
    const proxyCommands={none:['generate','生成代理'],waiting:['cancel','取消排队'],running:['stop','停止生成'],ready:['delete','删除代理']};
    async function runProxy(row,command){
      try{await host.proxyAction(row.id,command,row.proxy.token);report(null);}
      catch(error){report(error);}
      await refresh();
    }
    function togglePreview(row){
      if(row.proxy?.phase==='ready'&&!row.missing)runProxy(row,'toggle').catch(report);
    }
    function confirmProxy(row,card){
      if(!row.proxy || row.missing&&row.proxy.phase==='none'||!card?.isConnected)return;
      const [command,label]=proxyCommands[row.proxy.phase];
      const dialog=make('dialog','fm-proxy-ask'),box=(card.querySelector('.fm-cover-image')||card).getBoundingClientRect();
      const width=Math.max(158,box.width),height=Math.max(84,box.height);
      Object.assign(dialog.style,{left:Math.max(0,Math.min(window.innerWidth-width,box.left))+'px',top:Math.max(0,Math.min(window.innerHeight-height,box.top))+'px',width:width+'px',height:height+'px'});
      const prompt=label+'？';dialog.setAttribute('aria-label',row.name+' · '+prompt);
      const actions=make('div',''),no=make('button','','取消'),yes=make('button','','确认');
      actions.append(no,yes);dialog.append(make('strong','',prompt),actions);
      no.onclick=()=>dialog.close();yes.onclick=()=>{yes.disabled=true;dialog.close();runProxy(row,command).catch(report);};
      const close=()=>dialog.close();window.addEventListener('resize',close);
      dialog.onclose=()=>{window.removeEventListener('resize',close);dialog.remove();};
      document.body.append(dialog);dialog.showModal();no.focus();
    }
    const wheel = window.EVAContextWheel?.createContextWheel({
      document, window, screen: root, allowButtons: true, menuId: 'managementWheel',
      getContext: event => {
        if (event) {
          wheelTile = event.target.closest('.fm-card,.fm-note');
          wheelInGallery = gallery.contains(event.target);
        }
        const row = targetForWheel()?.row;
        const recordsHere = pane === 'records' && row?.id === recordSource;
        return { enabled: isHome() && (!!row || wheelInGallery && !wheelTile), epoch: view + ':' + mode, mode: 'library',
          items: [...(host.proxyAction&&!wheelTile?.dataset.record?[
            {id:'proxy',label:proxyCommands[row?.proxy?.phase||'none'][1],disabled:!row||row.missing&&row.proxy?.phase==='none'},
            {id:'proxyToggle',label:row?.proxy?.enabled?'关闭代理':'开启代理',selected:!!row?.proxy?.enabled,disabled:!row||row.missing||row.proxy?.phase!=='ready'}
          ]:[{ id: 'open', label: '打开', disabled: !row }, { id: 'favorite', label: row?.favorite ? '取消收藏' : '收藏', selected: !!row?.favorite, disabled: !row }]),
            { id: 'records', label: recordsHere ? '关闭记录' : '查看记录', selected: recordsHere, disabled: !row },
            { id: 'browse', label: mode === 'list' ? '封面浏览' : '列表浏览' }] };
      },
      command(id) {
        const target = targetForWheel();
        if (id === 'browse') { browse(); return; }
        if (!target) return;
        if(id==='proxy')confirmProxy(target.row,wheelTile);
        if(id==='proxyToggle')togglePreview(target.row);
        if (id === 'open') activate(target.row, target.note);
        if (id === 'records') {
          if (pane === 'records' && recordSource === target.row.id) showPane(null);
          else if (showPane('records')) { selectRow(target.row); if (target.note) markRecord(target.note.id); }
        }
        if (id === 'favorite') Promise.resolve(host.organize(target.row.id, { favorite: !target.row.favorite })).then(() => refresh()).catch(report);
      }
    });
    return {
      root, refresh, toggleRecords, revealDrop, toggleCategories, bindCategoryGesture,
      prepareSettings() {
        return true;
      },
      showExchange() {
        if (!exchange) return;
        closeSettings();
        showCategories(false);
        if (showPane('exchange')) exchangeBody.querySelector?.('button')?.focus();
      },
      showImported() { view = 'all'; mode = 'covers'; selected = null; return refresh(); },
      async show() {
        root.hidden = false;
        delete root.dataset.player;
        if (!state) {
          await refresh(true);
        }
        else {
          const current = state.media.find(row => row.id === playingId);
          if (current?.transient) view = 'all';
          render();
        }
        loadVisibleImages();
      },
      hide() {
        cancelClick();
        showCategories(false);
        wheel?.reset();
        if (persistent) root.dataset.player = 'true';
        else root.hidden = true;
        if (!openingRow && pane === 'records' && playingId && selected !== playingId)
          selectRow(state?.media.find(row => row.id === playingId));
      },
      syncPlayer(id) {
        if (!id || openingRow && openingRow.id !== id) return;
        playingId = id;
        if (pane === 'exchange') exchange.setCurrent(currentVideo());
        else if (pane === 'records' && !isHome() && selected !== id) selectRow(state?.media.find(row => row.id === id));
      }
    };
  }
  window.FramiloManagement = { create, createNotice };
})();
