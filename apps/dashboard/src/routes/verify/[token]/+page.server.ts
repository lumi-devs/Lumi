import { fail } from "@sveltejs/kit";
import { consumeRateLimit } from "#lib/server/rateLimit.js";
import {
  completeVerification,
  fetchVerificationRenderer,
} from "#lib/server/rpc.js";
import type { Actions, PageServerLoad } from "./$types";

const FailureMessages: Record<string, string> = {
  invalid_token: "This verification link is not valid.",
  token_expired: "This verification link expired. Ask staff for a new one.",
  token_used: "This verification link was already used.",
  token_already_claimed: "Someone already completed this verification.",
  captcha_expired: "The question expired. Reload the page for a new one.",
  captcha_invalid: "That answer did not match. Reload the page and try again.",
  answer_invalid: "That answer did not match. Reload the page and try again.",
  verification_unavailable:
    "Web verification is not available for this server right now.",
  role_grant_failed:
    "The server could not give you the verified role. Ask staff to check the role hierarchy.",
};

export const load: PageServerLoad = async ({ params, getClientAddress }) => {
  const token = params.token ?? "";
  if (
    !(await consumeRateLimit("verify-load", getClientAddress(), 20, 600))
  ) {
    return { token, renderer: null, rpcError: "Too many requests. Wait a few minutes and reload." };
  }
  const result = await fetchVerificationRenderer(token);
  if (!result.ok) {
    return { token, renderer: null, rpcError: result.error };
  }
  return { token, renderer: result.data, rpcError: null };
};

export const actions: Actions = {
  default: async ({ params, request, getClientAddress }) => {
    if (
      !(await consumeRateLimit("verify-submit", getClientAddress(), 20, 600))
    ) {
      return fail(429, {
        error: "Too many attempts. Wait a few minutes and reload the page.",
      });
    }

    const form = await request.formData();
    const nonce = String(form.get("nonce") ?? "");
    const answer = String(form.get("answer") ?? "").trim();
    if (!nonce || !answer) {
      return fail(400, { error: "Enter an answer before submitting." });
    }

    const result = await completeVerification(
      params.token ?? "",
      nonce,
      answer,
    );
    if (!result.ok) {
      return fail(400, {
        error:
          FailureMessages[result.error] ??
          "Verification failed. Reload the page and try again.",
      });
    }

    return {
      success: "You are verified. You can close this page.",
      verifiedRoleId: result.data.verifiedRoleId,
    };
  },
};
