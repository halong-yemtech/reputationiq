"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  discardDeadLetterSchema,
  fieldErrors,
  requestSelfTestSchema,
  resetCircuitBreakerSchema,
  retryDeadLetterSchema,
  setAutomationControlSchema,
  updateExceptionStatusSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Control Centre mutations. Each validates input, then calls a SECURITY
 * DEFINER RPC as the signed-in user; the RPC enforces permissions, writes the
 * audit log and publishes the domain event in the same transaction.
 */

export async function setAutomationControl(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = setAutomationControlSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser("set_automation_control", {
    p_organisation_id: v.organisationId,
    p_control_key: v.controlKey,
    p_paused: v.paused,
    p_reason: v.reason ?? null,
  });
  if (result.ok) refresh();
  return result;
}

export async function requestSelfTest(input: unknown): Promise<ActionResult<string>> {
  const parsed = requestSelfTestSchema.safeParse(input);
  if (!parsed.success) return fail("Simulated failures must be between 0 and 5.", fieldErrors(parsed.error));
  const result = await callAsUser<string>("request_pipeline_self_test", {
    p_organisation_id: parsed.data.organisationId,
    p_simulated_failures: parsed.data.simulatedFailures,
  });
  if (result.ok) refresh();
  return result;
}

export async function retryDeadLetter(input: unknown): Promise<ActionResult<string>> {
  const parsed = retryDeadLetterSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<string>("retry_dead_letter", {
    p_dead_letter_id: parsed.data.deadLetterId,
    p_note: parsed.data.note || null,
  });
  if (result.ok) refresh();
  return result;
}

export async function discardDeadLetter(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = discardDeadLetterSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("discard_dead_letter", {
    p_dead_letter_id: parsed.data.deadLetterId,
    p_note: parsed.data.note,
  });
  if (result.ok) refresh();
  return result;
}

export async function resetCircuitBreaker(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = resetCircuitBreakerSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("reset_circuit_breaker", {
    p_organisation_id: parsed.data.organisationId,
    p_dependency_key: parsed.data.dependencyKey,
    p_note: parsed.data.note,
  });
  if (result.ok) refresh();
  return result;
}

export async function updateExceptionStatus(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = updateExceptionStatusSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("update_exception_status", {
    p_exception_id: parsed.data.exceptionId,
    p_status: parsed.data.status,
    p_note: parsed.data.note || null,
  });
  if (result.ok) refresh();
  return result;
}
