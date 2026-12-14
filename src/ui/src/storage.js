const $ = (selector) => document.querySelector(selector);
const NAME_PATTERN = /[\u0000-\u001f\u007f/:]/;

export function mountStorage({ t, tm, n, rpc, defaultName, onChange }) {
  const size = $('#size');
  const slider = $('#size-slider');
  const name = $('#name');
  let edition = null;
  let disk = null;
  let target = null;
  let selectedTargetId = null;
  let plan = null;
  let planKey = '';
  let planSeq = 0;
  let pending = false;
  let sizeValid = false;
  let timer = null;
  const remembered = new Map();

  name.value = defaultName;

  function syncSlider(value = size.valueAsNumber) {
    const min = Number(slider.min) || 0;
    const max = Number(slider.max) || 0;
    const clamped = Number.isFinite(value) ? Math.min(Math.max(value, min), max) : min;
    slider.value = clamped;
    slider.setAttribute('aria-valuetext', t('size.gb', { size: n(clamped) }));
    const ratio = max > min ? (clamped - min) / (max - min) : 1;
    slider.style.setProperty('--slider-progress', `${ratio * 100}%`);
  }

  const gb = (mb) => n(mb / 1000, { maximumFractionDigits: mb >= 10000 ? 0 : 1 });
  const key = () => `${target?.id}:${size.value}`;
  const byId = (id) => disk?.partitions.find((part) => part.id === id);
  const label = (part) =>
    part.kind === 'free'
      ? t('storage.free')
      : part.kind === 'apfs'
        ? part.label || t('storage.volume')
        : part.label || t('storage.reserved');
  const usable = (part) =>
    ['free', 'apfs'].includes(part.kind) && part.maxMB > 0 && part.maxMB >= edition.minMB;
  const visibleWarnings = () =>
    plan?.warnings.filter((message) => message.key !== 'plan.resizing_current_system') ?? [];
  const lacksEditionSpace = (part) =>
    part.reason?.key === 'disk.not_enough_to_reclaim' ||
    (part.maxMB > 0 && part.maxMB < edition.minMB);

  function nameError() {
    const value = name.value;
    return (
      !value ||
      value !== value.trim() ||
      new TextEncoder().encode(value).length > 127 ||
      NAME_PATTERN.test(value)
    );
  }

  function valid() {
    return Boolean(
      target && !pending && sizeValid && plan?.valid && planKey === key() && !nameError(),
    );
  }

  function changed() {
    onChange(valid());
  }

  function setStatus(text, retry = false) {
    const status = $('#storage-status');
    status.textContent = text || '';
    status.hidden = !text;
    $('#storage-retry').hidden = !retry;
  }

  function reason(part) {
    return part.reason
      ? tm(part.reason)
      : part.maxMB > 0
        ? t('storage.tooSmall', { min: gb(edition.minMB) })
        : t('storage.unavailable');
  }

  function renderMap() {
    const map = $('#disk-map');
    map.replaceChildren();
    disk.partitions.forEach((part, index) => {
      const region = $('#partition').content.cloneNode(true);
      const button = region.querySelector('button');
      const tooltip = region.querySelector('.tooltip');
      const text = label(part);
      button.style.flexGrow = Math.max(part.sizeMB, 1);
      button.classList.toggle('free', part.kind === 'free');
      button.querySelector('.region-name').textContent = text;
      button.querySelector('.region-size').textContent = t('size.gb', { size: gb(part.sizeMB) });
      button.setAttribute('aria-label', t('storage.region', { volume: text, size: gb(part.sizeMB) }));
      if (usable(part)) {
        button.setAttribute('aria-pressed', String(part.id === target?.id));
        button.dataset.id = part.id;
        tooltip.remove();
        button.addEventListener('click', () => select(part.id));
      } else {
        const id = `tip-${index}`;
        tooltip.id = id;
        const heading = document.createElement('strong');
        heading.textContent = `${text} (${t('size.gb', { size: gb(part.sizeMB) })})`;
        tooltip.replaceChildren(
          heading,
          document.createElement('br'),
          document.createTextNode(reason(part)),
        );
        if (part.hasLargeOverhead && lacksEditionSpace(part)) {
          tooltip.append(
            document.createElement('br'),
            document.createTextNode(t('plan.large_overhead')),
          );
        }
        button.classList.add('unavailable');
        button.setAttribute('aria-disabled', 'true');
        button.setAttribute('aria-describedby', id);
        button.addEventListener('mouseenter', () => button.classList.remove('dismissed'));
        button.addEventListener('mouseleave', () => button.classList.remove('show-tooltip'));
        button.addEventListener('pointerenter', () => button.classList.add('show-tooltip'));
        button.addEventListener('focus', () => button.classList.add('show-tooltip'));
        button.addEventListener('blur', () => button.classList.remove('show-tooltip'));
        button.addEventListener('keydown', (event) => {
          if (event.key === 'Escape') {
            button.classList.add('dismissed');
          }
        });
      }
      map.append(button);
    });
  }

  function renderDestinations() {
    const list = $('#destinations');
    const destinations = disk.partitions.filter(usable);
    list.replaceChildren();
    for (const part of destinations) {
      const option = $('#option').content.cloneNode(true);
      const radio = option.querySelector('input');
      const optionName = option.querySelector('.option-name');
      radio.name = 'destination';
      radio.value = part.id;
      radio.checked = part.id === target?.id;
      optionName.textContent =
        part.kind === 'free' ? t('storage.useFree') : t('storage.resize', { volume: label(part) });
      const note = option.querySelector('.option-note');
      note.textContent =
        part.kind === 'free'
          ? t('storage.available', { size: gb(part.maxMB) })
          : t('storage.reclaim', { size: gb(part.maxMB) });
      if (part.isCurrentSystem && destinations.length > 1) {
        const chip = document.createElement('span');
        chip.className = 'current-system-chip';
        chip.textContent = t('storage.current');
        optionName.append(chip);
      }
      list.append(option);
    }
  }

  function renderPlan() {
    const effect = $('#storage-effect');
    const list = $('#plan-messages');
    list.replaceChildren();
    effect.textContent = '';
    const split = $('#split-preview');
    split.hidden = !plan;
    if (plan) {
      const norm = plan.normalised;
      if (target.kind === 'free' && norm.freeAfterMB !== null) {
        effect.textContent = t('storage.freeEffect', { after: gb(norm.freeAfterMB) });
      }
      const add = (message, kind) => {
        const item = document.createElement('li');
        item.className = `notice-${kind}`;
        item.textContent = tm(message);
        list.append(item);
      };
      plan.problems.forEach((message) => add(message, 'error'));
      visibleWarnings().forEach((message) => add(message, 'warning'));
      size.setAttribute(
        'aria-invalid',
        String(!sizeValid || plan.problems.some((p) => p.key.startsWith('plan.size'))),
      );
    }
    list.hidden = !list.childElementCount;
    $('#operation-title').textContent =
      target?.kind === 'free' ? t('storage.useFree') : t('storage.resize', { volume: label(target) });
    $('#drive-name').textContent = t('storage.drive', {
      disk: t('storage.internal'),
      size: gb(disk.sizeMB),
    });
  }

  function renderSizeLimits() {
    const limits = plan?.limits;
    if (!limits) return;
    const min = Math.ceil(limits.minMB / 1000);
    const max = Math.floor(limits.maxMB / 1000);
    $('#size-limits').textContent = t('storage.limits', { min: n(min), max: n(max) });
  }

  function checkSize() {
    const limits = plan?.limits;
    const value = size.valueAsNumber;
    const min = limits ? Math.ceil(limits.minMB / 1000) : 1;
    const max = limits ? Math.floor(limits.maxMB / 1000) : 0;
    sizeValid = Number.isInteger(value) && value >= min && value <= max;
    const error = $('#size-error');
    error.hidden = sizeValid || !size.value;
    error.textContent = sizeValid ? '' : t('storage.sizeError', { min: n(min), max: n(max), step: n(1) });
    size.setAttribute('aria-invalid', String(!sizeValid && Boolean(size.value)));
    return sizeValid;
  }

  async function refresh(useInput) {
    const seq = ++planSeq;
    pending = true;
    changed();
    const params = { edition: edition.id, target: target.id };
    if (useInput && Number.isFinite(size.valueAsNumber)) {
      params.sizeMB = Math.round(size.valueAsNumber * 1000);
    }
    let result;
    try {
      result = await rpc.call('plan_install', params);
    } catch (error) {
      if (seq !== planSeq) return;
      pending = false;
      plan = null;
      $('#plan-messages').replaceChildren();
      const item = document.createElement('li');
      item.className = 'notice-error';
      item.textContent = error.data ? tm(error.data) : t('storage.loadError');
      $('#plan-messages').append(item);
      $('#plan-messages').hidden = false;
      changed();
      return;
    }
    if (seq !== planSeq) return;
    plan = result;
    pending = false;
    const limits = plan.limits;
    const min = Math.ceil(limits.minMB / 1000);
    const max = Math.floor(limits.maxMB / 1000);
    size.min = min;
    size.max = max;
    size.step = 1;
    slider.min = min;
    slider.max = max;
    slider.step = 1;
    slider.disabled = min >= max;
    if (!useInput) {
      const preferred = remembered.get(target.id) ?? Math.floor(limits.defaultMB / 1000);
      size.value = Math.min(Math.max(preferred, min), Math.max(max, min));
      syncSlider();
      if (min <= max) {
        // Re-plan once so the effect text and validity describe the value shown.
        return refresh(true);
      }
    }
    syncSlider();
    planKey = key();
    renderSizeLimits();
    checkSize();
    renderPlan();
    changed();
  }

  function select(id) {
    const part = byId(id);
    if (!part || !usable(part)) return;
    target = part;
    selectedTargetId = id;
    plan = null;
    renderMap();
    renderDestinations();
    renderPlan();
    refresh(false);
  }

  async function load(selected) {
    edition = selected;
    target = null;
    plan = null;
    planKey = '';
    $('#storage-data').hidden = true;
    setStatus(t('storage.loading'));
    try {
      disk = await rpc.call('get_disk');
    } catch (error) {
      setStatus(error.data ? tm(error.data) : t('storage.loadError'), true);
      changed();
      return;
    }
    setStatus('');
    $('#storage-data').hidden = false;
    const candidates = disk.partitions.filter(usable);
    $('#no-locations').hidden = Boolean(candidates.length);
    $('.storage-chooser').hidden = !candidates.length;
    renderMap();
    renderDestinations();
    $('#drive-name').textContent = t('storage.drive', {
      disk: t('storage.internal'),
      size: gb(disk.sizeMB),
    });
    if (candidates.length) {
      const preferred =
        candidates.find((part) => part.id === selectedTargetId) ||
        candidates.find((part) => part.kind === 'free') ||
        candidates[0];
      select(preferred.id);
    }
    changed();
  }

  function onSizeInput() {
    clearTimeout(timer);
    planKey = '';
    if (checkSize()) {
      syncSlider(size.valueAsNumber);
      remembered.set(target.id, size.valueAsNumber);
      timer = setTimeout(() => refresh(true), 250);
    }
    changed();
  }

  size.addEventListener('input', onSizeInput);

  slider.addEventListener('input', () => {
    size.value = slider.value;
    onSizeInput();
  });

  name.addEventListener('input', () => {
    const error = nameError();
    $('#name-error').hidden = !error;
    name.setAttribute('aria-invalid', String(error));
    changed();
  });

  $('#destinations').addEventListener('change', (event) => select(event.target.value));
  $('#storage-retry').addEventListener('click', () => load(edition));

  return {
    load,
    valid,
    translate() {
      if (!disk) return;
      renderMap();
      renderDestinations();
      renderSizeLimits();
      renderPlan();
      checkSize();
      syncSlider();
    },
    selection() {
      return {
        target: target?.id,
        sizeMB: Math.round(size.valueAsNumber * 1000),
        volumeName: name.value,
      };
    },
    summary() {
      const norm = plan.normalised;
      return {
        name: name.value,
        location:
          target.kind === 'free'
            ? t('storage.free')
            : t('review.resize', {
                volume: label(target),
                before: gb(target.sizeMB),
                after: gb(norm.macosAfterMB),
              }),
        size: t('size.gb', { size: n(size.valueAsNumber) }),
      };
    },
    warnings() {
      return visibleWarnings();
    },
  };
}
