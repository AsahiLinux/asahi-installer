const LIMIT = 1500;

export function createLogs(views) {
  const entries = [];

  function line(entry) {
    const span = document.createElement('span');
    span.className = `log-line log-${entry.level}`;
    const prefix = ['warning', 'error'].includes(entry.level)
      ? `${entry.level.toUpperCase()}: `
      : '';
    span.textContent = `${prefix}${entry.line}\n`;
    return span;
  }

  function append(view, entry) {
    const atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 32;
    view.append(line(entry));
    while (view.childElementCount > LIMIT) view.firstElementChild.remove();
    if (atEnd) view.scrollTop = view.scrollHeight;
  }

  return {
    add(entry) {
      entries.push(entry);
      if (entries.length > LIMIT) entries.shift();
      views.forEach((view) => append(view, entry));
    },
    text() {
      return entries.map((entry) => entry.line).join('\n');
    },
    get size() {
      return entries.length;
    },
  };
}
