import { connect, createServer, Server, Socket } from 'node:net';

/**
 * TCP proxy in front of the real Redis, to make it unreachable, silent or slow
 * for one client without stopping the container.
 */
export class RedisProxy {
  /** Drops the traffic in both directions while keeping the sockets open. */
  silent = false;
  /** Delays each reply of Redis. */
  replyDelayMs = 0;

  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();

  private constructor(readonly port: number) {}

  /** Reserves a free port; nothing listens on it until `start`. */
  static async create(): Promise<RedisProxy> {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, resolve));
    const { port } = probe.address() as { port: number };
    await new Promise((resolve) => probe.close(resolve));
    return new RedisProxy(port);
  }

  async start(): Promise<void> {
    this.silent = false;
    this.replyDelayMs = 0;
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
    const redis = connect(
      Number(process.env.REDIS_PORT ?? 6379),
      process.env.REDIS_HOST ?? 'redis',
    );
    for (const socket of [client, redis]) {
      this.sockets.add(socket);
      socket.on('error', () => undefined);
    }
    client.on('data', (data) => {
      if (!this.silent) redis.write(data);
    });
    redis.on('data', (data) => {
      if (this.silent) return;
      if (this.replyDelayMs === 0) client.write(data);
      else setTimeout(() => client.write(data), this.replyDelayMs);
    });
    client.on('close', () => redis.destroy());
    redis.on('close', () => client.destroy());
  }
}
