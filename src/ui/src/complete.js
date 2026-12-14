const $ = (selector) => document.querySelector(selector);

export function mountComplete({ t, tm, rpc, session, onChange, showData }) {
  const radios = [...document.querySelectorAll('input[name="metrics"]')];
  let state = null;
  let telemetry = null;
  let busy = false;
  let closed = false;

  const answer = () => radios.find((radio) => radio.checked)?.value;
  const direct = () => state?.result?.nextStep === 'direct';

  function render() {
    if (!state) return;
    const { result } = state;
    $('#complete-selection').textContent = t('complete.select', { name: result.volumeName });
    $('#complete-vgid').textContent = result.vgid;
    $('#complete-efi').textContent = result.efiPartuuid || t('device.none');
    $('#complete .intro').textContent = t(direct() ? 'complete.introDirect' : 'complete.intro');
    $('#complete .finish-steps').hidden = direct();
    $('#complete .photo-note').hidden = direct();
    $('.telemetry').hidden = !telemetry?.enabled;
    $('#metrics-hint').hidden = Boolean(answer());
  }

  function actions() {
    const blocked = busy || closed || (telemetry?.enabled && !answer());
    if (direct()) {
      return {
        primary: { label: t('complete.reboot'), action: 'reboot', disabled: blocked },
        secondary: { label: t('complete.shutdown'), action: 'shutdown', disabled: blocked },
      };
    }
    return {
      primary: { label: t('complete.shutdown'), action: 'shutdown', disabled: blocked },
      secondary: { label: t('complete.close'), action: 'none', disabled: blocked },
    };
  }

  async function finish(action) {
    if (busy || closed) return;
    busy = true;
    $('#shutdown-error').hidden = true;
    onChange();
    session.markFinished(true);
    try {
      await rpc.call('finish', {
        shareAnonymousStatistics: answer() === 'yes',
        action,
      });
      closed = true;
      const status = $('#complete-status');
      status.textContent = t(`complete.done.${action}`);
      status.hidden = false;
    } catch (error) {
      session.markFinished(false);
      const node = $('#shutdown-error');
      node.textContent = error.data ? tm(error.data) : t('shutdown.failed');
      node.hidden = false;
    } finally {
      busy = false;
      onChange();
    }
  }

  radios.forEach((radio) =>
    radio.addEventListener('change', () => {
      render();
      onChange();
    }),
  );

  return {
    async show(next) {
      state = next;
      closed = false;
      render();
      try {
        telemetry = await rpc.call('get_telemetry');
      } catch {
        telemetry = { enabled: false, payload: null };
      }
      render();
      onChange();
    },
    translate: render,
    actions,
    finish,
    details() {
      showData(t('metrics.details'), JSON.stringify(telemetry?.payload ?? {}, null, 2));
    },
  };
}
