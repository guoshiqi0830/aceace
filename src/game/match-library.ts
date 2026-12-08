import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { MatchMetadataError, readMatchMetadata } from "./match-reader"
import { recordingsDirectory } from "./match-recorder"
import { isMatchId } from "./record-validation"
import type { FinalResult, MatchMetadata, RecordedSeat } from "./recording-types"

export type LibraryEntry = {
  readonly id: string
  readonly path: string
  readonly startedAt: number
} & ({ readonly metadata: MatchMetadata; readonly issue?: undefined }
  | { readonly metadata?: undefined; readonly issue: MatchMetadataError["kind"] })

export async function listMatches(directory = recordingsDirectory()): Promise<LibraryEntry[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return []
    throw new Error("Match directory could not be read")
  })
  const matches: LibraryEntry[] = []
  const directories = entries.filter(entry => entry.isDirectory() && isMatchId(entry.name))
  // Bound concurrent metadata reads when the directory contains many matches.
  for (let index = 0; index < directories.length; index += 32) {
    matches.push(...await Promise.all(directories.slice(index, index + 32).map(async entry => {
      const path = join(directory, entry.name)
      try {
        const metadata = await readMatchMetadata(path)
        return { id: entry.name, path, metadata, startedAt: metadata.startedAt }
      } catch (error) {
        const startedAt = await stat(path).then(item => item.mtimeMs, () => 0)
        return { id: entry.name, path, startedAt, issue: error instanceof MatchMetadataError ? error.kind : "invalid" } as const
      }
    })))
  }
  return matches.sort((first, second) => second.startedAt - first.startedAt || first.id.localeCompare(second.id))
}

export function matchOutcome(result: FinalResult | null, seats: readonly RecordedSeat[]): string {
  const name = (id: string) => seats.find(seat => seat.seatId === id)?.name ?? id
  switch (result?.kind) {
    case "bust": return `${name(result.winner)} wins · Bust`
    case "hand-limit": return `${name(result.leader)} leads · Hand limit`
    case "tie": return "Tie · Hand limit"
    case "abandoned": return "Abandoned"
    case "interrupted": return "Interrupted"
    default: return "No confirmed result"
  }
}
