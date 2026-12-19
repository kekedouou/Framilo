(function (root) {
  'use strict';
  function create() {
    const make = (tag, text) => {
      const node = document.createElement(tag);
      node.textContent = text;
      return node;
    };
    const dialog = document.createElement('dialog');
    dialog.className = 'fm-duplicate';
    dialog.setAttribute('aria-label', '已有同名视频');
    const paths = document.createElement('dl');
    const actions = document.createElement('footer');
    const dismiss = make('button', '取消'), accept = make('button', '作为另一视频打开');
    dismiss.type = accept.type = 'button';
    dismiss.autofocus = true;
    actions.append(dismiss, accept);
    dialog.append(make('h2', '已有同名视频'), paths, actions);
    document.body.append(dialog);
    let answer;
    function finish(result) {
      if (!answer) return;
      const reply = answer;
      answer = null;
      dialog.close();
      reply(result);
    }
    dismiss.onclick = () => finish(false);
    accept.onclick = () => finish(true);
    dialog.onkeydown = dialog.onkeyup = event => event.stopPropagation();
    dialog.oncancel = event => { event.preventDefault(); finish(false); };
    dialog.onclick = event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) finish(false);
    };
    function show({ existing, incoming }) {
      finish(false);
      paths.replaceChildren(make('dt', '已有视频'), ...existing.map(file => make('dd', file)),
        make('dt', '本次拖入'), make('dd', incoming));
      return new Promise(resolve => {
        answer = resolve;
        dialog.showModal();
        dismiss.focus();
      });
    }
    return { show, cancel: () => finish(false) };
  }
  root.FramiloSameName = { create };
})(window);
