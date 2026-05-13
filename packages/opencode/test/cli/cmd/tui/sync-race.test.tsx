/** @jsxImportSource @opentui/solid */
/**
 * Reproducer for the HTTP-snapshot vs. SSE race condition in sync.tsx.
 *
 * Scenario: user sends a message in a large project (e.g. the opencode monorepo
 * itself).  The TUI navigates to the session view and calls sync.session.sync,
 * which fires an HTTP request for the session's messages.  Meanwhile the server
 * is fast: it finishes the AI response and emits `message.updated` (assistant)
 * and `message.part.updated` SSE events *before* the HTTP response arrives.
 *
 * Before the fix in sync.tsx, `sync.session.sync` replaced the entire message
 * array with the snapshot, discarding the assistant message already written by
 * the live event.  After the fix the two sources are merged so the assistant
 * message is preserved.
 */
import { describe, expect, test } from "bun:test"
import { Global } from "@opencode-ai/core/global"
import { tmpdir } from "../../../fixture/fixture"
import { directory, json, wait, mount } from "./sync-fixture"
import type { GlobalEvent } from "@opencode-ai/sdk/v2"

const sessionID = "ses_race"

const sessionPayload = {
  id: sessionID,
  title: "race test",
  time: { created: 0, updated: 0 },
  version: "1.14.42",
  directory,
  project_id: "proj_test",
}

const userMsgID = "msg_user_01"
const assistantMsgID = "msg_asst_01"
const partID = "prt_01"

const userMsg = {
  id: userMsgID,
  sessionID,
  role: "user" as const,
  time: { created: 1 },
  agent: "default",
  model: { providerID: "anthropic", modelID: "claude-3-5-sonnet" },
}

const assistantMsg = {
  id: assistantMsgID,
  sessionID,
  role: "assistant" as const,
  parentID: userMsgID,
  modelID: "claude-3-5-sonnet",
  providerID: "anthropic",
  mode: "default",
  agent: "default",
  time: { created: 2, completed: 3 },
}

const textPart = {
  id: partID,
  sessionID,
  messageID: assistantMsgID,
  type: "text" as const,
  text: "Hello from the assistant!",
  time: { start: 2, end: 3 },
}

function assistantUpdatedEvent(): GlobalEvent {
  return {
    directory,
    project: "proj_test",
    payload: {
      id: "evt_msg_asst",
      type: "message.updated",
      properties: { sessionID, info: assistantMsg },
    },
  }
}

function partUpdatedEvent(): GlobalEvent {
  return {
    directory,
    project: "proj_test",
    payload: {
      id: "evt_part_01",
      type: "message.part.updated",
      properties: { sessionID, part: textPart },
    },
  }
}

describe("tui sync (race condition)", () => {
  test("assistant message from SSE is preserved when HTTP snapshot arrives late", async () => {
    const previous = Global.Path.state
    await using tmp = await tmpdir()
    Global.Path.state = tmp.path
    await Bun.write(`${tmp.path}/kv.json`, "{}")

    // The HTTP snapshot only contains the user message (snapshot was taken
    // before the assistant reply was persisted, simulating the race).
    const { app, emit, sync } = await mount((url) => {
      if (url.pathname === `/session/${sessionID}`) return json(sessionPayload)
      if (url.pathname === `/session/${sessionID}/message`)
        return json([{ info: userMsg, parts: [] }])
      if (url.pathname === `/session/${sessionID}/todo`) return json([])
      if (url.pathname === `/session/${sessionID}/diff`) return json([])
      if (url.pathname === "/session") return json([sessionPayload])
      return undefined
    })

    try {
      // 1. Emit SSE events (assistant message + text part) — these arrive
      //    before sync.session.sync is awaited, mimicking the real race.
      //    The SDK batches events within 16ms windows; sleep between emits to
      //    ensure each event is flushed synchronously to the store.
      emit(assistantUpdatedEvent())
      await Bun.sleep(20)
      emit(partUpdatedEvent())
      await Bun.sleep(20)

      // 2. Now call sync.session.sync, which fetches the stale HTTP snapshot.
      await sync.session.sync(sessionID)

      // 3. The assistant message written by the SSE event must still be present.
      const messages = sync.data.message[sessionID]
      expect(messages).toBeDefined()
      expect(messages!.some((m) => m.id === assistantMsgID)).toBe(true)

      // 4. The user message from the HTTP snapshot must also be present.
      expect(messages!.some((m) => m.id === userMsgID)).toBe(true)

      // 5. The part written by the SSE event must not have been overwritten.
      const parts = sync.data.part[assistantMsgID]
      expect(parts).toBeDefined()
      expect(parts!.some((p) => p.id === partID)).toBe(true)
    } finally {
      app.renderer.destroy()
      Global.Path.state = previous
    }
  })

  test("HTTP snapshot messages are merged when SSE messages arrived first", async () => {
    const previous = Global.Path.state
    await using tmp = await tmpdir()
    Global.Path.state = tmp.path
    await Bun.write(`${tmp.path}/kv.json`, "{}")

    // The HTTP snapshot contains both messages (normal case — no data loss).
    const { app, emit, sync } = await mount((url) => {
      if (url.pathname === `/session/${sessionID}`) return json(sessionPayload)
      if (url.pathname === `/session/${sessionID}/message`)
        return json([
          { info: userMsg, parts: [] },
          { info: assistantMsg, parts: [textPart] },
        ])
      if (url.pathname === `/session/${sessionID}/todo`) return json([])
      if (url.pathname === `/session/${sessionID}/diff`) return json([])
      if (url.pathname === "/session") return json([sessionPayload])
      return undefined
    })

    try {
      // Emit the SSE events first (assistant message already in store).
      emit(assistantUpdatedEvent())
      await Bun.sleep(20)
      emit(partUpdatedEvent())
      await Bun.sleep(20)

      await sync.session.sync(sessionID)

      // Both messages from the HTTP snapshot + SSE should be present exactly once.
      const messages = sync.data.message[sessionID]
      expect(messages).toBeDefined()
      const ids = messages!.map((m) => m.id)
      expect(ids.filter((id) => id === userMsgID).length).toBe(1)
      expect(ids.filter((id) => id === assistantMsgID).length).toBe(1)

      // Part from SSE should be preserved (not overwritten by snapshot).
      const parts = sync.data.part[assistantMsgID]
      expect(parts).toBeDefined()
      expect(parts!.some((p) => p.id === partID)).toBe(true)
    } finally {
      app.renderer.destroy()
      Global.Path.state = previous
    }
  })
})
