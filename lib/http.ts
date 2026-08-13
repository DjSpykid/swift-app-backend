import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { env } from "./env";

export function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = env.CORS_ALLOWED_ORIGINS;
  const list = allowed.split(",").map((s) => s.trim()).filter(Boolean);
  const allowOrigin =
    allowed === "*" ? "*" : origin && list.includes(origin) ? origin : list[0] || "*";

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function json<T>(body: T, init: { status?: number; origin?: string | null; headers?: Record<string, string> } = {}) {
  return NextResponse.json(body, {
    status: init.status ?? 200,
    headers: { ...corsHeaders(init.origin ?? null), ...(init.headers ?? {}) },
  });
}

export function errorResponse(
  message: string,
  status: number,
  opts: { code?: string; origin?: string | null; headers?: Record<string, string> } = {}
) {
  return json(
    { error: { message, ...(opts.code ? { code: opts.code } : {}) } },
    { status, origin: opts.origin, headers: opts.headers }
  );
}

/** Shared OPTIONS handler for CORS preflight. */
export function preflight(req: Request) {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(req.headers.get("origin")),
  });
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly extra?: Record<string, unknown>
  ) {
    super(message);
  }
}

/**
 * Reads the JSON body without validating it.
 *
 * A request body can only be consumed once, so a handler that needs to validate
 * in stages — the PIN before everything else, say — reads it here and runs
 * `validate()` against the result as many times as it needs.
 */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ApiError("We couldn't read that request. Please try again.", 400, "INVALID_JSON");
  }
}

/** Validates an already-parsed value, throwing an ApiError the client can display. */
export function validate<T>(raw: unknown, schema: ZodType<T>): T {
  try {
    return schema.parse(raw);
  } catch (err) {
    if (err instanceof ZodError) {
      // Surface the first message — the mobile app shows it verbatim.
      throw new ApiError(err.issues[0]?.message ?? "Please check the details you entered.", 400, "VALIDATION_ERROR");
    }
    throw err;
  }
}

/** Parses + validates a JSON body in one step. The common case. */
export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  return validate(await readJson(req), schema);
}

/**
 * Wraps a route handler so thrown ApiErrors become clean JSON responses and
 * anything unexpected becomes a generic 500 (never a stack trace to the client).
 */
export function withErrorHandling<Ctx = unknown>(
  handler: (req: Request, ctx: Ctx) => Promise<Response>
): (req: Request, ctx: Ctx) => Promise<Response> {
  return async (req, ctx) => {
    const origin = req.headers.get("origin");
    try {
      return await handler(req, ctx);
    } catch (err) {
      if (err instanceof ApiError) {
        return json(
          { error: { message: err.message, ...(err.code ? { code: err.code } : {}) }, ...(err.extra ?? {}) },
          { status: err.status, origin }
        );
      }
      console.error("[api] unhandled error:", err);
      return errorResponse("Something went wrong on our end. Please try again.", 500, {
        code: "INTERNAL_ERROR",
        origin,
      });
    }
  };
}
