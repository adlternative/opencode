import { Effect } from "effect"
import { Config } from "@/config/config"
import { effectCmd } from "../effect-cmd"
import { UI } from "../ui"

export const ReloadCommand = effectCmd({
  command: "reload",
  describe: "reload configuration from disk without restarting",
  builder: (yargs) =>
    yargs.option("print", {
      describe: "print the reloaded configuration as JSON",
      type: "boolean",
    }),
  handler: Effect.fn("Cli.reload")(function* (args) {
    const config = yield* Config.Service
    const reloaded = yield* config.reload()
    if (args.print) {
      process.stdout.write(JSON.stringify(reloaded, null, 2) + "\n")
      return
    }
    UI.println(UI.Style.TEXT_SUCCESS_BOLD + "Configuration reloaded" + UI.Style.TEXT_NORMAL)
  }),
})
