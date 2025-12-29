# Claude Code Dynamic Tools Bug Reproduction

## Summary

Claude Code does not respond to `notifications/tools/list_changed` MCP notifications. When an MCP server dynamically enables/disables tools and sends the notification, Claude Code does not update its tool list.

## MCP Specification Reference

According to the [MCP Tools Specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools):

> Servers that support tools MUST declare the tools capability. `listChanged` indicates whether the server will emit notifications when the list of available tools changes.

The capability is declared as:
```json
{
  "capabilities": {
    "tools": {
      "listChanged": true
    }
  }
}
```

> When the list of available tools changes, servers that declared the `listChanged` capability SHOULD send a notification.

The notification format is:
```json
{
  "jsonrpc": "2.0",
  "method": "notifications/tools/list_changed"
}
```

**Upon receiving this notification, clients are expected to re-fetch the tool list via `tools/list`.**

See also: [GitHub Discussion #76 - Using notifications/tools/list_changed](https://github.com/orgs/modelcontextprotocol/discussions/76)

## Expected Behavior

1. MCP server sends `notifications/tools/list_changed` notification
2. Claude Code re-fetches the tool list via `tools/list`
3. Claude Code sees the newly enabled/disabled tools

## Actual Behavior

1. MCP server sends `notifications/tools/list_changed` notification
2. Claude Code ignores the notification
3. Claude Code's tool list remains unchanged from initial connection

## Reproduction Steps

### 1. Install dependencies

```bash
cd dynamic-tools-repro
bun install
```

### 2. Start the MCP server

```bash
bun start
```

The server runs on `http://localhost:3002/mcp`

### 3. Start Claude Code in this directory

In a new terminal:

```bash
cd dynamic-tools-repro
claude
```

### 4. Test the dynamic tools

Ask Claude to:

1. **Check initial status:**
   > "Call get_status to see the current server state"

   Expected: Shows `secretToolEnabled: false`

2. **Enable the secret tool:**
   > "Call toggle_secret_tool with enable=true"

   Expected: Server sends `notifications/tools/list_changed`

   Check server logs - you should see:
   ```
   Enabling secret_tool
   Secret tool toggled: false -> true
   isConnected: true
   ```

3. **Try to use the secret tool:**
   > "Now call secret_tool"

   **Expected (if working):** Claude calls `secret_tool` successfully

   **Actual:** Claude says it doesn't have access to `secret_tool` or doesn't see it in available tools

## Server Architecture

The server has 3 tools:

| Tool | Initially Available | Description |
|------|---------------------|-------------|
| `get_status` | Yes | Shows current state |
| `toggle_secret_tool` | Yes | Enables/disables secret_tool |
| `secret_tool` | **No** (disabled) | Only visible after enabling |

When `toggle_secret_tool(enable=true)` is called:
1. `secret_tool` is enabled via the MCP SDK's `handle.enable()` method
2. The SDK automatically sends `notifications/tools/list_changed`
3. Server logs confirm `isConnected: true`

## Technical Details

The MCP SDK's tool registration returns a handle with `enable()` and `disable()` methods:

```typescript
const handle = server.registerTool("secret_tool", { ... }, callback);
handle.disable(); // Tool is hidden
handle.enable();  // Tool is visible, sends notification
```

The `enable()` method internally calls:
```typescript
update({ enabled: true }) → this.sendToolListChanged()
```

Which sends:
```json
{ "method": "notifications/tools/list_changed" }
```

## Files

- `server.ts` - Minimal MCP server demonstrating the issue
- `package.json` - Dependencies
- `.mcp.json` - Claude Code MCP configuration
- `README.md` - This file

## Testing Results

### What we tested (from a separate Claude Code session):

1. Started the MCP server on port 3002
2. Claude Code session was running in the same directory with `.mcp.json` configured
3. Used curl to manually call `toggle_secret_tool(enable=true)`
4. Server logs confirmed:
   - `Enabling secret_tool`
   - `isConnected: true`
   - Notification sent successfully

### Result:

Claude Code **did not** pick up the newly enabled `secret_tool`. The Claude instance reported:
> "I don't have any tools from the dynamic-tools-repro MCP server available to me"

This confirms that Claude Code:
1. Does not respond to `notifications/tools/list_changed` notifications
2. Does not re-fetch the tool list when tools are dynamically enabled/disabled

## Environment

- Claude Code version: 2.0.62
- MCP SDK version: 1.25.1
- Runtime: Bun 1.3.5
- OS: macOS

## Related

- MCP specification for dynamic tool lists: https://modelcontextprotocol.io/specification/2025-06-18/server/tools
- GitHub Discussion #76 - Using notifications/tools/list_changed: https://github.com/orgs/modelcontextprotocol/discussions/76

Note from GitHub Discussion #76:
> "Claude Desktop doesn't support `notifications/tools/list_changed` at the moment."

This appears to also apply to Claude Code.
