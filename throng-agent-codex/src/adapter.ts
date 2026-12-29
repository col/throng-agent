import { createA2AServer, type AgentConfig, type ServerHandle as CodexServerHandle } from "a2a-codex";
import type { AgentInput, AgentResult, EngineAdapter, Env, Manifest, ServerHandle } from "@throng/agent-core";
import { applyAuth, log } from "@throng/agent-core";
import { buildAgentConfig } from "./config/build.js";
import {
  assertNoCodexCredentialOnDisk,
  CODEX_AUTH_ALSO_SCRUB,
  CODEX_AUTH_SCHEMES,
} from "./config/credentials.js";
import { validateCodexAgent, type ResolvedCodexAgent } from "./manifest/codex-agent.js";

export class CodexEngineAdapter
  implements EngineAdapter<ResolvedCodexAgent, Required<AgentConfig>>
{
  validateAgent(input: AgentInput, env: Env): AgentResult<ResolvedCodexAgent> {
    return validateCodexAgent(input, env);
  }

  injectCredentials(manifest: Manifest<ResolvedCodexAgent>): void {
    assertNoCodexCredentialOnDisk();
    applyAuth(manifest.agent.auth, CODEX_AUTH_SCHEMES, CODEX_AUTH_ALSO_SCRUB);
    if (manifest.agent.auth === null) {
      log.warn(
        "no credential resolved from agent.auth or the environment; agent requests will fail unless another auth path is configured",
      );
    }
  }

  buildAgentConfig(
    manifest: Manifest<ResolvedCodexAgent>,
    workingDirectory: string,
    additionalDirectories?: string[],
  ): Required<AgentConfig> {
    return buildAgentConfig(manifest, workingDirectory, additionalDirectories);
  }

  async createA2AServer(config: Required<AgentConfig>): Promise<ServerHandle> {
    // Core's generic boot log can't know about the codex knobs; surface them
    // here so operators keep the visibility they'd expect. Values only —
    // `developerInstructions` and anything credential-shaped stay out (only the
    // instructions' length is logged).
    log.info("starting Codex A2A server", {
      sandboxMode: config.codex?.sandboxMode,
      approvalPolicy: config.codex?.approvalPolicy,
      webSearchMode: config.codex?.webSearchMode,
      modelReasoningEffort: config.codex?.configOverrides?.model_reasoning_effort,
      interactions: config.interactions?.mode,
      developerInstructionsChars: config.codex?.developerInstructions?.length ?? 0,
    });
    const handle: CodexServerHandle = await createA2AServer(config);
    return handle;
  }
}
