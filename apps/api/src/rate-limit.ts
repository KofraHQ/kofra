import type { RateLimitPluginOptions } from "@fastify/rate-limit";
import { HttpError } from "./http.js";

/**
 * Options for registering @fastify/rate-limit in a route scope. Limits are per address, kept in memory by each
 * server process, and only apply to routes that set `config.rateLimit`.
 */
export function limiterOptions(message = "Too many requests from this address. Try again in a minute."): RateLimitPluginOptions {
  return { global: false, errorResponseBuilder: () => new HttpError(429, message) };
}
