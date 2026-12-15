import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

export interface Utterance { text: string; voice: string; speed: number }
export type SpeechResult = { audio: Buffer } | { error: string };

// Native inference has no AbortSignal support. A single local child keeps the
// model warm between lines, and can be replaced if an active line is cancelled.
export class SpeechProcess {
  private child?: ChildProcess;
  private tail = Promise.resolve();
  constructor(private readonly script = join(__dirname, 'speech-child.js')) {}

  request(line: Utterance | null, signal?: AbortSignal): Promise<Buffer> {
    const job = this.tail.then(() => this.run(line, signal));
    this.tail = job.then(() => {}, () => {});
    return job;
  }

  close() {
    this.child?.kill();
    this.child = undefined;
  }

  private run(line: Utterance | null, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted();
    if (!this.child?.connected) this.child = this.spawn();
    const child = this.child;
    return this.generate(child, line, signal);
  }

  private spawn() {
    const child = fork(this.script, [], {
      serialization: 'advanced', execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    child.once('exit', () => {
      if (this.child === child) this.child = undefined;
    });
    return child;
  }

  private generate(child: ChildProcess, line: Utterance | null, signal?: AbortSignal): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error, audio?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        signal?.removeEventListener('abort', abort);
        child.off('message', receive);
        child.off('exit', exited);
        child.off('error', finish);
        if (err || !audio) {
          if (this.child === child) this.close();
          reject(err ?? new Error('No voice data'));
        } else resolve(audio);
      };
      const receive = (result: SpeechResult) => {
        if ('error' in result) finish(new Error(result.error));
        else finish(undefined, result.audio);
      };
      const abort = () => finish(new Error('Speech cancelled'));
      const exited = () => finish(new Error('Voice process stopped'));
      const deadline = setTimeout(() => finish(new Error('Voice timed out')), line ? 30_000 : 180_000);
      child.once('message', receive);
      child.once('error', finish);
      child.once('exit', exited);
      signal?.addEventListener('abort', abort, { once: true });
      child.send({ line }, err => { if (err) finish(err); });
    });
  }
}
