export { startControlServer, buildServer, createControlApp, defaultBootDeps } from "./control/server.js";
export {
  TaskRun,
  resolveWorkingDirectory,
  projectEnv,
  RESERVED_ENV_KEYS,
  type BootDeps,
  type BootAcceptance,
  type InitialiseResult,
  type PrepareResult,
} from "./task-run.js";
export { Lifecycle, type LifecycleState, type StatusView, type FailureDetail } from "./lifecycle.js";
export { validate, validatePrepare } from "./manifest/validate.js";
export {
  splitAgentBlock,
  INTERACTION_MODES,
  type AgentInput,
  type InteractionsConfig,
  type InteractionMode,
} from "./manifest/agent-block.js";
export {
  resolveAuth,
  applyAuth,
  type AuthScheme,
  type ResolvedAuth,
  type AuthResolution,
} from "./manifest/auth.js";
export type {
  RepoSpec,
  FieldError,
  WorkspaceManifest,
  BaseManifest,
  Manifest,
  ValidateResult,
  PrepareValidateResult,
  UserIdentity,
  CredentialsConfig,
  McpHttpServer,
  McpProxy,
} from "./manifest/types.js";
export type { EngineAdapter, ServerHandle, AgentResult, AdapterRegistry } from "./engine/adapter.js";
export { homeDir, type Env } from "./env.js";
export { clone, checkout, syncOrClone, type GitResult } from "./bootstrap/git.js";
export {
  runSetupCommands,
  describeSetupFailure,
  redactTokens,
  redactSecrets,
  type SetupOptions,
  type SetupResult,
} from "./bootstrap/setup.js";
export { injectGitIdentity } from "./bootstrap/git-identity.js";
export {
  writeCredentialConfig,
  deleteCredentialConfig,
  credsCachePath,
  CONFIG_PATH,
} from "./creds/config.js";
export { checkInitToken } from "./control/init-token.js";
export { log } from "./log.js";
export { startMcpProxy, McpCredentialError, type McpProxyHandle } from "./mcp-proxy/index.js";
