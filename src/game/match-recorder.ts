import { mkdir, open, rename, unlink, type FileHandle } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import type { HistoryRecord, MatchRecord } from "./match-history"
import { publicRecord, publicSeat, safeRecordingMode } from "./record-projection"
import type { MatchMetadata, RecordedSeat, RecordingMode, RecordingStatus } from "./recording-types"
import { RecordRedactor } from "./trace"

const pendingWrites = new Set<Promise<void>>()

export async function flushPendingRecordings() {
  // Leave room for the final record's queued drain.
  await Promise.resolve()
  while (pendingWrites.size) await Promise.all([...pendingWrites])
}

export function recordingsDirectory() {
  return resolve(process.env.ACEACE_MATCHES_DIR || join(homedir(), ".aceace", "matches"))
}

async function writeMetadata(path: string, data: MatchMetadata) {
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  const handle = await open(temp, "wx", 0o600)
  try {
    try {
      await handle.writeFile(JSON.stringify(data, null, 2) + "\n")
      await handle.sync()
    } finally { await handle.close() }
    await rename(temp, path)
  } finally { await unlink(temp).catch(() => {}) }
}

export interface RecordingOptions {
  readonly mode: RecordingMode
  readonly directory?: string
  readonly gameVersion?: string
  readonly seats?: (startedAt: number) => readonly RecordedSeat[]
  readonly secrets?: readonly string[]
}

export class MatchRecorder {
  readonly mode: Exclude<RecordingMode, "off">
  readonly directory: string
  readonly redactor: RecordRedactor
  #info: RecordingStatus
  #metadata: MatchMetadata
  #handle?: FileHandle
  #created = false
  #queue: MatchRecord[] = []
  #ending?: Extract<MatchRecord, { type: "match-ended" }> | (MatchRecord & { readonly type: "match-abandoned" | "match-interrupted" })
  #scheduled = false
  #failed = false
  #sealed = false
  #writes = Promise.resolve()

