// Dev verification: drives the running desktop renderer over the Chrome DevTools Protocol
// (requires launching Electron with --remote-debugging-port=9333). Evaluates one expression
// passed as argv[2] in the renderer and prints the JSON result.
const port = process.env.CDP_PORT ?? "9333";
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page");
if (!page) throw new Error("No renderer page found");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
ws.send(
  JSON.stringify({
    id: 1,
    method: "Runtime.evaluate",
    params: { expression: process.argv[2], awaitPromise: true, returnByValue: true },
  }),
);
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id !== 1) return;
  console.log(JSON.stringify(msg.result?.result?.value ?? msg.result ?? msg.error, null, 2));
  ws.close();
});
