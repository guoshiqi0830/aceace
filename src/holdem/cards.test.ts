import { describe, expect, test } from "bun:test"
import { bestFive, compareHands, evaluateFive, standardDeck, shuffleDeck, type Card } from "./cards"

describe("cards and hand evaluation", () => {
  test("creates and independently shuffles a complete deck", () => {
    const original = standardDeck()
    const shuffled = shuffleDeck(() => 0.25)
    expect(original).toHaveLength(52)
    expect(new Set(original).size).toBe(52)
    expect(new Set(shuffled)).toEqual(new Set(original))
    expect(shuffled).not.toEqual(original)
    expect(shuffleDeck(() => 0.25)).toEqual(shuffled)
    expect(() => shuffleDeck(() => 1)).toThrow(RangeError)
  })

  const categories = [
    ["high-card", ["As", "Kd", "9c", "6s", "3h"]],
    ["one-pair", ["As", "Ad", "9c", "6s", "3h"]],
    ["two-pair", ["As", "Ad", "9c", "9s", "3h"]],
    ["three-of-a-kind", ["As", "Ad", "Ac", "6s", "3h"]],
    ["straight", ["5s", "4d", "3c", "2s", "Ah"]],
    ["flush", ["As", "Ks", "9s", "6s", "3s"]],
    ["full-house", ["As", "Ad", "Ac", "6s", "6h"]],
    ["four-of-a-kind", ["As", "Ad", "Ac", "Ah", "3h"]],
    ["straight-flush", ["5s", "4s", "3s", "2s", "As"]],
  ] as const satisfies readonly (readonly [string, readonly Card[]])[]

  test("recognizes all categories in increasing order of strength", () => {
    const evaluated = categories.map(([category, cards]) => {
      const hand = evaluateFive(cards)
      expect(hand.category).toBe(category)
      expect(hand.cards).toEqual(cards)
      return hand
    })
    for (let i = 1; i < evaluated.length; i++) {
      expect(compareHands(evaluated[i], evaluated[i - 1])).toBe(1)
    }
  })

  test("ranks by the full tie-break sequence and treats suits equally", () => {
    const strongerAndWeaker: [Card[], Card[]][] = [
      [["As", "Ad", "Kc", "9s", "4h"], ["Ah", "Ac", "Ks", "9h", "3d"]],
      [["As", "Ad", "9c", "9s", "Kh"], ["Ah", "Ac", "9h", "9d", "Qs"]],
      [["As", "Ad", "Ac", "Ks", "4h"], ["As", "Ad", "Ac", "Kh", "3d"]],
      [["6s", "5d", "4c", "3s", "2h"], ["5s", "4d", "3c", "2s", "Ah"]],
      [["As", "Ks", "9s", "6s", "4s"], ["Ah", "Kh", "9h", "6h", "3h"]],
      [["As", "Ad", "Ac", "2s", "2h"], ["Ks", "Kd", "Kc", "Qs", "Qh"]],
      [["As", "Ad", "Ac", "Ks", "Kh"], ["As", "Ad", "Ac", "Qs", "Qh"]],
      [["As", "Ad", "Ac", "Ah", "Ks"], ["As", "Ad", "Ac", "Ah", "Qs"]],
      [["As", "Ks", "Qs", "Js", "Ts"], ["9h", "8h", "7h", "6h", "5h"]],
    ]
    for (const [stronger, weaker] of strongerAndWeaker) {
      expect(compareHands(evaluateFive(stronger), evaluateFive(weaker))).toBe(1)
      expect(compareHands(evaluateFive(weaker), evaluateFive(stronger))).toBe(-1)
    }
    expect(evaluateFive(["As", "2d", "3c", "4s", "5h"]).tieBreak).toEqual([5])
    expect(compareHands(evaluateFive(["As", "Ks", "Qs", "Js", "Ts"]), evaluateFive(["Ah", "Kh", "Qh", "Jh", "Th"]))).toBe(0)
  })

  test("chooses the best five from seven including two trips, six suited cards, and the board", () => {
    const fullHouse = bestFive(["As", "Ad", "Ac", "Ks", "Kd", "Kh", "2s"])
    expect(fullHouse.category).toBe("full-house")
    expect(fullHouse.tieBreak).toEqual([14, 13])

    const flush = bestFive(["As", "Ks", "9s", "7s", "4s", "2s", "Kh"])
    expect(flush.category).toBe("flush")
    expect(flush.tieBreak).toEqual([14, 13, 9, 7, 4])

    const board: Card[] = ["Ts", "Js", "Qs", "Ks", "As"]
    expect(bestFive([...board, "2d", "2h"]).cards).toEqual(board)
    expect(() => evaluateFive(["As", "As", "2s", "3s", "4s"])).toThrow(RangeError)
    expect(() => bestFive(board)).toThrow(RangeError)
  })

  test("evaluates the best five on the turn with six available cards", () => {
    const hand = bestFive(["2d", "As", "Ad", "Ac", "Ks", "Kh"])
    expect(hand.category).toBe("full-house")
    expect(hand.tieBreak).toEqual([14, 13])
    expect(hand.cards).not.toContain("2d")
  })
})
