(function (root) {
  'use strict';
  function createFlow({ host, onChange = () => {}, onImported = () => {} }) {
    let state = { phase: 'home' }, version = 0;
    const set = value => { state = value; onChange({ ...state }); };
    const busy = () => ['checking', 'importing', 'exporting'].includes(state.phase);
    return {
      state: () => ({ ...state }),
      cancel() { if (['importing', 'exporting'].includes(state.phase)) return false; version++; host.cancelImport(); set({ phase: 'home' }); return true; },
      async choose() {
        if (busy()) return; const attempt = ++version; set({ phase: 'checking' });
        try {
          const result = await host.chooseImport();
          if (attempt !== version) { host.cancelImport(); return; }
          set(result ? { phase: 'confirm', result } : { phase: 'home' });
        } catch (e) { if (attempt === version) set({ phase: 'error', message: e.message }); }
      },
      async confirm() {
        if (state.phase !== 'confirm') return; const token = state.result.token; set({ phase: 'importing' });
        try { const result = await host.confirmImport(token); set({ phase: 'imported', result }); await onImported(); }
        catch (e) { set({ phase: 'error', message: e.message }); }
      },
      async export(id) {
        if (busy()) return; set({ phase: 'exporting' });
        try { const result = await host.exportAnnotations(id); set(result.status === 'cancelled' ? { phase: 'home' } : { phase: 'exported', result }); }
        catch (e) { set({ phase: 'error', message: e.message }); }
      }
    };
  }
  function create({ host, mount, onImported }) {
    let current;
    const element = (tag, text, cls) => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
    const flow = createFlow({ host, onImported, onChange: render });
    function render(state) {
      const { phase, result: r } = state;
      const actions = element('div', '', 'fm-exchange-actions');
      const button = (label, action) => { const b = element('button', label); b.type = 'button'; b.onclick = action; actions.append(b); return b; };
      if (phase === 'home') {
        button('导入标注包', () => flow.choose());
        const all = button('导出全部标注', () => flow.export());
        const single = button('导出当前视频标注', () => flow.export(current.id));
        single.disabled = !current?.canExport;
        const detail = element('p', current?.name || '先选择要导出的视频', 'fm-exchange-video');
        if (current && !current.canExport) detail.textContent += ' · 暂无标注';
        detail.title = current?.name || '';
        const privacy = element('p', '标注包包含原片路径，可能显示用户名和文件夹名。分享前请检查。', 'fm-exchange-help');
        privacy.id = 'fm-export-privacy';
        for (const b of [all, single]) b.setAttribute('aria-describedby', privacy.id);
        const failure = element('p','','fm-exchange-video');
        failure.setAttribute('role','alert');
        failure.hidden = true;
        const folder = button('打开标注文件夹', async () => {
          folder.disabled = true;
          failure.hidden = true;
          try { await host.openAnnotationFolder(); }
          catch (error) {
            failure.hidden = false;
            failure.textContent = '无法打开标注文件夹，请检查磁盘和权限后重试。' + error.message;
          } finally { folder.disabled = false; }
        });
        mount.replaceChildren(privacy, actions, detail, failure);
        return;
      }
      const labels = {
        checking: ['检查标注包', '正在核对文件内容…', '读取期间不修改当前标注。'],
        confirm: ['确认导入', r && `${r.media} 个视频 · 新增 ${r.added} 条 · 恢复 ${r.restored ?? 0} 条 · 跳过 ${r.skipped} 条 · 冲突 ${r.conflicts} 条`, '确认后检查原片路径，恢复已删除标注，冲突标注保留为单独记录。'],
        importing: ['导入标注包', '正在核对原片并保存标注…', ''],
        imported: ['导入完成', r && `已关联 ${r.linked ?? 0} 个 · 待定位 ${r.missing ?? 0} 个`, r && `新增 ${r.added} 条 · 恢复 ${r.restored ?? 0} 条 · 跳过 ${r.skipped} 条 · 保留冲突 ${r.conflicts} 条`],
        exporting: ['导出标注包', '正在保存并核对…', '请稍候。'],
        exported: ['导出完成', r && `${r.media} 个视频的标注已保存并核对。`, r?.name],
        error: ['操作未完成', state.message, '请保留现有文件，核对后重试。'] };
      const [title, message, help] = labels[phase];
      const status = element('div', '', 'fm-exchange-status');
      status.setAttribute('role', 'status');
      status.append(element('h3', title), element('p', message, 'fm-exchange-message'));
      if (help) status.append(element('p', help, 'fm-exchange-help'));
      mount.replaceChildren(status, actions);
      if (phase === 'confirm') { button('取消', flow.cancel); button('确认导入', () => flow.confirm()).className = 'fm-exchange-primary'; }
      else if (phase === 'checking') button('取消', flow.cancel);
      else if (!['importing', 'exporting'].includes(phase)) button(phase === 'error' ? '返回' : '完成', flow.cancel);
    }
    render(flow.state());
    return {
      close: flow.cancel,
      setCurrent(row) {
        const next = row && { id: row.id, name: row.name, canExport: row.records.some(note => !note.deleted) };
        if (current?.id === next?.id && current?.name === next?.name && current?.canExport === next?.canExport) return;
        current = next;
        if (flow.state().phase === 'home') render(flow.state());
      }
    };
  }
  if (typeof module !== 'undefined') module.exports = { createFlow };
  if (root) root.FramiloExchange = { create, createFlow };
})(typeof window === 'undefined' ? null : window);
