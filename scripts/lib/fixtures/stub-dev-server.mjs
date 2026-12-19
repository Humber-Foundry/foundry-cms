/**
 * A stand-in for `npm run dev` in the #483 signal tests. It starts no dev
 * server.
 *
 * Like npm, it starts a child in the same process group: the child holds a
 * port, as `next dev` does. The parent writes "<port>" on one line when the
 * child listens. A stop of the parent alone leaves the child running. A stop
 * of the whole process group stops both.
 *
 * With the argument "leader-exits", the parent exits by itself after the
 * child listens, and the child runs on in the group.
 *
 * With the argument "wait-ignore-term", the child ignores SIGTERM, so only
 * SIGKILL stops it. The parent does not ignore SIGTERM.
 *
 * When the child exits, for example because it cannot listen, the parent
 * exits too. So a failed start leaves no process in the group.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "listener") {
  if (process.argv[3] === "wait-ignore-term") process.on("SIGTERM", () => {});
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    process.stdout.write(`${server.address().port}\n`);
  });
} else {
  const listener = spawn(
    process.execPath,
    [fileURLToPath(new URL("./stub-dev-server.mjs", import.meta.url)), "listener", process.argv[2]],
    {
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  listener.once("exit", (code) => process.exit(code ?? 1));
  if (process.argv[2] === "leader-exits") {
    listener.stdout.once("data", (chunk) => process.stdout.write(chunk, () => process.exit(0)));
  } else {
    listener.stdout.pipe(process.stdout);
    setInterval(() => {}, 1000);
  }
}