  constructor(
    started: Extract<MatchRecord, { type: "match-started" }>, options: RecordingOptions,
    readonly onStatus: (info: RecordingStatus) => void = () => {},
    redactor = new RecordRedactor(options.secrets),
  ) {
    const configured = options.seats?.(started.at) ?? []
    const seats: readonly RecordedSeat[] = started.seats.map(seat => {
      const details = configured.find(entry => entry.seatId === seat.seatId)
      const { profileId, provider, modelId, connectionId, requestOptions, timeoutMs, memory, decisionRationale } = details ?? {}
      const strategy = details?.strategy
      return { ...publicSeat({ ...seat, statsId: details?.statsId }), profileId, provider, modelId, connectionId, requestOptions, timeoutMs, memory, decisionRationale,
        ...(strategy ? { strategy: { version: 1 as const, prompt: strategy.prompt, createdAt: strategy.createdAt } } : {}),
      }
    })
    const mode = safeRecordingMode(options.mode, seats)
    if (mode === "off") throw new Error("Recording is disabled")
    this.mode = mode
    this.directory = join(options.directory ?? recordingsDirectory(), started.matchId)
    this.redactor = redactor
    redactor.bindSeats(started.seats.map(seat => seat.seatId))
    this.#info = { mode, status: "recording" }
    const safe = (value: string | undefined) => value === undefined ? undefined : redactor.text(value).text
    this.#metadata = {
      schemaVersion: 2, matchId: started.matchId, recordingMode: mode, gameVersion: safe(options.gameVersion),
      config: redactor.seatReferences({
        mode: started.seats.some(seat => seat.type === "human") ? "human" : "spectator",
        seats: (mode === "full" ? seats : seats.map(publicSeat)).map(seat => ({
          ...seat, name: redactor.text(seat.name).text,
          statsId: seat.statsId && !redactor.text(seat.statsId).redacted ? seat.statsId : undefined,
          profileId: safe(seat.profileId), modelId: safe(seat.modelId),
          connectionId: safe(seat.connectionId), requestOptions: seat.requestOptions && redactor.parameters(seat.requestOptions),
          ...(seat.strategy ? { strategy: this.redactor.strategy(seat.strategy) } : {}),
        })),
        startingStacks: started.startingStacks, blinds: started.blinds, maxHands: started.maxHands,
      }),
      startedAt: started.at, endedAt: null, lastSequence: 0, recordCount: 0, completedHands: 0,
      status: "running", integrity: "pending", finalResult: null,
    }
  }

  get status(): RecordingStatus { return this.#info }

  append(record: HistoryRecord) {
    if (this.#failed || this.#sealed || this.#ending) return
    // Both journals retain the original global sequence. Public has deliberate gaps.
    const projected = this.redactor.seatReferences(this.mode === "public" ? publicRecord(record) : record)
    if (!projected) return
    this.#queue.push(projected.type === "match-started"
      ? { ...projected, seats: this.#metadata.config.seats.map(publicSeat) }
      : projected.type === "decision-requested" && projected.modelId !== undefined
        ? { ...projected, modelId: this.redactor.text(projected.modelId).text } : projected)
    if (projected.type === "match-ended" || projected.type === "match-abandoned" || projected.type === "match-interrupted") {
      this.#ending = projected
    }
    if ((this.mode === "public" || this.#ending) && !this.#scheduled) {
      this.#scheduled = true
      queueMicrotask(() => this.#drain())
    }
  }

  async flush() {
    if (this.#scheduled) this.#drain()
    await this.#writes
  }

  #report(status: RecordingStatus["status"], path?: string) {
    this.#info = { mode: this.mode, status, ...(path ? { path } : {}) }
    this.onStatus(this.#info)
  }

  #drain() {
    if (!this.#scheduled || this.#failed) return
    this.#scheduled = false
    const batch = this.#queue
    this.#queue = []
    const ending = this.#ending
    if (ending) this.#sealed = true
    const pending = this.#writes.then(async () => {
      if (this.#failed) return
      if (ending) this.#report("saving")
      if (!this.#handle) await this.#open()
      for (let index = 0; index < batch.length; index += 128) {
        const chunk = batch.slice(index, index + 128)
        await this.#handle!.writeFile(chunk.map(record => JSON.stringify(record) + "\n").join(""))
        this.#metadata = {
          ...this.#metadata, lastSequence: chunk.at(-1)!.sequence, recordCount: this.#metadata.recordCount + chunk.length,
          completedHands: this.#metadata.completedHands + chunk.filter(record => record.type === "hand-settled").length,
        }
      }
      if (!ending) return
      await this.#handle!.sync()
      await this.#close()
      const status = ending.type === "match-ended" ? "completed" : ending.type === "match-abandoned" ? "abandoned" : "interrupted"
      this.#metadata = { ...this.#metadata, status, endedAt: ending.at, finalResult: ending.result,
        integrity: status === "interrupted" ? "incomplete" : "complete" }
      await writeMetadata(join(this.directory, "metadata.json"), this.#metadata)
      this.#report(status === "interrupted" ? "error" : "saved", this.directory)
    }).catch(() => this.#fail())
    this.#writes = pending
    pendingWrites.add(pending)
    void pending.then(() => pendingWrites.delete(pending))
  }

  async #open() {
    await mkdir(resolve(this.directory, ".."), { recursive: true, mode: 0o700 })
    await mkdir(this.directory, { mode: 0o700 })
    this.#created = true
    await writeMetadata(join(this.directory, "metadata.json"), this.#metadata)
    this.#handle = await open(join(this.directory, "events.jsonl"), "wx", 0o600)
  }

  async #close() {
    const handle = this.#handle
    this.#handle = undefined
    await handle?.close()
  }

  async #fail() {
    this.#failed = true
    this.#queue = []
    await this.#close().catch(() => {})
    if (this.#created) {
      await writeMetadata(join(this.directory, "metadata.json"), {
        ...this.#metadata, status: "interrupted", integrity: "incomplete", endedAt: null, finalResult: null,
      }).catch(() => {})
    }
    this.#report("error", this.#created ? this.directory : undefined)
  }
}
