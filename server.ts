/**
 * Minimal MCP Server to reproduce dynamic tool list change issue
 *
 * This server demonstrates that Claude Code does not respond to
 * `notifications/tools/list_changed` notifications.
 *
 * MCP Specification Reference:
 * https://modelcontextprotocol.io/specification/2025-06-18/server/tools
 *
 * Per the spec:
 * - Servers declare `tools.listChanged: true` capability
 * - When tools change, servers send `notifications/tools/list_changed`
 * - Clients SHOULD re-fetch tools via `tools/list` upon receiving the notification
 *
 * The server has:
 * - `get_status`: Always available, shows current state
 * - `toggle_secret_tool`: Always available, enables/disables the secret tool
 * - `secret_tool`: Starts DISABLED, can be enabled via toggle_secret_tool
 *
 * Expected behavior: After calling toggle_secret_tool to enable,
 * Claude Code should see secret_tool in its available tools.
 *
 * Actual behavior: Claude Code never sees secret_tool even after
 * the notification is sent.
 *
 * Related: https://github.com/orgs/modelcontextprotocol/discussions/76
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { z } from "zod";
import { randomUUID } from "node:crypto";

const PORT = 3002;

// Track state
let secretToolEnabled = false;
let secretToolHandle: { enable: () => void; disable: () => void } | null = null;

// Store sessions for multi-client support
const sessions = new Map<string, { transport: StreamableHTTPServerTransport; server: McpServer }>();

function log(message: string, data?: unknown) {
  const timestamp = new Date().toISOString();
  console.error(`[${timestamp}] ${message}`, data !== undefined ? JSON.stringify(data) : "");
}

async function createSession(): Promise<{ sessionId: string; transport: StreamableHTTPServerTransport; server: McpServer }> {
  const sessionId = randomUUID();

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => sessionId,
    enableJsonResponse: true,
  });

  const server = new McpServer({
    name: "dynamic-tools-repro",
    version: "1.0.0",
  }, {
    capabilities: {
      tools: {
        listChanged: true,  // Enable dynamic tool registration
      },
    },
  });

  // Tool 1: Get current status (always available)
  server.registerTool("get_status", {
    description: "Get the current status of the server, including whether the secret tool is enabled",
  }, async () => {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          secretToolEnabled,
          message: secretToolEnabled
            ? "Secret tool is ENABLED. You should be able to call 'secret_tool' now."
            : "Secret tool is DISABLED. Call 'toggle_secret_tool' with enable=true to enable it."
        }, null, 2)
      }]
    };
  });

  // Tool 2: Toggle the secret tool (always available)
  server.registerTool("toggle_secret_tool", {
    description: "Enable or disable the secret tool. After enabling, the secret_tool should appear in your available tools.",
    inputSchema: {
      enable: z.boolean().describe("Set to true to enable the secret tool, false to disable it"),
    },
  }, async (args: { enable: boolean }) => {
    const wasEnabled = secretToolEnabled;
    secretToolEnabled = args.enable;

    if (secretToolHandle) {
      if (args.enable) {
        log("Enabling secret_tool");
        secretToolHandle.enable();
      } else {
        log("Disabling secret_tool");
        secretToolHandle.disable();
      }
    }

    // The SDK's enable/disable should send the notification automatically,
    // but we also log to confirm the notification is being sent
    log(`Secret tool toggled: ${wasEnabled} -> ${secretToolEnabled}`);
    log(`isConnected: ${server.isConnected()}`);

    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          previousState: wasEnabled,
          newState: secretToolEnabled,
          message: secretToolEnabled
            ? "Secret tool is now ENABLED. The server has sent a tools/list_changed notification. You should now be able to call 'secret_tool'. Try calling get_status or listing your available tools to verify."
            : "Secret tool is now DISABLED. The server has sent a tools/list_changed notification."
        }, null, 2)
      }]
    };
  });

  // Tool 3: The secret tool (starts DISABLED)
  secretToolHandle = server.registerTool("secret_tool", {
    description: "This is the secret tool! It only appears when enabled via toggle_secret_tool. If you can call this, dynamic tool registration is working!",
    inputSchema: {
      message: z.string().optional().describe("An optional message to echo back"),
    },
  }, async (args: { message?: string }) => {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          success: true,
          message: "Congratulations! You successfully called the secret tool!",
          echo: args.message || "(no message provided)",
          note: "This proves that dynamic tool registration is working correctly."
        }, null, 2)
      }]
    };
  });

  // Start with secret tool disabled
  secretToolHandle.disable();
  log("Secret tool registered but disabled");

  await server.connect(transport);
  sessions.set(sessionId, { transport, server });

  log(`Created session: ${sessionId}`);
  return { sessionId, transport, server };
}

async function main() {
  log("Starting dynamic-tools-repro MCP server...");

  const httpServer = createServer(async (req, res) => {
    // CORS headers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://localhost:${PORT}`);
    if (url.pathname !== "/mcp") {
      res.writeHead(404);
      res.end(JSON.stringify({ error: "Use /mcp endpoint" }));
      return;
    }

    // Parse body
    let body: unknown;
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const bodyStr = Buffer.concat(chunks).toString("utf-8");
      if (bodyStr) {
        try {
          body = JSON.parse(bodyStr);
        } catch {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid JSON" }));
          return;
        }
      }
    }

    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const isInitialize = body && typeof body === "object" && "method" in body && (body as any).method === "initialize";

    if (isInitialize) {
      const session = await createSession();
      (req.headers as Record<string, string>)["mcp-session-id"] = session.sessionId;
      await session.transport.handleRequest(req, res, body);
    } else if (sessionId && sessions.has(sessionId)) {
      const session = sessions.get(sessionId)!;
      await session.transport.handleRequest(req, res, body);
    } else {
      res.writeHead(400);
      res.end(JSON.stringify({ error: "Missing or invalid session. Send initialize request first." }));
    }
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    log(`Server listening on http://0.0.0.0:${PORT}/mcp`);
    console.log(`\n${"=".repeat(60)}`);
    console.log("Dynamic Tools Reproduction Server");
    console.log("=".repeat(60));
    console.log(`\nServer is running at: http://localhost:${PORT}/mcp\n`);
    console.log("To test:");
    console.log("1. Configure Claude Code to use this MCP server");
    console.log("2. Call 'get_status' to see current state");
    console.log("3. Call 'toggle_secret_tool' with enable=true");
    console.log("4. Try to call 'secret_tool' - if it works, dynamic tools work!");
    console.log("\n" + "=".repeat(60) + "\n");
  });
}

main().catch(console.error);
