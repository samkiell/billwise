import { z } from "zod";
import { AGENT_SYSTEM_PROMPT, agentUserMessage } from "@/prompts";
import { getModelClient, inputHash, parseJsonLoose } from "./model";
import type { ModelProposal } from "./policy";

const proposalSchema = z.object({
  outcome: z.enum(["create_intent", "flag", "ignore", "update_bill"]),
  risk_flags: z.array(z.string()).default([]),
  reason: z.string().default(""),
  owner_message: z.string().nullable().default(null),
});

export type ProposalResult = {
  proposal: ModelProposal | null;
  model: string | null;
  inputHash?: string;
  error?: string;
};

/**
 * Ask the model for a proposal. It sees facts only, never tools. A missing key, a model error
 * or invalid JSON gives no proposal, and policy decides alone (it is already the strictest view).
 */
export async function proposeOutcome(input: Parameters<typeof agentUserMessage>[0]): Promise<ProposalResult> {
  const client = getModelClient();
  if (!client) return { proposal: null, model: null };
  const user = agentUserMessage(input);
  const hash = inputHash(AGENT_SYSTEM_PROMPT, user);
  try {
    const raw = await client.complete({ system: AGENT_SYSTEM_PROMPT, user, json: true, maxTokens: 400 });
    const parsed = proposalSchema.safeParse(parseJsonLoose(raw));
    if (!parsed.success) {
      // Invalid output is treated as the strictest proposal: flag.
      return {
        proposal: { outcome: "flag", risk_flags: [], reason: "model output invalid", owner_message: null },
        model: client.name,
        inputHash: hash,
        error: "schema_invalid",
      };
    }
    return { proposal: parsed.data, model: client.name, inputHash: hash };
  } catch (err) {
    return { proposal: null, model: client.name, inputHash: hash, error: err instanceof Error ? err.message : String(err) };
  }
}
