# Claufari in the Claude desktop app

28 Nov 2026. Asked for by Colin: "hook up the MCP where we can use Claufari as an MCP the
same way that we use it from Claude in Chrome", as Locust is reachable from Claude.

## Approaches

1. **A remote connector through a relay**, as Locust has (`app.locust.lol`). Works from the
   phone and the web. Rejected for Claufari: every page Claude reads in a signed-in Safari
   would pass through a server, and it opens a way in from the internet.
2. **An entry in the Claude app's `claude_desktop_config.json`.** Local, but it means editing
   another app's settings file and restarting it.
3. **An extension bundle (`.mcpb`)** (chosen). The Claude app's own install flow: a file,
   a dialog, an Install button the person presses. Measured: Claude desktop 7.37095.0 reads
   manifests up to version 0.4 and has node servers; the manifest here follows the 0.3 spec
   in modelcontextprotocol/mcpb.

Since 25 Dec 2026 the bundle also works without the installed app: see [quick-start.md](quick-start.md).
The rest of this page is as it was written.

## What was built

- `bundle/manifest.json` and `bundle/server/index.js`. The launcher holds no tools: it
  requires the installed app's `server/mcp-server.js` (`~/Applications`, then
  `/Applications`), so there is one server version on the Mac. Without the app it is a tiny
  MCP server with one tool, `safari_status`, that gives the install line.
- `scripts/build-bundle.sh` makes `Claufari.mcpb` with the version and tool list of the
  tree; `scripts/build-app.sh` puts it in the app's Resources.
- `claufari setup`, step 7: when the Claude app is on the Mac, offers to open the bundle in
  it. The Install button is Claude's and stays the person's click.

## Not checked when this was written

Installing the bundle in the Claude app and calling a tool from a chat there: it needs the
person's click. In particular, how the Claude app starts node servers (its own runtime or
the system's) decides which program ends up running the bridge.
