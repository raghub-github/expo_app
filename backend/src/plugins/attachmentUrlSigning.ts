/**
 * Adds a signature to private attachment proxy URLs in JSON responses.
 *
 * GET /v1/attachments/proxy serves private objects (rider documents, merchant KYC, delivery
 * proofs) only with a signature. Installed apps load whatever URL the API hands them, so the API
 * signs those URLs on the way out — but only for a caller allowed to see that object (see
 * mayReceiveSignedAttachmentUrl): a URL can reach a response from text a user typed.
 *
 * Registered before responseCompression: after it, the body is compressed bytes.
 */
import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { signAttachmentUrlsInText, type AttachmentRequester } from "../lib/attachment-access-policy.js";
import { attachmentSigningKey } from "../lib/attachment-signing-key.js";

const JSON_TYPE = /\bjson\b/i;
const MARKER = "attachments/proxy?";

export function signAttachmentUrlsInPayload(
  request: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
  nowMs: number = Date.now(),
): unknown {
  if (typeof payload !== "string" && !Buffer.isBuffer(payload)) return payload; // streams, null
  if (reply.getHeader("content-encoding")) return payload;
  if (!JSON_TYPE.test(String(reply.getHeader("content-type") ?? ""))) return payload;
  const text = typeof payload === "string" ? payload : payload.toString("utf8");
  if (!text.includes(MARKER)) return payload;
  const signingKey = attachmentSigningKey();
  if (!signingKey) return payload;
  const requester: AttachmentRequester = request.auth
    ? { role: request.auth.role, sub: request.auth.sub }
    : null;
  const signed = signAttachmentUrlsInText(text, signingKey, requester, nowMs);
  if (signed === text) return payload;
  reply.removeHeader("content-length");
  return signed;
}

async function attachmentUrlSigningPlugin(app: FastifyInstance) {
  app.addHook("onSend", async (request, reply, payload) => {
    try {
      return signAttachmentUrlsInPayload(request, reply, payload);
    } catch (err) {
      request.log.warn({ err }, "attachment_url_signing_failed");
      return payload; // never fail a response because signing failed
    }
  });
}

export const attachmentUrlSigning = fp(attachmentUrlSigningPlugin, { name: "attachmentUrlSigning" });
