import type { GameClock, GameState } from "./controller"

type DelayOptions = { actionDelayMs?: number; handDelayMs?: number }

// Only the controller can advance a match. This class owns timing and cancellation.
export class PlaybackScheduler {
  #task?: { cancel: () => void }

  constructor(private readonly clock: GameClock, private readonly delays: DelayOptions) {}

  queue({ phase, playback }: GameState, advance: () => void) {
    if (this.#task || playback === "paused") return
    const betweenHands = phase === "between-hands"
    if (playback === "manual" && betweenHands) return
    if (playback !== "playing") return advance()

    const delay = betweenHands ? this.delays.handDelayMs ?? 1200 : this.delays.actionDelayMs ?? 280
    const task = { cancel: () => {} }
    this.#task = task
    task.cancel = this.clock.after(delay, () => {
      if (this.#task !== task) return
      this.#task = undefined
      advance()
    })
  }

  cancel() {
    const task = this.#task
    this.#task = undefined
    task?.cancel()
  }
}
