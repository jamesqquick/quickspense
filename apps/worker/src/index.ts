import { createMcpHandler } from "agents/mcp";
import { createDb, createLogger, newRequestId, createAuth, expenses } from "@quickspense/domain";
import { z } from "zod";
import { createServer } from "./mcp/server.js";
import type { ExpenseStatusDO } from "./expense-status.js";

export { ExpenseProcessingWorkflow } from "./workflow.js";
export { ExpenseStatusDO } from "./expense-status.js";

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  AI: Ai;
  EXPENSE_WORKFLOW: Workflow;
  EXPENSE_STATUS_DO: DurableObjectNamespace<ExpenseStatusDO>;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
}

const workflowTriggerSchema = z.object({
  expenseId: z.string().min(1).max(100),
  userId: z.string().min(1).max(100),
  workflowId: z.uuid().optional(),
});

export default {
  async scheduled(_controller: ScheduledController, env: Env) {
    await expenses.sweepExpenseReceiptDeletions(createDb(env.DB), env.BUCKET);
  },
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const requestId = newRequestId();
    const logger = createLogger({
      service: "worker",
      requestId,
      path: url.pathname,
      method: request.method,
    });

    const db = createDb(env.DB);

    // WebSocket upgrade route for real-time expense status updates.
    const wsMatch = url.pathname.match(/^\/ws\/expense\/([a-zA-Z0-9_-]+)$/);
    if (wsMatch) {
      const expenseId = wsMatch[1];
      const upgradeHeader = request.headers.get("Upgrade");
      if (upgradeHeader !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }

      logger.info("WebSocket upgrade request", { expenseId });
      const id = env.EXPENSE_STATUS_DO.idFromName(expenseId);
      const stub = env.EXPENSE_STATUS_DO.get(id);
      return stub.fetch(request);
    }

    // Workflow trigger endpoint (called via Service Binding from web app).
    if (url.pathname === "/workflow/trigger" && request.method === "POST") {
      // The service binding uses https://worker; the direct URL is for local dev.
      if (url.origin !== "https://worker" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        return new Response("Not found", { status: 404 });
      }
      const parsed = workflowTriggerSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
      const { expenseId, userId, workflowId } = parsed.data;
      try {
        logger.info("Workflow trigger received", { expenseId, userId });
        const instance = await env.EXPENSE_WORKFLOW.create({
          id: workflowId,
          params: { expenseId, userId },
        });
        logger.info("Workflow instance created", {
          expenseId,
          userId,
          workflowId: instance.id,
        });
        return Response.json({ workflowId: instance.id });
      } catch (e) {
        if (workflowId && e instanceof Error && e.message.includes("(instance.already_exists)")) {
          return Response.json({ workflowId });
        }
        logger.error("Workflow trigger error", { error: e });
        return Response.json(
          { error: "Failed to trigger workflow" },
          { status: 500 },
        );
      }
    }

    if (url.pathname.startsWith("/mcp")) {
      const authHeader = request.headers.get("Authorization");
      if (!authHeader?.startsWith("Bearer ")) {
        logger.warn("MCP request unauthorized");
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }

      const rawToken = authHeader.slice(7);

      const auth = createAuth(db, {
        BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
        BETTER_AUTH_URL: env.BETTER_AUTH_URL || url.origin,
      });

      let result;
      try {
        result = await auth.api.verifyApiKey({
          body: { key: rawToken },
        });
      } catch (e) {
        logger.warn("API key verification failed", { error: e });
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (!result.valid || !result.key) {
        logger.warn("MCP request unauthorized");
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }

      const userId = result.key.referenceId;
      if (!userId) {
        logger.warn("MCP API key has no referenceId");
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }

      logger.info("MCP request authorized", { userId });

      const server = createServer(env, db, userId);
      const handler = createMcpHandler(server, { route: "/mcp" });
      return handler(request, env, ctx);
    }

    return new Response("Quickspense Worker", { status: 200 });
  },
};
