import { EventV2 } from "@opencode-ai/core/event"
import { Effect, Layer } from "effect"

export const noop = Layer.mock(EventV2.Service)({
  publish: (_definition, _data) => Effect.succeed(undefined as never),
})

export * as EventTest from "./event"
