import { loadTheme, loadLocales } from './config.js';
import { createI18n } from './i18n.js';
import { createSession } from './session.js';
import { createLogs } from './logs.js';
import { mountStorage } from './storage.js';
import { mountProgress } from './progress.js';
import { mountAuth } from './auth.js';
import { mountComplete } from './complete.js';
import { mountAccessibility } from './accessibility.js';
import { renderCredits } from './credits.js';
import { renderAbout } from './about.js';

const $ = (selector) => document.querySelector(selector);
const all = (selector) => document.querySelectorAll(selector);
const WIZARD = ['welcome', 'edition', 'storage', 'review'];
const SCREENS = [...WIZARD, 'progress', 'auth', 'complete', 'failed', 'blocked', 'notice'];
const SIZE_VARS = {
  'plan.size_too_small': { 0: 'ceil' },
  'plan.size_too_large': { 0: 'floor' },
  'plan.not_enough_space': { 0: 'ceil', 1: 'floor' },
  'plan.size_fixed': { 0: 'ceil' },
  'op.add_partition': { 1: 'round' },
};

try {
  const params = new URLSearchParams(location.search);
  const [config, localeConfig] = await Promise.all([
    loadTheme(params.get('theme')),
    loadLocales(),
  ]);
  let i18n = await createI18n(localeConfig, params.get('lang') || navigator.languages);
  const session = createSession(
    `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`,
  );
  const rpc = session.rpc;
  const server = { state: null, system: null, editions: [] };
  const view = { current: null, fatal: 'connecting', edition: null };

  const t = (key, values = {}) =>
    i18n.t(key, {
      brand: config.brand.name,
      aboutBrand: config.about?.body ? config.brand.name : 'Asahi Linux',
      distribution: config.brand.distribution,
      version: session.version,
      step: 1,
      total: 3,
      ...values,
    });
  const n = (value, options) => i18n.number(value, options);
  const tm = (message) => {
    if (!message || !i18n.has(message.key)) {
      return t('message.unknown', { key: message?.key ?? '' });
    }
    const values = {};
    (message.vars || []).forEach((value, index) => {
      const mode = SIZE_VARS[message.key]?.[index];
      values[index] = mode ? n(Math[mode](Number(value) / 1000)) : value;
    });
    try {
      return t(message.key, values);
    } catch {
      return t('message.unknown', { key: message.key });
    }
  };

  const root = $('#installer');
  const language = $('#language');
  mountAccessibility();

  const announcer = document.createElement('div');
  announcer.className = 'visually-hidden';
  announcer.setAttribute('role', 'status');
  document.body.append(announcer);
  const announce = (text) => {
    announcer.textContent = '';
    setTimeout(() => (announcer.textContent = text), 50);
  };

  const logs = createLogs([$('#progress-log'), $('#failed-log')]);
  const label = (item) => (item.config?.labelKey ? t(item.config.labelKey) : item.config?.label ?? item.name);

  const storage = mountStorage({
    t,
    tm,
    n,
    rpc,
    defaultName: config.brand.defaultName,
    onChange() {
      if (view.current === 'storage') renderScreen();
    },
  });
  const progress = mountProgress({ t, tm, n });
  const auth = mountAuth({ t, tm, n, rpc });
  const complete = mountComplete({
    t,
    tm,
    rpc,
    session,
    showData,
    onChange() {
      if (view.current === 'complete') renderScreen();
    },
  });

  $('link[rel="icon"]').href = config.brand.mark;
  all('[data-asset]').forEach((node) => {
    node.src = config.brand[node.dataset.asset];
  });

  for (const [locale, info] of Object.entries(localeConfig.locales)) {
    if (info.hidden) continue;
    const option = new Option(info.selfName, locale);
    option.lang = info.formatLocale || locale;
    option.dir = info.dir || 'ltr';
    language.add(option);
  }

  function editions() {
    const known = new Map(config.editions.map((item, index) => [item.id, { item, index }]));
    return server.editions
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        config: known.get(entry.id)?.item,
        order: known.get(entry.id)?.index ?? 1000,
        server: entry,
      }))
      .sort((a, b) => a.order - b.order);
  }

  function renderEditions() {
    const list = $('#editions');
    const items = editions();
    list.replaceChildren();
    const status = $('#edition-status');
    status.hidden = Boolean(items.length);
    status.textContent = items.length ? '' : t('edition.none');
    if (!items.some((item) => item.id === view.edition?.id)) {
      view.edition = items.find((item) => item.server.available) ?? items[0] ?? null;
    }
    view.edition = items.find((item) => item.id === view.edition?.id) ?? null;
    for (const item of items) {
      const option = $('#option').content.cloneNode(true);
      const radio = option.querySelector('input');
      radio.name = 'edition';
      radio.value = item.id;
      radio.checked = item.id === view.edition?.id;
      radio.disabled = !item.server.available;
      option.querySelector('.option-name').textContent = label(item);
      option.querySelector('.option-note').textContent = item.server.available
        ? t('edition.minimum', { size: n(Math.ceil(item.server.minMB / 1000)) })
        : tm(item.server.unavailableReason);
      list.append(option);
    }
    renderEdition();
  }

  function renderEdition() {
    const item = view.edition;
    if (!item) return;
    const meta = item.config;
    $('#edition-name').textContent = label(item);
    $('#edition-description').textContent = meta ? t(meta.description) : t('edition.generic');
    all('[data-action="preview"]').forEach((button) => {
      button.hidden = !meta?.image;
    });
    $('.no-desktop').hidden = Boolean(meta?.image);
    if (meta?.image) {
      $('#desktop-image').src = meta.image;
      $('#desktop-image').alt = t('preview.title', { edition: label(item) });
    } else {
      $('#desktop-empty').textContent = t(meta?.empty ?? 'edition.noPreview');
    }
  }

  function fill(list, messages, kind) {
    list.replaceChildren(
      ...messages.map((message) => {
        const item = document.createElement('li');
        item.className = `notice-${kind}`;
        item.textContent = tm(message);
        return item;
      }),
    );
    list.hidden = !messages.length;
  }

  function renderSystem() {
    if (!server.system) return;
    all('[data-value="device"]').forEach((node) => {
      node.textContent = server.system.device.productName;
    });
    fill($('#system-warnings'), server.system.warnings, 'warning');
    fill($('#blockers'), server.system.blockers, 'error');
  }

  function renderFailed() {
    const failure = server.state?.failure;
    if (!failure) return;
    $('#failed-message').textContent = tm(failure);
    const disk = $('#failed-disk');
    disk.textContent = t(`failed.disk.${failure.diskState}`);
    disk.className = `notice ${failure.diskState === 'unchanged' ? 'notice-success' : 'notice-warning'}`;
    $('#failed-help').textContent = t(
      server.state.retryable
        ? 'failed.help.retry'
        : failure.diskState === 'unchanged'
          ? 'failed.help.reset'
          : 'failed.help.restart',
    );
  }

  function renderNotice(reason) {
    $('#notice-title').textContent = t(`notice.${reason}.title`);
    $('#notice-body').textContent = t(`notice.${reason}.body`);
    const action = $('#notice-action');
    action.hidden = reason !== 'taken-over';
    action.textContent = t('notice.taken-over.action');
  }

  function route() {
    if (view.fatal) return enter('notice');
    const state = server.state;
    if (!state || !server.system) return enter('notice');
    switch (state.phase) {
      case 'blocked':
        return enter('blocked');
      case 'ready':
        return enter(WIZARD.includes(view.current) ? view.current : 'welcome');
      case 'running':
        return enter('progress');
      case 'awaiting_auth':
        return enter('auth');
      case 'complete':
        return enter('complete');
      case 'failed':
        return enter('failed');
    }
  }

  function enter(name) {
    if (name === 'notice') renderNotice(view.fatal || 'connecting');
    if (name !== view.current) showScreen(name);
    else renderScreen();
  }

  function showScreen(name) {
    const previous = view.current;
    for (const screen of SCREENS) $(`#${screen}`).hidden = screen !== name;
    view.current = name;
    root.dataset.screen = name;
    root.setAttribute('aria-labelledby', `${name}-title`);
    if (name === 'progress' && previous !== 'progress') progress.reset();
    if (name === 'auth' && previous !== 'auth') auth.reset();
    if (name === 'progress') progress.render(server.state);
    if (name === 'auth') auth.render(server.state);
    if (name === 'failed') renderFailed();
    if (name === 'complete') complete.show(server.state);
    if (name === 'storage') storage.load(view.edition.server);
    renderScreen();
    $(`#${name}-title`).focus();
  }

  function footerFor(name) {
    const state = server.state;
    switch (name) {
      case 'welcome':
        return { next: { label: t('next'), op: 'next' } };
      case 'edition':
        return { back: true, next: { label: t('next'), op: 'next', disabled: !view.edition?.server.available } };
      case 'storage':
        return { back: true, next: { label: t('next'), op: 'next', disabled: !storage.valid() } };
      case 'review':
        return { back: true, next: { label: t('install'), op: 'start', disabled: view.starting } };
      case 'progress':
        return state?.cancellable ? { secondary: { label: t('cancel'), op: 'cancel' } } : {};
      case 'complete': {
        const actions = complete.actions();
        return {
          next: { label: actions.primary.label, op: `finish:${actions.primary.action}`, disabled: actions.primary.disabled },
          secondary: { label: actions.secondary.label, op: `finish:${actions.secondary.action}`, disabled: actions.secondary.disabled },
        };
      }
      case 'failed':
        return {
          next: state?.retryable ? { label: t('failed.retry'), op: 'retry' } : null,
          secondary: state?.failure?.diskState === 'unchanged' ? { label: t('failed.reset'), op: 'reset' } : null,
        };
      default:
        return {};
    }
  }

  function renderScreen() {
    const name = view.current;
    if (!name) return;
    const spec = footerFor(name);
    const back = $('[data-action="back"]');
    const next = $('[data-action="next"]');
    const secondary = $('[data-action="secondary"]');
    back.hidden = !spec.back;
    for (const [button, item] of [[next, spec.next], [secondary, spec.secondary]]) {
      button.hidden = !item;
      if (item) {
        button.textContent = item.label;
        button.dataset.op = item.op;
        button.disabled = Boolean(item.disabled);
      }
    }
    const step = $(`#${name} .step`);
    if (step) {
      step.textContent = t('wizard.step', { step: n(WIZARD.indexOf(name)), total: n(3) });
    }
    if (name === 'review' && storage.valid()) {
      const values = {
        ...storage.summary(),
        system: view.edition.config?.systemKey ? t(view.edition.config.systemKey) : config.brand.system,
        edition: label(view.edition),
      };
      $('#review')
        .querySelectorAll('[data-value]')
        .forEach((node) => {
          node.textContent = values[node.dataset.value];
        });
      fill($('#review-warnings'), storage.warnings(), 'warning');
    }
  }

  function onState(state) {
    const previous = server.state;
    server.state = state;
    if (state.phase === 'ready' && previous && previous.phase !== 'ready') {
      view.current = view.current === 'welcome' ? null : view.current;
      loadServerData();
    }
    if (state.phase === 'running') progress.render(state);
    if (state.phase === 'awaiting_auth') auth.render(state);
    if (state.phase === 'failed') renderFailed();
    route();
  }

  async function loadServerData() {
    try {
      const [system, list] = await Promise.all([rpc.call('get_system'), rpc.call('list_editions')]);
      server.system = system;
      server.editions = list.editions;
      renderSystem();
      renderEditions();
    } catch (error) {
      console.error(error);
    }
    route();
  }

  session.events.addEventListener('state', ({ detail }) => onState(detail));
  session.events.addEventListener('log', ({ detail }) => logs.add(detail));
  session.events.addEventListener('status', ({ detail }) => {
    const chip = $('#connection-chip');
    const live = ['connecting', 'reconnecting'].includes(detail.state) && server.state;
    chip.hidden = !live;
    chip.textContent = live ? t(`connection.${detail.state}`) : '';
    if (detail.state === 'open') {
      view.fatal = null;
      translate();
      loadServerData();
    } else if (detail.state === 'fatal') {
      if (detail.reason === 'finished') return;
      view.fatal = detail.reason;
      route();
    }
  });

  function translate() {
    document.documentElement.lang = localeConfig.locales[i18n.locale].formatLocale || i18n.locale;
    document.documentElement.dir = i18n.dir;
    document.title = t('app.title');
    language.value = localeConfig.locales[i18n.locale].hidden
      ? localeConfig.defaultLocale
      : i18n.locale;
    all('[data-i18n]').forEach((node) => {
      node.textContent = t(node.dataset.i18n);
    });
    all('[data-label]').forEach((node) => {
      node.setAttribute('aria-label', t(node.dataset.label));
    });
    if (server.system) {
      renderSystem();
      renderEditions();
    }
    storage.translate();
    progress.render();
    auth.render();
    complete.translate();
    renderFailed();
    if (view.current === 'notice') renderNotice(view.fatal || 'connecting');
    renderScreen();
  }

  language.addEventListener('change', async () => {
    if (language.disabled) return;
    language.disabled = true;
    try {
      i18n = await createI18n(localeConfig, language.value);
      translate();
      const url = new URL(location.href);
      url.searchParams.set('lang', i18n.locale);
      history.replaceState(null, '', url);
    } catch (error) {
      console.error(error);
      language.value = localeConfig.locales[i18n.locale].hidden
        ? localeConfig.defaultLocale
        : i18n.locale;
      showMessage(t('language'), t('language.loadError'));
    } finally {
      language.disabled = false;
      if (!$('#dialog').open) language.focus();
    }
  });

  function showMessage(title, body = '') {
    $('#dialog-title').textContent = title;
    $('#dialog-content').replaceChildren(body);
    $('#dialog').showModal();
  }

  function showData(title, text) {
    const pre = document.createElement('pre');
    pre.className = 'log-view data-view';
    pre.tabIndex = 0;
    pre.textContent = text;
    showMessage(title, pre);
  }

  function failure(selector, error) {
    const node = $(selector);
    node.textContent = error.data ? tm(error.data) : t('error.internal');
    node.hidden = false;
  }

  async function perform(op) {
    if (op === 'next') {
      showScreen(WIZARD[WIZARD.indexOf(view.current) + 1]);
    } else if (op === 'start') {
      view.starting = true;
      $('#start-error').hidden = true;
      renderScreen();
      try {
        await rpc.call('start_install', { edition: view.edition.id, ...storage.selection() });
      } catch (error) {
        failure('#start-error', error);
      } finally {
        view.starting = false;
        renderScreen();
      }
    } else if (op === 'cancel') {
      try {
        await rpc.call('cancel');
      } catch (error) {
        progress.error(error.data ? tm(error.data) : t('error.internal'));
      }
    } else if (op === 'retry' || op === 'reset') {
      $('#failed-error').hidden = true;
      try {
        await rpc.call(op);
        if (op === 'reset') {
          view.current = null;
          await loadServerData();
        }
      } catch (error) {
        failure('#failed-error', error);
      }
    } else if (op.startsWith('finish:')) {
      complete.finish(op.split(':')[1]);
    }
  }

  $('#edition-preview-source')?.remove();
  $('#editions').addEventListener('change', (event) => {
    view.edition = editions().find((item) => item.id === event.target.value);
    renderEdition();
    renderScreen();
  });

  root.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button || button.disabled) return;
    switch (button.dataset.action) {
      case 'next':
      case 'secondary':
        perform(button.dataset.op);
        break;
      case 'back':
        showScreen(WIZARD[WIZARD.indexOf(view.current) - 1]);
        break;
      case 'notice':
        session.takeOver();
        break;
      case 'copy-log':
        try {
          await navigator.clipboard.writeText(logs.text());
          announce(t('log.copied'));
        } catch {
          announce(t('log.copyFailed'));
        }
        break;
      case 'preview': {
        const title = t('preview.title', { edition: label(view.edition) });
        const image = new Image();
        image.src = view.edition.config.image;
        image.alt = title;
        showMessage(title, image);
        break;
      }
      case 'device': {
        const basicFields = ['productName', 'soc', 'osVersion', 'bootMode'];
        const device = server.system.device;
        const content = document.createDocumentFragment();
        const details = document.createElement('dl');
        details.className = 'device-details';
        const technical = document.createElement('details');
        technical.className = 'device-technical';
        const summary = document.createElement('summary');
        summary.textContent = t('device.technical');
        const extra = details.cloneNode();
        const extraFields = Object.keys(device).filter((key) => !basicFields.includes(key));
        for (const key of [...basicFields, ...extraFields]) {
          if (!Object.hasOwn(device, key)) continue;
          const term = document.createElement('dt');
          term.textContent = i18n.has(`device.${key}`) ? t(`device.${key}`) : key;
          const description = document.createElement('dd');
          description.dir = 'auto';
          description.textContent = device[key] ?? t('device.none');
          (basicFields.includes(key) ? details : extra).append(term, description);
        }
        content.append(details);
        if (extraFields.length) {
          technical.append(summary, extra);
          content.append(technical);
        }
        showMessage(t('device.title'), content);
        break;
      }
      case 'metrics':
        complete.details();
        break;
      case 'about':
        showMessage(t('about.title'), renderAbout(t, config.about, i18n.locale, localeConfig.defaultLocale));
        break;
      case 'credits':
        showMessage(t('credits'), renderCredits(t, config.credits));
        break;
    }
  });

  translate();
  root.hidden = false;
  session.start();
} catch (error) {
  console.error(error);
  const notice = $('#startup-error');
  notice.textContent = `Could not load the installer interface. ${error.message}`;
  notice.hidden = false;
}
