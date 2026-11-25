// 电脑棋手进程池：开几个 Rust 的 jqengine，一行请求一行回答（协议见 src/bin/jqengine.rs）。
// 电脑只拿得到公开局面：这里只把 Pos.toLine()、上一次吃子以后的局面、不走的步交过去。
import type { Subprocess } from "bun";
import type { Move } from "./rules";

export interface Think {
  pos: string;
  tier: number;
  history: string[];
  avoid: Move[];
}
export interface Thought {
  move: Move | null;
  score: number;
  nodes: number;
  ms: number;
}

interface Worker {
  proc: Subprocess<"pipe", "pipe", "inherit">;
  busy: boolean;
  buf: string;
  waiting: Map<string, (line: string) => void>;
}

export class EnginePool {
  private workers: Worker[] = [];
  private queue: { req: Think; resolve: (t: Thought) => void; reject: (e: Error) => void }[] = [];
  private seq = 0;

  constructor(private bin: string, size: number) {
    for (let i = 0; i < size; i++) this.workers.push(this.spawn());
  }

  private spawn(): Worker {
    const proc = Bun.spawn([this.bin], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    const w: Worker = { proc, busy: false, buf: "", waiting: new Map() };
    (async () => {
      const dec = new TextDecoder();
      for await (const chunk of proc.stdout) {
        w.buf += dec.decode(chunk);
        let i: number;
        while ((i = w.buf.indexOf("\n")) >= 0) {
          const line = w.buf.slice(0, i);
          w.buf = w.buf.slice(i + 1);
          const id = line.split("|")[1];
          const cb = w.waiting.get(id);
          if (cb) {
            w.waiting.delete(id);
            cb(line);
          }
        }
      }
    })();
    return w;
  }

  /** 想一步。忙的时候排队 */
  think(req: Think): Promise<Thought> {
    return new Promise((resolve, reject) => {
      this.queue.push({ req, resolve, reject });
      this.pump();
    });
  }

  get pending(): number {
    return this.queue.length + this.workers.filter((w) => w.busy).length;
  }

  private pump() {
    for (const w of this.workers) {
      if (w.busy || !this.queue.length) continue;
      const job = this.queue.shift()!;
      w.busy = true;
      const id = String(++this.seq);
      const line = ["go", id, job.req.tier, job.req.pos, job.req.history.join(";"), job.req.avoid.map((m) => `${m.from}-${m.to}`).join(",")].join("|");
      const timer = setTimeout(() => {
        w.waiting.delete(id);
        w.busy = false;
        job.reject(new Error("电脑想太久了"));
        this.pump();
      }, 30_000);
      w.waiting.set(id, (ans) => {
        clearTimeout(timer);
        w.busy = false;
        const f = ans.split("|");
        if (f[0] === "best") job.resolve({ move: { from: +f[2], to: +f[3] }, score: +f[4], nodes: +f[5], ms: +f[6] });
        else if (f[0] === "none") job.resolve({ move: null, score: 0, nodes: 0, ms: 0 });
        else job.reject(new Error(f[2] || "电脑出错"));
        this.pump();
      });
      w.proc.stdin.write(line + "\n");
      w.proc.stdin.flush();
    }
  }

  close() {
    for (const w of this.workers) {
      try {
        w.proc.stdin.write("quit\n");
        w.proc.stdin.end();
      } catch {}
      w.proc.kill();
    }
  }
}
