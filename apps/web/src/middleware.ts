import { defineMiddleware } from "astro:middleware";
import { env as workerEnv } from "cloudflare:workers";
import { createAuth, createDb, createLogger, newRequestId } from "@quickspense/domain";

const PUBLIC_PATHS = [
  "/",
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/auth/error",
  "/pay",
  "/api/auth",
  "/api/invoices/public",
];
const STRIPE_CONNECT_CALLBACK_PATH = "/api/integrations/stripe/callback";
const EXACT_PUBLIC_PATHS = [
  "/_actions/invoice.pay",
  "/_actions/invoice.pay/",
  "/api/webhooks/stripe",
  "/api/webhooks/stripe-connect",
];

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;

  // Static assets are served by the asset binding, skip auth + logging
  if (pathname.startsWith("/_astro/") || pathname === "/favicon.ico") {
    return next();
  }

  // Set up per-request logger. User context is attached once we identify the user.
  const requestId = newRequestId();
  context.locals.requestId = requestId;
  context.locals.logger = createLogger({
    service: "web",
    requestId,
    path: pathname.replace(/^(\/pay|\/api\/invoices\/public)\/[^/]+/, "$1/[token]"),
    method: context.request.method,
  });

  const env = workerEnv as QuickspenseWebEnv;
  context.locals.cloudflare = { env };
  // BETTER_AUTH_URL must be set per-environment:
  //   - .dev.vars: http://localhost:4321
  //   - cloudflare.config.ts: the production or branch Preview origin
  // Falls back to request origin if unset.
  const baseURL = env.BETTER_AUTH_URL || context.url.origin;
  if (
    env.ENVIRONMENT === "preview" &&
    context.request.method === "GET" &&
    (pathname === "/login" || pathname === "/register") &&
    context.url.origin !== baseURL
  ) {
    return context.redirect(`${baseURL}${pathname}${context.url.search}`);
  }

  const db = createDb(env.DB);

  // Build the email sender from the Cloudflare EMAIL binding (if available).
  // Under `astro dev` the EMAIL binding is undefined; password reset emails
  // will be skipped but the flow won't crash.
  const emailBinding = env.EMAIL;
  const sendEmail = emailBinding
    ? async (to: string, subject: string, html: string) => {
        await emailBinding.send({
          to,
          from: {
            email: env.EMAIL_FROM_ADDRESS,
            name: env.EMAIL_FROM_NAME,
          },
          subject,
          html,
        });
      }
    : undefined;

  const auth = createAuth(db, {
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: baseURL,
    sendEmail,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
  });

  // Attach auth instance to locals so API routes can reuse it
  context.locals.auth = auth;

  // Validate session via Better Auth
  try {
    const session = await auth.api.getSession({
      headers: context.request.headers,
    });

    if (session) {
      context.locals.user = {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
      };
      context.locals.session = {
        id: session.session.id,
        token: session.session.token,
        expiresAt: session.session.expiresAt,
      };
      context.locals.logger = context.locals.logger.child({
        userId: session.user.id,
      });
    }
  } catch (e) {
    context.locals.logger.error("Session validation error", { error: e });
  }

  // Protect non-public routes
  if (
    !context.locals.user &&
    !PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/")) &&
    !EXACT_PUBLIC_PATHS.includes(pathname) &&
    pathname !== STRIPE_CONNECT_CALLBACK_PATH
  ) {
    if (pathname.startsWith("/api/") || pathname.startsWith("/_actions/")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }
    return context.redirect("/login");
  }

  return next();
});
