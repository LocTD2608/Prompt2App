import net from "node:net";

export interface PortAllocatorOptions {
  startPort?: number;
  endPort?: number;
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => {
      resolve(false);
    });
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

export class PortAllocator {
  private readonly startPort: number;
  private readonly endPort: number;
  private readonly allocated = new Set<number>();

  constructor(options: PortAllocatorOptions = {}) {
    const envStart = Number(process.env.PREVIEW_PORT_START || 4100);
    const envEnd = Number(process.env.PREVIEW_PORT_END || 4199);
    this.startPort = options.startPort ?? (Number.isInteger(envStart) ? envStart : 4100);
    this.endPort = options.endPort ?? (Number.isInteger(envEnd) ? envEnd : 4199);
    if (this.startPort > this.endPort) {
      throw new Error(`Invalid port range: ${this.startPort}..${this.endPort}`);
    }
  }

  reserve(port: number): void {
    this.allocated.add(port);
  }

  release(port: number): void {
    this.allocated.delete(port);
  }

  getAllocatedPorts(): number[] {
    return Array.from(this.allocated).sort((a, b) => a - b);
  }

  async allocate(): Promise<number> {
    for (let port = this.startPort; port <= this.endPort; port += 1) {
      if (this.allocated.has(port)) continue;
      const free = await isPortAvailable(port);
      if (free) {
        this.allocated.add(port);
        return port;
      }
    }
    throw new Error(
      `Không còn cổng khả dụng trong dải ${this.startPort}-${this.endPort}. Hãy đóng bớt phiên sandbox cũ.`,
    );
  }
}
