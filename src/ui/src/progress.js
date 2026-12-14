const $ = (selector) => document.querySelector(selector);
const NAMES = { preparing: 'progress.preparing', resizing: 'progress.resizing', installing: 'progress.writing', finalising: 'progress.finalising' };

export function mountProgress({ t, tm, n }) {
  let state = null;
  let lastLabel = '';

  function stages(total) {
    return total === 4
      ? ['preparing', 'resizing', 'installing', 'finalising']
      : ['preparing', 'installing', 'finalising'];
  }

  function render(next = state) {
    state = next;
    if (!state) return;
    const total = state.total || 3;
    const names = stages(total);
    const current = state.stage ? names.indexOf(state.stage) : 0;
    const list = $('#progress-stages');
    list.replaceChildren();
    names.forEach((name, index) => {
      const item = document.createElement('li');
      const status = index < current ? 'done' : index === current ? 'current' : 'waiting';
      item.dataset.state = status;
      if (status === 'current') item.setAttribute('aria-current', 'step');
      item.append(t(NAMES[name]));
      const note = document.createElement('span');
      note.className = 'stage-state';
      note.textContent = t(`progress.stage.${status}`);
      item.append(note);
      list.append(item);
    });

    const text = state.operation ? tm(state.operation) : t(NAMES[state.stage] || NAMES.preparing);
    if (text !== lastLabel) {
      $('#progress-label').textContent = text;
      lastLabel = text;
    }
    const percent = state.operation?.percent;
    const bar = $('#progress-bar');
    const track = $('#progress-track');
    if (typeof percent === 'number') {
      track.classList.remove('is-indeterminate');
      bar.value = percent;
      $('#progress-value').textContent = n(percent / 100, { style: 'percent', maximumFractionDigits: 0 });
    } else {
      bar.removeAttribute('value');
      track.classList.add('is-indeterminate');
      $('#progress-value').textContent = '';
    }
    $('#progress-step').textContent = t('progress.step', { step: n(state.step || 1), total: n(total) });
    $('#resize-warning').hidden = state.stage !== 'resizing';
  }

  function error(message) {
    const node = $('#progress-error');
    node.textContent = message || '';
    node.hidden = !message;
  }

  return {
    render,
    error,
    reset() {
      lastLabel = '';
      error('');
    },
  };
}
