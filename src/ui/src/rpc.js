export class RpcError extends Error {
  constructor(error) {
    super(error?.message || 'Request failed');
    this.name = 'RpcError';
    this.code = error?.code;
    this.data = error?.data;
  }
}

export class RpcClient extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  connect(token) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url, 'jsonrpc2.0');
      let opened = false;
      this.socket = socket;
      socket.addEventListener('open', () => {
        opened = true;
        this.call('hello', { token }).then(resolve, reject);
      });
      socket.addEventListener('message', (event) => this.receive(event.data));
      socket.addEventListener('close', (event) => {
        for (const request of this.pending.values()) {
          request.reject(new Error('Connection closed'));
        }
        this.pending.clear();
        if (!opened) reject(new Error('Could not connect'));
        if (this.socket === socket) this.socket = null;
        this.dispatchEvent(
          new CustomEvent('close', { detail: { code: event.code, opened } }),
        );
      });
    });
  }

  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.socket?.readyState !== WebSocket.OPEN) {
        reject(new Error('Not connected'));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  receive(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id != null && this.pending.has(message.id)) {
      const request = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) request.reject(new RpcError(message.error));
      else request.resolve(message.result);
    } else if (message.method) {
      this.dispatchEvent(
        new CustomEvent('notification', {
          detail: { method: message.method, params: message.params },
        }),
      );
    }
  }
}
