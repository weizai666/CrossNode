import { StringDecoder } from 'node:string_decoder';

export type ClonePhase =
  | 'preparing'
  | 'connecting'
  | 'enumerating'
  | 'counting'
  | 'compressing'
  | 'receiving'
  | 'resolving'
  | 'checking_out'
  | 'publishing'
  | 'cancelling';

export interface CloneStatusResult {
  clone_id: string;
  active: boolean;
  phase: ClonePhase | null;
  percent: number | null;
  indeterminate: boolean;
  current: number | null;
  total: number | null;
  received_bytes: number | null;
  bytes_per_second: number | null;
  started_at: string | null;
  updated_at: string | null;
  seq: number;
}

const emptyMetrics = {
  percent: null,
  current: null,
  total: null,
  received_bytes: null,
  bytes_per_second: null,
};

export type GitProgress = Pick<CloneStatusResult, keyof typeof emptyMetrics> & {
  phase: ClonePhase;
};

export function inactiveClone(clone_id: string): CloneStatusResult {
  return {
    clone_id,
    active: false,
    phase: null,
    ...emptyMetrics,
    indeterminate: false,
    started_at: null,
    updated_at: null,
    seq: 0,
  };
}

export class CloneJob {
  readonly controller = new AbortController();
  snapshot: CloneStatusResult;

  constructor(id: string) {
    this.snapshot = inactiveClone(id);
    this.update('preparing');
  }

  update(progress: ClonePhase | GitProgress) {
    const now = new Date().toISOString();
    const data = typeof progress === 'string' ? { phase: progress, ...emptyMetrics } : progress;
    this.snapshot = {
      clone_id: this.snapshot.clone_id,
      active: true,
      ...data,
      indeterminate: data.percent === null,
      started_at: this.snapshot.started_at ?? now,
      updated_at: now,
      seq: this.snapshot.seq + 1,
    };
  }
}

const phases = new Map<string, ClonePhase>([
  ['Enumerating objects', 'enumerating'],
  ['Counting objects', 'counting'],
  ['Compressing objects', 'compressing'],
  ['Receiving objects', 'receiving'],
  ['Resolving deltas', 'resolving'],
  ['Updating files', 'checking_out'],
]);

function integer(value?: string) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function bytes(value: string, unit: string) {
  const power = ['KiB', 'MiB', 'GiB'].indexOf(unit) + 1;
  const n = Math.round(Number(value) * 1024 ** power);
  return Number.isSafeInteger(n) ? n : null;
}

// Only copy known progress metrics. Git and the remote may echo credentials or
// arbitrary text, including fake success/error messages. Exit status decides.
function parseProgress(line: string): GitProgress | undefined {
  const message = line.startsWith('remote:') ? line.slice(7).trimStart() : line;
  const separator = message.indexOf(':');
  if (separator === -1) return;
  const phase = phases.get(message.slice(0, separator));
  if (!phase) return;
  const body = message.slice(separator + 1).trimStart();
  const pct = /^(\d{1,3})%/.exec(body);
  const counts = /^(?:\d{1,3}%\s*)?\((\d+)\/(\d+)\)/.exec(body);
  const count = /^(\d+)(?:,|$)/.exec(body);
  const current = integer(counts?.[1] ?? count?.[1]);
  const total = integer(counts?.[2]);
  let percent = integer(pct?.[1]);
  if (percent !== null && percent > 100) percent = null;
  if (percent === null && current !== null && total && current <= total)
    percent = Math.floor((100 * current) / total);
  const result: GitProgress = { ...emptyMetrics, phase, percent, current, total };
  // Git separates the byte count with a comma, some transports use a pipe.
  for (const part of body.split(/[,|]/)) {
    const size = /^(\d+(?:\.\d+)?)\s+(bytes|B|KiB|MiB|GiB)(\/s)?$/.exec(part.trim());
    if (!size) continue;
    if (size[3]) result.bytes_per_second = bytes(size[1], size[2]);
    else result.received_bytes = bytes(size[1], size[2]);
  }
  return result;
}

const MAX_PROGRESS_LINE = 4096;

export class GitProgressParser {
  private readonly decoder = new StringDecoder('utf8');
  private readonly emit: (update: GitProgress) => void;
  private tail = '';
  private dropping = false;

  constructor(emit: (update: GitProgress) => void) {
    this.emit = emit;
  }

  write(chunk: Buffer) {
    this.consume(this.decoder.write(chunk));
  }

  end() {
    this.consume(this.decoder.end() + '\n');
  }

  private consume(text: string) {
    let start = 0;
    for (let i = 0; i <= text.length; i++) {
      if (i < text.length && text[i] !== '\n' && text[i] !== '\r') continue;
      if (this.tail.length + i - start > MAX_PROGRESS_LINE) this.dropping = true;
      if (!this.dropping) this.tail += text.slice(start, i);
      if (i === text.length) return;
      if (!this.dropping && this.tail) {
        const update = parseProgress(this.tail);
        if (update) this.emit(update);
      }
      this.tail = '';
      this.dropping = false;
      start = i + 1;
    }
  }
}
