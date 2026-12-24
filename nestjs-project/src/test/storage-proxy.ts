import { connect, createServer, Server, Socket } from 'node:net';

const REQUEST_LINE = /^(GET|HEAD|PUT|POST|DELETE) \S+/;
// Size of the slice that `paceMs` applies to.
const PACE_BYTES = 256 * 1024;

/**
 * TCP proxy in front of the real storage, to make it unreachable, silent, slow
 * or failing for one client without stopping the container. The faults apply to
 * every request, or only to those whose first line contains `only`.
 */
export class StorageProxy {
  /** Loses requests and replies, keeping the sockets open. */
  silent = false;
  /** The requests reach the storage, but its replies are lost. */
  muteReplies = false;
  /** Delays each reply. */
  replyDelayMs = 0;
  /** Sends the replies at one 256 KiB slice per this interval. */
  paceMs = 0;
  /** Stops replying after this many bytes of a reply. */
  cutAfterBytes: number | undefined;
  /** Answers with this status instead of the storage. */
  failWith: number | undefined;
  only: string | undefined;
  /** First line of every request received, such as `PUT /bucket/key`. */
  readonly requests: string[] = [];

  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();

  private constructor(readonly port: number) {}

  /** Reserves a free port; nothing listens on it until `start`. */
  static async create(): Promise<StorageProxy> {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, resolve));
    const { port } = probe.address() as { port: number };
    await new Promise((resolve) => probe.close(resolve));
    return new StorageProxy(port);
  }

  get endpoint(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Listens, if it is not yet, and clears every fault. */
  async start(): Promise<void> {
    this.silent = false;
    this.muteReplies = false;
    this.replyDelayMs = 0;
    this.paceMs = 0;
    this.cutAfterBytes = undefined;
    this.failWith = undefined;
    this.only = undefined;
    this.requests.length = 0;
    if (this.server) return;
    const server = createServer((client) => this.forward(client));
    await new Promise<void>((resolve) => server.listen(this.port, resolve));
    this.server = server;
  }

  /** Cuts the open connections and refuses new ones. */
  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    this.sockets.forEach((socket) => socket.destroy());
    this.sockets.clear();
    await new Promise((resolve) => server.close(resolve));
  }

  private forward(client: Socket): void {
    const endpoint = new URL(
      process.env.STORAGE_ENDPOINT ?? 'http://minio:9000',
    );
    const storage = connect(Number(endpoint.port), endpoint.hostname);
    for (const socket of [client, storage]) {
      this.sockets.add(socket);
      socket.on('error', () => undefined);
    }
    // State of the current request of this connection.
    let faulty = true;
    let replied = 0;

    client.on('data', (data: Buffer) => {
      const line = REQUEST_LINE.exec(data.toString('latin1', 0, 2048))?.[0];
      if (line) {
        this.requests.push(line);
        faulty = !this.only || line.includes(this.only);
        replied = 0;
        if (faulty && this.failWith) {
          client.write(
            `HTTP/1.1 ${this.failWith} Failure\r\nContent-Length: 0\r\n\r\n`,
          );
        }
      }
      if (faulty && (this.silent || this.failWith)) return;
      storage.write(data);
    });

    storage.on('data', (data: Buffer) => {
      if (!faulty) return void client.write(data);
      if (this.silent || this.muteReplies) return;
      if (this.cutAfterBytes !== undefined) {
        const room = Math.max(0, this.cutAfterBytes - replied);
        replied += data.length;
        if (room > 0) client.write(data.subarray(0, room));
      } else if (this.paceMs > 0) {
        storage.pause();
        client.write(data);
        setTimeout(
          () => storage.resume(),
          (this.paceMs * data.length) / PACE_BYTES,
        );
      } else if (this.replyDelayMs > 0) {
        setTimeout(() => client.write(data), this.replyDelayMs);
      } else {
        client.write(data);
      }
    });

    client.on('close', () => storage.destroy());
    storage.on('close', () => client.destroy());
  }
}
