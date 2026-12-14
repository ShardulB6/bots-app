import { expect, it } from "vitest";
import { runJsonLines } from "./provider.ts";

it("stops a child that ignores SIGTERM", async () => {
  const controller = new AbortController();
  await expect(
    runJsonLines(
      process.execPath,
      [
        "-e",
        `
   process.on("SIGTERM",()=>{});
   setTimeout(()=>process.exit(1),4000);
   console.log("ready");
 `,
      ],
      process.cwd(),
      "",
      controller.signal,
      {
        line() {
          controller.abort();
        },
        finish() {},
      },
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
}, 3000);
