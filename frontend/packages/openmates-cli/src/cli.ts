#!/usr/bin/env node
import type { BuyerAddress } from "./billingAddress.js";
import { runPrivacyCommand, PRIVACY_HELP } from "./privacyCommands.js";
import { memoriesWithProtectionOff } from "./privacyScan.js";
import { taskMutationStore, type TaskMutation } from "./taskMutationDelivery.js";
/*
 * OpenMates CLI command entry.
 *
 * Purpose: provide pair-auth login, chat, app, and settings/memories commands.
 * Architecture: argument router over the OpenMatesClient SDK.
 * Architecture doc: docs/architecture/openmates-cli.md
 * Security: login never prompts for account credentials, only pair PIN.
 * Tests: frontend/packages/openmates-cli/tests/
 */

import {downloadGeneratedFiles, generatedFileOptions, GENERATED_FILE_HELP, fetchGeneratedFile} from "./generatedFiles.js";
import { codexResumeArguments, assertCodexClaimCaller, assertClaudeClaimCaller, currentExternalChatCaller, readCodexThread, taskOwnerConflict, resumeCodexTask } from "./codexConnection.js";
import {
  OpenMatesClient,
  INTEREST_TAG_IDS,
  MATE_NAMES,
  deriveAppUrl,
  type ChatListPage,
  type ChatListItem,
  type ChatRewindResult,
  type DecryptedEmbed,
  type TeamContextOptions,
  type DecryptedMessage,
  type DecryptedMemoryEntry,
  type DailyInspiration,
  type DecryptedNewChatSuggestion,
  type DocsTree,
  type LearningModeContext,
  type LearningModeAgeGroup,
  type LearningModeStatus,
  type SubChatApprovalRequest,
  type ApiKeyListResult,
  type BankTransferOrderDetails,
  type BankTransferStatus,
  type GiftCardBankTransferStatus,
  type TeamBillingSummary,
  type TeamStorageSummary,
  type TeamStorageNotice,
  type TeamRecord,
  type TeamMemberRecord,
  type TopicPreferencesPayload,
  type WorkflowCapability,
  type WorkflowDetail,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowInputSessionResult,
  type WorkflowRunDetail,
  type WorkflowRunContentRetention,
  type WorkflowReturnedOutputReference,
  type WorkflowSummary,
  type ProjectRecord,
  type ProjectReadApprovalRequest,
  type ProjectSourceCapability,
  type ProjectWriteApprovalRequest,
  type ProjectSourceRecord,
  type UserTaskActionInput,
  type UserTaskReorderInput,
  type UserTaskRecord,
  type UserTaskStatus,
  type UserPlanCriterionRecord,
  type UserPlanAssumptionRecord,
  type UserPlanRecord,
  type UserPlanStatus,
  type UserPlanVerificationStatus,
  type WorkspaceHistoryResult,
  type TeamRole,
  type WorkspaceMoveType,
  type DecryptedConnectedAccountForSkill,
  TYPED_MEMORIES_REMOVED_MESSAGE,
} from "./client.js";
import { OpenMates, OpenMatesApiError, type ChatResponse, type EncryptedChatMetadata } from "./sdk.js";
import { WebSocketProtocolError, type PendingTaskUpdateJobFrame, type StreamEvent, type SubChatEvent, type TaskEventFrame } from "./ws.js";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { readActivityHistory } from "./taskActivityHistory.js";
import { TaskDeliveryPending } from "./taskDelivery.js";
import { activityDeliveryStore } from "./taskActivityDelivery.js";
import { existsSync, readFileSync, realpathSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, dirname, join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { arch, platform } from "node:os";
import { parse as parseYaml, parseDocument as parseYamlDocument, stringify as stringifyYaml } from "yaml";
import { buildWorkflowFile, validateWorkflowFile, workflowFileName, WORKFLOW_FILE_MAX_BYTES } from "../../workflowFile.js";
import { persistWorkflowRemoteFile, type WorkflowRemoteFileBinding } from '../../workflowRemoteFile.js';
import { projectFileMutationDigest } from '../../ui/src/utils/projectFileMutationProtocol.js';
import WebSocket from "ws";
import {
  resolveStateDir,
  assertTrustedAccountId,
  loadTrustedAccountId,
  saveTrustedAccountId,
  getCredentialStorageMode,
} from "./storage.js";

import {
  parseMentions,
  resolveWikipediaMentions,
  listMentionOptions,
  type MentionType,
} from "./mentions.js";
import { APP_SKILL_METADATA } from "./generated/appSkills.js";
import { OutputRedactor } from "./outputRedactor.js";
import { embroiderySummary, parseEmbroideryOptions, runDesignEmbroidery } from "./designEmbroidery.js";
import { processFilesAsync, formatEmbedsForMessage } from "./fileEmbed.js";
import type { PreparedEmbed } from "./embedCreator.js";
import type { ShareDuration } from "./shareEncryption.js";
import { handleLocalTranscription } from "./cliAudioTranscription.js";
import { adoptUploadEmbedId, transcribeUploadedAudio, uploadFile, type UploadFileResponse } from "./uploadService.js";
import { createEmbedJsonReferenceBlock, createEmbedRef, createEmbedReferenceBlock, toonEncodeContent } from "./embedCreator.js";
import { prepareUrlEmbeds } from "./urlEmbed.js";
import { renderEmbedPreview, renderEmbedFullscreen } from "./embedRenderers.js";
import { buildCalendarEventFile, sanitizeCalendarFilename } from "../../ui/src/utils/calendarDownload.js";
import { handleServer, printServerHelp, updateCaddyAfterCliUpgrade } from "./server.js";
import {
  buildCodeRunRequestsFromFlags,
  buildCodeRunStreamUrl,
  formatCodeRunFinalStatusOutput,
} from "./codeRunInput.js";
import {
  exportDesignIcon,
  type DesignIconExportFormat,
} from "./designIcons.js";
import {
  assertAccountExportPayloadSafe,
  sanitizeAccountExportManifest,
  writeAccountExportArchive,
} from "./accountExportArchive.js";
import {
  appendCompressionSummary,
  buildAccountImportMessageBatches,
  parseClaudeImportBuffer,
  parseChatGPTImportBuffer,
  parseGenericImportBuffer,
  parseOpenCodeImportBuffer,
  parseOpenMatesImportBuffer,
  type AccountImportSource,
  type ParsedAccountImport,
} from "./accountImport.js";
import {
  getExampleChatConversation,
  listExampleChatsForApp,
  listExampleChatsForSkill,
  listExampleChats,
  searchExampleChats,
  type ExampleChatConversation,
  type ExampleChatSkillListItem,
} from "./exampleChats.js";
import {
  getEmbedFileReferences,
  type ChatFileReference,
} from "../../ui/src/demo_chats/exampleChatFiles";
import { collectChatEmbeds } from "./chatEmbedCollection.js";
import { createUniqueNamer, fetchEmbedFile, listEmbedFiles, type EmbedFileEntry } from "./embedFileDownload.js";
import {
  formatInteractiveQuestionAnswer,
  parseInteractiveQuestionBlock,
  toWaitingForUserResult,
  type InteractiveQuestionAnswer,
  type InteractiveQuestionPayload,
  type WaitingForUserResult,
} from "./interactiveQuestions.js";
import { buildAssistantFeedbackDecision } from "./feedback.js";
import { handleBenchmark, printBenchmarkHelp } from "./benchmark.js";
import { defaultModeForStreams, printProgrammaticQuickstart, runTui } from "./tui.js";
import { parseMessageSegments, streamingTextDelta } from "./messageSegments.js";
import { SUPPORT_MESSAGE, SUPPORT_URL, renderSupportInfo } from "./support.js";
import {
  remoteAccessHostingCandidates,
  listRemoteAccessSources,
  resolveRemoteAccessRoots,
  remoteAccessSourceType,
  runRemoteAccessBridge,
  startRemoteAccessSource,
  type LiveRemoteAccessBinding,
} from "./remoteAccess.js";
import { buildProtonWriteWarning, runProtonBridgeConnector } from "./protonBridgeConnector.js";
import { ProjectRequesterError, requestProjectRemoteOperation } from "./projectRequester.js";
import {
  disableRemoteCommandPreset,
  enableRemoteCommandPreset,
  listRemoteCommandPresetGrants,
  renderRemoteCommandReview,
  type DecryptedRemoteCommandEvent,
  type RemoteCommandApprovalChoice,
  type RemoteCommandReview,
} from "./remoteCommandClient.js";
import { loadRemoteCommandPermissions, matchEnabledRemoteCommandPreset, remoteCommandPresetDigest } from "./remoteCommandPermissions.js";
import { inspectRemoteCommandCapability } from "./remoteCommandRuntime.js";
import { ensureRemoteCommandSetup } from "./remoteCommandSetup.js";
import {
  disableRemoteCommandResourceGrant,
  enableRemoteCommandCredentialGrant,
  enableRemoteCommandNetworkGrant,
  enableRemoteCommandWritableGrant,
  listRemoteCommandResourceGrants,
} from "./remoteCommandResourceGrants.js";
import { getCliPackageVersion, savedChannel, buildSelfUpdatePlan, checkSelfUpdateStatus, persistSelfUpdateChannel, pinSelfUpdatePlan, runSelfUpdate } from "./selfUpdate.js";
import { cliOutdatedNotice } from "./cliOutdatedNotice.js";
import { renderOpenMatesAsciiLogo } from "./branding.js";
import {
  buildCreateUserTaskInput,
  buildCreateTaskActivityInput,
  buildBlockUserTaskInput,
  buildUpdateUserTaskInput,
  decryptTaskActivityEntries,
  decryptTaskActivityEntry,
  decryptUserTask,
  decryptUserTasks,
  decryptUserTasksForCli,
  externalChatLookupHash,
  findTask,
  labelHashes as buildLabelHashes,
  normalizeLabels,
  parseExternalChatRef,
  normalizeTaskPriority,
  normalizeTaskStatus,
  parseDueAt,
  renderTaskBoard,
  renderTaskActivityList,
  renderTaskDetail,
  renderTaskList,
  splitCsvFlag,
  taskEditLookupScope,
  taskLookupScopes,
  taskTimestampsToJson,
  workflowProjectionDeleteGuidance,
  type DecryptedUserTask,
  type DecryptedTaskActivityEntry,
  type ExternalChatContext,
  type ExternalChatProvider,
  type TaskCreateOptions,
  type TaskLookupScope,
  type TaskUpdateOptions,
} from "./tasksCli.js";
import {
  buildCreatePlanCriterionInput,
  buildCreatePlanLearningInput,
  buildCreatePlanVerificationInput,
  buildCreateUserPlanInput,
  buildPlanVerificationEvidenceInput,
  buildUpdatePlanLearningInput,
  buildUpdatePlanVerificationInput,
  buildUpdateUserPlanInput,
  assertSafeLearningTaskDraft,
  decryptPlanLearning,
  decryptPlanLearnings,
  decryptUserPlan,
  decryptUserPlans,
  decryptUserPlansForCli,
  finalizedLearningNeedsTaskSafetyScan,
  findPlan,
  findPlanLearning,
  normalizeLearningLevel,
  normalizeLearningStatus,
  normalizeLearningTargetKind,
  normalizeLearningType,
  normalizePlanStatus,
  renderPlanLearningDetail,
  renderPlanLearningList,
  renderPlanDetail,
  renderPlanList,
  type DecryptedPlanLearning,
  type DecryptedUserPlan,
  type PlanProjectKey,
  planKeyFromRecord,
  serializeAssumptionProofInputs,
} from "./plansCli.js";
import { findRecoveryConflicts, projectPlanAssumption, projectPlanRevision, recoveryDocumentSemanticMismatchPaths, recoveryDocumentsSemanticallyEqual, validateWorkRecoveryDocument, writeWorkRecoveryAtomically, type WorkRecoveryDocument } from "./workRecovery.js";
import { decryptWithAesGcmCombined, encryptBytesWithAesGcm, encryptWithAesGcmCombined } from "./crypto.js";
import { buildEncryptedObjectSlugMetadata, objectSlugMatches } from "./objectSlugs.js";
import {
  buildRevolutBusinessConsentUrl,
  exchangeRevolutBusinessAuthorizationCode,
  generateRevolutBusinessCertificate,
  type RevolutBusinessCertificateEnvironment,
} from "./revolutBusinessCertificate.js";

type SignupRequiredResult = {
  status: "signup_required";
  reason: "file_upload_requires_signup";
  signup_required: true;
  message: string;
};

type CliArgs = {
  positionals: string[];
  flags: Record<string, string | boolean>;
};

/** Set when this CLI is a release behind; repeated next to command errors. */
let outdatedNotice: string | null = null;

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const [command, subcommand, ...rest] = parsed.positionals;
  const accountGuardRequired = process.env.OPENMATES_ACCOUNT_GUARD === "required";
  if (accountGuardRequired && parsed.flags.help !== true) {
    assertTrustedAccountGuardEnvironment(parsed.flags);
    assertTrustedAccountCommandAllowed(command);
  }
  if (parsed.flags.profile !== undefined) {
    const profile = parsed.flags.profile;
    if (typeof profile !== "string" || !profile) throw new Error("--profile requires a profile name");
    // Validate before loading keys or session state. Never silently fall back.
    resolveStateDir({ profile, stateDir: "" });
    if (process.env.OPENMATES_STATE_DIR?.trim()) {
      throw new Error("--profile cannot be combined with OPENMATES_STATE_DIR");
    }
    process.env.OPENMATES_PROFILE = profile;
  }
  // Help, maintenance, and fresh pairing must remain reachable when a saved
  // keyring entry is unavailable. Keep protected commands strict.
  const sessionFree = parsed.flags.help === true
    || ["help", "version", "update", "upgrade", "login"].includes(command ?? "")
    || (!command && parsed.flags.version !== undefined);
  if (!sessionFree && command !== "server") {
    outdatedNotice = await cliOutdatedNotice(getCliPackageVersion(), savedChannel);
    if (outdatedNotice) process.stderr.write(`\x1b[33mWarning:\x1b[0m ${outdatedNotice}\n`);
  }
  const client = OpenMatesClient.load({
    loadStoredSession: !sessionFree,
    apiUrl:
      typeof parsed.flags["api-url"] === "string"
        ? parsed.flags["api-url"]
        : undefined,
  });

  if (
    accountGuardRequired
    && parsed.flags.help !== true
    && shouldRequireTrustedAccountGuard(command)
  ) {
    await enforceTrustedAccount(client);
  }

  const redactor = new OutputRedactor();

  if (!command) {
    if (parsed.flags.version !== undefined) {
      handleCliVersion(parsed.flags);
      return;
    }
    if (parsed.flags.help === true) {
      printHelp();
      return;
    }
    if (defaultModeForStreams(process.stdin, process.stdout) === "quickstart") {
      printProgrammaticQuickstart();
      return;
    }
    const result = await runTui(client);
    if (result.action === "signup") {
      await handleSignup(client, parsed.flags);
    } else if (result.action === "restart") {
      const { spawn } = await import("node:child_process");
      process.exitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code) => resolve(code ?? 1));
      });
    }
    return;
  }

  if (command === "help") {
    printHelp();
    return;
  }

  if (command === "version") {
    if (parsed.flags.help === true) {
      printVersionHelp();
      return;
    }
    handleCliVersion(parsed.flags);
    return;
  }

  // --help with a command shows that command's help, not the global one
  if (parsed.flags.help === true && !subcommand) {
    // e.g. `openmates chats --help` → show chats help
    if (command === "chat") {
      printGoalChatHelp();
      return;
    }
    if (command === "chats") {
      printChatsHelp();
      return;
    }
    if (command === "drafts") {
      printDraftsHelp();
      return;
    }
    if (command === "ideabucket") {
      printIdeaBucketHelp();
      return;
    }
    if (command === "apps") {
      printAppsHelp();
      return;
    }
    if (command === "settings") {
      printSettingsHelp(client);
      return;
    }
    if (command === "account") {
      printSettingsHelp(client, ["account"]);
      return;
    }
    if (command === "workflows") {
      printWorkflowsHelp();
      return;
    }
    if (command === "tasks") {
      printTasksHelp();
      return;
    }
    if (command === "plans") {
      printPlansHelp();
      return;
    }
    if (command === "projects") {
      printProjectsHelp();
      return;
    }
    if (command === "recovery") {
      console.log("Recovery commands: full-sync --project <id> --root <external-root>; validate --file <projection.yml>; restore --file <projection.yml> --dry-run|--confirm-restore.");
      return;
    }
    if (command === "teams") {
      printTeamsHelp();
      return;
    }
    if (command === "switch-to") {
      printSwitchToHelp();
      return;
    }
    if (command === "connected-accounts") {
      printConnectedAccountsHelp();
      return;
    }
    if (command === "finance") {
      printFinanceHelp();
      return;
    }
    if (command === "connect-account") {
      printConnectAccountHelp();
      return;
    }
    if (command === "learning-mode") {
      printLearningModeHelp();
      return;
    }
    if (command === "signup") {
      printSignupHelp();
      return;
    }
    if (command === "e2e") {
      printE2EHelp();
      return;
    }
    if (command === "mentions") {
      printMentionsHelp();
      return;
    }
    if (command === "embeds") {
      printEmbedsHelp();
      return;
    }
    if (command === "inspirations") {
      printInspirationsHelp();
      return;
    }
    if (command === "newchatsuggestions") {
      printNewChatSuggestionsHelp();
      return;
    }
    if (command === "server") {
      printServerHelp();
      return;
    }
    if (command === "update" || command === "upgrade") {
      printSelfUpdateHelp();
      return;
    }
    if (command === "version") {
      printVersionHelp();
      return;
    }
    if (command === "feedback") {
      printFeedbackHelp();
      return;
    }
    if (command === "wiki") {
      printWikiHelp();
      return;
    }
    if (command === "docs") {
      printDocsHelp();
      return;
    }
    if (command === "benchmark") {
      printBenchmarkHelp();
      return;
    }
    if (command === "remote-access") {
      printRemoteAccessHelp();
      return;
    }
    if (command === "connect-account") {
      printConnectAccountHelp();
      return;
    }
    if (command === "privacy") { process.stdout.write(PRIVACY_HELP); return; }
    printHelp();
    return;
  }

  if (command === "privacy") {
    let lastProgress = 0;
    const output = await runPrivacyCommand(parsed.flags.help ? "help" : subcommand, {
      yes: parsed.flags.yes === true, json: parsed.flags.json === true,
      downloadOnly: parsed.flags["download-only"] === true,
      modelFile: typeof parsed.flags["model-file"] === "string" ? parsed.flags["model-file"] : undefined,
      documents: parsed.flags.documents === true,
      project: typeof parsed.flags.project === "string" ? parsed.flags.project : undefined,
      progress: (done, total) => { if (Date.now() - lastProgress > 1000) { process.stderr.write(`Offline model download: ${Math.floor(done * 100 / total)}%\n`); lastProgress = Date.now(); } },
    });
    process.stdout.write(output + "\n"); return;
  }
  // Server and docs commands don't need login
  if (command === "server") {
    await handleServer(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "wiki") {
    await handleWiki(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "docs") {
    await handleDocs(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "support") {
    handleSupport(parsed.flags);
    return;
  }

  if (command === "update" || command === "upgrade") {
    await handleSelfUpdate(command, parsed.flags);
    return;
  }

  if (command === "login") {
    await client.loginWithPairAuth();
    if (accountGuardRequired) {
      try {
        const user = await client.whoAmI();
        saveTrustedAccountId(accountIdFromWhoAmI(user));
      } catch (error) {
        await client.logout();
        throw error;
      }
    }
    console.log("Login successful.");
    const storageMode = getCredentialStorageMode();
    console.log(storageMode === "os-keyring"
      ? "Credential storage: OS keyring."
      : "Credential storage: owner-only local file (this host can read chat keys).");
    const profile = process.env.OPENMATES_PROFILE?.trim();
    const nextCommand = profile ? `openmates --profile ${profile}` : "openmates";
    console.log(`Run \`${nextCommand}\` to start chatting.`);
    return;
  }

  if (command === "signup") {
    await handleSignup(client, parsed.flags);
    return;
  }

  if (command === "e2e") {
    await handleE2E(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "logout") {
    await client.logout();
    console.log("Logged out.");
    return;
  }

  if (command === "whoami") {
    const user = await client.whoAmI();
    if (parsed.flags.json === true) {
      printJson(user);
    } else {
      await printWhoAmI(user as Record<string, unknown>, client);
    }
    return;
  }

  if (command === "switch-to") {
    await handleSwitchTo(client, subcommand, parsed.flags);
    return;
  }

  if (command === "credits") {
    await handleCredits(client, parsed.flags);
    return;
  }

  if (command === "chats") {
    await handleChats(client, subcommand, rest, parsed.flags, redactor);
    return;
  }

  if (command === "chat" && parsed.flags.goal) {
    await handleGoalChat(client, parsed.flags, redactor);
    return;
  }

  if (command === "tasks") {
    await handleTasks(client, subcommand, rest, parsed.flags, redactor);
    return;
  }

  if (command === "plans") {
    await handlePlans(client, subcommand, rest, parsed.flags, redactor);
    return;
  }

  if (command === "projects") {
    await handleProjects(client, subcommand, rest, parsed.flags, redactor);
    return;
  }

  if (command === "recovery") {
    await handleWorkRecovery(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "history") {
    await handleHistory(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "teams") {
    await handleTeams(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "drafts") {
    await handleDrafts(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "ideabucket") {
    await handleIdeaBucket(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "apps") {
    await handleApps(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "mentions") {
    await handleMentions(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "embeds") {
    await handleEmbeds(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "settings") {
    await handleSettings(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "account") {
    await handleSettings(client, "account", [subcommand, ...rest].filter((part): part is string => typeof part === "string"), parsed.flags);
    return;
  }

  if (command === "workflows") {
    await handleWorkflows(client, subcommand, rest, parsed.flags, redactor);
    return;
  }

  if (command === "connected-accounts") {
    await handleConnectedAccounts(client, subcommand, parsed.flags);
    return;
  }

  if (command === "finance") {
    await handleFinance(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "connect-account") {
    await handleConnectAccount(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "learning-mode") {
    await handleLearningMode(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "inspirations") {
    await handleInspirations(client, parsed.flags);
    return;
  }

  if (command === "newchatsuggestions") {
    await handleNewChatSuggestions(client, parsed.flags);
    return;
  }

  if (command === "feedback") {
    handleFeedback(subcommand, rest, parsed.flags);
    return;
  }

  if (command === "benchmark") {
    await handleBenchmark(client, subcommand, rest, parsed.flags);
    return;
  }

  if (command === "remote-access") {
    await handleRemoteAccess(client, subcommand, rest, parsed.flags);
    return;
  }

  throw new Error(`Unknown command '${command}'. Run 'openmates help'.`);
}

const TRUST_GUARD_EXEMPT_COMMANDS = new Set([
  "login",
  "logout",
  "whoami",
  "help",
  "version",
  "server",
  "docs",
  "support",
  "update",
  "upgrade",
]);
const TRUST_GUARD_BLOCKED_COMMANDS = new Set(["signup", "e2e"]);
const TRUST_GUARD_PROFILE = "codex-personal";
const TRUST_GUARD_API_URL = "https://api.dev.openmates.org";

export function shouldRequireTrustedAccountGuard(command: string | undefined): boolean {
  return !command || !TRUST_GUARD_EXEMPT_COMMANDS.has(command);
}

export function assertTrustedAccountCommandAllowed(command: string | undefined): void {
  if (command && TRUST_GUARD_BLOCKED_COMMANDS.has(command)) {
    throw new Error(`The '${command}' command is disabled for the trusted Codex CLI profile.`);
  }
}

export function assertTrustedAccountGuardEnvironment(
  flags: Record<string, string | boolean>,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  if (flags.profile !== undefined && flags.profile !== TRUST_GUARD_PROFILE) {
    throw new Error(`Trusted Codex CLI commands cannot override profile ${TRUST_GUARD_PROFILE}.`);
  }
  if (environment.OPENMATES_PROFILE !== TRUST_GUARD_PROFILE) {
    throw new Error(`Trusted Codex CLI commands require OPENMATES_PROFILE=${TRUST_GUARD_PROFILE}.`);
  }
  if (environment.OPENMATES_STATE_DIR) {
    throw new Error("Trusted Codex CLI commands cannot override OPENMATES_STATE_DIR.");
  }
  if (environment.OPENMATES_API_URL?.replace(/\/$/, "") !== TRUST_GUARD_API_URL) {
    throw new Error(`Trusted Codex CLI commands require ${TRUST_GUARD_API_URL}.`);
  }
  const requestedApiUrl = flags["api-url"];
  if (typeof requestedApiUrl === "string" && requestedApiUrl.replace(/\/$/, "") !== TRUST_GUARD_API_URL) {
    throw new Error("Trusted Codex CLI commands cannot override the configured dev API URL.");
  }
}

function accountIdFromWhoAmI(user: Record<string, unknown>): string {
  const accountId = typeof user.id === "string" ? user.id.trim() : "";
  if (!accountId) throw new Error("OpenMates account verification returned no account ID.");
  return accountId;
}

async function enforceTrustedAccount(client: OpenMatesClient): Promise<void> {
  const trustedAccountId = loadTrustedAccountId();
  if (!trustedAccountId) assertTrustedAccountId(null, "");
  const user = await client.whoAmI();
  assertTrustedAccountId(trustedAccountId, accountIdFromWhoAmI(user));
}

function handleSupport(flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson({
      url: SUPPORT_URL,
      voluntary: true,
      message: SUPPORT_MESSAGE,
    });
    return;
  }

  console.log(renderSupportInfo());
}

async function handleSelfUpdate(command: string, flags: Record<string, string | boolean>): Promise<void> {
  if (flags["caddy-config"] === true) throw new Error("Provide --caddy-config <file>.");
  const reportCaddy = async () => {
    const caddy = await updateCaddyAfterCliUpgrade(flags);
    if (caddy) {
      console.log(`Caddy: ${caddy.status}`);
      if ("retryCommand" in caddy) console.log(`Run: ${caddy.retryCommand}`);
    }
  };
  let plan = buildSelfUpdatePlan(flags);
  const status = checkSelfUpdateStatus(plan);
  if (status.checkError) throw new Error(`Update check failed: ${status.checkError}`);
  const shouldInstall = status.updateAvailable === true;
  if (!plan.dryRun && shouldInstall && status.latestVersion) {
    plan = pinSelfUpdatePlan(plan, status.latestVersion);
  }
  if (flags.json === true) {
    if (!plan.dryRun && shouldInstall) runSelfUpdate(plan, { verbose: flags.verbose === true });
    persistSelfUpdateChannel(plan);
    const caddy = await updateCaddyAfterCliUpgrade(flags);
    printJson({
      command,
      channel: plan.channel,
      status: status.updateAvailable === false ? "up_to_date" : plan.dryRun ? "planned" : "success",
      current_version: plan.currentVersion,
      latest_version: status.latestVersion,
      update_available: status.updateAvailable,
      check_error: status.checkError,
      package_manager: plan.packageManager,
      package: plan.packageSpec,
      run: [plan.command, ...plan.args],
      dry_run: plan.dryRun,
      ...(caddy ? { caddy } : {}),
    });
    return;
  }
  console.log(renderOpenMatesAsciiLogo());
  console.log("");
  console.log("Checking for updates...");
  console.log("");
  console.log(`Release channel: ${plan.channel}`);
  console.log(`Current version: ${plan.currentVersion}`);
  console.log(`Latest version:  ${status.latestVersion ?? "unknown"}`);
  if (status.checkError) {
    console.log(`Update check failed: ${status.checkError}`);
  }
  console.log("");
  if (plan.dryRun) {
    if (status.updateAvailable === false) {
      console.log("OpenMates CLI is already up to date.");
      await reportCaddy();
      return;
    }
    console.log(`Would run: ${[plan.command, ...plan.args].join(" ")}`);
    await reportCaddy();
    return;
  }
  if (status.updateAvailable === false) {
    persistSelfUpdateChannel(plan);
    console.log("OpenMates CLI is already up to date.");
    await reportCaddy();
    return;
  }
  console.log(`Updating OpenMates CLI with ${plan.packageManager}...`);
  runSelfUpdate(plan, { verbose: flags.verbose === true });
  persistSelfUpdateChannel(plan);
  console.log(`Installed OpenMates CLI ${status.latestVersion ?? plan.target}.`);
  await reportCaddy();
  console.log("");
  console.log("OpenMates CLI is up to date.");
}

function handleCliVersion(flags: Record<string, string | boolean>): void {
  const planFlags: Record<string, string | boolean> = { ...flags, "dry-run": true };
  if (planFlags.version === true) delete planFlags.version;
  const plan = buildSelfUpdatePlan(planFlags);
  const status = checkSelfUpdateStatus(plan);
  if (flags.json === true) {
    printJson({
      command: "version",
      channel: plan.channel,
      current_version: status.currentVersion,
      latest_version: status.latestVersion,
      update_available: status.updateAvailable,
      check_error: status.checkError,
      upgrade_command: status.updateAvailable ? "openmates upgrade" : null,
    });
    return;
  }
  console.log(`OpenMates CLI ${status.currentVersion}`);
  console.log(`Release channel: ${plan.channel}`);
  if (status.checkError) {
    console.log(`Update check failed: ${status.checkError}`);
    return;
  }
  if (status.updateAvailable) {
    console.log(`Update available: ${status.latestVersion}`);
    console.log("Run: openmates upgrade");
    return;
  }
  console.log("OpenMates CLI is up to date.");
}

// ---------------------------------------------------------------------------
// User tasks
// ---------------------------------------------------------------------------

async function queuedTaskMutation(client: OpenMatesClient, flags: Record<string, string | boolean>, mutation: TaskMutation, teamId?: string | null): Promise<UserTaskRecord | null> {
  const session = client.getSession();
  try {
    const result = await taskMutationStore([session.apiUrl, session.hashedEmail, teamId || "personal"]).deliver(
      String(flags["delivery-id"]), async () => mutation, client);
    if (!("status" in result)) throw new Error("Expected Task mutation acknowledgement.");
    return result;
  } catch (error) {
    if (!(error instanceof TaskDeliveryPending)) throw error;
    const delivery = { status: "pending", delivery_id: flags["delivery-id"], retry_at: error.retryAt, persistent: error.persistent };
    if (flags.json === true) printJson({ delivery });
    else console.log(`${error.message} Delivery ID: ${flags["delivery-id"]}`);
    return null;
  }
}

async function handleTasks(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
  redactor?: OutputRedactor,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printTasksHelp();
    return;
  }

  // Codex mutations persist before transport even when the agent omits a flag.
  // Reuse the returned delivery ID after an uncertain outcome; do not resubmit
  // a new invocation. The foreground bridge retries the original ciphertext.
  if (process.env.CODEX_THREAD_ID && !flags["delivery-id"] &&
      (["create", "edit", "connect", "release", "done"].includes(subcommand) || subcommand === "activity" && rest[0] === "add")) {
    flags = {...flags, "delivery-id": randomBytes(32).toString("hex")};
  }
  const masterKey = client.getMasterKeyBytes();
  const scope = await resolveTaskScope(client, masterKey, flags, taskScopeFromFlags(flags, masterKey));

  if (subcommand === "release") {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, "release");
    if (!task.primaryChatId && !task.externalChat) { printTaskOutput(task, flags); return; }
    // A Codex thread or Claude Code session may only release its own link.
    const caller = currentExternalChatCaller();
    if (caller && (task.externalChat?.provider !== caller.provider || task.externalChat.id !== caller.id)) {
      if (task.primaryChatId) {
        const owner = await client.getChatMetadata(task.primaryChatId, scope);
        throw new Error(taskOwnerConflict({provider: "openmates", id: owner.id, title: owner.title}));
      }
      throw new Error(taskOwnerConflict(task.externalChat!));
    }
    const patch = await buildUpdateUserTaskInput(task, masterKey, {chatId: null, status: task.status === "in_progress" ? "todo" : undefined});
    Object.assign(patch, {queue_state: "none", ai_execution_state: null});
    const released = flags["delivery-id"]
      ? await queuedTaskMutation(client, flags, {kind: "update", taskId: task.taskId, input: patch, ownerHash: task.encrypted.external_chat_lookup_hash ?? undefined}, scope.teamId)
      : await client.updateUserTask(task.taskId, patch, {teamId: scope.teamId, personal: scope.personal});
    if (released) printTaskOutput(await decryptUserTask(released, masterKey), flags);
    return;
  }

  if (["connect", "connection", "resume"].includes(subcommand)) {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, subcommand);
    if (task.source === "workflow_run") throw new Error("Workflow projections cannot connect to external agents.");
    if (subcommand === "connect") {
      if (typeof flags.thread !== "string") throw new Error("Usage: openmates tasks connect <task-id> --thread <codex-thread-uuid>");
      if (task.primaryChatId) {
        const owner = await client.getChatMetadata(task.primaryChatId, scope);
        throw new Error(taskOwnerConflict({ provider: "openmates", id: owner.id, title: owner.title }));
      }
      if (task.externalChat) {
        if (task.externalChat.provider === "codex" && task.externalChat.id === flags.thread) {
          printTaskOutput(task, flags);
          return;
        }
        throw new Error(taskOwnerConflict(task.externalChat));
      }
      assertCodexClaimCaller(flags.thread);
      const connection = await readCodexThread(flags.thread);
      const patch = await buildUpdateUserTaskInput(task, masterKey, {
        assign: "codex", externalChat: { provider: "codex", id: connection.id, title: connection.title },
      });
      const updated = flags["delivery-id"]
        ? await queuedTaskMutation(client, flags, {kind: "update", taskId: task.taskId, input: patch}, scope.teamId)
        : await client.updateUserTask(task.taskId, patch, {teamId: scope.teamId, personal: scope.personal});
      if (updated) printTaskOutput(await decryptUserTask(updated, masterKey), flags);
      return;
    }
    if (!task.externalChat) throw new Error("This Task has no external connection. Use tasks connect first.");
    codexResumeArguments(task.externalChat);
    if (subcommand === "resume") {
      await resumeCodexTask(task.externalChat);
      return;
    }
    const connection = await readCodexThread(task.externalChat.id);
    if (flags.json === true) printJson({ task_id: task.taskId, connection });
    else console.log(`${task.shortId}: Codex ${connection.status} — ${connection.url}`);
    return;
  }

  if (subcommand === "activity") {
    const action = rest[0] ?? "list";
    const task = await requiredResolvedTask(client, masterKey, rest[1], scope, `activity ${action}`);
    const context = { teamId: scope.teamId, personal: scope.personal };
    const actor = flags["as-assignee"] === true ? "assignee" : "user";
    const ownerHash = actor === "assignee" && task.externalChat ? task.encrypted.external_chat_lookup_hash ?? undefined : undefined;
    if (actor === "assignee" && task.externalChat?.provider === "codex" && process.env.CODEX_THREAD_ID && task.externalChat.id !== process.env.CODEX_THREAD_ID) {
      throw new Error(taskOwnerConflict(task.externalChat));
    }
    const delivery = () => activityDeliveryStore(JSON.stringify([
      client.getSession().apiUrl, client.getSession().hashedEmail, scope.teamId || "personal", task.taskId, actor,
    ]), undefined, Date.now, ownerHash);
    const createActivity = (input: Parameters<typeof client.createUserTaskActivity>[1], expectedOwnerHash = ownerHash) => client.createUserTaskActivity(task.taskId, input, {
      ...context, ...(actor === "assignee" ? { actorMode: "assignee" as const, expectedOwnerHash } : {}),
    });
    if (action === "flush") {
      printJson(await delivery().flush(createActivity));
      return;
    }
    if (action === "list" || action === "search") {
      const pending = flags["flush-pending"] === true ? await delivery().flush(createActivity) : undefined;
      const history = await readActivityHistory({
        maxEntries: typeof flags["max-entries"] === "string" ? Number(flags["max-entries"]) : action === "search" ? 200 : undefined,
        pageSize: typeof flags.limit === "string" ? Number(flags.limit) : 100,
        cursor: typeof flags.cursor === "string" ? flags.cursor : undefined,
        ...(action === "search" ? { query: typeof flags.query === "string" ? flags.query : "" } : {}),
        page: async (cursor, limit) => {
          const page = await client.listUserTaskActivity(task.taskId, {
            ...context, cursor, limit, newestFirst: flags["newest-first"] === true,
          });
          return { entries: await decryptTaskActivityEntries(task, masterKey, page.entries), next_cursor: page.next_cursor };
        },
      });
      if (flags.json === true) printJson({ ...history, entries: history.entries.map(taskActivityToJson), delivery: pending });
      else {
        console.log(renderTaskActivityList(history.entries));
        if (history.truncated) console.log(`Activity history truncated. Search all history: openmates tasks activity search ${task.shortId} --query "text" --max-entries 200`);
        if (history.next_cursor) console.log(`Next cursor: ${history.next_cursor}`);
      }
      return;
    }
    if (action === "add") {
      const message = typeof flags.message === "string" ? flags.message : rest.slice(2).join(" ");
      if (!message.trim()) throw new Error("Missing comment. Usage: openmates tasks activity add <task-id> --message <text>");
      const deliveryId = typeof flags["delivery-id"] === "string" ? flags["delivery-id"] : undefined;
      const build = () => buildCreateTaskActivityInput(task, masterKey, { message, ...(deliveryId ? { entryId: deliveryId } : {}) });
      let record: Awaited<ReturnType<typeof createActivity>>;
      try {
        record = deliveryId ? await delivery().deliver(deliveryId, build, createActivity) : await createActivity(await build());
      } catch (error) {
        if (!(error instanceof TaskDeliveryPending)) throw error;
        const delivery = { status: "pending", delivery_id: deliveryId, retry_at: error.retryAt, persistent: error.persistent };
        if (flags.json === true) printJson({ delivery });
        else console.log(error.message);
        return;
      }
      const entry = await decryptTaskActivityEntry(task, masterKey, record);
      if (entry.message !== message) throw new Error("Activity delivery id already belongs to a different milestone message");
      if (flags.json === true) printJson({ entry: taskActivityToJson(entry) });
      else console.log(renderTaskActivityList([entry]));
      return;
    }
    if (action === "delete") {
      const entryId = rest[2];
      if (!entryId) throw new Error("Missing Activity entry ID. Usage: openmates tasks activity delete <task-id> <entry-id>");
      const entry = await decryptTaskActivityEntry(
        task,
        masterKey,
        await client.deleteUserTaskActivity(task.taskId, entryId, context),
      );
      if (flags.json === true) printJson({ entry: taskActivityToJson(entry) });
      else console.log(renderTaskActivityList([entry]));
      return;
    }
    throw new Error("Usage: openmates tasks activity list|search|add|flush|delete <task-id> [<entry-id>] [--message <text>]");
  }

  if (rest[0] === "add-to-project") {
    rejectRemoteCopyFlags(flags);
    const project = await requiredResolvedProject(client, masterKey, requiredStringFlag(rest[1], "<project-id>"), flags);
    const task = await requiredResolvedTask(client, masterKey, subcommand, scope, "add-to-project");
    const linkedProjectIds = appendUniqueId(task.linkedProjectIds, project.projectId);
    const patch = await client.prepareUserTaskUpdate(task, { projectIds: linkedProjectIds }, scope);
    const updated = flags["delivery-id"]
      ? await queuedTaskMutation(client, flags, { kind: "update", taskId: task.taskId, input: patch, ownerHash: task.encrypted.external_chat_lookup_hash ?? undefined }, scope.teamId)
      : await client.updateUserTask(task.taskId, patch, { teamId: scope.teamId, personal: scope.personal });
    if (!updated) return;
    printTaskOutput(await decryptUserTask(updated, masterKey), flags);
    return;
  }

  if (rest[0] === "remove-from-project") {
    rejectRemoteCopyFlags(flags);
    const project = await requiredResolvedProject(client, masterKey, requiredStringFlag(rest[1], "<project-id>"), flags);
    const task = await requiredResolvedTask(client, masterKey, subcommand, scope, "remove-from-project");
    const patch = await client.prepareUserTaskUpdate(task, { projectIds: removeId(task.linkedProjectIds, project.projectId) }, scope);
    const updated = await client.updateUserTask(task.taskId, patch, { teamId: scope.teamId, personal: scope.personal });
    printTaskOutput(await decryptUserTask(updated, masterKey), flags);
    return;
  }

  if (subcommand === "dependencies") {
    const action = rest[0] ?? "list";
    const task = await requiredResolvedTask(client, masterKey, rest[1], { ...scope, status: undefined }, `dependencies ${action}`);
    if (action === "list") {
      const result = await client.getTaskDependencies(task.taskId);
      if (flags.json === true) printJson(result);
      else printDependencies(result);
      return;
    }
    const target = await resolveDependencyTarget(client, masterKey, flags.target ?? rest[2], scope, planScopeFromFlags(flags));
    if (action === "add") {
      const dependency = await client.addTaskDependency(task.taskId, `${target.kind}:${target.id}`);
      if (flags.json === true) printJson({ dependency });
      else console.log(`Task dependency added: ${dependency.target_ref}`);
      await projectWorkRecoveryIfConfigured(client, masterKey, flags, task.linkedProjectIds);
      return;
    }
    if (action === "remove") {
      const result = await client.removeTaskDependency(task.taskId, target.kind, target.id);
      if (flags.json === true) printJson(result);
      else console.log(`Task dependency removed: ${target.kind}:${target.id}`);
      await projectWorkRecoveryIfConfigured(client, masterKey, flags, task.linkedProjectIds);
      return;
    }
    throw new Error("Usage: openmates tasks dependencies list|add|remove <task-id> [--target plan:<id>|task:<id>]");
  }

  if (subcommand === "list" || subcommand === "status") {
    if (subcommand === "status" && rest[0]) {
      const task = await resolveTask(client, masterKey, rest[0], scope);
      printTaskOutput(task, flags);
      return;
    }
    const tasks = await loadTasks(client, masterKey, scope);
    if (flags.json === true) printJson({ tasks: tasks.map(taskToJson), complete: true });
    else console.log(renderTaskList(tasks));
    return;
  }

  if (subcommand === "board") {
    const tasks = await loadTasks(client, masterKey, scope);
    if (flags.json === true) printJson({ tasks: tasks.map(taskToJson), complete: true });
    else console.log(renderTaskBoard(tasks));
    return;
  }

  if (subcommand === "show") {
    const id = rest[0];
    if (!id) throw new Error("Missing task ID. Usage: openmates tasks show <task-id>");
    const task = await resolveTask(client, masterKey, id, scope);
    printTaskOutput(task, flags);
    return;
  }

  if (subcommand === "history") {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, "history");
    printObjectHistory(await client.listObjectHistory("task", task.taskId, typeof flags.limit === "string" ? Number(flags.limit) : 50), flags);
    return;
  }

  if (subcommand === "restore") {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, "restore");
    const entryId = historyEntryIdFromFlagsOrRest(flags, rest, "openmates tasks restore <task-id> --entry <history-entry-id>");
    const result = await client.restoreObjectHistory("task", task.taskId, entryId, parseHistoryRestoreState(flags.state));
    if (flags.json === true) printJson(result);
    else {
      console.log(`Task restored: ${task.shortId}`);
      printHistoryCommands(result.history as WorkspaceHistoryResult | null | undefined);
    }
    return;
  }

  if (subcommand === "ask") {
    const instruction = requiredAskInstruction(flags, rest, "openmates tasks ask \"Prepare launch copy\"");
    const exactAsk = await buildExactTaskAsk(client, masterKey, instruction, scope);
    if (exactAsk) {
      const result = await client.askUserTasks({ instruction, ...exactAsk });
      if (await handleWorkspaceAskFallbackChat(client, "task", instruction, result, flags, redactor)) return;
      printAskApplyResult("task", await prepareTaskAskOutput(result, masterKey), flags);
      return;
    }
    const proposals = await proposeTasksForAsk(client, instruction, flags);
    const encryptedCreates = [];
    for (const proposal of proposals) {
      encryptedCreates.push(await buildCreateUserTaskInput(masterKey, await resolveTaskCreateOptions(client, masterKey, flags, {
        title: proposal.title,
        description: proposal.description ?? "",
        labels: labelFlags(flags),
        status: normalizeTaskStatus(proposal.status ?? (typeof flags.status === "string" ? flags.status : undefined)),
        assign: proposal.assignee_type ?? taskAssignFlag(flags),
        chatId: typeof flags.chat === "string" ? flags.chat : null,
        projectIds: splitCsvFlag(flags.project ?? flags.projects),
        planId: typeof flags.plan === "string" ? flags.plan : null,
        dueAt: parseDueAt(flags.due),
        priority: typeof flags.priority === "string" ? normalizeTaskPriority(flags.priority) : undefined,
        slug: typeof flags.slug === "string" ? flags.slug : undefined,
      }, taskScopeResolvedProjects(flags, scope))));
    }
    const result = await client.askUserTasks({ instruction, encryptedCreates });
    if (await handleWorkspaceAskFallbackChat(client, "task", instruction, result, flags, redactor)) return;
    printAskApplyResult("task", await prepareTaskAskOutput(result, masterKey), flags);
    return;
  }

  if (subcommand === "create") {
    const title = taskTitleFromFlagsOrRest(flags, rest);
    const createOptions = await resolveTaskCreateOptions(client, masterKey, flags, {
      title,
      description: typeof flags.description === "string" ? flags.description : "",
      labels: labelFlags(flags),
      status: normalizeTaskStatus(typeof flags.status === "string" ? flags.status : undefined),
      assign: taskAssignFlag(flags),
      chatId: typeof flags.chat === "string" ? flags.chat : null,
      externalChat: externalChatFromFlags(flags),
      projectIds: splitCsvFlag(flags.project ?? flags.projects),
      planId: typeof flags.plan === "string" ? flags.plan : null,
      dueAt: parseDueAt(flags.due),
      priority: typeof flags.priority === "string" ? normalizeTaskPriority(flags.priority) : undefined,
      slug: typeof flags.slug === "string" ? flags.slug : undefined,
    }, taskScopeResolvedProjects(flags, scope));
    const teamKey = scope.teamId ? await client.getTaskTeamKey(scope.teamId) : undefined;
    const input = await buildCreateUserTaskInput(masterKey,
      { ...createOptions, teamId: scope.teamId ?? undefined }, teamKey);
    // resolveTaskCreateOptions already verified the actual calling Codex chat.
    // Register that genuine creator in the same mutation so a fresh account
    // needs neither a hidden bootstrap Task nor an extra eligibility request.
    let creator: "codex" | undefined = input.external_chat_provider === "codex" ? "codex" : undefined;
    if (flags["as-assignee"] === true) {
      const external = externalChatFromFlags(flags);
      if (!external || external.provider !== "codex") throw new Error("Codex creator attribution requires --external-chat codex:<thread-uuid>.");
      // Caller and runtime title were verified while resolving the creation input.
      creator = "codex";
    }
    const created = flags["delivery-id"]
      ? await queuedTaskMutation(client, flags, { kind: "create", taskId: input.task_id, input, creator }, scope.teamId)
      : await client.createUserTask(input, { creator });
    if (!created) return;
    printTaskOutput(await client.decryptTaskContextRecord(created, scope), flags);
    return;
  }

  if (subcommand === "edit") {
    const id = rest[0];
    if (!id) throw new Error("Missing task ID. Usage: openmates tasks edit <task-id> [--title ...]");
    const task = await resolveTask(client, masterKey, id, taskEditLookupScope(scope));
    const patch = await client.prepareUserTaskUpdate(task, await resolveTaskUpdateOptions(client, masterKey, flags, {
      title: typeof flags.title === "string" ? flags.title : undefined,
      description: typeof flags.description === "string" ? flags.description : undefined,
      labels: flags.label || flags.labels || flags.tag || flags.tags ? labelFlags(flags) : undefined,
      addLabels: labelFlags(flags, "add-label", "add-labels", "add-tag", "add-tags"),
      removeLabels: labelFlags(flags, "remove-label", "remove-labels", "remove-tag", "remove-tags"),
      status: normalizeTaskStatus(typeof flags.status === "string" ? flags.status : undefined),
      assign: taskAssignFlag(flags),
      chatId: flags.chat === true ? null : typeof flags.chat === "string" ? flags.chat : undefined,
      externalChat: externalChatFromFlags(flags),
      projectIds: flags.project || flags.projects ? splitCsvFlag(flags.project ?? flags.projects) : undefined,
      planId: flags.plan === true ? null : typeof flags.plan === "string" ? flags.plan : undefined,
      priority: typeof flags.priority === "string" ? normalizeTaskPriority(flags.priority) : undefined,
      dueAt: parseDueAt(flags.due),
      slug: typeof flags.slug === "string" ? flags.slug : undefined,
    }), scope);
    const updated = flags["delivery-id"]
      ? await queuedTaskMutation(client, flags, {kind: "update", taskId: task.taskId, input: patch, ownerHash: task.encrypted.external_chat_lookup_hash ?? undefined}, scope.teamId)
      : await client.updateUserTask(task.taskId, patch, { teamId: scope.teamId, personal: scope.personal });
    if (updated) printTaskOutput(await decryptUserTask(updated, masterKey), flags);
    return;
  }

  if (subcommand === "delete") {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, "delete");
    if (flags.confirm !== true) throw new Error("Deleting a task requires --confirm.");
    if (task.source === "workflow_run") {
      if (task.projectionKind !== "next_run" || task.canDelete === false) {
        throw new Error(workflowProjectionDeleteGuidance(task));
      }
      try {
        const result = await client.deleteUserTask(task.taskId, task.version, scope);
        if (flags.json === true) printJson(result);
        else console.log(`Workflow run skipped: ${task.shortId}`);
      } catch (error) {
        throw new Error(`${workflowProjectionDeleteGuidance(task)}\nThe scheduled projection could not be skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    const result = await client.deleteUserTask(task.taskId, task.version, scope);
    if (flags.json === true) printJson(result);
    else console.log(`Task deleted: ${task.shortId}`);
    return;
  }

  if (subcommand === "start") {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, "start");
    if (task.assigneeType === "external_ai") throw new Error("Use tasks resume for an explicitly connected Codex Task; tasks start runs OpenMates AI.");
    const started = await client.startUserTaskWithAI(task.taskId, {
      version: task.version,
      primary_chat_id: task.primaryChatId ?? undefined,
      linked_project_ids: task.linkedProjectIds,
      plaintext_title: task.title,
      plaintext_description: task.description,
      plaintext_latest_instruction: task.latestInstruction,
    });
    printTaskOutput(await decryptUserTask(started, masterKey), flags);
    return;
  }

  if (["block", "unblock", "skip", "done"].includes(subcommand)) {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, subcommand);
    let payload: UserTaskActionInput = { version: task.version };
    if (subcommand === "block") {
      const reasonCode = typeof flags["reason-code"] === "string"
        ? flags["reason-code"]
        : typeof flags.reason === "string" ? flags.reason : undefined;
      if (!reasonCode) throw new Error("Blocking a task requires --reason-code <code> (or legacy --reason <code>).");
      payload = await buildBlockUserTaskInput(task, masterKey, {
        reasonCode,
        reasonText: typeof flags["reason-text"] === "string" ? flags["reason-text"] : undefined,
      });
    }
    if (subcommand === "done" && flags["delivery-id"]) {
      const completed = await queuedTaskMutation(client, flags, {kind: "complete", taskId: task.taskId, input: {version: task.version}, ownerHash: task.encrypted.external_chat_lookup_hash ?? undefined}, scope.teamId);
      if (completed) printTaskOutput(await decryptUserTask(completed, masterKey), flags);
      return;
    }
    const updated = subcommand === "block"
      ? await client.blockUserTask(task.taskId, payload)
      : subcommand === "unblock"
        ? await client.unblockUserTask(task.taskId, payload)
        : subcommand === "skip"
          ? await client.skipUserTask(task.taskId, payload)
          : await client.completeUserTask(task.taskId, payload);
    printTaskOutput(await decryptUserTask(updated, masterKey), flags);
    return;
  }

  if (subcommand === "reorder") {
    const task = await requiredResolvedTask(client, masterKey, rest[0], scope, "reorder");
    const move: UserTaskReorderInput["moves"][number] = { task_id: task.taskId, version: task.version };
    if (typeof flags.before === "string") move.before_task_id = (await resolveTask(client, masterKey, flags.before, scope)).taskId;
    if (typeof flags.after === "string") move.after_task_id = (await resolveTask(client, masterKey, flags.after, scope)).taskId;
    if (typeof flags.status === "string") move.status = normalizeTaskStatus(flags.status);
    if (typeof flags.position === "string") move.position = Number(flags.position);
    const updated = await client.reorderUserTasks({ moves: [move] });
    const decrypted = await decryptUserTasks(updated, masterKey);
    if (flags.json === true) printJson({ tasks: decrypted.map(taskToJson) });
    else console.log(`Task reordered: ${task.shortId}`);
    return;
  }

  throw new Error(`Unknown tasks command '${subcommand}'. Run 'openmates tasks --help'.`);
}

function taskScopeFromFlags(flags: Record<string, string | boolean>, masterKey: Uint8Array): { status?: UserTaskStatus; chatId?: string; projectId?: string; planId?: string; labelHashes?: string[]; externalChatProvider?: ExternalChatProvider; externalChatLookupHash?: string; priority?: number; teamId?: string | null; personal?: boolean } {
  const externalChat = externalChatFromFlags(flags);
  return {
    status: normalizeTaskStatus(typeof flags.status === "string" ? flags.status : undefined),
    chatId: typeof flags.chat === "string" ? flags.chat : undefined,
    projectId: typeof flags.project === "string" ? flags.project : undefined,
    planId: typeof flags.plan === "string" ? flags.plan : undefined,
    labelHashes: buildLabelHashes(masterKey, labelFlags(flags)),
    ...(externalChat ? {
      externalChatProvider: externalChat.provider,
      externalChatLookupHash: externalChatLookupHash(masterKey, externalChat),
    } : {}),
    priority: typeof flags.priority === "string" ? normalizeTaskPriority(flags.priority) : undefined,
    ...teamContextFromFlags(flags),
  };
}

function externalChatFromFlags(flags: Record<string, string | boolean>): { provider: ExternalChatProvider; id: string; title?: string } | undefined {
  if (typeof flags["external-chat"] !== "string") return undefined;
  const ref = parseExternalChatRef(flags["external-chat"]);
  return {
    ...ref,
    ...(typeof flags["external-chat-title"] === "string" ? { title: flags["external-chat-title"] } : {}),
  };
}

async function resolveTaskScope(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  flags: Record<string, string | boolean>,
  scope: TaskLookupScope,
): Promise<typeof scope> {
  let chatId = scope.chatId;
  if (chatId) {
    const resolved = await client.resolveChatKeyForContext(chatId, teamContextFromFlags(flags));
    chatId = resolved.chatId;
  }
  let projectId = scope.projectId;
  if (projectId) projectId = (await requiredResolvedProject(client, masterKey, projectId, flags)).projectId;
  let planId = scope.planId;
  if (planId) planId = (await requiredResolvedPlan(client, masterKey, planId, { teamId: scope.teamId, personal: scope.personal }, "scope")).planId;
  return { ...scope, chatId, projectId, planId };
}

/**
 * Claude Code is an external-chat provider only (never an assignee identity),
 * so linking leaves assignment unchanged and has no runtime title lookup.
 */
function claimClaudeExternalChat(context: { id: string; title?: string }): ExternalChatContext {
  assertClaudeClaimCaller(context.id);
  return { provider: "claude", id: context.id, title: context.title?.trim() || "Claude Code session" };
}

/**
 * `--project` already resolved by resolveTaskScope, keyed by the flag value. Each
 * resolution lists every Project (`GET /v1/projects?include_archived=true`, ~0.8 s on
 * dev), so resolving it twice made `tasks create --project <id>` take ~2.5 s and the
 * dev connector's start_chat Task creation time out (2026-11-27).
 */
export function taskScopeResolvedProjects(flags: Record<string, string | boolean>, scope: { projectId?: string }): Map<string, string> {
  const flag = typeof flags.project === "string" ? flags.project.trim() : "";
  return flag && scope.projectId ? new Map([[flag, scope.projectId]]) : new Map();
}

async function resolveTaskCreateOptions(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  flags: Record<string, string | boolean>,
  input: TaskCreateOptions,
  resolvedProjects: ReadonlyMap<string, string> = new Map(),
): Promise<TaskCreateOptions> {
  if (input.externalChat?.provider === "codex") {
    assertCodexClaimCaller(input.externalChat.id);
    const connection = await readCodexThread(input.externalChat.id);
    input = { ...input, assign: input.assign ?? "codex", externalChat: { provider: "codex", id: connection.id, title: connection.title } };
  } else if (input.externalChat?.provider === "claude") {
    input = { ...input, externalChat: claimClaudeExternalChat(input.externalChat) };
  }
  const chatId = input.chatId ? (await client.resolveChatKeyForContext(input.chatId, teamContextFromFlags(flags))).chatId : input.chatId;
  const projectIds: string[] = [];
  for (const projectId of input.projectIds ?? []) {
    projectIds.push(resolvedProjects.get(projectId) ?? (await requiredResolvedProject(client, masterKey, projectId, flags)).projectId);
  }
  const planId = input.planId ? (await requiredResolvedPlan(client, masterKey, input.planId, teamContextFromFlags(flags), "task link")).planId : input.planId;
  return { ...input, chatId, projectIds, planId };
}

async function resolveTaskUpdateOptions(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  flags: Record<string, string | boolean>,
  input: TaskUpdateOptions,
): Promise<TaskUpdateOptions> {
  if (input.externalChat?.provider === "codex") {
    assertCodexClaimCaller(input.externalChat.id);
    const connection = await readCodexThread(input.externalChat.id);
    input = { ...input, externalChat: { provider: "codex", id: connection.id, title: connection.title } };
  } else if (input.externalChat?.provider === "claude") {
    input = { ...input, externalChat: claimClaudeExternalChat(input.externalChat) };
  }
  const chatId = input.chatId ? (await client.resolveChatKeyForContext(input.chatId, teamContextFromFlags(flags))).chatId : input.chatId;
  const projectIds = input.projectIds
    ? await Promise.all(input.projectIds.map(async (projectId) => (await requiredResolvedProject(client, masterKey, projectId, flags)).projectId))
    : input.projectIds;
  const planId = input.planId ? (await requiredResolvedPlan(client, masterKey, input.planId, teamContextFromFlags(flags), "task link")).planId : input.planId;
  return { ...input, chatId, projectIds, planId };
}

async function loadTasks(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  scope: TaskLookupScope,
  limit?: number,
): Promise<DecryptedUserTask[]> {
  const records = await client.listUserTasks({ status: scope.status, chatId: scope.chatId, projectId: scope.projectId, labelHashes: scope.labelHashes, externalChatProvider: scope.externalChatProvider, externalChatLookupHash: scope.externalChatLookupHash, priority: scope.priority, teamId: scope.teamId, personal: scope.personal, limit });
  const tasks = scope.teamId
    ? await Promise.all(records.map((record) => client.decryptTaskContextRecord(record, scope)))
    : await decryptUserTasksForCli(records, masterKey, console.error);
  if (tasks.length !== records.length) throw new Error("TASK_LIST_INCOMPLETE: one or more records could not be decrypted.");
  return scope.planId ? tasks.filter((task) => task.planId === scope.planId) : tasks;
}

async function resolveTask(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  id: string,
  scope: TaskLookupScope,
): Promise<DecryptedUserTask> {
  const candidates: DecryptedUserTask[] = [];
  const exactId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  const filtered = scope.status || scope.chatId || scope.projectId || scope.planId || scope.labelHashes?.length || scope.externalChatProvider || scope.priority !== undefined;
  if (exactId && !filtered) {
    for (const lookupScope of taskLookupScopes(scope)) {
      const record = await client.getUserTask(id, {teamId: lookupScope.teamId, personal: lookupScope.personal});
      if (record) return client.decryptTaskContextRecord(record, lookupScope);
    }
    throw new Error(`Task not found: ${id}`);
  }
  for (const lookupScope of taskLookupScopes(scope)) {
    const tasks = await loadTasks(client, masterKey, lookupScope, 500);
    const exactMatch = tasks.find((task) => task.taskId === id);
    if (exactMatch) return exactMatch;
    candidates.push(...tasks);
  }
  return findTask(candidates, id);
}

async function requiredResolvedTask(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  id: string | undefined,
  scope: TaskLookupScope,
  action: string,
): Promise<DecryptedUserTask> {
  if (!id) throw new Error(`Missing task ID. Usage: openmates tasks ${action} <task-id>`);
  return resolveTask(client, masterKey, id, scope);
}

function printTaskOutput(task: DecryptedUserTask, flags: Record<string, string | boolean>): void {
  if (flags.json === true) printJson({ task: taskToJson(task) });
  else {
    console.log(renderTaskDetail(task));
    printHistoryCommands(task.encrypted.history ?? null);
  }
}

function printPlanLearningOutput(learning: DecryptedPlanLearning, flags: Record<string, string | boolean>): void {
  if (flags.json === true) printJson({ learning: planLearningToJson(learning) });
  else console.log(renderPlanLearningDetail(learning));
}

function requiredAskInstruction(flags: Record<string, string | boolean>, rest: string[], usage: string): string {
  const instruction = typeof flags.text === "string" ? flags.text.trim() : rest.join(" ").trim();
  if (!instruction) throw new Error(`Missing ask instruction. Example: ${usage}`);
  return instruction;
}

function extractRecord(container: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = container[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Workspace ask planning returned invalid ${key}.`);
  return value as Record<string, unknown>;
}

function requiredString(record: Record<string, unknown>, key: string, fallback: string): string {
  const value = record[key];
  if (typeof value === "string" && value.trim()) return value.trim();
  return fallback;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function proposeTasksForAsk(client: OpenMatesClient, instruction: string, flags: Record<string, string | boolean>): Promise<Array<{ title: string; description?: string | null; status?: UserTaskStatus; assignee_type?: string | null }>> {
  if (isShortWorkspaceAsk(instruction)) return [{ title: instruction }];
  const proposals = await client.planUserTaskAsk({
    instruction,
    contextChatId: typeof flags.chat === "string" ? flags.chat : null,
    projectIds: splitCsvFlag(flags.project ?? flags.projects),
  });
  if (proposals.length > 0) return proposals;
  const splitProposals = splitTaskAskInstruction(instruction);
  return splitProposals.length > 0 ? splitProposals : [{ title: instruction }];
}

function isShortWorkspaceAsk(instruction: string): boolean {
  const stripped = instruction.trim();
  if (!stripped || stripped.includes("\n")) return false;
  if (/(^|\s)([-*]|\d+\.)\s/.test(stripped)) return false;
  return stripped.split(/\s+/).length <= 8;
}

function splitTaskAskInstruction(instruction: string): Array<{ title: string }> {
  const suffix = instruction.includes(":") ? instruction.split(":").slice(1).join(":") : instruction;
  return suffix.split(/[,;]\s*/).map((title) => title.trim()).filter(Boolean).map((title) => ({ title }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPrivateCliOutputKey(key: string): boolean {
  return key === "linked_project_hashes" || key.startsWith("encrypted_") || key.startsWith("hashed_");
}

function sanitizeWorkspaceAskOutput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeWorkspaceAskOutput(item));
  if (!isRecord(value)) return value;
  const sanitized: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (isPrivateCliOutputKey(key)) continue;
    sanitized[key] = sanitizeWorkspaceAskOutput(nested);
  }
  return sanitized;
}

async function prepareTaskAskOutput(result: Record<string, unknown>, masterKey: Uint8Array): Promise<Record<string, unknown>> {
  const output = sanitizeWorkspaceAskOutput(result) as Record<string, unknown>;
  if (isRecord(result.task)) {
    output.task = taskToJson(await decryptUserTask(result.task as unknown as UserTaskRecord, masterKey));
  }
  if (Array.isArray(result.tasks) && result.tasks.every(isRecord)) {
    output.tasks = (await decryptUserTasks(result.tasks as unknown as UserTaskRecord[], masterKey)).map(taskToJson);
  }
  return output;
}

async function preparePlanAskOutput(result: Record<string, unknown>, masterKey: Uint8Array): Promise<Record<string, unknown>> {
  const output = sanitizeWorkspaceAskOutput(result) as Record<string, unknown>;
  if (isRecord(result.plan)) {
    output.plan = planToJson(await decryptUserPlan(result.plan as unknown as UserPlanRecord, masterKey));
  }
  if (Array.isArray(result.plans) && result.plans.every(isRecord)) {
    output.plans = (await decryptUserPlans(result.plans as unknown as UserPlanRecord[], masterKey)).map(planToJson);
  }
  return output;
}

function printHistoryCommands(history: WorkspaceHistoryResult | null | undefined): void {
  if (!history) return;
  const changeSetId = typeof history.change_set?.change_set_id === "string" ? history.change_set.change_set_id : undefined;
  const undoAll = history.undo_all_command || (changeSetId ? `openmates history undo ${changeSetId}` : undefined);
  if (!undoAll) return;
  console.log(`\nUndo all: ${undoAll}`);
  for (const command of history.undo_entry_commands ?? []) console.log(`Undo part: ${command}`);
}

function printAskApplyResult(namespace: string, result: Record<string, unknown>, flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson(result);
    return;
  }
  const summary = typeof result.summary === "string" && result.summary.trim() ? result.summary : `Applied ${namespace} ask changes.`;
  console.log(summary);
  const changeSetId = typeof result.change_set_id === "string" ? result.change_set_id : undefined;
  if (changeSetId) console.log(`Change set: ${changeSetId}`);
  const history = result.history as WorkspaceHistoryResult | null | undefined;
  printHistoryCommands(history ?? {
    change_set: changeSetId ? { change_set_id: changeSetId } : undefined,
    undo_all_command: typeof result.undo_all_command === "string" ? result.undo_all_command : undefined,
    undo_entry_commands: Array.isArray(result.undo_entry_commands) ? result.undo_entry_commands.filter((command): command is string => typeof command === "string") : [],
  });
}

async function handleWorkspaceAskFallbackChat(
  client: OpenMatesClient,
  namespace: "task" | "plan" | "project" | "workflow",
  instruction: string,
  result: Record<string, unknown>,
  flags: Record<string, string | boolean>,
  redactor?: OutputRedactor,
): Promise<boolean> {
  if (result.fallback_to_chat !== true && result.outcome !== "fallback_to_chat") return false;
  const fallbackMessage = typeof result.fallback_message === "string"
    ? result.fallback_message
    : typeof result.summary === "string"
      ? result.summary
      : "Workspace ask needs more context.";
  if (flags.json !== true) {
    process.stderr.write(`Workspace ask needs chat context: ${fallbackMessage}\nStarting a new chat...\n`);
  }
  const chat = await sendMessageStreaming(
    client,
    {
      message: instruction,
      chatId: undefined,
      incognito: false,
      json: flags.json === true,
      autoApproveSubChats: flags["auto-approve"] === true,
      autoApproveMemories: flags["auto-approve-memories"] === true,
      acceptTaskProposals: flags["accept-task-proposals"] === true,
      piiDetection: flags["no-pii-detection"] !== true,
      taskUpdateJobs: false,
      responseTimeoutMs: parseResponseTimeoutMs(flags),
      ...teamContextFromFlags(flags),
    },
    redactor,
  );
  if (flags.json === true) {
    printJson({
      ...chat,
      workspace_ask_fallback: {
        outcome: "fallback_to_chat",
        fallback_message: fallbackMessage,
        namespace,
      },
    });
  }
  return true;
}

type ExactTaskAskInput = {
  encryptedUpdate?: Record<string, unknown>;
  exactDelete?: Record<string, unknown>;
};

type ExactPlanAskInput = {
  encryptedUpdate?: Record<string, unknown>;
};

type ExactProjectAskInput = {
  encryptedUpdate?: Record<string, unknown>;
  exactDelete?: Record<string, unknown>;
};

type ExactWorkflowAskInput = {
  exactUpdate?: Record<string, unknown>;
  exactAction?: Record<string, unknown>;
  selectedObjectId?: string | null;
};

type DecryptedProject = {
  projectId: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  pinned: boolean;
  archived: boolean;
  version: number | null;
  projectKey: Uint8Array;
  encrypted: ProjectRecord;
};

async function buildExactTaskAsk(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  instruction: string,
  scope: { status?: UserTaskStatus; chatId?: string; projectId?: string; planId?: string; labelHashes?: string[]; priority?: number; teamId?: string | null; personal?: boolean },
): Promise<ExactTaskAskInput | null> {
  const target = exactAskTarget(instruction, "task");
  if (!target) return looksLikeTaskMutationAsk(instruction) ? {} : null;
  const task = await tryResolveTask(client, masterKey, target, scope);
  if (!task) return {};
  if (isExactDeleteAsk(instruction, "task")) return { exactDelete: { task_id: task.taskId, version: task.version } };
  const title = renameValueFromInstruction(instruction);
  const status = taskStatusFromInstruction(instruction);
  if (title === undefined && status === undefined) return {};
  const patch = await buildUpdateUserTaskInput(task, masterKey, { title, status });
  return { encryptedUpdate: { task_id: task.taskId, patch } };
}

async function buildExactPlanAsk(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  instruction: string,
  scope: { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean },
): Promise<ExactPlanAskInput | null> {
  const target = exactAskTarget(instruction, "plan");
  if (!target) return looksLikePlanMutationAsk(instruction) ? {} : null;
  const plan = await tryResolvePlan(client, masterKey, target, scope);
  if (!plan) return {};
  const title = renameValueFromInstruction(instruction);
  const status = planStatusFromInstruction(instruction);
  if (title === undefined && status === undefined) return {};
  const patch = await buildUpdateUserPlanInput(plan, masterKey, { title, status });
  return { encryptedUpdate: { plan_id: plan.planId, patch } };
}

async function buildExactProjectAsk(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  instruction: string,
  flags: Record<string, string | boolean>,
): Promise<ExactProjectAskInput | null> {
  const target = exactAskTarget(instruction, "project");
  if (!target) return looksLikeProjectMutationAsk(instruction) ? {} : null;
  const project = await tryResolveProject(client, masterKey, target, flags);
  if (!project) return {};
  if (isExactDeleteAsk(instruction, "project")) {
    return { exactDelete: { project_id: project.projectId, ...(project.version !== null ? { version: project.version } : {}) } };
  }
  const name = renameValueFromInstruction(instruction);
  const archived = projectArchiveValueFromInstruction(instruction);
  if (name === undefined && archived === undefined) return {};
  const patch: Record<string, unknown> = {
    ...(project.version !== null ? { version: project.version } : {}),
    updated_at: nowSeconds(),
  };
  if (name !== undefined) patch.encrypted_name = await encryptWithAesGcmCombined(name, project.projectKey);
  if (archived !== undefined) patch.archived = archived;
  return { encryptedUpdate: { project_id: project.projectId, patch } };
}

async function buildExactWorkflowAsk(
  client: OpenMatesClient,
  instruction: string,
  flags: Record<string, string | boolean>,
): Promise<ExactWorkflowAskInput | null> {
  const target = exactAskTarget(instruction, "workflow");
  if (!target) return null;
  const workflow = await tryResolveWorkflow(client, target, flags);
  if (!workflow) return { selectedObjectId: target };
  const action = workflowActionFromInstruction(instruction);
  if (action) return { exactAction: { workflow_id: workflow.id, action } };
  const title = renameValueFromInstruction(instruction);
  if (title !== undefined) return { exactUpdate: { workflow_id: workflow.id, patch: { title } } };
  return { selectedObjectId: workflow.id };
}

function exactAskTarget(instruction: string, type: "task" | "plan" | "project" | "workflow"): string | null {
  const match = new RegExp(`@${type}:("[^"]+"|'[^']+'|[^\\s,;]+)`, "i").exec(instruction);
  if (!match?.[1]) return null;
  const value = stripMatchingQuotes(match[1].trim());
  return value.replace(/[.)!?]+$/, "").trim() || null;
}

function stripMatchingQuotes(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function renameValueFromInstruction(instruction: string): string | undefined {
  if (!/\b(rename|retitle|title|name|call)\b/i.test(instruction)) return undefined;
  const match = /\bto\s+(.+)$/i.exec(instruction);
  if (!match?.[1]) return undefined;
  const value = stripMatchingQuotes(match[1].trim()).replace(/[.]$/, "").trim();
  return value || undefined;
}

function isExactDeleteAsk(instruction: string, type: "task" | "project"): boolean {
  return new RegExp(`\\bdelete\\b[\\s\\S]*@${type}:`, "i").test(instruction)
    || new RegExp(`\\bremove\\s+@${type}:`, "i").test(instruction);
}

function taskStatusFromInstruction(instruction: string): UserTaskStatus | undefined {
  if (/\bbacklog\b/i.test(instruction)) return "backlog";
  if (/\b(to\s*do|todo)\b/i.test(instruction)) return "todo";
  if (/\b(in[-_\s]?progress|start|started)\b/i.test(instruction)) return "in_progress";
  if (/\b(block|blocked)\b/i.test(instruction)) return "blocked";
  if (/\b(done|complete|completed|finish|finished)\b/i.test(instruction)) return "done";
  return undefined;
}

function planStatusFromInstruction(instruction: string): UserPlanStatus | undefined {
  if (/\bunarchive\b/i.test(instruction)) return "active";
  if (/\barchive|archived\b/i.test(instruction)) return "archived";
  if (/\bactivate|resume|start\b/i.test(instruction)) return "active";
  if (/\bcomplete|completed|done\b/i.test(instruction)) return "completed";
  if (/\bblock|blocked\b/i.test(instruction)) return "blocked";
  return undefined;
}

function projectArchiveValueFromInstruction(instruction: string): boolean | undefined {
  if (/\bunarchive\b/i.test(instruction)) return false;
  if (/\barchive|archived\b/i.test(instruction)) return true;
  return undefined;
}

function workflowActionFromInstruction(instruction: string): "enable" | "disable" | "delete" | null {
  if (/\bdelete\b/i.test(instruction) || /\bremove\s+@workflow:/i.test(instruction)) return "delete";
  if (/\b(disable|turn\s+off|switch\s+off|pause)\b/i.test(instruction)) return "disable";
  if (/\b(enable|turn\s+on|switch\s+on|resume)\b/i.test(instruction)) return "enable";
  return null;
}

function looksLikeTaskMutationAsk(instruction: string): boolean {
  return /\b(mark|delete|remove|finish|complete|completed|done|blocked?)\b/i.test(instruction);
}

function looksLikePlanMutationAsk(instruction: string): boolean {
  return /\b(archive|unarchive|delete|remove|rename|retitle|activate|resume|complete|completed|done|blocked?)\b/i.test(instruction);
}

function looksLikeProjectMutationAsk(instruction: string): boolean {
  return /\b(archive|unarchive|delete|remove|rename|name|pin|unpin)\b/i.test(instruction);
}

async function tryResolveTask(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  target: string,
  scope: { status?: UserTaskStatus; chatId?: string; projectId?: string; planId?: string; labelHashes?: string[]; priority?: number; teamId?: string | null; personal?: boolean },
): Promise<DecryptedUserTask | null> {
  const tasks = await loadTasks(client, masterKey, { ...scope, status: undefined });
  try {
    return findTask(tasks, target);
  } catch {
    return singleExactNameMatch(tasks, target, (task) => task.title);
  }
}

async function tryResolvePlan(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  target: string,
  scope: { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean },
): Promise<DecryptedUserPlan | null> {
  const plans = await loadPlans(client, masterKey, { ...scope, status: undefined, activeOnly: undefined });
  try {
    return findPlan(plans, target);
  } catch {
    return singleExactNameMatch(plans, target, (plan) => plan.title);
  }
}

async function tryResolveProject(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  target: string,
  flags: Record<string, string | boolean>,
  context = teamContextFromFlags(flags),
): Promise<DecryptedProject | null> {
  const projects = await loadProjects(client, masterKey, flags, context);
  const idMatch = projects.find((project) => project.projectId === target);
  if (idMatch) return idMatch;
  const shortMatches = target.length >= 8 ? projects.filter((project) => project.projectId.startsWith(target)) : [];
  if (shortMatches.length > 1) throw new CliContractError("ambiguous_project", `Project '${target}' is ambiguous.`);
  if (shortMatches.length === 1) return shortMatches[0];
  const slugMatches = projects.filter((project) => objectSlugMatches(project.slug, target));
  if (slugMatches.length > 1) throw new CliContractError("ambiguous_project", `Project slug '${target}' is ambiguous.`);
  if (slugMatches.length === 1) return slugMatches[0];
  const normalized = normalizeAskLookup(target);
  const nameMatches = projects.filter((project) => normalizeAskLookup(project.name) === normalized);
  if (nameMatches.length > 1) throw new CliContractError("ambiguous_project", `Project '${target}' is ambiguous.`);
  return nameMatches[0] ?? null;
}

async function tryResolveWorkflow(
  client: OpenMatesClient,
  target: string,
  flags: Record<string, string | boolean>,
): Promise<WorkflowSummary | null> {
  const workflows = await client.listWorkflows(teamContextFromFlags(flags));
  const idMatch = workflows.find((workflow) => workflow.id === target);
  if (idMatch) return idMatch;
  const lowerTarget = target.toLowerCase();
  const shortMatches = target.length >= 8 ? workflows.filter((workflow) => workflow.id.toLowerCase().startsWith(lowerTarget)) : [];
  if (shortMatches.length > 1) throw new CliContractError("ambiguous_workflow", `Workflow '${target}' is ambiguous.`);
  if (shortMatches.length === 1) return shortMatches[0];
  const slugMatches = workflows.filter((workflow) => objectSlugMatches(workflow.slug, target));
  if (slugMatches.length > 1) throw new CliContractError("ambiguous_workflow", `Workflow slug '${target}' is ambiguous.`);
  if (slugMatches.length === 1) return slugMatches[0];
  return singleExactNameMatch(workflows, target, (workflow) => workflow.title);
}

async function requiredResolvedWorkflowId(
  client: OpenMatesClient,
  target: string,
  flags: Record<string, string | boolean>,
  _action: string,
): Promise<string> {
  // Chat-owned definitions are addressable by ID but absent from the reusable
  // library list. The API checks ownership on the requested resource.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target)) return target;
  const workflow = await tryResolveWorkflow(client, target, flags);
  if (!workflow) throw new Error(`Workflow '${target}' not found.`);
  return workflow.id;
}

function singleExactNameMatch<T>(items: T[], target: string, label: (item: T) => string): T | null {
  const normalized = normalizeAskLookup(target);
  const matches = items.filter((item) => normalizeAskLookup(label(item)) === normalized);
  return matches.length === 1 ? matches[0] : null;
}

function normalizeAskLookup(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

async function loadProjects(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  flags: Record<string, string | boolean>,
  context = teamContextFromFlags(flags),
): Promise<DecryptedProject[]> {
  const records = await client.listProjects({ includeArchived: true, ...context });
  const projects: DecryptedProject[] = [];
  for (const record of records) {
    const decrypted = await decryptProject(client, record, masterKey, context);
    if (decrypted) projects.push(decrypted);
  }
  return projects;
}

async function decryptProject(
  client: OpenMatesClient,
  record: ProjectRecord,
  masterKey: Uint8Array,
  context = {} as { teamId?: string | null; personal?: boolean },
): Promise<DecryptedProject | null> {
  void masterKey;
  if (!record.project_id) return null;
  const projectKey = await client.decryptProjectKey(record, context);
  return {
    projectId: record.project_id,
    slug: await decryptOptionalProjectField(record.encrypted_slug, projectKey),
    name: await decryptOptionalProjectField(record.encrypted_name, projectKey) || "(untitled project)",
    description: await decryptOptionalProjectField(record.encrypted_description, projectKey),
    icon: await decryptOptionalProjectField(record.encrypted_icon, projectKey),
    color: await decryptOptionalProjectField(record.encrypted_color, projectKey),
    pinned: record.pinned === true,
    archived: record.archived === true,
    version: typeof record.version === "number" ? record.version : null,
    projectKey,
    encrypted: record,
  };
}

async function decryptOptionalProjectField(value: string | null | undefined, projectKey: Uint8Array): Promise<string> {
  return value ? (await decryptWithAesGcmCombined(value, projectKey)) ?? "" : "";
}

async function requiredResolvedProject(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  target: string,
  flags: Record<string, string | boolean>,
  context = teamContextFromFlags(flags),
): Promise<DecryptedProject> {
  const project = await tryResolveProject(client, masterKey, target, flags, context);
  if (!project) throw new Error(`Project '${target}' not found.`);
  return project;
}

function appendUniqueId(existing: string[], id: string): string[] {
  return existing.includes(id) ? existing : [...existing, id];
}

function removeId(existing: string[], id: string): string[] {
  return existing.filter((existingId) => existingId !== id);
}

type PlanLinkKeyContext = {
  primaryChatId: string | null;
  primaryChatKey: Uint8Array | null;
  linkedProjectIds: string[];
  linkedProjectKeys: PlanProjectKey[];
};

async function resolvePlanLinkKeyContext(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  flags: Record<string, string | boolean>,
  input: { primaryChatId?: string | null; linkedProjectIds?: string[] },
): Promise<PlanLinkKeyContext> {
  let primaryChatId = input.primaryChatId ?? null;
  let primaryChatKey: Uint8Array | null = null;
  if (primaryChatId) {
    const resolved = await client.resolveChatKeyForContext(primaryChatId, teamContextFromFlags(flags));
    primaryChatId = resolved.chatId;
    primaryChatKey = resolved.chatKey;
  }
  const linkedProjectIds: string[] = [];
  const linkedProjectKeys: PlanProjectKey[] = [];
  for (const target of input.linkedProjectIds ?? []) {
    const project = await requiredResolvedProject(client, masterKey, target, flags);
    if (!linkedProjectIds.includes(project.projectId)) {
      linkedProjectIds.push(project.projectId);
      linkedProjectKeys.push({ projectId: project.projectId, projectKey: project.projectKey });
    }
  }
  return { primaryChatId, primaryChatKey, linkedProjectIds, linkedProjectKeys };
}

type AddToProjectStorageChoice = {
  targetMode: "save_only_in_openmates" | "store_on_remote_machine_and_include_in_git" | "store_local_only_on_remote_machine";
  source: ProjectSourceRecord | null;
};

type RemoteCopyProposal = {
  source_id: string;
  object_type: "chat" | "workflow";
  object_id: string;
  target_mode: AddToProjectStorageChoice["targetMode"];
  target_path: string;
  git_tracking_intent: "include_in_git" | "local_only" | "not_applicable";
  pii_scan_result: { found: boolean; categories: string[] };
  secret_scan_result: { found: boolean; patterns: string[] };
  diff_or_create_file_patch: { operation: "create_file"; path: string; content: string };
  approval_required: true;
  writes_files: false;
};

function rejectRemoteCopyFlags(flags: Record<string, string | boolean>): void {
  if (flags["remote-copy"] === true || flags["repo-copy"] === true || flags["remote-cache-copy"] === true) {
    throw new Error("Tasks and plans store encrypted Project links only; remote-machine copies are supported for chats/workflows as proposal output.");
  }
}

async function resolveAddToProjectStorageChoice(
  client: OpenMatesClient,
  project: DecryptedProject,
  flags: Record<string, string | boolean>,
  objectType: "chat" | "workflow",
): Promise<AddToProjectStorageChoice> {
  const sources = await client.listProjectSources(project.projectId);
  const source = sources[0] ?? null;
  if (flags["openmates-only"] === true && (flags["remote-copy"] === true || flags["repo-copy"] === true || flags["remote-cache-copy"] === true)) {
    throw new Error("Choose either --openmates-only or a remote-copy mode, not both.");
  }
  if (flags["repo-copy"] === true && flags["remote-cache-copy"] === true) {
    throw new Error("Choose only one remote-copy mode: --repo-copy or --remote-cache-copy.");
  }
  if (flags["repo-copy"] === true || (flags["remote-copy"] === true && objectType === "workflow")) {
    if (!source) throw new Error("Remote-copy proposals require a Project source.");
    return { targetMode: "store_on_remote_machine_and_include_in_git", source };
  }
  if (flags["remote-cache-copy"] === true || flags["remote-copy"] === true) {
    if (!source) throw new Error("Remote-copy proposals require a Project source.");
    return { targetMode: "store_local_only_on_remote_machine", source };
  }
  return { targetMode: "save_only_in_openmates", source };
}

async function createEncryptedProjectItem(
  client: OpenMatesClient,
  project: DecryptedProject,
  input: {
    itemType: "embed" | "chat" | "workflow";
    targetId: string;
    displayName: string;
    folderId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<Record<string, unknown>> {
  const timestamp = nowSeconds();
  return client.createProjectItem(project.projectId, {
    project_item_id: randomUUID(),
    folder_id: input.folderId ?? null,
    item_type: input.itemType,
    target_id: input.targetId,
    target_id_encrypted: await encryptWithAesGcmCombined(input.targetId, project.projectKey),
    encrypted_display_name: await encryptWithAesGcmCombined(input.displayName, project.projectKey),
    encrypted_note: await encryptWithAesGcmCombined("", project.projectKey),
    encrypted_metadata: await encryptWithAesGcmCombined(JSON.stringify(input.metadata ?? {}), project.projectKey),
    created_at: timestamp,
    updated_at: timestamp,
    position: timestamp,
  });
}

function printAddToProjectResult(
  result: { objectType: string; objectId: string; projectId: string; item?: Record<string, unknown>; targetMode: AddToProjectStorageChoice["targetMode"]; remoteCopyProposal?: RemoteCopyProposal | null },
  flags: Record<string, string | boolean>,
): void {
  if (flags.json === true) {
    printJson({ ...result, remote_copy_proposal: result.remoteCopyProposal ?? null });
    return;
  }
  console.log(`${result.objectType} added to Project: ${result.projectId}`);
  if (result.remoteCopyProposal) {
    console.log(`Remote-copy proposal: ${result.remoteCopyProposal.target_path}`);
    console.log("No remote files were written. Review and approve the proposal before applying it.");
  } else {
    console.log("Storage: encrypted OpenMates Project link only");
  }
}

function printRemoveFromProjectResult(
  result: { objectType: string; objectId: string; projectId: string; deleted: boolean; deletedCount?: number },
  flags: Record<string, string | boolean>,
): void {
  if (flags.json === true) {
    printJson(result);
    return;
  }
  console.log(result.deleted
    ? `${result.objectType} removed from Project: ${result.projectId}`
    : `${result.objectType} was not linked to Project: ${result.projectId}`);
}

function buildRemoteCopyProposal(input: {
  objectType: "chat" | "workflow";
  objectId: string;
  title: string;
  content: string;
  source: ProjectSourceRecord;
  targetMode: Exclude<AddToProjectStorageChoice["targetMode"], "save_only_in_openmates">;
  targetPath?: string;
}): RemoteCopyProposal {
  const extension = input.objectType === "workflow" ? "yml" : "md";
  const slug = slugifyProjectPath(input.title || input.objectId);
  const targetPath = input.targetPath || defaultRemoteCopyPath(input.objectType, slug, extension, input.source, input.targetMode);
  return {
    source_id: input.source.source_id,
    object_type: input.objectType,
    object_id: input.objectId,
    target_mode: input.targetMode,
    target_path: targetPath,
    git_tracking_intent: input.targetMode === "store_on_remote_machine_and_include_in_git" ? "include_in_git" : "local_only",
    pii_scan_result: scanPiiLikeText(input.content),
    secret_scan_result: scanSecretLikeText(input.content),
    diff_or_create_file_patch: { operation: "create_file", path: targetPath, content: input.content },
    approval_required: true,
    writes_files: false,
  };
}

function defaultRemoteCopyPath(
  objectType: "chat" | "workflow",
  slug: string,
  extension: string,
  source: ProjectSourceRecord,
  targetMode: Exclude<AddToProjectStorageChoice["targetMode"], "save_only_in_openmates">,
): string {
  if (targetMode === "store_local_only_on_remote_machine") {
    return `~/.openmates/remote-cache/${source.source_id}/exports/${objectType}/${slug}.${extension}`;
  }
  return objectType === "workflow"
    ? `.openmates/workflows/${slug}.yml`
    : `docs/openmates/chats/${slug}.md`;
}

function slugifyProjectPath(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return slug || "openmates-item";
}

function scanPiiLikeText(content: string): { found: boolean; categories: string[] } {
  const categories = new Set<string>();
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(content)) categories.add("email");
  if (/\b(?:\+?\d[\d .()-]{7,}\d)\b/.test(content)) categories.add("phone_or_number_sequence");
  return { found: categories.size > 0, categories: [...categories] };
}

function scanSecretLikeText(content: string): { found: boolean; patterns: string[] } {
  const patterns = new Set<string>();
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(content)) patterns.add("private_key");
  if (/\b(?:sk-(?:api|proj|live|test)|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN)\b/i.test(content)) patterns.add("api_token_marker");
  if (/\b[A-Za-z0-9_-]{32,}\b/.test(content)) patterns.add("long_token_like_string");
  return { found: patterns.size > 0, patterns: [...patterns] };
}

function buildChatRemoteCopyMarkdown(chat: ChatListItem, messages: DecryptedMessage[]): string {
  const timestampMs = chat.updatedAt && chat.updatedAt < 1e12 ? chat.updatedAt * 1000 : (chat.updatedAt ?? Date.now());
  let content = `# ${chat.title ?? "Untitled Chat"}\n\n`;
  content += `OpenMates chat ID: ${chat.id}\n`;
  content += `Exported at: ${new Date().toISOString()}\n`;
  content += `Last updated: ${new Date(timestampMs).toISOString()}\n\n---\n\n`;
  for (const msg of messages) {
    const msgTimestampMs = msg.createdAt < 1e12 ? msg.createdAt * 1000 : msg.createdAt;
    const role = msg.role === "user" ? "You" : (msg.senderName ?? "Assistant");
    content += `## ${role} - ${new Date(msgTimestampMs).toISOString()}\n\n`;
    const cleaned = msg.content.replace(/```(?:json_embed|json)\n[\s\S]*?\n```/g, "").trim();
    content += `${cleaned || "(empty message)"}\n\n`;
  }
  return content;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function workflowAskGraphFromFlags(flags: Record<string, string | boolean>): WorkflowGraph {
  if (typeof flags.graph === "string") return parseJsonFlag<WorkflowGraph>(flags.graph, "--graph");
  return {
    version: 1,
    trigger_node_id: "manual-trigger",
    nodes: [
      { id: "manual-trigger", type: "manual_trigger", title: "Manual trigger" },
      { id: "end", type: "end", title: "End" },
    ],
    edges: [{ from: "manual-trigger", to: "end" }],
  };
}

function parseHistoryRestoreState(value: string | boolean | undefined): "before" | "after" {
  if (value === undefined || value === false) return "after";
  if (value === "before" || value === "after") return value;
  throw new Error("--state must be before or after");
}

function historyEntryIdFromFlagsOrRest(flags: Record<string, string | boolean>, rest: string[], usage: string): string {
  const entryId = typeof flags.entry === "string" ? flags.entry : typeof flags["entry-id"] === "string" ? flags["entry-id"] : rest[1];
  if (!entryId) throw new Error(`Missing history entry ID. Usage: ${usage}`);
  return entryId;
}

function printObjectHistory(entries: Record<string, unknown>[], flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson({ entries });
    return;
  }
  if (entries.length === 0) {
    console.log("No history entries found.");
    return;
  }
  for (const entry of entries) {
    console.log(`${String(entry.entry_id ?? "-")}  ${String(entry.object_type ?? "-")}  ${String(entry.operation ?? "-")}  v${String(entry.version_before ?? "-")} -> v${String(entry.version_after ?? "-")}`);
  }
}

// ---------------------------------------------------------------------------
// User plans
// ---------------------------------------------------------------------------

async function handlePlans(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
  redactor?: OutputRedactor,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printPlansHelp();
    return;
  }

  const requiredCreateProjectIds = subcommand === "create" ? requiredPlanProjectFlags(flags) : undefined;
  if (subcommand === "ask") {
    const instruction = requiredAskInstruction(flags, rest, "openmates plans ask \"Prepare launch plan\"");
    if (!exactAskTarget(instruction, "plan") && !looksLikePlanMutationAsk(instruction)) requiredPlanProjectFlags(flags);
  }

  const masterKey = client.getMasterKeyBytes();
  const statusBelongsToChild = ["tasks", "assumptions", "success-criteria", "criterion", "criteria", "learning", "learnings", "check", "checks", "verification"].includes(subcommand);
  const scope = await resolvePlanScope(client, masterKey, flags, planScopeFromFlags(flags, { ignoreStatus: statusBelongsToChild }));

  if (subcommand === "dependencies") {
    const action = rest[0] ?? "list";
    const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, `dependencies ${action}`);
    if (action === "list") {
      const result = await client.getPlanDependencies(plan.planId);
      if (flags.json === true) printJson(result); else printDependencies(result);
      return;
    }
    const target = await resolveDependencyTarget(client, masterKey, flags.target ?? rest[2], taskScopeFromFlags(flags, masterKey), scope);
    const result = action === "add"
      ? await client.addPlanDependency(plan.planId, `${target.kind}:${target.id}`)
      : action === "remove"
        ? await client.removePlanDependency(plan.planId, target.kind, target.id)
        : null;
    if (!result) throw new Error("Usage: openmates plans dependencies list|add|remove <plan-id> --target plan:<id>|task:<id>");
    if (flags.json === true) printJson(result); else console.log(`Plan dependency ${action}ed: ${target.kind}:${target.id}`);
    await projectWorkRecoveryIfConfigured(client, masterKey, flags, plan.linkedProjectIds);
    return;
  }

  if (subcommand === "assumptions") {
    const action = rest[0] ?? "list";
    const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, `assumptions ${action}`);
    if (action === "list") {
      const assumptions = await client.listPlanAssumptions(plan.planId);
      if (flags.json === true) printJson({ assumptions }); else console.log(JSON.stringify(assumptions, null, 2));
      return;
    }
    const proof = parseAssumptionProofFlags(flags);
    const encryptedSources = proof.length ? await encryptPlanAssumptionSources(plan, masterKey, proof) : undefined;
    if (action === "create" || action === "add") {
      const assumption = await client.createPlanAssumption(plan.planId, {
        assumption_id: typeof flags.id === "string" ? flags.id : randomUUID(),
        encrypted_text: await encryptPlanAssumptionSources(plan, masterKey, requiredStringFlag(flags.text ?? rest.slice(2).join(" "), "--text <assumption>")),
        status: typeof flags.status === "string" ? flags.status : undefined,
        linked_sub_chat_id: typeof flags["sub-chat"] === "string" ? flags["sub-chat"] : undefined,
        encrypted_sources: encryptedSources,
        created_at: nowSeconds(), updated_at: nowSeconds(),
      });
      if (flags.json === true) printJson({ assumption }); else console.log(`Plan assumption added: ${assumption.assumption_id}`);
    } else if (action === "update") {
      const assumptionId = requiredStringFlag(flags.assumption ?? rest[2], "--assumption <id>");
      const patch: Record<string, unknown> = { updated_at: nowSeconds() };
      if (typeof flags.status === "string") patch.status = flags.status;
      if (typeof flags["sub-chat"] === "string") patch.linked_sub_chat_id = flags["sub-chat"];
      if (typeof flags.corrected === "string") patch.encrypted_corrected_text = await encryptPlanAssumptionSources(plan, masterKey, flags.corrected);
      if (encryptedSources) patch.encrypted_sources = encryptedSources;
      const assumption = await client.updatePlanAssumption(plan.planId, assumptionId, patch);
      if (flags.json === true) printJson({ assumption }); else console.log(`Plan assumption updated: ${assumption.assumption_id}`);
    } else throw new Error("Usage: openmates plans assumptions list|create|update <plan-id> [--assumption <id>] [--proof-embed|--proof-file|--proof-url]");
    await projectWorkRecoveryIfConfigured(client, masterKey, flags, plan.linkedProjectIds);
    return;
  }

  if (subcommand === "revisions") {
    const action = rest[0] ?? "list";
    const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, `revisions ${action}`);
    if (action === "list") {
      const revisions = await client.listPlanRevisions(plan.planId);
      if (flags.json === true) printJson({ revisions }); else console.log(JSON.stringify(revisions, null, 2));
      return;
    }
    if (action === "status") {
      const approval = await client.getPlanApprovalStatus(plan.planId);
      if (flags.json === true) printJson({ approval }); else console.log(JSON.stringify(approval, null, 2));
      return;
    }
    if (action === "diff") throw new Error("Revision diffs are reviewed in the authenticated web review page; use submit-for-review to print its URL.");
    if (action !== "submit-for-review") throw new Error("Usage: openmates plans revisions list|submit-for-review|status|diff <plan-id>");
    const snapshot = JSON.stringify(planToJson(plan));
    const revision = await client.submitPlanRevision(plan.planId, { fingerprint: createHash("sha256").update(snapshot).digest("hex"), encrypted_snapshot: await encryptPlanAssumptionSources(plan, masterKey, snapshot), created_at: nowSeconds() });
    const reviewUrl = `${deriveAppUrl(client.apiUrl)}/plans/${plan.planId}/review?revision=${revision.revision_id}`;
    if (flags.json === true) printJson({ revision, review_url: reviewUrl }); else console.log(`Plan revision submitted for web review: ${reviewUrl}`);
    await projectWorkRecoveryIfConfigured(client, masterKey, flags, plan.linkedProjectIds);
    return;
  }

  if (rest[0] === "add-to-project") {
    rejectRemoteCopyFlags(flags);
    if (flags.folder !== undefined) {
      throw new Error("Plan folder placement in Projects requires Project item folder support and is not available in this CLI slice.");
    }
    const projectId = requiredStringFlag(rest[1], "<project-id>");
    const plan = await requiredResolvedPlan(client, masterKey, subcommand, scope, "add-to-project");
    const linkedProjectIds = appendUniqueId(plan.linkedProjectIds, projectId);
    const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, {
      primaryChatId: plan.primaryChatId,
      linkedProjectIds,
    });
    const patch = await buildUpdateUserPlanInput(plan, masterKey, {
      primaryChatId: linkContext.primaryChatId,
      primaryChatKey: linkContext.primaryChatKey,
      linkedProjectIds: linkContext.linkedProjectIds,
      linkedProjectKeys: linkContext.linkedProjectKeys,
    });
    const updated = await client.updateUserPlan(plan.planId, patch);
    printPlanOutput(await decryptUserPlan(updated, masterKey), flags);
    return;
  }

  if (rest[0] === "remove-from-project") {
    rejectRemoteCopyFlags(flags);
    const project = await requiredResolvedProject(client, masterKey, requiredStringFlag(rest[1], "<project-id>"), flags);
    const plan = await requiredResolvedPlan(client, masterKey, subcommand, scope, "remove-from-project");
    const linkedProjectIds = removeId(plan.linkedProjectIds, project.projectId);
    const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, {
      primaryChatId: plan.primaryChatId,
      linkedProjectIds,
    });
    const patch = await buildUpdateUserPlanInput(plan, masterKey, {
      primaryChatId: linkContext.primaryChatId,
      primaryChatKey: linkContext.primaryChatKey,
      linkedProjectIds: linkContext.linkedProjectIds,
      linkedProjectKeys: linkContext.linkedProjectKeys,
    });
    const updated = await client.updateUserPlan(plan.planId, patch);
    printPlanOutput(await decryptUserPlan(updated, masterKey), flags);
    return;
  }

  if (subcommand === "list" || subcommand === "status") {
    if (subcommand === "status" && rest[0]) {
      const plan = await resolvePlan(client, masterKey, rest[0], scope);
      printPlanOutput(plan, flags);
      return;
    }
    const plans = await loadPlans(client, masterKey, scope);
    if (flags.json === true) printJson({ plans: plans.map(planToJson) });
    else console.log(renderPlanList(plans));
    return;
  }

  if (subcommand === "show") {
    const id = rest[0];
    if (!id) throw new Error("Missing plan ID. Usage: openmates plans show <plan-id|short-id>");
    const plan = await resolvePlan(client, masterKey, id, scope);
    printPlanOutput(plan, flags);
    return;
  }

  if (subcommand === "history") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], scope, "history");
    printObjectHistory(await client.listObjectHistory("plan", plan.planId, typeof flags.limit === "string" ? Number(flags.limit) : 50), flags);
    return;
  }

  if (subcommand === "restore") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], scope, "restore");
    const entryId = historyEntryIdFromFlagsOrRest(flags, rest, "openmates plans restore <plan-id|short-id> --entry <history-entry-id>");
    const result = await client.restoreObjectHistory("plan", plan.planId, entryId, parseHistoryRestoreState(flags.state));
    if (flags.json === true) printJson(result);
    else {
      console.log(`Plan restored: ${plan.shortId}`);
      printHistoryCommands(result.history as WorkspaceHistoryResult | null | undefined);
    }
    return;
  }

  if (subcommand === "ask") {
    const instruction = requiredAskInstruction(flags, rest, "openmates plans ask \"Prepare launch plan\"");
    const exactAsk = await buildExactPlanAsk(client, masterKey, instruction, scope);
    if (exactAsk) {
      const result = await client.askUserPlans({ instruction, ...exactAsk });
      if (await handleWorkspaceAskFallbackChat(client, "plan", instruction, result, flags, redactor)) return;
      printAskApplyResult("plan", await preparePlanAskOutput(result, masterKey), flags);
      return;
    }
    const requestedProjectIds = requiredPlanProjectFlags(flags);
    const proposal = isShortWorkspaceAsk(instruction)
      ? { title: instruction, goal: instruction }
      : extractRecord(await client.planUserPlanAsk({ instruction }), "proposed_plan");
    const title = requiredString(proposal, "title", instruction);
    const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, {
      primaryChatId: typeof flags.chat === "string" ? flags.chat : null,
      linkedProjectIds: requestedProjectIds,
    });
    const input = await buildCreateUserPlanInput(masterKey, {
      title,
      goal: typeof flags.goal === "string" ? flags.goal : typeof flags.summary === "string" ? flags.summary : optionalString(proposal, "goal") ?? optionalString(proposal, "summary") ?? title,
      status: normalizePlanStatus(typeof flags.status === "string" ? flags.status : undefined),
      slug: typeof flags.slug === "string" ? flags.slug : undefined,
      primaryChatId: linkContext.primaryChatId,
      primaryChatKey: linkContext.primaryChatKey,
      linkedProjectIds: linkContext.linkedProjectIds,
      linkedProjectKeys: linkContext.linkedProjectKeys,
    });
    const result = await client.askUserPlans({ instruction, encryptedCreate: input });
    if (await handleWorkspaceAskFallbackChat(client, "plan", instruction, result, flags, redactor)) return;
    printAskApplyResult("plan", await preparePlanAskOutput(result, masterKey), flags);
    return;
  }

  if (subcommand === "create") {
    const title = planTitleFromFlagsOrRest(flags, rest);
    const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, {
      primaryChatId: typeof flags.chat === "string" ? flags.chat : null,
      linkedProjectIds: requiredCreateProjectIds,
    });
    const input = await buildCreateUserPlanInput(masterKey, {
      title,
      goal: requiredPlanGoal(flags),
      scopeIn: typeof flags["scope-in"] === "string" ? flags["scope-in"] : "",
      scopeOut: typeof flags["scope-out"] === "string" ? flags["scope-out"] : "",
      userFlows: parsePlanUserFlowsFlag(flags["user-flows"]),
      assumptions: typeof flags.assumptions === "string" ? flags.assumptions : "",
      openQuestions: typeof flags["open-questions"] === "string" ? flags["open-questions"] : "",
      constraints: typeof flags.constraints === "string" ? flags.constraints : "",
      decisions: typeof flags.decisions === "string" ? flags.decisions : "",
      risks: typeof flags.risks === "string" ? flags.risks : "",
      referencePatterns: typeof flags["reference-patterns"] === "string" ? flags["reference-patterns"] : "",
      context: typeof flags.context === "string" ? flags.context : "",
      status: normalizePlanStatus(typeof flags.status === "string" ? flags.status : undefined),
      slug: typeof flags.slug === "string" ? flags.slug : undefined,
      primaryChatId: linkContext.primaryChatId,
      primaryChatKey: linkContext.primaryChatKey,
      linkedProjectIds: linkContext.linkedProjectIds,
      linkedProjectKeys: linkContext.linkedProjectKeys,
      plannerFocusId: typeof flags.focus === "string" ? flags.focus : null,
    });
    const created = await client.createUserPlan(input);
    printPlanOutput(await decryptUserPlan(created, masterKey), flags);
    return;
  }

  if (subcommand === "delete") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], scope, "delete");
    if (flags.confirm !== true) throw new Error("Deleting a plan requires --confirm.");
    const result = await client.deleteUserPlan(plan.planId, plan.version);
    if (flags.json === true) printJson(result);
    else console.log(`Plan deleted: ${plan.shortId}`);
    await projectWorkRecoveryIfConfigured(client, masterKey, flags, plan.linkedProjectIds);
    return;
  }

  if (subcommand === "edit" || subcommand === "update") {
    const id = rest[0];
    if (!id) throw new Error(`Missing plan ID. Usage: openmates plans ${subcommand} <plan-id|short-id> [--title ...]`);
    const hasChatRelink = flags.chat !== undefined;
    const hasProjectRelink = flags.project !== undefined || flags.projects !== undefined;
    const resolveScope = hasChatRelink || hasProjectRelink
      ? { ...scope, chatId: hasChatRelink ? undefined : scope.chatId, projectId: hasProjectRelink ? undefined : scope.projectId }
      : scope;
    const plan = await resolvePlan(client, masterKey, id, resolveScope);
    const linkContext = hasChatRelink || hasProjectRelink
      ? await resolvePlanLinkKeyContext(client, masterKey, flags, {
        primaryChatId: flags.chat === true ? null : typeof flags.chat === "string" ? flags.chat : plan.primaryChatId,
        linkedProjectIds: hasProjectRelink ? splitCsvFlag(flags.project ?? flags.projects) : plan.linkedProjectIds,
      })
      : null;
    const patch = await buildUpdateUserPlanInput(plan, masterKey, {
      title: typeof flags.title === "string" ? flags.title : undefined,
      goal: typeof flags.goal === "string" ? flags.goal : undefined,
      scopeIn: typeof flags["scope-in"] === "string" ? flags["scope-in"] : undefined,
      scopeOut: typeof flags["scope-out"] === "string" ? flags["scope-out"] : undefined,
      userFlows: flags["user-flows"] === undefined ? undefined : parsePlanUserFlowsFlag(flags["user-flows"]),
      assumptions: typeof flags.assumptions === "string" ? flags.assumptions : undefined,
      openQuestions: typeof flags["open-questions"] === "string" ? flags["open-questions"] : undefined,
      constraints: typeof flags.constraints === "string" ? flags.constraints : undefined,
      decisions: typeof flags.decisions === "string" ? flags.decisions : undefined,
      risks: typeof flags.risks === "string" ? flags.risks : undefined,
      referencePatterns: typeof flags["reference-patterns"] === "string" ? flags["reference-patterns"] : undefined,
      context: typeof flags.context === "string" ? flags.context : undefined,
      status: normalizePlanStatus(typeof flags.status === "string" ? flags.status : undefined),
      slug: typeof flags.slug === "string" ? flags.slug : undefined,
      primaryChatId: hasChatRelink ? linkContext?.primaryChatId ?? null : undefined,
      primaryChatKey: linkContext?.primaryChatKey ?? undefined,
      linkedProjectIds: hasProjectRelink ? linkContext?.linkedProjectIds ?? [] : undefined,
      linkedProjectKeys: linkContext?.linkedProjectKeys,
      plannerFocusId: flags.focus === true ? null : typeof flags.focus === "string" ? flags.focus : undefined,
    });
    const updated = await client.updateUserPlan(plan.planId, patch);
    printPlanOutput(await decryptUserPlan(updated, masterKey), flags);
    return;
  }

  if (subcommand === "approve" || subcommand === "activate") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], { ...scope, chatId: undefined }, subcommand);
    const chatId = typeof flags.chat === "string" ? flags.chat : plan.primaryChatId;
    if (!chatId) throw new Error("Activating a plan requires a primary chat. Pass --chat <chat-id>.");
    const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, {
      primaryChatId: chatId,
      linkedProjectIds: plan.linkedProjectIds,
    });
    const wrapperPatch = await buildUpdateUserPlanInput(plan, masterKey, {
      primaryChatId: linkContext.primaryChatId,
      primaryChatKey: linkContext.primaryChatKey,
      linkedProjectIds: linkContext.linkedProjectIds,
      linkedProjectKeys: linkContext.linkedProjectKeys,
    });
    const activated = await client.activateUserPlan(plan.planId, { version: plan.version, chat_id: linkContext.primaryChatId, key_wrappers: wrapperPatch.key_wrappers });
    printPlanOutput(await decryptUserPlan(activated, masterKey), flags);
    return;
  }

  if (subcommand === "attach") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], { ...scope, chatId: undefined }, "attach");
    const chatId = typeof flags.chat === "string" ? flags.chat : plan.primaryChatId;
    if (!chatId) throw new Error("Attaching a plan requires --chat <chat-id> for this CLI slice.");
    const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, {
      primaryChatId: chatId,
      linkedProjectIds: plan.linkedProjectIds,
    });
    const wrapperPatch = await buildUpdateUserPlanInput(plan, masterKey, {
      primaryChatId: linkContext.primaryChatId,
      primaryChatKey: linkContext.primaryChatKey,
      linkedProjectIds: linkContext.linkedProjectIds,
      linkedProjectKeys: linkContext.linkedProjectKeys,
    });
    const attached = await client.attachUserPlan(plan.planId, { version: plan.version, chat_id: linkContext.primaryChatId, key_wrappers: wrapperPatch.key_wrappers });
    printPlanOutput(await decryptUserPlan(attached, masterKey), flags);
    return;
  }

  if (subcommand === "start") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], scope, "start");
    const started = await client.startUserPlan(plan.planId, { version: plan.version, updated_at: Math.floor(Date.now() / 1000) });
    printPlanOutput(await decryptUserPlan(started, masterKey), flags);
    return;
  }

  if (subcommand === "pause" || subcommand === "resume" || subcommand === "archive") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], scope, subcommand);
    const status: UserPlanStatus = subcommand === "resume" ? "active" : subcommand === "archive" ? "archived" : "awaiting_confirmation";
    const updated = await client.updateUserPlan(plan.planId, { version: plan.version, status, updated_at: Math.floor(Date.now() / 1000) });
    printPlanOutput(await decryptUserPlan(updated, masterKey), flags);
    return;
  }

  if (subcommand === "complete" || subcommand === "done") {
    const plan = await requiredResolvedPlan(client, masterKey, rest[0], scope, subcommand);
    const completed = await client.completeUserPlan(plan.planId, { version: plan.version, updated_at: Math.floor(Date.now() / 1000) });
    printPlanOutput(await decryptUserPlan(completed, masterKey), flags);
    return;
  }

  if (subcommand === "tasks") {
    const action = rest[0];
    const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, `tasks ${action ?? ""}`.trim());
    const taskFlags = { ...flags, plan: plan.planId };
    await handleTasks(client, action, rest.slice(2), taskFlags, redactor);
    return;
  }

  const textSection = PLAN_TEXT_SECTIONS[subcommand];
  if (textSection) {
    await handlePlanTextSection(client, masterKey, textSection, rest, flags, scope);
    return;
  }

  if (subcommand === "success-criteria" || subcommand === "criterion" || subcommand === "criteria") {
    const action = rest[0];
    if (!["add", "create", "edit", "update", "remove", "delete"].includes(action ?? "")) throw new Error("Usage: openmates plans success-criteria add|edit|remove <plan-id> ...");
    const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "criteria add");
    if (action === "remove" || action === "delete") {
      const criterionId = requiredStringFlag(flags.criterion ?? rest[2], "--criterion <criterion-id>");
      const result = await client.deletePlanCriterion(plan.planId, criterionId);
      if (flags.json === true) printJson(result);
      else console.log(`Plan success criterion removed: ${criterionId}`);
      return;
    }
    if (action === "edit" || action === "update") {
      const criterionId = requiredStringFlag(flags.criterion ?? rest[2], "--criterion <criterion-id>");
      const patch: Partial<UserPlanCriterionRecord> = {
        status: typeof flags.status === "string" ? flags.status as UserPlanCriterionRecord["status"] : undefined,
        required: flags.required === true ? true : flags.optional === true ? false : undefined,
        verification_ids: flags.verification || flags.verifications ? splitCsvFlag(flags.verification ?? flags.verifications) : undefined,
        updated_at: Math.floor(Date.now() / 1000),
      };
      const updated = await client.updatePlanCriterion(plan.planId, criterionId, patch);
      if (flags.json === true) printJson({ criterion: updated });
      else console.log(`Plan success criterion updated: ${updated.criterion_id}`);
      return;
    }
    const text = requiredStringFlag(flags.text ?? rest.slice(2).join(" "), "--text <criterion>");
    const criterion = await buildCreatePlanCriterionInput(plan, masterKey, {
      criterionId: typeof flags.id === "string" ? flags.id : undefined,
      text,
      type: typeof flags.type === "string" ? flags.type : undefined,
      status: typeof flags.status === "string" ? flags.status : undefined,
      required: flags.required === true ? true : flags.optional === true ? false : undefined,
      linkedTaskIds: splitCsvFlag(flags.task ?? flags.tasks),
      verificationIds: splitCsvFlag(flags.verification ?? flags.verifications),
    });
    const created = await client.createPlanCriterion(plan.planId, criterion);
    if (flags.json === true) printJson({ criterion: created });
    else console.log(`Plan success criterion added: ${created.criterion_id}`);
    return;
  }

  if (subcommand === "learning" || subcommand === "learnings") {
    const action = rest[0];
    if (action === "list") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "learnings list");
      const learnings = await loadPlanLearnings(client, masterKey, plan);
      if (flags.json === true) printJson({ learnings: learnings.map(planLearningToJson) });
      else console.log(renderPlanLearningList(learnings));
      return;
    }
    if (action === "show") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "learnings show");
      const learningId = requiredStringFlag(flags.learning ?? rest[2], "--learning <learning-id>");
      const learning = findPlanLearning(await loadPlanLearnings(client, masterKey, plan), learningId);
      printPlanLearningOutput(learning, flags);
      return;
    }
    if (action === "add" || action === "create") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "learnings add");
      const title = requiredStringFlag(flags.title ?? rest.slice(2).join(" "), "--title <title>");
      const input = await buildCreatePlanLearningInput(plan, masterKey, {
        learningId: typeof flags.id === "string" ? flags.id : undefined,
        type: normalizeLearningType(typeof flags.type === "string" ? flags.type : undefined) ?? "workflow_improvement",
        targetKind: normalizeLearningTargetKind(typeof flags.target === "string" ? flags.target : typeof flags["target-kind"] === "string" ? flags["target-kind"] : undefined) ?? "workflow",
        status: normalizeLearningStatus(typeof flags.status === "string" ? flags.status : undefined),
        severity: normalizeLearningLevel(typeof flags.severity === "string" ? flags.severity : undefined),
        confidence: normalizeLearningLevel(typeof flags.confidence === "string" ? flags.confidence : undefined),
        linkedTaskIds: splitCsvFlag(flags.task ?? flags.tasks),
        linkedCheckIds: splitCsvFlag(flags.check ?? flags.checks),
        title,
        observation: typeof flags.observation === "string" ? flags.observation : undefined,
        rootCause: typeof flags["root-cause"] === "string" ? flags["root-cause"] : undefined,
        suggestedChange: typeof flags.change === "string" ? flags.change : typeof flags["suggested-change"] === "string" ? flags["suggested-change"] : undefined,
        evidenceSummary: typeof flags.evidence === "string" ? flags.evidence : typeof flags.summary === "string" ? flags.summary : undefined,
        taskDraft: typeof flags["task-draft"] === "string" ? flags["task-draft"] : undefined,
        rejectionReason: typeof flags["rejection-reason"] === "string" ? flags["rejection-reason"] : undefined,
      });
      const created = await client.createPlanLearning(plan.planId, input);
      printPlanLearningOutput(await decryptPlanLearning(plan, created, masterKey), flags);
      return;
    }
    if (action === "edit" || action === "update") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "learnings edit");
      const learningId = requiredStringFlag(flags.learning ?? rest[2], "--learning <learning-id>");
      const patch = await buildUpdatePlanLearningInput(plan, masterKey, {
        status: normalizeLearningStatus(typeof flags.status === "string" ? flags.status : undefined),
        severity: flags.severity === true ? null : normalizeLearningLevel(typeof flags.severity === "string" ? flags.severity : undefined),
        confidence: flags.confidence === true ? null : normalizeLearningLevel(typeof flags.confidence === "string" ? flags.confidence : undefined),
        linkedTaskIds: flags.task || flags.tasks ? splitCsvFlag(flags.task ?? flags.tasks) : undefined,
        linkedCheckIds: flags.check || flags.checks ? splitCsvFlag(flags.check ?? flags.checks) : undefined,
        appliedTaskId: flags["applied-task"] === true ? null : typeof flags["applied-task"] === "string" ? flags["applied-task"] : undefined,
        title: typeof flags.title === "string" ? flags.title : undefined,
        observation: typeof flags.observation === "string" ? flags.observation : undefined,
        rootCause: typeof flags["root-cause"] === "string" ? flags["root-cause"] : undefined,
        suggestedChange: typeof flags.change === "string" ? flags.change : typeof flags["suggested-change"] === "string" ? flags["suggested-change"] : undefined,
        evidenceSummary: typeof flags.evidence === "string" ? flags.evidence : typeof flags.summary === "string" ? flags.summary : undefined,
        taskDraft: typeof flags["task-draft"] === "string" ? flags["task-draft"] : undefined,
        rejectionReason: typeof flags["rejection-reason"] === "string" ? flags["rejection-reason"] : undefined,
      });
      const updated = await client.updatePlanLearning(plan.planId, learningId, patch);
      printPlanLearningOutput(await decryptPlanLearning(plan, updated, masterKey), flags);
      return;
    }
    if (action === "remove" || action === "delete") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "learnings remove");
      const learningId = requiredStringFlag(flags.learning ?? rest[2], "--learning <learning-id>");
      const result = await client.deletePlanLearning(plan.planId, learningId);
      if (flags.json === true) printJson(result);
      else console.log(`Plan learning removed: ${learningId}`);
      return;
    }
    if (action === "create-tasks") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "learnings create-tasks");
      const learningIds = splitCsvFlag(flags.learning ?? flags.learnings).concat(rest.slice(2));
      if (flags.all !== true && learningIds.length === 0) throw new Error("Select at least one learning with --learning <learning-id>, or pass --all.");
      const learnings = await loadPlanLearnings(client, masterKey, plan);
      const selected = flags.all === true ? learnings : learningIds.map((learningId) => findPlanLearning(learnings, learningId));
      for (const learning of selected) {
        if (finalizedLearningNeedsTaskSafetyScan(learning)) assertSafeLearningTaskDraft(learning.taskDraft);
      }
      const timestamp = Math.floor(Date.now() / 1000);
      const result = await client.createPlanLearningTasks(plan.planId, {
        all: flags.all === true,
        learning_ids: flags.all === true ? undefined : learningIds,
        created_at: timestamp,
        updated_at: timestamp,
      });
      const tasks = await decryptUserTasks(result.tasks, masterKey);
      if (flags.json === true) printJson({ tasks: tasks.map(taskToJson), skipped: result.skipped });
      else {
        console.log(renderTaskList(tasks));
        if (result.skipped.length > 0) {
          const skipped = result.skipped.map((item) => `${item.learning_id ?? "unknown"}:${item.reason ?? "unknown"}`).join(", ");
          console.log(`Skipped learnings: ${skipped}`);
        }
      }
      return;
    }
    throw new Error("Usage: openmates plans learnings list <plan-id>, add <plan-id> --title <title>, edit <plan-id> --learning <id>, or create-tasks <plan-id> --learning <id>");
  }

  if (subcommand === "check" || subcommand === "checks" || subcommand === "verification") {
    const action = rest[0];
    if (action === "remove" || action === "delete") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "checks remove");
      const verificationId = requiredStringFlag(flags.verification ?? flags.check ?? rest[2], "--check <check-id>");
      const result = await client.deletePlanVerification(plan.planId, verificationId);
      if (flags.json === true) printJson(result);
      else console.log(`Plan check removed: ${verificationId}`);
      return;
    }
    if (action === "edit" || action === "update") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "checks edit");
      const verificationId = requiredStringFlag(flags.verification ?? flags.check ?? rest[2], "--check <check-id>");
      const patch = await buildUpdatePlanVerificationInput(plan, masterKey, {
        kind: typeof flags.kind === "string" ? flags.kind : typeof flags.type === "string" ? flags.type : undefined,
        phase: typeof flags.phase === "string" ? flags.phase : undefined,
        status: parsePlanVerificationStatus(flags.status),
        lifecycleStatus: flags.lifecycle === true ? null : typeof flags.lifecycle === "string" ? flags.lifecycle : typeof flags["lifecycle-status"] === "string" ? flags["lifecycle-status"] : undefined,
        requiredForDone: flags.required === true ? true : flags.optional === true ? false : undefined,
        covers: flags.cover || flags.covers ? splitCsvFlag(flags.cover ?? flags.covers) : undefined,
        sourceHash: flags["source-hash"] === true ? null : typeof flags["source-hash"] === "string" ? flags["source-hash"] : undefined,
        score: parseOptionalNumberFlag(flags.score, "--score"),
        threshold: parseOptionalNumberFlag(flags.threshold, "--threshold"),
        confidence: flags.confidence === true ? null : typeof flags.confidence === "string" ? flags.confidence : undefined,
        linkedSubChatId: flags["sub-chat"] === true ? null : typeof flags["sub-chat"] === "string" ? flags["sub-chat"] : undefined,
        sourceEmbedId: flags.embed === true ? null : typeof flags.embed === "string" ? flags.embed : typeof flags["source-embed"] === "string" ? flags["source-embed"] : undefined,
        runnerKind: flags.runner === true ? null : typeof flags.runner === "string" ? flags.runner : typeof flags["runner-kind"] === "string" ? flags["runner-kind"] : undefined,
        description: typeof flags.description === "string" ? flags.description : undefined,
        command: typeof flags.command === "string" ? flags.command : undefined,
        evaluationPrompt: typeof flags.prompt === "string" ? flags.prompt : typeof flags["evaluation-prompt"] === "string" ? flags["evaluation-prompt"] : undefined,
        evaluatorInstructions: typeof flags.instructions === "string" ? flags.instructions : typeof flags["evaluator-instructions"] === "string" ? flags["evaluator-instructions"] : undefined,
        expectedResult: typeof flags.expected === "string" ? flags.expected : typeof flags["expected-result"] === "string" ? flags["expected-result"] : undefined,
        sourcePath: typeof flags.path === "string" ? flags.path : typeof flags["source-path"] === "string" ? flags["source-path"] : undefined,
        redPhaseReason: typeof flags["red-phase-reason"] === "string" ? flags["red-phase-reason"] : undefined,
      });
      const updated = await client.updatePlanVerification(plan.planId, verificationId, patch);
      if (flags.json === true) printJson({ verification: updated });
      else console.log(`Plan check updated: ${updated.verification_id}`);
      return;
    }
    if (action === "add" || action === "create") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "checks add");
      const kind = requiredStringFlag(flags.kind ?? flags.type, "--kind <manual_check|command|ai_evaluator>");
      const verification = await buildCreatePlanVerificationInput(plan, masterKey, {
        verificationId: typeof flags.id === "string" ? flags.id : undefined,
        kind,
        phase: typeof flags.phase === "string" ? flags.phase : undefined,
        status: parsePlanVerificationStatus(flags.status, "pending"),
        requiredForDone: flags.required === true ? true : flags.optional === true ? false : undefined,
        covers: splitCsvFlag(flags.cover ?? flags.covers),
        threshold: parseOptionalNumberFlag(flags.threshold, "--threshold"),
        linkedTaskId: typeof flags.task === "string" ? flags.task : null,
        runId: typeof flags.run === "string" ? flags.run : null,
        command: typeof flags.command === "string" ? flags.command : undefined,
        evaluationPrompt: typeof flags.prompt === "string" ? flags.prompt : typeof flags["evaluation-prompt"] === "string" ? flags["evaluation-prompt"] : undefined,
        expectedResult: typeof flags.expected === "string" ? flags.expected : typeof flags["expected-result"] === "string" ? flags["expected-result"] : undefined,
      });
      const created = await client.createPlanVerification(plan.planId, verification);
      if (flags.json === true) printJson({ verification: created });
      else console.log(`Plan check added: ${created.verification_id}`);
      return;
    }
    if (action === "evidence" || action === "record") {
      const plan = await requiredResolvedPlan(client, masterKey, rest[1], { ...scope, status: undefined }, "checks evidence");
      const verificationId = requiredStringFlag(flags.verification ?? flags.check ?? rest[2], "--verification <verification-id>");
      const evidence = await buildPlanVerificationEvidenceInput(plan, masterKey, {
        status: parsePlanVerificationStatus(flags.status, undefined, true)!,
        score: parseOptionalNumberFlag(flags.score, "--score"),
        threshold: parseOptionalNumberFlag(flags.threshold, "--threshold"),
        confidence: flags.confidence === true ? null : typeof flags.confidence === "string" ? flags.confidence : undefined,
        runId: flags.run === true ? null : typeof flags.run === "string" ? flags.run : undefined,
        resultSummary: typeof flags.summary === "string" ? flags.summary : undefined,
        requiredFixes: typeof flags["required-fixes"] === "string" ? flags["required-fixes"] : undefined,
      });
      const updated = await client.addPlanVerificationEvidence(plan.planId, verificationId, evidence);
      if (flags.json === true) printJson({ verification: updated });
      else console.log(`Plan check evidence recorded: ${updated.verification_id}`);
      return;
    }
    throw new Error("Usage: openmates plans checks add <plan-id> --kind <kind> or openmates plans checks evidence <plan-id> --verification <id> --status <status>");
  }

  throw new Error(`Unknown plans command '${subcommand}'. Run 'openmates plans --help'.`);
}

function planScopeFromFlags(
  flags: Record<string, string | boolean>,
  options: { ignoreStatus?: boolean } = {},
): { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean } {
  return {
    status: options.ignoreStatus ? undefined : normalizePlanStatus(typeof flags.status === "string" ? flags.status : undefined),
    chatId: typeof flags.chat === "string" ? flags.chat : undefined,
    projectId: typeof flags.project === "string" ? flags.project : undefined,
    activeOnly: flags.active === true ? true : undefined,
    ...teamContextFromFlags(flags),
  };
}

async function resolvePlanScope(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  flags: Record<string, string | boolean>,
  scope: { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean },
): Promise<typeof scope> {
  let chatId = scope.chatId;
  if (chatId) {
    const resolved = await client.resolveChatKeyForContext(chatId, teamContextFromFlags(flags));
    chatId = resolved.chatId;
  }
  let projectId = scope.projectId;
  if (projectId) projectId = (await requiredResolvedProject(client, masterKey, projectId, flags)).projectId;
  return { ...scope, chatId, projectId };
}

async function loadPlans(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  scope: { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean },
): Promise<DecryptedUserPlan[]> {
  const records = await client.listUserPlans(scope);
  return decryptUserPlansForCli(records, masterKey, console.error);
}

async function loadPlanLearnings(client: OpenMatesClient, masterKey: Uint8Array, plan: DecryptedUserPlan): Promise<DecryptedPlanLearning[]> {
  const records = await client.listPlanLearnings(plan.planId);
  return decryptPlanLearnings(plan, records, masterKey);
}

async function resolvePlan(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  id: string,
  scope: { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean },
): Promise<DecryptedUserPlan> {
  return findPlan(await loadPlans(client, masterKey, { ...scope, status: undefined }), id);
}

async function requiredResolvedPlan(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  id: string | undefined,
  scope: { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean },
  action: string,
): Promise<DecryptedUserPlan> {
  if (!id) throw new Error(`Missing plan ID. Usage: openmates plans ${action} <plan-id|short-id>`);
  return resolvePlan(client, masterKey, id, scope);
}

type DependencyTarget = { kind: "plan" | "task"; id: string };

async function resolveDependencyTarget(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  raw: string | boolean | undefined,
  taskScope: Parameters<typeof resolveTask>[3],
  planScope: Parameters<typeof resolvePlan>[3],
): Promise<DependencyTarget> {
  if (typeof raw !== "string") throw new Error("Dependency target is required. Use --target plan:<id> or --target task:<id>.");
  const match = /^(plan|task):(.+)$/.exec(raw);
  if (!match) throw new Error("Dependency target must use plan:<id> or task:<id>.");
  if (match[1] === "plan") return { kind: "plan", id: (await resolvePlan(client, masterKey, match[2], { ...planScope, status: undefined })).planId };
  return { kind: "task", id: (await resolveTask(client, masterKey, match[2], { ...taskScope, status: undefined })).taskId };
}

function printDependencies(value: { dependencies: Array<{ target_ref: string; satisfied?: unknown }>; blockers: Array<{ source_ref: string; target_ref: string }> }): void {
  if (value.dependencies.length === 0 && value.blockers.length === 0) {
    console.log("No dependencies or blockers.");
    return;
  }
  for (const dependency of value.dependencies) console.log(`Depends on: ${dependency.target_ref} (${dependency.satisfied === true ? "satisfied" : "open"})`);
  for (const blocker of value.blockers) console.log(`Blocks: ${blocker.source_ref}`);
}

function parseAssumptionProofFlags(flags: Record<string, string | boolean>): Parameters<typeof serializeAssumptionProofInputs>[0] {
  const proof: Parameters<typeof serializeAssumptionProofInputs>[0] = [];
  for (const embedId of splitCsvFlag(flags["proof-embed"])) proof.push({ kind: "embed", embedId });
  for (const url of splitCsvFlag(flags["proof-url"])) proof.push({ kind: "url", url });
  for (const value of splitCsvFlag(flags["proof-file"])) {
    const [path, startLine, endLine] = value.split(":");
    proof.push({ kind: "file", path, ...(startLine ? { startLine: Number(startLine) } : {}), ...(endLine ? { endLine: Number(endLine) } : {}) });
  }
  return proof;
}

async function encryptPlanAssumptionSources(plan: DecryptedUserPlan, masterKey: Uint8Array, value: string | Parameters<typeof serializeAssumptionProofInputs>[0]): Promise<string> {
  const key = await planKeyFromRecord(plan.encrypted, masterKey);
  const plaintext = typeof value === "string" ? value : serializeAssumptionProofInputs(value);
  return encryptWithAesGcmCombined(plaintext, key);
}

async function projectWorkRecoveryIfConfigured(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  flags: Record<string, string | boolean>,
  projectIds: string[],
): Promise<void> {
  const root = typeof flags["recovery-root"] === "string" ? flags["recovery-root"] : process.env.OPENMATES_WORK_RECOVERY_ROOT;
  if (!root || projectIds.length === 0) return;
  for (const projectId of projectIds) await writeProjectWorkRecovery(client, masterKey, projectId, root);
}

async function writeProjectWorkRecovery(client: OpenMatesClient, masterKey: Uint8Array, projectId: string, root: string): Promise<void> {
  writeWorkRecoveryAtomically(`${root.replace(/\/$/, "")}/${projectId}.yml`, await buildProjectWorkRecoveryDocument(client, masterKey, projectId));
}

async function handleWorkRecovery(client: OpenMatesClient, subcommand: string | undefined, rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const root = typeof flags.root === "string" ? flags.root : typeof flags["recovery-root"] === "string" ? flags["recovery-root"] : process.env.OPENMATES_WORK_RECOVERY_ROOT;
  if (!subcommand || flags.help === true) {
    console.log("Usage: openmates recovery full-sync --project <project-id> --root <external-root>; openmates recovery validate --file <path>; openmates recovery restore --file <path> --dry-run|--confirm-restore");
    return;
  }
  if (subcommand === "validate" || subcommand === "restore") {
    const path = requiredStringFlag(flags.file ?? rest[0], "--file <projection.yml>");
    if (!existsSync(path)) throw new Error(`Recovery projection does not exist: ${path}`);
    const document = parseYaml(readFileSync(path, "utf8"));
    validateWorkRecoveryDocument(document);
    if (subcommand === "validate") {
      if (flags.json === true) printJson({ valid: true }); else console.log("Recovery projection is valid; no data was changed.");
      return;
    }
    const projectId = requiredStringFlag(flags.project, "--project <project-id>");
    const masterKey = client.getMasterKeyBytes();
    const project = await requiredResolvedProject(client, masterKey, projectId, flags);
    if (document.project.project_id !== project.projectId) throw new Error("Recovery restore --project must exactly match document.project.project_id.");
    const [currentPlans, currentTasks] = await Promise.all([loadPlans(client, masterKey, { projectId: project.projectId }), loadTasks(client, masterKey, { projectId: project.projectId })]);
    const conflicts = findRecoveryConflicts(document, project.projectId, { planIds: currentPlans.map((plan) => plan.planId), taskIds: currentTasks.map((task) => task.taskId) });
    if (flags["dry-run"] === true) {
      const report = { valid: true, dry_run: true, project_id: project.projectId, conflicts, would_restore: conflicts.length === 0 ? { plans: document.plans.length, tasks: document.tasks.length, assumptions: document.assumptions.length, dependencies: document.dependencies.length, revisions: document.revisions.length } : null };
      if (flags.json === true) printJson(report); else console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (flags["confirm-restore"] !== true) throw new Error("Recovery restore requires --confirm-restore and an explicit --project. Use --dry-run first.");
    if (conflicts.length > 0) throw new Error(`Recovery restore found conflicts and made no changes: ${JSON.stringify(conflicts)}`);
    const applied: string[] = [];
    try {
      for (const record of document.plans) {
        const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, { primaryChatId: typeof record.primary_chat_id === "string" ? record.primary_chat_id : null, linkedProjectIds: [project.projectId] });
        const input = await buildCreateUserPlanInput(masterKey, recoveryPlanCreateOptions(record, linkContext));
        await client.createUserPlan(input); applied.push(`plan:${input.plan_id}`);
      }
      for (const record of document.tasks) {
        const input = await buildCreateUserTaskInput(masterKey, recoveryTaskCreateOptions(record, project.projectId));
        await client.createUserTask(input); applied.push(`task:${input.task_id}`);
      }
      const restoredPlans = await loadPlans(client, masterKey, { projectId: project.projectId });
      const planById = new Map(restoredPlans.map((plan) => [plan.planId, plan]));
      for (const record of document.assumptions) {
        const planId = recoveryString(record, "plan_id"); const plan = planById.get(planId);
        if (!plan) throw new Error(`Restored plan ${planId} was not available for its assumption.`);
        await client.createPlanAssumption(planId, await recoveryAssumptionInput(plan, masterKey, record)); applied.push(`assumption:${recoveryString(record, "assumption_id")}`);
      }
      for (const dependency of document.dependencies) {
        const [kind, id] = dependency.source_ref.split(":", 2);
        if (kind === "plan") await client.addPlanDependency(id, dependency.target_ref); else await client.addTaskDependency(id, dependency.target_ref);
        applied.push(`dependency:${dependency.source_ref}->${dependency.target_ref}`);
      }
      for (const record of document.revisions) {
        const planId = recoveryString(record, "plan_id"); const snapshot = JSON.stringify(record.snapshot);
        const plan = planById.get(planId); if (!plan) throw new Error(`Restored plan ${planId} was not available for its revision.`);
        await client.submitPlanRevision(planId, { fingerprint: recoveryString(record, "fingerprint"), encrypted_snapshot: await encryptPlanAssumptionSources(plan, masterKey, snapshot), created_at: nowSeconds() }); applied.push(`revision:${recoveryString(record, "revision_id")}`);
      }
    } catch (error) {
      throw new Error(`Recovery restore partially applied (${applied.join(", ") || "nothing"}); it is not cross-object atomic. ${error instanceof Error ? error.message : String(error)}`);
    }
    const restored = await buildProjectWorkRecoveryDocument(client, masterKey, project.projectId);
    if (!recoveryDocumentsSemanticallyEqual(document, restored)) {
      throw new Error(`Recovery restore completed but regenerated YAML is not semantically equal at: ${recoveryDocumentSemanticMismatchPaths(document, restored).join(", ")}.`);
    }
    if (flags.json === true) printJson({ restored: true, project_id: project.projectId, applied }); else console.log(`Recovery restored and verified: ${project.projectId}`);
    return;
  }
  if (subcommand !== "full-sync") throw new Error("Unknown recovery command. Use full-sync, validate, or restore.");
  if (!root) throw new Error("Recovery full-sync requires --root <external-root> or OPENMATES_WORK_RECOVERY_ROOT.");
  const masterKey = client.getMasterKeyBytes();
  const project = await requiredResolvedProject(client, masterKey, requiredStringFlag(flags.project ?? rest[0], "--project <project-id>"), flags);
  await writeProjectWorkRecovery(client, masterKey, project.projectId, root);
  if (flags.json === true) printJson({ project_id: project.projectId, path: `${root.replace(/\/$/, "")}/${project.projectId}.yml` });
  else console.log(`Recovery projection synced: ${root.replace(/\/$/, "")}/${project.projectId}.yml`);
}

async function buildProjectWorkRecoveryDocument(client: OpenMatesClient, masterKey: Uint8Array, projectId: string): Promise<WorkRecoveryDocument> {
  const [plans, tasks] = await Promise.all([loadPlans(client, masterKey, { projectId }), loadTasks(client, masterKey, { projectId })]);
  const dependencies: WorkRecoveryDocument["dependencies"] = []; const assumptions: WorkRecoveryDocument["assumptions"] = []; const revisions: WorkRecoveryDocument["revisions"] = [];
  for (const plan of plans) {
    const [edges, rawAssumptions, rawRevisions] = await Promise.all([client.getPlanDependencies(plan.planId), client.listPlanAssumptions(plan.planId), client.listPlanRevisions(plan.planId)]);
    dependencies.push(...edges.dependencies.map((edge) => ({ source_ref: `plan:${plan.planId}`, target_ref: edge.target_ref })));
    assumptions.push(...await Promise.all(rawAssumptions.map((entry) => projectPlanAssumption(plan, masterKey, entry))));
    revisions.push(...await Promise.all(rawRevisions.map((entry) => projectPlanRevision(plan, masterKey, entry))));
  }
  for (const task of tasks) { const edges = await client.getTaskDependencies(task.taskId); dependencies.push(...edges.dependencies.map((edge) => ({ source_ref: `task:${task.taskId}`, target_ref: edge.target_ref }))); }
  return { schema_version: 1, project: { project_id: projectId }, plans: plans.map(planToJson), tasks: tasks.map(taskToJson), dependencies, assumptions, revisions };
}

function recoveryString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new Error(`Recovery record requires ${key}.`);
  return value;
}

function recoveryStrings(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error(`Recovery record requires ${key} string array.`);
  return value;
}

function parsePlanUserFlowsFlag(value: unknown): Parameters<typeof buildCreateUserPlanInput>[1]["userFlows"] {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("--user-flows must be a JSON array.");
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed)) throw new Error("--user-flows must be a JSON array.");
  return parsed as Parameters<typeof buildCreateUserPlanInput>[1]["userFlows"];
}

function recoveryPlanUserFlows(record: Record<string, unknown>): Parameters<typeof buildCreateUserPlanInput>[1]["userFlows"] {
  const flows = record.user_flows;
  if (!Array.isArray(flows)) throw new Error("Recovery record requires user_flows array.");
  return flows as Parameters<typeof buildCreateUserPlanInput>[1]["userFlows"];
}

function requiredPlanGoal(flags: Record<string, unknown>): string {
  if (typeof flags.goal !== "string" || !flags.goal.trim()) throw new Error("Creating a plan requires --goal.");
  return flags.goal;
}

function requiredPlanProjectFlags(flags: Record<string, string | boolean>): string[] {
  const projectIds = splitCsvFlag(flags.project ?? flags.projects);
  if (projectIds.length === 0) throw new Error("Creating a Plan requires --project <id>.");
  return projectIds;
}

function recoveryPlanCreateOptions(record: Record<string, unknown>, linkContext: PlanLinkKeyContext): Parameters<typeof buildCreateUserPlanInput>[1] {
  return {
    planId: recoveryString(record, "plan_id"), title: recoveryString(record, "title"), goal: recoveryString(record, "goal"),
    scopeIn: recoveryString(record, "scope_in"), scopeOut: recoveryString(record, "scope_out"), userFlows: recoveryPlanUserFlows(record),
    assumptions: recoveryString(record, "assumptions"), openQuestions: recoveryString(record, "open_questions"), constraints: recoveryString(record, "constraints"), decisions: recoveryString(record, "decisions"),
    risks: recoveryString(record, "risks"), referencePatterns: recoveryString(record, "reference_patterns"), context: recoveryString(record, "context"),
    status: recoveryString(record, "status") as UserPlanStatus, slug: typeof record.slug === "string" ? record.slug : undefined,
    primaryChatId: linkContext.primaryChatId, primaryChatKey: linkContext.primaryChatKey,
    linkedProjectIds: linkContext.linkedProjectIds, linkedProjectKeys: linkContext.linkedProjectKeys,
    plannerFocusId: typeof record.planner_focus_id === "string" ? record.planner_focus_id : null,
  };
}

function recoveryTaskCreateOptions(record: Record<string, unknown>, projectId: string): TaskCreateOptions {
  return {
    taskId: recoveryString(record, "task_id"), title: recoveryString(record, "title"), description: recoveryString(record, "description"), labels: recoveryStrings(record, "labels"),
    status: recoveryString(record, "status") as UserTaskStatus, assign: typeof record.assignee_hash === "string" ? record.assignee_hash : recoveryString(record, "assignee_type"),
    chatId: typeof record.primary_chat_id === "string" ? record.primary_chat_id : null, projectIds: [projectId], planId: typeof record.plan_id === "string" ? record.plan_id : null,
    dueAt: typeof record.due_at === "number" ? record.due_at : null, priority: typeof record.priority === "number" ? record.priority : null, slug: typeof record.slug === "string" ? record.slug : undefined,
  };
}

async function recoveryAssumptionInput(plan: DecryptedUserPlan, masterKey: Uint8Array, record: Record<string, unknown>): Promise<UserPlanAssumptionRecord> {
  const encrypt = (key: string): Promise<string> => encryptPlanAssumptionSources(plan, masterKey, typeof record[key] === "string" ? record[key] as string : "");
  return {
    assumption_id: recoveryString(record, "assumption_id"), encrypted_text: await encrypt("text"), category: typeof record.category === "string" ? record.category : undefined,
    status: typeof record.status === "string" ? record.status : undefined, required_before: typeof record.required_before === "string" ? record.required_before : undefined,
    linked_sub_chat_id: typeof record.linked_sub_chat_id === "string" ? record.linked_sub_chat_id : null, linked_task_id: typeof record.linked_task_id === "string" ? record.linked_task_id : null,
    linked_criterion_ids: Array.isArray(record.linked_criterion_ids) ? record.linked_criterion_ids as string[] : [],
    encrypted_corrected_text: await encrypt("corrected_text"), encrypted_evidence_summary: await encrypt("evidence_summary"), encrypted_blocker_reason: await encrypt("blocker_reason"),
    encrypted_waiver_reason: await encrypt("waiver_reason"), encrypted_sources: await encryptPlanAssumptionSources(plan, masterKey, JSON.stringify(record.sources)), created_at: nowSeconds(), updated_at: nowSeconds(),
  };
}

type PlanTextSection = {
  label: string;
  option: "goal" | "scopeIn" | "scopeOut" | "assumptions" | "openQuestions" | "constraints" | "decisions" | "risks" | "referencePatterns" | "context";
  read: (plan: DecryptedUserPlan) => string;
};

const PLAN_TEXT_SECTIONS: Record<string, PlanTextSection> = {
  goal: { label: "Goal", option: "goal", read: (plan) => plan.goal },
  "scope-in": { label: "Scope in", option: "scopeIn", read: (plan) => plan.scopeIn },
  "scope-out": { label: "Scope out", option: "scopeOut", read: (plan) => plan.scopeOut },
  assumptions: { label: "Assumptions", option: "assumptions", read: (plan) => plan.assumptions },
  "open-questions": { label: "Open questions", option: "openQuestions", read: (plan) => plan.openQuestions },
  constraints: { label: "Constraints", option: "constraints", read: (plan) => plan.constraints },
  decisions: { label: "Decisions", option: "decisions", read: (plan) => plan.decisions },
  risks: { label: "Risks", option: "risks", read: (plan) => plan.risks },
  "reference-patterns": { label: "Reference patterns", option: "referencePatterns", read: (plan) => plan.referencePatterns },
  context: { label: "Context", option: "context", read: (plan) => plan.context },
};

async function handlePlanTextSection(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  section: PlanTextSection,
  rest: string[],
  flags: Record<string, string | boolean>,
  scope: { status?: UserPlanStatus; chatId?: string; projectId?: string; activeOnly?: boolean; teamId?: string | null; personal?: boolean },
): Promise<void> {
  const action = rest[0];
  if (!["set", "clear", "add", "edit", "update", "remove", "answer", "supersede"].includes(action ?? "")) {
    throw new Error(`Usage: openmates plans ${section.label.toLowerCase()} set|add|edit|remove <plan-id> --text <text>`);
  }
  const plan = await requiredResolvedPlan(client, masterKey, rest[1], scope, `${section.label.toLowerCase()} ${action}`);
  const current = section.read(plan).trim();
  const rawText = typeof flags.text === "string" ? flags.text : rest.slice(2).join(" ").trim();
  const next = action === "clear" || action === "remove"
    ? ""
    : action === "add" || action === "answer" || action === "supersede"
      ? appendPlanSectionText(current, requiredStringFlag(rawText, "--text <text>"))
      : requiredStringFlag(rawText, "--text <text>");
  const patch = await buildUpdateUserPlanInput(plan, masterKey, { [section.option]: next });
  const updated = await client.updateUserPlan(plan.planId, patch);
  printPlanOutput(await decryptUserPlan(updated, masterKey), flags);
}

function appendPlanSectionText(current: string, addition: string): string {
  return current ? `${current}\n- ${addition}` : `- ${addition}`;
}

function printPlanOutput(plan: DecryptedUserPlan, flags: Record<string, string | boolean>): void {
  if (flags.json === true) printJson({ plan: planToJson(plan) });
  else {
    console.log(renderPlanDetail(plan));
    printHistoryCommands(plan.encrypted.history ?? null);
  }
}

function normalizeGoalFlag(value: string | boolean | undefined): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Missing goal. Usage: openmates chat --goal <goal>");
  }
  return value.trim();
}

async function handleGoalChat(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
  redactor?: OutputRedactor,
): Promise<void> {
  if (resolveApiKey(flags)) {
    throw new Error("openmates chat --goal uses your paired CLI session. For API-key clients, use the npm or pip SDK chats.send(..., { goal }).");
  }
  if (!client.hasSession()) {
    throw new Error("openmates chat --goal requires login. Run 'openmates login' first.");
  }
  const goal = normalizeGoalFlag(flags.goal);
  const requestedProjectIds = requiredPlanProjectFlags(flags);
  const result = await sendMessageStreaming(
    client,
    {
      message: typeof flags.message === "string" && flags.message.trim() ? flags.message.trim() : goal,
      chatId: undefined,
      incognito: false,
      json: flags.json === true,
      autoApproveSubChats: flags["auto-approve"] === true,
      autoApproveMemories: flags["auto-approve-memories"] === true,
      acceptTaskProposals: flags["accept-task-proposals"] === true,
      piiDetection: flags["no-pii-detection"] !== true,
      responseTimeoutMs: parseResponseTimeoutMs(flags),
      ...teamContextFromFlags(flags),
    },
    redactor,
  );
  if (!("chatId" in result) || !result.chatId) {
    throw new Error("Goal chat did not return a saved chat id.");
  }

  const masterKey = client.getMasterKeyBytes();
  const linkContext = await resolvePlanLinkKeyContext(client, masterKey, flags, {
    primaryChatId: result.chatId,
    linkedProjectIds: requestedProjectIds,
  });
  const planInput = await buildCreateUserPlanInput(masterKey, {
    title: typeof flags.title === "string" && flags.title.trim() ? flags.title.trim() : goal,
    goal,
    status: normalizePlanStatus(typeof flags.status === "string" ? flags.status : undefined),
    primaryChatId: linkContext.primaryChatId,
    primaryChatKey: linkContext.primaryChatKey,
    linkedProjectIds: linkContext.linkedProjectIds,
    linkedProjectKeys: linkContext.linkedProjectKeys,
  });
  const plan = await decryptUserPlan(await client.createUserPlan(planInput), masterKey);
  if (flags.json === true) {
    printJson({ ...result, chat_id: result.chatId, plan: planToJson(plan) });
    return;
  }
  const shortChatId = result.chatId.slice(0, 8);
  process.stdout.write(
    `${SEP}\n` +
      `\x1b[2mPlan attached: ${plan.shortId} (${plan.status.replaceAll("_", " ")})\x1b[0m\n` +
      `\x1b[2mPlan:     openmates plans show ${plan.shortId}\x1b[0m\n` +
      `\x1b[2mContinue: openmates chats send --chat ${shortChatId} "your message"\x1b[0m\n`,
  );
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

async function handleProjects(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
  redactor?: OutputRedactor,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printProjectsHelp();
    return;
  }

  if (subcommand === "delete" && (flags.json === true || !process.stdin.isTTY) && typeof flags.confirm !== "string") {
    throw new CliContractError("confirmation_required", "Project deletion requires --confirm <exact-project-id>.");
  }
  if (subcommand === "sources" && rest[0] === "remove" && (flags.json === true || !process.stdin.isTTY) && typeof flags.confirm !== "string") {
    throw new CliContractError("confirmation_required", "Project source removal requires --confirm <source-id>.");
  }
  if (subcommand === "items" && rest[0] === "remove" && (flags.json === true || !process.stdin.isTTY) && flags.confirm !== true) {
    throw new CliContractError("confirmation_required", "Project item removal requires --confirm.");
  }
  if (subcommand === "files" && (flags.json === true || !process.stdin.isTTY) && !hasExplicitProjectContext(flags)) {
    throw new CliContractError("context_confirmation_required", "Live file requests require --personal or --team <team>.");
  }
  if (subcommand === "create" && (flags.json === true || !process.stdin.isTTY) && flags["write-policy"] === undefined) {
    throw new CliContractError("write_policy_required", "Project creation requires --write-policy apply_and_show|always_ask in non-interactive mode.");
  }

  const context = await resolveProjectContext(client, flags, subcommand === "files");
  const masterKey = client.getMasterKeyBytes();

  if (subcommand === "plans" || subcommand === "tasks") {
    const project = await requiredResolvedProject(client, masterKey, requiredProjectTarget(rest, subcommand), flags, context);
    if (subcommand === "plans") {
      const plans = await loadPlans(client, masterKey, { projectId: project.projectId, ...teamContextFromFlags(flags) });
      if (flags.json === true) printJson({ project_id: project.projectId, plans: plans.map(planToJson) });
      else console.log(renderPlanList(plans));
    } else {
      const tasks = await loadTasks(client, masterKey, { projectId: project.projectId, ...teamContextFromFlags(flags) });
      if (flags.json === true) printJson({ project_id: project.projectId, tasks: tasks.map(taskToJson) });
      else console.log(renderTaskList(tasks));
    }
    return;
  }

  if (subcommand === "list") {
    const projects = await loadProjects(client, masterKey, flags, context);
    const filtered = flags["include-archived"] === true ? projects : projects.filter((project) => !project.archived);
    printProjectsOutput(filtered, flags);
    return;
  }

  if (subcommand === "show" || subcommand === "open") {
    const project = await requiredResolvedProject(client, masterKey, requiredProjectTarget(rest, subcommand), flags, context);
    if (subcommand === "open") {
      await client.updateProject(project.projectId, { last_opened_at: nowSeconds(), ...(project.version !== null ? { version: project.version } : {}) }, context);
    }
    printProjectOutput(project, flags);
    return;
  }

  if (subcommand === "create") {
    const name = requiredStringFlag(rest[0] ?? flags.name, "project name");
    const writeMode = await resolveProjectWriteMode(flags, `Choose how OpenMates may change files in ${JSON.stringify(name)}:`);
    const projectKey = randomBytes(32);
    const wrapping = await client.projectWrappingKey(context);
    const projectId = randomUUID();
    const timestamp = nowSeconds();
    const defaultFocus = buildProjectDefaultFocus(name);
    const slugMetadata = await buildEncryptedObjectSlugMetadata({
      value: typeof flags.slug === "string" ? flags.slug : name,
      encryptionKey: projectKey,
      lookupKey: wrapping.key,
    });
    const payload: Record<string, unknown> = {
      project_id: projectId,
      encrypted_project_key: wrapping.teamId ? null : await encryptBytesWithAesGcm(projectKey, wrapping.key),
      encrypted_slug: slugMetadata.encrypted_slug,
      slug_lookup_hash: slugMetadata.slug_lookup_hash,
      encrypted_name: await encryptWithAesGcmCombined(name, projectKey),
      encrypted_description: await encryptWithAesGcmCombined(typeof flags.description === "string" ? flags.description : "", projectKey),
      encrypted_icon: await encryptWithAesGcmCombined(typeof flags.icon === "string" ? flags.icon : "folder", projectKey),
      encrypted_color: await encryptWithAesGcmCombined(typeof flags.color === "string" ? flags.color : "default", projectKey),
      pinned: flags.pinned === true,
      created_at: timestamp,
      updated_at: timestamp,
      last_opened_at: timestamp,
      write_mode: writeMode,
      default_focus_id: defaultFocus.focus_id,
      encrypted_settings: await encryptWithAesGcmCombined(JSON.stringify({ default_focus: defaultFocus }), projectKey),
      key_wrappers: wrapping.teamId ? [{
        key_type: "team",
        hashed_team_id: createHash("sha256").update(wrapping.teamId).digest("hex"),
        team_key_epoch: 1,
        encrypted_project_key: await encryptBytesWithAesGcm(projectKey, wrapping.key),
        wrapper_version: 1,
        created_at: timestamp,
      }] : [],
    };
    const result = await client.createProject(payload, context);
    const record = { ...payload, ...((result.project ?? {}) as Record<string, unknown>) } as ProjectRecord;
    printProjectOutput(await decryptProject(client, record, masterKey, context), flags);
    return;
  }

  if (subcommand === "settings") {
    const project = await requiredResolvedProject(client, masterKey, requiredProjectTarget(rest, subcommand), flags, context);
    if (rest[1] === "command" && rest[2] === "stop") {
      const executionId = requiredStringFlag(rest[3], "execution ID");
      const chatTarget = requiredStringFlag(flags.chat, "--chat <chat-id>");
      const chatId = await client.resolveFullChatId(chatTarget, context);
      if (!chatId) throw new CliContractError("chat_not_found", `Chat '${chatTarget}' not found.`);
      const result = await client.stopRemoteCommand({
        execution_id: executionId,
        chat_id: chatId,
        project_id: project.projectId,
      }, context);
      if (flags.json === true) printJson(result);
      else console.log(`Command stop requested: ${executionId} (${String(result.state ?? result.status ?? "acknowledged")})`);
      return;
    }
    if (rest[1] === "command-presets") {
      const action = rest[2] ?? "list";
      const candidates = listRemoteAccessSources().filter((source) =>
        source.projectId === project.projectId
        && (typeof flags.source !== "string" || source.sourceId === flags.source)
        && (typeof flags.path !== "string" || source.rootPath === flags.path));
      if (candidates.length !== 1) {
        throw new CliContractError("source_selection_required", "Select one attached local source with --source <source-id> or --path <folder>.");
      }
      const source = candidates[0];
      const permissions = loadRemoteCommandPermissions(source.rootPath);
      if (!permissions) throw new CliContractError("command_presets_missing", "This source has no .openmates/permissions.yml file.");
      if (action === "list") {
        const active = listRemoteCommandPresetGrants().filter((grant) => grant.project_id === project.projectId);
        const presets = permissions.presets.map((preset) => {
          const definitionDigest = remoteCommandPresetDigest(permissions, preset.id);
          return {
            id: preset.id,
            label: preset.label,
            enabled: active.some((grant) => grant.preset_id === preset.id && grant.definition_digest === definitionDigest),
            definition_digest: definitionDigest,
          };
        });
        if (flags.json === true) printJson({ project_id: project.projectId, source_id: source.sourceId, presets });
        else presets.forEach((preset) => console.log(`${preset.enabled ? "enabled" : "disabled"}  ${preset.id}  ${preset.label}`));
        return;
      }
      const presetId = requiredStringFlag(rest[3] ?? flags.preset, "preset ID");
      if (action === "enable") {
        await ensureRemoteCommandSetupForCli(flags);
        const grant = enableRemoteCommandPreset(project.projectId, source.rootPath, presetId);
        if (flags.json === true) printJson({ project_id: project.projectId, source_id: source.sourceId, grant });
        else console.log(`Command preset enabled: ${presetId}`);
        return;
      }
      if (action === "disable") {
        disableRemoteCommandPreset(project.projectId, presetId);
        if (flags.json === true) printJson({ project_id: project.projectId, source_id: source.sourceId, preset_id: presetId, enabled: false });
        else console.log(`Command preset disabled: ${presetId}`);
        return;
      }
      throw new CliContractError("invalid_command_preset_action", "Use command-presets list|enable|disable.");
    }
    if (rest[1] === "command-resources") {
      const action = rest[2] ?? "list";
      const candidates = listRemoteAccessSources().filter((source) =>
        source.projectId === project.projectId
        && (typeof flags.source !== "string" || source.sourceId === flags.source)
        && (typeof flags.path !== "string" || source.rootPath === flags.path));
      if (candidates.length !== 1) throw new CliContractError("source_selection_required", "Select one attached local source with --source <source-id> or --path <folder>.");
      const source = candidates[0];
      const permissions = loadRemoteCommandPermissions(source.rootPath);
      if (!permissions) throw new CliContractError("command_resources_missing", "This source has no .openmates/permissions.yml file.");
      if (action === "list") {
        const enabled = listRemoteCommandResourceGrants(project.projectId, source.sourceId);
        const resources = {
          writable: permissions.resource_profiles.writable.map((item) => ({ ...item, enabled: enabled.some((grant) => grant.kind === "writable" && grant.profile_id === item.id) })),
          network: permissions.resource_profiles.network.map((item) => ({ ...item, enabled: enabled.some((grant) => grant.kind === "network" && grant.profile_id === item.id) })),
          credentials: permissions.resource_profiles.credentials.map((item) => ({ ...item, enabled: enabled.some((grant) => grant.kind === "credential" && grant.profile_id === item.id) })),
        };
        if (flags.json === true) printJson({ project_id: project.projectId, source_id: source.sourceId, resources });
        else for (const [kind, definitions] of Object.entries(resources)) for (const item of definitions) console.log(`${item.enabled ? "enabled" : "disabled"}  ${kind}  ${item.id}`);
        return;
      }
      const kind = requiredStringFlag(rest[3], "resource kind") as "writable" | "network" | "credential";
      if (!["writable", "network", "credential"].includes(kind)) throw new CliContractError("invalid_command_resource_kind", "Resource kind must be writable, network, or credential.");
      const profileId = requiredStringFlag(rest[4] ?? flags.profile, "profile ID");
      if (action === "disable") {
        disableRemoteCommandResourceGrant(project.projectId, source.sourceId, kind, profileId);
      } else if (action === "enable" && kind === "writable") {
        enableRemoteCommandWritableGrant({ projectId: project.projectId, sourceId: source.sourceId, projectRoot: source.rootPath,
          permissions, profileId, hostPath: requiredStringFlag(flags["host-path"], "--host-path <absolute-folder>") });
      } else if (action === "enable" && kind === "network") {
        enableRemoteCommandNetworkGrant({ projectId: project.projectId, sourceId: source.sourceId, permissions, profileId });
      } else if (action === "enable" && kind === "credential") {
        enableRemoteCommandCredentialGrant({ projectId: project.projectId, sourceId: source.sourceId, permissions, profileId,
          environmentSources: parseCredentialEnvironmentMappings(requiredStringFlag(flags.environment, "--environment TARGET=LOCAL_ENV,...")) });
      } else {
        throw new CliContractError("invalid_command_resource_action", "Use command-resources list|enable|disable.");
      }
      if (flags.json === true) printJson({ project_id: project.projectId, source_id: source.sourceId, kind, profile_id: profileId, enabled: action === "enable" });
      else console.log(`Command ${kind} profile ${action === "enable" ? "enabled" : "disabled"}: ${profileId}`);
      return;
    }
    if (rest[1] === "focus") {
      const action = rest[2];
      if (action !== "activate" && action !== "deactivate") {
        throw new CliContractError(
          "project_focus_action_required",
          "Use 'projects settings <project> focus activate|deactivate --chat <chat-id>'.",
        );
      }
      const chatTarget = requiredStringFlag(flags.chat, "--chat <chat-id>");
      const chatId = await client.resolveFullChatId(chatTarget, context);
      if (!chatId) throw new CliContractError("chat_not_found", `Chat '${chatTarget}' not found.`);
      if (action === "deactivate") {
        const activeFocus = await client.getActiveProjectFocus(chatId);
        if (activeFocus && activeFocus.project_id !== project.projectId) {
          throw new CliContractError(
            "project_focus_conflict",
            `Chat '${chatTarget}' has a different Project focus active.`,
          );
        }
        await client.deactivateProjectFocus(chatId);
        if (flags.json === true) printJson({ active: false, project_id: project.projectId, chat_id: chatId });
        else console.log(`Project focus deactivated for chat ${chatId}.`);
        return;
      }
      const defaultFocus = await decryptProjectDefaultFocus(client, project, context);
      const activeFocus = await client.activateProjectFocus(project.projectId, {
        chat_id: chatId,
        focus_id: defaultFocus.focus_id,
        instruction: defaultFocus.instructions,
      }, context);
      if (flags.json === true) printJson({ focus: activeFocus });
      else console.log(`Project focus activated for ${project.name} in chat ${chatId}.`);
      return;
    }
    if (flags["write-policy"] === undefined && flags["auto-selection"] === undefined && flags["focus-activation"] === undefined) {
      const settings = await client.getProjectSettings(project.projectId, context);
      if (flags.json === true) printJson({ project_id: project.projectId, settings });
      else console.log(`Write policy: ${settings.write_mode ?? "selection required"}\nAutomatic focus selection: ${settings.auto_selection === false ? "off" : "on"}\nFocus activation: ${settings.focus_activation_policy ?? "delayed"}`);
      return;
    }
    const autoSelectionFlag = flags["auto-selection"];
    if (autoSelectionFlag !== undefined && autoSelectionFlag !== "on" && autoSelectionFlag !== "off") {
      throw new CliContractError("invalid_auto_selection", "--auto-selection must be on or off.");
    }
    const focusActivationFlag = flags["focus-activation"];
    if (focusActivationFlag !== undefined && focusActivationFlag !== "delayed" && focusActivationFlag !== "immediate" && focusActivationFlag !== "approval") {
      throw new CliContractError("invalid_focus_activation", "--focus-activation must be delayed, immediate, or approval.");
    }
    const writeMode = flags["write-policy"] === undefined ? undefined : await resolveProjectWriteMode(flags, "Choose the Project write policy:");
    const settings = await client.updateProjectSettings(project.projectId, {
      ...(writeMode === undefined ? {} : { write_mode: writeMode }),
      ...(autoSelectionFlag === undefined ? {} : { auto_selection: autoSelectionFlag === "on" }),
      ...(focusActivationFlag === undefined ? {} : { focus_activation_policy: focusActivationFlag }),
      updated_at: nowSeconds(),
    }, context);
    if (flags.json === true) printJson({ project_id: project.projectId, settings });
    else console.log(`Project settings saved. Write policy: ${settings.write_mode}; automatic focus selection: ${settings.auto_selection === false ? "off" : "on"}; focus activation: ${settings.focus_activation_policy ?? "delayed"}.`);
    return;
  }

  if (["update", "archive", "unarchive"].includes(subcommand)) {
    const project = await requiredResolvedProject(client, masterKey, requiredProjectTarget(rest, subcommand), flags, context);
    const patch: Record<string, unknown> = { updated_at: nowSeconds(), ...(project.version !== null ? { version: project.version } : {}) };
    if (subcommand === "archive" || subcommand === "unarchive") patch.archived = subcommand === "archive";
    if (typeof flags.slug === "string") {
      const slugMetadata = await buildEncryptedObjectSlugMetadata({
        value: flags.slug,
        encryptionKey: project.projectKey,
        lookupKey: (await client.projectWrappingKey(context)).key,
      });
      patch.encrypted_slug = slugMetadata.encrypted_slug;
      patch.slug_lookup_hash = slugMetadata.slug_lookup_hash;
    }
    if (typeof flags.name === "string") patch.encrypted_name = await encryptWithAesGcmCombined(flags.name, project.projectKey);
    if (typeof flags.description === "string") patch.encrypted_description = await encryptWithAesGcmCombined(flags.description, project.projectKey);
    if (typeof flags.icon === "string") patch.encrypted_icon = await encryptWithAesGcmCombined(flags.icon, project.projectKey);
    if (typeof flags.color === "string") patch.encrypted_color = await encryptWithAesGcmCombined(flags.color, project.projectKey);
    if (flags.pin === true) patch.pinned = true;
    if (flags.unpin === true) patch.pinned = false;
    if (Object.keys(patch).every((key) => ["updated_at", "version"].includes(key))) {
      throw new CliContractError("nothing_to_update", "Provide a Project field to update.");
    }
    const updated = await client.updateProject(project.projectId, patch, context);
    printProjectOutput(await decryptProject(client, { ...project.encrypted, ...updated }, masterKey, context), flags);
    return;
  }

  if (subcommand === "delete") {
    const project = await requiredResolvedProject(client, masterKey, requiredProjectTarget(rest, subcommand), flags, context);
    await requireExactConfirmation("Project deletion", project.projectId, flags);
    await client.deleteProject(project.projectId, project.projectId, context);
    if (flags.json === true) printJson({ deleted: true, project_id: project.projectId });
    else console.log(`Project deleted: ${project.name} (${project.projectId})`);
    return;
  }

  if (subcommand === "items") {
    await handleProjectItems(client, masterKey, rest, flags, context);
    return;
  }

  if (subcommand === "sources") {
    await handleProjectSources(client, masterKey, rest, flags, context);
    return;
  }

  if (subcommand === "files") {
    await handleProjectFiles(client, masterKey, rest, flags, context);
    return;
  }

  if (subcommand === "history") {
    const project = await requiredResolvedProject(client, masterKey, requiredProjectTarget(rest, subcommand), flags, context);
    printObjectHistory(await client.listObjectHistory("project", project.projectId, typeof flags.limit === "string" ? Number(flags.limit) : 50), flags);
    return;
  }

  if (subcommand === "restore") {
    const project = await requiredResolvedProject(client, masterKey, requiredProjectTarget(rest, subcommand), flags, context);
    const entryId = historyEntryIdFromFlagsOrRest(flags, rest, "openmates projects restore <project-id> --entry <history-entry-id>");
    const result = await client.restoreObjectHistory("project", project.projectId, entryId, parseHistoryRestoreState(flags.state));
    if (flags.json === true) printJson(result);
    else {
      console.log(`Project restored: ${project.name}`);
      printHistoryCommands(result.history as WorkspaceHistoryResult | null | undefined);
    }
    return;
  }

  if (subcommand === "ask") {
    const instruction = requiredAskInstruction(flags, rest, "openmates projects ask \"Launch workspace\"");
    const exactAsk = await buildExactProjectAsk(client, masterKey, instruction, flags);
    if (exactAsk) {
      const result = await client.askProject({ instruction, ...exactAsk });
      if (await handleWorkspaceAskFallbackChat(client, "project", instruction, result, flags, redactor)) return;
      printAskApplyResult("project", result, flags);
      return;
    }
    const proposal = isShortWorkspaceAsk(instruction)
      ? { name: instruction, description: "", icon: "folder", color: "default" }
      : extractRecord(await client.planProjectAsk({ instruction }), "proposed_project");
    const projectKey = randomBytes(32);
    const timestamp = Math.floor(Date.now() / 1000);
    const projectId = randomUUID();
    const name = requiredString(proposal, "name", instruction);
    const slugMetadata = await buildEncryptedObjectSlugMetadata({
      value: typeof flags.slug === "string" ? flags.slug : name,
      encryptionKey: projectKey,
      lookupKey: masterKey,
    });
    const encryptedCreate = {
      project_id: projectId,
      encrypted_project_key: await encryptBytesWithAesGcm(projectKey, masterKey),
      encrypted_slug: slugMetadata.encrypted_slug,
      slug_lookup_hash: slugMetadata.slug_lookup_hash,
      encrypted_name: await encryptWithAesGcmCombined(name, projectKey),
      encrypted_description: await encryptWithAesGcmCombined(typeof flags.description === "string" ? flags.description : optionalString(proposal, "description") ?? "", projectKey),
      encrypted_icon: await encryptWithAesGcmCombined(optionalString(proposal, "icon") ?? "folder", projectKey),
      encrypted_color: await encryptWithAesGcmCombined(optionalString(proposal, "color") ?? "default", projectKey),
      pinned: flags.pinned === true,
      created_at: timestamp,
      updated_at: timestamp,
      last_opened_at: timestamp,
    };
    const result = await client.askProject({ instruction, encryptedCreate });
    if (await handleWorkspaceAskFallbackChat(client, "project", instruction, result, flags, redactor)) return;
    printAskApplyResult("project", result, flags);
    return;
  }

  throw new Error(`Unknown projects command '${subcommand}'. Run 'openmates projects --help'.`);
}

async function handleProjectItems(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  rest: string[],
  flags: Record<string, string | boolean>,
  context: { teamId?: string; personal?: boolean },
): Promise<void> {
  const action = rest[0];
  const project = await requiredResolvedProject(client, masterKey, requiredStringFlag(rest[1], "project"), flags, context);
  if (action === "list") {
    const result = await client.listProjectItems(project.projectId, context);
    const folders = await Promise.all(result.folders.map(async (folder) => ({
      folder_id: folder.folder_id,
      parent_folder_id: folder.hashed_parent_folder_id ?? null,
      name: await decryptOptionalProjectField(folder.encrypted_name as string | undefined, project.projectKey),
      position: folder.position ?? 0,
    })));
    const items = await Promise.all(result.items.map(async (item) => ({
      project_item_id: item.project_item_id,
      type: item.item_type,
      target_id: await decryptOptionalProjectField(item.target_id_encrypted, project.projectKey),
      display_name: await decryptOptionalProjectField(item.encrypted_display_name, project.projectKey),
      ownership_label: item.ownership_label ?? null,
      position: item.position ?? 0,
    })));
    if (flags.json === true) printJson({ project_id: project.projectId, folders, items });
    else printProjectItems(folders, items);
    return;
  }
  if (action === "remove") {
    const type = requiredStringFlag(flags.type, "--type <embed|chat|workflow>");
    if (!["embed", "chat", "workflow"].includes(type)) throw new CliContractError("invalid_item_type", "Item type must be embed, chat, or workflow.");
    const target = requiredStringFlag(flags.target, "--target <id>");
    if (flags.confirm !== true && (flags.json === true || !process.stdin.isTTY)) {
      throw new CliContractError("confirmation_required", "Project item removal requires --confirm.");
    }
    if (flags.confirm !== true && !await promptConfirmation(`Remove ${type} ${target} from this Project?`)) return;
    const result = await client.deleteProjectItemByTarget(project.projectId, type as "embed" | "chat" | "workflow", target, context);
    if (flags.json === true) printJson({ project_id: project.projectId, target_id: target, ...result });
    else console.log(result.deleted ? "Project item removed." : "Project item was not linked.");
    return;
  }
  throw new CliContractError("unknown_projects_items_command", "Use 'projects items list' or 'projects items remove'.");
}

async function handleProjectSources(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  rest: string[],
  flags: Record<string, string | boolean>,
  context: { teamId?: string; personal?: boolean },
): Promise<void> {
  const action = rest[0];
  const project = await requiredResolvedProject(client, masterKey, requiredStringFlag(rest[1], "project"), flags, context);
  if (action === "list") {
    const sources = await safeProjectSources(client, project, context);
    if (flags.json === true) printJson({ project_id: project.projectId, sources });
    else printProjectSources(sources);
    return;
  }
  if (action === "remove") {
    const sourceId = requiredStringFlag(flags.source, "--source <source-id>");
    await requireExactConfirmation("Project source removal", sourceId, flags);
    const result = await client.deleteProjectSource(project.projectId, sourceId, sourceId, context);
    if (flags.json === true) printJson({ project_id: project.projectId, source_id: sourceId, ...result });
    else console.log(`Project source removed: ${sourceId}`);
    return;
  }
  throw new CliContractError("unknown_projects_sources_command", "Use 'projects sources list' or 'projects sources remove'.");
}

async function handleProjectFiles(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  rest: string[],
  flags: Record<string, string | boolean>,
  context: { teamId?: string; personal?: boolean },
): Promise<void> {
  const action = rest[0];
  if (!action || !["list", "search", "read"].includes(action)) {
    throw new CliContractError("unknown_projects_files_command", "Use 'projects files list', 'search', or 'read'.");
  }
  if (flags["include-ignored"] === true && action !== "read") {
    throw new CliContractError("include_ignored_read_only", "--include-ignored is allowed only for one exact file read.");
  }
  if (flags["include-content"] === true && action !== "search") {
    throw new CliContractError("include_content_search_only", "--include-content is allowed only for filename search.");
  }
  const project = await requiredResolvedProject(client, masterKey, requiredStringFlag(rest[1], "project"), flags, context);
  const sources = await client.listProjectSources(project.projectId, context);
  const source = await selectProjectSource(sources, flags);
  let operation: "list" | "search" | "read_text";
  let argumentsValue: Record<string, unknown>;
  if (action === "list") {
    operation = "list";
    const relativePath = safeRelativeProjectPath(typeof flags.path === "string" ? flags.path : ".");
    const depth = parseBoundedInteger(flags.depth, "--depth", 1, 8, 1);
    argumentsValue = { path: relativePath, depth };
  } else if (action === "search") {
    operation = "search";
    const query = requiredStringFlag(rest[2], "search query");
    if (Buffer.byteLength(query, "utf8") > 256) throw new CliContractError("query_too_large", "Search query exceeds 256 bytes.");
    argumentsValue = { query, target: "files", mode: "literal", path: ".", include_content: flags["include-content"] === true };
  } else {
    operation = "read_text";
    argumentsValue = { path: safeRelativeProjectPath(requiredStringFlag(rest[2], "relative path")) };
  }
  const result = await requestProjectRemoteOperation({
    client,
    projectId: project.projectId,
    projectKey: project.projectKey,
    source,
    operation,
    arguments: argumentsValue,
    context,
    ...(flags["include-ignored"] === true ? {
      approvedIgnoredRead: {
        path: String(argumentsValue.path),
        chatId: `cli-direct-${randomUUID()}`,
        operationId: `cli-direct-${randomUUID()}`,
      },
    } : {}),
  });
  printProjectFileResult(action, project.projectId, source.source_id, result, flags);
}

class CliContractError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "CliContractError";
  }
}

function hasExplicitProjectContext(flags: Record<string, string | boolean>): boolean {
  return flags.personal === true || typeof flags.team === "string" || typeof flags["team-id"] === "string";
}

export async function resolveProjectContext(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
  requireExplicit: boolean,
): Promise<{ teamId?: string; personal?: boolean }> {
  if (flags.personal === true && (typeof flags.team === "string" || typeof flags["team-id"] === "string")) {
    throw new CliContractError("context_conflict", "Choose either --personal or --team <team>, not both.");
  }
  if (flags.personal === true) return { personal: true };
  const requested = typeof flags.team === "string" ? flags.team : typeof flags["team-id"] === "string" ? flags["team-id"] : null;
  if (requested) {
    const teams = await client.listTeams();
    const matches = [
      ...new Map(
        teams
          .filter((team) => team.team_id === requested || team.slug === requested)
          .map((team) => [team.team_id, team]),
      ).values(),
    ];
    if (matches.length !== 1 || !matches[0]?.team_id) {
      throw new CliContractError(matches.length > 1 ? "ambiguous_team" : "team_not_found", `Team '${requested}' was not found uniquely.`);
    }
    return { teamId: matches[0].team_id };
  }
  if (requireExplicit) throw new CliContractError("context_confirmation_required", "Live file requests require --personal or --team <team>.");
  const activeTeamId = client.getActiveTeamId();
  return activeTeamId ? { teamId: activeTeamId } : { personal: true };
}

function requiredProjectTarget(rest: string[], action: string): string {
  return requiredStringFlag(rest[0], `Project for '${action}'`);
}

function projectToJson(project: DecryptedProject): Record<string, unknown> {
  return {
    project_id: project.projectId,
    short_id: project.projectId.slice(0, 8),
    slug: project.slug || null,
    name: project.name,
    description: project.description,
    icon: project.icon,
    color: project.color,
    pinned: project.pinned,
    archived: project.archived,
    version: project.version,
    mutation_permissions: project.encrypted.mutation_permissions ?? null,
  };
}

function printProjectsOutput(projects: DecryptedProject[], flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson({ projects: projects.map(projectToJson) });
    return;
  }
  if (projects.length === 0) {
    console.log("No Projects.");
    return;
  }
  for (const project of projects) {
    console.log(`${(project.slug || project.projectId.slice(0, 8)).padEnd(18)}  ${project.name}${project.archived ? "  [archived]" : ""}`);
  }
}

function printProjectOutput(project: DecryptedProject | null, flags: Record<string, string | boolean>): void {
  if (!project) throw new CliContractError("project_decryption_failed", "Project metadata could not be decrypted.");
  const value = projectToJson(project);
  if (flags.json === true) printJson({ project: value });
  else {
    console.log(`${project.name} (${project.slug || project.projectId})`);
    if (project.slug) kv("slug", project.slug);
    kv("project id", project.projectId);
    if (project.description) kv("description", project.description);
    kv("archived", String(project.archived));
    kv("pinned", String(project.pinned));
    const permissions = value.mutation_permissions;
    if (permissions) kv("permissions", JSON.stringify(permissions));
  }
}

async function safeProjectSources(
  client: OpenMatesClient,
  project: DecryptedProject,
  context: { teamId?: string; personal?: boolean },
): Promise<Array<Record<string, unknown>>> {
  return Promise.all((await client.listProjectSources(project.projectId, context)).map(async (source) => ({
    source_id: source.source_id,
    source_type: source.source_type,
    display_name: await decryptOptionalProjectField(source.encrypted_display_name, project.projectKey),
    capabilities: source.capabilities ?? [],
    status: source.status ?? "offline",
    ownership_label: source.ownership_label ?? null,
  })));
}

async function selectProjectSource(
  sources: ProjectSourceRecord[],
  flags: Record<string, string | boolean>,
): Promise<ProjectSourceRecord> {
  const requested = typeof flags.source === "string" ? flags.source : null;
  if (requested) {
    const source = sources.find((candidate) => candidate.source_id === requested);
    if (!source) throw new CliContractError("source_not_found", `Project source '${requested}' was not found.`);
    return source;
  }
  const eligible = sources.filter((source) => source.status === "connected");
  if (eligible.length === 1) return eligible[0];
  if (eligible.length === 0) throw new CliContractError("source_offline", "No online Project source is available.");
  if (flags.json === true || !process.stdin.isTTY) {
    throw new CliContractError("source_selection_required", "Multiple online Project sources require --source <source-id>.");
  }
  console.log("Online Project sources:");
  eligible.forEach((source, index) => console.log(`  ${index + 1}. ${source.source_id}`));
  const selected = Number((await promptLine("Select source number: ")).trim());
  if (!Number.isInteger(selected) || selected < 1 || selected > eligible.length) {
    throw new CliContractError("source_selection_invalid", "Project source selection was invalid.");
  }
  return eligible[selected - 1];
}

function safeRelativeProjectPath(value: string): string {
  const normalized = value.replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes("\0")) {
    throw new CliContractError("invalid_path", "Project file paths must be source-relative.");
  }
  const parts = normalized.split("/");
  if (parts.some((part) => part === "..")) throw new CliContractError("invalid_path", "Project file paths cannot traverse outside the source.");
  return normalized;
}

function parseBoundedInteger(
  value: string | boolean | undefined,
  flag: string,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new CliContractError("invalid_limit", `${flag} must be an integer.`);
  const parsed = Number(value);
  if (parsed < minimum || parsed > maximum) throw new CliContractError("invalid_limit", `${flag} must be between ${minimum} and ${maximum}.`);
  return parsed;
}

export async function requireExactConfirmation(
  label: string,
  exactValue: string,
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (typeof flags.confirm === "string") {
    if (flags.confirm !== exactValue) throw new CliContractError("confirmation_mismatch", `${label} confirmation must exactly match '${exactValue}'.`);
    return;
  }
  if (flags.json === true || !process.stdin.isTTY) throw new CliContractError("confirmation_required", `${label} requires --confirm <exact-id>.`);
  const answer = (await promptLine(`${label}. Type ${exactValue} to continue: `)).trim();
  if (answer !== exactValue) throw new CliContractError("confirmation_cancelled", `${label} cancelled.`);
}

async function promptConfirmation(message: string): Promise<boolean> {
  const answer = (await promptLine(`${message} [y/N] `)).trim().toLowerCase();
  return answer === "y" || answer === "yes";
}

function printProjectItems(folders: Array<Record<string, unknown>>, items: Array<Record<string, unknown>>): void {
  if (folders.length === 0 && items.length === 0) {
    console.log("No Project items.");
    return;
  }
  for (const folder of folders) console.log(`folder  ${String(folder.name || folder.folder_id)}`);
  for (const item of items) console.log(`${String(item.type)}  ${String(item.display_name || item.target_id)}`);
}

function printProjectSources(sources: Array<Record<string, unknown>>): void {
  if (sources.length === 0) {
    console.log("No Project sources.");
    return;
  }
  for (const source of sources) console.log(`${String(source.source_id)}  ${String(source.display_name)}  ${String(source.status)}`);
}

function printProjectFileResult(
  action: string,
  projectId: string,
  sourceId: string,
  result: unknown,
  flags: Record<string, string | boolean>,
): void {
  if (flags.json === true) {
    printJson({ project_id: projectId, source_id: sourceId, operation: action, result });
    return;
  }
  if (action === "read" && result && typeof result === "object" && typeof (result as Record<string, unknown>).content === "string") {
    process.stdout.write(String((result as Record<string, unknown>).content));
    if (!String((result as Record<string, unknown>).content).endsWith("\n")) process.stdout.write("\n");
    return;
  }
  printJson(result);
}

async function handleHistory(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "list") {
    const changeSets = await client.listWorkspaceHistory({
      objectType: typeof flags.type === "string" ? flags.type : undefined,
      objectId: typeof flags.id === "string" ? flags.id : undefined,
      limit: typeof flags.limit === "string" ? Number(flags.limit) : undefined,
    });
    if (flags.json === true) printJson({ change_sets: changeSets });
    else {
      for (const item of changeSets) {
        console.log(`${String(item.change_set_id ?? "-")}  ${String(item.namespace ?? "-")}  ${String(item.action_type ?? "-")}  ${String(item.status ?? "-")}`);
      }
    }
    return;
  }
  if (subcommand === "show") {
    const changeSetId = rest[0];
    if (!changeSetId) throw new Error("Missing change set ID. Usage: openmates history show <change-set-id>");
    printJson(await client.getWorkspaceHistory(changeSetId));
    return;
  }
  if (subcommand === "undo") {
    const changeSetId = rest[0];
    if (!changeSetId) throw new Error("Missing change set ID. Usage: openmates history undo <change-set-id>");
    const result = await client.undoWorkspaceHistory(changeSetId);
    if (flags.json === true) printJson(result);
    else {
      console.log(`Undo change set created: ${String((result.change_set as Record<string, unknown> | undefined)?.change_set_id ?? "unknown")}`);
    }
    return;
  }
  throw new Error(`Unknown history command '${subcommand}'. Run 'openmates history --help'.`);
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

function buyerAddressFromFlags(flags: Record<string, string | boolean>): BuyerAddress | undefined {
  const file = flags["billing-address-file"];
  if (file === undefined) return undefined;
  if (typeof file !== "string" || !file) throw new Error("Provide --billing-address-file <json-file>.");
  let value: unknown;
  try { value = JSON.parse(readFileSync(file, "utf8")); }
  catch { throw new Error("Could not read billing address JSON file."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Billing address must be a JSON object.");
  const address = value as Record<string, unknown>;
  for (const key of ["name", "street_line_1", "postal_code", "city", "country"]) {
    if (typeof address[key] !== "string" || !(address[key] as string).trim()) {
      throw new Error(`Billing address requires ${key}.`);
    }
  }
  if (!/^[a-zA-Z]{2}$/.test(String(address.country))) throw new Error("Billing address country must be a two-letter country code.");
  return { ...address, country: String(address.country).toUpperCase() } as unknown as BuyerAddress;
}

function publicTeamMember(member: TeamMemberRecord): { user_id: string; hashed_user_id?: string; display_name: string; avatar: string | null; role: string; status: string; joined_at: number | null } {
  return { user_id: member.user_id, hashed_user_id: member.hashed_user_id,
    display_name: member.profile?.display_name ?? "", avatar: member.profile?.avatar ?? null,
    role: member.role, status: member.status ?? "", joined_at: member.joined_at ?? null };
}

async function handleTeams(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printTeamsHelp();
    return;
  }

  if (rest[0] === "switch-to") {
    await handleSwitchTo(client, subcommand, flags);
    return;
  }

  if (subcommand === "list") {
    const teams = await client.listTeams();
    printTeamsOutput(teams, client.getActiveTeamId(), flags);
    return;
  }

  if (subcommand === "switch") {
    await handleSwitchTo(client, requireTeamId(rest, flags), flags);
    return;
  }

  if (subcommand === "personal") {
    await handleSwitchTo(client, "personal", flags);
    return;
  }

  if (subcommand === "show") {
    const teamId = requireTeamId(rest, flags);
    const team = await client.getTeam(teamId);
    if (flags.json === true) printJson({ team, active_team_id: client.getActiveTeamId() });
    else printTeamRecord(team, client.getActiveTeamId());
    return;
  }

  if (subcommand === "members" || subcommand === "member") {
    const action = rest[0];
    const teamId = requiredStringFlag(rest[1], "<team-id>");
    if (action === "message") {
      const memberHash = requiredStringFlag(rest[2], "<member-hash>");
      const chat = await client.openTeamDirectChat(teamId, memberHash);
      const message = rest.slice(3).join(' ').trim();
      const response = message ? await client.sendMessage({ message, chatId: chat.id, teamId }) : undefined;
      if (flags.json === true) printJson({ chat_id: chat.id, chat, ...(response ? { response } : {}) });
      else console.log(message ? `Message sent in direct chat ${chat.id}` : `Direct chat: ${chat.id}`);
      return;
    }
    if (action === "list") {
      const members = (await client.listTeamMembers(teamId)).map(publicTeamMember);
      if (flags.json === true) printJson({ members });
      else if (!members.length) console.log("No Team members.");
      else for (const member of members) console.log(`${member.display_name || member.user_id}  ${member.role}  ${member.status || ""}  ${member.hashed_user_id || member.user_id}`.trim());
      return;
    }
    if (action === "show") {
      const userId = requiredStringFlag(rest[2], "<member-user-id>");
      const member = publicTeamMember(await client.getTeamMember(teamId, userId));
      if (flags.json === true) printJson({ member });
      else console.log(`${member.display_name || member.user_id}  ${member.role}  ${member.status || ""}  ${member.hashed_user_id || member.user_id}`.trim());
      return;
    }
    throw new Error("Use teams members list, show, or message <team-id> <member-hash> [text].");
  }

  if (subcommand === "profile") {
    const action = rest[0];
    const teamId = requiredStringFlag(rest[1], "<team-id>");
    const identity = await client.whoAmI();
    const ownUserId = requiredStringFlag(typeof identity.id === "string" ? identity.id : undefined, "authenticated user ID");
    if (action === "show" || action === "get") {
      const member = publicTeamMember(await client.getTeamMember(teamId, ownUserId));
      if (flags.json === true) printJson({ member });
      else console.log(`${member.display_name || member.user_id}  ${member.role}  ${member.user_id}`);
      return;
    }
    if (action === "edit") {
      const current = await client.getTeamMember(teamId, ownUserId);
      if (typeof flags.name !== "string" && typeof flags.avatar !== "string") throw new Error("Provide --name or --avatar.");
      const member = publicTeamMember(await client.updateOwnTeamMemberProfile(teamId, {
        display_name: typeof flags.name === "string" ? flags.name : current.profile?.display_name,
        avatar: typeof flags.avatar === "string" ? flags.avatar : current.profile?.avatar,
      }));
      if (flags.json === true) printJson({ member });
      else console.log(`Team profile saved: ${member.display_name || member.user_id}`);
      return;
    }
    throw new Error("Use teams profile show <team-id> or teams profile edit <team-id> [--name <name>] [--avatar <value>].");
  }

  if (subcommand === "create") {
    const name = requiredStringFlag(flags.name, "--name <name>");
    const team = await client.createTeam({
      name,
      description: typeof flags.description === "string" ? flags.description : undefined,
      slug: typeof flags.slug === "string" ? flags.slug : undefined,
    });
    if (flags.switch === true || flags.activate === true) {
      const teamId = team.team_id ?? team.id;
      if (typeof teamId === "string") client.setActiveTeamId(teamId);
    }
    if (flags.json === true) printJson({ team, active_team_id: client.getActiveTeamId() });
    else printTeamRecord(team, client.getActiveTeamId());
    return;
  }

  if (subcommand === "update") {
    const teamId = requireTeamId(rest, flags);
    const patch: Record<string, unknown> = {};
    if (typeof flags.name === "string") patch.name = flags.name;
    if (typeof flags.description === "string") patch.description = flags.description;
    if (typeof flags.slug === "string") patch.slug = flags.slug;
    if (Object.keys(patch).length === 0) throw new Error("Nothing to update. Provide --name, --description, or --slug.");
    const team = await client.updateTeam(teamId, patch);
    if (flags.json === true) printJson({ team });
    else printTeamRecord(team, client.getActiveTeamId());
    return;
  }

  if (subcommand === "profile-image") {
    const action = requiredStringFlag(rest[0], "profile-image action <generated|upload|get>");
    const teamId = requireTeamId(rest.slice(1), flags);
    if (action === "generated") {
      const team = await client.updateTeamGeneratedProfileImage(teamId, {
        iconName: typeof flags.icon === "string" ? flags.icon : typeof flags["icon-name"] === "string" ? flags["icon-name"] : undefined,
        backgroundColor: typeof flags.background === "string" ? flags.background : typeof flags["background-color"] === "string" ? flags["background-color"] : undefined,
      });
      if (flags.json === true) printJson({ team });
      else printTeamRecord(team, client.getActiveTeamId());
      return;
    }
    if (action === "upload") {
      const file = requiredStringFlag(flags.file ?? flags.path ?? rest[2], "--file <path>");
      const result = await client.updateTeamProfileImage(teamId, file);
      if (flags.json === true) printJson(result);
      else console.log(`Team profile image uploaded: ${result.url}`);
      return;
    }
    if (action === "get") {
      const output = requiredStringFlag(flags.output ?? flags.file ?? rest[2], "--output <path>");
      const image = await client.getTeamProfileImage(teamId);
      writeFileSync(output, image.data, { mode: 0o600 });
      if (flags.json === true) printJson({ output, content_type: image.contentType, size_bytes: image.data.byteLength });
      else console.log(`Team profile image written: ${output}`);
      return;
    }
    throw new Error("Unknown team profile-image action. Use generated, upload, or get.");
  }

  if (subcommand === "delete") {
    const teamId = requireTeamId(rest, flags);
    if (flags["email-code"] !== undefined || flags["totp-code"] !== undefined) {
      throw new Error("Team deletion verification codes must be entered through interactive prompts, not command-line flags.");
    }
    if (flags.yes !== true && flags.confirm !== true) throw new Error("Deleting a team requires --yes.");
    const authMethods = await client.getAuthMethodsStatus();
    if (authMethods.has_2fa) {
      const totpCode = await promptLine("Enter 2FA code to delete this team: ");
      await client.verifyTotpForCurrentSession(totpCode);
    } else {
      await client.requestActionEmailCode("delete_team");
      const emailCode = await promptLine("Enter email verification code to delete this team: ");
      await client.verifyActionEmailCode("delete_team", emailCode);
    }
    const result = await client.deleteTeam(teamId);
    if (client.getActiveTeamId() === teamId) client.setActiveTeamId(null);
    if (flags.json === true) printJson(result);
    else console.log(`Team deleted: ${teamId}`);
    return;
  }

  if (subcommand === "invite") {
    const teamId = requireTeamId(rest, flags);
    const input: Record<string, unknown> = {};
    if (typeof flags.email === "string") input.recipient_email = flags.email;
    if (typeof flags.user === "string") input.invitee_user_id = flags.user;
    if (typeof flags["encrypted-recipient-hint"] === "string") input.encrypted_recipient_hint = flags["encrypted-recipient-hint"];
    if (typeof flags["expires-at"] === "string") input.expires_at = Number.parseInt(flags["expires-at"], 10);
    input.role = parseTeamInviteRole(flags.role);
    if (typeof flags.email === "string") await client.getTeam(teamId);
    const invite = await client.createTeamInvite(teamId, input);
    if (flags.json === true) printJson({ invite });
    else printJson(invite);
    return;
  }

  if (subcommand === "accept-invite") {
    const inviteInput = parseTeamInviteInput(requiredStringFlag(flags.invite ?? rest[0], "<invite-id-or-url>"));
    const inviteSecret = typeof flags.key === "string" ? flags.key : inviteInput.inviteSecret;
    const recipientEmail = typeof flags.email === "string" ? flags.email : undefined;
    const result = await client.acceptTeamInvite(inviteInput.inviteId, { inviteSecret, recipientEmail });
    if (flags.json === true) printJson(result);
    else printJson(result);
    return;
  }

  if (subcommand === "decline-invite") {
    const inviteId = requiredStringFlag(flags.invite ?? rest[0], "<invite-id>");
    const result = await client.declineTeamInvite(inviteId, typeof flags.email === "string" ? flags.email : undefined);
    if (flags.json === true) printJson(result);
    else console.log("Team invite declined.");
    return;
  }

  if (subcommand === "access-requests") {
    const teamId = requireTeamId(rest, flags);
    const status = typeof flags.status === "string" ? flags.status : undefined;
    const accessRequests = await client.listTeamAccessRequests(teamId, status);
    if (flags.json === true) printJson({ access_requests: accessRequests });
    else printJson(accessRequests);
    return;
  }

  if (subcommand === "approve-access") {
    const teamId = requireTeamId(rest, flags);
    const accessRequestId = requiredStringFlag(flags.request ?? flags["access-request"] ?? rest[1], "<access-request-id>");
    const encryptedTeamKey = typeof flags["encrypted-team-key"] === "string" ? flags["encrypted-team-key"] : undefined;
    const membership = await client.approveTeamAccessRequest(teamId, accessRequestId, encryptedTeamKey);
    if (flags.json === true) printJson({ membership });
    else printJson(membership);
    return;
  }

  if (subcommand === "reject-access") {
    const teamId = requireTeamId(rest, flags);
    const accessRequestId = requiredStringFlag(flags.request ?? flags["access-request"] ?? rest[1], "<access-request-id>");
    const result = await client.rejectTeamAccessRequest(teamId, accessRequestId);
    if (flags.json === true) printJson(result);
    else console.log(`Team access request rejected: ${accessRequestId}`);
    return;
  }

  if (subcommand === "role") {
    const teamId = requireTeamId(rest, flags);
    const memberUserId = requiredStringFlag(flags.user ?? rest[1], "--user <user-id>");
    const role = parseTeamAssignableRole(flags.role);
    const membership = await client.updateTeamMemberRole(teamId, memberUserId, role);
    if (flags.json === true) printJson({ membership });
    else printJson(membership);
    return;
  }

  if (subcommand === "remove-member") {
    const teamId = requireTeamId(rest, flags);
    const memberUserId = requiredStringFlag(flags.user ?? rest[1], "--user <user-id>");
    const result = await client.removeTeamMember(teamId, memberUserId);
    if (flags.json === true) printJson(result);
    else console.log(`Team member removed: ${memberUserId}`);
    return;
  }

  if (subcommand === "billing") {
    if (rest[0] === "address") {
      const action = rest[1] ?? "show";
      const teamId = requireTeamId(rest.slice(2), flags);
      if (action === "show") printJson({ buyer_address: await client.getBuyerAddress(teamId) });
      else if (action === "set") {
        const address = buyerAddressFromFlags(flags);
        if (!address) throw new Error("Provide --billing-address-file <json-file>.");
        await client.saveBuyerAddress(address, teamId);
        console.log("Team billing address saved.");
      } else if (action === "clear") {
        await client.saveBuyerAddress(null, teamId);
        console.log("Team billing address cleared.");
      } else throw new Error("Use teams billing address show, set or clear.");
      return;
    }
    if (rest[0] === "bank-transfer") {
      const action = rest[1];
      if (action === "create") {
        const teamId = requireTeamId(rest.slice(2), flags);
        const credits = requiredNumberFlag(flags.credits, "--credits <amount>");
        const order = await client.createTeamBankTransferOrder(teamId, credits, buyerAddressFromFlags(flags));
        if (flags.json === true) printJson(order);
        else printBankTransferOrder(order, false);
        return;
      }
      if (action === "status") {
        const teamId = requireTeamId(rest.slice(2), flags);
        const orderId = requiredStringFlag(flags.order ?? rest[3], "<order-id>");
        const status = await client.getTeamBankTransferStatus(teamId, orderId);
        if (flags.json === true) printJson(status);
        else printBankTransferStatus(status, false);
        return;
      }
      if (action === "list") {
        const teamId = requireTeamId(rest.slice(2), flags);
        const orders = await client.listTeamBankTransferOrders(teamId);
        if (flags.json === true) printJson({ orders });
        else printJson(orders);
        return;
      }
      throw new Error("Unknown team billing bank-transfer command. Use create, status, or list.");
    }
    const teamId = requireTeamId(rest, flags);
    const billing = await client.getTeamBilling(teamId);
    if (flags.json === true) printJson({ billing });
    else printJson(billing);
    return;
  }

  if (subcommand === "storage") {
    if (rest[0] === "notice") {
      const teamId = requireTeamId(rest.slice(1), flags);
      const limit = flags.limit === undefined ? 50 : requiredNumberFlag(flags.limit, "--limit <1..100>");
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("--limit must be an integer from 1 to 100");
      const afterUnitId = typeof flags["after-unit-id"] === "string" ? flags["after-unit-id"] : undefined;
      if (afterUnitId && !/^[a-f0-9]{64}$/.test(afterUnitId)) throw new Error("--after-unit-id must be a 64-character storage unit cursor");
      const notice = await client.getTeamStorageNotice(teamId, { limit, afterUnitId });
      if (flags.json === true) printJson(notice);
      else printTeamStorageNotice(notice);
      return;
    }
    const teamId = requireTeamId(rest, flags);
    const storage = await client.getTeamStorage(teamId);
    if (flags.json === true) printJson({ storage });
    else printTeamStorageSummary(storage);
    return;
  }

  if (subcommand === "add-credits") {
    throw new Error("Direct team credit grants are disabled. Use 'openmates teams billing bank-transfer create <team-id> --credits <amount>'.");
  }

  if (subcommand === "usage") {
    const teamId = requireTeamId(rest, flags);
    const usage = await client.listTeamUsage(teamId, typeof flags.user === "string" ? flags.user : undefined);
    if (flags.json === true) printJson({ usage });
    else printJson(usage);
    return;
  }

  if (subcommand === "move") {
    const teamId = requireTeamId(rest, flags);
    const workspaceType = parseWorkspaceMoveType(flags.type ?? rest[1]);
    const objectId = requiredStringFlag(flags.id ?? rest[2], "--id <resource-id>");
    if (flags.yes !== true && flags.confirm !== true) throw new Error("Moving a workspace resource requires --yes.");
    const result = await client.moveWorkspaceToTeam(workspaceType, objectId, teamId);
    if (flags.json === true) printJson(result);
    else console.log(`${workspaceType} moved to team ${teamId}: ${objectId}`);
    return;
  }

  if (subcommand === "export") {
    const teamId = requireTeamId(rest, flags);
    const output = requiredStringFlag(flags.output, "--output <path>");
    const result = await client.exportTeamData(teamId);
    const artifact = result.artifact && typeof result.artifact === "object" ? result.artifact : result;
    writeFileSync(output, `${JSON.stringify(artifact, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
    if (flags.json === true) printJson({ ...result, output });
    else console.log(`Team export written: ${output}`);
    return;
  }

  if (subcommand === "import") {
    const file = requiredStringFlag(flags.file ?? rest[0], "--file <path>");
    const artifact = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
    let teamId = typeof flags.team === "string" ? flags.team : typeof flags["destination-team"] === "string" ? flags["destination-team"] : undefined;
    if (!teamId && typeof flags["new-team-name"] === "string") {
      const team = await client.createTeam({ name: flags["new-team-name"] });
      teamId = typeof team.team_id === "string" ? team.team_id : typeof team.id === "string" ? team.id : undefined;
    }
    if (!teamId) throw new Error("Team import requires --team <team-id> or --new-team-name <name>.");
    const result = await client.importTeamData(teamId, artifact);
    if (flags.json === true) printJson(result);
    else printJson(result);
    return;
  }

  throw new Error(`Unknown teams command '${subcommand}'. Run 'openmates teams --help'.`);
}

async function handleSwitchTo(
  client: OpenMatesClient,
  target: string | undefined,
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (target === "help" || flags.help === true) {
    printSwitchToHelp();
    return;
  }
  if (!target) {
    const teams = await client.listTeams();
    printSwitchTargets(teams, client.getActiveTeamId(), flags);
    return;
  }

  if (target.toLowerCase() === "personal") {
    client.setActiveTeamId(null);
    if (flags.json === true) printJson({ active_team_id: null, context: "personal", target: "personal" });
    else console.log("Active context: personal");
    return;
  }

  const team = resolveTeamTarget(await client.listTeams(), target);
  const teamId = requiredTeamRecordId(team);
  client.setActiveTeamId(teamId);
  if (flags.json === true) {
    printJson({ active_team_id: teamId, context: "team", target, team });
  } else {
    const label = typeof team.slug === "string" && team.slug ? team.slug : teamId;
    console.log(`Active team: ${label}`);
  }
}

async function handleCredits(client: OpenMatesClient, flags: Record<string, string | boolean>): Promise<void> {
  const activeTeamId = client.getActiveTeamId();
  if (activeTeamId) {
    const billing = await client.getTeamBilling(activeTeamId);
    if (flags.json === true) printJson({ context: "team", active_team_id: activeTeamId, billing });
    else printCreditsSummary("team", activeTeamId, billing);
    return;
  }

  const billing = await client.settingsGet("billing") as Record<string, unknown>;
  if (flags.json === true) printJson({ context: "personal", active_team_id: null, billing });
  else printCreditsSummary("personal", null, billing);
}

function parseTeamInviteInput(value: string): { inviteId: string; inviteSecret: string | null } {
  try {
    const url = new URL(value);
    const inviteId = url.pathname.split("/").filter(Boolean).pop();
    const fragment = new URLSearchParams(url.hash.replace(/^#/, ""));
    if (inviteId) return { inviteId, inviteSecret: fragment.get("key") };
  } catch {
    // Plain invite IDs are still supported for the access-request fallback.
  }
  return { inviteId: value, inviteSecret: null };
}

function requireTeamId(rest: string[], flags: Record<string, string | boolean>): string {
  return requiredStringFlag(flags.team ?? flags["team-id"] ?? rest[0], "--team <team-id>");
}

function printTeamStorageSummary(storage: TeamStorageSummary): void {
  const measuredAt = new Date(storage.measurement_at * 1000).toISOString();
  console.log(`Team storage: ${(storage.total_bytes / 1024 ** 3).toFixed(2)} GiB measured ${measuredAt}`);
  console.log(`Free allowance: ${(storage.free_bytes / 1024 ** 3).toFixed(0)} GiB · ${storage.billable_gib} started excess GiB`);
  console.log(`Weekly quote: ${storage.weekly_cost_credits} team credits (${storage.credits_per_started_excess_gib_per_week} per started excess GiB; Sundays at 03:00 UTC)`);
  if (storage.billing_status === "disabled_pending_validation") console.log("Billing is not yet enabled. This is a price preview, not an invoice.");
  else if (storage.billing_status === "unpaid") console.log("Storage payment is due.");
  else if (storage.billing_status === "manual_review") console.log("Storage payment needs manual review.");
  else console.log("No storage payment is currently due.");
}

function printTeamStorageNotice(notice: TeamStorageNotice): void {
  if (!notice.episode_id) {
    console.log("No active team storage payment notice.");
    return;
  }
  console.log(`Delivered warning rounds: ${notice.warning_count} / 4`);
  if (notice.deadline_at) console.log(`Earliest removal deadline: ${new Date(notice.deadline_at * 1000).toISOString()}`);
  if (notice.manual_review) console.log("Some storage needs manual review and will not be removed automatically.");
  console.log("Affected units:");
  for (const unit of notice.units) console.log(`  ${unit.kind.replaceAll("_", " ")} · ${(unit.bytes / 1024 ** 2).toFixed(1)} MiB · oldest ${new Date(unit.oldest_at * 1000).toISOString()}`);
  if (notice.has_more) console.log(`More affected units available. Next cursor: ${notice.next_after_unit_id ?? "unavailable"}`);
}

function requiredTeamRecordId(team: TeamRecord): string {
  const teamId = typeof team.team_id === "string" ? team.team_id : typeof team.id === "string" ? team.id : "";
  if (!teamId) throw new Error("Team record is missing a team ID.");
  return teamId;
}

function resolveTeamTarget(teams: TeamRecord[], target: string): TeamRecord {
  const matches = [
    ...new Map(
      teams
        .filter((team) => team.team_id === target || team.id === target || team.slug === target)
        .map((team) => [requiredTeamRecordId(team), team]),
    ).values(),
  ];
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new Error(`Team '${target}' is ambiguous.`);
  throw new Error(`Team '${target}' was not found. Run 'openmates switch-to' to see available targets.`);
}

function printSwitchTargets(
  teams: TeamRecord[],
  activeTeamId: string | null,
  flags: Record<string, string | boolean>,
): void {
  if (flags.json === true) {
    printJson({
      active_team_id: activeTeamId,
      targets: [
        { context: "personal", target: "personal", active: activeTeamId === null },
        ...teams.map((team) => ({
          context: "team",
          target: typeof team.slug === "string" && team.slug ? team.slug : requiredTeamRecordId(team),
          team_id: requiredTeamRecordId(team),
          slug: team.slug ?? null,
          active: activeTeamId === requiredTeamRecordId(team),
        })),
      ],
    });
    return;
  }

  header("Available Contexts\n");
  console.log(`${activeTeamId === null ? "*" : " "} personal`);
  for (const team of teams) {
    const teamId = requiredTeamRecordId(team);
    const target = typeof team.slug === "string" && team.slug ? team.slug : teamId;
    const suffix = target === teamId ? "" : ` (${teamId})`;
    console.log(`${activeTeamId === teamId ? "*" : " "} ${target}${suffix}`);
  }
  console.log("\nSwitch with: openmates switch-to <context>");
}

function printCreditsSummary(context: "personal" | "team", teamId: string | null, billing: TeamBillingSummary | Record<string, unknown>): void {
  header("Credits\n");
  kv("Context", context === "personal" ? "personal" : `team ${teamId ?? "unknown"}`);
  const credits = billing.balance_credits ?? billing.credits ?? billing.current_credits;
  if (credits !== undefined) kv("Available", `${credits} credits`);
  else console.log("  Available credits were not included in the API response.");
  const tier = billing.payment_tier ?? billing.tier;
  if (tier !== undefined) kv("Payment tier", String(tier));
}

function requiredStringFlag(value: string | boolean | undefined, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`Missing ${label}.`);
  return value.trim();
}

function requiredNumberFlag(value: string | boolean | undefined, label: string): number {
  const raw = requiredStringFlag(value, label);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`Invalid ${label}: ${raw}`);
  return parsed;
}

function parseTeamInviteRole(value: string | boolean | undefined): Exclude<TeamRole, "owner"> {
  if (value === undefined || value === false) return "member";
  return parseTeamAssignableRole(value);
}

function parseTeamAssignableRole(value: string | boolean | undefined): Exclude<TeamRole, "owner"> {
  const role = requiredStringFlag(value, "--role <admin|member|viewer>");
  if (role === "admin" || role === "member" || role === "viewer") return role;
  throw new Error("Team role must be admin, member, or viewer.");
}

function parseWorkspaceMoveType(value: string | boolean | undefined): WorkspaceMoveType {
  const type = requiredStringFlag(value, "--type <chat|project|task|plan|workflow>");
  if (type === "chat" || type === "project" || type === "task" || type === "plan" || type === "workflow") return type;
  throw new Error("Workspace type must be chat, project, task, plan, or workflow.");
}

function teamContextFromFlags(flags: Record<string, string | boolean>): { teamId?: string | null; personal?: boolean } {
  if (flags.personal === true) return { personal: true };
  if (typeof flags.team === "string") return { teamId: flags.team };
  if (typeof flags["team-id"] === "string") return { teamId: flags["team-id"] };
  return {};
}

function printTeamsOutput(teams: Array<Record<string, unknown>>, activeTeamId: string | null, flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson({ teams, active_team_id: activeTeamId });
    return;
  }
  if (teams.length === 0) {
    console.log("No teams.");
    return;
  }
  for (const team of teams) printTeamRecord(team, activeTeamId);
}

function printTeamRecord(team: Record<string, unknown>, activeTeamId: string | null): void {
  const teamId = typeof team.team_id === "string" ? team.team_id : typeof team.id === "string" ? team.id : "unknown";
  const activeMarker = activeTeamId === teamId ? " *" : "";
  console.log(`${teamId}${activeMarker}`);
  if (typeof team.slug === "string") kv("slug", team.slug);
  if (typeof team.role === "string") kv("role", team.role);
  if (typeof team.status === "string") kv("status", team.status);
}

function taskToJson(task: DecryptedUserTask): Record<string, unknown> {
  return {
    task_id: task.taskId,
    short_id: task.shortId,
    slug: task.slug || null,
    title: task.title,
    description: task.description,
    labels: task.labels,
    tags: task.tags,
    latest_instruction: task.latestInstruction,
    status: task.status,
    assignee_type: task.assigneeType,
    assignee_identity: task.assigneeIdentity,
    assignee_hash: task.assigneeHash,
    primary_chat_id: task.primaryChatId,
    external_chat: task.externalChat ? {
      provider: task.externalChat.provider,
      id: task.externalChat.id,
      title: task.externalChat.title ?? "",
    } : null,
    linked_project_ids: task.linkedProjectIds,
    plan_id: task.planId,
    due_at: task.dueAt,
    priority: task.priority,
    priority_level: task.priorityLevel,
    position: task.position,
    queue_state: task.queueState,
    blocked_reason_code: task.blockedReasonCode,
    blocked_reason: task.blockedReason || null,
    ai_execution_state: task.aiExecutionState,
    version: task.version,
    ...taskTimestampsToJson(task),
  };
}

function taskActivityToJson(entry: DecryptedTaskActivityEntry): Record<string, unknown> {
  return {
    entry_id: entry.entryId,
    task_id: entry.taskId,
    kind: entry.kind,
    actor_type: entry.actorType,
    actor_hash: entry.actorHash,
    actor_identity: entry.actorIdentity,
    actor_display_name: entry.actorDisplayName,
    actor_profile_image_url: entry.actorProfileImageUrl,
    author_hash: entry.authorHash,
    event_type: entry.eventType,
    source_surface: entry.sourceSurface,
    previous_status: entry.previousStatus,
    next_status: entry.nextStatus,
    created_at: entry.createdAt,
    deleted_at: entry.deletedAt,
    deleted_by_hash: entry.deletedByHash,
    deleted_by_display_name: entry.deletedByDisplayName,
    ...(entry.message !== undefined ? { message: entry.message } : {}),
    ...(entry.embedKeyMaterial !== undefined ? { embed_key_material: entry.embedKeyMaterial } : {}),
    embed_refs: entry.embedRefs,
  };
}

function planToJson(plan: DecryptedUserPlan): Record<string, unknown> {
  return {
    plan_id: plan.planId,
    short_id: plan.shortId,
    slug: plan.slug || null,
    title: plan.title,
    goal: plan.goal,
    scope_in: plan.scopeIn,
    scope_out: plan.scopeOut,
    user_flows: plan.userFlows,
    assumptions: plan.assumptions,
    open_questions: plan.openQuestions,
    constraints: plan.constraints,
    decisions: plan.decisions,
    risks: plan.risks,
    reference_patterns: plan.referencePatterns,
    context: plan.context,
    status: plan.status,
    primary_chat_id: plan.primaryChatId,
    linked_project_ids: plan.linkedProjectIds,
    planner_focus_id: plan.plannerFocusId,
    version: plan.version,
    created_at: plan.createdAt,
    updated_at: plan.updatedAt,
    completed_at: plan.completedAt,
  };
}

function planLearningToJson(learning: DecryptedPlanLearning): Record<string, unknown> {
  return {
    learning_id: learning.learningId,
    type: learning.type,
    target_kind: learning.targetKind,
    status: learning.status,
    severity: learning.severity,
    confidence: learning.confidence,
    linked_task_ids: learning.linkedTaskIds,
    linked_check_ids: learning.linkedCheckIds,
    applied_task_id: learning.appliedTaskId,
    title: learning.title,
    observation: learning.observation,
    root_cause: learning.rootCause,
    suggested_change: learning.suggestedChange,
    evidence_summary: learning.evidenceSummary,
    task_draft: learning.taskDraft,
    rejection_reason: learning.rejectionReason,
    version: learning.version,
    created_at: learning.createdAt,
    updated_at: learning.updatedAt,
  };
}

function taskTitleFromFlagsOrRest(flags: Record<string, string | boolean>, rest: string[]): string {
  const title = typeof flags.title === "string" ? flags.title : rest.join(" ").trim();
  if (!title) throw new Error("Missing task title. Usage: openmates tasks create --title <title>");
  return title;
}

function planTitleFromFlagsOrRest(flags: Record<string, string | boolean>, rest: string[]): string {
  const explicitTitle = typeof flags.title === "string" ? flags.title : rest.join(" ").trim();
  const goal = typeof flags.goal === "string" ? flags.goal.trim() : "";
  const title = explicitTitle || goal.slice(0, 80);
  if (!title) throw new Error("Missing plan title or goal. Usage: openmates plans create --title <title> or --goal <goal>");
  return title;
}

function parseOptionalNumberFlag(value: string | boolean | undefined, flagName: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === true || value === false) throw new Error(`${flagName} requires a numeric value.`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${flagName}: ${value}`);
  return parsed;
}

function parsePlanVerificationStatus(
  value: string | boolean | undefined,
  defaultStatus?: UserPlanVerificationStatus,
  required = false,
): UserPlanVerificationStatus | undefined {
  if (value === undefined || value === false) {
    if (defaultStatus) return defaultStatus;
    if (required) throw new Error("Missing --status <proposed|pending|passed|failed|passed_unexpectedly|skipped|skipped_with_reason|not_applicable|waived>.");
    return undefined;
  }
  if (value === true) throw new Error("--status requires a value.");
  const allowed: UserPlanVerificationStatus[] = ["proposed", "pending", "passed", "failed", "passed_unexpectedly", "skipped", "skipped_with_reason", "not_applicable", "waived"];
  if (allowed.includes(value as UserPlanVerificationStatus)) return value as UserPlanVerificationStatus;
  throw new Error(`Unknown plan check status '${value}'. Expected one of: ${allowed.join(", ")}`);
}

function taskAssignFlag(flags: Record<string, string | boolean>): string | undefined {
  return typeof flags.assign === "string" ? flags.assign : typeof flags.assignee === "string" ? flags.assignee : undefined;
}

function labelFlags(flags: Record<string, string | boolean>, ...names: string[]): string[] {
  const keys = names.length > 0 ? names : ["label", "labels", "tag", "tags"];
  return normalizeLabels(keys.flatMap((key) => splitCsvFlag(flags[key])));
}

async function handleRemoteAccess(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    if (subcommand && subcommand !== "help") {
      throw new Error("openmates remote-access does not accept public subcommands. Run 'openmates remote-access --help'.");
    }
    if (rest.length > 0) {
      throw new Error("openmates remote-access uses --path <folder>; positional paths are not supported.");
    }
    if (flags.help === true || subcommand === "help") {
      printRemoteAccessHelp();
      return;
    }

    assertRemoteAccessPublicFlags(flags);
    if (flags["enable-commands"] === true) {
      await ensureRemoteCommandSetupForCli(flags);
    }
    const hostingContext = await resolveRemoteAccessHostingContext(client, flags);
    const hostingFlags = {
      ...flags,
      personal: hostingContext.personal === true,
      ...(hostingContext.teamId ? { team: hostingContext.teamId } : {}),
    };
    const roots = resolveRemoteAccessRoots(typeof flags.path === "string" ? flags.path : undefined);
    const discovery = remoteAccessHostingCandidates(roots, typeof flags.path === "string");
    const candidateRoots = discovery.candidateRoots;
    const masterKey = client.getMasterKeyBytes();
    const projects = await loadProjects(client, masterKey, hostingFlags, hostingContext);
    const bindings = await resolveRemoteAccessBindings(client, masterKey, projects, candidateRoots, hostingFlags, hostingContext);
    if (bindings.length === 0) throw new Error("No Project folders were approved for remote access.");

    const sourceSessionId = randomUUID();
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    if (flags.json !== true) {
      console.log(`Remote access connecting ${bindings.length} Project source${bindings.length === 1 ? "" : "s"}.`);
      console.log("Keep this terminal open. For long-running work, start it inside zellij, tmux, or screen.");
      if (discovery.permissionDenied.length > 0) {
        console.warn(`Skipped ${discovery.permissionDenied.length} unreadable folder${discovery.permissionDenied.length === 1 ? "" : "s"}.`);
      }
    }
    try {
      let confirmedTakeover = false;
      while (!controller.signal.aborted) {
        try {
          await runRemoteAccessBridge({
            client,
            sourceSessionId,
            bindings,
            signal: controller.signal,
            confirmedTakeover,
            taskCacheRoot: typeof flags["task-cache"] === "string" ? flags["task-cache"] : undefined,
            onTaskSync: (event) => {
              if (flags.json === true) printJson({ type: "project_task_sync", ...event });
              else if (event.status !== "synced") console.warn(`Task sync: ${event.status}. Pending data will be reconciled automatically.`);
            },
            onLifecycle: (event) => {
              if (flags.json === true) printJson({ type: "remote_access_lifecycle", ...event });
              else if (event.state === "connected") console.log("Remote access connected.");
              else if (event.state === "reconnecting") console.log(`Remote access reconnecting in ${event.delayMs ?? 0}ms.`);
              else if (event.state === "disconnected") console.log("Remote access disconnected.");
            },
          });
          break;
        } catch (error) {
          if (!(error instanceof WebSocketProtocolError) || error.code !== "takeover_confirmation_required") throw error;
          if (flags.json === true || !process.stdin.isTTY) {
            throw new Error("Another remote-access process owns one of these sources; rerun interactively to confirm takeover.");
          }
          const answer = (await promptLine("Another process owns one of these sources. Take over? [y/N] ")).trim().toLowerCase();
          if (answer !== "y" && answer !== "yes") throw new Error("Remote access takeover cancelled.");
          confirmedTakeover = true;
        }
      }
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
    return;
  }

  throw new Error("openmates remote-access does not accept public subcommands. Run 'openmates remote-access --help'.");
}

function parsePositiveIntegerFlag(value: string | boolean | undefined, flagName: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(`${flagName} requires a positive integer value`);
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== value) {
    throw new Error(`${flagName} must be a positive integer`);
  }
  return parsed;
}

function parseResponseTimeoutMs(flags: Record<string, string | boolean>): number | undefined {
  const seconds = parsePositiveIntegerFlag(flags["response-timeout-seconds"], "--response-timeout-seconds");
  return seconds === undefined ? undefined : seconds * 1000;
}

function assertRemoteAccessPublicFlags(flags: Record<string, string | boolean>): void {
  const internalFlags = ["source-id", "type", "local-only", "encrypted-display-name", "encrypted-metadata"];
  const supplied = internalFlags.filter((name) => flags[name] !== undefined);
  if (supplied.length > 0) {
    throw new Error(`Unsupported remote-access option${supplied.length === 1 ? "" : "s"}: ${supplied.map((name) => `--${name}`).join(", ")}`);
  }
  if (flags["enable-commands"] !== undefined && flags["enable-commands"] !== true) {
    throw new CliContractError("invalid_enable_commands", "--enable-commands does not accept a value.");
  }
}

async function ensureRemoteCommandSetupForCli(flags: Record<string, string | boolean>): Promise<void> {
  const current = inspectRemoteCommandCapability();
  if (!current.supported && flags.json !== true && stdin.isTTY && stdout.isTTY) {
    console.log("Remote commands need a one-time protected Linux host setup. Your operating system may ask for administrator authorization.");
  }
  const result = await ensureRemoteCommandSetup({
    interactive: flags.json !== true && Boolean(stdin.isTTY && stdout.isTTY),
    json: flags.json === true,
  });
  if (result.installed && flags.json !== true) console.log("Remote command protection installed.");
}

async function resolveRemoteAccessHostingContext(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
): Promise<{ teamId?: string; personal?: boolean }> {
  if (hasExplicitProjectContext(flags)) return resolveProjectContext(client, flags, true);
  if (flags.json === true || !process.stdin.isTTY) {
    throw new CliContractError("context_confirmation_required", "Remote access hosting requires --personal or --team <team> in non-interactive mode.");
  }
  const activeTeamId = client.getActiveTeamId();
  const currentLabel = activeTeamId ? `Team ${activeTeamId}` : "Personal";
  const answer = (await promptLine(`Host Project sources in ${currentLabel}? [Y/n/change] `)).trim().toLowerCase();
  if (!answer || answer === "y" || answer === "yes") return activeTeamId ? { teamId: activeTeamId } : { personal: true };
  if (answer === "n" || answer === "no" || answer === "cancel") {
    throw new CliContractError("context_confirmation_cancelled", "Remote access context confirmation cancelled.");
  }
  const selected = (await promptLine("Enter 'personal' or a Team ID/slug: ")).trim();
  return selected.toLowerCase() === "personal"
    ? { personal: true }
    : resolveProjectContext(client, { team: selected }, true);
}

async function resolveRemoteAccessBindings(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  projects: DecryptedProject[],
  candidateRoots: string[],
  flags: Record<string, string | boolean>,
  context: { teamId?: string; personal?: boolean },
): Promise<LiveRemoteAccessBinding[]> {
  const sourceCapabilities: ProjectSourceCapability[] = ["read", "search", "import", "write_request"];
  if (inspectRemoteCommandCapability().supported) sourceCapabilities.push("run_command");
  const stored = listRemoteAccessSources();
  const resolved: Array<{ rootPath: string; project: DecryptedProject; sourceId: string }> = [];
  const unresolved: string[] = [];
  for (const rootPath of candidateRoots) {
    const existingSource = stored.find((source) => source.rootPath === rootPath && source.projectId);
    const project = existingSource
      ? projects.find((item) => item.projectId === existingSource.projectId)
      : undefined;
    if (existingSource && project) {
      resolved.push({ rootPath, project, sourceId: existingSource.sourceId });
    } else {
      unresolved.push(rootPath);
    }
  }

  if (unresolved.length > 0) {
    if (flags.json === true || !process.stdin.isTTY) {
      if (flags["write-policy"] === undefined) {
        throw new CliContractError("write_policy_required", "Adding a Project folder requires --write-policy apply_and_show|always_ask in non-interactive mode.");
      }
      if (typeof flags.project !== "string") {
        throw new CliContractError("project_selection_required", "Adding a Project folder requires --project <slug|id|new> in non-interactive mode.");
      }
    }
    const available = projects.filter((project) => !project.archived);
    for (const rootPath of unresolved) {
      let answer = typeof flags.project === "string" ? flags.project.trim() : "";
      if (!answer) {
        console.log(`Choose the OpenMates Project for ${rootPath}:`);
        available.forEach((project, index) => console.log(`  ${index + 1}. ${JSON.stringify(project.name)} (${project.projectId})`));
        console.log("  new. Create a new Project");
        answer = (await promptLine("Project number, 'new', or Enter to cancel: ")).trim();
      }
      const writeMode = await resolveProjectWriteMode(flags, `Choose how OpenMates may change files in ${JSON.stringify(rootPath)}:`);
      let project: DecryptedProject;
      if (answer.toLowerCase() === "new") {
        project = await createEncryptedRemoteAccessProject(client, basename(rootPath), rootPath, writeMode, context);
        available.push(project);
      } else {
        const index = Number(answer) - 1;
        const selected = /^[1-9][0-9]*$/.test(answer) && Number.isSafeInteger(index)
          ? available[index]
          : await tryResolveProject(client, masterKey, answer, flags, context);
        if (!selected) {
          throw new Error("Remote access Project selection cancelled or invalid; no Project was created.");
        }
        project = selected;
        await client.updateProjectSettings(project.projectId, {
          write_mode: writeMode,
          updated_at: nowSeconds(),
        }, context);
      }
      resolved.push({ rootPath, project, sourceId: randomUUID() });
    }
  }

  const bindings: LiveRemoteAccessBinding[] = [];
  for (const item of resolved) {
    await ensureProjectDefaultFocus(client, item.project, context, item.rootPath);
    const sourceType = remoteAccessSourceType(item.rootPath);
    const source = startRemoteAccessSource({
      sourceId: item.sourceId,
      projectId: item.project.projectId,
      rootPath: item.rootPath,
      sourceType,
      displayName: basename(item.rootPath),
    });
    const remoteSources = await client.listProjectSources(item.project.projectId, context);
    const remoteSource = remoteSources.find((entry) => entry.source_id === source.sourceId);
    if (!remoteSource) {
      const timestamp = Math.floor(Date.now() / 1000);
      await client.createProjectSource(item.project.projectId, {
        source_id: source.sourceId,
        source_type: sourceType,
        encrypted_display_name: await encryptWithAesGcmCombined(source.displayName, item.project.projectKey),
        encrypted_metadata: await encryptWithAesGcmCombined(
          JSON.stringify({ root: source.rootPath, binding_root: source.rootPath }),
          item.project.projectKey,
        ),
        capabilities: sourceCapabilities,
        status: "offline",
        created_at: timestamp,
        updated_at: timestamp,
      }, context);
    } else {
      const current = [...(remoteSource.capabilities ?? [])].sort();
      const desired = [...sourceCapabilities].sort();
      if (JSON.stringify(current) !== JSON.stringify(desired)) {
        await client.updateProjectSourceCapabilities(item.project.projectId, source.sourceId, sourceCapabilities, Math.floor(Date.now() / 1000), context);
      }
    }
    bindings.push({ source, projectKey: item.project.projectKey, keyEpoch: 1, ...(context.teamId ? { teamId: context.teamId } : {}) });
  }
  return bindings;
}

async function createEncryptedRemoteAccessProject(
  client: OpenMatesClient,
  name: string,
  rootPath: string,
  writeMode: ProjectWriteMode,
  context: { teamId?: string; personal?: boolean },
): Promise<DecryptedProject> {
  const projectKey = randomBytes(32);
  const projectId = randomUUID();
  const timestamp = Math.floor(Date.now() / 1000);
  const wrapping = await client.projectWrappingKey(context);
  const importedInstructions = readRootProjectInstructions(rootPath);
  const defaultFocus = buildProjectDefaultFocus(
    name,
    importedInstructions?.instructions,
    importedInstructions?.source,
  );
  const payload: ProjectRecord = {
    project_id: projectId,
    encrypted_project_key: wrapping.teamId ? null : await encryptBytesWithAesGcm(projectKey, wrapping.key),
    encrypted_name: await encryptWithAesGcmCombined(name, projectKey),
    encrypted_description: await encryptWithAesGcmCombined("", projectKey),
    encrypted_icon: await encryptWithAesGcmCombined("folder", projectKey),
    encrypted_color: await encryptWithAesGcmCombined("default", projectKey),
    pinned: false,
    archived: false,
    created_at: timestamp,
    updated_at: timestamp,
    last_opened_at: timestamp,
    write_mode: writeMode,
    default_focus_id: defaultFocus.focus_id,
    encrypted_settings: await encryptWithAesGcmCombined(JSON.stringify({ default_focus: defaultFocus }), projectKey),
    key_wrappers: wrapping.teamId ? [{
      key_type: "team",
      hashed_team_id: createHash("sha256").update(wrapping.teamId).digest("hex"),
      team_key_epoch: 1,
      encrypted_project_key: await encryptBytesWithAesGcm(projectKey, wrapping.key),
      wrapper_version: 1,
      created_at: timestamp,
    }] : [],
  };
  await client.createProject(payload, context);
  return {
    projectId,
    slug: "",
    name,
    description: "",
    icon: "folder",
    color: "default",
    pinned: false,
    archived: false,
    version: 1,
    projectKey,
    encrypted: payload,
  };
}

type ProjectWriteMode = "apply_and_show" | "always_ask";

interface ProjectDefaultFocusEnvelope {
  focus_id: string;
  name: string;
  instructions: string;
  source: string;
}

async function decryptProjectDefaultFocus(
  client: OpenMatesClient,
  project: DecryptedProject,
  context: { teamId?: string | null; personal?: boolean },
): Promise<ProjectDefaultFocusEnvelope> {
  return ensureProjectDefaultFocus(client, project, context);
}

async function ensureProjectDefaultFocus(
  client: OpenMatesClient,
  project: DecryptedProject,
  context: { teamId?: string | null; personal?: boolean },
  rootPath?: string,
): Promise<ProjectDefaultFocusEnvelope> {
  const settings = await client.getProjectSettings(project.projectId, context);
  if (!settings.encrypted_settings) {
    const importedInstructions = rootPath ? readRootProjectInstructions(rootPath) : null;
    const focus = buildProjectDefaultFocus(
      project.name,
      importedInstructions?.instructions,
      importedInstructions?.source,
    );
    await client.updateProjectSettings(project.projectId, {
      write_mode: settings.write_mode === "always_ask" ? "always_ask" : "apply_and_show",
      default_focus_id: focus.focus_id,
      encrypted_settings: await encryptWithAesGcmCombined(JSON.stringify({ default_focus: focus }), project.projectKey),
      updated_at: nowSeconds(),
    }, context);
    return focus;
  }
  const plaintext = await decryptWithAesGcmCombined(settings.encrypted_settings, project.projectKey);
  if (!plaintext) throw new CliContractError("project_focus_invalid", "The Project default focus could not be decrypted.");
  try {
    const parsed = JSON.parse(plaintext) as { default_focus?: Partial<ProjectDefaultFocusEnvelope> };
    const focus = parsed.default_focus;
    if (
      !focus
      || typeof focus.focus_id !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(focus.focus_id)
      || typeof focus.name !== "string"
      || typeof focus.instructions !== "string"
      || typeof focus.source !== "string"
    ) {
      throw new Error("invalid default focus");
    }
    return focus as ProjectDefaultFocusEnvelope;
  } catch {
    throw new CliContractError("project_focus_invalid", "The Project encrypted settings do not contain a valid default focus.");
  }
}

export function buildProjectDefaultFocus(
  projectName: string,
  instructions?: string,
  source = "generated",
): ProjectDefaultFocusEnvelope {
  const name = projectName.trim() || "Untitled project";
  return {
    focus_id: randomUUID(),
    name: `Work on ${name}`,
    instructions: instructions?.trim() || `Help with work in ${name}. Follow the user's instructions and the Project's connected source guidance.`,
    source,
  };
}

export function readRootProjectInstructions(rootPath: string): { instructions: string; source: string } | null {
  const entries = readdirSync(rootPath, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  for (const canonicalName of ["agents.md", "claude.md"]) {
    const matchingNames = entries
      .filter((entry) => entry.toLocaleLowerCase("en-US") === canonicalName)
      .sort((left, right) => {
        const exactName = canonicalName === "agents.md" ? "AGENTS.md" : "CLAUDE.md";
        if (left === exactName) return -1;
        if (right === exactName) return 1;
        return left.localeCompare(right);
      });
    const source = matchingNames[0];
    if (source) return { instructions: readFileSync(join(rootPath, source), "utf8"), source };
  }
  return null;
}

async function resolveProjectWriteMode(
  flags: Record<string, string | boolean>,
  prompt: string,
): Promise<ProjectWriteMode> {
  const supplied = flags["write-policy"];
  if (typeof supplied === "string") {
    if (supplied === "apply_and_show" || supplied === "always_ask") return supplied;
    throw new CliContractError("invalid_write_policy", "--write-policy must be apply_and_show or always_ask.");
  }
  if (supplied === true) {
    throw new CliContractError("invalid_write_policy", "--write-policy requires apply_and_show or always_ask.");
  }
  if (flags.json === true || !process.stdin.isTTY) {
    throw new CliContractError("write_policy_required", "This operation requires --write-policy apply_and_show|always_ask in non-interactive mode.");
  }
  console.log(prompt);
  console.log("  1. Apply and show changes (recommended)");
  console.log("  2. Always ask before writes");
  const answer = (await promptLine("Write policy (1 or 2): ")).trim().toLowerCase();
  if (answer === "1" || answer === "apply_and_show") return "apply_and_show";
  if (answer === "2" || answer === "always_ask") return "always_ask";
  throw new CliContractError("write_policy_selection_cancelled", "A write policy must be selected; no Project setting was changed.");
}

function parseJsonFlag<T>(value: string, flagName: string): T {
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON for ${flagName}: ${message}`);
  }
}

async function handleDrafts(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printDraftsHelp();
    return;
  }
  if (subcommand === "create" || subcommand === "update") {
    const chatId = subcommand === "update"
      ? rest[0]
      : typeof flags.chat === "string" ? flags.chat : undefined;
    const markdown = subcommand === "update" ? rest.slice(1).join(" ").trim() : rest.join(" ").trim();
    if (subcommand === "update" && !chatId) throw new Error("Missing chat ID for draft update.");
    if (!markdown) throw new Error(`Missing draft text for draft ${subcommand}.`);
    const draft = await client.saveDraft({
      chatId,
      markdown,
      preview: typeof flags.preview === "string" ? flags.preview : markdown.slice(0, 160),
    });
    printJson(draft);
    return;
  }
  if (subcommand === "list") {
    const drafts = await client.listDrafts(flags.refresh === true);
    printJson({ drafts });
    return;
  }
  if (subcommand === "get") {
    const chatId = rest[0];
    if (!chatId) throw new Error("Missing chat ID for draft get.");
    printJson({ draft: await client.getDraft(chatId, flags.refresh === true) });
    return;
  }
  if (subcommand === "clear") {
    const chatId = rest[0];
    if (!chatId) throw new Error("Missing chat ID for draft clear.");
    await client.clearDraft(chatId);
    printJson({ success: true, chat_id: chatId });
    return;
  }
  if (subcommand === "sync") {
    printJson({ versions: await client.reconcileDraftVersions() });
    return;
  }
  throw new Error(`Unknown drafts subcommand '${subcommand}'.`);
}

async function handleIdeaBucket(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printIdeaBucketHelp();
    return;
  }

  if (subcommand === "add") {
    const text = rest.join(" ").trim();
    if (!text) throw new Error("Missing IdeaBucket text for add.");
    const scheduledSendAt = typeof flags["scheduled-at"] === "string"
      ? parseUnixSecondsFlag(flags["scheduled-at"], "--scheduled-at")
      : undefined;
    printJson(await client.addIdeaBucketText({
      text,
      chatId: typeof flags.chat === "string" ? flags.chat : undefined,
      bucketId: typeof flags.bucket === "string" ? flags.bucket : undefined,
      scheduledSendAt,
      prompt: typeof flags.prompt === "string" ? flags.prompt : undefined,
    }));
    return;
  }

  if (subcommand === "audio") {
    const filePath = rest[0];
    if (!filePath) throw new Error("Missing audio file path for IdeaBucket audio.");
    const scheduledSendAt = typeof flags["scheduled-at"] === "string"
      ? parseUnixSecondsFlag(flags["scheduled-at"], "--scheduled-at")
      : undefined;
    printJson(await client.addIdeaBucketAudio({
      filePath,
      chatId: typeof flags.chat === "string" ? flags.chat : undefined,
      bucketId: typeof flags.bucket === "string" ? flags.bucket : undefined,
      scheduledSendAt,
      prompt: typeof flags.prompt === "string" ? flags.prompt : undefined,
    }));
    return;
  }

  if (subcommand === "status") {
    const bucketId = rest[0] ?? (typeof flags.bucket === "string" ? flags.bucket : undefined);
    printJson(await client.getIdeaBucketStatus(bucketId));
    return;
  }

  if (subcommand === "settings") {
    const action = rest[0] ?? "get";
    if (action === "get") {
      printJson(await client.getIdeaBucketSettings());
      return;
    }
    if (action === "set") {
      printJson(await client.saveIdeaBucketSettings({
        processingPrompt: typeof flags.prompt === "string" ? flags.prompt : undefined,
        processingTimes: typeof flags.times === "string" ? flags.times : undefined,
      }));
      return;
    }
    throw new Error(`Unknown ideabucket settings action '${action}'.`);
  }

  if (subcommand === "process") {
    const bucketId = rest[0] ?? (typeof flags.bucket === "string" ? flags.bucket : undefined);
    if (!bucketId) throw new Error("Missing IdeaBucket bucket ID for process.");
    printJson(await client.processIdeaBucketBucket(bucketId, { now: flags.now === true }));
    return;
  }

  throw new Error(`Unknown ideabucket subcommand '${subcommand}'.`);
}

function parseUnixSecondsFlag(value: string, flagName: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`Invalid ${flagName}; expected Unix seconds.`);
  return parsed > 10_000_000_000 ? Math.floor(parsed / 1000) : Math.floor(parsed);
}

function parseCredentialEnvironmentMappings(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of value.split(",")) {
    const [target, local, ...extra] = entry.split("=").map((item) => item.trim());
    if (!target || !local || extra.length > 0 || result[target]) throw new CliContractError("invalid_environment_mapping", "--environment must be a comma-separated TARGET=LOCAL_ENV mapping.");
    result[target] = local;
  }
  return result;
}

function escapeTerminalControls(value: string): string {
  // Security boundary: intentionally find raw terminal controls before rendering untrusted text.
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u${codePoint.toString(16).padStart(4, "0")}`;
  });
}

export function renderProjectWriteApprovalRequest(request: ProjectWriteApprovalRequest): string {
  const mutation = request.mutation;
  const bodyLabel = mutation.operation === "create_file" ? "Content" : "Patch";
  const body = mutation.operation === "create_file" ? mutation.content ?? "" : mutation.patch ?? "";
  return [
    "Project file write requested",
    `Operation: ${mutation.operation}`,
    `Path: ${escapeTerminalControls(mutation.path)}`,
    ...(mutation.expected_base ? [`Expected base: ${mutation.expected_base}`] : []),
    `${bodyLabel}:`,
    escapeTerminalControls(body),
  ].join("\n");
}

export function renderProjectReadApprovalRequest(request: ProjectReadApprovalRequest): string {
  return [
    "Project ignored-file read requested",
    `Path: ${escapeTerminalControls(request.path)}`,
    "This reads only this exact ignored file for the active chat.",
  ].join("\n");
}

export function renderRemoteCommandEvent(event: DecryptedRemoteCommandEvent): string {
  const identity = `${event.execution_id} #${event.sequence}`;
  if (event.event_kind === "output") {
    const raw = typeof event.payload.text === "string" ? event.payload.text : "";
    const limit = 24_000;
    const text = escapeTerminalControls(raw.slice(0, limit));
    const omitted = raw.length > limit ? `\n[${raw.length - limit} characters omitted from this display]` : "";
    return `Unreviewed command output (inert) ${identity}:\n${text}${omitted}`;
  }
  if (event.event_kind === "output_truncated") {
    return `Command output was truncated upstream (${identity}); displayed output does not cover the full process transcript.`;
  }
  if (event.event_kind === "terminal") {
    const safeError = typeof event.payload.error_message === "string" && event.payload.error_message
      ? `: ${escapeTerminalControls(event.payload.error_message.slice(0, 2_000))}`
      : "";
    return `Command ${event.status} (${identity})${safeError}`;
  }
  return `Command ${event.status} (${identity})`;
}

const EXPLICIT_PROJECT_MENTION = /@project:([A-Za-z0-9](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9]))*)/gi;

export function extractExplicitProjectMentions(message: string): string[] {
  const matches = Array.from(message.matchAll(EXPLICIT_PROJECT_MENTION), (match) => match[1]);
  const unique = new Map<string, string>();
  for (const target of matches) unique.set(target.toLocaleLowerCase("en-US"), target);
  return [...unique.values()];
}

async function resolveExplicitChatProject(
  client: OpenMatesClient,
  masterKey: Uint8Array,
  message: string,
  flags: Record<string, string | boolean>,
  context: { teamId?: string | null; personal?: boolean },
): Promise<{ message: string; projectId?: string }> {
  const mentions = extractExplicitProjectMentions(message);
  if (mentions.length > 1) {
    throw new CliContractError("project_focus_conflict", "A chat turn can explicitly activate only one Project focus.");
  }
  if (flags.project === true) throw new CliContractError("project_selection_required", "--project requires a Project slug or ID.");
  const flagTarget = typeof flags.project === "string" ? flags.project.trim() : null;
  const mentionTarget = mentions[0] ?? null;
  if (!flagTarget && !mentionTarget) return { message };
  const flagProject = flagTarget
    ? await requiredResolvedProject(client, masterKey, flagTarget, flags, context)
    : null;
  const mentionProject = mentionTarget
    ? await requiredResolvedProject(client, masterKey, mentionTarget, flags, context)
    : null;
  if (flagProject && mentionProject && flagProject.projectId !== mentionProject.projectId) {
    throw new CliContractError("project_focus_conflict", "--project and @project:… must identify the same Project.");
  }
  const project = flagProject ?? mentionProject;
  if (!project) return { message };
  return {
    message: message.replace(EXPLICIT_PROJECT_MENTION, `Project ${JSON.stringify(project.name)}`),
    projectId: project.projectId,
  };
}

// ---------------------------------------------------------------------------
// Chats
// ---------------------------------------------------------------------------

async function handleChats(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
  redactor?: OutputRedactor,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printChatsHelp();
    return;
  }

  const apiKey = resolveApiKey(flags) ?? undefined;
  const teamContext = teamContextFromFlags(flags);

  if (subcommand === "speak") {
    if (apiKey) throw new Error("Chat speech through --api-key is not supported; use an authenticated CLI session.");
    if (!client.hasSession()) throw new Error("Run `openmates login` before generating assistant speech.");
    const chatId = requiredStringFlag(rest[0], "<chat-id>");
    const messageId = typeof flags.message === "string" ? flags.message : undefined;
    const result = await client.generateExistingAssistantSpeech(chatId, { messageId, all: flags.all === true }, teamContext);
    if (flags.json === true) printJson(result);
    else {
      process.stdout.write(`Assistant speech saved for ${result.messages} message(s).\n`);
      process.stdout.write(`Generated ${result.generated_segments}, reused ${result.reused_segments}, failed ${result.failed_segments}.\n`);
    }
    if (result.failed_segments > 0) process.exitCode = 1;
    return;
  }

  if (rest[0] === "add-to-project") {
    if (apiKey) throw new Error("Chat add-to-project through --api-key is not supported by the CLI command; use an authenticated CLI session.");
    const projectId = requiredStringFlag(rest[1], "<project-id>");
    const project = await requiredResolvedProject(client, client.getMasterKeyBytes(), projectId, flags);
    const storageChoice = await resolveAddToProjectStorageChoice(client, project, flags, "chat");
    const result = await client.getChatMessages(subcommand, teamContext);
    const displayName = result.chat.title ?? result.chat.shortId ?? result.chat.id;
    const remoteCopyProposal = storageChoice.targetMode === "save_only_in_openmates"
      ? null
      : buildRemoteCopyProposal({
        objectType: "chat",
        objectId: result.chat.id,
        title: displayName,
        content: buildChatRemoteCopyMarkdown(result.chat, result.messages),
        source: storageChoice.source!,
        targetMode: storageChoice.targetMode,
      });
    const item = await createEncryptedProjectItem(client, project, {
      itemType: "chat",
      targetId: result.chat.id,
      displayName,
      folderId: typeof flags.folder === "string" ? flags.folder : null,
      metadata: { storage: storageChoice.targetMode, source: "cli_add_to_project", remote_copy_proposal: remoteCopyProposal ? { target_path: remoteCopyProposal.target_path, source_id: remoteCopyProposal.source_id } : null },
    });
    printAddToProjectResult({ objectType: "chat", objectId: result.chat.id, projectId: project.projectId, item, targetMode: storageChoice.targetMode, remoteCopyProposal }, flags);
    return;
  }

  if (rest[0] === "remove-from-project") {
    if (apiKey) throw new Error("Chat remove-from-project through --api-key is not supported by the CLI command; use an authenticated CLI session.");
    const projectId = requiredStringFlag(rest[1], "<project-id>");
    const project = await requiredResolvedProject(client, client.getMasterKeyBytes(), projectId, flags);
    const result = await client.getChatMessages(subcommand, teamContext);
    const removed = await client.deleteProjectItemByTarget(project.projectId, "chat", result.chat.id);
    printRemoveFromProjectResult({ objectType: "chat", objectId: result.chat.id, projectId: project.projectId, deleted: removed.deleted, deletedCount: removed.deleted_count }, flags);
    return;
  }

  if (rest[0] === "tasks") {
    await handleTasks(client, rest[1], rest.slice(2), { ...flags, chat: subcommand }, redactor);
    return;
  }

  if (rest[0] === "plans") {
    await handlePlans(client, rest[1], rest.slice(2), { ...flags, chat: subcommand }, redactor);
    return;
  }

  if (subcommand === "list") {
    const limit =
      typeof flags.limit === "string" ? parseInt(flags.limit, 10) : 10;
    const page = typeof flags.page === "string" ? parseInt(flags.page, 10) : 1;
    const result = apiKey
      ? await listApiKeyChats(client, apiKey, limit, page)
      : client.hasSession()
        ? await client.listChats(limit, page, teamContext)
        : listExampleChats(limit, page);
    if (flags.json === true) {
      printJson(result);
    } else {
      printChatsTable(result);
    }
    return;
  }

  if (subcommand === "search") {
    const query = rest.join(" ").trim();
    if (!query)
      throw new Error(
        "Missing search query. Usage: openmates chats search <query>",
      );
    const result = apiKey
      ? await searchApiKeyChats(client, apiKey, query)
      : client.hasSession()
        ? await client.searchChats(query, teamContext)
        : searchExampleChats(query);
    if (flags.json === true) {
      printJson(result);
    } else {
      printChatsTable({
        chats: result,
        total: result.length,
        page: 1,
        limit: result.length,
        hasMore: false,
      });
    }
    return;
  }

  if (subcommand === "usage") {
    if (apiKey) throw new Error("Chat usage requires a signed-in CLI session.");
    const chatId = requiredStringFlag(rest[0], "<chat-id>");
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
    const id = uuid.test(chatId) ? chatId : await client.resolveFullChatId(chatId, teamContext);
    if (!id) throw new Error("Chat could not be resolved.");
    const params = new URLSearchParams({chat_id: id, include_archived: "true"});
    const report = await client.settingsGet(`usage/chat-entries?${params}`) as {
      total_credits: number;
      entries: Array<{ app_id: string; skill_id: string; credits: number; created_at: number }>;
    };
    if (!Array.isArray(report.entries) || typeof report.total_credits !== "number") {
      throw new Error("This OpenMates server has not enabled complete chat usage yet.");
    }
    if (flags.json === true) {
      printJson(report);
    } else {
      console.log(`Chat ${id} · ${report.total_credits} credits`);
      for (const row of report.entries) {
        console.log(`${row.app_id} / ${row.skill_id} · ${row.credits} credits · ${new Date(row.created_at * 1000).toISOString()}`);
      }
    }
    return;
  }

  if (subcommand === "files") {
    const chatId = rest[0];
    if (!chatId) {
      throw new Error("Missing chat ID. Usage: openmates chats files <chat-id> [--json]");
    }
    const resolvedId = chatId.toLowerCase() === "last" ? "__last__" : chatId;
    if (apiKey) {
      throw new Error("Chat file listing through --api-key is not supported; use an authenticated CLI session so encrypted chat embeds can be decrypted locally.");
    }

    if (!client.hasSession()) {
      const example = resolveExampleChatForOpen(resolvedId === "__last__" ? "1" : resolvedId);
      if (!example) {
        throw new Error(`Example chat '${chatId}' not found. Run 'openmates chats list' to see available examples.`);
      }
      printChatFiles(example.chat, example.files, flags, { example: true });
      return;
    }

    const { chat, messages } = await client.getChatMessages(resolvedId, teamContext);
    const result = await loadChatFileReferencesForCli(client, chat.id, messages, teamContext);
    if (flags.download !== true) {
      if (typeof flags.output === "string") throw new Error("--output needs --download. Usage: openmates chats files <chat-id> --download [--output <dir>]");
      printChatFiles(chat, result.files, flags, { errors: result.errors });
      return;
    }
    const outputDir = (await import("node:path")).resolve(typeof flags.output === "string" ? flags.output : process.cwd());
    const download = await saveChatEmbedFiles(client, result.downloads, outputDir);
    const errors = [...result.errors, ...download.errors];
    if (flags.json === true) {
      printJson({ chat_id: chat.id, title: chat.title, output_dir: outputDir, saved: download.saved, errors });
    } else {
      header(`Downloaded files for ${chat.title ?? chat.shortId ?? chat.id}`);
      if (download.saved.length === 0) process.stdout.write("\x1b[2mNo downloadable files found for this chat.\x1b[0m\n");
      for (const path of download.saved) process.stdout.write(`  \x1b[32m\u2713\x1b[0m ${path}\n`);
      for (const error of errors) process.stderr.write(`Warning: could not download from embed ${error.embed_id}: ${error.message}\n`);
    }
    if (download.errors.length > 0) process.exitCode = 1;
    return;
  }

  if (subcommand === "messages") {
    const chatId = rest[0];
    if (!chatId) {
      throw new Error("Missing chat ID. Usage: openmates chats messages <chat-id> [--json]");
    }
    const resolvedId = chatId.toLowerCase() === "last" ? "__last__" : chatId;
    const result = apiKey
      ? await createCliOpenMates(client, apiKey).chats.messages({
          chatId: resolvedId === "__last__"
            ? String((await createCliOpenMates(client, apiKey).chats.list({ limit: 1 }))[0]?.id ?? "")
            : resolvedId,
        })
      : await client.getChatMessageSummaries(resolvedId, teamContext);
    if (flags.json === true) {
      printJson(result);
    } else {
      printChatMessagesTable(result.chat as ChatListItem, result.messages as Array<DecryptedMessage & { preview?: string }>);
    }
    return;
  }

  if (subcommand === "fork") {
    const chatId = rest[0];
    const fromMessageId = typeof flags["from-message"] === "string" ? flags["from-message"] : undefined;
    if (!chatId || !fromMessageId) {
      throw new Error("Missing fork target. Usage: openmates chats fork <chat-id> --from-message <message-id> [--title <title>] [--json]");
    }
    const result = apiKey
      ? await createCliOpenMates(client, apiKey).chats.fork({
          chatId,
          fromMessageId,
          title: typeof flags.title === "string" ? flags.title : undefined,
        })
      : await client.forkChat({
          chatId,
          fromMessageId,
          title: typeof flags.title === "string" ? flags.title : undefined,
          ...teamContext,
        });
    if (flags.json === true) {
      printJson(result);
    } else {
      process.stdout.write(`Forked chat ${String(result.chat_id)} (${String(result.copied_message_count)} messages copied)\n`);
    }
    return;
  }

  if (subcommand === "rewind") {
    const chatId = rest[0];
    const toMessageId = typeof flags["to-message"] === "string" ? flags["to-message"] : undefined;
    if (!chatId || !toMessageId) {
      throw new Error("Missing rewind target. Usage: openmates chats rewind <chat-id> --to-message <message-id> [--send <prompt>] [--dry-run] [--yes] [--json]");
    }
    const dryRun = flags["dry-run"] === true || flags.yes !== true;
    const send = typeof flags.send === "string" ? flags.send : undefined;
    const result = apiKey
      ? await createCliOpenMates(client, apiKey).chats.rewind({
          chatId,
          toMessageId,
          send,
          dryRun,
          confirmDestructive: flags.yes === true,
        })
      : await client.rewindChat({
          chatId,
          toMessageId,
          send,
          dryRun,
          confirmDestructive: flags.yes === true,
          responseTimeoutMs: parseResponseTimeoutMs(flags),
          ...teamContext,
        });
    if (flags.json === true) {
      printJson(result);
    } else {
      printChatRewindResult(result);
    }
    return;
  }

  if (subcommand === "retry") {
    const chatId = rest[0];
    if (!chatId) {
      throw new Error("Missing chat ID. Usage: openmates chats retry <chat-id> [--dry-run] [--yes] [--json]");
    }
    const dryRun = flags["dry-run"] === true || flags.yes !== true;
    const result = apiKey
      ? await createCliOpenMates(client, apiKey).chats.retry({
          chatId,
          dryRun,
          confirmDestructive: flags.yes === true,
        })
      : await client.retryChat({
          chatId,
          dryRun,
          confirmDestructive: flags.yes === true,
          responseTimeoutMs: parseResponseTimeoutMs(flags),
          ...teamContext,
        });
    if (flags.json === true) {
      printJson(result);
    } else {
      printChatRewindResult(result);
    }
    return;
  }

  if (subcommand === "new") {
    let message = rest.join(" ").trim();
    if (!message)
      throw new Error(
        "Missing message text. Usage: openmates chats new <message>",
      );
    const hasProjectSelection = flags.project !== undefined || extractExplicitProjectMentions(message).length > 0;
    if (apiKey && hasProjectSelection) {
      throw new Error("Project focus through --api-key is not supported; use an authenticated CLI session.");
    }
    if (!client.hasSession() && hasProjectSelection) {
      throw new Error("Project focus requires an authenticated CLI session.");
    }
    const projectSelection = client.hasSession()
      ? await resolveExplicitChatProject(client, client.getMasterKeyBytes(), message, flags, teamContext)
      : { message, projectId: undefined };
    message = projectSelection.message;
    const projectId = projectSelection.projectId;
    const result = apiKey
      ? await sendApiKeyChatNew(client, apiKey, message, flags)
      : await sendMessageStreaming(
          client,
          {
            message,
            chatId: undefined,
            projectId,
            slug: typeof flags.slug === "string" ? flags.slug : undefined,
            incognito: false,
            json: flags.json === true,
            autoApproveSubChats: flags["auto-approve"] === true,
            autoApproveMemories: flags["auto-approve-memories"] === true,
            acceptTaskProposals: flags["accept-task-proposals"] === true,
            piiDetection: flags["no-pii-detection"] !== true,
            taskUpdateJobs: flags["no-task-update-jobs"] !== true,
            responseTimeoutMs: parseResponseTimeoutMs(flags),
            ...teamContext,
            anonymousLearningMode: client.hasSession() ? undefined : parseAnonymousLearningModeFlags(flags),
          },
          redactor,
        );
    if (flags.json === true) printJson(result);
    return;
  }

  if (subcommand === "send") {
    const chatId = typeof flags.chat === "string" ? flags.chat : undefined;
    let message = rest.join(" ").trim();

    // --followup <n>: pick the nth follow-up suggestion for this chat instead
    // of requiring the user to retype the full text.
    // Requires --chat <id> because suggestions are stored per-chat.
    if (
      typeof flags.followup === "string" ||
      typeof flags.followup === "boolean"
    ) {
      const rawN =
        typeof flags.followup === "string" ? flags.followup : rest[0];
      const n = parseInt(String(rawN), 10);
      if (!chatId) {
        console.error(
          "--followup requires --chat <id> so the chat's suggestions can be loaded.\n" +
            "Usage: openmates chats send --chat <id> --followup <n>",
        );
        process.exit(1);
      }
      if (isNaN(n) || n < 1) {
        console.error(
          `Invalid --followup value '${rawN}'. Must be a positive integer (1, 2, 3, ...).`,
        );
        process.exit(1);
      }

      // Resolve the full chat ID first so getChatFollowUpSuggestions can match it.
      const fullId = await client
        .resolveFullChatId(chatId, teamContext)
        .catch(() => undefined);
      if (!fullId) {
        console.error(
          `Chat '${chatId}' not found. Run 'openmates chats list' to see available chats.`,
        );
        process.exit(1);
      }

      const suggestions = await client.getChatFollowUpSuggestions(fullId, teamContext);
      if (suggestions.length === 0) {
        console.error(
          `No follow-up suggestions stored for chat '${chatId}'.\n` +
            "Suggestions are generated by the AI after your conversation and may take a moment to arrive.\n" +
            "Run 'openmates chats show " +
            chatId +
            "' to check if suggestions have been saved.",
        );
        process.exit(1);
      }
      if (n > suggestions.length) {
        console.error(
          `Follow-up #${n} not found — chat '${chatId}' has ${suggestions.length} suggestion${suggestions.length !== 1 ? "s" : ""}.\n`,
        );
        for (let i = 0; i < suggestions.length; i++) {
          process.stderr.write(`  ${i + 1}. ${suggestions[i]}\n`);
        }
        process.exit(1);
      }

      message = suggestions[n - 1];
      if (!flags.json) {
        process.stderr.write(
          `\x1b[2mUsing follow-up #${n}: "${message}"\x1b[0m\n`,
        );
      }
    }

    if (!message) {
      throw new Error(
        "Missing message text.\n" +
          "Usage: openmates chats send [--chat <id>] <message>\n" +
          "   or: openmates chats send --chat <id> --followup <n>",
      );
    }

    if (apiKey && (flags.project !== undefined || extractExplicitProjectMentions(message).length > 0)) {
      throw new Error("Project focus through --api-key is not supported; use an authenticated CLI session.");
    }
    const projectSelection = await resolveExplicitChatProject(client, client.getMasterKeyBytes(), message, flags, teamContext);
    message = projectSelection.message;
    const projectId = projectSelection.projectId;
    const result = await sendMessageStreaming(
      client,
      {
        message,
        chatId,
        projectId,
        slug: chatId ? undefined : typeof flags.slug === "string" ? flags.slug : undefined,
        incognito: flags.incognito === true,
        json: flags.json === true,
        autoApproveSubChats: flags["auto-approve"] === true,
        autoApproveMemories: flags["auto-approve-memories"] === true,
        acceptTaskProposals: flags["accept-task-proposals"] === true,
        piiDetection: flags["no-pii-detection"] !== true,
        taskUpdateJobs: flags["no-task-update-jobs"] !== true,
        responseTimeoutMs: parseResponseTimeoutMs(flags),
        ...teamContext,
      },
      redactor,
    );
    if (flags.json === true) printJson(result);
    return;
  }

  if (subcommand === "answer-interactive") {
    const chatId = typeof flags.chat === "string" ? flags.chat : undefined;
    const questionJson = typeof flags["question-json"] === "string" ? flags["question-json"] : undefined;
    const answerJson = typeof flags["answer-json"] === "string" ? flags["answer-json"] : undefined;

    if (!chatId || !questionJson || !answerJson) {
      throw new Error(
        "Missing interactive answer data. Usage: openmates chats answer-interactive --chat <id> --question-json '<json>' --answer-json '<json>'",
      );
    }

    const question = parseJsonFlag<InteractiveQuestionPayload>(questionJson, "--question-json");
    const answer = parseJsonFlag<InteractiveQuestionAnswer>(answerJson, "--answer-json");
    const formatted = formatInteractiveQuestionAnswer(question, answer);
    const result = await sendMessageStreaming(
      client,
      {
        message: formatted.messageContent,
        chatId,
        incognito: false,
        json: flags.json === true,
        autoApproveSubChats: flags["auto-approve"] === true,
        autoApproveMemories: flags["auto-approve-memories"] === true,
        acceptTaskProposals: flags["accept-task-proposals"] === true,
        piiDetection: flags["no-pii-detection"] !== true,
        responseTimeoutMs: parseResponseTimeoutMs(flags),
        ...teamContext,
      },
      redactor,
    );
    if (flags.json === true) printJson(result);
    return;
  }

  if (subcommand === "incognito") {
    const message = rest.join(" ").trim();
    if (!message)
      throw new Error(
        "Missing message text. Usage: openmates chats incognito <message>",
      );
    const result = await sendMessageStreaming(
      client,
      {
        message,
        incognito: true,
        json: flags.json === true,
        autoApproveSubChats: flags["auto-approve"] === true,
        autoApproveMemories: flags["auto-approve-memories"] === true,
        piiDetection: flags["no-pii-detection"] !== true,
        responseTimeoutMs: parseResponseTimeoutMs(flags),
      },
      redactor,
    );
    if (flags.json === true) printJson(result);
    return;
  }

  if (subcommand === "incognito-history") {
    printIncognitoNoHistoryNotice(flags.json === true);
    return;
  }

  if (subcommand === "incognito-clear") {
    printIncognitoNoHistoryNotice(flags.json === true);
    return;
  }

	if (subcommand === "show") {
		const chatId = rest[0];
		if (!chatId) {
			console.error("Missing chat ID.\n");
			printChatsHelp();
			process.exit(1);
		}
		// "last" opens the most recently modified chat
		const resolvedId = chatId.toLowerCase() === "last" ? "__last__" : chatId;
		const showAllMessages = flags.all === true;
		if (apiKey) {
			const sdk = createCliOpenMates(client, apiKey);
			const sdkChatId = resolvedId === "__last__"
				? (await sdk.chats.list({ limit: 1 }))[0]?.id
				: resolvedId;
			if (!sdkChatId) {
				throw new Error("No chats found for API key session.");
			}
			const loaded = showAllMessages
				? await sdk.chats.load(sdkChatId)
				: await sdk.chats.messages({ chatId: sdkChatId, limit: 30 });
			const apiKeyHasMoreBefore = (loaded as { hasMoreBefore?: boolean }).hasMoreBefore === true;
			const { chat, messages, followUpSuggestions } = normalizeApiKeyLoadedChat(loaded as Record<string, unknown>);
			if (flags.json === true) {
				printJson({
					chat,
					messages,
					follow_up_suggestions: followUpSuggestions,
					...(showAllMessages ? {} : { has_more_before: apiKeyHasMoreBefore }),
				});
			} else {
				await printChatConversationRaw(chat, messages);
				if (!showAllMessages && apiKeyHasMoreBefore) {
					process.stdout.write("\nShowing latest 30 messages. Use --all for full history.\n");
				}
			}
			return;
		}
		if (!client.hasSession()) {
			const example = resolveExampleChatForOpen(resolvedId === "__last__" ? "1" : resolvedId);
			if (!example) {
        console.error(
          `Example chat '${chatId}' not found. Run 'openmates chats list' to see available examples.`,
        );
        process.exit(1);
      }
      if (flags.json === true) {
        printJson({
          chat: example.chat,
          messages: example.messages,
          follow_up_suggestions: example.followUpSuggestions,
        });
      } else if (flags.raw === true) {
        await printChatConversationRaw(example.chat, example.messages, { example: true });
      } else {
        await printChatConversation(client, example.chat, example.messages, example.followUpSuggestions, { example: true });
      }
      return;
    }
    const messageResult = showAllMessages
      ? await client.getChatMessages(resolvedId, teamContext)
      : await client.getChatMessagesWindow(resolvedId, { ...teamContext, limit: 30 });
    const { chat, messages } = messageResult;
    if (flags.json === true) {
      // Fetch follow-up suggestions for JSON output too
      const followUpSuggestions = await client
        .getChatFollowUpSuggestions(chat.id, teamContext)
        .catch(() => [] as string[]);
      printJson({
        chat,
        messages,
        follow_up_suggestions: followUpSuggestions,
        ...(showAllMessages || !("hasMoreBefore" in messageResult) ? {} : { has_more_before: messageResult.hasMoreBefore }),
      });
    } else if (flags.raw === true) {
      await printChatConversationRaw(chat, messages);
      if (!showAllMessages && "hasMoreBefore" in messageResult && messageResult.hasMoreBefore) {
        process.stdout.write("\nShowing latest 30 messages. Use --all for full history.\n");
      }
    } else {
      // Fetch follow-up suggestions to display at the end of the conversation
      const followUpSuggestions = await client
        .getChatFollowUpSuggestions(chat.id, teamContext)
        .catch(() => [] as string[]);
      await printChatConversation(client, chat, messages, followUpSuggestions);
      if (!showAllMessages && "hasMoreBefore" in messageResult && messageResult.hasMoreBefore) {
        process.stdout.write("\nShowing latest 30 messages. Use --all for full history.\n");
      }
    }
    return;
  }

  if (subcommand === "delete") {
    // Collect IDs from positional args
    const chatIds = rest.filter((arg) => arg.length > 0);
    if (chatIds.length === 0) {
      throw new Error(
        "Missing chat IDs. Usage: openmates chats delete <id1> [id2] [id3] ...",
      );
    }

    // Resolve titles only for the interactive confirmation prompt. --yes is
    // commonly used in automation and should go straight to the delete path.
    const resolved: Array<{ input: string; title: string | null }> = [];
    if (flags.yes === true) {
      for (const id of chatIds) resolved.push({ input: id, title: null });
    } else {
      for (const id of chatIds) {
        try {
          const { chat } = await client.getChatMessages(id, teamContext);
          resolved.push({ input: id, title: chat.title ?? null });
        } catch {
          resolved.push({ input: id, title: null });
        }
      }
    }

    if (flags.yes !== true) {
      // Show what will be deleted and ask for confirmation
      process.stdout.write("\nChats to delete:\n");
      for (const r of resolved) {
        const label = r.title ? `"${r.title}"` : "(unable to resolve title)";
        process.stdout.write(`  \x1b[31m\u2717\x1b[0m ${r.input}  ${label}\n`);
      }
      process.stdout.write("\n");

      const rl = await import("node:readline");
      const iface = rl.createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      const answer = await new Promise<string>((resolve) => {
        iface.question(
          `Delete ${resolved.length} chat(s)? This cannot be undone. [y/N] `,
          resolve,
        );
      });
      iface.close();

      if (answer.trim().toLowerCase() !== "y") {
        console.log("Aborted.");
        return;
      }
    }

    // Delete each chat
    let deleted = 0;
    for (const r of resolved) {
      try {
        if (apiKey) {
          await createCliOpenMates(client, apiKey).chats.delete(
            r.input,
            { confirmed: true },
          );
        } else {
          await client.deleteChat(r.input, teamContext);
        }
        const label = r.title ? `"${r.title}"` : r.input;
        process.stdout.write(`  \x1b[32m\u2713\x1b[0m Deleted ${label}\n`);
        deleted++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stdout.write(
          `  \x1b[31m\u2717\x1b[0m Failed to delete ${r.input}: ${msg}\n`,
        );
      }
    }
    console.log(`\n${deleted}/${resolved.length} chat(s) deleted.`);
    return;
  }

  if (subcommand === "download") {
    const chatId = rest[0];
    if (!chatId) {
      console.error("Missing chat ID.\n");
      printChatsHelp();
      process.exit(1);
    }
    const resolvedId = chatId.toLowerCase() === "last" ? "__last__" : chatId;
    const { chat, messages } = await client.getChatMessages(resolvedId, teamContext);

    // Determine output directory
    const outputDir =
      typeof flags.output === "string" ? flags.output : process.cwd();
    const useZip = flags.zip === true;

    // Generate filename base (same pattern as web app: YYYY-MM-DD_HH-MM-SS_title)
    const timestampMs =
      chat.updatedAt && chat.updatedAt < 1e12
        ? chat.updatedAt * 1000
        : (chat.updatedAt ?? Date.now());
    const dateStr = new Date(timestampMs)
      .toISOString()
      .slice(0, 19)
      .replace(/[:-]/g, "-")
      .replace("T", "_");
    const safeTitle = (chat.title ?? "Untitled Chat")
      .replace(/[<>:"/\\|?*]/g, "")
      .substring(0, 50)
      .trim();
    const filenameBase = `${dateStr}_${safeTitle}`;

    // Build YAML content (mirrors chatExportService.convertChatToYaml)
    const yamlChat: Record<string, unknown> = {
      title: chat.title ?? null,
      exported_at: new Date().toISOString(),
      message_count: messages.length,
      summary: chat.summary ?? null,
    };
    const yamlMessages: Record<string, unknown>[] = [];
    for (const msg of messages) {
      const msgTimestampMs =
        msg.createdAt < 1e12 ? msg.createdAt * 1000 : msg.createdAt;
      yamlMessages.push({
        role: msg.role,
        sender:
          msg.senderName ??
          (msg.role === "user" ? "You" : (msg.category ?? "Assistant")),
        model: msg.modelName ?? null,
        timestamp: new Date(msgTimestampMs).toISOString(),
        content: msg.content,
      });
    }
    // Simple YAML serialization (no external dependency)
    const yamlContent = serializeToYaml({
      chat: yamlChat,
      messages: yamlMessages,
    });

    // Build Markdown content (mirrors zipExportService.convertChatToMarkdown)
    let mdContent = "";
    if (chat.title) mdContent += `# ${chat.title}\n\n`;
    mdContent += `*Created: ${new Date(timestampMs).toISOString()}*\n\n---\n\n`;
    for (const msg of messages) {
      const msgTimestampMs =
        msg.createdAt < 1e12 ? msg.createdAt * 1000 : msg.createdAt;
      const role =
        msg.role === "user" ? "You" : (msg.senderName ?? "Assistant");
      mdContent += `## ${role} - ${new Date(msgTimestampMs).toISOString()}\n\n`;
      // Strip embed JSON blocks from markdown output, keep surrounding text
      const cleaned = msg.content.replace(
        /```(?:json_embed|json)\n[\s\S]*?\n```/g,
        "",
      );
      if (cleaned.trim()) mdContent += `${cleaned.trim()}\n\n`;
    }

    // Extract code embeds and video transcript embeds from messages
    const codeEmbeds: Array<{
      embedId: string;
      language: string;
      filename?: string;
      content: string;
      filePath?: string;
    }> = [];
    const transcriptEmbeds: Array<{
      embedId: string;
      filename: string;
      content: string;
    }> = [];
    const diagramEmbeds: Array<{ embedId: string; content: string }> = [];
    const calendarEmbeds: Array<{ filename: string; content: string }> = [];

    // Collect every referenced embed (UUIDs, embed_ref slugs, children, inputs).
    const collected = await collectChatEmbeds({
      getEmbed: (id, options) => client.getEmbed(id, { ...teamContext, ...options }),
      findChatEmbedByRef: (ref, chatId) => client.findChatEmbedByRef(ref, chatId, teamContext),
    }, chat.id, messages);
    for (const error of collected.errors) {
      process.stderr.write(`Could not export embed ${error.embed_id}: ${error.message}\n`);
    }
    const embedFileDownloads: Array<{ embed: DecryptedEmbed; entry: EmbedFileEntry }> = [];
    for (const embed of collected.embeds) {
      const eid = embed.embedId;
      for (const entry of listEmbedFiles(embed)) embedFileDownloads.push({ embed, entry });

        if (embed.type === "calendar_event" || embed.type === "calendar-event") {
          const file = buildCalendarEventFile(embed.embedId, embed.content);
          if (file) {
            const event = embed.content?.primary_event as Record<string, unknown> | undefined;
            const title = typeof event?.title === "string" ? event.title : "calendar-event";
            calendarEmbeds.push({ filename: `${sanitizeCalendarFilename(title)}-${embed.embedId.slice(0, 8)}.ics`, content: file });
          }
        }

        if ((embed.type === "diagram_html" || embed.type === "diagrams-html")
          && typeof embed.content?.html_source === "string" && embed.content.html_source) {
          diagramEmbeds.push({ embedId: embed.embedId, content: embed.content.html_source });
        }

        // Code embeds
        if (embed.type === "code" && embed.content) {
          const code =
            typeof embed.content.code === "string"
              ? embed.content.code
              : typeof embed.content.content === "string"
                ? (embed.content.content as string)
                : null;
          if (code) {
            codeEmbeds.push({
              embedId: embed.embedId,
              language:
                typeof embed.content.language === "string"
                  ? embed.content.language
                  : "text",
              filename:
                typeof embed.content.filename === "string"
                  ? embed.content.filename
                  : undefined,
              content: code,
              filePath:
                typeof embed.content.file_path === "string"
                  ? embed.content.file_path
                  : undefined,
            });
          }
        }

        // Video transcript embeds
        if (
          embed.type === "app_skill_use" &&
          embed.appId === "videos" &&
          (embed.skillId === "get_transcript" ||
            embed.skillId === "get-transcript") &&
          embed.content
        ) {
          const results = (embed.content.results ??
            embed.content.data ??
            []) as Array<Record<string, unknown>>;
          if (Array.isArray(results) && results.length > 0) {
            let text = "";
            for (const r of results) {
              const meta = r.metadata as
                | Record<string, unknown>
                | undefined;
              if (meta?.title) text += `# ${meta.title}\n\n`;
              if (r.url) text += `Source: ${r.url}\n\n`;
              text += String(
                r.transcript ??
                  r.formatted_transcript ??
                  r.text ??
                  r.content ??
                  "",
              );
              text += "\n\n---\n\n";
            }
            let fname = `${eid.slice(0, 8)}_transcript.md`;
            const firstMeta = (results[0]?.metadata as
              | Record<string, unknown>
              | undefined);
            if (firstMeta?.title) {
              fname = `${String(firstMeta.title).replace(/[^a-z0-9]/gi, "_").toLowerCase()}_transcript.md`;
            }
            transcriptEmbeds.push({
              embedId: eid,
              filename: fname,
              content: text,
            });
          }
        }
    }

    // Build every output entry once, then write a folder or an in-process ZIP.
    const { mkdir, writeFile, rename } = await import("node:fs/promises");
    const { join, dirname, posix } = await import("node:path");
    const safeRelative = (path: string): string =>
      posix.normalize(path.replace(/\\/g, "/")).split("/").filter(part => part && part !== "." && part !== "..").join("/");
    const entries: Array<{ path: string; data: string | Uint8Array }> = [
      { path: `${filenameBase}.yml`, data: yamlContent },
      { path: `${filenameBase}.md`, data: mdContent },
    ];
    for (const event of calendarEmbeds) entries.push({ path: `calendar/${safeRelative(event.filename)}`, data: event.content });
    for (const ce of codeEmbeds) {
      const fpath = safeRelative(ce.filePath ?? ce.filename ?? `${ce.embedId.slice(0, 8)}.${getExtForLang(ce.language)}`)
        || `${ce.embedId.slice(0, 8)}.${getExtForLang(ce.language)}`;
      entries.push({ path: `code/${fpath}`, data: ce.content });
    }
    for (const te of transcriptEmbeds) entries.push({ path: `transcripts/${safeRelative(te.filename)}`, data: te.content });
    for (const diagram of diagramEmbeds) entries.push({ path: `diagrams/${diagram.embedId}.html`, data: diagram.content });
    // Uploaded and generated files (embroidery machine files, images, audio, PDFs).
    const uniqueFileName = createUniqueNamer();
    let fileErrors = 0;
    for (const { embed, entry } of embedFileDownloads) {
      try {
        const file = await fetchEmbedFile(client, embed, entry);
        entries.push({ path: `files/${uniqueFileName(file.filename)}`, data: file.bytes });
      } catch (error) {
        fileErrors += 1;
        process.stderr.write(`Could not download ${entry.filename} from embed ${embed.embedId}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    if (fileErrors > 0) process.exitCode = 1;

    const target = useZip ? join(outputDir, `${filenameBase}.zip`) : join(outputDir, filenameBase);
    if (useZip) {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      for (const entry of entries) zip.file(entry.path, entry.data);
      const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
      await mkdir(outputDir, { recursive: true });
      const partial = `${target}.${process.pid}.partial`;
      await writeFile(partial, bytes, { mode: 0o600 });
      await rename(partial, target);
      if (flags.json !== true) process.stdout.write(`\x1b[32m\u2713\x1b[0m ${target} (${entries.length} file(s))\n`);
    } else {
      for (const entry of entries) {
        const fullPath = join(target, entry.path);
        await mkdir(dirname(fullPath), { recursive: true });
        await writeFile(fullPath, entry.data);
      }
      if (flags.json !== true) {
        const label = chat.title ? `"${chat.title}"` : chatHandle(chat);
        process.stdout.write(`\x1b[1mDownloaded chat ${label}\x1b[0m → ${target}\n\n`);
        for (const entry of entries) process.stdout.write(`  \x1b[32m\u2713\x1b[0m ${entry.path}\n`);
        process.stdout.write(`\n\x1b[2m${entries.length} file(s) written.\x1b[0m\n`);
      }
    }

    if (flags.json === true) {
      printJson({
        chat_id: chat.id,
        title: chat.title,
        output_dir: target,
        files: entries.map(entry => entry.path),
        code_embeds: codeEmbeds.length,
        transcript_embeds: transcriptEmbeds.length,
        calendar_embeds: calendarEmbeds.length,
        embed_files: entries.filter(entry => entry.path.startsWith("files/")).length,
      });
    }
    return;
  }

  if (subcommand === "share") {
    const id = rest[0] || "last";
    const durationSeconds = (
      typeof flags.expires === "string" ? parseInt(flags.expires, 10) : 0
    ) as ShareDuration;
    const password =
      typeof flags.password === "string" ? flags.password : undefined;

    if (password && password.length > 10) {
      console.error("Password must be at most 10 characters.");
      process.exit(1);
    }

    try {
      const url = await client.createChatShareLink(
        id,
        durationSeconds,
        password,
        { includeSensitiveData: flags["include-sensitive-data"] === true },
      );
      if (flags.json === true) {
        printJson({
          url,
          chat_id: id,
          expires: durationSeconds,
          password_protected: !!password,
        });
      } else {
        process.stdout.write(`\n[1mChat share link[0m\n`);
        process.stdout.write(`${url}\n\n`);
        if (durationSeconds > 0) {
          process.stdout.write(
            `[2mExpires in ${humanizeDuration(durationSeconds)}[0m\n`,
          );
        }
        if (password) {
          process.stdout.write(`[2mPassword protected[0m\n`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Share link error: ${msg}`);
      process.exit(1);
    }
    return;
  }

  if (subcommand === "open") {
    if (!client.hasSession()) {
      const target = rest[0] ?? "1";
      const example = resolveExampleChatForOpen(target);
      if (!example) {
        console.error(
          `Example chat '${target}' not found. Run 'openmates chats list' to see available examples.`,
        );
        process.exit(1);
      }
      const appUrl = deriveAppUrl(client.apiUrl);
      const url = `${appUrl}/example/${example.chat.slug}`;
      if (!flags.json) {
        process.stderr.write(
          `\x1b[2mOpening example chat: "${example.chat.title ?? example.chat.slug}"\x1b[0m\n`,
        );
      }
      await openUrl(url);
      if (flags.json === true) {
        printJson({
          url,
          chat_id: example.chat.id,
          slug: example.chat.slug,
          title: example.chat.title,
          source: "example",
        });
      }
      return;
    }

    const n = rest[0] !== undefined ? parseInt(rest[0], 10) : 1;
    if (isNaN(n) || n < 1) {
      console.error(
        `Invalid position '${rest[0]}'. Must be a positive integer (1 = most recent, 2 = second most recent, ...).`,
      );
      process.exit(1);
    }

    // Fetch enough chats to reach position n (sorted most-recent-first)
    const result = await client.listChats(n, 1, teamContext);
    if (result.total === 0) {
      console.error(
        "No chats found. Run 'openmates chats list' to sync.",
      );
      process.exit(1);
    }
    if (n > result.total) {
      console.error(
        `Only ${result.total} chat(s) available — cannot open chat #${n}.`,
      );
      process.exit(1);
    }

    const chat = result.chats[n - 1];
    const appUrl = deriveAppUrl(client.apiUrl);
    const url = `${appUrl}/#chat-id=${chat.id}`;

    if (!flags.json) {
      const label = chat.title ? `"${chat.title}"` : chatHandle(chat);
      process.stderr.write(
        `\x1b[2mOpening chat #${n}: ${label}\x1b[0m\n`,
      );
    }

    await openUrl(url);

    if (flags.json === true) {
      printJson({ url, chat_id: chat.id, position: n, title: chat.title });
    }
    return;
  }

  console.error(`Unknown chats subcommand '${subcommand}'.\n`);
  printChatsHelp();
  process.exit(1);
}

async function listApiKeyChats(
  client: OpenMatesClient,
  apiKey: string,
  limit: number,
  page: number,
): Promise<ChatListPage> {
  const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 10;
  const safePage = Number.isFinite(page) && page > 0 ? page : 1;
  const sdk = createCliOpenMates(client, apiKey);
  const chats = await sdk.chats.list({ limit: safeLimit, offset: (safePage - 1) * safeLimit });
  return sdkChatsToChatListPage(chats, safeLimit, safePage);
}

async function searchApiKeyChats(
  client: OpenMatesClient,
  apiKey: string,
  query: string,
): Promise<ChatListItem[]> {
  const sdk = createCliOpenMates(client, apiKey);
  const chats = await sdk.chats.search(query, { limit: 0 });
  return sdkChatsToChatListPage(chats, chats.length || 1, 1).chats;
}

function sdkChatsToChatListPage(
  chats: EncryptedChatMetadata[],
  limit: number,
  page: number,
): ChatListPage {
  return {
    chats: chats.map((chat) => {
      const category = typeof chat.category === "string" ? chat.category : null;
      return {
        id: chat.id,
        shortId: chat.id.slice(0, 8),
        slug: typeof chat.slug === "string" && chat.slug ? chat.slug : null,
        title: typeof chat.title === "string" ? chat.title : null,
        summary: typeof chat.chat_summary === "string" ? chat.chat_summary : null,
        updatedAt: normalizeSdkTimestamp(chat.updated_at),
        category,
        mateName: category ? (MATE_NAMES[category] ?? null) : null,
      };
    }),
    total: chats.length,
    page,
    limit,
    hasMore: chats.length >= limit,
  };
}

function normalizeSdkTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
  }
  return null;
}

async function sendApiKeyChatNew(
  client: OpenMatesClient,
  apiKey: string,
  message: string,
  flags: Record<string, string | boolean>,
): Promise<Record<string, unknown>> {
  const sdk = createCliOpenMates(client, apiKey);
  let response: ChatResponse;
  try {
    response = await sdk.chats.send(message, {
      saveToAccount: false,
      model: typeof flags.model === "string" ? flags.model : undefined,
      recoveryTimeoutMs: parseResponseTimeoutMs(flags),
    });
  } catch (err) {
    if (!isSdkChatUnavailableForApiKey(err)) throw err;
    const aiAskResult = await client.runSkill({
      app: "ai",
      skill: "ask",
      inputData: {
        messages: [{ role: "user", content: message }],
        stream: false,
        apps_enabled: true,
        is_incognito: true,
        model: typeof flags.model === "string" ? flags.model : undefined,
      },
      apiKey,
    });
    response = {
      content: extractAiAskContent(aiAskResult),
      modelName: typeof flags.model === "string" ? flags.model : undefined,
      raw: aiAskResult,
    };
  }
  const result = normalizeApiKeyChatResponse(response);
  if (flags.json !== true) {
    const category = typeof result.category === "string" ? result.category : null;
    const modelName = typeof result.modelName === "string" ? result.modelName : null;
    const mateBlock = ansiMateBlock(category, category ? (MATE_NAMES[category] ?? null) : null);
    const modelSuffix = modelName ? `  \x1b[2m${modelName}\x1b[0m` : "";
    process.stdout.write(`${SEP}\n`);
    process.stdout.write(`${mateBlock}${modelSuffix}\n`);
    process.stdout.write(`${SEP}\n`);
    process.stdout.write(`${String(result.assistant ?? "")}\n`);
    const chatId = typeof result.chatId === "string" ? result.chatId : null;
    if (chatId) {
      const shortId = chatId.slice(0, 8);
      process.stdout.write(`${SEP}\n`);
      process.stdout.write(
        `\x1b[2mContinue: openmates chats send --chat ${shortId} "your message"\x1b[0m\n` +
          `\x1b[2mHistory:  openmates chats show ${shortId}\x1b[0m\n`,
      );
    }
  }
  return result;
}

function isSdkChatUnavailableForApiKey(err: unknown): boolean {
	if (!(err instanceof OpenMatesApiError)) return false;
	if (err.status === 401) return true;
	if (err.status !== 403) return false;
	const data = err.data;
	const detail = data && typeof data === "object"
		? (data as Record<string, unknown>).detail
		: null;
	if (!detail || typeof detail !== "object") return false;
	const errorCode = (detail as Record<string, unknown>).error;
	return errorCode === "missing_scope";
}

function createCliOpenMates(client: OpenMatesClient, apiKey: string): OpenMates {
  return new OpenMates({
    apiKey,
    apiUrl: client.apiUrl,
    sdkName: "cli",
    deviceId: getCliApiKeyDeviceIdentity(),
  });
}

function getCliApiKeyDeviceIdentity(): string {
	return "cli:" + platform() + ":" + arch();
}

function extractAiAskContent(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  if (typeof record.content === "string") return record.content;
  if (typeof record.response === "string") return record.response;
  if (typeof record.answer === "string") return record.answer;
  const choices = record.choices;
  if (Array.isArray(choices)) {
    const first = choices[0] as Record<string, unknown> | undefined;
    const message = first?.message as Record<string, unknown> | undefined;
    if (typeof message?.content === "string") return message.content;
    if (typeof first?.text === "string") return first.text;
  }
  const data = record.data;
  if (data && typeof data === "object") return extractAiAskContent(data);
  return JSON.stringify(value);
}

function extractApiKeyChatModelName(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 3) return null;
  const record = value as Record<string, unknown>;
  for (const key of ["model_name", "modelName", "model"]) {
    const field = record[key];
    if (typeof field === "string" && field) return field;
  }
  return extractApiKeyChatModelName(record.data, depth + 1)
    ?? extractApiKeyChatModelName(record.raw, depth + 1)
    ?? null;
}

function normalizeApiKeyChatResponse(response: ChatResponse): Record<string, unknown> {
	const chatId = typeof response.chat_id === "string" ? response.chat_id : null;
	const category = typeof response.category === "string" ? response.category : null;
  const modelName = typeof response.model_name === "string"
    ? response.model_name
    : typeof response.modelName === "string"
      ? response.modelName
      : extractApiKeyChatModelName(response.raw);
  return {
    status: "completed",
    chatId,
    chat_id: chatId,
    messageId: null,
    message_id: null,
    assistant: typeof response.content === "string" ? response.content : "",
    category,
    modelName,
    model_name: modelName,
    mateName: category ? (MATE_NAMES[category] ?? null) : null,
    followUpSuggestions: [],
    follow_up_suggestions: [],
    taskEvents: [],
    task_events: [],
    pendingTaskUpdateJobs: [],
    pending_task_update_jobs: [],
    subChatEvents: [],
    sub_chat_events: [],
    appSettingsMemoryRequests: [],
    app_settings_memory_requests: [],
    acceptedTaskProposals: [],
    accepted_task_proposals: [],
    raw: response,
	};
}

function normalizeApiKeyLoadedChat(payload: Record<string, unknown>): {
	chat: ChatListItem;
	messages: DecryptedMessage[];
	followUpSuggestions: string[];
} {
	const rawChat = payload.chat && typeof payload.chat === "object"
		? payload.chat as Record<string, unknown>
		: {};
	const chatId = String(rawChat.id ?? rawChat.chat_id ?? "");
	if (!chatId) throw new Error("API key chat load did not include a chat id.");

	const category = typeof rawChat.category === "string" ? rawChat.category : null;
	const chat: ChatListItem = {
		id: chatId,
		shortId: chatId.slice(0, 8),
		slug: typeof rawChat.slug === "string" && rawChat.slug ? rawChat.slug : null,
		title: typeof rawChat.title === "string" ? rawChat.title : null,
		summary: typeof rawChat.chat_summary === "string"
			? rawChat.chat_summary
			: typeof rawChat.summary === "string"
				? rawChat.summary
				: null,
		updatedAt: normalizeSdkTimestamp(rawChat.updated_at),
		category,
		mateName: category ? MATE_NAMES[category] ?? null : null,
	};

	const rawEmbeds = Array.isArray(payload.embeds)
		? payload.embeds.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
		: [];
	const rawMessages = Array.isArray(payload.messages)
		? payload.messages.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
		: [];
	const messages = rawMessages.map((message) => {
		const messageId = String(message.client_message_id ?? message.message_id ?? message.id ?? "");
		const directEmbedIds = Array.isArray(message.embedIds)
			? message.embedIds
			: Array.isArray(message.embed_ids)
				? message.embed_ids
				: [];
		const hashedMessageId = messageId ? createHash("sha256").update(messageId).digest("hex") : null;
		const matchedEmbedIds = hashedMessageId
			? rawEmbeds
				.filter((embed) => embed.hashed_message_id === hashedMessageId && !embed.parent_embed_id)
				.map((embed) => String(embed.embed_id ?? embed.id ?? ""))
				.filter(Boolean)
			: [];
		return {
			id: messageId,
			chatId: String(message.chat_id ?? chatId),
			role: String(message.role ?? "unknown"),
			content: typeof message.content === "string" ? message.content : "",
			senderName: typeof message.senderName === "string"
				? message.senderName
				: typeof message.sender_name === "string"
					? message.sender_name
					: null,
			category: typeof message.category === "string" ? message.category : null,
			modelName: typeof message.modelName === "string"
				? message.modelName
				: typeof message.model_name === "string"
					? message.model_name
					: null,
			createdAt: normalizeSdkTimestamp(message.created_at) ?? 0,
			embedIds: [...new Set([...directEmbedIds.map(String), ...matchedEmbedIds])],
		};
	});
	messages.sort((a, b) => a.createdAt - b.createdAt);

	const followUpSuggestions = Array.isArray(payload.follow_up_suggestions)
		? payload.follow_up_suggestions.map(String)
		: [];
	return { chat, messages, followUpSuggestions };
}

function resolveExampleChatForOpen(target: string): ExampleChatConversation | null {
  const numericTarget = parseInt(target, 10);
  if (!Number.isNaN(numericTarget) && String(numericTarget) === target.trim()) {
    if (numericTarget < 1) return null;
    const page = listExampleChats(numericTarget, 1);
    const chat = page.chats[numericTarget - 1];
    return chat ? getExampleChatConversation(chat.id) : null;
  }
  return getExampleChatConversation(target);
}

function fileReferenceKey(file: ChatFileReference): string {
  return `${file.embedId}:${file.title}`.toLowerCase();
}

function chatFileReferenceFromEmbed(embed: DecryptedEmbed): ChatFileReference[] {
  return getEmbedFileReferences({
    embedId: embed.embedId,
    type: embed.type,
    content: embed.content,
    appId: embed.appId,
    skillId: embed.skillId,
    createdAt: embed.createdAt,
  });
}

/** One row per encrypted file of an embed (embroidery machine files, generated media). */
function chatFileReferenceFromEntry(embed: DecryptedEmbed, entry: EmbedFileEntry): ChatFileReference {
  const size = entry.sizeBytes ? `${Math.max(1, Math.round(entry.sizeBytes / 1024))} KB` : "";
  return {
    embedId: embed.embedId,
    contentRef: `embed:${embed.embedId}#${entry.variant}`,
    title: entry.filename,
    subtitle: entry.variant,
    type: entry.format ?? embed.type ?? "file",
    nodeType: "file",
    iconName: "file",
    createdAt: embed.createdAt ?? 0,
    updatedAt: embed.createdAt ?? 0,
    metadata: [entry.format?.toUpperCase(), size].filter(Boolean).join(" | "),
    appId: embed.appId,
    skillId: embed.skillId,
    url: null,
    mimeType: entry.mimeType,
  };
}

interface ChatFileListing {
  files: ChatFileReference[];
  downloads: Array<{ embed: DecryptedEmbed; entry: EmbedFileEntry }>;
  errors: Array<{ embed_id: string; message: string }>;
}

async function loadChatFileReferencesForCli(
  client: OpenMatesClient,
  chatId: string,
  messages: DecryptedMessage[],
  teamContext: TeamContextOptions,
): Promise<ChatFileListing> {
  const { embeds, errors } = await collectChatEmbeds({
    getEmbed: (id, options) => client.getEmbed(id, { ...teamContext, ...options }),
    findChatEmbedByRef: (ref, chat) => client.findChatEmbedByRef(ref, chat, teamContext),
  }, chatId, messages);
  const seenFiles = new Set<string>();
  const files: ChatFileReference[] = [];
  const downloads: ChatFileListing["downloads"] = [];
  for (const embed of embeds) {
    const entries = listEmbedFiles(embed);
    const rows = entries.length > 0
      ? entries.map((entry) => chatFileReferenceFromEntry(embed, entry))
      : chatFileReferenceFromEmbed(embed);
    for (const entry of entries) downloads.push({ embed, entry });
    for (const file of rows) {
      const key = fileReferenceKey(file);
      if (seenFiles.has(key)) continue;
      files.push(file);
      seenFiles.add(key);
    }
  }
  return { files, downloads, errors };
}

/** Download, decrypt and save embed files into one folder; returns written paths. */
async function saveChatEmbedFiles(
  client: OpenMatesClient,
  downloads: ChatFileListing["downloads"],
  outputDir: string,
): Promise<{ saved: string[]; errors: Array<{ embed_id: string; message: string }> }> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  await mkdir(outputDir, { recursive: true });
  const { readdir } = await import("node:fs/promises");
  const uniqueName = createUniqueNamer(await readdir(outputDir));
  const saved: string[] = [];
  const errors: Array<{ embed_id: string; message: string }> = [];
  for (const { embed, entry } of downloads) {
    try {
      const file = await fetchEmbedFile(client, embed, entry);
      const target = join(outputDir, uniqueName(file.filename));
      await writeFile(target, file.bytes, { flag: "wx", mode: 0o600 });
      saved.push(target);
    } catch (error) {
      errors.push({ embed_id: embed.embedId, message: `${entry.filename}: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return { saved, errors };
}

function chatFileToJson(file: ChatFileReference): Record<string, unknown> {
  return {
    embed_id: file.embedId,
    content_ref: file.contentRef,
    title: file.title,
    type: file.type,
    node_type: file.nodeType,
    metadata: file.metadata,
    app_id: file.appId,
    skill_id: file.skillId,
    url: file.url,
    mime_type: file.mimeType,
  };
}

function printChatFiles(
  chat: Pick<ChatListItem, "id" | "shortId" | "title">,
  files: ChatFileReference[],
  flags: Record<string, string | boolean>,
  options: { example?: boolean; errors?: Array<{ embed_id: string; message: string }> } = {},
): void {
  if (flags.json === true) {
    printJson({
      chat_id: chat.id,
      title: chat.title,
      source: options.example ? "example" : "chat",
      count: files.length,
      files: files.map(chatFileToJson),
      errors: options.errors ?? [],
    });
    return;
  }

  const title = chat.title ?? chat.shortId ?? chat.id;
  header(`Files for ${title}`);
  if (options.example) {
    process.stdout.write("\x1b[2mPublic example chat files are resolved from bundled static embed metadata.\x1b[0m\n");
  }
  if (files.length === 0) {
    process.stdout.write("\x1b[2mNo files found for this chat.\x1b[0m\n");
  } else {
    for (const file of files) {
      const appSkill = [file.appId, file.skillId].filter(Boolean).join("/");
      const suffix = appSkill ? `  \x1b[2m${appSkill}\x1b[0m` : "";
      process.stdout.write(`  \x1b[1m${file.title}\x1b[0m  \x1b[2m${file.metadata}\x1b[0m${suffix}\n`);
      process.stdout.write(`    \x1b[2m${file.contentRef}${file.url ? `  ${file.url}` : ""}\x1b[0m\n`);
    }
  }
  for (const error of options.errors ?? []) {
    process.stderr.write(`Warning: could not inspect embed ${error.embed_id}: ${error.message}\n`);
  }
}

async function openUrl(url: string): Promise<void> {
  // Open in default browser using platform-appropriate command.
  const { exec } = await import("node:child_process");
  const platform = process.platform;
  const openCmd =
    platform === "darwin"
      ? `open "${url}"`
      : platform === "win32"
        ? `start "" "${url}"`
        : `xdg-open "${url}"`;
  exec(openCmd, (err) => {
    if (err) {
      // Fallback: print the URL so the user can open it manually.
      console.log(url);
    }
  });
}

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

/** Wait for this accepted run and its selected chat deliveries, never dispatch again. */
export async function waitForWorkflowRun(
  client: Pick<OpenMatesClient, "getWorkflowRun" | "ensureSynced">,
  workflowId: string,
  initialRun: WorkflowRunDetail,
  options: { timeoutMs?: number; pollIntervalMs?: number; syncIntervalMs?: number } = {},
): Promise<WorkflowRunDetail> {
  const deadline = Date.now() + (options.timeoutMs ?? 180_000);
  const runId = initialRun.id;
  let run = initialRun;
  let lastSyncError = "";
  const timeoutError = () => new Error(
    `Workflow run ${runId} is still ${run.status === "completed" ? "waiting for chat delivery acknowledgement" : run.status}. ` +
    `Inspect it with workflows run-show; retry with the same --idempotency-key to avoid rerunning skills.` +
    (lastSyncError ? ` Last delivery sync error: ${lastSyncError}` : ""),
  );
  async function withinBudget<T>(operation: () => Promise<T>): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timeoutError();
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeoutError()), remaining); }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }
  const pause = () => withinBudget(() => new Promise<void>(resolve => setTimeout(resolve, Math.min(options.pollIntervalMs ?? 2000, deadline - Date.now()))));
  const refresh = async () => { run = await withinBudget(() => client.getWorkflowRun(workflowId, runId)); };
  while (["queued", "planned", "running", "waiting", "cancellation_requested"].includes(run.status)) {
    await pause();
    await refresh();
  }
  // Acceptance can return an already-completed idempotent run without its live
  // routing projection. Read it once before deciding whether delivery is needed.
  await refresh();
  let nextSyncAt = 0;
  while (true) {
    if (run.status !== "completed") {
      throw new Error(`Workflow run ${runId} ${run.status}: ${run.error_summary ?? "inspect workflows run-show for details"}`);
    }
    const projection = run.output_summary?.deliveries;
    const deliveries = isRecord(projection) ? Object.values(projection).filter(isRecord) : [];
    const failed = deliveries.find(delivery => ["cancelled", "expired"].includes(String(delivery.status)));
    if (failed) throw new Error(`Workflow run ${runId} completed, but chat delivery ${String(failed.delivery_id)} is ${String(failed.status)}.`);
    if (deliveries.every(delivery => delivery.status === "acknowledged")) return run;
    if (Date.now() >= deadline) throw timeoutError();
    if (Date.now() >= nextSyncAt) {
      // Personal workflow delivery uses this profile's owner session. The sync
      // handler respects another device's claim lease before attempting a claim.
      try {
        await withinBudget(() => client.ensureSynced(true, [], { personal: true }));
        lastSyncError = "";
      } catch (error) {
        lastSyncError = error instanceof Error ? error.message : String(error);
        if (Date.now() >= deadline) throw timeoutError();
      }
      nextSyncAt = Date.now() + (options.syncIntervalMs ?? 10_000);
      await refresh();
      continue;
    }
    await pause();
    await refresh();
  }
}

async function persistCliWorkflowFile(
  client: OpenMatesClient, project: DecryptedProject, workflow: WorkflowDetail,
  binding: WorkflowRemoteFileBinding, source: ProjectSourceRecord | null | undefined,
  flags: Record<string, string | boolean>,
): Promise<Awaited<ReturnType<typeof persistWorkflowRemoteFile>>> {
  const context = teamContextFromFlags(flags);
  const chatId = typeof flags['source-chat'] === 'string' ? flags['source-chat'] : workflow.source_chat_id;
  const focus = chatId ? await client.getActiveProjectFocus(chatId) : null;
  if (!source || source.source_id !== binding.source_id || !chatId || focus?.project_id !== project.projectId) {
    return { status: 'pending', binding, error: !source ? 'source_selection_required' : 'project_focus_required' };
  }
  return persistWorkflowRemoteFile({ workflow: { ...workflow, graph: { ...workflow.graph, edges: workflow.graph.edges ?? [] } },
    binding, expectedVersionId: workflow.current_version_id, operationId: randomUUID(), serialize: stringifyYaml,
    currentVersion: async () => (await client.getWorkflow(workflow.id, context)).current_version_id,
    execute: async mutation => {
      const settings = await client.getProjectSettings(project.projectId, context);
      if (!settings.write_mode) return { status: 'failed', error: 'write_policy_required' };
      if (settings.write_mode === 'always_ask') {
        const accepted = flags.yes === true || (process.stdin.isTTY && flags.json !== true
          && await promptConfirmation(`Write Workflow YAML to ${mutation.path}?`));
        if (!accepted) return { status: 'pending', error: 'write_approval_required' };
        await client.approveProjectWrite(project.projectId, { chat_id: chatId, operation_id: mutation.operation_id,
          proposal_digest: await projectFileMutationDigest(project.projectKey, project.projectId, chatId, mutation) }, context);
      }
      return await requestProjectRemoteOperation({ client, projectId: project.projectId, projectKey: project.projectKey,
        source, operation: mutation.operation, arguments: { chat_id: chatId, mutation }, context }) as Record<string, unknown>;
    },
  });
}

async function syncCliBoundWorkflowFiles(client: OpenMatesClient, workflow: WorkflowDetail, flags: Record<string, string | boolean>) {
  const results: Array<{ project_id: string; status: string; error?: string }> = [];
  const context = teamContextFromFlags(flags);
  for (const project of await loadProjects(client, client.getMasterKeyBytes(), flags, context)) {
    const contents = await client.listProjectItems(project.projectId, context);
    for (const item of contents.items.filter(item => item.item_type === 'workflow')) {
      if (await decryptOptionalProjectField(item.target_id_encrypted, project.projectKey) !== workflow.id) continue;
      const text = await decryptOptionalProjectField(item.encrypted_metadata, project.projectKey);
      const metadata = text ? JSON.parse(text) as Record<string, unknown> : {};
      const binding = metadata.remote_workflow_file as WorkflowRemoteFileBinding | undefined;
      if (!binding) continue;
      const source = (await client.listProjectSources(project.projectId, context)).find(item => item.source_id === binding.source_id);
      const saved = await persistCliWorkflowFile(client, project, workflow, binding, source, flags);
      await client.updateProjectItemMetadata(project.projectId, item.project_item_id,
        await encryptWithAesGcmCombined(JSON.stringify({ ...metadata, remote_workflow_file: saved.binding,
          remote_file_status: saved.status, remote_file_error: saved.error }), project.projectKey), context);
      results.push({ project_id: project.projectId, status: saved.status, error: saved.error });
    }
  }
  return results;
}

async function handleWorkflows(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
  redactor?: OutputRedactor,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printWorkflowsHelp();
    return;
  }

  if (rest[0] === "add-to-project") {
    const projectId = requiredStringFlag(rest[1], "<project-id>");
    const workflowId = await requiredResolvedWorkflowId(client, subcommand, flags, "add-to-project");
    const masterKey = client.getMasterKeyBytes();
    const project = await requiredResolvedProject(client, masterKey, projectId, flags);
    const storageChoice = await resolveAddToProjectStorageChoice(client, project, flags, "workflow");
    const workflow = await client.getWorkflow(workflowId, teamContextFromFlags(flags));
    const context = teamContextFromFlags(flags);
    const contents = await client.listProjectItems(project.projectId, context);
    let existing: typeof contents.items[number] | undefined;
    for (const item of contents.items.filter(item => item.item_type === 'workflow')) {
      if (await decryptOptionalProjectField(item.target_id_encrypted, project.projectKey) === workflow.id) { existing = item; break; }
    }
    const metadataText = existing?.encrypted_metadata ? await decryptOptionalProjectField(existing.encrypted_metadata, project.projectKey) : '';
    const metadata = metadataText ? JSON.parse(metadataText) as Record<string, unknown> : {};
    let fileResult: Awaited<ReturnType<typeof persistWorkflowRemoteFile>> | null = null;
    if (storageChoice.targetMode !== 'save_only_in_openmates' || (storageChoice.source && flags['openmates-only'] !== true)) {
      const source = typeof flags.source === 'string'
        ? (await client.listProjectSources(project.projectId, context)).find(item => item.source_id === flags.source)
        : storageChoice.source;
      const binding = metadata.remote_workflow_file as WorkflowRemoteFileBinding | undefined
        ?? { project_id: project.projectId, source_id: source?.source_id ?? '', folder_path: typeof flags['remote-folder'] === 'string' ? flags['remote-folder'] : '' };
      fileResult = await persistCliWorkflowFile(client, project, workflow, binding, source, flags);
      metadata.remote_workflow_file = fileResult.binding;
      metadata.remote_file_status = fileResult.status;
      metadata.remote_file_error = fileResult.error;
    }
    const item = existing ?? await createEncryptedProjectItem(client, project, {
      itemType: "workflow",
      targetId: workflow.id,
      displayName: workflow.title,
      folderId: typeof flags.folder === "string" ? flags.folder : null,
      metadata: { ...metadata, storage: storageChoice.targetMode, source: "cli_add_to_project" },
    });
    if (existing) await client.updateProjectItemMetadata(project.projectId, existing.project_item_id,
      await encryptWithAesGcmCombined(JSON.stringify(metadata), project.projectKey), context);
    if (flags.json === true) printJson({ objectType: 'workflow', objectId: workflow.id, projectId: project.projectId, item,
      remote_file: fileResult ? { status: fileResult.status, path: fileResult.binding.file_path ?? null, error: fileResult.error ?? null } : null });
    else {
      console.log(`Workflow linked to Project: ${project.projectId}`);
      console.log(fileResult ? fileResult.status === 'saved' ? `Remote YAML saved: ${fileResult.binding.file_path}`
        : `Remote YAML ${fileResult.status}: ${fileResult.error ?? 'Retry the file save.'}` : 'Storage: encrypted OpenMates Project link only');
    }
    return;
  }

  if (rest[0] === "remove-from-project") {
    const projectId = requiredStringFlag(rest[1], "<project-id>");
    const workflowId = await requiredResolvedWorkflowId(client, subcommand, flags, "remove-from-project");
    const masterKey = client.getMasterKeyBytes();
    const project = await requiredResolvedProject(client, masterKey, projectId, flags);
    const workflow = await client.getWorkflow(workflowId, teamContextFromFlags(flags));
    const removed = await client.deleteProjectItemByTarget(project.projectId, "workflow", workflow.id);
    printRemoveFromProjectResult({ objectType: "workflow", objectId: workflow.id, projectId: project.projectId, deleted: removed.deleted, deletedCount: removed.deleted_count }, flags);
    return;
  }

  if (subcommand === "capabilities") {
    const capabilities = await client.listWorkflowCapabilities();
    if (flags.json === true) {
      printJson(capabilities);
    } else {
      printWorkflowCapabilities(capabilities);
    }
    return;
  }

  if (subcommand === "list") {
    const workflows = await client.listWorkflows(teamContextFromFlags(flags));
    if (flags.json === true) {
      printJson(workflows);
    } else {
      printWorkflowList(workflows);
    }
    return;
  }

  if (subcommand === "export") {
    const target = rest[0];
    if (!target) throw new Error("Missing workflow ID. Example: openmates workflows export <id> --output morning.workflow.yml");
    const workflowId = await requiredResolvedWorkflowId(client, target, flags, "export");
    const workflow = await client.getWorkflow(workflowId, teamContextFromFlags(flags));
    if (workflow.lifecycle === "temporary") throw new Error("Save the workflow before exporting it.");
    const output = typeof flags.output === "string" ? flags.output : workflowFileName(workflow.title);
    assertWorkflowFilePath(output);
    const document = buildWorkflowFile({
      title: workflow.title,
      description: workflow.description,
      run_content_retention: workflow.run_content_retention,
      graph: { ...workflow.graph, edges: workflow.graph.edges ?? [] },
      binding_requirements: workflow.binding_requirements,
    });
    const source = stringifyYaml(document, { lineWidth: 0 });
    if (Buffer.byteLength(source, "utf8") > WORKFLOW_FILE_MAX_BYTES) throw new Error("Workflow export exceeds the file size limit.");
    writeFileSync(output, source, { encoding: "utf8", flag: "wx" });
    if (flags.json === true) printJson({ workflow_id: workflow.id, file: output, binding_requirements: document.binding_requirements });
    else console.log(`Workflow exported: ${output}`);
    return;
  }

  if (subcommand === "import") {
    if (flags.team !== undefined || flags["team-id"] !== undefined || (client.getActiveTeamId() && flags.personal !== true)) {
      throw new CliContractError("unsupported_ownership_context", "Workflow file import creates a Personal Workflow. Use --personal or switch to Personal context before importing.");
    }
    const file = requiredStringFlag(flags.file, "--file <path.workflow.yml>");
    assertWorkflowFilePath(file);
    if (statSync(file).size > WORKFLOW_FILE_MAX_BYTES) throw new Error("Workflow file exceeds the size limit.");
    const source = readFileSync(file, "utf8");
    if (Buffer.byteLength(source, "utf8") > WORKFLOW_FILE_MAX_BYTES) throw new Error("Workflow file exceeds the size limit.");
    const yaml = parseYamlDocument(source, { uniqueKeys: true, strict: true });
    if (yaml.errors.length > 0) throw new Error(`Invalid workflow YAML: ${yaml.errors[0].message}`);
    const document = validateWorkflowFile(yaml.toJS({ maxAliasCount: 20 }));
    if (flags.folder && !flags.project) throw new Error("--folder requires --project.");
    const project = typeof flags.project === "string"
      ? await requiredResolvedProject(client, client.getMasterKeyBytes(), flags.project, flags)
      : null;
    const folderId = typeof flags.folder === "string" ? flags.folder : null;
    if (project && folderId) {
      const { folders } = await client.listProjectItems(project.projectId);
      if (!folders.some((folder) => folder.id === folderId || folder.folder_id === folderId)) {
        throw new Error(`Project folder '${folderId}' not found.`);
      }
    }
    const workflow = await client.importWorkflowFile(document);
    if (project) {
      try {
        await createEncryptedProjectItem(client, project, {
          itemType: "workflow",
          targetId: workflow.id,
          displayName: workflow.title,
          folderId,
          metadata: { storage: "save_only_in_openmates", source: "cli_file_import" },
        });
      } catch (error) {
        throw new Error(`Workflow imported as ${workflow.id}, but linking it to Project ${project.projectId} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (flags.json === true) printJson({ workflow, project_id: project?.projectId ?? null });
    else {
      console.log(`Workflow imported: ${workflow.title} (${workflow.id})`);
      console.log("Disabled until you review bindings and enable it.");
      for (const requirement of workflow.binding_requirements ?? []) {
        console.log(`Review ${requirement.type} for ${requirement.node_id}.`);
      }
      if (project) console.log(`Added to Project: ${project.projectId}`);
    }
    return;
  }

  if (subcommand === "validate") {
    const file = typeof flags.file === "string" ? flags.file : "";
    if (!file) throw new Error("Missing --file. Example: openmates workflows validate --file workflow.yml");
    const validation = await client.validateWorkflowYaml(readFileSync(file, "utf8"));
    if (flags.json === true) {
      printJson(validation);
    } else {
      kv("Draft valid", validation.draft_valid ? "yes" : "no");
      kv("Ready to enable", validation.enable_ready ? "yes" : "no");
      for (const diagnostic of validation.diagnostics) {
        console.log(`  - ${String(diagnostic.path ?? "$")}: ${String(diagnostic.message ?? diagnostic.code ?? "invalid")}`);
      }
    }
    if (!validation.draft_valid) process.exitCode = 1;
    return;
  }

  if (subcommand === "create") {
    const yamlFile = typeof flags.file === "string" ? flags.file : "";
    if (yamlFile) {
      const result = await client.createWorkflowYaml(readFileSync(yamlFile, "utf8"));
      if (flags.json === true) {
        printJson(result);
      } else {
        printWorkflowDetail(result.workflow);
        kv("Ready to enable", result.validation.enable_ready ? "yes" : "no");
        printWorkflowAuthoringWarnings(result.warnings);
        for (const diagnostic of result.validation.diagnostics) {
          console.log(`  - ${String(diagnostic.path ?? "$")}: ${String(diagnostic.message ?? diagnostic.code ?? "input required")}`);
        }
      }
      return;
    }
    const title = typeof flags.title === "string" ? flags.title.trim() : "";
    const graphJson = typeof flags.graph === "string" ? flags.graph : "";
    if (!title) throw new Error("Missing --title for workflow create.");
    if (!graphJson) throw new Error("Missing --graph JSON for workflow create.");
    const workflow = await client.createWorkflow({
      title,
      slug: typeof flags.slug === "string" ? flags.slug : undefined,
      graph: parseJsonFlag<WorkflowGraph>(graphJson, "--graph"),
      enabled: flags.enabled === true,
      runContentRetention: parseWorkflowRunContentRetention(flags["run-content-retention"]),
    });
    if (flags.json === true) {
      printJson(workflow);
    } else {
      printWorkflowDetail(workflow);
    }
    return;
  }

  if (subcommand === "update") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "update") : undefined;
    const yamlFile = typeof flags.file === "string" ? flags.file : "";
    if (!workflowId || !yamlFile) throw new Error("Missing workflow ID or --file. Example: openmates workflows update <id> --file workflow.yml");
    const result = await client.updateWorkflowYaml(workflowId, readFileSync(yamlFile, "utf8"));
    if (typeof flags.slug === "string") {
      result.workflow = await client.updateWorkflow(result.workflow.id, { slug: flags.slug });
    }
    const remoteFileSaves = await syncCliBoundWorkflowFiles(client, result.workflow, flags);
    if (flags.json === true) {
      printJson({ ...result, remote_file_saves: remoteFileSaves });
    } else {
      printWorkflowDetail(result.workflow);
      kv("Ready to enable", result.validation.enable_ready ? "yes" : "no");
      printWorkflowAuthoringWarnings(result.warnings);
      for (const save of remoteFileSaves) console.log(`Remote YAML ${save.status}: ${save.project_id}${save.error ? ` (${save.error})` : ''}`);
      for (const diagnostic of result.validation.diagnostics) {
        console.log(`  - ${String(diagnostic.path ?? "$")}: ${String(diagnostic.message ?? diagnostic.code ?? "input required")}`);
      }
    }
    return;
  }

  if (subcommand === "history") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "history") : undefined;
    if (!workflowId) throw new Error("Missing workflow ID. Usage: openmates workflows history <workflow-id>");
    printObjectHistory(await client.listObjectHistory("workflow", workflowId, typeof flags.limit === "string" ? Number(flags.limit) : 50), flags);
    return;
  }

  if (subcommand === "restore") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "restore") : undefined;
    if (!workflowId) throw new Error("Missing workflow ID. Usage: openmates workflows restore <workflow-id> --entry <history-entry-id>");
    const entryId = historyEntryIdFromFlagsOrRest(flags, rest, "openmates workflows restore <workflow-id> --entry <history-entry-id>");
    const result = await client.restoreObjectHistory("workflow", workflowId, entryId, parseHistoryRestoreState(flags.state));
    if (flags.json === true) printJson(result);
    else {
      console.log(`Workflow restored: ${workflowId}`);
      printHistoryCommands(result.history as WorkspaceHistoryResult | null | undefined);
    }
    return;
  }

  if (subcommand === "ask") {
    const instruction = requiredAskInstruction(flags, rest, "openmates workflows ask \"alert me if it rains\"");
    const exactAsk = await buildExactWorkflowAsk(client, instruction, flags);
    if (exactAsk) {
      const result = await client.askWorkflow({ instruction, ...exactAsk });
      if (await handleWorkspaceAskFallbackChat(client, "workflow", instruction, result, flags, redactor)) return;
      printAskApplyResult("workflow", result, flags);
      return;
    }
    const retention = parseWorkflowRunContentRetention(flags["run-content-retention"]);
    const explicitCreate = typeof flags.graph === "string" || typeof flags.description === "string" || flags.enabled === true || Boolean(retention)
      ? {
          title: instruction.slice(0, 200),
          description: typeof flags.description === "string" ? flags.description : null,
          graph: workflowAskGraphFromFlags(flags),
          enabled: flags.enabled === true,
          ...(retention ? { run_content_retention: retention } : {}),
          source: "cli_ask",
          created_by_assistant: true,
        }
      : undefined;
    const result = await client.askWorkflow({ instruction, ...(explicitCreate ? { create: explicitCreate } : {}) });
    if (await handleWorkspaceAskFallbackChat(client, "workflow", instruction, result, flags, redactor)) return;
    printAskApplyResult("workflow", result, flags);
    return;
  }

  if (subcommand === "input") {
    const text = typeof flags.text === "string" ? flags.text : rest.join(" ").trim();
    if (!text) throw new Error("Missing workflow input text. Example: openmates workflows ask \"alert me if it rains\"");
    const session = await client.startWorkflowInput({
      text,
      selectedWorkflowId: typeof flags["workflow-id"] === "string" ? flags["workflow-id"] : undefined,
      selectedProjectId: typeof flags["project-id"] === "string" ? flags["project-id"] : undefined,
      timezone: typeof flags.timezone === "string" ? flags.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone,
      optimisticSave: flags.optimistic === true,
      idempotencyKey: typeof flags["idempotency-key"] === "string" ? flags["idempotency-key"] : undefined,
    });
    if (flags.json === true) {
      printJson(session);
    } else {
      printWorkflowInputSession(session);
    }
    return;
  }

  if (subcommand === "input-show") {
    const sessionId = rest[0];
    if (!sessionId) throw new Error("Missing session ID. Example: openmates workflows input-show <session-id>");
    const session = await client.getWorkflowInputSession(sessionId);
    if (flags.json === true) {
      printJson(session);
    } else {
      printWorkflowInputSession(session);
      if (session.events.length > 0) {
        console.log("\nEvents:");
        for (const event of session.events) {
          kv(String(event.event_id), `${event.type} · ${event.status}`, 6);
        }
      }
    }
    return;
  }

  if (subcommand === "input-events") {
    const sessionId = rest[0];
    if (!sessionId) throw new Error("Missing session ID. Example: openmates workflows input-events <session-id>");
    const afterEventId = typeof flags.after === "string" ? Number.parseInt(flags.after, 10) : 0;
    const events = await client.listWorkflowInputEvents(sessionId, Number.isFinite(afterEventId) ? afterEventId : 0);
    if (flags.json === true) {
      printJson(events);
    } else {
      for (const event of events) {
        kv(String(event.event_id), `${event.type} · ${event.status}`, 6);
      }
    }
    return;
  }

  if (subcommand === "input-follow-up") {
    const sessionId = rest[0];
    const text = typeof flags.text === "string" ? flags.text : rest.slice(1).join(" ").trim();
    if (!sessionId || !text) throw new Error("Missing session ID or text. Example: openmates workflows input-follow-up <session-id> \"make it weekdays only\"");
    const session = await client.followUpWorkflowInput(sessionId, text);
    if (flags.json === true) {
      printJson(session);
    } else {
      printWorkflowInputSession(session);
    }
    return;
  }

  if (subcommand === "input-stop" || subcommand === "input-undo") {
    const sessionId = rest[0];
    if (!sessionId) throw new Error(`Missing session ID. Example: openmates workflows ${subcommand} <session-id>`);
    const session = subcommand === "input-stop"
      ? await client.stopWorkflowInput(sessionId)
      : await client.undoWorkflowInput(sessionId);
    if (flags.json === true) {
      printJson(session);
    } else {
      printWorkflowInputSession(session);
    }
    return;
  }

  if (subcommand === "show") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "show") : undefined;
    if (!workflowId) throw new Error("Missing workflow ID. Example: openmates workflows show <id>");
    const workflow = await client.getWorkflow(workflowId, teamContextFromFlags(flags));
    if (flags.json === true) {
      printJson(workflow);
    } else {
      printWorkflowDetail(workflow);
    }
    return;
  }

  if (subcommand === "enable" || subcommand === "disable") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, subcommand) : undefined;
    if (!workflowId) throw new Error(`Missing workflow ID. Example: openmates workflows ${subcommand} <id>`);
    const workflow = subcommand === "enable"
      ? await client.enableWorkflow(workflowId)
      : await client.disableWorkflow(workflowId);
    if (flags.json === true) {
      printJson(workflow);
    } else {
      printWorkflowDetail(workflow);
    }
    return;
  }

  if (subcommand === "delete") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "delete") : undefined;
    if (!workflowId) throw new Error("Missing workflow ID. Example: openmates workflows delete <id> --yes");
    if (flags.yes !== true) throw new Error("Refusing to delete workflow without --yes.");
    const result = await client.deleteWorkflow(workflowId);
    if (flags.json === true) {
      printJson(result);
    } else {
      console.log("Workflow deleted.");
    }
    return;
  }

  if (subcommand === "save-as-reusable") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "save-as-reusable") : undefined;
    if (!workflowId) throw new Error("Missing workflow ID. Example: openmates workflows save-as-reusable <id>");
    const idempotencyKey = typeof flags["idempotency-key"] === "string" ? flags["idempotency-key"] : "";
    if (!idempotencyKey) throw new Error("Missing --idempotency-key for workflow save-as-reusable.");
    const workflow = await client.saveWorkflowAsReusable(workflowId, { idempotencyKey });
    if (flags.json === true) printJson(workflow);
    else printWorkflowDetail(workflow);
    return;
  }

  const runRouting = () => ({
    ...(typeof flags["source-chat"] === "string" ? { sourceChatId: flags["source-chat"] } : {}),
    ...(typeof flags["message-destination-overrides"] === "string" ? { messageDestinationOverrides: parseJsonFlag<Record<string, string>>(flags["message-destination-overrides"], "--message-destination-overrides") } : {}),
    ...(typeof flags["return-outputs"] === "string" ? { returnOutputs: parseJsonFlag<Record<string, WorkflowReturnedOutputReference>>(flags["return-outputs"], "--return-outputs") } : {}),
  });

  if (subcommand === "run-once") {
    const titleFlag = typeof flags.title === "string" ? flags.title.trim() : "";
    const graphFlag = typeof flags.graph === "string" ? flags.graph : "";
    const fileFlag = typeof flags.file === "string" ? flags.file : "";
    if (Boolean(graphFlag) === Boolean(fileFlag)) throw new Error("Specify exactly one of --graph JSON or --file definition.workflow.yml for run-once.");
    let graph: WorkflowGraph;
    let title = titleFlag;
    if (fileFlag) {
      assertWorkflowFilePath(fileFlag);
      if (statSync(fileFlag).size > WORKFLOW_FILE_MAX_BYTES) throw new Error("Workflow file exceeds the size limit.");
      const yaml = parseYamlDocument(readFileSync(fileFlag, "utf8"), { uniqueKeys: true, strict: true });
      if (yaml.errors.length > 0) throw new Error(`Invalid workflow YAML: ${yaml.errors[0].message}`);
      const document = validateWorkflowFile(yaml.toJS({ maxAliasCount: 20 }));
      graph = document.workflow.graph as WorkflowGraph;
      title ||= document.workflow.title;
    } else graph = parseJsonFlag<WorkflowGraph>(graphFlag, "--graph");
    if (!title) throw new Error("Missing --title for workflow run-once.");
    const idempotencyKey = typeof flags["idempotency-key"] === "string" ? flags["idempotency-key"] : "";
    if (!idempotencyKey) throw new Error("Missing --idempotency-key for workflow run-once.");
    const sourceChatId = flags["source-chat"];
    if (typeof sourceChatId !== "string" || !sourceChatId) throw new Error("Missing --source-chat for workflow run-once.");
    const input = typeof flags.input === "string" ? parseJsonFlag<Record<string, unknown>>(flags.input, "--input") : {};
    const result = await client.runWorkflowOnce({ title, graph, idempotencyKey, input, ...runRouting(), sourceChatId });
    if (flags.wait === true) result.run = await waitForWorkflowRun(client, result.workflow.id, result.run);
    if (flags.json === true) printJson(result);
    else { printWorkflowDetail(result.workflow); printWorkflowRun(result.run); }
    return;
  }

  if (subcommand === "run") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "run") : undefined;
    if (!workflowId) throw new Error("Missing workflow ID. Example: openmates workflows run <id>");
    const idempotencyKey = typeof flags["idempotency-key"] === "string" ? flags["idempotency-key"] : "";
    if (!idempotencyKey) throw new Error("Missing --idempotency-key. Reuse this stable key when retrying the same workflow run.");
    const mode = flags.mode === "test" ? "test" : "manual";
    const input = typeof flags.input === "string" ? parseJsonFlag<Record<string, unknown>>(flags.input, "--input") : {};
    let run = await client.runWorkflow(workflowId, { idempotencyKey, mode, input, ...runRouting() });
    if (flags.wait === true) {
      run = await waitForWorkflowRun(client, workflowId, run);
    }
    if (flags.json === true) {
      printJson(run);
    } else {
      printWorkflowRun(run);
    }
    return;
  }

  if (subcommand === "runs") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "runs") : undefined;
    if (!workflowId) throw new Error("Missing workflow ID. Example: openmates workflows runs <id>");
    const runs = await client.listWorkflowRuns(workflowId);
    if (flags.json === true) {
      printJson(runs);
    } else {
      printWorkflowRuns(runs);
    }
    return;
  }

  if (subcommand === "run-show") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "run-show") : undefined;
    const runId = rest[1];
    if (!workflowId || !runId) throw new Error("Missing workflow/run ID. Example: openmates workflows run-show <workflow-id> <run-id>");
    const run = await client.getWorkflowRun(workflowId, runId);
    if (flags.json === true) {
      printJson(run);
    } else {
      printWorkflowRun(run);
    }
    return;
  }

  if (subcommand === "run-delete") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "run-delete") : undefined;
    const runId = rest[1];
    if (!workflowId || !runId) throw new Error("Usage: openmates workflows run-delete <workflow-id> <run-id> --yes");
    if (flags.yes !== true) throw new Error("Run deletion forgets its delivered-result history. Existing chat messages remain. Pass --yes to confirm.");
    const result = await client.deleteWorkflowRun(workflowId, runId);
    if (flags.json === true) printJson(result);
    else kv("Status", result.status);
    return;
  }

  if (subcommand === "run-cancel") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "run-cancel") : undefined;
    const runId = rest[1];
    if (!workflowId || !runId) throw new Error("Missing workflow/run ID. Example: openmates workflows run-cancel <workflow-id> <run-id>");
    const result = await client.cancelWorkflowRun(workflowId, runId);
    if (flags.json === true) {
      printJson(result);
    } else {
      kv("Status", result.status);
    }
    return;
  }

  if (subcommand === "step-test" || subcommand === "step-preview") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "step-test") : undefined;
    const stepId = rest[1];
    if (!workflowId || !stepId) throw new Error("Missing workflow/step ID. Example: openmates workflows step-test <workflow-id> <step-id> --yes");
    const input = typeof flags.input === "string" ? parseJsonFlag<Record<string, unknown>>(flags.input, "--input") : {};
    const node = typeof flags.node === "string" ? parseJsonFlag<WorkflowNode>(flags.node, "--node") : undefined;
    const upstreamOutputs = typeof flags.upstream === "string" ? parseJsonFlag<Record<string, Record<string, unknown>>>(flags.upstream, "--upstream") : undefined;
    if (subcommand === "step-preview") {
      const preview = await client.previewWorkflowStep(workflowId, stepId, { input, node, upstreamOutputs });
      if (flags.json === true) printJson(preview);
      else console.log(String(preview.text ?? preview.message ?? preview.body ?? ""));
      return;
    }
    const run = await client.testWorkflowStep(workflowId, stepId, { input, node, upstreamOutputs, confirmed: flags.yes === true });
    if (flags.json === true) {
      printJson(run);
    } else {
      printWorkflowRun(run);
    }
    return;
  }

  if (subcommand === "respond") {
    const workflowId = rest[0] ? await requiredResolvedWorkflowId(client, rest[0], flags, "respond") : undefined;
    const runId = rest[1];
    const stepId = rest[2];
    if (!workflowId || !runId || !stepId) throw new Error("Missing workflow/run/step ID. Example: openmates workflows respond <workflow-id> <run-id> <step-id> --input '{\"answer\":\"Berlin\"}'");
    const input = typeof flags.input === "string" ? parseJsonFlag<Record<string, unknown>>(flags.input, "--input") : {};
    const run = await client.respondToWorkflowRun(workflowId, runId, stepId, input);
    if (flags.json === true) {
      printJson(run);
    } else {
      printWorkflowRun(run);
    }
    return;
  }

  if (subcommand === "help-app") {
    const capabilityId = rest[0];
    if (!capabilityId) throw new Error("Missing app skill. Example: openmates workflows help-app weather.forecast");
    const capabilities = await client.listWorkflowCapabilities();
    const capability = capabilities.find((item) => item.id === capabilityId || item.id === capabilityId.replace(":", "."));
    if (!capability) throw new Error(`Workflow capability not found: ${capabilityId}`);
    if (flags.json === true) {
      printJson(capability);
    } else {
      printWorkflowCapabilityHelp(capability);
    }
    return;
  }

  throw new Error(`Unknown workflows command '${subcommand}'. Run 'openmates workflows --help'.`);
}

function printWorkflowList(workflows: WorkflowSummary[]): void {
  if (workflows.length === 0) {
    console.log("No workflows yet.");
    console.log("Create one: openmates workflows create --title \"Morning brief\" --graph '<json>'");
    return;
  }
  header(`Workflows  \x1b[2m(${workflows.length})\x1b[0m\n`);
  for (const workflow of workflows) {
    const identity = [workflow.category, workflow.icon ? `icon: ${workflow.icon}` : null].filter(Boolean).join(" · ");
    kv(workflow.slug || workflow.id.slice(0, 8), `${workflow.title}${identity ? ` · ${identity}` : ""} · ${workflow.status}${workflow.trigger_summary ? ` · ${workflow.trigger_summary}` : ""}`, 18);
  }
}

function printWorkflowDetail(workflow: WorkflowDetail): void {
  header(`${workflow.title}\n`);
  if (workflow.slug) kv("Slug", workflow.slug);
  kv("ID", workflow.id);
  if (workflow.category) kv("Category", workflow.category);
  if (workflow.icon) kv("Icon", workflow.icon);
  kv("Status", workflow.status);
  kv("Enabled", String(workflow.enabled));
  kv("Run content", workflow.run_content_retention ?? "last_5");
  if (workflow.trigger_summary) kv("Trigger", workflow.trigger_summary);
  kv("Nodes", String(workflow.graph.nodes.length));
  for (const warning of workflow.authoring_warnings ?? []) kv("Warning", warning.message);
  console.log(`\n\x1b[2mRun: openmates workflows run ${workflow.slug || workflow.id}\x1b[0m`);
}

function printWorkflowAuthoringWarnings(warnings: Array<{ message?: string; code?: string }>): void {
  for (const warning of warnings) kv("Warning", warning.message ?? warning.code ?? "Workflow AI validation was unavailable.");
}

function printWorkflowInputSession(session: WorkflowInputSessionResult): void {
  header(`Workflow Input ${session.session_id}\n`);
  kv("Status", session.status);
  kv("Events", String(session.event_cursor));
  kv("Undo", session.undo_available ? "available" : "unavailable");
  if (session.message) kv("Message", session.message);
  if (session.error) kv("Error", session.error);
  if (session.workflow) kv("Workflow", `${session.workflow.title} (${session.workflow.id})`);
  if (session.preview_workflow) kv("Preview (saving)", `${session.preview_workflow.title} (${session.preview_workflow.id})`);
  const metrics = session.authoring_metrics;
  if (metrics && typeof metrics.total_seconds === "number") kv("AI planning", `${metrics.total_seconds.toFixed(2)}s`);
  if (metrics && typeof metrics.estimated_cost_usd === "number") kv("Est. AI cost", `$${metrics.estimated_cost_usd.toFixed(5)}`);
  if (session.workflow && !session.workflow.enabled) kv("Activation", "Disabled; enable it when you are ready.");
}

function printWorkflowRun(run: WorkflowRunDetail): void {
  header(`Workflow Run ${run.id}\n`);
  kv("Status", run.status);
  kv("Trigger", run.trigger_type);
  kv("Content", run.content_available === false ? "unavailable" : `${run.content_storage ?? "unknown"} (${run.content_retention_mode ?? "last_5"})`);
  if (run.content_expires_at) kv("Content expires", new Date(run.content_expires_at * 1000).toISOString());
  kv("Nodes", String(run.node_runs?.length ?? 0));
  if (run.error_summary) kv("Error", run.error_summary);
}

function parseWorkflowRunContentRetention(value: string | boolean | undefined): WorkflowRunContentRetention | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === "last_5" || value === "none") return value;
  throw new Error("Invalid --run-content-retention. Expected last_5 or none.");
}

function assertWorkflowFilePath(path: string): void {
  if (!path.endsWith(".workflow.yml")) throw new Error("Workflow files must use the .workflow.yml extension.");
}

function printWorkflowRuns(runs: WorkflowRunDetail[]): void {
  if (runs.length === 0) {
    console.log("No workflow runs yet.");
    return;
  }
  header(`Workflow Runs  \x1b[2m(${runs.length})\x1b[0m\n`);
  for (const run of runs) {
    kv(run.id.slice(0, 8), `${run.status} · ${run.trigger_type}`, 10);
  }
}

function printWorkflowCapabilities(capabilities: WorkflowCapability[]): void {
  header("Workflow Capabilities\n");
  for (const capability of capabilities) {
    const state = capability.enabled ? "enabled" : `disabled${capability.reason ? `: ${capability.reason}` : ""}`;
    kv(capability.id, `${capability.title} · ${state}`, 24);
  }
}

function printWorkflowCapabilityHelp(capability: WorkflowCapability): void {
  header(`${capability.title}\n`);
  kv("ID", capability.id);
  kv("Type", capability.type);
  kv("Enabled", capability.enabled ? "yes" : "no");
  if (capability.reason) kv("Reason", capability.reason);
  const metadata = capability.metadata ?? {};
  const workflow = metadata.workflow as Record<string, unknown> | undefined;
  if (workflow) {
    kv("Effect", String(workflow.effect ?? "unknown"));
    kv("Execution", String(workflow.execution_mode ?? "unknown"));
    kv("Approval", String(workflow.approval ?? "unknown"));
    kv("Unattended", workflow.unattended === true ? "yes" : "no");
  }
  if (metadata.input_schema) {
    console.log("\nInput schema:");
    console.log(JSON.stringify(metadata.input_schema, null, 2));
  }
  if (workflow?.test_example_input) {
    console.log("\nTest example:");
    console.log(JSON.stringify(workflow.test_example_input, null, 2));
  }
}

// ---------------------------------------------------------------------------
// Apps
// ---------------------------------------------------------------------------

type JsonSchema = {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
  enum?: unknown[];
  default?: unknown;
};

type GeneratedAppSkillCommand = {
  app_id: string;
  skill_id: string;
  description?: string;
  schema?: JsonSchema;
};

type AppSkillInputShape = {
  kind: "request-array" | "flat";
  schema: JsonSchema;
  properties: Record<string, JsonSchema>;
  required: string[];
};

export type ImagesAiDetectionClassification =
  | "likely_ai_generated"
  | "possibly_ai_generated"
  | "likely_not_ai_generated"
  | "unavailable";

export interface ImagesAiDetectionSummary {
  file: string;
  filename: string;
  content_type: string;
  embed_id: string;
  deduplicated: boolean;
  stored: true;
  status: string;
  provider: string | null;
  ai_generated: number | null;
  classification: ImagesAiDetectionClassification;
  label: string;
  error: string | null;
}

const IMAGES_AI_DETECTION_LIKELY_THRESHOLD = 0.7;
const IMAGES_AI_DETECTION_POSSIBLE_THRESHOLD = 0.4;

const GENERATED_APP_SKILL_COMMANDS = APP_SKILL_METADATA as readonly GeneratedAppSkillCommand[];

const APP_SKILL_COMMAND_EXAMPLES: Record<string, string[]> = {
  "code/get_docs": [
    "openmates apps code get_docs --library React --question \"How do I use useState?\" --json",
  ],
  "code/search_repos": [
    "openmates apps code search_repos \"svelte markdown editor\" --count 3 --json",
  ],
  "code/image_to_html": [
    "openmates apps code image_to_html --file ./mockup.png --max-correction-passes 0 --json",
  ],
  "electronics/search_components": [
    "openmates apps electronics search_components --category power_converters --input-voltage-min 12 --input-voltage-max 12 --output-voltage 3.3 --output-current-max 3 --max-results 3 --json",
  ],
  "events/search": [
    "openmates apps events search \"technology Gathering\" --location Berlin --provider auto --json",
  ],
  "fitness/search_classes": [
    "openmates apps fitness search_classes Yoga --address \"Sorauer Str. 12, Berlin\" --radius-km 3 --attendance-mode onsite --days 7 --limit 5 --json",
  ],
  "fitness/search_locations": [
    "openmates apps fitness search_locations HIIT --address \"Sorauer Str. 12, Berlin\" --radius-km 2 --limit 5 --json",
  ],
  "health/search_appointments": [
    "openmates apps health search_appointments --speciality zahnarzt --city Berlin --json",
  ],
  "home/search": [
    "openmates apps home search Berlin --listing-type rent --json",
  ],
  "images/search": [
    "openmates apps images search \"sunset over ocean\" --json",
  ],
  "maps/search": [
    "openmates apps maps search \"cafes in Berlin Mitte\" --json",
  ],
  "math/calculate": [
    "openmates apps math calculate \"sqrt(144)\" --mode numeric --precision 10 --json",
  ],
  "music/generate": [
    "openmates apps music generate \"A 30 second upbeat electronic test jingle\" --mode jingle --duration-seconds 30 --json",
  ],
  "news/search": [
    "openmates apps news search \"artificial intelligence\" --freshness pw --json",
  ],
  "shopping/search_products": [
    "openmates apps shopping search_products \"bio joghurt\" --provider ExampleGrocer --json",
  ],
  "travel/search_connections": [
    "openmates apps travel search_connections --origin Berlin --destination Munich --date 2026-08-01 --json",
    "openmates apps travel search_connections --origin Berlin --destination Munich --date 2026-08-01 --transport train --json",
  ],
  "travel/search_stays": [
    "openmates apps travel search_stays \"Hotels in Berlin\" --check-in-date 2026-08-01 --check-out-date 2026-08-03 --json",
  ],
  "videos/get_transcript": [
    "openmates apps videos get_transcript --url https://www.youtube.com/watch?v=dQw4w9WgXcQ --json",
  ],
  "videos/search": [
    "openmates apps videos search \"python programming tutorial\" --json",
  ],
  "weather/forecast": [
    "openmates apps weather forecast Berlin --days 2 --json",
  ],
  "web/read": [
    "openmates apps web read https://example.com --json",
  ],
  "web/search": [
    "openmates apps web search \"OpenMates AI assistant\" --json",
  ],
};

function findGeneratedAppSkillCommand(
  appId: string | undefined,
  skillId: string | undefined,
): GeneratedAppSkillCommand | undefined {
  if (!appId || !skillId) return undefined;
  return GENERATED_APP_SKILL_COMMANDS.find(
    (command) => command.app_id === appId && command.skill_id === skillId,
  );
}

export function classifyImagesAiDetection(score: number | null | undefined): ImagesAiDetectionClassification {
  if (typeof score !== "number" || !Number.isFinite(score)) return "unavailable";
  if (score > IMAGES_AI_DETECTION_LIKELY_THRESHOLD) return "likely_ai_generated";
  if (score > IMAGES_AI_DETECTION_POSSIBLE_THRESHOLD) return "possibly_ai_generated";
  return "likely_not_ai_generated";
}

export function formatImagesAiDetectionLabel(classification: ImagesAiDetectionClassification): string {
  switch (classification) {
    case "likely_ai_generated":
      return "Likely AI-generated";
    case "possibly_ai_generated":
      return "Possibly AI-generated";
    case "likely_not_ai_generated":
      return "Likely not AI-generated";
    case "unavailable":
      return "Detection unavailable";
  }
}

export function buildImagesAiDetectionSummary(
  uploadResult: UploadFileResponse,
  filePath: string,
): ImagesAiDetectionSummary {
  const detection = uploadResult.ai_detection;
  const status = detection?.status ?? (detection ? "success" : "unavailable");
  const score = status === "success" ? detection?.ai_generated : null;
  const classification = classifyImagesAiDetection(score);
  return {
    file: filePath,
    filename: uploadResult.filename || basename(filePath),
    content_type: uploadResult.content_type,
    embed_id: uploadResult.embed_id,
    deduplicated: uploadResult.deduplicated,
    stored: true,
    status,
    provider: detection?.provider ?? null,
    ai_generated: typeof score === "number" && Number.isFinite(score) ? score : null,
    classification,
    label: formatImagesAiDetectionLabel(classification),
    error: detection?.error ?? null,
  };
}

function appSkillInputShape(command: GeneratedAppSkillCommand): AppSkillInputShape {
  const schema = command.schema ?? { type: "object", properties: {} };
  const requests = schema.properties?.requests;
  if (requests?.type === "array") {
    const itemSchema = requests.items ?? { type: "object", properties: {} };
    return {
      kind: "request-array",
      schema: itemSchema,
      properties: itemSchema.properties ?? {},
      required: itemSchema.required ?? [],
    };
  }
  return {
    kind: "flat",
    schema,
    properties: schema.properties ?? {},
    required: schema.required ?? [],
  };
}

async function handleGeneratedAppSkillCommand(
  client: OpenMatesClient,
  command: GeneratedAppSkillCommand,
  positionals: string[],
  flags: Record<string, string | boolean>,
  apiKey?: string,
): Promise<void> {
  if (flags.help === true) {
    printGeneratedAppSkillCommandHelp(command);
    return;
  }

  const inputData = buildGeneratedAppSkillInput(command, positionals, flags);
  const downloadOptions = generatedFileOptions(flags, inputData);
  try {
    const result = await client.runSkill({
      app: command.app_id,
      skill: command.skill_id,
      inputData,
      apiKey,
      promptInjectionProtection: flags["disable-prompt-injection-protection"] === true ? false : undefined,
    });
    const localFiles = await downloadGeneratedFiles(result, downloadOptions, async (url) => {
      if (url.startsWith("/")) {const raw = await client.getRaw(url, apiKey);return new Response(Buffer.from(raw.data));}
      return fetchGeneratedFile(url);
    });
    if (flags.json === true) {
      printJson(localFiles.length ? {...result as Record<string, unknown>, local_files: localFiles} : result);
    } else {
      if (localFiles.length) header(`${capitalise(command.app_id)} › ${capitalise(command.skill_id)} · ${localFiles.length} file${localFiles.length === 1 ? "" : "s"} generated`);
      else printSkillResult(command.app_id, command.skill_id, result);
      for (const file of localFiles) console.log(`Saved ${file.path}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const signupRequired = err instanceof Error && err.name === "OpenMatesSignupRequiredError";
    const outcome = signupRequired ? "signup required" : "failed";
    console.error(`\x1b[31m✗ ${command.app_id}/${command.skill_id} ${outcome}:\x1b[0m ${msg}`);
    process.exit(1);
  }
}

function buildGeneratedAppSkillInput(
  command: GeneratedAppSkillCommand,
  positionals: string[],
  flags: Record<string, string | boolean>,
): Record<string, unknown> {
  if (typeof flags.input === "string") {
    try {
      const parsed = JSON.parse(flags.input) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("input must be a JSON object");
      }
      return parsed as Record<string, unknown>;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid --input JSON: ${detail}`);
    }
  }

  const shape = appSkillInputShape(command);
  const value = buildGeneratedAppSkillValue(command, shape, positionals, flags);
  if (shape.kind === "request-array") {
    return { requests: [value] };
  }
  return value;
}

function buildGeneratedAppSkillValue(
  command: GeneratedAppSkillCommand,
  shape: AppSkillInputShape,
  positionals: string[],
  flags: Record<string, string | boolean>,
): Record<string, unknown> {
  if (command.app_id === "travel" && command.skill_id === "search_connections") {
    return buildTravelConnectionsRequest(positionals, flags);
  }
  if (command.app_id === "code" && command.skill_id === "image_to_html") {
    return buildCodeImageToHtmlRequest(positionals, flags);
  }

  const value: Record<string, unknown> = {};
  const consumedPositionals = applyPrimaryPositionals(command, shape, value, positionals);
  for (const [name, schema] of Object.entries(shape.properties)) {
    if (value[name] !== undefined || ["requests", "output", "output_dir", "filename", "no_download"].includes(name)) continue;
    const raw = readFlag(flags, name);
    if (raw === undefined) continue;
    value[name] = coerceAppSkillFlagValue(name, raw, schema);
  }

  const remainingPositionals = positionals.slice(consumedPositionals);
  if (remainingPositionals.length > 0) {
    throw new Error(
      `Unexpected argument(s): ${remainingPositionals.join(" ")}\n\nRun: openmates apps ${command.app_id} ${command.skill_id} --help`,
    );
  }

  const missing = shape.required.filter((name) => value[name] === undefined || value[name] === "");
  if (missing.length > 0) {
    throw new Error(
      `Missing required option(s): ${missing.map((name) => `--${kebabCase(name)}`).join(", ")}\n\nRun: openmates apps ${command.app_id} ${command.skill_id} --help`,
    );
  }
  return value;
}

export function buildTravelConnectionsRequest(
  positionals: string[],
  flags: Record<string, string | boolean>,
): Record<string, unknown> {
  const origin = stringFlag(flags, "origin") ?? positionals[0];
  const destination = stringFlag(flags, "destination") ?? positionals[1];
  const date = stringFlag(flags, "date") ?? positionals[2];
  if (!origin || !destination || !date) {
    throw new Error(
      "Missing travel route. Use --origin <place> --destination <place> --date <YYYY-MM-DD>.\n\n" +
        "Example: openmates apps travel search_connections --origin Berlin --destination Munich --date 2026-08-01 --json",
    );
  }
  const request: Record<string, unknown> = {
    legs: [{ origin, destination, date }],
  };
  const transportMethods = csvFlag(flags, "transport_methods") ?? csvFlag(flags, "transport-methods");
  const transport = stringFlag(flags, "transport") ?? stringFlag(flags, "transport-method");
  if (transportMethods) request.transport_methods = transportMethods;
  else if (transport) request.transport_methods = [transport];
  const providers = csvFlag(flags, "providers") ?? csvFlag(flags, "provider");
  if (providers) request.providers = providers;
  const ownedPasses = csvFlag(flags, "owned_passes") ?? csvFlag(flags, "owned-passes");
  if (ownedPasses) request.owned_passes = ownedPasses;
  const railProducts = csvFlag(flags, "rail_products") ?? csvFlag(flags, "rail-products");
  if (railProducts) request.rail_products = railProducts;
  const passOnly = booleanFlag(flags, "pass_only") ?? booleanFlag(flags, "pass-only");
  if (passOnly !== undefined) request.pass_only = passOnly;
  const minTransferMinutes = integerFlag(flags, "min_transfer_minutes") ?? integerFlag(flags, "min-transfer-minutes");
  if (minTransferMinutes !== undefined) request.min_transfer_minutes = minTransferMinutes;
  const minDepartureTime = stringFlag(flags, "min_departure_time") ?? stringFlag(flags, "min-departure-time");
  if (minDepartureTime) request.min_departure_time = minDepartureTime;
  const maxDepartureTime = stringFlag(flags, "max_departure_time") ?? stringFlag(flags, "max-departure-time");
  if (maxDepartureTime) request.max_departure_time = maxDepartureTime;
  const maxResults = integerFlag(flags, "max_results") ?? integerFlag(flags, "max-results");
  if (maxResults !== undefined) request.max_results = maxResults;
  return request;
}

function buildCodeImageToHtmlRequest(
  positionals: string[],
  flags: Record<string, string | boolean>,
): Record<string, unknown> {
  const file = stringFlag(flags, "file") ?? positionals[0];
  if (!file) {
    throw new Error(
      "Missing screenshot file. Use --file <path>.\n\n" +
        "Example: openmates apps code image_to_html --file ./mockup.png --json",
    );
  }
  const request: Record<string, unknown> = {
    image_base64: readFileSync(file).toString("base64"),
    mime_type: inferImageToHtmlMimeType(file),
    filename: file.split(/[\\/]/).pop() ?? file,
  };
  const maxCorrectionPasses = readFlag(flags, "max_correction_passes") ?? readFlag(flags, "max-correction-passes");
  if (maxCorrectionPasses !== undefined) {
    request.max_correction_passes = coerceAppSkillFlagValue("max_correction_passes", maxCorrectionPasses, { type: "integer" });
  }
  return request;
}

function inferImageToHtmlMimeType(file: string): string {
  const lower = file.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  throw new Error("Unsupported image file extension. Use .png, .jpg, .jpeg, or .webp");
}

function applyPrimaryPositionals(
  command: GeneratedAppSkillCommand,
  shape: AppSkillInputShape,
  value: Record<string, unknown>,
  positionals: string[],
): number {
  if (positionals.length === 0) return 0;

  if (command.app_id === "code" && command.skill_id === "get_docs") {
    if (value.library === undefined) value.library = positionals[0];
    if (value.question === undefined && positionals.length > 1) {
      value.question = positionals.slice(1).join(" ");
    }
    return positionals.length;
  }

  const primary = primaryPositionalProperty(shape.properties, shape.required);
  if (!primary || value[primary] !== undefined) return 0;
  value[primary] = positionals.join(" ");
  return positionals.length;
}

function primaryPositionalProperty(
  properties: Record<string, JsonSchema>,
  required: string[],
): string | undefined {
  const preferred = ["query", "url", "location", "expression", "prompt", "speciality", "library"];
  for (const name of preferred) {
    if (properties[name]?.type === "string") return name;
  }
  return required.find((name) => properties[name]?.type === "string");
}

function readFlag(
  flags: Record<string, string | boolean>,
  name: string,
): string | boolean | undefined {
  return flags[name] ?? flags[kebabCase(name)];
}

function stringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const raw = readFlag(flags, name);
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function csvFlag(flags: Record<string, string | boolean>, name: string): string[] | undefined {
  const raw = readFlag(flags, name);
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const values = raw.split(/[,\n]/).map((value) => value.trim()).filter(Boolean);
  return values.length > 0 ? values : undefined;
}

function booleanFlag(flags: Record<string, string | boolean>, name: string): boolean | undefined {
  const raw = readFlag(flags, name);
  if (raw === undefined) return undefined;
  if (raw === true) return true;
  if (raw === false) return false;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return true;
}

function integerFlag(flags: Record<string, string | boolean>, name: string): number | undefined {
  const raw = readFlag(flags, name);
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw new Error(`--${kebabCase(name)} requires an integer value`);
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed)) throw new Error(`--${kebabCase(name)} must be an integer`);
  return parsed;
}

function coerceAppSkillFlagValue(
  name: string,
  raw: string | boolean,
  schema: JsonSchema,
): unknown {
  if (schema.type === "boolean") return raw === true || raw === "true";
  if (schema.type === "integer") {
    if (typeof raw !== "string") throw new Error(`--${kebabCase(name)} requires an integer value`);
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isInteger(parsed)) throw new Error(`--${kebabCase(name)} must be an integer`);
    return parsed;
  }
  if (schema.type === "number") {
    if (typeof raw !== "string") throw new Error(`--${kebabCase(name)} requires a number value`);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) throw new Error(`--${kebabCase(name)} must be a number`);
    return parsed;
  }
  if (schema.type === "array") {
    if (typeof raw !== "string") return [];
    return raw.split(/[,\n]/).map((value) => value.trim()).filter(Boolean);
  }
  return typeof raw === "string" ? raw : String(raw);
}

function printGeneratedAppSkillCommandHelp(command: GeneratedAppSkillCommand): void {
  const shape = appSkillInputShape(command);
  header(`${capitalise(command.app_id)} › ${command.skill_id}`);
  if (command.description) console.log(`\n${command.description}\n`);
  console.log("Usage:");
  console.log(`  openmates apps ${command.app_id} ${command.skill_id} [value] [options] [--json]`);
  console.log(`  openmates apps ${command.app_id} ${command.skill_id} --input '<json>' [--json]`);
  console.log("\nOptions:");
  console.log("  --input <json>       Full app-skill input object. Use this for advanced/nested payloads.");
  for (const [name, schema] of Object.entries(shape.properties)) {
    const required = shape.required.includes(name) ? " required" : "";
    const type = appSkillCliType(schema);
    const description = schema.description ? `  ${schema.description.replace(/\s+/g, " ").slice(0, 120)}` : "";
    console.log(`  --${kebabCase(name)} <${type}>${required}${description}`);
  }
  if (command.app_id === "travel" && command.skill_id === "search_connections") {
    console.log("  --origin <place>     Route origin for a typed connection search.");
    console.log("  --destination <place> Route destination for a typed connection search.");
    console.log("  --date <YYYY-MM-DD>  Departure date for a typed connection search.");
    console.log("  --transport <mode>   Optional transport mode, e.g. train or plane.");
    console.log("  --providers <csv>    Optional provider filters from current app metadata.");
    console.log("  --owned-passes <csv> Optional owned passes, e.g. deutschland_ticket.");
    console.log("  --pass-only          Prefer pass-covered routes when supported.");
    console.log("  --rail-products <csv> Optional rail filters, e.g. high_speed,regional.");
  }
  if (command.app_id === "code" && command.skill_id === "image_to_html") {
    console.log("  --file <path>        Local PNG, JPEG, or WEBP screenshot to convert.");
  }
  console.log("  --api-key <key>      Use an API key instead of a stored CLI session.");
  console.log("  --disable-prompt-injection-protection  Skip GPT-OSS prompt-injection scanning for this direct call.");
  console.log("  --json               Print the raw response envelope as JSON.");
  console.log("\nExamples:");
  const key = `${command.app_id}/${command.skill_id}`;
  const examples = APP_SKILL_COMMAND_EXAMPLES[key] ?? [buildGeneratedAppSkillExample(command, shape)];
  for (const example of examples) console.log(`  ${example}`);
  console.log(`\n${GENERATED_FILE_HELP}`);
  if (command.app_id === "code" && command.skill_id === "run") console.log("  --source-filename <name>  Name the inline source code file (default follows --language).");
  console.log("\nInspect metadata:");
  console.log(`  openmates apps skill-info ${command.app_id} ${command.skill_id}`);
}

function appSkillCliType(schema: JsonSchema): string {
  if (schema.enum && schema.enum.length > 0) return schema.enum.map(String).join("|");
  if (schema.type === "array") return "csv";
  return schema.type ?? "value";
}

function buildGeneratedAppSkillExample(
  command: GeneratedAppSkillCommand,
  shape: AppSkillInputShape,
): string {
  const primary = primaryPositionalProperty(shape.properties, shape.required);
  const value = primary ? String(buildExampleValue(primary, shape.properties[primary]?.type ?? "string", shape.properties[primary]?.description ?? "")) : "<value>";
  return `openmates apps ${command.app_id} ${command.skill_id} ${JSON.stringify(value)} --json`;
}

function kebabCase(value: string): string {
  return value.replace(/_/g, "-");
}

async function handleApps(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  // API key is optional — session cookies are used when absent
  const apiKey = resolveApiKey(flags) ?? undefined;

  if (!subcommand || subcommand === "help") {
    printAppsHelp();
    return;
  }

  if (subcommand === "audio" && rest[0] === "transcribe") {
    await handleLocalTranscription(client, rest.slice(1), flags, apiKey);
    return;
  }

  if (flags.help === true && subcommand === "images" && (rest[0] === "detect-ai" || rest[0] === "detect_ai")) {
    printImagesDetectAiHelp();
    return;
  }

  // `apps <app> --help` → show app info. Skill help uses the explicit
  // metadata command `apps skill-info <app> <skill>`, not a generic runner.
  if (
    flags.help === true &&
    subcommand !== "list" &&
    subcommand !== "info" &&
    subcommand !== "skill-info" &&
    subcommand !== "examples"
  ) {
    const potentialApp = subcommand;
    const potentialSkill = rest[0];
    if (potentialApp === "design" && potentialSkill === "embroidery") {
      printDesignEmbroideryHelp();
      return;
    }
    if (potentialSkill) {
      const command = findGeneratedAppSkillCommand(potentialApp, potentialSkill);
      if (command) {
        printGeneratedAppSkillCommandHelp(command);
        return;
      }
      console.error(
        "Generic app-skill CLI execution is not supported.\n\n" +
          "Use an explicit typed command for this app skill, or inspect metadata with:\n" +
          `  openmates apps skill-info ${potentialApp} ${potentialSkill}\n`,
      );
      process.exit(1);
    }
    try {
      const data = await client.getApp(potentialApp);
      await printAppInfo(client, data as AppMetadata);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`\x1b[31m✗ ${msg}\x1b[0m\n`);
      const suggestion = await suggestAppOrSkill(
        client,
        potentialApp,
        potentialSkill ?? "",
        apiKey,
      );
      if (suggestion) console.error(`${suggestion}\n`);
      console.error(`List all apps: openmates apps list`);
      process.exit(1);
    }
    return;
  }

  if (subcommand === "list") {
    const data = await client.listApps(apiKey);
    if (flags.json === true) {
      printJson(data);
    } else {
      printAppsList(data as AppsListResponse);
    }
    return;
  }

  if (subcommand === "info") {
    const appId = rest[0];
    if (!appId) {
      console.error("Missing app ID.\n");
      printAppsHelp();
      process.exit(1);
    }
    try {
      const data = await client.getApp(appId);
      if (flags.json === true) {
        printJson(data);
      } else {
        await printAppInfo(client, data as AppMetadata);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`\x1b[31m✗ ${msg}\x1b[0m\n`);
      const suggestion = await suggestAppOrSkill(client, appId, "", apiKey);
      if (suggestion) console.error(`${suggestion}\n`);
      console.error(`List all apps: openmates apps list`);
      process.exit(1);
    }
    return;
  }

  if (subcommand === "skill-info") {
    const [appId, skillId] = rest;
    if (!appId || !skillId) {
      console.error(`Missing ${!appId ? "app ID" : "skill ID"}.\n`);
      printAppsHelp();
      process.exit(1);
    }
    const data = await client.getSkillInfo(appId, skillId, apiKey);
    if (flags.json === true) {
      printJson(data);
    } else {
      await printSkillInfo(client, appId, data as SkillMetadata);
    }
    return;
  }

  if (subcommand === "examples") {
    const [appId, skillId] = rest;
    if (flags.help === true) {
      printAppsHelp();
      return;
    }
    if (!appId) {
      console.error("Missing app ID.\n");
      printAppsHelp();
      process.exit(1);
    }

    const examples = skillId
      ? listExampleChatsForSkill(appId, skillId)
      : listExampleChatsForApp(appId);
    if (flags.json === true) {
      printJson({
        app_id: appId,
        skill_id: skillId ?? null,
        examples: examples.map(exampleChatForSkillToJson),
      });
    } else {
      printExampleChatsForSkill(appId, skillId, examples);
    }
    return;
  }

  if (subcommand === "run") {
    console.error(
      "Generic app-skill CLI execution is not supported.\n\n" +
        "Use an explicit typed command such as `openmates tasks ...`, `openmates workflows ...`, or another app-specific command.\n" +
        "Inspect app metadata with `openmates apps list`, `openmates apps info <app-id>`, or `openmates apps skill-info <app-id> <skill-id>`.\n",
    );
    process.exit(1);
  }

  // ── travel booking-link: resolve a booking URL from a booking_token ────
  // openmates apps travel booking-link --token "..." [--context '{...}']
  if (subcommand === "travel" && rest[0] === "booking-link") {
    const token = typeof flags.token === "string" ? flags.token : undefined;
    if (!token) {
      console.error(
        "Missing --token flag.\n\n" +
          "Usage:\n" +
          "  openmates apps travel booking-link --token \"<booking_token>\" [--context '<json>']\n\n" +
          "The booking_token is shown in the output of:\n" +
          "  openmates apps travel search_connections --input '...'\n",
      );
      process.exit(1);
    }
    let bookingContext: Record<string, string> | undefined;
    if (typeof flags.context === "string") {
      try {
        bookingContext = JSON.parse(flags.context) as Record<string, string>;
      } catch {
        console.error("Invalid --context JSON.");
        process.exit(1);
      }
    }
    try {
      const result = await client.getBookingLink({
        bookingToken: token,
        bookingContext,
        apiKey,
      });
      if (flags.json === true) {
        printJson(result);
      } else if (result.success && result.booking_url) {
        header(
          `Travel › Booking Link${result.credits_charged ? `  \x1b[2m(${result.credits_charged} credits)\x1b[0m` : ""}\n`,
        );
        kv("URL", result.booking_url);
        if (result.booking_provider) kv("Provider", result.booking_provider);
        console.log(
          `\n\x1b[2mOpen this URL in your browser to complete the booking.\x1b[0m`,
        );
      } else {
        console.error(
          `\x1b[31m✗ Booking link not found:\x1b[0m ${result.error ?? "no booking URL available for this flight"}`,
        );
        process.exit(1);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`\x1b[31m✗ Booking link request failed:\x1b[0m ${msg}`);
      process.exit(1);
    }
    return;
  }

  if (subcommand === "images" && (rest[0] === "detect-ai" || rest[0] === "detect_ai")) {
    await handleImagesDetectAi(client, rest.slice(1), flags);
    return;
  }

  if (subcommand === "code" && rest[0] === "run") {
    await handleCodeRun(client, flags, apiKey);
    return;
  }

  if (subcommand === "design" && rest[0] === "export-icon") {
    await handleDesignIconExport(client, rest.slice(1), flags, apiKey);
    return;
  }

  if (subcommand === "design" && rest[0] === "embroidery") {
    await handleDesignEmbroidery(client, rest.slice(1), flags, apiKey);
    return;
  }

  const generatedCommand = findGeneratedAppSkillCommand(subcommand, rest[0]);
  if (generatedCommand) {
    await handleGeneratedAppSkillCommand(client, generatedCommand, rest.slice(1), flags, apiKey);
    return;
  }

  const app = subcommand;
  const skill = rest[0];
  if (app && skill) {
    console.error(
      "Generic app-skill CLI execution is not supported.\n\n" +
        `There is no generic runner for \`openmates apps ${app} ${skill}\`.\n` +
        "Use the app's explicit typed command or inspect metadata with:\n" +
        `  openmates apps skill-info ${app} ${skill}\n`,
    );
    process.exit(1);
  }

  // `apps <app>` with no skill — treat as `apps info <app>`
  if (app && !skill) {
    try {
      const data = await client.getApp(app);
      if (flags.json === true) {
        printJson(data);
      } else {
        await printAppInfo(client, data as AppMetadata);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`\x1b[31m✗ ${msg}\x1b[0m\n`);
      const suggestion = await suggestAppOrSkill(client, app, "", apiKey);
      if (suggestion) console.error(`${suggestion}\n`);
      console.error(`List all apps: openmates apps list`);
      process.exit(1);
    }
    return;
  }

  console.error(`Unknown apps subcommand '${subcommand}'.\n`);
  printAppsHelp();
  process.exit(1);
}

async function handleImagesDetectAi(
  client: OpenMatesClient,
  positionals: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (flags.help === true) {
    printImagesDetectAiHelp();
    return;
  }

  const fileFlag = stringFlag(flags, "file");
  const file = fileFlag ?? positionals[0];
  if (!file) {
    console.error(
      "Missing image file.\n\n" +
        "Usage:\n" +
        "  openmates apps images detect-ai --file ./image.png [--json]\n",
    );
    process.exit(1);
  }

  if ((fileFlag && positionals.length > 0) || (!fileFlag && positionals.length > 1)) {
    const unexpected = fileFlag ? positionals : positionals.slice(1);
    console.error(
      `Unexpected argument(s): ${unexpected.join(" ")}\n\n` +
        "Run: openmates apps images detect-ai --help",
    );
    process.exit(1);
  }

  let resolvedFile: string;
  try {
    resolvedFile = realpathSync(file);
  } catch {
    console.error(`\x1b[31m✗ Image file not found:\x1b[0m ${file}`);
    process.exit(1);
  }

  try {
    const uploadResult = await uploadFile(resolvedFile, client.getSession());
    const summary = buildImagesAiDetectionSummary(uploadResult, resolvedFile);
    if (flags.json === true) {
      printJson({
        success: summary.status === "success",
        ...summary,
        ai_detection: uploadResult.ai_detection,
      });
      return;
    }

    header("Images › Detect AI");
    kv("File", summary.file);
    kv("Provider", summary.provider ?? "n/a");
    kv("Detection status", summary.status);
    kv(
      "AI-generated probability",
      summary.ai_generated === null ? "unavailable" : `${(summary.ai_generated * 100).toFixed(1)}%`,
    );
    kv("Classification", summary.label);
    kv("Stored upload embed", summary.embed_id);
    if (summary.error) kv("Detection error", summary.error);
    console.log("\n\x1b[2mThis command uses the authenticated upload pipeline, which stores the image and returns Sightengine metadata.\x1b[0m");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\x1b[31m✗ Images AI detection failed:\x1b[0m ${msg}`);
    process.exit(1);
  }
}

function printImagesDetectAiHelp(): void {
  console.log(`Images AI detection command:
  openmates apps images detect-ai --file <image> [--json]
  openmates apps images detect-ai <image> [--json]

Options:
  --file <path>       Local PNG, JPEG, WEBP, or other upload-supported image file.
  --json              Print raw detection metadata and classification as JSON.

Authentication:
  Requires a logged-in CLI session because it reuses the authenticated upload pipeline.

Examples:
  openmates apps images detect-ai --file ./image.png
  openmates apps images detect-ai ./image.webp --json`);
}

async function handleDesignIconExport(
  client: OpenMatesClient,
  positionals: string[],
  flags: Record<string, string | boolean>,
  apiKey?: string,
): Promise<void> {
  if (flags.help === true) {
    printDesignIconExportHelp();
    return;
  }
  const outputPath = stringFlag(flags, "output");
  if (!outputPath) {
    console.error(
      "Missing --output flag.\n\n" +
        "Usage:\n" +
        "  openmates apps design export-icon lucide:home --output home.svg [--color '#111827']\n" +
        "  openmates apps design export-icon --prefix lucide --name home --format png --size 64 --output home.png\n",
    );
    process.exit(1);
  }

  const format = parseDesignIconExportFormat(flags.format);
  const size = parsePositiveIntegerFlag(flags.size, "--size");
  const width = parsePositiveIntegerFlag(flags.width, "--width");
  const height = parsePositiveIntegerFlag(flags.height, "--height");
  const iconRef = parseDesignIconReference(positionals, flags);
  try {
    const result = await exportDesignIcon({
      ...iconRef,
      outputPath,
      format,
      color: stringFlag(flags, "color"),
      palette: flags.palette === true,
      allowPaletteRecolor: flags["allow-palette-recolor"] === true,
      size,
      width,
      height,
      fetchSvg: async (path) => (await client.getRaw(path, apiKey)).data,
    });
    if (flags.json === true) {
      printJson({
        success: true,
        format: result.format,
        content_type: result.contentType,
        output_path: result.outputPath,
        svg_path: result.svgPath,
        bytes: result.data.byteLength,
      });
    } else {
      console.log(`Exported ${result.format.toUpperCase()} icon to ${result.outputPath}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\x1b[31m✗ Design icon export failed:\x1b[0m ${msg}`);
    process.exit(1);
  }
}

function parseDesignIconReference(
  positionals: string[],
  flags: Record<string, string | boolean>,
): { svgPath?: string; prefix?: string; name?: string } {
  const svgPath = stringFlag(flags, "svg-path");
  if (svgPath) return { svgPath };
  const icon = stringFlag(flags, "icon") ?? positionals[0];
  if (icon) {
    const [prefix, name, extra] = icon.split(":");
    if (!prefix || !name || extra !== undefined) {
      throw new Error("Icon reference must use prefix:name, such as lucide:home");
    }
    return { prefix, name };
  }
  return {
    prefix: stringFlag(flags, "prefix"),
    name: stringFlag(flags, "name"),
  };
}

function parseDesignIconExportFormat(value: string | boolean | undefined): DesignIconExportFormat | undefined {
  if (value === undefined) return undefined;
  if (value === "svg" || value === "png") return value;
  throw new Error("--format must be svg or png");
}

interface CodeRunSkillResponse {
  success?: boolean;
  data?: {
    results?: Array<{
      execution_id?: string;
      status?: string;
      target_filename?: string;
      files?: string[];
      stream_path?: string;
      status_path?: string;
      credits_per_minute?: number;
    }>;
  };
}

async function handleCodeRun(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
  apiKey?: string,
): Promise<void> {
  const requests = await buildCodeRunRequestsFromFlags({
    code: typeof flags.code === "string" ? flags.code : undefined,
    language: typeof flags.language === "string" ? flags.language : undefined,
    filename: typeof flags["source-filename"] === "string" ? flags["source-filename"] : undefined,
    entry: typeof flags.entry === "string" ? flags.entry : undefined,
    file: typeof flags.file === "string" ? flags.file : undefined,
    dir: typeof flags.dir === "string" ? flags.dir : undefined,
    url: typeof flags.url === "string" ? flags.url : undefined,
    repo: typeof flags.repo === "string" ? flags.repo : undefined,
    include: typeof flags.include === "string" ? flags.include : undefined,
    exclude: typeof flags.exclude === "string" ? flags.exclude : undefined,
    noInternet: flags["no-internet"] === true,
    chat: typeof flags.chat === "string" ? flags.chat : undefined,
    targetEmbed: typeof flags["target-embed"] === "string" ? flags["target-embed"] : undefined,
  });

  if (flags.json !== true) {
    const first = requests[0];
    if (first.mode === "direct") {
      process.stderr.write(`Starting Code Run for ${first.entry_path} (${first.files.length} file${first.files.length === 1 ? "" : "s"})...\n`);
    }
  }

  const downloadOptions = generatedFileOptions(flags, {requests});
  const response = await client.runSkill({
    app: "code",
    skill: "run",
    inputData: { requests: requests as unknown as Array<Record<string, unknown>> },
    apiKey,
    promptInjectionProtection: flags["disable-prompt-injection-protection"] === true ? false : undefined,
  }) as CodeRunSkillResponse;
  const result = response.data?.results?.[0];
  if (!result?.execution_id || !result.status_path) {
    throw new Error("Code Run did not return an execution id.");
  }

  const streamAuth = apiKey ? null : await client.getCodeRunStreamAuth();
  let finalStatus: Record<string, unknown>;
  let usedStream = false;
  if (streamAuth && result.stream_path) {
    usedStream = true;
    const url = buildCodeRunStreamUrl({
      apiUrl: client.apiUrl,
      executionId: result.execution_id,
      sessionId: streamAuth.sessionId,
      token: streamAuth.token,
    });
    try {
      finalStatus = await streamCodeRunToTerminal(url, flags.json === true);
    } catch {
      // Recover the existing job through the independently authenticated status route.
      usedStream = false;
      process.stderr.write(`Code Run live stream unavailable; polling execution ${result.execution_id}. No new run started.\n`);
      finalStatus = await pollCodeRunStatus(client, result.status_path, apiKey, flags.json === true);
    }
  } else {
    finalStatus = await pollCodeRunStatus(client, result.status_path, apiKey, flags.json === true);
  }

  // Stream updates may omit signed artifact URLs; retrieve the complete owner-authorized result.
  if (usedStream) finalStatus = await client.getCodeRunStatus(result.status_path, apiKey);
  const localFiles = finalStatus.status === "finished" && finalStatus.exit_code === 0
    ? await downloadGeneratedFiles(finalStatus, downloadOptions) : [];
  if (flags.json === true) {
    printJson({ ...result, final: finalStatus, ...(localFiles.length ? {local_files: localFiles} : {}) });
  } else {
    const finalOutput = formatCodeRunFinalStatusOutput(finalStatus, { includeOutput: !usedStream });
    if (finalOutput) process.stdout.write(finalOutput);
    for (const file of localFiles) console.log(`Saved ${file.path}`);
  }
  const finalExitCode = typeof finalStatus.exit_code === "number" ? finalStatus.exit_code : null;
  const finalState = typeof finalStatus.status === "string" ? finalStatus.status : "unknown";
  if (finalState !== "finished" || finalExitCode !== 0) {
    throw new Error(`Code Run ${finalState} with exit code ${finalExitCode ?? "unknown"}.`);
  }
}

async function streamCodeRunToTerminal(url: string, jsonMode: boolean): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let lastStatus: Record<string, unknown> = {};
    ws.on("message", (data) => {
      try {
        const message = JSON.parse(String(data)) as { type?: string; payload?: Record<string, unknown> };
        const payload = message.payload ?? {};
        if (message.type === "code_run_event") {
          const kind = String(payload.kind ?? "status");
          const text = String(payload.text ?? "");
          if (!jsonMode) {
            if (kind === "stdout") process.stdout.write(text);
            else process.stderr.write(text);
          }
        } else if (message.type === "code_run_update") {
          lastStatus = { ...lastStatus, ...payload };
          const status = String(payload.status ?? "");
          if (["finished", "failed", "timeout", "cancelled"].includes(status)) {
            ws.close();
            resolve(lastStatus);
          }
        }
      } catch (err) {
        ws.close();
        reject(err);
      }
    });
    ws.on("error", () => reject(new Error("Code Run stream failed.")));
    ws.on("close", () => {
      if (Object.keys(lastStatus).length > 0) resolve(lastStatus);
    });
  });
}

async function pollCodeRunStatus(
  client: OpenMatesClient,
  statusPath: string,
  apiKey: string | undefined,
  jsonMode: boolean,
): Promise<Record<string, unknown>> {
  for (;;) {
    const status = await client.getCodeRunStatus(statusPath, apiKey);
    const value = String(status.status ?? "");
    if (!jsonMode && value) process.stderr.write(`Code Run status: ${value}\n`);
    if (["finished", "failed", "timeout", "cancelled"].includes(value)) return status;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/**
 * Suggest the closest app or skill name when a 404 occurs.
 * Uses Levenshtein distance for fuzzy matching against available apps/skills.
 */
async function suggestAppOrSkill(
  client: OpenMatesClient,
  app: string,
  skill: string,
  apiKey?: string,
): Promise<string | null> {
  try {
    const data = (await client.listApps(apiKey)) as {
      apps?: Array<{ id: string; skills?: Array<{ id: string }> }>;
    };
    const apps = data.apps ?? [];
    const appIds = apps.map((a) => a.id);

    // Check if app exists
    const matchedApp = apps.find((a) => a.id === app);
    if (!matchedApp) {
      // Suggest closest app name
      const closest = findClosestMatch(app, appIds);
      if (closest) {
        const suffix = skill ? ` ${skill}` : "";
        return `Did you mean: openmates apps ${closest}${suffix}`;
      }
      return `Available apps: ${appIds.join(", ")}`;
    }

    // App exists but skill not found — suggest closest skill
    const skillIds = (matchedApp.skills ?? []).map((s) => s.id);
    const closest = findClosestMatch(skill, skillIds);
    if (closest) {
      return `Did you mean: openmates apps ${app} ${closest}`;
    }
    if (skillIds.length > 0) {
      return `Available skills for '${app}': ${skillIds.join(", ")}`;
    }
    return null;
  } catch {
    return null;
  }
}

/** Simple Levenshtein distance for short CLI names. */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array(n + 1).fill(0) as number[],
  );
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

/** Find the closest match within a reasonable edit distance (max 3). */
function findClosestMatch(
  input: string,
  candidates: string[],
): string | null {
  let best: string | null = null;
  let bestDist = 4; // max acceptable distance
  for (const candidate of candidates) {
    const dist = levenshtein(input.toLowerCase(), candidate.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Embeds
// ---------------------------------------------------------------------------

async function handleEmbeds(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printEmbedsHelp();
    return;
  }

  if (subcommand === "show") {
    const embedId = rest[0];
    if (!embedId) {
      console.error("Missing embed ID.\n");
      printEmbedsHelp();
      process.exit(1);
    }
    const embed = await client.getEmbed(embedId, {
      ...teamContextFromFlags(flags),
      chatId: typeof flags.chat === "string" ? flags.chat : undefined,
    });
    if (flags.json === true) {
      printJson(embed);
    } else {
      await renderEmbedFullscreen(embed, client);
    }
    return;
  }

  if (subcommand === "add-to-project") {
    const embedId = requiredStringFlag(rest[0], "<embed-id>");
    const projectId = requiredStringFlag(rest[1], "<project-id>");
    const project = await requiredResolvedProject(client, client.getMasterKeyBytes(), projectId, flags);
    const embed = await client.getEmbed(embedId);
    const item = await createEncryptedProjectItem(client, project, {
      itemType: "embed",
      targetId: embed.embedId,
      displayName: embed.textPreview ?? embed.type ?? embed.embedId,
      folderId: typeof flags.folder === "string" ? flags.folder : null,
      metadata: { storage: "save_only_in_openmates", source: "cli_add_to_project" },
    });
    printAddToProjectResult({ objectType: "embed", objectId: embed.embedId, projectId: project.projectId, item, targetMode: "save_only_in_openmates", remoteCopyProposal: null }, flags);
    return;
  }

  if (subcommand === "remove-from-project") {
    const embedId = requiredStringFlag(rest[0], "<embed-id>");
    const projectId = requiredStringFlag(rest[1], "<project-id>");
    const project = await requiredResolvedProject(client, client.getMasterKeyBytes(), projectId, flags);
    const embed = await client.getEmbed(embedId);
    const removed = await client.deleteProjectItemByTarget(project.projectId, "embed", embed.embedId);
    printRemoveFromProjectResult({ objectType: "embed", objectId: embed.embedId, projectId: project.projectId, deleted: removed.deleted, deletedCount: removed.deleted_count }, flags);
    return;
  }

  if (subcommand === "share") {
    const id = rest[0];
    if (!id) {
      console.error(
        "Missing embed ID. Usage: openmates embeds share <embed-id>",
      );
      process.exit(1);
    }
    const durationSeconds = (
      typeof flags.expires === "string" ? parseInt(flags.expires, 10) : 0
    ) as ShareDuration;
    const password =
      typeof flags.password === "string" ? flags.password : undefined;

    if (password && password.length > 10) {
      console.error("Password must be at most 10 characters.");
      process.exit(1);
    }

    try {
      const url = await client.createEmbedShareLink(
        id,
        durationSeconds,
        password,
      );
      if (flags.json === true) {
        printJson({
          url,
          embed_id: id,
          expires: durationSeconds,
          password_protected: !!password,
        });
      } else {
        process.stdout.write(`\n[1mEmbed share link[0m\n`);
        process.stdout.write(`${url}\n\n`);
        if (durationSeconds > 0) {
          process.stdout.write(
            `[2mExpires in ${humanizeDuration(durationSeconds)}[0m\n`,
          );
        }
        if (password) {
          process.stdout.write(`[2mPassword protected[0m\n`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Share link error: ${msg}`);
      process.exit(1);
    }
    return;
  }

  if (subcommand === "preview") {
    await handleEmbedPreviewCommand(client, rest, flags);
    return;
  }

  if (subcommand === "versions") {
    const action = rest[0];
    const embedId = rest[1];
    if (!action || !embedId || !["list", "show", "restore"].includes(action)) {
      console.error("Usage: openmates embeds versions <list|show|restore> <embed-id> [--version <n>]\n");
      printEmbedsHelp();
      process.exit(1);
    }

    if (action === "list") {
      const versions = await client.listEmbedVersions(embedId);
      if (flags.json === true) {
        printJson(versions);
      } else {
        process.stdout.write(`\n\x1b[1mEmbed versions\x1b[0m ${versions.embed_id}\n`);
        for (const version of versions.versions) {
          const marker = version.version_number === versions.current_version ? " (current)" : "";
          const date = new Date(version.created_at * 1000).toISOString();
          process.stdout.write(`  v${version.version_number}${marker}  ${date}\n`);
        }
        if (versions.readonly) process.stdout.write("\x1b[2mRead-only shared history\x1b[0m\n");
      }
      return;
    }

    const version = typeof flags.version === "string" ? parseInt(flags.version, 10) : NaN;
    if (!Number.isFinite(version) || version <= 0) {
      console.error("Missing or invalid --version <n>.");
      process.exit(1);
    }

    if (action === "show") {
      const result = await client.getEmbedVersion(embedId, version);
      if (typeof result.content !== "string") {
        throw new Error("Embed version content was not available after local reconstruction.");
      }
      if (typeof flags.output === "string") {
        writeFileSync(flags.output, result.content, "utf-8");
        if (flags.json === true) {
          printJson({ ...result, output: flags.output });
        } else {
          process.stdout.write(`Wrote ${result.embed_id} v${result.version_number} to ${flags.output}\n`);
        }
      } else if (flags.json === true) {
        printJson(result);
      } else {
        process.stdout.write(`\n\x1b[1m${result.embed_id} v${result.version_number}\x1b[0m\n`);
        process.stdout.write(`${result.content}\n`);
      }
      return;
    }

    if (flags.yes !== true) {
      await confirmOrExit(`Restore embed ${embedId} to version ${version}? This creates a new latest version. [y/N] `);
    }
    const restored = await client.restoreEmbedVersion(embedId, version);
    if (flags.json === true) {
      printJson(restored);
    } else {
      process.stdout.write(
        `Restored v${restored.restored_from_version} as new v${restored.version_number} for ${restored.embed_id}.\n`,
      );
    }
    return;
  }

  console.error(`Unknown embeds subcommand '${subcommand}'.\n`);
  printEmbedsHelp();
  process.exit(1);
}

async function handleEmbedPreviewCommand(
  client: OpenMatesClient,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const action = rest[0];
  if (!action || action === "help") {
    printEmbedsHelp();
    return;
  }

  if (action === "start") {
    const embedId = rest[1];
    const chatId = typeof flags["chat-id"] === "string" ? flags["chat-id"] : typeof flags.chat === "string" ? flags.chat : undefined;
    if (!embedId || !chatId) {
      throw new Error("Usage: openmates embeds preview start <embed-id> --chat-id <chat-id> [--wait] [--json]");
    }
    const started = await client.startApplicationPreview({
      embedId,
      chatId,
      sharedContext: typeof flags["shared-context"] === "string" ? flags["shared-context"] : undefined,
      requestedRuntime: typeof flags.runtime === "string" ? flags.runtime : undefined,
      sourceMessageId: typeof flags["source-message-id"] === "string" ? flags["source-message-id"] : undefined,
    });
    const result = flags.wait === true
      ? await waitForApplicationPreview(client, started, flags)
      : started;
    printApplicationPreviewResult(result, flags);
    return;
  }

  if (action === "status") {
    const sessionId = rest[1];
    if (!sessionId) throw new Error("Usage: openmates embeds preview status <session-id> [--json]");
    printApplicationPreviewResult(await client.getApplicationPreviewStatus(sessionId), flags);
    return;
  }

  if (action === "open") {
    const sessionId = rest[1];
    if (!sessionId) throw new Error("Usage: openmates embeds preview open <session-id> [--json]");
    printApplicationPreviewResult(await client.openApplicationPreview(sessionId), flags);
    return;
  }

  if (action === "stop") {
    const sessionId = rest[1];
    if (!sessionId) throw new Error("Usage: openmates embeds preview stop <session-id> [--json]");
    printApplicationPreviewResult(await client.stopApplicationPreview(sessionId), flags);
    return;
  }

  throw new Error(`Unknown embeds preview command '${action}'. Run 'openmates embeds --help'.`);
}

async function waitForApplicationPreview(
  client: OpenMatesClient,
  started: { session_id: string; status: string },
  flags: Record<string, string | boolean>,
): Promise<Record<string, unknown>> {
  const timeoutSeconds = parsePositiveIntegerFlag(flags["timeout-seconds"], "--timeout-seconds") ?? 120;
  const deadline = Date.now() + timeoutSeconds * 1000;
  let current: Record<string, unknown> = started as unknown as Record<string, unknown>;
  while (Date.now() < deadline) {
    const status = String(current.status ?? "");
    if (["running", "failed", "timeout", "cancelled", "stopped"].includes(status)) return current;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    current = await client.getApplicationPreviewStatus(started.session_id) as unknown as Record<string, unknown>;
  }
  throw new Error(`Application preview did not reach a terminal or running state within ${timeoutSeconds}s`);
}

function printApplicationPreviewResult(result: unknown, flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson(result);
    return;
  }
  const value = result && typeof result === "object" ? result as Record<string, unknown> : {};
  console.log(`Session: ${String(value.session_id ?? "")}`);
  console.log(`Status: ${String(value.status ?? "unknown")}`);
  if (typeof value.preview_url === "string") console.log(`Preview URL: ${value.preview_url}`);
  if (typeof value.charged_credits === "number") console.log(`Charged credits: ${value.charged_credits}`);
  if (typeof value.error === "string" && value.error) console.log(`Error: ${value.error}`);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

type SettingsInfoCommand = {
  path: string[];
  description: string;
  examples: string[];
  webPath?: string;
  reason?: string;
};

const SETTINGS_EXECUTABLE_COMMANDS: SettingsInfoCommand[] = [
  { path: ["account", "info"], description: "Show account info", examples: ["openmates settings account info --json"] },
  { path: ["account", "timezone", "set"], description: "Set account timezone", examples: ["openmates settings account timezone set Europe/Berlin"] },
  { path: ["account", "interests", "list"], description: "Show encrypted account topic interests", examples: ["openmates settings account interests list --json"] },
  { path: ["account", "interests", "set"], description: "Set encrypted account topic interests", examples: ["openmates settings account interests set software_development run_code privacy"] },
  { path: ["account", "interests", "clear"], description: "Clear encrypted account topic interests", examples: ["openmates settings account interests clear --yes"] },
  { path: ["account", "export"], description: "Start a complete Account Export V1 job", examples: ["openmates account export --output ./openmates-export.json", "openmates settings account export --domains chats,usage --json"] },
  { path: ["account", "export", "start"], description: "Start a complete Account Export V1 job", examples: ["openmates settings account export start --output ./openmates-export.json"] },
  { path: ["account", "export", "status"], description: "Show account export job status", examples: ["openmates settings account export status <export-id> --json"] },
  { path: ["account", "export", "manifest"], description: "Show account export manifest", examples: ["openmates settings account export manifest <export-id> --json"] },
  { path: ["account", "export", "chunks"], description: "List account export chunks", examples: ["openmates settings account export chunks <export-id> --json"] },
  { path: ["account", "export", "data"], description: "Fetch account export chunks", examples: ["openmates settings account export data <export-id> --json"] },
  { path: ["account", "export", "accept-partial"], description: "Accept a partial account export", examples: ["openmates settings account export accept-partial <export-id> --json"] },
  { path: ["account", "export", "cancel"], description: "Cancel an account export job", examples: ["openmates settings account export cancel <export-id> --json"] },
  { path: ["account", "import", "claude"], description: "Preview a Claude official export import", examples: ["openmates account import claude ./claude-export.zip --dry-run --json"] },
  { path: ["account", "import", "chatgpt"], description: "Preview a ChatGPT official export import", examples: ["openmates account import chatgpt ./chatgpt-export.zip --dry-run --json"] },
  { path: ["account", "import", "openmates"], description: "Preview an OpenMates Export V1 import", examples: ["openmates account import openmates ./openmates-export.zip --domain chats --dry-run --json"] },
  { path: ["account", "import", "opencode"], description: "Import a filtered OpenCode transcript export", examples: ["openmates account import opencode ./opencode-session.json --dry-run --json"] },
  { path: ["account", "import", "generic"], description: "Import strict role/content JSON as Gemini or Other", examples: ["openmates account import generic ./transcript.json --source gemini --dry-run --json"] },
  { path: ["account", "import-chat"], description: "Import a CLI chat export file", examples: ["openmates settings account import-chat ./chat.yml", "openmates settings account import-chat ./payload.json"] },
  { path: ["account", "username", "set"], description: "Change account username", examples: ["openmates settings account username set alice_123"] },
  { path: ["account", "profile-picture", "set"], description: "Upload a profile picture", examples: ["openmates settings account profile-picture set ./avatar.jpg"] },
  { path: ["account", "chats", "stats"], description: "Show chat statistics", examples: ["openmates settings account chats stats"] },
  { path: ["account", "delete", "preview"], description: "Preview account deletion impact", examples: ["openmates settings account delete preview"] },
  { path: ["account", "delete"], description: "Delete your account with email code plus 2FA when configured", examples: ["openmates settings account delete --yes"] },
  { path: ["account", "storage", "overview"], description: "Show storage overview", examples: ["openmates settings account storage overview"] },
  { path: ["account", "storage", "files"], description: "List stored files", examples: ["openmates settings account storage files --category images"] },
  { path: ["account", "storage", "delete"], description: "Delete one stored file by file ID", examples: ["openmates settings account storage delete <file-id> --yes"] },
  { path: ["interface", "language", "set"], description: "Set interface language", examples: ["openmates settings interface language set en"] },
  { path: ["interface", "dark-mode", "set"], description: "Set dark mode on or off", examples: ["openmates settings interface dark-mode set on"] },
  { path: ["interface", "font", "set"], description: "Set interface font", examples: ["openmates settings interface font set lexend"] },
  { path: ["ai", "models", "set-defaults"], description: "Set default AI models", examples: ["openmates settings ai models set-defaults --simple mistral/mistral-small-latest --complex auto --most-demanding google/gemini-3.7-flash-high", "openmates settings ai models set-defaults --simple auto --complex auto --most-demanding auto"] },
  { path: ["privacy", "auto-delete", "chats", "set"], description: "Set chat auto-deletion period", examples: ["openmates settings privacy auto-delete chats set 90d"] },
  { path: ["privacy", "debug-logs", "share"], description: "Create a debug log sharing session", examples: ["openmates settings privacy debug-logs share --duration 1h --confirm"] },
  { path: ["billing", "overview"], description: "Show billing overview", examples: ["openmates settings billing overview"] },
  { path: ["billing", "usage"], description: "Show usage history", examples: ["openmates settings billing usage --json"] },
  { path: ["billing", "usage", "overview"], description: "Show fast usage overview rollups", examples: ["openmates settings billing usage overview --granularity weekly --json"] },
  { path: ["billing", "usage", "details"], description: "Show detailed usage entries", examples: ["openmates settings billing usage details --type chat --identifier <chat-id> --month 2026-08 --json"] },
  { path: ["billing", "usage", "chat-total"], description: "Show total credits used by a chat", examples: ["openmates settings billing usage chat-total --chat-id <chat-id> --json"] },
  { path: ["billing", "usage", "summaries"], description: "Show usage summaries", examples: ["openmates settings billing usage summaries"] },
  { path: ["billing", "usage", "daily"], description: "Show daily usage overview", examples: ["openmates settings billing usage daily"] },
  { path: ["billing", "usage", "export"], description: "Export usage data", examples: ["openmates settings billing usage export --json"] },
  { path: ["billing", "buy-credits", "bank-transfer"], description: "Buy credits by SEPA bank transfer", examples: ["openmates settings billing buy-credits bank-transfer --credits 110000"] },
  { path: ["billing", "address", "show"], description: "Show your optional buyer address", examples: ["openmates settings billing address show --json"] },
  { path: ["billing", "address", "set"], description: "Save your optional buyer address", examples: ["openmates settings billing address set --billing-address-file ./address.json"] },
  { path: ["billing", "address", "clear"], description: "Clear your optional buyer address", examples: ["openmates settings billing address clear"] },
  { path: ["billing", "bank-transfer", "status"], description: "Show bank-transfer order status", examples: ["openmates settings billing bank-transfer status <order-id>"] },
  { path: ["billing", "bank-transfer", "list"], description: "List pending bank-transfer orders", examples: ["openmates settings billing bank-transfer list"] },
  { path: ["billing", "invoices", "list"], description: "List invoices", examples: ["openmates settings billing invoices list --json"] },
  { path: ["billing", "invoices", "download"], description: "Download an invoice PDF", examples: ["openmates settings billing invoices download <invoice-id> --output ./invoices"] },
  { path: ["billing", "invoices", "credit-note"], description: "Download a credit note PDF", examples: ["openmates settings billing invoices credit-note <invoice-id> --output ./invoices"] },
  { path: ["billing", "invoices", "refund"], description: "Request a refund for an invoice", examples: ["openmates settings billing invoices refund <invoice-id> --yes"] },
  { path: ["billing", "gift-card", "redeem"], description: "Redeem a gift card", examples: ["openmates settings billing gift-card redeem ABCD-1234"] },
  { path: ["billing", "gift-card", "list"], description: "List redeemed gift cards", examples: ["openmates settings billing gift-card list"] },
  { path: ["billing", "gift-card", "buy", "bank-transfer"], description: "Buy a gift card by SEPA bank transfer", examples: ["openmates settings billing gift-card buy bank-transfer --credits 21000"] },
  { path: ["billing", "gift-card", "purchase-status"], description: "Show gift-card bank-transfer purchase status", examples: ["openmates settings billing gift-card purchase-status <order-id>"] },
  { path: ["billing", "gift-card", "purchased"], description: "List purchased unused gift cards", examples: ["openmates settings billing gift-card purchased"] },
  { path: ["billing", "auto-topup", "low-balance", "set"], description: "Configure low-balance auto top-up", examples: ["openmates settings billing auto-topup low-balance set --enabled true --amount 1000 --currency eur --email you@example.com"] },
  { path: ["notifications", "status"], description: "Show notification settings", examples: ["openmates settings notifications status --json"] },
  { path: ["notifications", "email", "get"], description: "Show current email notification settings", examples: ["openmates settings notifications email get --json"] },
  { path: ["notifications", "list"], description: "List recent notification events", examples: ["openmates settings notifications list --limit 20 --json"] },
  { path: ["notifications", "stream"], description: "Stream notification events with SSE", examples: ["openmates settings notifications stream", "openmates settings notifications stream --count 1 --json"] },
  { path: ["notifications", "email", "set"], description: "Configure email notifications", examples: ["openmates settings notifications email set --enabled true --ai-responses true --workflow-runs true --include-content false"] },
  { path: ["notifications", "backup", "set"], description: "Configure backup reminder emails", examples: ["openmates settings notifications backup set --enabled true --interval 30"] },
  { path: ["reminders", "list"], description: "List active reminders", examples: ["openmates settings reminders list"] },
  { path: ["reminders", "update"], description: "Update a reminder", examples: ["openmates settings reminders update <id> --enabled false"] },
  { path: ["reminders", "delete"], description: "Delete a reminder", examples: ["openmates settings reminders delete <id> --yes"] },
  { path: ["developers", "api-keys", "list"], description: "List API keys", examples: ["openmates settings developers api-keys list"] },
  { path: ["developers", "api-keys", "create"], description: "Create an API key and reveal it once", examples: ["openmates settings developers api-keys create sdk-test --yes"] },
  { path: ["developers", "api-keys", "revoke"], description: "Revoke an API key", examples: ["openmates settings developers api-keys revoke <key-id> --yes"] },
  { path: ["report-issue", "create"], description: "Report an issue", examples: ["openmates settings report-issue create --title \"Bug\" --body \"What happened\""] },
  { path: ["report-issue", "status"], description: "Show issue status", examples: ["openmates settings report-issue status <issue-id>"] },
  { path: ["mates", "list"], description: "List available mates", examples: ["openmates settings mates list"] },
  { path: ["mates", "info"], description: "Show mate details", examples: ["openmates settings mates info software_development"] },
  { path: ["mates", "consent"], description: "Record mate settings consent", examples: ["openmates settings mates consent --yes"] },
  { path: ["newsletter", "categories"], description: "Show newsletter category preferences", examples: ["openmates settings newsletter categories"] },
  { path: ["newsletter", "categories", "set"], description: "Set newsletter category preferences", examples: ["openmates settings newsletter categories set --updates true --tips true --daily false"] },
  { path: ["newsletter", "subscribe"], description: "Subscribe an email to the newsletter", examples: ["openmates settings newsletter subscribe you@example.com --language en"] },
  { path: ["newsletter", "confirm"], description: "Confirm newsletter subscription token", examples: ["openmates settings newsletter confirm <token>"] },
  { path: ["newsletter", "unsubscribe"], description: "Unsubscribe with newsletter token", examples: ["openmates settings newsletter unsubscribe <token>"] },
  { path: ["memories"], description: "List or delete Memories (typed app memories were replaced; create in the web app under Settings > Memories)", examples: ["openmates settings memories list", "openmates settings memories delete --id <entry-id>"] },
];

const SETTINGS_INFO_COMMANDS: SettingsInfoCommand[] = [
  { path: ["account", "email"], description: "Email changes are web-only", webPath: "account/email", reason: "Email changes require a guided identity verification flow.", examples: ["openmates settings account email"] },
  { path: ["security"], description: "Security settings are web-only", webPath: "account/security", reason: "Security settings require browser APIs or high-risk reauthentication.", examples: ["openmates settings security"] },
  { path: ["security", "passkeys"], description: "Passkeys are web-only", webPath: "account/security/passkeys", reason: "Passkeys require WebAuthn browser APIs.", examples: ["openmates settings security passkeys"] },
  { path: ["security", "password"], description: "Password changes are web-only", webPath: "account/security/password", reason: "The CLI never asks for account credentials.", examples: ["openmates settings security password"] },
  { path: ["security", "2fa"], description: "2FA setup and changes are web-only", webPath: "account/security/2fa", reason: "2FA setup requires a guided browser verification flow.", examples: ["openmates settings security 2fa"] },
  { path: ["security", "recovery-key"], description: "Recovery key settings are web-only", webPath: "account/security/recovery-key", reason: "Recovery keys are a high-risk account recovery surface.", examples: ["openmates settings security recovery-key"] },
  { path: ["security", "sessions"], description: "Session management is web-only", webPath: "account/security/sessions", reason: "The CLI is a paired restricted session; approval and revocation stay in the browser.", examples: ["openmates settings security sessions"] },
  { path: ["billing", "buy-credits"], description: "Credit purchase is web-only", webPath: "billing/buy-credits", reason: "Payment checkout must use the browser/payment provider UI.", examples: ["openmates settings billing buy-credits"] },
  { path: ["billing", "gift-card", "buy"], description: "Gift card purchase is web-only", webPath: "billing/gift-cards/buy", reason: "Payment checkout must use the browser/payment provider UI.", examples: ["openmates settings billing gift-card buy"] },
  { path: ["billing", "auto-topup", "monthly"], description: "Monthly auto top-up is web-only for now", webPath: "billing/auto-topup/monthly", reason: "Recurring payment setup needs a payment-flow audit before CLI support.", examples: ["openmates settings billing auto-topup monthly"] },
  { path: ["privacy", "personal-data"], description: "Personal data management is not CLI-ready yet", webPath: "privacy/hide-personal-data", reason: "The CLI needs a dedicated encrypted personal-data UX before exposing writes.", examples: ["openmates settings privacy personal-data"] },
  { path: ["shared", "tip"], description: "Tips are web-only", webPath: "shared/tip", reason: "Payment checkout must use the browser/payment provider UI.", examples: ["openmates settings shared tip"] },
  { path: ["developers", "devices"], description: "Developer devices are web-only", webPath: "developers/devices", reason: "Device approvals and revocations are sensitive.", examples: ["openmates settings developers devices"] },
  { path: ["developers", "webhooks"], description: "Developer webhooks are not CLI-ready yet", webPath: "developers/webhooks", reason: "Webhook CRUD needs a backend/API audit before CLI support.", examples: ["openmates settings developers webhooks"] },
  { path: ["support"], description: "Support payments are web-only", webPath: "support", reason: "Payment flows must use the browser/payment provider UI.", examples: ["openmates settings support"] },
  { path: ["incognito", "info"], description: "Explain incognito mode", reason: "Incognito chats are sent without saving chat history. The CLI stores no incognito transcript.", examples: ["openmates chats incognito \"Private question\""] },
  { path: ["server"], description: "Server admin settings are web/admin-only", webPath: "server", reason: "Use `openmates server --help` for self-hosted terminal server management.", examples: ["openmates server status"] },
];

function matches(actual: string[], expected: string[]): boolean {
  return expected.every((part, index) => actual[index] === part);
}

function findSettingsInfoCommand(tokens: string[]): SettingsInfoCommand | null {
  const all = [...SETTINGS_INFO_COMMANDS, ...SETTINGS_EXECUTABLE_COMMANDS];
  return all
    .sort((a, b) => b.path.length - a.path.length)
    .find((command) => matches(tokens, command.path)) ?? null;
}

async function printSettingsResult(
  resultPromise: Promise<unknown>,
  flags: Record<string, string | boolean>,
): Promise<void> {
  const result = await resultPromise;
  if (flags.json === true) {
    printJson(result);
  } else {
    printGenericObject(result);
  }
}

function parseCsvFlag(value: string | boolean | undefined): string[] | undefined {
  if (typeof value !== "string") return undefined;
  const items = value.split(",").map((item) => item.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

async function runAccountExport(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
): Promise<Record<string, unknown>> {
  const filters = typeof flags.filters === "string"
    ? parseJsonFlag<Record<string, unknown>>(flags.filters, "--filters")
    : {};
  const started = await client.startAccountExport({
    domains: parseCsvFlag(flags.domains),
    filters,
    format: flags.format === "directory" ? "directory" : "zip",
    includeAdvancedMetadata: flags["include-advanced-metadata"] === true,
  });
  const exportRecord = started.export as Record<string, unknown>;
  const exportId = String(exportRecord.export_id ?? "");
  const [manifest, chunks] = await Promise.all([
    client.getAccountExportManifest(exportId),
    client.listAccountExportChunks(exportId),
  ]);
  const downloadedChunks: Array<Record<string, unknown>> = [];
  try {
    for (const chunk of chunks.chunks) {
      const chunkId = String(chunk.chunk_id ?? "");
      const downloaded = chunkId ? await client.getAccountExportChunk(exportId, chunkId) : chunk;
      assertAccountExportPayloadSafe(downloaded);
      downloadedChunks.push(downloaded);
    }
  } catch (error) {
    await client.cancelAccountExport(exportId).catch(() => undefined);
    throw error;
  }

  let completed = await client.completeAccountExport(exportId);
  const completedStatus = String((completed.export as Record<string, unknown>).status ?? "");
  if (completedStatus === "partial") {
    if (flags["accept-partial"] !== true) {
      throw new Error(`Account export ${exportId} is partial. Re-run with --accept-partial to accept it, or inspect/cancel the job first.`);
    }
    completed = await client.acceptPartialAccountExport(exportId);
  }

  const bundle = {
    export: completed.export,
    manifest: sanitizeAccountExportManifest(manifest.manifest),
    chunks: downloadedChunks,
  };
  const archive = await writeAccountExportArchive(bundle, flags);
  return { ...bundle, archive };
}

function printAccountExportBundle(
  bundle: Record<string, unknown>,
  flags: Record<string, string | boolean>,
): void {
  if (flags.json === true) {
    printJson(bundle);
    return;
  }
  const exportRecord = bundle.export && typeof bundle.export === "object" ? bundle.export as Record<string, unknown> : {};
  const archive = bundle.archive && typeof bundle.archive === "object" ? bundle.archive as Record<string, unknown> : {};
  process.stdout.write(`Account export ${String(exportRecord.export_id ?? "")} ${String(exportRecord.status ?? "unknown")}\n`);
  if (typeof archive.output === "string") process.stdout.write(`Wrote ${archive.output}\n`);
}

type AccountImportCliParser = "claude" | "chatgpt" | "openmates" | "opencode" | "generic";

const ACCOUNT_IMPORT_SOURCES = new Set<AccountImportSource>(["openmates", "chatgpt", "claude", "gemini", "opencode", "other"]);

async function parseAccountImportFile(parserFormat: AccountImportCliParser, file: string, flags: Record<string, string | boolean> = {}): Promise<ParsedAccountImport> {
  const { readFile } = await import("node:fs/promises");
  const payload = await readFile(file);
  const requestedSource = typeof flags.source === "string" ? flags.source : parserFormat;
  if (!ACCOUNT_IMPORT_SOURCES.has(requestedSource as AccountImportSource)) throw new Error(`Unsupported account import source: ${requestedSource}`);
  const selectedSource = requestedSource as AccountImportSource;
  if (parserFormat === "generic") {
    if (selectedSource !== "gemini" && selectedSource !== "other") throw new Error("Generic account import requires --source gemini or --source other.");
    return parseGenericImportBuffer(payload, basename(file), selectedSource);
  }
  if (parserFormat === "claude") return parseClaudeImportBuffer(payload, basename(file), selectedSource);
  if (parserFormat === "chatgpt") return parseChatGPTImportBuffer(payload, basename(file), selectedSource);
  if (parserFormat === "opencode") return parseOpenCodeImportBuffer(payload, basename(file), selectedSource);
  return parseOpenMatesImportBuffer(payload, basename(file), typeof flags.password === "string" ? flags.password : undefined, selectedSource);
}

async function runAccountImport(
  client: OpenMatesClient,
  parserFormat: AccountImportCliParser,
  file: string,
  flags: Record<string, string | boolean>,
): Promise<Record<string, unknown>> {
  if (parserFormat === "generic" && typeof flags.source !== "string") throw new Error("Generic account import requires --source gemini or --source other.");
  const parsed = await parseAccountImportFile(parserFormat, file, flags);
  if (parserFormat === "openmates" && flags.domain !== undefined && flags.domain !== "chats") {
    throw new Error("Account Import V1 only supports --domain chats for OpenMates archives.");
  }
  const preview = await client.previewAccountImport({
    source: parsed.source,
    parserFormat: parsed.parserFormat,
    chatCount: parsed.chats.length,
    sourceFingerprints: parsed.chats.map((chat) => chat.source_fingerprint),
    estimatedTokensByChat: parsed.chats.map((chat) => Math.ceil(chat.messages.reduce((total, message) => total + message.content.length, 0) / 4)),
  });
  const defaultSelectionCount = typeof preview.default_selection_count === "number" ? preview.default_selection_count : 0;
  const maxBatchCount = typeof preview.max_batch_count === "number" ? preview.max_batch_count : defaultSelectionCount;
  const selectedCount = flags.select === "all"
    ? Math.min(parsed.chats.length, maxBatchCount)
    : Math.min(defaultSelectionCount, parsed.chats.length, maxBatchCount);
  const result = {
    source: parsed.source,
    parser_format: parsed.parserFormat,
    parsed: {
      chat_count: parsed.chats.length,
      selected_count: selectedCount,
      skipped_domains: parsed.skippedDomains,
      source_fingerprints: parsed.chats.map((chat) => chat.source_fingerprint),
    },
    preview,
  };
  if (flags["dry-run"] === true) return result;
  if (preview.can_import === false) {
    throw new Error(`Account import blocked: ${String(preview.reason ?? "unknown")}`);
  }
  if (selectedCount <= 0) {
    throw new Error("No chats are selected for import.");
  }
  if (flags.yes !== true) {
    await confirmOrExit(`Import ${selectedCount} chat(s) into new encrypted OpenMates chats? [y/N] `);
  }
  const importId = typeof preview.import_id === "string" ? preview.import_id : randomUUID();
  const selectedChats = parsed.chats.slice(0, selectedCount);
  const selectedFingerprints = selectedChats.map((chat) => chat.source_fingerprint);
  const confirmation = await client.confirmAccountImport(importId, selectedFingerprints);
  const initialStatus = await client.getAccountImportStatus(importId);
  if (Number(initialStatus.last_scan_sequence ?? -1) !== -1 || Number(initialStatus.last_compression_sequence ?? -1) !== -1) {
    throw new Error("Resuming this import requires the client-held sanitized batch state.");
  }
  const batches = buildAccountImportMessageBatches(selectedChats);
  const sanitizedChats = selectedChats.map((chat) => ({ ...chat, messages: [] as typeof chat.messages }));
  const sanitizedBatches: Array<{ messages: typeof selectedChats[number]["messages"]; scanSequence: number; sourceFingerprint: string; chatIndex: number }> = [];
  const scanBatches = [];
  const compressionBatches = [];
  for (let sequence = 0; sequence < batches.length; sequence++) {
    const batch = batches[sequence];
    const finalBatch = sequence === batches.length - 1;
    const scanned = await client.scanAccountImport(importId, {
      batchId: batch.batchId,
      sequence,
      finalBatch,
      chats: [batch.chat as unknown as Record<string, unknown>],
    });
    if (scanned.status !== "acknowledged" || scanned.sequence !== sequence || scanned.batch_id !== batch.batchId || !Array.isArray(scanned.chats)) throw new Error("Account import scan batch was not acknowledged at the expected cursor.");
    scanBatches.push(scanned);
    const sanitizedChat = scanned.chats[0] as unknown as typeof selectedChats[number] | undefined;
    if (!sanitizedChat) throw new Error("Account import scan acknowledgement omitted the sanitized chat.");
    sanitizedChats[batch.chatIndex].messages.push(...sanitizedChat.messages);
    sanitizedBatches.push({ messages: sanitizedChat.messages, scanSequence: sequence, sourceFingerprint: batch.sourceFingerprint, chatIndex: batch.chatIndex });
  }
  const postScanStatus = await client.getAccountImportStatus(importId);
  if (Number(postScanStatus.last_scan_sequence) !== batches.length - 1) throw new Error("Account import scan status cursor did not advance as expected.");
  const summaries = new Map<string, string>();
  for (let sequence = 0; sequence < sanitizedBatches.length; sequence++) {
    const batch = sanitizedBatches[sequence];
    const finalBatch = sanitizedBatches[sequence + 1]?.sourceFingerprint !== batch.sourceFingerprint;
    const compressed = await client.compressAccountImport(importId, {
      batchId: `compress-${batch.sourceFingerprint.slice(0, 16)}-${batches[sequence].chunkIndex}`,
      sequence,
      finalBatch,
      scanSequence: batch.scanSequence,
      sourceFingerprint: batch.sourceFingerprint,
      sanitizedMessages: batch.messages as unknown as Array<Record<string, unknown>>,
      priorSummary: summaries.get(batch.sourceFingerprint),
    });
    if (compressed.status !== "acknowledged" || compressed.sequence !== sequence) throw new Error("Account import compression batch was not acknowledged at the expected cursor.");
    compressionBatches.push(compressed);
    if (typeof compressed.summary === "string" && compressed.summary.trim()) summaries.set(batch.sourceFingerprint, compressed.summary);
  }
  const postCompressionStatus = await client.getAccountImportStatus(importId);
  if (Number(postCompressionStatus.last_compression_sequence) !== sanitizedBatches.length - 1) throw new Error("Account import compression status cursor did not advance as expected.");
  const persistedChats = sanitizedChats.map((chat) => appendCompressionSummary(chat, summaries.get(chat.source_fingerprint)));
  const persisted = await client.persistEncryptedAccountImport(importId, persistedChats);
  const complete = await client.completeAccountImport(importId, {
    importedChatIds: Array.isArray(persisted.imported_chat_ids) ? persisted.imported_chat_ids : [],
    sourceFingerprints: persistedChats.map((chat) => chat.source_fingerprint),
    encryptedRecordCounts: persisted.encrypted_record_counts ?? { chats: 0, messages: 0 },
    clientFailures: persisted.failures ?? [],
  });
  return { ...result, import_id: importId, confirmation, initial_status: initialStatus, post_scan_status: postScanStatus, scan: scanBatches.at(-1), scan_batches: scanBatches, compression: compressionBatches.at(-1), compression_batches: compressionBatches, post_compression_status: postCompressionStatus, persistence: persisted, complete };
}

function printAccountImportPreview(result: Record<string, unknown>, flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson(result);
    return;
  }
  const parsed = result.parsed && typeof result.parsed === "object" ? result.parsed as Record<string, unknown> : {};
  const preview = result.preview && typeof result.preview === "object" ? result.preview as Record<string, unknown> : {};
  process.stdout.write(`Account import preview (${String(result.source)}): ${String(parsed.chat_count ?? 0)} chat(s) parsed\n`);
  process.stdout.write(`Default selection: ${String(preview.default_selection_count ?? 0)} / max ${String(preview.max_batch_count ?? 0)}\n`);
  if (Array.isArray(parsed.skipped_domains) && parsed.skipped_domains.length > 0) {
    process.stdout.write(`Skipped unsupported domains: ${parsed.skipped_domains.join(", ")}\n`);
  }
  if (Array.isArray(preview.duplicate_fingerprints) && preview.duplicate_fingerprints.length > 0) {
    process.stdout.write(`Duplicate warnings: ${preview.duplicate_fingerprints.length}\n`);
  }
  if (preview.can_import === false) process.stdout.write(`Import blocked: ${String(preview.reason ?? "unknown")}\n`);
}

function printApiKeyList(
  result: ApiKeyListResult,
  flags: Record<string, string | boolean>,
): void {
  if (flags.json === true) {
    printJson(result);
    return;
  }
  if (result.api_keys.length === 0) {
    process.stdout.write("No API keys found.\n");
    return;
  }
  for (const key of result.api_keys) {
    const name = String(key.name || "Unnamed API key");
    const id = String(key.id || "unknown");
    const prefix = String(key.key_prefix || "sk-api-...");
    const access = key.full_access === false ? "Restricted access" : "Full access";
    const pendingCount = typeof key.pending_device_count === "number" ? key.pending_device_count : 0;
    process.stdout.write(`${name} (${id})\n`);
    process.stdout.write(`  Prefix: ${prefix}\n`);
    process.stdout.write(`  Access: ${access}\n`);
    process.stdout.write(`  Created: ${formatCliDateTime(key.created_at)}\n`);
    process.stdout.write(`  Last used: ${formatCliDateTime(key.last_used_at, "Never used")}\n`);
    process.stdout.write(`  Credit limit: ${formatCliCreditLimit(key.credit_limit)}\n`);
    if (pendingCount > 0) {
      process.stdout.write(`  Confirm device: ${pendingCount} pending request${pendingCount === 1 ? "" : "s"}\n`);
    }
  }
}

function formatCliDateTime(value: unknown, emptyLabel = "Unknown"): string {
  if (typeof value !== "string" || !value) return emptyLabel;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}

function formatCliCreditLimit(value: unknown): string {
  if (!value || typeof value !== "object") return "Unlimited credits";
  const limit = value as { credits?: unknown; period?: unknown };
  if (typeof limit.credits !== "number" || typeof limit.period !== "string") return "Unlimited credits";
  return `${limit.credits} credits / ${limit.period}`;
}

async function printSettingsMutationResult(
  resultPromise: Promise<unknown>,
  flags: Record<string, string | boolean>,
): Promise<void> {
  const result = await resultPromise;
  if (flags.json === true) {
    printJson(result);
    return;
  }
  process.stdout.write("\x1b[32m✓\x1b[0m Settings updated\n");
  if (result && typeof result === "object") printGenericObject(result);
}

function printTopicPreferences(
  preferences: TopicPreferencesPayload | null,
  flags: Record<string, string | boolean>,
  successLabel?: string,
): void {
  const payload = preferences ?? {
    version: 1,
    selectedTagIds: [],
    updatedAt: null,
  };
  const result = {
    ...payload,
    availableTagIds: INTEREST_TAG_IDS,
  };

  if (flags.json === true) {
    printJson(result);
    return;
  }

  if (successLabel) {
    process.stdout.write(`\x1b[32m✓\x1b[0m ${successLabel}\n`);
  }
  const selected = result.selectedTagIds.length > 0
    ? result.selectedTagIds.join(", ")
    : "none";
  process.stdout.write(`Selected interests: ${selected}\n`);
  process.stdout.write(`Available interests: ${INTEREST_TAG_IDS.join(", ")}\n`);
}

function printReportIssueCreateResult(result: unknown, flags: Record<string, string | boolean>): void {
  if (flags.json === true) {
    printJson(result);
    return;
  }

  process.stdout.write("\x1b[32m✓\x1b[0m Issue reported\n");
  const obj = result && typeof result === "object" ? result as Record<string, unknown> : {};
  const issueId = typeof obj.issue_id === "string" ? obj.issue_id : "";
  const shortIssueId = typeof obj.short_issue_id === "string" ? obj.short_issue_id : "";
  if (shortIssueId || issueId) {
    console.log(`Issue reference: ${shortIssueId || issueId}`);
  }
  if (issueId && shortIssueId && issueId !== shortIssueId) {
    console.log(`Internal issue ID: ${issueId}`);
  }
  if (typeof obj.message === "string") {
    console.log(obj.message);
  }
}

function addQueryParam(
  params: URLSearchParams,
  key: string,
  value: string | boolean | undefined,
): void {
  if (typeof value === "string" && value.length > 0) params.set(key, value);
}

function parseOnOff(value: string | undefined, label: string): boolean {
  if (value === "on" || value === "true" || value === "1") return true;
  if (value === "off" || value === "false" || value === "0") return false;
  throw new Error(`Invalid ${label} value '${value ?? ""}'. Use on/off or true/false.`);
}

function parseModelDefaultFlag(value: string | boolean, flag: string): string | null {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing value for ${flag}. Use a provider/model-id or auto.`);
  }
  if (value === "auto" || value === "null") return null;
  return value;
}

function parseRequiredNumber(value: string | boolean | undefined, flag: string): number {
  if (typeof value !== "string") throw new Error(`Missing ${flag}.`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${flag}: ${value}`);
  return parsed;
}

function parseOptionalQueryNumber(value: string | boolean | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  return parseRequiredNumber(value, flag);
}

function parseUsageOverviewGranularity(value: string | boolean | undefined): "daily" | "weekly" | "monthly" {
  if (value === undefined) return "daily";
  if (value === "daily" || value === "weekly" || value === "monthly") return value;
  throw new Error("Invalid --granularity. Use daily, weekly, or monthly.");
}

function parseOptionalNumber(value: string | boolean | undefined, fallback: number, flag: string): number {
  if (value === undefined) return fallback;
  return parseRequiredNumber(value, flag);
}

function parseOptionalBoolean(
  value: string | boolean | undefined,
  fallback: boolean,
  label: string,
): boolean {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  return parseOnOff(value, label);
}

function parseDataOrFlags(
  flags: Record<string, string | boolean>,
  booleanFlags: string[],
): Record<string, unknown> {
  if (typeof flags.data === "string") return JSON.parse(flags.data) as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  for (const key of booleanFlags) {
    if (flags[key] !== undefined) body[key] = parseOnOff(String(flags[key]), key);
  }
  if (Object.keys(body).length === 0) throw new Error("Provide --data '<json>' or a supported flag.");
  return body;
}

function parseChatImportPayload(raw: string): { chats: Array<Record<string, unknown>> } {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Import file is empty.");

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) return { chats: parsed as Array<Record<string, unknown>> };
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).chats)) {
      return parsed as { chats: Array<Record<string, unknown>> };
    }
    if (parsed && typeof parsed === "object") {
      const object = parsed as Record<string, unknown>;
      if (object.chat || object.messages) return { chats: [normalizeImportedChat(object)] };
    }
    throw new Error("JSON import must contain a chats array, a chat object, or messages.");
  }

  return { chats: [parseCliExportYaml(trimmed)] };
}

function normalizeImportedChat(source: Record<string, unknown>): Record<string, unknown> {
  const chat = source.chat && typeof source.chat === "object"
    ? source.chat as Record<string, unknown>
    : source;
  const messages = Array.isArray(source.messages) ? source.messages : [];
  return {
    title: chat.title ?? null,
    draft: chat.draft ?? null,
    summary: chat.summary ?? null,
    messages: messages.map((message) => normalizeImportedMessage(message as Record<string, unknown>)),
  };
}

function normalizeImportedMessage(message: Record<string, unknown>): Record<string, unknown> {
  return {
    role: message.role,
    content: message.content,
    completed_at: message.completed_at ?? message.timestamp ?? null,
    assistant_category: message.assistant_category ?? null,
    thinking: message.thinking ?? null,
    has_thinking: message.has_thinking ?? null,
    thinking_tokens: message.thinking_tokens ?? null,
  };
}

function parseCliExportYaml(raw: string): Record<string, unknown> {
  const chat: Record<string, unknown> = {};
  const messages: Array<Record<string, unknown>> = [];
  const lines = raw.split("\n");
  let section: "chat" | "messages" | null = null;
  let currentMessage: Record<string, unknown> | null = null;
  const multilineState: {
    current: { target: Record<string, unknown>; key: string; indent: number } | null;
  } = { current: null };

  const setValue = (target: Record<string, unknown>, key: string, value: string, indent: number) => {
    if (value === "|") {
      target[key] = "";
      multilineState.current = { target, key, indent: indent + 2 };
      return;
    }
    target[key] = parseYamlScalar(value);
  };

  for (const line of lines) {
    const indent = line.match(/^ */)?.[0].length ?? 0;
    const trimmed = line.trimEnd();
    if (!trimmed.trim()) continue;

    if (multilineState.current) {
      if (indent >= multilineState.current.indent) {
        const previous = String(multilineState.current.target[multilineState.current.key] ?? "");
        const nextLine = line.slice(multilineState.current.indent);
        multilineState.current.target[multilineState.current.key] = previous ? `${previous}\n${nextLine}` : nextLine;
        continue;
      }
      multilineState.current = null;
    }

    if (trimmed === "chat:") {
      section = "chat";
      currentMessage = null;
      continue;
    }
    if (trimmed === "messages:") {
      section = "messages";
      currentMessage = null;
      continue;
    }
    if (section === "messages" && trimmed.trim() === "-") {
      currentMessage = {};
      messages.push(currentMessage);
      continue;
    }

    const match = /^\s*([\w-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (section === "chat") setValue(chat, key, value, indent);
    if (section === "messages" && currentMessage) setValue(currentMessage, key, value, indent);
  }

  if (messages.length === 0) throw new Error("Import YAML did not contain any messages.");
  return normalizeImportedChat({ chat, messages });
}

function parseYamlScalar(value: string): unknown {
  const trimmed = value.trim();
  if (trimmed === "null") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

async function saveDownloadedDocument(
  document: { filename: string; data: Uint8Array },
  output: string | boolean | undefined,
): Promise<string> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { join, basename, dirname } = await import("node:path");
  const target = typeof output === "string" ? output : ".";
  const filename = basename(document.filename || "document.pdf");
  const filePath = target.endsWith(".pdf") ? target : join(target, filename);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, document.data);
  return filePath;
}

function printMates(json: boolean): void {
  const mates = Object.entries(MATE_NAMES).map(([id, name]) => ({ id, name, mention: `@mate:${id}` }));
  if (json) {
    printJson(mates);
    return;
  }
  header("Mates");
  for (const mate of mates) console.log(`${mate.id.padEnd(28)} ${mate.name.padEnd(10)} ${mate.mention}`);
}

function printMateInfo(mateId: string, json: boolean): void {
  const name = MATE_NAMES[mateId];
  if (!name) throw new Error(`Unknown mate '${mateId}'. Run 'openmates settings mates list'.`);
  const data = { id: mateId, name, mention: `@mate:${mateId}` };
  if (json) {
    printJson(data);
    return;
  }
  header(`${name} (${mateId})`);
  console.log(`Mention: ${data.mention}`);
  console.log(`Use: openmates chats send "${data.mention} <message>"`);
}

async function confirmOrExit(question: string): Promise<void> {
  const rl = await import("node:readline");
  const iface = rl.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => iface.question(question, resolve));
  iface.close();
  if (answer.trim().toLowerCase() !== "y") {
    console.log("Aborted.");
    process.exit(0);
  }
}

async function promptLine(question: string): Promise<string> {
  const rl = await import("node:readline");
  const iface = rl.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => iface.question(question, resolve));
  iface.close();
  return answer.trim();
}

async function promptSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return promptLine(question);
  }
  return new Promise<string>((resolve) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    let value = "";
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    const onData = (chunk: Buffer) => {
      const char = chunk.toString("utf8");
      if (char === "\r" || char === "\n") {
        stdin.off("data", onData);
        stdin.setRawMode(wasRaw);
        process.stdout.write("\n");
        resolve(value);
        return;
      }
      if (char === "\u0003") {
        stdin.off("data", onData);
        stdin.setRawMode(wasRaw);
        process.stdout.write("\n");
        process.exit(130);
      }
      if (char === "\u007f" || char === "\b") {
        value = value.slice(0, -1);
        return;
      }
      value += char;
    };
    stdin.on("data", onData);
  });
}

async function handleConnectedAccounts(
  client: OpenMatesClient,
  subcommand: string | undefined,
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printConnectedAccountsHelp();
    return;
  }
  if (typeof flags.team === "string") {
    throw new Error("Team connected accounts are not supported yet. Use personal connected accounts or retry after Teams connected-account support ships.");
  }
  if (subcommand !== "import") {
    throw new Error(`Unknown connected-accounts command '${subcommand}'. Run 'openmates connected-accounts --help'.`);
  }
  if (flags.passcode !== undefined) {
    throw new Error("Connected account import passcodes must be entered through the hidden prompt, not a command-line flag.");
  }
  const payload = typeof flags.payload === "string" ? flags.payload.trim() : "";
  if (!payload) {
    throw new Error("Missing --payload. Paste the command generated by connected account settings.");
  }
  if (!client.hasSession()) {
    throw new Error("Not logged in. Run `openmates login` before importing a connected account.");
  }
  const passcode = await promptSecret("Connected account import passcode: ");
  const result = await client.importConnectedAccountFromCliPayload({
    encryptedPayload: payload,
    passcode,
  });
  if (flags.json === true) {
    printJson({
      id: result.id,
      provider_id: result.providerId,
      app_id: result.appId,
      validation: result.validation,
    });
    return;
  }
  console.log("Connected account imported.");
  console.log(`Provider: ${result.providerId}`);
  console.log(`App: ${result.appId}`);
  console.log("Validation: harmless read succeeded");
}

async function handleFinance(
  client: OpenMatesClient,
  subcommand: string | undefined,
  _rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printFinanceHelp();
    return;
  }
  if (subcommand !== "check-accounts" && subcommand !== "check_accounts") {
    throw new Error(`Unknown finance command '${subcommand}'. Run 'openmates finance --help'.`);
  }
  if (!client.hasSession()) {
    throw new Error("Not logged in. Run `openmates login` before checking connected Finance accounts.");
  }

  const csvStatements = readFinanceCsvStatements(flags);
  let connectedAccount: DecryptedConnectedAccountForSkill | null = null;
  if (flags["csv-only"] !== true) {
    try {
      connectedAccount = await client.decryptConnectedAccountForSkill({
        accountId: stringFlag(flags, "connected-account"),
        appId: "finance",
        providerId: "revolut_business",
      });
    } catch (error) {
      if (csvStatements.length === 0 || stringFlag(flags, "connected-account")) throw error;
    }
  }

  if (!connectedAccount && csvStatements.length === 0) {
    throw new Error("Check accounts requires a Revolut Business connected account or --csv <file.csv>.");
  }

  const input = buildFinanceCheckAccountsInput(flags, csvStatements, connectedAccount);
  const result = await client.runConnectedAccountSkill({
    appId: "finance",
    skillId: "check_accounts",
    input,
    connectedAccountTokenRefInputs: connectedAccount
      ? [
          {
            connected_account_id: connectedAccount.id,
            app_id: "finance",
            provider_id: "revolut_business",
            allowed_actions: ["read"],
            action_scope: { provider: "revolut_business" },
            refresh_token_envelope: connectedAccount.refreshTokenBundle,
          },
        ]
      : [],
    chatId: `cli-finance-${randomUUID()}`,
    messageId: `cli-finance-message-${randomUUID()}`,
    apiKey: resolveApiKey(flags) ?? undefined,
    promptInjectionProtection: false,
  });

  if (flags.json === true) {
    printJson(result);
    return;
  }
  printFinanceCheckAccountsResult(result);
}

function readFinanceCsvStatements(flags: Record<string, string | boolean>): Array<{ filename: string; content: string }> {
  const paths = parseCsvFlag(flags.csv) ?? [];
  return paths.map((filePath) => ({ filename: basename(filePath), content: readFileSync(filePath, "utf8") }));
}

function buildFinanceCheckAccountsInput(
  flags: Record<string, string | boolean>,
  csvStatements: Array<{ filename: string; content: string }>,
  connectedAccount: DecryptedConnectedAccountForSkill | null,
): Record<string, unknown> {
  const input: Record<string, unknown> = {
    period: stringFlag(flags, "period") ?? "monthly",
    projection_horizon: stringFlag(flags, "projection-horizon") ?? "monthly",
  };
  const startDate = stringFlag(flags, "from") ?? stringFlag(flags, "start-date");
  const endDate = stringFlag(flags, "to") ?? stringFlag(flags, "end-date");
  if (startDate) input.start_date = startDate;
  if (endDate) input.end_date = endDate;
  addFinanceListFilter(input, "account_filters", flags.account);
  addFinanceListFilter(input, "source_filters", flags.source);
  addFinanceListFilter(input, "category_filters", flags.category ?? flags.categories);
  addFinanceListFilter(input, "state_filters", flags.state ?? flags.states);
  addFinanceListFilter(input, "placeholder_filters", flags.placeholder ?? flags.placeholders);
  const direction = stringFlag(flags, "direction");
  if (direction) input.direction_filter = direction;
  if (csvStatements.length > 0) input.csv_statements = csvStatements;
  if (connectedAccount) {
    const environment = connectedAccount.refreshTokenBundle.environment === "sandbox" ? "sandbox" : "production";
    input.connected_account_requests = [
      {
        source_ref: `revolut_business:${connectedAccount.accountRef || connectedAccount.id}`,
        environment,
      },
    ];
  }
  return input;
}

function addFinanceListFilter(
  input: Record<string, unknown>,
  key: string,
  value: string | boolean | undefined,
): void {
  const parsed = parseCsvFlag(value);
  if (parsed && parsed.length > 0) input[key] = parsed;
}

function printFinanceCheckAccountsResult(result: Record<string, unknown>): void {
  const overview = result.overview && typeof result.overview === "object"
    ? result.overview as Record<string, unknown>
    : {};
  const summaries = overview.summaries && typeof overview.summaries === "object"
    ? overview.summaries as Record<string, unknown>
    : {};
  header("Finance › Check accounts");
  kv("Accounts", String(result.account_count ?? 0));
  kv("Transactions", String(result.transaction_count ?? 0));
  kv("Income", String(summaries.income_total ?? 0));
  kv("Expenses", String(summaries.expense_total ?? 0));
  kv("Net", String(summaries.net_total ?? 0));
  const timeSeries = Array.isArray(summaries.time_series) ? summaries.time_series as Array<Record<string, unknown>> : [];
  if (timeSeries.length > 0) {
    console.log("\nTime series");
    for (const bucket of timeSeries) {
      console.log(`  ${String(bucket.bucket)}  income ${String(bucket.income ?? 0)}  expenses ${String(bucket.expense ?? 0)}  net ${String(bucket.net ?? 0)}`);
    }
  }
  const transactions = Array.isArray(overview.transactions) ? overview.transactions as Array<Record<string, unknown>> : [];
  if (transactions.length > 0) {
    console.log("\nTransactions");
    for (const transaction of transactions.slice(0, 25)) {
      console.log(
        `  ${String(transaction.posted_at)}  ${String(transaction.direction)}  ${String(transaction.amount)} ${String(transaction.currency)}  ${String(transaction.category)}  ${String(transaction.counterparty_placeholder)}`,
      );
    }
    if (transactions.length > 25) console.log(`  ... ${transactions.length - 25} more`);
  }
  const warnings = Array.isArray(result.warnings) ? result.warnings as Array<Record<string, unknown>> : [];
  for (const warning of warnings) console.log(`\nWarning: ${String(warning.message ?? warning.code ?? "unknown")}`);
}

async function handleConnectAccount(
  client: OpenMatesClient,
  subcommand: string | undefined,
  _rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printConnectAccountHelp();
    return;
  }
  if (subcommand === "revolut-business" || subcommand === "revolut") {
    await handleRevolutBusinessConnect(client, _rest, flags);
    return;
  }
  if (subcommand !== "proton") {
    throw new Error(`Unknown connect-account provider '${subcommand}'. Run 'openmates connect-account --help'.`);
  }
  if (!client.hasSession()) {
    throw new Error("Not logged in. Run `openmates login` before connecting Proton Mail.");
  }
  const result = await runProtonBridgeConnector(
    client,
    { write: flags.write === true, flags },
    {
      confirmWriteMode: async () => {
        console.log(buildProtonWriteWarning());
        const answer = await promptPlainText("Type ENABLE WRITE to continue: ");
        return answer.trim() === "ENABLE WRITE";
      },
    },
  );
  if (flags.json === true) {
    printJson({
      connected_account_id: result.connectedAccountId,
      connector_session_id: result.connectorSessionId,
      capabilities: result.capabilities,
    });
    return;
  }
  console.log("Proton Mail connector is online.");
  console.log(`Connected account: ${result.connectedAccountId}`);
}

async function handleRevolutBusinessConnect(
  client: OpenMatesClient,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const action = rest[0];
  const environment: RevolutBusinessCertificateEnvironment = flags.production === true ? "production" : "sandbox";
  if (action === "consent-url") {
    const clientId = requireStringFlag(flags, "client-id", "Missing --client-id <ClientID>.");
    const consentUrl = buildRevolutBusinessConsentUrl({
      environment,
      clientId,
      redirectUri: typeof flags["redirect-uri"] === "string" ? flags["redirect-uri"] : undefined,
      scope: typeof flags.scope === "string" ? flags.scope : undefined,
    });
    if (flags.json === true) {
      printJson({
        provider_id: "revolut_business",
        environment,
        client_id: clientId,
        consent_url: consentUrl,
      });
      return;
    }
    console.log("Open this Revolut Business consent URL:");
    console.log(consentUrl);
    return;
  }
  if (action === "exchange-code") {
    const clientId = requireStringFlag(flags, "client-id", "Missing --client-id <ClientID>.");
    const codeOrRedirectUrl = typeof flags.code === "string" ? flags.code : rest.slice(1).join(" ").trim();
    if (!codeOrRedirectUrl) {
      throw new Error("Missing --code <authorization-code-or-redirect-url>.");
    }
    const privateKeyPath = typeof flags["private-key"] === "string" ? flags["private-key"] : `~/.openmates/revolut-business/${environment}/privatecert.pem`;
    if (flags["dry-run"] === true) {
      if (flags.json === true) {
        printJson({
          provider_id: "revolut_business",
          environment,
          client_id: clientId,
          code_present: true,
          token_url: environment === "sandbox"
            ? "https://sandbox-b2b.revolut.com/api/1.0/auth/token"
            : "https://b2b.revolut.com/api/1.0/auth/token",
          private_key_path: privateKeyPath,
        });
        return;
      }
      console.log("Revolut Business authorization-code exchange dry run is valid.");
      console.log(`ClientID: ${clientId}`);
      console.log(`Private key: ${privateKeyPath}`);
      return;
    }
    const token = await exchangeRevolutBusinessAuthorizationCode({
      environment,
      clientId,
      codeOrRedirectUrl,
      redirectUri: typeof flags["redirect-uri"] === "string" ? flags["redirect-uri"] : undefined,
      privateKeyPath: typeof flags["private-key"] === "string" ? flags["private-key"] : undefined,
    });
    if (flags.json === true) {
      printJson({
        provider_id: "revolut_business",
        environment,
        client_id: clientId,
        private_key_path: privateKeyPath,
        token,
      });
      return;
    }
    console.log("Revolut Business Sandbox authorization code exchanged.");
    console.log("Store these values in .env or Vault for the sandbox test:");
    console.log(`REVOLUT_BUSINESS_SANDBOX_CLIENT_ID=${clientId}`);
    if (typeof token.refresh_token === "string") {
      console.log(`REVOLUT_BUSINESS_SANDBOX_REFRESH_TOKEN=${token.refresh_token}`);
    }
    console.log(`REVOLUT_BUSINESS_SANDBOX_PRIVATE_KEY_FILE=${privateKeyPath}`);
    console.log("Do not share the refresh token or private key.");
    return;
  }
  const result = generateRevolutBusinessCertificate({
    environment,
    outputDir: typeof flags.output === "string" ? flags.output : undefined,
    title: typeof flags.title === "string" ? flags.title : undefined,
    redirectUri: typeof flags["redirect-uri"] === "string" ? flags["redirect-uri"] : undefined,
    overwrite: flags.overwrite === true,
  });
  const serverEgressIp = await resolveRevolutBusinessServerEgressIp(client.apiUrl);
  if (flags.json === true) {
    printJson({
      provider_id: "revolut_business",
      environment: result.environment,
      certificate_title: result.title,
      oauth_redirect_uri: result.redirectUri,
      server_egress_ip_addresses: serverEgressIp.ipAddresses,
      server_egress_ip_source: serverEgressIp.source,
      public_certificate_pem: result.publicCertificatePem,
      public_certificate_path: result.publicCertificatePath,
      private_key_path: result.privateKeyPath,
      docs_url: result.docsUrl,
    });
    return;
  }
  console.log("Revolut Business certificate generated.");
  console.log("");
  console.log("Paste these values into Revolut Business API certificate setup:");
  console.log(`Certificate title: ${result.title}`);
  console.log(`OAuth redirect URI: ${result.redirectUri}`);
  console.log(
    serverEgressIp.ipAddresses.length > 0
      ? `Production IP whitelist: ${serverEgressIp.ipAddresses.join(", ")}`
      : "Production IP whitelist: unavailable - open the OpenMates web setup or check the API server egress IP.",
  );
  console.log("X509 public key:");
  console.log(result.publicCertificatePem);
  console.log("");
  console.log(`Private key saved locally: ${result.privateKeyPath}`);
  console.log("Do not upload or share the private key outside OpenMates. It will be encrypted before storage.");
  console.log("Revolut rejects account reads with HTTP 403 until the OpenMates server IP is whitelisted.");
  console.log(`Manual setup docs: ${result.docsUrl}`);

  const providedClientId = typeof flags["client-id"] === "string" ? flags["client-id"].trim() : "";
  const providedCode = typeof flags.code === "string" ? flags.code.trim() : "";
  if (Boolean(flags.json) || (!stdin.isTTY && (!providedClientId || !providedCode))) {
    console.log("Run this command in an interactive terminal after saving the certificate in Revolut to finish setup.");
    return;
  }
  if (!client.hasSession()) {
    throw new Error("Not logged in. Run `openmates login` before connecting Revolut Business.");
  }

  console.log("");
  console.log("In Revolut, save the certificate and click Enable. The browser will return to OpenMates with a short code.");
  const clientId = providedClientId || await promptPlainText("ClientID from Revolut certificate details: ");
  if (!clientId.trim()) throw new Error("ClientID is required to connect Revolut Business.");
  const code = providedCode || await promptPlainText("Code from OpenMates callback page: ");
  if (!code.trim()) throw new Error("Authorization code is required to connect Revolut Business.");

  const privateKeyPem = readFileSync(result.privateKeyPath, "utf8");
  const setup = await client.exchangeRevolutBusinessSetupCode({
    clientId: clientId.trim(),
    code: code.trim(),
    privateKeyPem,
    environment,
    redirectUri: result.redirectUri,
  });
  const label = typeof setup.account_hint.label === "string" && setup.account_hint.label.trim()
    ? setup.account_hint.label.trim()
    : "Revolut Business";
  const accountRef = typeof setup.account_hint.account_ref === "string" && setup.account_hint.account_ref.trim()
    ? setup.account_hint.account_ref.trim()
    : "revolut_business";
  const connectedAccount = await client.importConnectedAccountPayload({
    version: 1,
    provider_id: "revolut_business",
    app_id: "finance",
    label,
    account_ref: accountRef,
    capabilities: ["read"],
    runtime_modes: { read: "server" },
    refresh_token_bundle: setup.refresh_token_bundle,
    created_at: new Date().toISOString(),
  }, { skipValidation: true });

  console.log("");
  console.log("Revolut Business connected.");
  console.log(`Connected account: ${connectedAccount.id}`);
  console.log(`Provider: ${connectedAccount.providerId}`);
  console.log(`App: ${connectedAccount.appId}`);
  console.log(`Account: ${connectedAccount.label}`);
}

type RevolutBusinessServerEgressIp = {
  ipAddresses: string[];
  source: string;
};

async function resolveRevolutBusinessServerEgressIp(apiUrl: string): Promise<RevolutBusinessServerEgressIp> {
  const configuredIps = parseConfiguredIpList(process.env.REVOLUT_BUSINESS_SERVER_EGRESS_IPS ?? "");
  if (configuredIps.length > 0) {
    return { ipAddresses: configuredIps, source: "configured" };
  }

  try {
    const response = await fetch(`${apiUrl.replace(/\/+$/, "")}/v1/connected-accounts/setup/revolut-business/server-egress-ip`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return { ipAddresses: [], source: "unavailable" };
    const payload = await response.json() as { ip_addresses?: unknown; source?: unknown };
    const ipAddresses = Array.isArray(payload.ip_addresses)
      ? payload.ip_addresses.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : [];
    return {
      ipAddresses,
      source: typeof payload.source === "string" ? payload.source : "api",
    };
  } catch {
    return { ipAddresses: [], source: "unavailable" };
  }
}

function parseConfiguredIpList(rawValue: string): string[] {
  return Array.from(new Set(rawValue.replace(/;/g, ",").split(",").map((value) => value.trim()).filter(Boolean))).sort();
}

function requireStringFlag(
  flags: Record<string, string | boolean>,
  name: string,
  message: string,
): string {
  const value = flags[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(message);
  return value.trim();
}

async function promptPlainText(question: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

async function writeSecretFile(filePath: string, content: string, force = false): Promise<string> {
  const { mkdir, writeFile, stat } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  try {
    await stat(filePath);
    if (!force) throw new Error(`${filePath} already exists. Use --force to overwrite.`);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    if (error instanceof Error && !("code" in error)) throw error;
  }
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, { mode: 0o600 });
  return filePath;
}

async function generateProvisioningPassword(): Promise<string> {
  const { randomBytes } = await import("node:crypto");
  return `OM-${randomBytes(18).toString("base64url")}-aA2#`;
}

function decodeBase32(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const char of cleaned) {
    const value = alphabet.indexOf(char);
    if (value >= 0) bits += value.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}

/** Keep E2E auto-generated setup codes away from the TOTP rollover. */
export async function waitForSafeE2ETotpWindow(
  now: () => number = Date.now,
  sleep: (milliseconds: number) => Promise<void> = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
): Promise<void> {
  const millisecondsRemaining = 30_000 - (now() % 30_000);
  if (millisecondsRemaining < 2_000) {
    await sleep(millisecondsRemaining + 50);
  }
}

async function generateTotpCode(secret: string): Promise<string> {
  const { createHmac } = await import("node:crypto");
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", decodeBase32(secret)).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

async function generateSafeE2ETotpCode(secret: string): Promise<string> {
  await waitForSafeE2ETotpWindow();
  return generateTotpCode(secret);
}

async function runSecuritySetup(client: OpenMatesClient, flags: Record<string, string | boolean>, options: { autoGenerateTotp?: boolean } = {}): Promise<{
  otpSecret?: string | null;
  backupCodes?: string[];
  recoveryKey?: string;
  backupCodesPath?: string;
  recoveryKeyPath?: string;
}> {
  const result: {
    otpSecret?: string | null;
    backupCodes?: string[];
    recoveryKey?: string;
    backupCodesPath?: string;
    recoveryKeyPath?: string;
  } = {};

  if (flags["skip-2fa"] === true) {
    if (flags.yes !== true) await confirmOrExit("Skip 2FA setup? This weakens account protection. [y/N] ");
  } else {
    const setup = await client.startTotpSetup();
    result.otpSecret = setup.secret ?? null;
    if (setup.otpauth_url) client.renderTotpQrCode(setup.otpauth_url);
    if (setup.secret) console.log(`Manual TOTP secret: ${setup.secret}`);
    const code = typeof process.env.OPENMATES_CLI_SIGNUP_TOTP_CODE === "string"
      ? process.env.OPENMATES_CLI_SIGNUP_TOTP_CODE
      : options.autoGenerateTotp && setup.secret
        ? await generateSafeE2ETotpCode(setup.secret)
        : await promptLine("Enter current 2FA code: ");
    await client.verifyTotpSetup(code);
    const provider = typeof flags.provider === "string" ? flags.provider : "Authenticator app";
    await client.setTotpProvider(provider);
    const backup = await client.requestBackupCodes();
    result.backupCodes = backup.backup_codes;
    const backupOutput = typeof flags["backup-codes-output"] === "string" ? flags["backup-codes-output"] : undefined;
    if (backupOutput) {
      result.backupCodesPath = await writeSecretFile(backupOutput, `${backup.backup_codes.join("\n")}\n`, flags.force === true);
      await client.confirmBackupCodesStored();
    } else if (flags.yes === true) {
      await client.confirmBackupCodesStored();
    } else {
      console.log("Backup codes:");
      for (const backupCode of backup.backup_codes) console.log(`  ${backupCode}`);
      await confirmOrExit("I stored these backup codes safely. Continue? [y/N] ");
      await client.confirmBackupCodesStored();
    }
  }

  if (flags["skip-recovery-key"] === true) {
    if (flags.yes !== true) await confirmOrExit("Skip recovery-key setup? You may lose access to encrypted data. [y/N] ");
  } else {
    const recovery = await client.createAndConfirmRecoveryKey();
    result.recoveryKey = recovery.recoveryKey;
    const recoveryOutput = typeof flags["recovery-key-output"] === "string" ? flags["recovery-key-output"] : undefined;
    if (recoveryOutput) {
      result.recoveryKeyPath = await writeSecretFile(recoveryOutput, `${recovery.recoveryKey}\n`, flags.force === true);
    } else {
      console.log(`Recovery key: ${recovery.recoveryKey}`);
      if (flags.yes !== true) await confirmOrExit("I stored this recovery key safely. Continue? [y/N] ");
    }
  }

  return result;
}

type SignupCommandResult = {
  user: unknown;
  backupCodesPath?: string;
  recoveryKeyPath?: string;
  security: Awaited<ReturnType<typeof runSecuritySetup>>;
  giftCard: unknown;
};

async function handleSignup(client: OpenMatesClient, flags: Record<string, string | boolean>, options: { autoGenerateTotp?: boolean } = {}): Promise<SignupCommandResult> {
  if (flags.password !== undefined) {
    throw new Error("Passwords must be entered through hidden prompts, not command-line flags.");
  }
  const email = typeof flags.email === "string" ? flags.email : await promptLine("Email: ");
  const username = typeof flags.username === "string" ? flags.username : await promptLine("Username: ");
  const inviteCode = typeof flags["invite-code"] === "string" ? flags["invite-code"] : "";
  const language = typeof flags.language === "string" ? flags.language : "en";
  const password = process.env.OPENMATES_CLI_SIGNUP_PASSWORD ?? await promptSecret("Password: ");
  if (!process.env.OPENMATES_CLI_SIGNUP_PASSWORD) {
    const confirmPassword = await promptSecret("Confirm password: ");
    if (password !== confirmPassword) throw new Error("Passwords do not match.");
  }

  await client.requestSignupEmailCode({ email, inviteCode, language });
  const emailCode = process.env.OPENMATES_CLI_SIGNUP_EMAIL_CODE ?? await promptLine("Email verification code: ");
  const verification = await client.verifySignupEmailCode({ email, username, inviteCode, code: emailCode, language });
  const signup = await client.setupPasswordAccount({
    email, username, password, inviteCode, language,
    signupTransactionToken: verification.signup_transaction_token,
  });
  const security = await runSecuritySetup(client, flags, options);

  let giftCardResult: unknown = null;
  if (typeof flags["gift-card-code"] === "string") {
    giftCardResult = await client.redeemGiftCard(flags["gift-card-code"]);
  }

  // Security setup can rotate the refresh cookie. Persist the final jar so the
  // next CLI process does not load the retired token saved at account creation.
  client.getSession();

  const response = {
    success: true,
    user: signup.user ?? null,
    backup_codes_path: security.backupCodesPath ?? null,
    recovery_key_path: security.recoveryKeyPath ?? null,
    gift_card: giftCardResult,
  };
  if (flags.json === true) {
    printJson(response);
  } else {
    console.log("\x1b[32m✓\x1b[0m Account created and CLI session saved.");
    if (security.backupCodesPath) console.log(`Backup codes saved to ${security.backupCodesPath}`);
    if (security.recoveryKeyPath) console.log(`Recovery key saved to ${security.recoveryKeyPath}`);
    console.log("Buy credits or redeem a gift card:");
    console.log("  openmates settings billing buy-credits bank-transfer --credits 110000");
    console.log("  openmates settings billing gift-card redeem <CODE>");
  }

  return {
    user: signup.user ?? null,
    backupCodesPath: security.backupCodesPath,
    recoveryKeyPath: security.recoveryKeyPath,
    security,
    giftCard: giftCardResult,
  };
}

async function handleE2E(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (subcommand !== "provision-auth-accounts") {
    printE2EHelp();
    return;
  }
  if (client.apiUrl.includes("api.openmates.org") && !client.apiUrl.includes("api.dev.openmates.org")) {
    throw new Error("E2E provisioning refuses production API URLs.");
  }
  if (flags.password !== undefined) throw new Error("Use generated passwords or OPENMATES_CLI_SIGNUP_PASSWORD, not --password.");
  const inviteCode = process.env.OPENMATES_CLI_SIGNUP_INVITE_CODE;
  if (!inviteCode) throw new Error("OPENMATES_CLI_SIGNUP_INVITE_CODE is required for E2E provisioning.");
  const slot = parseRequiredNumber(flags.slot, "--slot");
  if (![14, 15, 16, 17, 18, 19, 20].includes(slot)) {
    throw new Error("Only reserved slots 14-20 are supported.");
  }
  const artifact = typeof flags.artifact === "string" ? flags.artifact : `test-results/credential-updates/slot-${slot}.env`;
  const domain = typeof flags.domain === "string" ? flags.domain : process.env.OPENMATES_CLI_E2E_EMAIL_DOMAIN;
  const email = typeof flags.email === "string"
    ? flags.email
    : domain
      ? `cli-e2e-slot-${slot}-${Date.now()}@${domain}`
      : await promptLine("E2E account email: ");
  const username = typeof flags.username === "string" ? flags.username : `cli_e2e_slot_${slot}_${Date.now()}`;
  const generatedPassword = process.env.OPENMATES_CLI_SIGNUP_PASSWORD ?? await generateProvisioningPassword();
  const originalSignupPassword = process.env.OPENMATES_CLI_SIGNUP_PASSWORD;
  process.env.OPENMATES_CLI_SIGNUP_PASSWORD = generatedPassword;
  let signup: SignupCommandResult | null = null;
  try {
    signup = await handleSignup(client, {
      ...flags,
      email,
      username,
      "invite-code": inviteCode,
      yes: true,
      json: false,
      "backup-codes-output": typeof flags["backup-codes-output"] === "string" ? flags["backup-codes-output"] : `${artifact}.backup-codes`,
      "recovery-key-output": typeof flags["recovery-key-output"] === "string" ? flags["recovery-key-output"] : `${artifact}.recovery-key`,
    }, { autoGenerateTotp: true });
  } finally {
    if (originalSignupPassword === undefined) delete process.env.OPENMATES_CLI_SIGNUP_PASSWORD;
    else process.env.OPENMATES_CLI_SIGNUP_PASSWORD = originalSignupPassword;
  }
  if (!signup.security.otpSecret) throw new Error("Provisioning did not create a TOTP secret.");
  const artifactBody = [
    `OPENMATES_TEST_ACCOUNT_${slot}_EMAIL=${email}`,
    `OPENMATES_TEST_ACCOUNT_${slot}_PASSWORD=${generatedPassword}`,
    `OPENMATES_TEST_ACCOUNT_${slot}_OTP_KEY=${signup.security.otpSecret}`,
    `# Backup codes: ${artifact}.backup-codes`,
    `# Recovery key: ${artifact}.recovery-key`,
    "",
  ].join("\n");
  const path = await writeSecretFile(artifact, artifactBody, flags.force === true);
  if (flags.json === true) printJson({ success: true, artifact: path, slot, email });
  else console.log(`Provisioning artifact written to ${path}. Upload secrets through the trusted manual process.`);
}

function printBankTransferOrder(order: BankTransferOrderDetails, giftCard: boolean): void {
  header(giftCard ? "Gift Card Bank Transfer" : "Bank Transfer");
  console.log(`Order ID: ${order.order_id}`);
  console.log(`Credits: ${order.credits_amount}`);
  console.log(`Amount: EUR ${order.amount_eur}`);
  console.log(`Reference: ${order.reference}`);
  console.log(`IBAN: ${order.iban}`);
  console.log(`BIC: ${order.bic}`);
  console.log(`Bank: ${order.bank_name}`);
  console.log(`Account holder: ${order.account_holder_name}`);
  if (order.account_holder_address_line1) console.log(`Address: ${order.account_holder_address_line1}`);
  if (order.account_holder_address_line2) console.log(`         ${order.account_holder_address_line2}`);
  if (order.account_holder_postal_code || order.account_holder_city) {
    console.log(`         ${[order.account_holder_postal_code, order.account_holder_city].filter(Boolean).join(" ")}`);
  }
  if (order.account_holder_country) console.log(`         ${order.account_holder_country}`);
  console.log(`Expires: ${order.expires_at}`);
  console.log("\nInclude the exact reference in your bank transfer. Missing or changed references require manual review.");
  if (giftCard) {
    console.log(`Gift-card code appears after payment is matched: openmates settings billing gift-card purchase-status ${order.order_id}`);
  } else {
    console.log(`Check status: openmates settings billing bank-transfer status ${order.order_id}`);
  }
}

function printBankTransferStatus(status: BankTransferStatus | GiftCardBankTransferStatus, giftCard: boolean): void {
  header(giftCard ? "Gift Card Purchase Status" : "Bank Transfer Status");
  console.log(`Order ID: ${status.order_id}`);
  console.log(`Status: ${status.status}`);
  console.log(`Credits: ${status.credits_amount}`);
  console.log(`Amount: EUR ${status.amount_eur}`);
  console.log(`Reference: ${status.reference}`);
  console.log(`Expires: ${status.expires_at}`);
  if (giftCard) {
    const code = (status as GiftCardBankTransferStatus).gift_card_code;
    console.log(`Gift-card code: ${code || "available after payment is matched"}`);
  }
}

function printSettingsInfoCommand(
  client: OpenMatesClient,
  command: SettingsInfoCommand,
  json: boolean,
): void {
  const appUrl = deriveAppUrl(client.apiUrl);
  const webUrl = command.webPath ? `${appUrl}/#settings/${command.webPath}` : null;
  if (json) {
    printJson({
      command: `openmates settings ${command.path.join(" ")}`,
      supported_in_cli: false,
      description: command.description,
      reason: command.reason ?? null,
      web_url: webUrl,
      examples: command.examples,
    });
    return;
  }
  header(command.description);
  if (command.reason) console.log(command.reason);
  if (webUrl) console.log(`\nOpen in web app:\n  ${webUrl}`);
  if (command.examples.length > 0) {
    console.log("\nExamples:");
    for (const example of command.examples) console.log(`  ${example}`);
  }
}

async function handleSettings(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help") {
    printSettingsHelp(client, subcommand ? [] : undefined);
    return;
  }

  const tokens = [subcommand, ...rest].filter((token) => token !== "help");
  const apiKey = resolveApiKey(flags) ?? undefined;
  if (rest.includes("help") || Boolean(flags.help)) {
    printSettingsHelp(client, tokens);
    return;
  }

  if (["get", "post", "patch", "delete"].includes(subcommand)) {
    console.error(
      "Raw settings passthrough is no longer supported. Use a predefined settings command.\n",
    );
    printSettingsHelp(client);
    process.exit(1);
  }

  if (matches(tokens, ["account", "info"])) {
    const user = await client.whoAmI();
    if (flags.json === true) {
      printJson(user);
    } else {
      await printWhoAmI(user as Record<string, unknown>, client);
    }
    return;
  }

  if (matches(tokens, ["account", "timezone", "set"])) {
    const timezone = rest[2];
    if (!timezone) throw new Error("Missing timezone. Example: openmates settings account timezone set Europe/Berlin");
    await printSettingsMutationResult(
      client.settingsPost("user/timezone", { timezone }),
      flags,
    );
    return;
  }

  if (matches(tokens, ["account", "interests", "list"])) {
    const preferences = await client.getTopicPreferences();
    printTopicPreferences(preferences, flags);
    return;
  }

  if (matches(tokens, ["account", "interests", "set"])) {
    const selectedTagIds = rest.slice(2);
    if (selectedTagIds.length === 0) {
      throw new Error(
        `Missing interest tag IDs. Use one or more of: ${INTEREST_TAG_IDS.join(", ")}`,
      );
    }
    const preferences = await client.setTopicPreferences(selectedTagIds);
    printTopicPreferences(preferences, flags, "Interests updated");
    return;
  }

  if (matches(tokens, ["account", "interests", "clear"])) {
    if (flags.yes !== true) {
      await confirmOrExit("Clear account interests? [y/N] ");
    }
    const preferences = await client.clearTopicPreferences();
    printTopicPreferences(preferences, flags, "Interests cleared");
    return;
  }

  if ((tokens.length === 2 && matches(tokens, ["account", "export"])) || (tokens.length === 3 && matches(tokens, ["account", "export", "start"]))) {
    printAccountExportBundle(await runAccountExport(client, flags), flags);
    return;
  }

  if (matches(tokens, ["account", "export", "status"])) {
    const exportId = rest[2];
    if (!exportId) throw new Error("Missing export ID. Example: openmates settings account export status <export-id>");
    await printSettingsResult(client.getAccountExport(exportId), flags);
    return;
  }

  if (matches(tokens, ["account", "export", "manifest"])) {
    const exportId = rest[2];
    if (!exportId) {
      await printSettingsResult(client.settingsGet("export-account-manifest"), flags);
      return;
    }
    await printSettingsResult(client.getAccountExportManifest(exportId), flags);
    return;
  }

  if (matches(tokens, ["account", "export", "chunks"])) {
    const exportId = rest[2];
    if (!exportId) throw new Error("Missing export ID. Example: openmates settings account export chunks <export-id>");
    await printSettingsResult(client.listAccountExportChunks(exportId), flags);
    return;
  }

  if (matches(tokens, ["account", "export", "data"])) {
    const exportId = rest[2];
    if (!exportId) {
      await printSettingsResult(client.settingsGet("export-account-data"), flags);
      return;
    }
    const listed = await client.listAccountExportChunks(exportId);
    const chunks = [];
    for (const chunk of listed.chunks) {
      const chunkId = String(chunk.chunk_id ?? "");
      chunks.push(chunkId ? await client.getAccountExportChunk(exportId, chunkId) : chunk);
    }
    if (flags.json === true) printJson({ chunks });
    else printGenericObject({ chunks });
    return;
  }

  if (matches(tokens, ["account", "export", "accept-partial"])) {
    const exportId = rest[2];
    if (!exportId) throw new Error("Missing export ID. Example: openmates settings account export accept-partial <export-id>");
    await printSettingsResult(client.acceptPartialAccountExport(exportId), flags);
    return;
  }

  if (matches(tokens, ["account", "export", "cancel"])) {
    const exportId = rest[2];
    if (!exportId) throw new Error("Missing export ID. Example: openmates settings account export cancel <export-id>");
    await printSettingsResult(client.cancelAccountExport(exportId), flags);
    return;
  }

  if (["claude", "chatgpt", "openmates", "opencode", "generic"].some((parserFormat) => matches(tokens, ["account", "import", parserFormat]))) {
    const source = tokens[2] as AccountImportCliParser;
    const file = rest[2];
    if (!file) throw new Error(`Missing import file. Example: openmates account import ${source} ./export.zip --dry-run`);
    printAccountImportPreview(await runAccountImport(client, source, file, flags), flags);
    return;
  }

  if (matches(tokens, ["account", "import-chat"])) {
    const file = rest[1];
    if (!file) throw new Error("Missing import file. Example: openmates settings account import-chat ./chat.yml");
    const { readFile } = await import("node:fs/promises");
    const content = await readFile(file, "utf-8");
    await printSettingsMutationResult(
      client.settingsPost("import-chat", parseChatImportPayload(content)),
      flags,
    );
    return;
  }

  if (matches(tokens, ["account", "username", "set"])) {
    const username = rest[2];
    if (!username) throw new Error("Missing username. Example: openmates settings account username set alice_123");
    await printSettingsMutationResult(client.updateUsername(username), flags);
    return;
  }

  if (matches(tokens, ["account", "profile-picture", "set"])) {
    const file = rest[2];
    if (!file) throw new Error("Missing image file. Example: openmates settings account profile-picture set ./avatar.jpg");
    await printSettingsMutationResult(client.updateProfileImage(file), flags);
    return;
  }

  if (matches(tokens, ["account", "chats", "stats"])) {
    await printSettingsResult(client.settingsGet("chats"), flags);
    return;
  }

  if (matches(tokens, ["account", "delete", "preview"])) {
    await printSettingsResult(client.settingsGet("delete-account-preview"), flags);
    return;
  }

  if (matches(tokens, ["account", "delete"])) {
    if (flags["email-code"] !== undefined || flags["totp-code"] !== undefined) {
      throw new Error("Deletion verification codes must be entered through interactive prompts, not command-line flags.");
    }
    const preview = await client.settingsGet("delete-account-preview");
    if (flags.json !== true) {
      header("Delete Account Preview");
      printGenericObject(preview);
    }
    if (flags.yes !== true) {
      await confirmOrExit("Delete this account and all associated data? [y/N] ");
    }
    await client.requestDeleteAccountEmailCode();
    const emailCode = await promptLine("Enter email verification code: ");
    await client.verifyDeleteAccountEmailCode(emailCode);
    const authMethods = await client.getAuthMethodsStatus();
    const totpCode = authMethods.has_2fa
      ? await promptLine("Enter 2FA code: ")
      : undefined;
    const result = await client.deleteAccountWithCliVerification(totpCode);
    if (flags.json === true) printJson(result);
    else console.log("\x1b[32m✓\x1b[0m Account deletion requested and local CLI session cleared");
    return;
  }

  if (matches(tokens, ["account", "storage", "overview"])) {
    await printSettingsResult(client.settingsGet("storage"), flags);
    return;
  }

  if (matches(tokens, ["account", "storage", "files"])) {
    const params = new URLSearchParams();
    addQueryParam(params, "category", flags.category ?? flags.type);
    const query = params.toString();
    await printSettingsResult(client.settingsGet(`storage/files${query ? `?${query}` : ""}`), flags);
    return;
  }

  if (matches(tokens, ["account", "storage", "delete"])) {
    const fileId = rest[3];
    const category = typeof flags.category === "string" ? flags.category : undefined;
    const scope = flags.all === true ? "all" : category ? "category" : "single";
    if (scope === "single" && !fileId) throw new Error("Missing file ID.");
    if (flags.yes !== true) await confirmOrExit(`Delete stored file data (${scope})? This cannot be undone. [y/N] `);
    await printSettingsMutationResult(
      client.settingsDelete("storage/files", { scope, file_id: fileId, category }),
      flags,
    );
    return;
  }

  if (matches(tokens, ["interface", "language", "set"])) {
    const language = rest[2];
    if (!language) throw new Error("Missing language code. Example: openmates settings interface language set en");
    await printSettingsMutationResult(client.settingsPost("user/language", { language }), flags);
    return;
  }

  if (matches(tokens, ["interface", "dark-mode", "set"])) {
    const value = parseOnOff(rest[2], "dark mode");
    await printSettingsMutationResult(client.settingsPost("user/darkmode", { dark_mode: value }), flags);
    return;
  }

  if (matches(tokens, ["interface", "font", "set"])) {
    const font = rest[2];
    if (!font) throw new Error("Missing font. Example: openmates settings interface font set lexend");
    await printSettingsMutationResult(client.settingsPost("user/ui-font", { ui_font: font }), flags);
    return;
  }

  if (matches(tokens, ["ai", "models", "set-defaults"])) {
    const body: Record<string, string | null> = {};
    if (flags.simple !== undefined) {
      body.default_ai_model_simple = parseModelDefaultFlag(flags.simple, "--simple");
    }
    if (flags.complex !== undefined) {
      body.default_ai_model_complex = parseModelDefaultFlag(flags.complex, "--complex");
    }
    if (flags["most-demanding"] !== undefined) {
      body.default_ai_model_most_demanding = parseModelDefaultFlag(
        flags["most-demanding"],
        "--most-demanding",
      );
    }
    if (Object.keys(body).length === 0) {
      throw new Error(
        "Provide --simple, --complex, and/or --most-demanding <model-id|auto>.",
      );
    }
    await printSettingsMutationResult(client.settingsPost("ai-model-defaults", body, apiKey), flags);
    return;
  }

  if (matches(tokens, ["privacy", "auto-delete", "chats", "set"])) {
    const period = rest[3];
    if (!period) throw new Error("Missing period. Example: openmates settings privacy auto-delete chats set 90d");
    await printSettingsMutationResult(client.settingsPost("auto-delete-chats", { period }), flags);
    return;
  }

  if (matches(tokens, ["privacy", "debug-logs", "share"])) {
    if (flags.yes !== true && flags.confirm !== true) {
      await confirmOrExit("Share debug logs with OpenMates support? [y/N] ");
    }
    const duration = typeof flags.duration === "string" ? flags.duration : "1h";
    await printSettingsMutationResult(client.settingsPost("debug-session", { duration }), flags);
    return;
  }

  if (matches(tokens, ["billing", "overview"])) {
    await printSettingsResult(client.settingsGet("billing"), flags);
    return;
  }

  if (matches(tokens, ["billing", "usage", "summaries"])) {
    await printSettingsResult(client.settingsGet("usage/summaries"), flags);
    return;
  }

  if (matches(tokens, ["billing", "usage", "daily"])) {
    await printSettingsResult(client.settingsGet("usage/daily-overview"), flags);
    return;
  }

  if (matches(tokens, ["billing", "usage", "overview"])) {
    const granularity = parseUsageOverviewGranularity(flags.granularity);
    await printSettingsResult(client.getUsageOverview({
      granularity,
      days: parseOptionalQueryNumber(flags.days, "--days"),
      weeks: parseOptionalQueryNumber(flags.weeks, "--weeks"),
      months: parseOptionalQueryNumber(flags.months, "--months"),
    }), flags);
    return;
  }

  if (matches(tokens, ["billing", "usage", "details"])) {
    const params = new URLSearchParams({
      type: parseRequiredStringFlag(flags.type, "--type"),
      identifier: parseRequiredStringFlag(flags.identifier, "--identifier"),
      year_month: parseRequiredStringFlag(flags.month, "--month"),
    });
    await printSettingsResult(client.settingsGet(`usage/details?${params.toString()}`), flags);
    return;
  }

  if (matches(tokens, ["billing", "usage", "chat-total"])) {
    const params = new URLSearchParams({
      chat_id: parseRequiredStringFlag(flags["chat-id"], "--chat-id"),
    });
    await printSettingsResult(client.settingsGet(`usage/chat-total?${params.toString()}`), flags);
    return;
  }

  if (matches(tokens, ["billing", "usage", "export"])) {
    await printSettingsResult(client.settingsGet("usage/export"), flags);
    return;
  }

  if (matches(tokens, ["billing", "usage"])) {
    await printSettingsResult(client.settingsGet("usage"), flags);
    return;
  }

  if (tokens[0] === "billing" && tokens[1] === "address") {
    const action = tokens[2] ?? "show";
    if (action === "show") printJson({ buyer_address: await client.getBuyerAddress() });
    else if (action === "set") {
      const address = buyerAddressFromFlags(flags);
      if (!address) throw new Error("Provide --billing-address-file <json-file>.");
      await client.saveBuyerAddress(address);
      console.log("Personal billing address saved.");
    } else if (action === "clear") {
      await client.saveBuyerAddress(null);
      console.log("Personal billing address cleared.");
    } else throw new Error("Use settings billing address show, set or clear.");
    return;
  }

  if (matches(tokens, ["billing", "buy-credits", "bank-transfer"])) {
    const credits = parseRequiredNumber(flags.credits, "--credits");
    const order = await client.createBankTransferOrder(credits, buyerAddressFromFlags(flags));
    if (flags.json === true) {
      printJson(order);
    } else {
      printBankTransferOrder(order, false);
    }
    return;
  }

  if (matches(tokens, ["billing", "bank-transfer", "status"])) {
    const orderId = rest[2];
    if (!orderId) throw new Error("Missing order ID.");
    const status = await client.getBankTransferStatus(orderId);
    if (flags.json === true) {
      printJson(status);
    } else {
      printBankTransferStatus(status, false);
    }
    return;
  }

  if (matches(tokens, ["billing", "bank-transfer", "list"])) {
    await printSettingsResult(client.listBankTransferOrders(), flags);
    return;
  }

  if (matches(tokens, ["billing", "invoices", "list"])) {
    await printSettingsResult(client.listInvoices(), flags);
    return;
  }

  if (matches(tokens, ["billing", "invoices", "download"])) {
    const invoiceId = rest[2];
    if (!invoiceId) throw new Error("Missing invoice ID.");
    const document = await client.downloadInvoice(invoiceId);
    const filePath = await saveDownloadedDocument(document, flags.output);
    if (flags.json === true) printJson({ path: filePath, filename: document.filename });
    else console.log(`\x1b[32m✓\x1b[0m Invoice saved to ${filePath}`);
    return;
  }

  if (matches(tokens, ["billing", "invoices", "credit-note"])) {
    const invoiceId = rest[2];
    if (!invoiceId) throw new Error("Missing invoice ID.");
    const document = await client.downloadCreditNote(invoiceId);
    const filePath = await saveDownloadedDocument(document, flags.output);
    if (flags.json === true) printJson({ path: filePath, filename: document.filename });
    else console.log(`\x1b[32m✓\x1b[0m Credit note saved to ${filePath}`);
    return;
  }

  if (matches(tokens, ["billing", "invoices", "refund"])) {
    const invoiceId = rest[2];
    if (!invoiceId) throw new Error("Missing invoice ID.");
    if (flags.yes !== true) await confirmOrExit(`Request refund for invoice ${invoiceId}? [y/N] `);
    await printSettingsMutationResult(client.requestRefund(invoiceId), flags);
    return;
  }

  if (matches(tokens, ["billing", "gift-card", "redeem"]) || (subcommand === "gift-card" && rest[0] === "redeem")) {
    const code = matches(tokens, ["billing", "gift-card", "redeem"]) ? rest[2] : rest[1];
    if (!code) throw new Error("Missing gift card code.");
    const result = await client.redeemGiftCard(code);
    if (flags.json === true) {
      printJson(result);
    } else if (result.success) {
      process.stdout.write(`\x1b[32m✓\x1b[0m Gift card redeemed! +${result.credits_added} credits\n`);
      process.stdout.write(`  Balance: ${result.current_credits} credits\n`);
    } else {
      process.stdout.write(`\x1b[31m✗\x1b[0m ${result.message}\n`);
    }
    return;
  }

  if (matches(tokens, ["billing", "gift-card", "list"]) || (subcommand === "gift-card" && rest[0] === "list")) {
    await printSettingsResult(client.listRedeemedGiftCards(), flags);
    return;
  }

  if (matches(tokens, ["billing", "gift-card", "buy", "bank-transfer"])) {
    const credits = parseRequiredNumber(flags.credits, "--credits");
    const order = await client.createGiftCardBankTransferOrder(credits);
    if (flags.json === true) {
      printJson(order);
    } else {
      printBankTransferOrder(order, true);
    }
    return;
  }

  if (matches(tokens, ["billing", "gift-card", "purchase-status"])) {
    const orderId = rest[3];
    if (!orderId) throw new Error("Missing order ID.");
    const status = await client.getGiftCardPurchaseStatus(orderId);
    if (flags.json === true) {
      printJson(status);
    } else {
      printBankTransferStatus(status, true);
    }
    return;
  }

  if (matches(tokens, ["billing", "gift-card", "purchased"])) {
    await printSettingsResult(client.listPurchasedGiftCards(), flags);
    return;
  }

  if (matches(tokens, ["billing", "auto-topup", "low-balance", "set"])) {
    const enabled = parseOnOff(String(flags.enabled ?? ""), "low-balance auto top-up");
    const amount = parseRequiredNumber(flags.amount, "--amount");
    const currency = typeof flags.currency === "string" ? flags.currency : "eur";
    const email = typeof flags.email === "string" ? flags.email : undefined;
    if (enabled && !email) throw new Error("Provide --email when enabling low-balance auto top-up.");
    await printSettingsMutationResult(
      client.settingsPost("auto-topup/low-balance", { enabled, threshold: 100, amount, currency, email }),
      flags,
    );
    return;
  }

  if (matches(tokens, ["notifications", "status"])) {
    const status = await client.getEmailNotificationSettings();
    if (flags.json === true) {
      printJson(status);
    } else {
      printGenericObject(status);
    }
    return;
  }

  if (matches(tokens, ["notifications", "email", "get"])) {
    await printSettingsResult(client.getEmailNotificationSettings(), flags);
    return;
  }

  if (matches(tokens, ["notifications", "list"])) {
    const limit = parseOptionalNumber(flags.limit, 50, "--limit");
    await printSettingsResult(client.listNotifications(limit), flags);
    return;
  }

  if (matches(tokens, ["notifications", "stream"])) {
    const count = flags.count === undefined ? null : parseRequiredNumber(flags.count, "--count");
    let received = 0;
    for await (const event of client.streamNotifications()) {
      if (flags.json === true) {
        printJson(event);
      } else {
        printGenericObject(event);
      }
      received += 1;
      if (count !== null && received >= count) break;
    }
    return;
  }

  if (matches(tokens, ["notifications", "email", "set"])) {
    const enabled = flags.enabled === undefined ? undefined : parseOnOff(String(flags.enabled), "email notifications");
    const email = typeof flags.email === "string" ? flags.email : undefined;
    const preferences: Record<string, boolean> = {};
    for (const [flag, key, label] of [
      ["ai-responses", "aiResponses", "AI response notifications"],
      ["workflow-runs", "workflowRuns", "workflow run digest"],
      ["include-content", "includeContent", "email content previews"],
      ["backup-reminder", "backupReminder", "backup reminder notifications"],
      ["webhook-chats", "webhookChats", "webhook chat notifications"],
    ]) {
      if (flags[flag] !== undefined) preferences[key] = parseOnOff(String(flags[flag]), label);
    }
    if (enabled === undefined && Object.keys(preferences).length === 0) {
      throw new Error("Provide --enabled or at least one email category flag.");
    }
    await printSettingsMutationResult(
      client.updateEmailNotificationSettings({ enabled, email, preferences }),
      flags,
    );
    return;
  }

  if (matches(tokens, ["notifications", "backup", "set"])) {
    const enabled = parseOnOff(String(flags.enabled ?? ""), "backup reminders");
    const email = typeof flags.email === "string" ? flags.email : undefined;
    const interval = parseRequiredNumber(flags.interval, "--interval");
    await printSettingsMutationResult(
      client.updateEmailNotificationSettings({
        email,
        preferences: { backupReminder: enabled },
        backup_reminder_interval_days: interval,
      }),
      flags,
    );
    return;
  }

  if (matches(tokens, ["reminders", "list"])) {
    await printSettingsResult(client.settingsGet("reminders"), flags);
    return;
  }

  if (matches(tokens, ["reminders", "update"])) {
    const id = rest[1];
    if (!id) throw new Error("Missing reminder ID.");
    const body = parseDataOrFlags(flags, ["enabled"]);
    await printSettingsMutationResult(client.settingsPatch(`reminders/${id}`, body), flags);
    return;
  }

  if (matches(tokens, ["reminders", "delete"])) {
    const id = rest[1];
    if (!id) throw new Error("Missing reminder ID.");
    if (flags.yes !== true) await confirmOrExit(`Delete reminder ${id}? [y/N] `);
    await printSettingsMutationResult(client.settingsDelete(`reminders/${id}`), flags);
    return;
  }

  if (matches(tokens, ["developers", "api-keys", "list"])) {
    const result = await client.listApiKeys();
    printApiKeyList(result, flags);
    return;
  }

  if (matches(tokens, ["developers", "api-keys", "create"])) {
    const name = rest[2] ?? (typeof flags.name === "string" ? flags.name : "CLI API key");
    if (flags.yes !== true) {
      await confirmOrExit(
        "Create a full-access API key with unlimited credits and no expiration? The key is shown once. [y/N] ",
      );
    }
    const result = await client.createApiKey({ name });
    if (flags.json === true) {
      printJson(result);
    } else {
      console.log("\x1b[33m!\x1b[0m Full access enabled");
      console.log("\x1b[33m!\x1b[0m Credit limit: unlimited");
      console.log("\x1b[33m!\x1b[0m Expiration: never");
      console.log("\nAPI key (shown once):");
      console.log(result.api_key);
      console.log("\nStore this securely. OpenMates cannot show it again.");
    }
    return;
  }

  if (matches(tokens, ["developers", "api-keys", "revoke"])) {
    const id = rest[2];
    if (!id) throw new Error("Missing API key ID.");
    if (flags.yes !== true) await confirmOrExit(`Revoke API key ${id}? [y/N] `);
    await printSettingsMutationResult(client.revokeApiKey(id), flags);
    return;
  }

  if (matches(tokens, ["report-issue", "create"])) {
    const title = typeof flags.title === "string" ? flags.title : undefined;
    const body = typeof flags.body === "string" ? flags.body : undefined;
    if (!title || !body) throw new Error("Provide --title and --body.");
    const result = await client.settingsPost("issues", { title, description: body });
    printReportIssueCreateResult(result, flags);
    return;
  }

  if (matches(tokens, ["report-issue", "status"])) {
    const id = rest[1];
    if (!id) throw new Error("Missing issue ID.");
    await printSettingsResult(client.settingsGet(`issues/${id}/status`), flags);
    return;
  }

  if (matches(tokens, ["mates", "list"])) {
    printMates(flags.json === true);
    return;
  }

  if (matches(tokens, ["mates", "info"])) {
    const mateId = rest[1];
    if (!mateId) throw new Error("Missing mate ID. Example: openmates settings mates info software_development");
    printMateInfo(mateId, flags.json === true);
    return;
  }

  if (matches(tokens, ["mates", "consent"])) {
    if (flags.yes !== true) await confirmOrExit("Record consent for mate settings? [y/N] ");
    await printSettingsMutationResult(client.settingsPost("user/consent/mates", { consent: true }), flags);
    return;
  }

  if (matches(tokens, ["newsletter", "categories"]) && tokens.length === 2) {
    await printSettingsResult(client.getNewsletterCategories(), flags);
    return;
  }

  if (matches(tokens, ["newsletter", "categories", "set"])) {
    const categories = {
      updates_and_announcements: parseOptionalBoolean(flags.updates, true, "updates newsletter"),
      tips_and_tricks: parseOptionalBoolean(flags.tips, true, "tips newsletter"),
      daily_inspirations: parseOptionalBoolean(flags.daily, true, "daily inspirations newsletter"),
    };
    await printSettingsMutationResult(client.updateNewsletterCategories(categories), flags);
    return;
  }

  if (matches(tokens, ["newsletter", "subscribe"])) {
    const email = rest[1];
    if (!email) throw new Error("Missing email. Example: openmates settings newsletter subscribe you@example.com");
    const language = typeof flags.language === "string" ? flags.language : "en";
    const darkmode = parseOptionalBoolean(flags.darkmode, false, "newsletter dark mode");
    await printSettingsMutationResult(client.subscribeNewsletter(email, language, darkmode), flags);
    return;
  }

  if (matches(tokens, ["newsletter", "confirm"])) {
    const token = rest[1];
    if (!token) throw new Error("Missing confirmation token.");
    await printSettingsMutationResult(client.confirmNewsletter(token), flags);
    return;
  }

  if (matches(tokens, ["newsletter", "unsubscribe"])) {
    const token = rest[1];
    if (!token) throw new Error("Missing unsubscribe token.");
    await printSettingsMutationResult(client.unsubscribeNewsletter(token), flags);
    return;
  }

  if (subcommand === "memories") {
    await handleMemories(client, rest, flags);
    return;
  }

  const webOnly = findSettingsInfoCommand(tokens);
  if (webOnly) {
    printSettingsInfoCommand(client, webOnly, flags.json === true);
    return;
  }

  console.error(`Unknown settings command '${tokens.join(" ")}'.\n`);
  printSettingsHelp(client, [subcommand]);
  process.exit(1);
}

const LEARNING_MODE_AGE_GROUPS = new Set<LearningModeAgeGroup>([
  "under_10",
  "10_12",
  "13_15",
  "16_18",
  "adult",
]);

async function handleLearningMode(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printLearningModeHelp();
    return;
  }

  if (subcommand === "status") {
    printLearningModeStatus(await client.getLearningModeStatus(), flags.json === true);
    return;
  }

  if (subcommand === "enable") {
    const ageGroup = parseLearningModeAgeGroup(flags["age-group"]);
    const passcode = parseRequiredStringFlag(flags.passcode, "--passcode");
    const collaborativeBuild = parseCollaborativeBuildFlags(flags);
    printLearningModeStatus(
      await client.activateLearningMode({ ageGroup, passcode, collaborativeBuild }),
      flags.json === true,
    );
    return;
  }

  if (subcommand === "collaborative") {
    const state = rest[0];
    if (state !== "on" && state !== "off") {
      throw new Error("Provide on or off: openmates learning-mode collaborative on|off [--passcode <passcode>].");
    }
    // Enabling needs the passcode; the backend refuses an unauthenticated enable.
    const passcode = state === "on"
      ? parseRequiredStringFlag(flags.passcode, "--passcode")
      : typeof flags.passcode === "string" && flags.passcode.length > 0 ? flags.passcode : undefined;
    printLearningModeStatus(
      await client.setLearningModeCollaborative({ enabled: state === "on", passcode }),
      flags.json === true,
    );
    return;
  }

  if (subcommand === "disable") {
    const passcode = parseRequiredStringFlag(flags.passcode, "--passcode");
    printLearningModeStatus(await client.deactivateLearningMode(passcode), flags.json === true);
    return;
  }

  console.error(`Unknown learning-mode command '${subcommand}'.\n`);
  printLearningModeHelp();
  process.exit(1);
}

/** `--collaborative-build` / `--no-collaborative-build`; neither => undefined (backend default). */
function parseCollaborativeBuildFlags(flags: Record<string, string | boolean>): boolean | undefined {
  const on = flags["collaborative-build"] === true;
  const off = flags["no-collaborative-build"] === true;
  if (on && off) throw new Error("Use only one of --collaborative-build and --no-collaborative-build.");
  if (on) return true;
  if (off) return false;
  return undefined;
}

function parseLearningModeAgeGroup(value: string | boolean | undefined): LearningModeAgeGroup {
  if (typeof value !== "string" || !LEARNING_MODE_AGE_GROUPS.has(value as LearningModeAgeGroup)) {
    throw new Error("Provide --age-group as one of: under_10, 10_12, 13_15, 16_18, adult.");
  }
  return value as LearningModeAgeGroup;
}

function parseAnonymousLearningModeFlags(flags: Record<string, string | boolean>): LearningModeContext | undefined {
  if (flags["learning-mode"] !== true) return undefined;
  return {
    enabled: true,
    ageGroup: parseLearningModeAgeGroup(flags["age-group"]),
    source: "anonymous_session",
  };
}

function parseRequiredStringFlag(value: string | boolean | undefined, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Provide ${name}.`);
  }
  return value;
}

function printLearningModeStatus(status: LearningModeStatus, json: boolean): void {
  if (json) {
    printJson(status);
    return;
  }
  console.log(`Learning Mode: ${status.enabled ? "enabled" : "disabled"}`);
  if (status.age_group) console.log(`Age group: ${status.age_group}`);
  if (status.enabled && typeof status.collaborative_build === "boolean") {
    console.log(`Collaborative build: ${status.collaborative_build ? "on" : "off"}`);
  }
  if (status.failed_attempts > 0) console.log(`Failed disable attempts: ${status.failed_attempts}`);
  if (status.deactivation_blocked_until) {
    console.log(`Disable blocked until: ${new Date(status.deactivation_blocked_until * 1000).toISOString()}`);
  }
}

// ---------------------------------------------------------------------------
// Memories
// ---------------------------------------------------------------------------

async function handleMemories(
  client: OpenMatesClient,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const action = rest[0];

  if (!action || action === "help") {
    printMemoriesHelp();
    return;
  }

  if (action === "list") {
    const appId = typeof flags["app-id"] === "string" ? flags["app-id"] : null;
    const itemType =
      typeof flags["item-type"] === "string" ? flags["item-type"] : null;
    let result = await client.listMemories(teamContextFromFlags(flags));
    if (appId) result = result.filter((m) => m.app_id === appId);
    if (itemType) result = result.filter((m) => m.item_type === itemType);
    if (flags.json === true) {
      printJson(result);
    } else {
      printMemoriesList(result);
    }
    return;
  }

  if (action === "types" || action === "create") {
    console.error(TYPED_MEMORIES_REMOVED_MESSAGE);
    process.exit(1);
  }

  if (action === "update") {
    const entryId = typeof flags.id === "string" ? flags.id : "";
    const dataRaw = typeof flags.data === "string" ? flags.data : null;
    if (!entryId.startsWith("account-memory-") || !dataRaw) {
      console.error(
        TYPED_MEMORIES_REMOVED_MESSAGE +
          "\n\nOnly Memory documents can be edited here: openmates settings memories update --id account-memory-<id> --data '{\"title\":\"...\",\"document\":\"...\"}'",
      );
      process.exit(1);
    }
    const itemValue = JSON.parse(dataRaw) as Record<string, unknown>;
    const result = await client.updateMemory({
      entryId,
      appId: "openmates",
      itemType: "memories",
      itemValue,
      currentVersion: 1,
      ...teamContextFromFlags(flags),
    });
    if (flags.json === true) {
      printJson(result);
    } else {
      console.log(
        `\x1b[32m✓\x1b[0m Memory updated  \x1b[2mid: ${result.id}\x1b[0m`,
      );
    }
    return;
  }

  if (action === "delete") {
    const entryId = typeof flags.id === "string" ? flags.id : (rest[1] ?? "");
    if (!entryId) {
      console.error(
        "Missing entry ID.\n\nUsage: openmates settings memories delete --id <entry-id>",
      );
      process.exit(1);
    }
    const result = await client.deleteMemory(entryId, teamContextFromFlags(flags));
    if (flags.json === true) {
      printJson(result);
    } else {
      console.log(`\x1b[32m✓\x1b[0m Memory deleted`);
    }
    return;
  }

  console.error(
    `Unknown memories action '${action}'.\n\nUsage: openmates settings memories <list|update|delete>`,
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function handleFeedback(
  subcommand: string | undefined,
  _rest: string[],
  flags: Record<string, string | boolean>,
): void {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printFeedbackHelp();
    return;
  }

  if (subcommand !== "assistant-response") {
    throw new Error(`Unknown feedback command '${subcommand}'. Run 'openmates feedback --help'.`);
  }

  const rawRating = flags.rating;
  if (typeof rawRating !== "string") {
    throw new Error("Missing --rating <1-5>.");
  }

  const decision = buildAssistantFeedbackDecision(Number(rawRating));
  if (flags.json === true) {
    printJson(decision);
    return;
  }

  console.log(decision.message);
  if (decision.action === "report_issue") {
    console.log(`Report issue title: ${decision.reportTitle}`);
    console.log("Open the report issue form and include the affected assistant response.");
  }
}

function parseArgs(argv: string[]): CliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    // Preserve the legacy version spellings through the canonical flag parser.
    const arg = ["-v", "-version"].includes(argv[i]) ? "--version" : argv[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const keyValue = arg.slice(2).split("=", 2);
    const key = keyValue[0];
    const valueFromEquals = keyValue[1];

    if (valueFromEquals !== undefined) {
      flags[key] = appendFlagValue(flags[key], valueFromEquals);
      continue;
    }

    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = appendFlagValue(flags[key], next);
      i += 1;
    } else {
      flags[key] = true;
    }
  }

  return { positionals, flags };
}

function appendFlagValue(existing: string | boolean | undefined, value: string): string {
  if (typeof existing === "string" && existing.length > 0) return `${existing}\n${value}`;
  return value;
}

function resolveApiKey(flags: Record<string, string | boolean>): string | null {
  if (typeof flags["api-key"] === "string" && flags["api-key"].length > 0) {
    return flags["api-key"];
  }
  if (process.env.OPENMATES_API_KEY) return process.env.OPENMATES_API_KEY;
  return null;
}

// ---------------------------------------------------------------------------
// Output primitives
// ---------------------------------------------------------------------------

/** Raw JSON output for --json flag */
function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

/** Bold section header */
function header(text: string): void {
  process.stdout.write(`\x1b[1m${text}\x1b[0m\n`);
}

/** Key-value row: "  key   value" */
function kv(key: string, value: string, keyWidth = 16): void {
  const padded = key.padEnd(keyWidth);
  process.stdout.write(`  \x1b[2m${padded}\x1b[0m ${value}\n`);
}

// ---------------------------------------------------------------------------
// Chats renderers
// ---------------------------------------------------------------------------

/**
 * Category gradient colors — start color of each gradient from categoryUtils.ts
 */
const CATEGORY_ANSI_COLORS: Record<string, [number, number, number]> = {
  software_development: [21, 93, 145],
  business_development: [0, 64, 64],
  medical_health: [253, 80, 160],
  legal_law: [35, 156, 255],
  openmates_official: [99, 102, 241],
  maker_prototyping: [234, 118, 0],
  marketing_sales: [255, 140, 0],
  finance: [17, 145, 6],
  design: [16, 16, 16],
  electrical_engineering: [35, 56, 136],
  movies_tv: [0, 194, 197],
  history: [73, 137, 242],
  science: [206, 91, 6],
  life_coach_psychology: [253, 178, 80],
  cooking_food: [253, 132, 80],
  activism: [245, 61, 0],
  general_knowledge: [222, 30, 102],
  onboarding_support: [99, 100, 255],
};

const CATEGORY_LABELS: Record<string, string> = {
  software_development: "Software Dev",
  business_development: "Business",
  medical_health: "Health",
  legal_law: "Legal",
  openmates_official: "OpenMates",
  maker_prototyping: "Maker",
  marketing_sales: "Marketing",
  finance: "Finance",
  design: "Design",
  electrical_engineering: "Electrical",
  movies_tv: "Movies & TV",
  history: "History",
  science: "Science",
  life_coach_psychology: "Psychology",
  cooking_food: "Cooking",
  activism: "Activism",
  general_knowledge: "General",
  onboarding_support: "Support",
};

/**
 * Solid 2-character colored square block — no text, pure color signal.
 * Used as a category indicator in list and conversation views.
 */
function ansiColorBlock(category: string | null): string {
  if (!category || !CATEGORY_ANSI_COLORS[category]) {
    return "\x1b[2m░░\x1b[0m"; // dim placeholder for uncategorized
  }
  const [r, g, b] = CATEGORY_ANSI_COLORS[category];
  return `\x1b[48;2;${r};${g};${b}m  \x1b[0m`;
}

/**
 * Colored block with mate name as text — used in conversation per-message headers.
 */
function ansiMateBlock(
  category: string | null,
  mateName: string | null,
): string {
  const label =
    mateName ??
    (category ? (CATEGORY_LABELS[category] ?? category) : "Assistant");
  if (!category || !CATEGORY_ANSI_COLORS[category]) {
    return `\x1b[2m${label}\x1b[0m`;
  }
  const [r, g, b] = CATEGORY_ANSI_COLORS[category];
  return `\x1b[48;2;${r};${g};${b}m\x1b[97m ${label} \x1b[0m`;
}

function formatTimestamp(ts: number | null): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function printChatsTable(result: ChatListPage): void {
  const { chats, total, page, limit, hasMore } = result;
  const start = (page - 1) * limit + 1;
  const end = start + chats.length - 1;
  const exampleOnly = chats.every((chat) => chat.source === "example");

  if (chats.length === 0) {
    console.log("No chats found.");
    return;
  }

  const totalPages = Math.ceil(total / limit);
  process.stdout.write(
    `\x1b[2m${exampleOnly ? "Example chats" : "Chats"} ${start}–${end} of ${total}  (page ${page}/${totalPages})\x1b[0m\n\n`,
  );

  for (const chat of chats) {
    const block = ansiColorBlock(chat.category);
    const time = formatTimestamp(chat.updatedAt);
    const title = chat.title ?? "(no title)";
    const idStr = chatHandle(chat);
    const sourceLabel = chat.source === "example" ? "  \x1b[33mEXAMPLE CHAT\x1b[0m" : "";

    // Line 1: colored block + timestamp
    process.stdout.write(`${block}  \x1b[2m${time}\x1b[0m${sourceLabel}\n`);
    // Line 2: bold title as headline
    process.stdout.write(`\x1b[1m${title}\x1b[0m\n`);
    // Line 3: full summary (no truncation)
    if (chat.summary) {
      process.stdout.write(`\x1b[2m${chat.summary}\x1b[0m\n`);
    }
    // Line 4: show command hint
    process.stdout.write(`\x1b[2m→ openmates chats show ${idStr}\x1b[0m\n`);
    // Separator
    process.stdout.write(`\x1b[2m${"─".repeat(60)}\x1b[0m\n`);
  }

  if (hasMore) {
    const nextPage = page + 1;
    const nextCmd = `chats list --page ${nextPage}${limit !== 10 ? ` --limit ${limit}` : ""}`;
    process.stdout.write(`\n\x1b[2mNext page: openmates ${nextCmd}\x1b[0m\n`);
  }
}

function chatHandle(chat: { slug?: string | null; shortId: string }): string {
  return chat.slug || chat.shortId;
}

function printChatMessagesTable(
  chat: { id?: string; title?: string | null },
  messages: Array<DecryptedMessage & { preview?: string }>,
): void {
  const title = chat.title ?? chat.id ?? "Chat";
  process.stdout.write(`\x1b[1m${title}\x1b[0m\n`);
  process.stdout.write(`\x1b[2m${messages.length} message${messages.length === 1 ? "" : "s"}\x1b[0m\n\n`);
  for (const message of messages) {
    const id = message.id;
    const time = formatTimestamp(message.createdAt || null);
    const preview = (message.preview ?? message.content.replace(/\s+/g, " ").trim().slice(0, 120)) || "(empty)";
    process.stdout.write(`${id}  ${message.role.padEnd(9)}  ${time}  ${preview}\n`);
  }
}

function printChatRewindResult(result: ChatRewindResult | Record<string, unknown>): void {
  const dryRun = result.dry_run === true;
  const deletedCount = dryRun
    ? Number(result.planned_deleted_message_count ?? 0)
    : Number(result.deleted_message_count ?? 0);
  const ids = dryRun
    ? result.planned_deleted_message_ids
    : result.deleted_message_ids;
  process.stdout.write(`${dryRun ? "Dry run" : "Rewound"} chat ${String(result.chat_id ?? "")}\n`);
  process.stdout.write(`${dryRun ? "Would delete" : "Deleted"} ${deletedCount} message${deletedCount === 1 ? "" : "s"}.\n`);
  if (Array.isArray(ids) && ids.length > 0) {
    process.stdout.write(`\x1b[2m${ids.map(String).join(", ")}\x1b[0m\n`);
  }
  const response = result.response;
  if (response && typeof response === "object" && "assistant" in response) {
    process.stdout.write(`\n${String((response as { assistant?: unknown }).assistant ?? "")}\n`);
  }
  if (dryRun) {
    process.stdout.write("\nRun again with --yes to apply this rewind.\n");
  }
}

/**
 * Send a message with live streaming output.
 *
 * Prints a typing indicator while waiting, streams content as it arrives
 * (diff-printing new characters), and renders inline embeds after completion.
 */
async function sendMessageStreaming(
  client: OpenMatesClient,
  params: {
    message: string;
    chatId?: string;
    projectId?: string;
    slug?: string;
    teamId?: string | null;
    personal?: boolean;
    incognito?: boolean;
    json?: boolean;
    autoApproveSubChats?: boolean;
    autoApproveMemories?: boolean;
    acceptTaskProposals?: boolean;
    piiDetection?: boolean;
    taskUpdateJobs?: boolean;
    anonymousLearningMode?: LearningModeContext;
    responseTimeoutMs?: number;
  },
  redactor?: OutputRedactor,
): Promise<{
  status: "completed" | "waiting_for_user" | "queued";
  chatId: string;
  messageId: string | null;
  assistant: string;
  category: string | null;
  modelName: string | null;
  mateName: string | null;
  followUpSuggestions: string[];
  taskEvents: TaskEventFrame[];
  pendingTaskUpdateJobs: PendingTaskUpdateJobFrame[];
  subChatEvents: SubChatEvent[];
  appSettingsMemoryRequests: Array<{
    requestId: string | null;
    requestedKeys: string[];
    approvedKeys: string[];
    entryCount: number;
  }>;
  acceptedTaskProposals: Array<Record<string, unknown>>;
} | WaitingForUserResult | SignupRequiredResult> {
  let newChatId: string | undefined;
  const preparationStartedAt = performance.now();
  let memorySnapshot: DecryptedMemoryEntry[] = [];
  const needsMemorySnapshot = client.hasSession() && (
    params.incognito !== true
    || params.piiDetection !== false
    || params.message.includes("@")
  );
  if (needsMemorySnapshot) {
    try {
      memorySnapshot = await client.listMemories({
        teamId: params.teamId,
        personal: params.personal,
      });
    } catch (error) {
      if (params.autoApproveMemories && params.incognito !== true) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to load memories for auto-approval: ${message}`);
      }
      // Keep high-confidence pattern detection active and preserve the
      // existing non-auto-approval behavior when memory loading is unavailable.
      memorySnapshot = [];
    }
  }
  const memorySnapshotMs = Math.round(performance.now() - preparationStartedAt);
  const redactorSeedStartedAt = performance.now();
  // Secrets are hidden in every message and file; --no-pii-detection leaves the rest readable.
  redactor?.initializeFromMemories(params.piiDetection === false ? memoriesWithProtectionOff(memorySnapshot) : memorySnapshot);
  const redactorSeedMs = Math.round(performance.now() - redactorSeedStartedAt);

  let headerPrinted = false;
  let typingShown = false;
  // Track which embed IDs we've already rendered during streaming
  const renderedEmbedIds = new Set<string>();
  // Track how much raw content we've processed (for diff-printing)
  let processedRawLength = 0;
  let previousStreamText = "";
  // Queue of embed IDs to render after streaming, with optional meta
  // from the JSON block for fallback rendering of unsynced embeds
  const pendingEmbedRenders: Array<{
    id: string;
    meta?: Record<string, unknown>;
  }> = [];

  const clearTyping = () => {
    if (typingShown) {
      process.stdout.write("\r\x1b[K");
      typingShown = false;
    }
  };

  const onStream = (event: StreamEvent) => {
    if (params.json) return;

    if (event.kind === "typing") {
      // Visible reasoning is handled by the TUI; keep line-mode typing compact.
      if (event.thinkingContent) return;
      const mateName =
        event.category && MATE_NAMES[event.category]
          ? MATE_NAMES[event.category]
          : "Mate";
      process.stdout.write(`\x1b[2m${mateName} is typing...\x1b[0m`);
      typingShown = true;
      return;
    }

    if (event.kind === "chunk" || event.kind === "done") {
      clearTyping();

      if (!headerPrinted) {
        const mateBlock = ansiMateBlock(event.category, null);
        const modelSuffix = event.modelName
          ? `  \x1b[2m${event.modelName}\x1b[0m`
          : "";
        process.stdout.write(`${SEP}\n`);
        process.stdout.write(`${mateBlock}${modelSuffix}\n`);
        process.stdout.write(`${SEP}\n`);
        headerPrinted = true;
      }

      // Process new content since last chunk using segment parsing.
      // This lets us detect embed JSON blocks as they arrive and queue
      // them for rendering at their natural position in the output.
      const raw = event.content;
      // Compare visible text, because continuations and finalization can replace
      // or move embed references without changing the prose already printed.
      const segments = parseMessageSegments(raw);
      for (const seg of segments) {
        if (seg.type === "embed") {
          if (!renderedEmbedIds.has(seg.value)) {
            renderedEmbedIds.add(seg.value);
            pendingEmbedRenders.push({ id: seg.value, meta: seg.meta });
          }
        }
      }
      const visibleText = segments.filter(seg => seg.type === "text")
        .map(seg => seg.value).join("").replace(/\n{3,}/g, "\n\n").trim();
      const delta = streamingTextDelta(previousStreamText, visibleText);
      if (visibleText) previousStreamText = visibleText;
      if (delta) process.stdout.write(redactor?.isInitialized ? redactor.redact(delta) : delta);
      processedRawLength = raw.length;
    }
  };

  const onSubChatEvent = (event: SubChatEvent) => {
    if (params.json) return;
    clearTyping();
    const payload = event.payload;
    if (event.type === "spawn_sub_chats") {
      const count = Array.isArray(payload.sub_chats) ? payload.sub_chats.length : 0;
      process.stderr.write(
        `\x1b[2mStarting ${count} sub-chat${count === 1 ? "" : "s"} for parallel research...\x1b[0m\n`,
      );
      return;
    }
    if (event.type === "sub_chat_progress") {
      const completed = typeof payload.completed === "number" ? payload.completed : null;
      const total = typeof payload.total === "number" ? payload.total : null;
      const status = typeof payload.status === "string" ? payload.status : "running";
      const progress = completed !== null && total !== null ? `${completed}/${total}` : status;
      process.stderr.write(`\x1b[2mSub-chats: ${progress} ${status}\x1b[0m\n`);
      return;
    }
    if (event.type === "sub_chat_confirmation_resolved") {
      const status = typeof payload.status === "string" ? payload.status : "resolved";
      process.stderr.write(`\x1b[2mSub-chat approval ${status}.\x1b[0m\n`);
      return;
    }
    if (event.type === "awaiting_user_input") {
      process.stderr.write(
        "\x1b[33mA sub-chat needs additional user input. Continue this chat in the web app if the parent cannot finish.\x1b[0m\n",
      );
    }
  };

  const onSubChatApprovalRequest = async (
    request: SubChatApprovalRequest,
  ): Promise<boolean> => {
    if (params.autoApproveSubChats) return true;
    clearTyping();
    const count = request.subChats.length;
    const remaining =
      request.remainingSubChats === null
        ? ""
        : ` (${request.remainingSubChats} remaining for this parent chat)`;
    process.stderr.write(
      `\x1b[33mDeep research wants to start ${count} additional sub-chat${count === 1 ? "" : "s"}${remaining}.\x1b[0m\n`,
    );
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await rl.question("Approve? [y/N] ");
      return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
    } finally {
      rl.close();
    }
  };

  const onProjectWriteApproval = process.stdin.isTTY
    ? async (request: ProjectWriteApprovalRequest): Promise<boolean> => {
        clearTyping();
        process.stderr.write(`\n${renderProjectWriteApprovalRequest(request)}\n`);
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        try {
          const answer = await rl.question("Apply this exact Project file change? [y/N] ");
          return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
        } finally {
          rl.close();
        }
      }
    : undefined;

  const onProjectReadApproval = process.stdin.isTTY
    ? async (request: ProjectReadApprovalRequest): Promise<boolean> => {
        clearTyping();
        process.stderr.write(`\n${renderProjectReadApprovalRequest(request)}\n`);
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        try {
          const answer = await rl.question("Read this exact ignored Project file? [y/N] ");
          return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
        } finally {
          rl.close();
        }
      }
    : undefined;

  const onRemoteCommandReview = async (review: RemoteCommandReview): Promise<RemoteCommandApprovalChoice | null | undefined> => {
    clearTyping();
    process.stderr.write(`\n${renderRemoteCommandReview(review)}\n`);
    const source = listRemoteAccessSources().find((item) => item.projectId === review.project_id && item.sourceId === review.source_id);
    const permissions = source ? loadRemoteCommandPermissions(source.rootPath) : null;
    const preset = permissions ? matchEnabledRemoteCommandPreset({
      config: permissions,
      projectId: review.project_id,
      policy: review.command,
      activeGrants: listRemoteCommandPresetGrants(),
    }) : null;
    if (preset && review.approval_requirement !== "one_run") {
      process.stderr.write(`Approved by enabled command preset ${preset.presetId}.\n`);
      return { kind: "preset", preset_id: preset.presetId, definition_digest: preset.definitionDigest };
    }
    if (!process.stdin.isTTY) return undefined;
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        try {
          const answer = await rl.question("Run this exact command once? [y/N] ");
          return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes"
            ? { kind: "one_run" }
            : null;
        } finally {
          rl.close();
        }
  };

  const onRemoteCommandEvent = async (event: DecryptedRemoteCommandEvent): Promise<void> => {
    if (params.json) return;
    clearTyping();
    process.stderr.write(`${renderRemoteCommandEvent(event)}\n`);
  };

  // ── Prepared embeds array (encrypted after real chat/message IDs exist) ────
  const preparedEmbeds: PreparedEmbed[] = [];

  // ── Mention resolution ─────────────────────────────────────────────
  // Parse @mentions in the message, resolve to backend wire syntax.
  // If any mentions fail to resolve, show error and abort.
  let finalMessage = params.message;
  let resolvedWikipediaMentions: Awaited<ReturnType<typeof resolveWikipediaMentions>>["resolved"] = [];
  const isTeamAiTrigger = params.personal !== true && (typeof params.teamId === "string" || Boolean(client.getActiveTeamId()));
  if (params.message.includes("@")) {
    try {
      const defaultWikipediaLanguage = process.env.OPENMATES_LANGUAGE
        ?? Intl.DateTimeFormat().resolvedOptions().locale
        ?? "en";
      const wikipediaResult = await resolveWikipediaMentions(
        params.message,
        defaultWikipediaLanguage,
        (query, language, limit) => client.searchWikipediaTitles(query, language, limit),
      );
      resolvedWikipediaMentions = wikipediaResult.resolved;
      const mentionCtx = await client.buildMentionContext({ memorySnapshot });
      const parsed = parseMentions(wikipediaResult.processedMessage, mentionCtx);
      finalMessage = parsed.processedMessage;

      // Report unresolved mentions as errors
      const unresolvedMentions = parsed.unresolved.filter(
        (mention) => !(isTeamAiTrigger && mention.original.toLowerCase() === "@openmates"),
      );
      if (unresolvedMentions.length > 0) {
        clearTyping();
        for (const u of unresolvedMentions) {
          process.stderr.write(
            `\x1b[31mError:\x1b[0m Unknown mention ${u.original}\n`,
          );
          if (u.suggestions.length > 0) {
            process.stderr.write(
              `  Did you mean: ${u.suggestions.join(", ")}?\n`,
            );
          }
        }
        process.stderr.write(
          "\nUse \x1b[2mopenmates mentions list\x1b[0m to see all available mentions.\n",
        );
        process.exit(1);
      }

      // Process file @path references into proper encrypted embeds
      if (parsed.filePaths.length > 0) {
        if (!client.hasSession()) {
          clearTyping();
          const result: SignupRequiredResult = {
            status: "signup_required",
            reason: "file_upload_requires_signup",
            signup_required: true,
            message: "File uploads require signup. Your message text can be kept as a draft, but files must be attached after creating an account.",
          };
          if (!params.json) {
            process.stderr.write(`${result.message}\n`);
          }
          return result;
        }

        const fileResult = await processFilesAsync(parsed.filePaths, redactor ?? null);

        // Report blocked files
        for (const b of fileResult.blocked) {
          clearTyping();
          process.stderr.write(
            `\x1b[31mBlocked:\x1b[0m @${b.path} — ${b.error}\n`,
          );
        }

        // Report file errors
        for (const e of fileResult.errors) {
          clearTyping();
          process.stderr.write(
            `\x1b[31mError:\x1b[0m @${e.path} — ${e.error}\n`,
          );
        }

        // Abort if any blocked or errors
        if (fileResult.blocked.length > 0 || fileResult.errors.length > 0) {
          process.exit(1);
        }

        // Show processed files confirmation
        if (fileResult.embeds.length > 0 && !params.json) {
          clearTyping();
          for (const fe of fileResult.embeds) {
            const suffix = fe.zeroKnowledge
              ? " (zero-knowledge)"
              : fe.secretsRedacted
                ? " (secrets redacted)"
                : fe.requiresUpload
                  ? " (uploading...)"
                  : "";
            process.stderr.write(
              `\x1b[2m  \x1b[36m@${fe.displayName}\x1b[2m${suffix}\x1b[0m\n`,
            );
          }
        }

        // Paid file processing happens before the send. Allocate the same
        // chat ID the send will use, so its usage is attributed from the start.
        let uploadChatId: string | undefined;
        if (!params.incognito && fileResult.embeds.some((entry) => entry.requiresUpload)) {
          if (params.chatId) {
            uploadChatId = await client.resolveFullChatId(params.chatId, {
              teamId: params.teamId,
              personal: params.personal,
            });
            if (!uploadChatId) throw new Error("Chat could not be resolved for upload usage.");
          } else {
            newChatId ??= client.preparedNewChatId();
            uploadChatId = newChatId;
          }
        }
        for (const fe of fileResult.embeds) {
          if (fe.requiresUpload && fe.localPath) {
            try {
              const session = client.getSession();
              const uploadResult = await uploadFile(fe.localPath, session, { chatId: uploadChatId });
              adoptUploadEmbedId(fe.embed, uploadResult.embed_id);

              const embedType = fe.embed.type;
              const audioTranscription =
                embedType === "audio-recording"
                  ? await transcribeUploadedAudio(
                      uploadResult,
                      fe.displayName,
                      session,
                      { chatId: uploadChatId, requestId: fe.embed.embedId },
                    )
                  : null;
              const embedRef = fe.embed.embedRef ?? createEmbedRef(embedType, uploadResult.embed_id);
              fe.embed.embedRef = embedRef;

              const uploadedContent =
                embedType === "audio-recording"
                  ? {
                      app_id: "audio",
                      skill_id: "transcribe",
                      type: "audio-recording",
                      status: "finished",
                      filename: fe.displayName,
                      embed_ref: embedRef,
                      mime_type: uploadResult.content_type,
                      transcript: audioTranscription?.transcript ?? null,
                      transcript_original: audioTranscription?.transcript_original ?? null,
                      transcript_corrected: audioTranscription?.transcript_corrected ?? null,
                      use_corrected: audioTranscription?.use_corrected ?? null,
                      correction_model: audioTranscription?.correction_model ?? null,
                      model: audioTranscription?.model ?? null,
                      waveform: audioTranscription?.waveform ?? null,
                      s3_base_url: uploadResult.s3_base_url,
                      files: uploadResult.files,
                      aes_key: uploadResult.aes_key,
                      aes_nonce: uploadResult.aes_nonce,
                      vault_wrapped_aes_key: uploadResult.vault_wrapped_aes_key,
                    }
                  : embedType === "pdf"
                    ? {
                        type: "pdf",
                        status: "processing",
                        filename: fe.displayName,
                        embed_ref: embedRef,
                        page_count: uploadResult.page_count ?? null,
                        content_hash: uploadResult.content_hash,
                        s3_base_url: uploadResult.s3_base_url,
                        files: uploadResult.files,
                        aes_key: uploadResult.aes_key,
                        aes_nonce: uploadResult.aes_nonce,
                        vault_wrapped_aes_key: uploadResult.vault_wrapped_aes_key,
                      }
                    : {
                        type: "image",
                        app_id: "images",
                        skill_id: "upload",
                        status: "finished",
                        filename: fe.displayName,
                        embed_ref: embedRef,
                        content_hash: uploadResult.content_hash,
                        s3_base_url: uploadResult.s3_base_url,
                        files: uploadResult.files,
                        aes_key: uploadResult.aes_key,
                        aes_nonce: uploadResult.aes_nonce,
                        vault_wrapped_aes_key: uploadResult.vault_wrapped_aes_key,
                        ai_detection: uploadResult.ai_detection,
                      };

              // Update the embed with upload server response data.
              fe.embed.content = toonEncodeContent(uploadedContent);
              fe.embed.status = embedType === "pdf" ? "processing" : "finished";
              fe.embed.contentHash = uploadResult.content_hash;

              fe.referenceBlock = embedType === "audio-recording"
                ? createEmbedJsonReferenceBlock(embedType, uploadResult.embed_id)
                : createEmbedReferenceBlock(embedRef);

              if (!params.json) {
                process.stderr.write(
                  `\x1b[32m  \u2713\x1b[0m \x1b[2m${fe.displayName} uploaded\x1b[0m\n`,
                );
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              process.stderr.write(
                `\x1b[31mUpload failed:\x1b[0m ${fe.displayName} — ${msg}\n`,
              );
              process.exit(1);
            }
          }
        }

        // Remove @path tokens from the message text
        for (const fp of parsed.filePaths) {
          finalMessage = finalMessage.replace(
            new RegExp(
              `@${fp.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}`,
              "g",
            ),
            "",
          );
        }
        finalMessage = finalMessage.trim();

        // Append embed reference blocks to the message
        const embedRefs = formatEmbedsForMessage(fileResult.embeds);
        if (embedRefs) {
          finalMessage += embedRefs;
        }

        preparedEmbeds.push(...fileResult.embeds.map((fileEmbed) => fileEmbed.embed));
      }

      // Show resolved mentions as confirmation
      const resolvedMentions = [...resolvedWikipediaMentions, ...parsed.resolved];
      if (resolvedMentions.length > 0 && !params.json) {
        clearTyping();
        for (const r of resolvedMentions) {
          const typeLabel = r.type.replace("_", " ");
          process.stderr.write(
            `\x1b[2m  ${r.original} → ${r.displayName} (${typeLabel})\x1b[0m\n`,
          );
        }
      }

    } catch (error) {
      clearTyping();
      const alternatives = error instanceof Error && "alternatives" in error
        ? (error as Error & { alternatives?: string[] }).alternatives ?? []
        : [];
      process.stderr.write(
        `\x1b[31mError:\x1b[0m Failed to process mentions or file attachments - ${error instanceof Error ? error.message : String(error)}\n`,
      );
      if (alternatives.length > 0) {
        process.stderr.write(`  Choose one of: ${alternatives.join(", ")}\n`);
      }
      process.exit(1);
    }
  }

  if (
    isTeamAiTrigger &&
    params.message.toLowerCase().includes("@openmates") &&
    !finalMessage.toLowerCase().includes("@openmates")
  ) {
    finalMessage = `@openmates ${finalMessage}`.trim();
  }

  const piiResult = redactor?.isInitialized
    ? redactor.redactWithMappings(finalMessage)
    : { redacted: finalMessage, mappings: [] };
  finalMessage = piiResult.redacted;

  if (!client.hasSession()) {
    let result: Awaited<ReturnType<OpenMatesClient["sendAnonymousMessage"]>>;
    try {
      result = await client.sendAnonymousMessage({
        message: finalMessage,
        piiMappings: piiResult.mappings,
        piiDetection: params.piiDetection !== false,
        onPrivacyProgress: (done, total) => { if (done < total) process.stderr.write(`Offline personal-data scan: ${Math.floor(done * 100 / total)}%\n`); },
        learningMode: params.anonymousLearningMode,
      });
    } finally {
      clearTyping();
    }
    if (!params.json) {
      const mateBlock = ansiMateBlock(result.category, result.mateName);
      const modelSuffix = result.modelName
        ? `  \x1b[2m${result.modelName}\x1b[0m`
        : "";
      process.stdout.write(`${SEP}\n`);
      process.stdout.write(`${mateBlock}${modelSuffix}\n`);
      process.stdout.write(`${SEP}\n`);
      process.stdout.write(`${result.assistant}\n`);
    }
    return { ...result, taskEvents: [], pendingTaskUpdateJobs: [], acceptedTaskProposals: [] };
  }

  const urlResult = prepareUrlEmbeds(finalMessage);
  finalMessage = urlResult.message;
  preparedEmbeds.push(...urlResult.embeds);

  if (process.env.OPENMATES_DEBUG === "1") {
    console.error(`[cli preparation] pre_sdk_ms=${Math.round(performance.now() - preparationStartedAt)} memory_snapshot_ms=${memorySnapshotMs} redactor_seed_ms=${redactorSeedMs}`);
  }
  const result = await client.sendMessage({
      message: finalMessage,
      chatId: params.chatId,
      newChatId,
      projectId: params.projectId,
      onProjectWriteApproval,
      onProjectReadApproval,
      onRemoteCommandReview,
      onRemoteCommandEvent,
      slug: params.slug,
      teamId: params.teamId,
    personal: params.personal,
    incognito: params.incognito,
    onStream,
    onSubChatEvent,
    onSubChatApprovalRequest,
    autoApproveSubChats: params.autoApproveSubChats,
    autoApproveMemories: params.autoApproveMemories,
    taskUpdateJobs: params.taskUpdateJobs,
    responseTimeoutMs: params.responseTimeoutMs,
    memorySnapshot,
    preparedEmbeds: preparedEmbeds.length > 0 ? preparedEmbeds : undefined,
    piiDetection: params.piiDetection !== false,
    onPrivacyProgress: (done, total) => { if (done < total) process.stderr.write(`Offline personal-data scan: ${Math.floor(done * 100 / total)}%\n`); },
    piiMappings: [...(redactor?.getMappings() ?? []), ...piiResult.mappings].map((mapping) => ({
      placeholder: mapping.placeholder,
      original: mapping.original,
      type: mapping.type,
    })),
  });

  clearTyping();

  const acceptedTaskProposals = params.acceptTaskProposals === true && result.status === "completed"
    ? await acceptChatTaskProposals(client, result.chatId, result.taskProposals, `${finalMessage}\n\n${result.assistant}`)
    : [];

  if (result.status === "queued") {
    if (!params.json) process.stderr.write("Message queued for this chat. It will run after the active response finishes.\n");
    return { ...result, acceptedTaskProposals: [] };
  }

  if (result.status === "waiting_for_user") {
    const question = parseInteractiveQuestionBlock(result.assistant);
    if (params.json && question) {
      return toWaitingForUserResult({
        chatId: result.chatId,
        messageId: result.messageId ?? "",
        parentId: result.chatId,
        question,
      });
    }

    if (!params.json) {
      process.stderr.write(
        "\x1b[33mOpenMates needs more input to continue.\x1b[0m\n" +
          "Continue in the web app, or rerun with --json to inspect the structured waiting state.\n",
      );
    }
    return { ...result, acceptedTaskProposals: [] };
  }

  if (!params.json) {
    if (!headerPrinted) {
      const mateBlock = ansiMateBlock(result.category, result.mateName);
      const modelSuffix = result.modelName
        ? `  \x1b[2m${result.modelName}\x1b[0m`
        : "";
      process.stdout.write(`${SEP}\n`);
      process.stdout.write(`${mateBlock}${modelSuffix}\n`);
      process.stdout.write(`${SEP}\n`);
    }

    // Render all embeds that were queued during streaming.
    // They appear after the text for now — the AI writes embed JSON before
    // the prose, so they should have been queued first. We also render
    // any embeds from the final content that weren't seen during streaming.
    const finalSegments = parseMessageSegments(result.assistant);
    const streamed = processedRawLength > 0;

    if (!streamed) {
      // No streaming happened — render everything from final content
      for (const seg of finalSegments) {
        if (seg.type === "embed") {
          try {
            const embed = await client.getEmbed(seg.value);
            await renderEmbedPreview(embed, client);
          } catch {
            renderEmbedFromMeta(seg.value, seg.meta);
          }
        } else {
          const cleaned = seg.value.replace(/\n{3,}/g, "\n\n");
          if (cleaned.trim()) process.stdout.write(cleaned);
        }
      }
      process.stdout.write("\n");
    } else {
      // Streaming happened — render queued embeds + any new ones
      process.stdout.write("\n");
      for (const seg of finalSegments) {
        if (seg.type === "embed" && !renderedEmbedIds.has(seg.value)) {
          pendingEmbedRenders.push({ id: seg.value, meta: seg.meta });
          renderedEmbedIds.add(seg.value);
        }
      }
    }

    // Now render all queued embed previews
    for (const entry of pendingEmbedRenders) {
      try {
        const embed = await client.getEmbed(entry.id);
        await renderEmbedPreview(embed, client);
      } catch {
        renderEmbedFromMeta(entry.id, entry.meta);
      }
    }

    const shortId = result.chatId.slice(0, 8);
    process.stdout.write(`${SEP}\n`);

    // Show follow-up suggestions if the post-processor returned any.
    // These are persisted per-chat and appear in `chats show` as well.
    if (result.followUpSuggestions.length > 0) {
      process.stdout.write(`\x1b[2mSuggested follow-ups:\x1b[0m\n`);
      for (const suggestion of result.followUpSuggestions) {
        const escapedSuggestion = suggestion.replace(/"/g, '\\"');
        process.stdout.write(
          `  \x1b[2m• ${suggestion}\x1b[0m\n` +
            `    \x1b[2mopenmates chats send --chat ${shortId} "${escapedSuggestion}"\x1b[0m\n`,
        );
      }
      process.stdout.write(`${SEP}\n`);
    }

    if (result.taskEvents.length > 0) {
      process.stdout.write(`\x1b[2mTask updates:\x1b[0m\n`);
      for (const event of result.taskEvents) {
        process.stdout.write(`  \x1b[2m- ${formatTaskEvent(event)}\x1b[0m\n`);
      }
      process.stdout.write(`${SEP}\n`);
    }

    if (result.pendingTaskUpdateJobs.length > 0) {
      const count = result.pendingTaskUpdateJobs.length;
      process.stdout.write(
        `\x1b[2mPending encrypted task update${count === 1 ? "" : "s"}: ${count}\x1b[0m\n` +
          `${SEP}\n`,
      );
    }

    process.stdout.write(
      `\x1b[2mContinue: openmates chats send --chat ${shortId} "your message"\x1b[0m\n` +
        `\x1b[2mHistory:  openmates chats show ${shortId}\x1b[0m\n`,
    );
  }

  return { ...result, acceptedTaskProposals };
}

function formatTaskEvent(event: TaskEventFrame): string {
  const taskLabel = event.short_id || event.task_id;
  const title = event.title ? ` "${event.title}"` : "";
  const status = event.status ? ` (${event.status})` : "";
  const reason = event.reason ? `: ${event.reason}` : "";
  switch (event.event_type) {
    case "created":
      return `${taskLabel} created${title}${status}`;
    case "updated":
      return `${taskLabel} updated${title}${status}`;
    case "blocked":
      return `${taskLabel} blocked${reason}`;
    case "completed":
      return `${taskLabel} completed${title}`;
    case "unblocked":
      return `${taskLabel} unblocked`;
    default:
      return `${taskLabel} ${event.event_type}${title}${status}${reason}`;
  }
}

async function acceptChatTaskProposals(
  client: OpenMatesClient,
  chatId: string,
  proposals: Array<{
    title: string;
    description?: string | null;
    status?: UserTaskStatus;
    assignee_type?: "openmates" | "user";
  }>,
  fallbackText: string,
): Promise<Array<Record<string, unknown>>> {
  let proposalsToAccept = proposals;
  if (proposalsToAccept.length === 0 && fallbackText.trim()) {
    const extractionText = buildTaskProposalFallbackText(fallbackText);
    proposalsToAccept = await client.extractUserTaskProposals({
      correctedText: extractionText,
      contextChatId: chatId,
    });
  }
  if (proposalsToAccept.length === 0) return [];
  const masterKey = client.getMasterKeyBytes();
  const accepted: Array<Record<string, unknown>> = [];
  for (const proposal of proposalsToAccept) {
    const input = await buildCreateUserTaskInput(masterKey, {
      title: proposal.title,
      description: proposal.description ?? "",
      status: proposal.status,
      assign: proposal.assignee_type ?? "user",
      chatId,
    });
    const created = await client.createUserTask(input);
    const decrypted = await decryptUserTask(created, masterKey);
    accepted.push(taskToJson(decrypted));
  }
  return accepted;
}

function buildTaskProposalFallbackText(text: string): string {
  const seen = new Set<string>();
  const bulletLines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[-*•]\s+/.test(line))
    .map((line) => line.replace(/^([-*•]\s*)\[[ xX]\]\s*/, "$1"))
    .filter((line) => {
      const key = line.replace(/^[-*•]\s+/, "").trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return bulletLines.length > 0 ? bulletLines.join("\n") : text;
}

function printIncognitoNoHistoryNotice(json: boolean): void {
  const message =
    "Incognito chats are not stored. There is no incognito history to show or clear.";
  if (json) {
    printJson({ history: [], stored: false, message });
    return;
  }
  console.log(message);
}

const SEP = `\x1b[2m${"─".repeat(60)}\x1b[0m`;

/**
 * Render an embed preview from the inline JSON metadata when the embed
 * is not found in the sync cache (failed, processing, or not yet synced).
 */
function renderEmbedFromMeta(
  embedId: string,
  meta?: Record<string, unknown>,
): void {
  const shortId = embedId.slice(0, 8);
  if (!meta) {
    process.stdout.write(
      `\x1b[2m┌─\x1b[0m \x1b[33m⟳\x1b[0m \x1b[1membed\x1b[0m  \x1b[33mProcessing...\x1b[0m\n`,
    );
    process.stdout.write(`\x1b[2m└─ openmates embeds show ${shortId}\x1b[0m\n`);
    return;
  }

  const app = typeof meta.app_id === "string" ? meta.app_id : "";
  const skill = typeof meta.skill_id === "string" ? meta.skill_id : "";
  const label = skill ? `${app}/${skill}` : app || "embed";
  const query = typeof meta.query === "string" ? `  · "${meta.query}"` : "";
  const provider =
    typeof meta.provider === "string" ? `  via ${meta.provider}` : "";

  // Mark as Processing (not in cache = not finished)
  process.stdout.write(
    `\x1b[2m┌─\x1b[0m \x1b[33m⟳\x1b[0m \x1b[1m${label}\x1b[0m${query}\x1b[2m${provider}\x1b[0m  \x1b[33mProcessing...\x1b[0m\n`,
  );
  process.stdout.write(`\x1b[2m└─ openmates embeds show ${shortId}\x1b[0m\n`);
}

/**
 * Render message text with embed references resolved.
 *
 * Embed references in message content use markdown link syntax:
 * - `[!](embed:slug)` — block-level preview badge (rendered as child embed preview)
 * - `[text](embed:slug)` — inline text badge (rendered as "text [↗ domain]")
 *
 * The embedRefIndex maps slugs to decrypted embeds so we can render them.
 * Falls back to displaying the slug domain when the embed can't be resolved.
 */
async function renderMessageText(
  text: string,
  embedRefIndex: Map<string, import("./client.js").DecryptedEmbed>,
  client: import("./client.js").OpenMatesClient,
): Promise<void> {
  // Split text into segments: regular text vs embed reference lines.
  // Process line-by-line to handle [!](embed:...) block refs properly.
  const lines = text.split("\n");
  const outputLines: string[] = [];

  for (const line of lines) {
    // Check for block-level embed refs: [!](embed:slug) or [](embed:slug)
    // These may appear alone on a line or with whitespace
    const blockMatch = line.match(/^\s*\[!?\]\(embed:([^)]+)\)\s*$/);
    if (blockMatch) {
      // Flush any pending text before rendering embed blocks
      if (outputLines.length > 0) {
        const flushed = outputLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
        if (flushed) process.stdout.write(`${flushed}\n`);
        outputLines.length = 0;
      }

      const slug = blockMatch[1];
      const embed = embedRefIndex.get(slug);
      if (embed) {
        await renderEmbedPreview(embed, client);
      } else {
        // Unresolved block ref — show slug as hint
        const domain = slug.replace(/-[A-Za-z0-9]{3}$/, "");
        process.stdout.write(
          `\x1b[2m┌─\x1b[0m \x1b[33m?\x1b[0m \x1b[2m${domain}\x1b[0m\n` +
            `\x1b[2m└─ (embed not in cache)\x1b[0m\n`,
        );
      }
      continue;
    }

    // Replace inline embed refs: [text](embed:slug) → "text [↗ domain]"
    const processed = line.replace(
      /\[([^\]]+)\]\(embed:([^)]+)\)/g,
      (_match, displayText: string, slug: string) => {
        const embed = embedRefIndex.get(slug);
        if (embed) {
          // Use the embed's URL or text preview for extra context
          const url =
            typeof embed.content?.url === "string" ? embed.content.url : null;
          const domain = url
            ? new URL(url).hostname.replace(/^www\./, "")
            : slug.replace(/-[A-Za-z0-9]{3}$/, "");
          return `${displayText} \x1b[2m[↗ ${domain}]\x1b[0m`;
        }
        // Unresolved — show slug domain as fallback
        const domain = slug.replace(/-[A-Za-z0-9]{3}$/, "");
        return `${displayText} \x1b[2m[↗ ${domain}]\x1b[0m`;
      },
    );
    outputLines.push(processed);
  }

  // Flush remaining text
  if (outputLines.length > 0) {
    const flushed = outputLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (flushed) process.stdout.write(`${flushed}\n`);
  }
}

/**
 * Render a full chat conversation with messages, colored mate blocks, and inline embed content.
 *
 * Layout per message:
 *   ────────────────────────
 *    You   2026-03-16 18:17   (or mate block for assistant)
 *   ────────────────────────
 *   message text
 *   [embed blocks inline at their json block positions]
 *
 * After last message:
 *   ────────────────────────
 */
async function printChatConversation(
  client: OpenMatesClient,
  chat: {
    id: string;
    shortId: string;
    slug?: string | null;
    title: string | null;
    category: string | null;
    mateName: string | null;
    updatedAt: number | null;
  },
  messages: DecryptedMessage[],
  followUpSuggestions?: string[],
  options: { example?: boolean } = {},
): Promise<void> {
  const block = ansiColorBlock(chat.category);
  const title = chat.title ?? "(no title)";
  const ts = formatTimestamp(chat.updatedAt);

  if (options.example) {
    process.stdout.write("\x1b[33mEXAMPLE CHAT\x1b[0m\n");
    process.stdout.write("\x1b[2mThis is a public example chat. Log in to create and sync your own private chats.\x1b[0m\n\n");
  }

  // Header: colored block + date + # Title
  const handle = chatHandle(chat);
  process.stdout.write(`${block}  \x1b[2m${handle}  ${ts}\x1b[0m\n`);
  process.stdout.write(`\x1b[1;4m# ${title}\x1b[0m\n\n`);

  if (messages.length === 0) {
    process.stdout.write("\x1b[2m(no messages)\x1b[0m\n");
    return;
  }

  // Collect parent embed IDs from message JSON blocks, then build a
  // slug → DecryptedEmbed index for only their child embeds.
  // This avoids decrypting all 2000+ embeds in the cache.
  const parentEmbedIds = new Set<string>();
  for (const msg of messages) {
    if (!msg.content) continue;
    const segs = parseMessageSegments(msg.content);
    for (const seg of segs) {
      if (seg.type === "embed" && seg.value) {
        parentEmbedIds.add(seg.value);
      }
    }
  }
  // Also check if any message text contains embed: refs at all
  const hasEmbedRefs = !options.example && messages.some(
    (m) => m.content && /\(embed:[^)]+\)/.test(m.content),
  );
  const embedRefIndex = hasEmbedRefs
    ? await client.buildEmbedRefIndex(parentEmbedIds)
    : new Map<string, import("./client.js").DecryptedEmbed>();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const msgTs = formatTimestamp(msg.createdAt);

    // ── Separator + sender header ──────────────────────────────────────────
    process.stdout.write(`${SEP}\n`);

    if (msg.role === "user") {
      process.stdout.write(`\x1b[1mYou\x1b[0m  \x1b[2m${msgTs}\x1b[0m\n`);
    } else if (msg.role === "assistant" || msg.role === "ai") {
      const msgCategory = msg.category ?? chat.category;
      const msgMateName = msgCategory
        ? (MATE_NAMES[msgCategory] ?? chat.mateName)
        : chat.mateName;
      const mateBlock = ansiMateBlock(msgCategory, msgMateName);
      const modelSuffix = msg.modelName
        ? `  \x1b[2m${msg.modelName}\x1b[0m`
        : "";
      process.stdout.write(
        `${mateBlock}${modelSuffix}  \x1b[2m${msgTs}\x1b[0m\n`,
      );
    } else {
      process.stdout.write(`\x1b[2m${msg.role}  ${msgTs}\x1b[0m\n`);
    }

    process.stdout.write(`${SEP}\n`);

    // ── Message body: text + inline embeds at their actual positions ───────
    if (msg.content) {
      const segments = parseMessageSegments(msg.content);

      for (const seg of segments) {
        if (seg.type === "embed") {
          try {
            const embed = await client.getEmbed(seg.value);
            await renderEmbedPreview(embed, client);
          } catch {
            // Embed not in cache — render from inline JSON metadata if available.
            // This handles embeds that failed/are processing and weren't synced.
            renderEmbedFromMeta(seg.value, seg.meta);
          }
        } else {
          await renderMessageText(seg.value, embedRefIndex, client);
        }
      }
    }

    // NOTE: Skill embeds (web/search, events/search, etc.) are associated
    // with the user's message via hashed_message_id, but they are rendered
    // inline in the assistant's message where the AI placed the ```json
    // embed reference. We do NOT render msg.embedIds here — that caused
    // the duplicate embed display bug. User-attached files (images, PDFs)
    // are embedded in the user message content itself as json blocks.
  }

  // Final closing separator
  process.stdout.write(`${SEP}\n`);

  // Show follow-up suggestions if available for this chat.
  // These are generated by the post-processor and persisted per-chat.
  if (followUpSuggestions && followUpSuggestions.length > 0) {
    process.stdout.write(`\x1b[2mSuggested follow-ups:\x1b[0m\n`);
    for (const suggestion of followUpSuggestions) {
      const escapedSuggestion = suggestion.replace(/"/g, '\\"');
      process.stdout.write(
        `  \x1b[2m• ${suggestion}\x1b[0m\n` +
          `    \x1b[2mopenmates chats send --chat ${handle} "${escapedSuggestion}"\x1b[0m\n`,
      );
    }
    process.stdout.write(`${SEP}\n`);
  }

  process.stdout.write(
    options.example
      ? `\x1b[2mOpen in browser: openmates chats open ${handle}\x1b[0m\n`
      : `\x1b[2mContinue: openmates chats send --chat ${handle} "your message"\x1b[0m\n`,
  );
}

/**
 * Print chat conversation in raw mode — shows the original decrypted message
 * content without any embed rendering or text cleaning. Useful for debugging
 * how the AI wrote embed references and understanding the underlying format.
 */
async function printChatConversationRaw(
  chat: {
    id: string;
    shortId: string;
    slug?: string | null;
    title: string | null;
    category: string | null;
    mateName: string | null;
    updatedAt: number | null;
  },
  messages: DecryptedMessage[],
  options: { example?: boolean } = {},
): Promise<void> {
  const title = chat.title ?? "(no title)";
  const ts = formatTimestamp(chat.updatedAt);

  if (options.example) {
    process.stdout.write("EXAMPLE CHAT\n");
    process.stdout.write("This is a public example chat. Log in to create and sync your own private chats.\n\n");
  }

  process.stdout.write(`\x1b[2m${chatHandle(chat)}  ${ts}\x1b[0m\n`);
  process.stdout.write(`\x1b[1;4m# ${title}\x1b[0m  \x1b[2m(raw)\x1b[0m\n\n`);

  if (messages.length === 0) {
    process.stdout.write("\x1b[2m(no messages)\x1b[0m\n");
    return;
  }

  for (const msg of messages) {
    const msgTs = formatTimestamp(msg.createdAt);

    process.stdout.write(`${SEP}\n`);

    const role =
      msg.role === "user"
        ? "You"
        : (msg.senderName ?? msg.role);
    process.stdout.write(`\x1b[1m${role}\x1b[0m  \x1b[2m${msgTs}\x1b[0m\n`);
    process.stdout.write(`${SEP}\n`);

    if (msg.content) {
      process.stdout.write(`${msg.content}\n`);
    } else {
      process.stdout.write("\x1b[2m(empty)\x1b[0m\n");
    }
  }

  process.stdout.write(`${SEP}\n`);
}

// Legacy renderInlineEmbed and printEmbedDetail removed — replaced by
// renderEmbedPreview() and renderEmbedFullscreen() in embedRenderers.ts.

// ---------------------------------------------------------------------------
// Apps renderers
// ---------------------------------------------------------------------------

interface SkillMetadata {
  cli_usage?: string;
  cli_parameters?: Array<{ name: string; required: boolean; description: string }>;
  credits_per_started_minute?: number;
  id: string;
  name: string;
  description?: string;
  providers?: Array<{
    provider?: string;
    name?: string;
    description?: string;
    pricing?: unknown;
  }>;
}

interface AppMetadata {
  id: string;
  name: string;
  description?: string;
  skills?: SkillMetadata[];
  focus_modes?: Array<{ id: string; name: string; description?: string }>;
  memories?: Array<{id: string; title: string; description: string; body: string; source: 'app'; app_id: string}>;
  settings_and_memories?: Array<{
    id: string;
    name: string;
    description?: string;
  }>;
}

interface AppsListResponse {
  apps?: AppMetadata[];
}

function printAppsList(data: AppsListResponse): void {
  const apps =
    data?.apps ?? (Array.isArray(data) ? (data as AppMetadata[]) : []);
  if (apps.length === 0) {
    console.log("No apps available.");
    return;
  }
  header(`Apps  (${apps.length})\n`);
  for (const app of apps) {
    const skillCount = app.skills?.length ?? 0;
    process.stdout.write(
      `\x1b[1m${app.name ?? app.id}\x1b[0m  \x1b[2m${app.id}\x1b[0m  ` +
        `\x1b[2m${skillCount} skill${skillCount !== 1 ? "s" : ""}\x1b[0m\n`,
    );
    if (app.description) {
      process.stdout.write(`  \x1b[2m${app.description}\x1b[0m\n`);
    }
    if (app.skills && app.skills.length > 0) {
      for (const skill of app.skills) {
        process.stdout.write(
          `    \x1b[36m${app.id} ${skill.id}\x1b[0m` +
            (skill.name !== skill.id ? `  \x1b[2m${skill.name}\x1b[0m` : "") +
            "\n",
        );
      }
    }
    console.log();
  }
  console.log(
    `\x1b[2mInspect: openmates apps skill-info <app-id> <skill-id>\x1b[0m`,
  );
}

async function printAppInfo(
  client: OpenMatesClient,
  data: AppMetadata,
): Promise<void> {
  header(`${data.name ?? data.id}  \x1b[2m(${data.id})\x1b[0m`);
  if (data.description) {
    console.log(`\n${data.description}\n`);
  } else {
    console.log();
  }

  const skills = data.skills ?? [];
  if (skills.length > 0) {
    process.stdout.write(`\x1b[1mSkills\x1b[0m\n`);
    for (const skill of skills) {
      process.stdout.write(
        `  \x1b[36m${skill.id}\x1b[0m  ${skill.name ?? skill.id}\n`,
      );
      if (skill.description) {
        process.stdout.write(`    \x1b[2m${skill.description}\x1b[0m\n`);
      }
      const providers = skill.providers ?? [];
      if (providers.length > 0) {
        const names = providers.map((p) => p.name ?? p.provider).join(", ");
        process.stdout.write(`    \x1b[2mProviders: ${names}\x1b[0m\n`);
      }
      // Show required input parameters inline (compact) — use --help for full detail
      const params = await client
        .getSkillSchema(data.id, skill.id)
        .catch(() => []);
      const required = params.filter((p) => p.required);
      if (required.length > 0) {
        // Show name + a short type hint (strip "array of {...}" to just "array")
        const reqStr = required
          .map((p) => {
            const shortType = p.type.startsWith("array of") ? "array" : p.type;
            return `${p.name} \x1b[2m(${shortType})\x1b[0m`;
          })
          .join("  ");
        process.stdout.write(`    \x1b[2mRequired:\x1b[0m ${reqStr}\n`);
        process.stdout.write(
          `    \x1b[2mopenmates apps skill-info ${data.id} ${skill.id}  for details\x1b[0m\n`,
        );
      }
      const exampleCount = listExampleChatsForSkill(data.id, skill.id).length;
      if (exampleCount > 0) {
        process.stdout.write(
          `    \x1b[2mExamples: openmates apps examples ${data.id} ${skill.id} (${exampleCount})\x1b[0m\n`,
        );
      }
    }
    console.log();
  }

  if (data.memories?.length) {
    console.log('Memories · App-provided · Read-only · Loaded automatically when relevant');
    for (const memory of data.memories) console.log(`  ${memory.title} (${memory.id})
    ${memory.description}`);
    console.log();
  }

  const focuses = data.focus_modes ?? [];
  if (focuses.length > 0) {
    process.stdout.write(`\x1b[1mFocus modes\x1b[0m\n`);
    for (const f of focuses) {
      process.stdout.write(`  \x1b[36m${f.id}\x1b[0m  ${f.name}\n`);
      if (f.description) {
        process.stdout.write(`    \x1b[2m${f.description}\x1b[0m\n`);
      }
    }
    console.log();
  }

  console.log(
    `\x1b[2mDetails: openmates apps skill-info ${data.id} <skill-id>\x1b[0m`,
  );
}

/** Skills whose CLI entry point is a dedicated typed command rather than a generated one. */
const TYPED_SKILL_COMMANDS: Record<string, string> = {
  "design/embroidery": "openmates apps design embroidery --file <graphic.svg> --width <mm> [--hoop 100x100] [--output <dir>]  (details: --help)",
  "design/search_icons": "openmates apps design export-icon <prefix:name> --output <path>  (search icons in a chat first)",
};

async function printSkillInfo(
  client: OpenMatesClient,
  appId: string,
  data: SkillMetadata,
): Promise<void> {
  header(`${data.name ?? data.id}  \x1b[2m(${appId}/${data.id})\x1b[0m`);
  if (data.description) {
    console.log(`\n${data.description}\n`);
  } else {
    console.log();
  }

  // Providers
  const providers = data.providers ?? [];
  if (providers.length > 0) {
    process.stdout.write(`\x1b[1mProviders\x1b[0m\n`);
    for (const p of providers) {
      const providerId = p.provider ?? p.name ?? "provider";
      process.stdout.write(
        `  \x1b[36m${providerId}\x1b[0m${p.name && p.name !== providerId ? `  ${p.name}` : ""}\n`,
      );
      if (p.description) {
        process.stdout.write(`    \x1b[2m${p.description}\x1b[0m\n`);
      }
      if (p.pricing) {
        const pr = p.pricing as Record<string, unknown>;
        const perReq = pr.per_request_credits ?? pr.credits;
        if (perReq !== undefined)
          process.stdout.write(
            `    \x1b[2m${perReq} credits per request\x1b[0m\n`,
          );
      }
    }
    console.log();
  }

  const typedCommand = TYPED_SKILL_COMMANDS[`${appId}/${data.id}`];
  if (typedCommand) {
    process.stdout.write(`\x1b[1mRun from the CLI\x1b[0m\n  ${typedCommand}\n\n`);
  } else if ((data as SkillMetadata & { rest_api?: boolean }).rest_api === false) {
    process.stdout.write(
      `\x1b[1mRun from the CLI\x1b[0m\n  This skill runs inside chats: openmates chats new "<request that needs ${data.name ?? data.id}>"\n\n`,
    );
  }

  if (data.cli_parameters?.length) {
    if (data.cli_usage) console.log(data.cli_usage);
    for (const parameter of data.cli_parameters) {
      console.log(`  ${parameter.name}${parameter.required ? " (required)" : ""}  ${parameter.description}`);
    }
    if (data.credits_per_started_minute !== undefined) {
      console.log(`
${data.credits_per_started_minute} credits per started minute.`);
    }
    return;
  }

  // Fetch input parameter schema from OpenAPI spec
  const params = await client.getSkillSchema(appId, data.id).catch(() => []);
  const requiredParams = params.filter((p) => p.required);
  const optionalParams = params.filter((p) => !p.required);

  if (params.length > 0) {
    // ── Required parameters ──────────────────────────────────────────────
    if (requiredParams.length > 0) {
      process.stdout.write(`\x1b[1mRequired parameters\x1b[0m\n`);
      for (const p of requiredParams) {
        process.stdout.write(
          `  \x1b[33m*\x1b[0m \x1b[1m${p.name}\x1b[0m  \x1b[2m(${p.type})\x1b[0m\n`,
        );
        if (p.description) {
          // Wrap long descriptions at ~72 chars
          const lines = wrapText(p.description, 68);
          for (const l of lines)
            process.stdout.write(`      \x1b[2m${l}\x1b[0m\n`);
        }
      }
      console.log();
    }

    // ── Optional parameters ──────────────────────────────────────────────
    if (optionalParams.length > 0) {
      process.stdout.write(`\x1b[1mOptional parameters\x1b[0m\n`);
      for (const p of optionalParams) {
        const defStr =
          p.default !== undefined && p.default !== null
            ? `  \x1b[2m[default: ${JSON.stringify(p.default)}]\x1b[0m`
            : "";
        process.stdout.write(
          `    \x1b[36m${p.name}\x1b[0m  \x1b[2m(${p.type})\x1b[0m${defStr}\n`,
        );
        if (p.description) {
          const lines = wrapText(p.description, 68);
          for (const l of lines)
            process.stdout.write(`      \x1b[2m${l}\x1b[0m\n`);
        }
      }
      console.log();
    }

    // ── Example input JSON ───────────────────────────────────────────────
    // Build a minimal schema example showing required fields + first 2 optional.
    const exampleItem: Record<string, unknown> = {};
    for (const p of requiredParams) {
      exampleItem[p.name] = buildExampleValue(p.name, p.type, p.description);
    }
    // Show up to 2 optional params to give context
    for (const p of optionalParams.slice(0, 2)) {
      exampleItem[p.name] =
        p.default ?? buildExampleValue(p.name, p.type, p.description);
    }
    process.stdout.write(`\x1b[1mInput example\x1b[0m\n`);
    const usesFlatInput = params.some((p) => p.inputShape === "flat");
    const examplePayload = usesFlatInput ? exampleItem : { requests: [exampleItem] };
    const exampleJson = JSON.stringify(examplePayload, null, 2)
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n");
    process.stdout.write(`${exampleJson}\n`);
    console.log();
  } else {
    console.log(`\x1b[2mThis skill does not declare input parameters.\x1b[0m`);
  }

  const examples = listExampleChatsForSkill(appId, data.id);
  if (examples.length > 0) {
    console.log();
    printExampleChatsForSkill(appId, data.id, examples, { compact: true });
  }
}

function exampleChatForSkillToJson(example: ExampleChatSkillListItem): Record<string, unknown> {
  return {
    chat_id: example.id,
    short_id: example.shortId,
    slug: example.slug,
    title: example.title,
    summary: example.summary,
    updated_at: example.updatedAt,
    category: example.category,
    source: example.source,
    linked_app_skills: example.linkedAppSkills,
    commands: {
      show: `openmates chats show ${example.id}`,
      open: `openmates chats open ${example.slug}`,
    },
  };
}

function printExampleChatsForSkill(
  appId: string,
  skillId: string | undefined,
  examples: ExampleChatSkillListItem[],
  options: { compact?: boolean } = {},
): void {
  const label = skillId ? `${appId}/${skillId}` : appId;
  header(`Example chats for ${label}`);
  if (examples.length === 0) {
    console.log(`\nNo example chats are linked to ${label} yet.`);
    if (skillId) {
      console.log("\nInspect the skill:");
      console.log(`  openmates apps skill-info ${appId} ${skillId}`);
    } else {
      console.log("\nInspect available skills:");
      console.log(`  openmates apps ${appId}`);
    }
    return;
  }

  const visibleExamples = options.compact ? examples.slice(0, 3) : examples;
  console.log();
  visibleExamples.forEach((example, index) => {
    console.log(`${index + 1}. ${example.title ?? example.id}`);
    console.log(`   ${example.id}`);
    if (example.summary) console.log(`   ${example.summary}`);
    if (!skillId) {
      const linkedSkills = example.linkedAppSkills
        .filter((key) => key.startsWith(`${appId}.`))
        .join(", ");
      console.log(`   Skills: ${linkedSkills}`);
    }
    console.log(`   Show: openmates chats show ${example.id}`);
    console.log(`   Open: openmates chats open ${example.slug}`);
    console.log();
  });
  if (options.compact && examples.length > visibleExamples.length) {
    console.log(`More examples: openmates apps examples ${appId}${skillId ? ` ${skillId}` : ""}`);
  } else if (options.compact) {
    console.log(`All examples: openmates apps examples ${appId}${skillId ? ` ${skillId}` : ""}`);
  }
}

/** Wrap text at `width` chars, preserving existing sentence structure. */
function wrapText(text: string, width: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    if (current.length + w.length + 1 > width && current.length > 0) {
      lines.push(current);
      current = w;
    } else {
      current = current.length > 0 ? `${current} ${w}` : w;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

/** Build a placeholder example value for a param based on name/type/description. */
function buildExampleValue(
  name: string,
  type: string,
  description: string,
): unknown {
  // Common patterns
  if (name === "query" || name.endsWith("_query")) return "Berlin AI meetups";
  if (name === "location") return "Berlin, Germany";
  if (name === "url") return "https://example.com";
  if (name === "date" || name.includes("_date")) return "2026-04-15";
  if (name === "check_in_date") return "2026-04-15";
  if (name === "check_out_date") return "2026-04-18";
  if (name === "legs") {
    return [{ origin: "BER", destination: "LHR", date: "2026-04-15" }];
  }
  if (type.startsWith("array")) {
    // Try to infer item structure from description
    if (
      description.toLowerCase().includes("origin") &&
      description.toLowerCase().includes("destination")
    ) {
      return [
        {
          origin: "<IATA>",
          destination: "<IATA>",
          date: "YYYY-MM-DD",
        },
      ];
    }
    return ["<value>"];
  }
  if (type === "integer" || type === "number") return 1;
  if (type === "boolean") return false;
  return `<${name}>`;
}

/**
 * Smart skill result renderer.
 * Handles the common { success, data, credits_charged } envelope and extracts
 * the inner content into a readable format.  Falls back to a generic key-value
 * display for shapes it doesn't recognise.
 */
function printSkillResult(app: string, skill: string, raw: unknown): void {
  const res = raw as Record<string, unknown>;

  // Top-level error
  if (res.success === false) {
    console.error(
      `\x1b[31m✗ Skill failed:\x1b[0m ${res.error ?? "unknown error"}`,
    );
    return;
  }

  const data = (res.data ?? res) as Record<string, unknown>;
  const credits =
    typeof res.credits_charged === "number" ? res.credits_charged : null;

  if (data.success === false) {
    console.error(
      `\x1b[31m✗ Skill failed:\x1b[0m ${data.error ?? res.error ?? "unknown error"}`,
    );
    return;
  }

  if (str(data.status) === "waiting_for_client" && data.pending_client_search && typeof data.pending_client_search === "object") {
    const pending = data.pending_client_search as Record<string, unknown>;
    header(`${capitalise(app)} › ${capitalise(skill)}${credits !== null ? `  \x1b[2m(${credits} credits)\x1b[0m` : ""}\n`);
    console.log("Waiting for a connected task client to search encrypted local task content.");
    const requestId = str(pending.request_id);
    if (requestId) kv("request", requestId, 12);
    if (pending.notification_queued === true) kv("notification", "queued", 12);
    return;
  }

  // ── Grouped results: { results: [{ id, results: [...] }] } ──────────────
  // This is the standard shape for request-array skills. App-skill embed
  // responses can also return a flat results array of child task/workflow items.
  type ResultItem = Record<string, unknown>;
  const topResults = data?.results as ResultItem[] | undefined;
  if (Array.isArray(topResults)) {
    const resultItems: ResultItem[] = [];
    for (const group of topResults) {
      const items = group.results as ResultItem[] | undefined;
      if (Array.isArray(items)) resultItems.push(...items);
      else resultItems.push(group);
    }
    if (resultItems.length === 0) {
      header(
        `${capitalise(app)} › ${capitalise(skill)}  \x1b[2m(${credits !== null ? `${credits} credits` : "no results"})\x1b[0m\n`,
      );
      console.log("No results found.");
      const topLevelReason = str(data.no_result_reason) ?? str(data.error);
      if (topLevelReason) kv("reason", topLevelReason, 12);
      for (const group of topResults) {
        const reason = str(group.no_result_reason) ?? str(group.error);
        if (reason) kv("reason", reason, 12);
        const groupSuggestions = group.suggestions;
        if (Array.isArray(groupSuggestions) && groupSuggestions.length > 0) {
          kv("try", (groupSuggestions as unknown[]).map((value) => String(value)).join(" · "), 12);
        }
      }
      const responseSuggestions = data.suggestions_follow_up_requests;
      if (Array.isArray(responseSuggestions) && responseSuggestions.length > 0) {
        kv("try", (responseSuggestions as unknown[]).map((value) => String(value)).join(" · "), 12);
      }
      const provider = str(data.provider);
      if (provider) console.log(`\x1b[2mProvider: ${provider}\x1b[0m`);
      return;
    }
    if (resultItems.length > 0) {
      header(
        `${capitalise(app)} › ${capitalise(skill)}  \x1b[2m(${resultItems.length} result${resultItems.length !== 1 ? "s" : ""}${credits !== null ? `, ${credits} credits` : ""})\x1b[0m\n`,
      );
      let resultNum = 0;
      for (const item of resultItems) {
        resultNum += 1;
        printSkillResultItem(item, resultNum, resultItems.length);
      }

      // ── Provider info ──────────────────────────────────────────────────
      const provider = str(data.provider);
      if (provider) {
        console.log(`\x1b[2mProvider: ${provider}\x1b[0m`);
      }

      // ── Follow-up suggestions ──────────────────────────────────────────
      const suggestions = data.suggestions_follow_up_requests;
      if (Array.isArray(suggestions) && suggestions.length > 0) {
        console.log(
          `\x1b[2mSuggestions: ${(suggestions as string[]).join(" · ")}\x1b[0m`,
        );
      }
      return;
    }
  }

  // ── AI / text response ───────────────────────────────────────────────────
  const textContent =
    str(data?.content) ??
    str(data?.text) ??
    str(data?.answer) ??
    str(data?.message) ??
    str(data?.response) ??
    str(data?.output);
  if (textContent) {
    header(
      `${capitalise(app)} › ${capitalise(skill)}${credits !== null ? `  \x1b[2m(${credits} credits)\x1b[0m` : ""}\n`,
    );
    console.log(textContent);
    return;
  }

  // ── Generic fallback ─────────────────────────────────────────────────────
  header(
    `${capitalise(app)} › ${capitalise(skill)}${credits !== null ? `  \x1b[2m(${credits} credits)\x1b[0m` : ""}\n`,
  );
  printGenericObject(data);
}

/**
 * Print a single skill result item with a numbered header line and full details.
 *
 * For known high-volume search result types a compact human-readable card is
 * printed by default. Full provider payloads remain available through --json.
 * For unknown types, printGenericObject renders every field.
 */
function printSkillResultItem(
  item: Record<string, unknown>,
  num: number,
  total: number,
): void {
  const itemType = str(item.type);
  const numLabel = total > 1 ? `\x1b[36m[${num}]\x1b[0m ` : "";

  // ── OpenMates task child embed result ───────────────────────────────────
  if (itemType === "task") {
    const title = str(item.title) ?? "Untitled task";
    const taskId = str(item.short_id) ?? str(item.task_id) ?? "unknown-task";
    const summary = [str(item.status), str(item.assignee) ? `assignee: ${str(item.assignee)}` : null]
      .filter(Boolean)
      .join(" · ");
    console.log(`${numLabel}\x1b[1mtask · ${taskId} · ${title}\x1b[0m${summary ? `  ${summary}` : ""}`);
    console.log(`\x1b[2m  → openmates tasks show ${taskId}\x1b[0m`);
    console.log("");
    return;
  }

  // ── OpenMates workflow child embed result ───────────────────────────────
  if (itemType === "workflow") {
    const title = str(item.title) ?? "Untitled workflow";
    const workflowId = str(item.workflow_id) ?? str(item.id) ?? "unknown-workflow";
    const status = str(item.status);
    console.log(`${numLabel}\x1b[1mworkflow · ${title}\x1b[0m${status ? `  ${status}` : ""}`);
    console.log(`\x1b[2m  → openmates workflows show ${workflowId}\x1b[0m`);
    console.log("");
    return;
  }

  // ── Connection (travel flights/trains) ─────────────────────────────────
  if (itemType === "connection") {
    const origin = str(item.origin) ?? "?";
    const dest = str(item.destination) ?? "?";
    const dep = str(item.departure) ?? "";
    const arr = str(item.arrival) ?? "";
    const dur = str(item.duration) ?? "";
    const price = str(item.total_price);
    const currency = str(item.currency) ?? "EUR";
    const stops = typeof item.stops === "number" ? item.stops : undefined;
    const carriers = Array.isArray(item.carriers)
      ? (item.carriers as string[]).join(", ")
      : null;
    const stopsLabel =
      stops === 0 ? "direct" : stops === 1 ? "1 stop" : `${stops} stops`;

    // Header: [N] BER → LHR  54 EUR · direct · Eurowings
    const summary: string[] = [];
    if (price) summary.push(`${price} ${currency}`);
    if (stops !== undefined) summary.push(stopsLabel);
    if (carriers) summary.push(carriers);
    console.log(
      `${numLabel}\x1b[1m${origin} → ${dest}\x1b[0m  ${summary.join(" · ")}`,
    );
    // Sub-line: departure → arrival (duration)
    if (dep || arr || dur) {
      const parts: string[] = [];
      if (dep) parts.push(dep);
      if (arr) parts.push(`→ ${arr}`);
      if (dur) parts.push(`(${dur})`);
      console.log(`  ${parts.join("  ")}`);
    }
    // Booking link hint
    if (typeof item.booking_token === "string") {
      console.log(`\x1b[2m  → Get booking URL (25 credits):\x1b[0m`);
      console.log(
        `\x1b[2m    rerun with --json to copy booking_token, then use openmates apps travel booking-link\x1b[0m`,
      );
    }
    console.log("");
    return;
  }

  // ── Stay (travel hotels/accommodation) ─────────────────────────────────
  if (itemType === "stay") {
    const name = str(item.name) ?? str(item.property_name) ?? "Unknown";
    const rating = item.overall_rating ?? item.rating;
    const price =
      str(item.rate_per_night) ?? str(item.price_per_night) ?? str(item.price);
    const summary: string[] = [];
    if (rating) summary.push(`★ ${rating}`);
    if (price) summary.push(price);
    console.log(`${numLabel}\x1b[1m${name}\x1b[0m  ${summary.join(" · ")}`);
    const amenities = Array.isArray(item.amenities)
      ? (item.amenities as unknown[]).map((value) => String(value)).slice(0, 6)
      : [];
    if (amenities.length > 0) kv("amenities", amenities.join(", "), 14);
    const reviews = item.reviews;
    if (reviews !== undefined && reviews !== null) kv("reviews", String(reviews), 14);
    const link = str(item.link) ?? str(item.url);
    if (link) kv("url", link, 14);
    console.log("");
    return;
  }

  // ── Event result ────────────────────────────────────────────────────────
  if (itemType === "event_result") {
    const title = str(item.title) ?? str(item.name) ?? "Untitled event";
    const provider = str(item.provider);
    const start = str(item.date_start);
    const end = str(item.date_end);
    const venue = item.venue as Record<string, unknown> | undefined;
    const venueName = venue && typeof venue === "object" ? str(venue.name) : null;
    const city = venue && typeof venue === "object" ? str(venue.city) : null;
    const price = formatEventPrice(item);
    const summary = [provider, price].filter(Boolean).join(" · ");
    console.log(`${numLabel}\x1b[1m${title}\x1b[0m${summary ? `  ${summary}` : ""}`);
    if (start || end) {
      console.log(`  ${[start, end ? `→ ${end}` : null].filter(Boolean).join("  ")}`);
    }
    if (venueName || city) kv("venue", [venueName, city].filter(Boolean).join(", "), 14);
    const constraints = item.constraint_matches;
    if (constraints && typeof constraints === "object") {
      for (const [key, value] of Object.entries(constraints as Record<string, unknown>)) {
        if (value !== undefined && value !== null && value !== "") kv(key, String(value), 14);
      }
    }
    const url = str(item.url);
    if (url) kv("url", url, 14);
    console.log("");
    return;
  }

  // ── Place result (maps) ────────────────────────────────────────────────
  if (itemType === "place_result") {
    const name = str(item.name) ?? str(item.displayName) ?? "Unknown";
    const rating = item.rating;
    const addr =
      str(item.formatted_address) ?? str(item.address) ?? str(item.vicinity);
    const summary: string[] = [];
    if (rating) summary.push(`★ ${rating}`);
    if (addr) summary.push(addr);
    console.log(`${numLabel}\x1b[1m${name}\x1b[0m  ${summary.join(" · ")}`);
    printGenericObject(item, 1);
    console.log("");
    return;
  }

  // ── Fitness result (locations/classes) ────────────────
  if ((item.venue_id || item.appointment_id)) {
    const name = str(item.name) ?? "Unknown fitness result";
    const isClass = typeof item.appointment_id === "string";
    const plans = Array.isArray(item.plans_required)
      ? (item.plans_required as unknown[]).map((value) => String(value)).join(", ")
      : null;
    const distance = typeof item.distance_km === "number" ? `${item.distance_km} km` : null;
    const rating = item.rating ? `★ ${item.rating}` : null;
    const spots = str(item.spots_display);
    const mode = str(item.attendance_mode);
    const summary = [isClass ? str(item.category) : null, mode, distance, rating, spots, plans ? `plans: ${plans}` : null]
      .filter(Boolean)
      .join(" · ");

    console.log(`${numLabel}\x1b[1m${name}\x1b[0m${summary ? `  ${summary}` : ""}`);
    const date = str(item.date);
    const timeRange = str(item.time_range);
    if (date || timeRange) console.log(`  ${[date, timeRange].filter(Boolean).join("  ")}`);
    const venueName = str(item.venue_name);
    const venueAddress = str(item.venue_address) ?? str(item.address);
    if (venueName) kv("venue", venueName, 14);
    if (venueAddress) kv("address", venueAddress, 14);
    const disciplines = Array.isArray(item.disciplines)
      ? (item.disciplines as unknown[]).map((value) => String(value)).slice(0, 6)
      : [];
    if (disciplines.length > 0) kv("disciplines", disciplines.join(", "), 14);
    const url = str(item.detail_url) ?? str(item.url) ?? str(item.venue_url);
    if (url) kv("url", url, 14);
    console.log("");
    return;
  }

  // ── Generic item — just number + printGenericObject for all fields ─────
  // Works for web/news search results, events, shopping, health, etc.
  const title = str(item.title) ?? str(item.name) ?? str(item.headline);
  if (title) {
    console.log(`${numLabel}\x1b[1m${title}\x1b[0m`);
    printGenericObject(item, 1);
  } else {
    console.log(`${numLabel}Result ${num}`);
    printGenericObject(item, 1);
  }
  console.log("");
}

function formatEventPrice(item: Record<string, unknown>): string | null {
  const fee = item.fee;
  if (fee && typeof fee === "object") {
    const feeRecord = fee as Record<string, unknown>;
    const amount = str(feeRecord.amount) ?? str(feeRecord.display) ?? str(feeRecord.min);
    const currency = str(feeRecord.currency);
    if (amount) return currency && !amount.includes(currency) ? `${amount} ${currency}` : amount;
  }
  const price = str(item.price);
  if (price) return price;
  if (item.is_paid === false) return "free";
  return null;
}

// ---------------------------------------------------------------------------

/** Keep account output curated; complete API fields remain available with --json. */
export async function printWhoAmI(
  user: Record<string, unknown>,
  client: Pick<OpenMatesClient, "apiUrl" | "getActiveTeamId" | "searchChats">,
): Promise<void> {
  const profile = process.env.OPENMATES_PROFILE?.trim();
  const command = profile ? `openmates --profile ${profile}` : "openmates";
  header("Account");
  kv("Username", String(user.username ?? "Unknown"));
  if (typeof user.credits === "number") kv("Credits", user.credits.toLocaleString("en-US"));
  if (user.subscription_status) kv("Subscription", String(user.subscription_status));
  if (typeof user.tfa_enabled === "boolean") kv("Two-factor auth", user.tfa_enabled ? "Enabled" : "Disabled");
  if (user.language) kv("Language", String(user.language));
  if (user.is_admin === true) kv("Role", "Administrator");

  header("\nConnection");
  kv("Profile", profile || "default");
  kv("Server", client.apiUrl);
  kv("Context", client.getActiveTeamId() ? "Team" : "Personal");

  header("\nLast chat");
  // Current profiles store a UUID; older profiles can store a chat route.
  // Never interpret signup/settings routes or the new-chat screen as a saved chat.
  const lastOpened = typeof user.last_opened === "string" ? user.last_opened : "";
  const chatId = /^(?:(?:\/chat\/)|(?:#chat-id=))?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(lastOpened)?.[1];
  if (chatId) {
    try {
      const chats = await client.searchChats(chatId);
      const chat = chats.find((item) => item.id === chatId);
      if (chat) {
        kv("Title", chat.title?.trim() || "Untitled chat");
        kv("Read", `${command} chats show ${chatId}`);
        kv("Resume", `${command} chats send --chat ${chatId} "Your message"`);
      } else {
        console.log("  Last chat is unavailable in the current context.");
        kv("Browse", `${command} chats list`);
      }
    } catch (error) {
      console.error(`Could not load last chat: ${error instanceof Error ? error.message : String(error)}`);
      kv("Retry", `${command} whoami`);
    }
  } else {
    console.log("  No saved chat to resume.");
    kv("Browse", `${command} chats list`);
  }
  console.log(`\nFull account details: ${command} whoami --json`);
}

/**
 * Human-readable structured output for any API response.
 * Arrays of objects are printed as separated blocks.
 * Nested objects are recursively formatted with indentation.
 * Known response types (billing, invoices) get specialized formatting.
 */
function printGenericObject(value: unknown, indent = 0): void {
  const pad = "  ".repeat(indent);
  if (value === null || value === undefined) {
    console.log(`${pad}(empty)`);
    return;
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    console.log(`${pad}${value}`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      console.log(`${pad}(empty list)`);
      return;
    }
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item && typeof item === "object") {
        printGenericObject(item, indent);
        if (i < value.length - 1) {
          process.stdout.write(`${pad}\x1b[2m${"─".repeat(40)}\x1b[0m\n`);
        }
      } else {
        console.log(`${pad}${String(item)}`);
      }
    }
    return;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;

    // ── Billing response: specialized formatting ──
    if ("payment_tier" in obj && "invoices" in obj) {
      printBillingResponse(obj);
      return;
    }

    if (Array.isArray(obj.invoices)) {
      printInvoicesResponse(obj.invoices as Array<Record<string, unknown>>);
      return;
    }

    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue;
      if (Array.isArray(v)) {
        if (v.length === 0) {
          process.stdout.write(
            `${pad}  \x1b[2m${k.padEnd(20)}\x1b[0m (none)\n`,
          );
        } else if (v.length > 0 && typeof v[0] === "object") {
          process.stdout.write(
            `\n${pad}  \x1b[1m${k}\x1b[0m  \x1b[2m(${v.length})\x1b[0m\n`,
          );
          printGenericObject(v, indent + 1);
        } else {
          process.stdout.write(
            `${pad}  \x1b[2m${k.padEnd(20)}\x1b[0m ${v.join(", ")}\n`,
          );
        }
      } else if (typeof v === "object") {
        process.stdout.write(`${pad}  \x1b[1m${k}\x1b[0m\n`);
        printGenericObject(v, indent + 1);
      } else {
        process.stdout.write(`${pad}  \x1b[2m${k.padEnd(20)}\x1b[0m ${v}\n`);
      }
    }
    return;
  }
  console.log(`${pad}${String(value)}`);
}

/** Specialized billing overview renderer */
function printBillingResponse(obj: Record<string, unknown>): void {
  header("Billing\n");
  const credits = obj.credits ?? obj.current_credits;
  if (credits !== undefined) kv("Credits", String(credits));
  if (obj.payment_tier !== undefined)
    kv("Payment tier", String(obj.payment_tier));

  // Auto top-up
  const atEnabled = obj.auto_topup_enabled;
  if (atEnabled !== undefined) {
    kv("Auto top-up", atEnabled ? "enabled" : "disabled");
    if (atEnabled) {
      if (obj.auto_topup_threshold !== undefined)
        kv("  Threshold", `${obj.auto_topup_threshold} credits`);
      if (obj.auto_topup_amount !== undefined)
        kv("  Amount", `${obj.auto_topup_amount} credits`);
      if (obj.auto_topup_currency !== undefined)
        kv("  Currency", String(obj.auto_topup_currency).toUpperCase());
    }
  }

  // Invoices
  const invoices = obj.invoices as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(invoices) && invoices.length > 0) printInvoicesResponse(invoices);

  // Print remaining unknown keys
  const shown = new Set([
    "credits",
    "current_credits",
    "payment_tier",
    "auto_topup_enabled",
    "auto_topup_threshold",
    "auto_topup_amount",
    "auto_topup_currency",
    "invoices",
  ]);
  for (const [k, v] of Object.entries(obj)) {
    if (!shown.has(k) && v !== null && v !== undefined) {
      kv(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
  }
}

function printInvoicesResponse(invoices: Array<Record<string, unknown>>): void {
  if (invoices.length === 0) {
    process.stdout.write("\n  \x1b[1mInvoices\x1b[0m  \x1b[2m(0)\x1b[0m\n");
    return;
  }

  process.stdout.write(
    `\n  \x1b[1mInvoices\x1b[0m  \x1b[2m(${invoices.length})\x1b[0m\n\n`,
  );
  for (const inv of invoices) {
    const date = str(inv.date) ?? "—";
    const amt = str(inv.amount) ?? "—";
    const creditsP = inv.credits_purchased ?? "—";
    const refund = str(inv.refund_status);
    const refundTag =
      refund && refund !== "none" ? `  \x1b[33m[${refund}]\x1b[0m` : "";
    const giftTag = inv.is_gift_card ? "  \x1b[35m[gift card]\x1b[0m" : "";
    const transferStatus = str(inv.transaction_status);
    const transferTag = transferStatus ? `  \x1b[36m[${transferStatus}]\x1b[0m` : "";
    process.stdout.write(
      `    ${date}  \x1b[2m€${amt}\x1b[0m  ${creditsP} credits${refundTag}${giftTag}${transferTag}\n`,
    );
    const bankTransferReference = str(inv.bank_transfer_reference);
    if (bankTransferReference) {
      kv("      Bank transfer reference", bankTransferReference, 30);
    }
  }
}

function printMemoriesList(
  memories: Array<{
    id: string;
    app_id: string;
    item_type: string;
    item_version: number;
    updated_at: number;
    data: Record<string, unknown>;
  }>,
): void {
  if (memories.length === 0) {
    console.log("No memories found.");
    return;
  }
  header(`Memories  (${memories.length})\n`);
  for (const mem of memories) {
    const ts = formatTimestamp(mem.updated_at);
    process.stdout.write(
      `\x1b[1m${mem.app_id}/${mem.item_type}\x1b[0m  \x1b[2mv${mem.item_version}  ${ts}  id:${mem.id.slice(0, 8)}\x1b[0m\n`,
    );
    // Show top-level data fields (skip internal _ fields)
    for (const [k, v] of Object.entries(mem.data)) {
      if (!k.startsWith("_") && v !== null && v !== undefined) {
        kv(k, String(v), 20);
      }
    }
    console.log();
  }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function str(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------------------
// Inspirations
// ---------------------------------------------------------------------------

/**
 * Handle `openmates inspirations [--lang <code>] [--json]`.
 *
 * Fetches today's daily inspirations.
 * - Logged-in users: personalized encrypted inspirations decrypted locally.
 * - Not logged in: public defaults for the day (cleartext).
 */
async function handleInspirations(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
): Promise<void> {
  const lang = typeof flags.lang === "string" ? flags.lang : "en";
  const inspirations = await client.getDailyInspirations(lang);

  if (flags.json === true) {
    printJson(inspirations);
    return;
  }

  if (inspirations.length === 0) {
    console.log("No inspirations available for today.");
    return;
  }

  const isLoggedIn = client.hasSession();
  const source = isLoggedIn ? "personalized" : "public";
  console.log(
    `[1mDaily Inspirations[0m  [2m(${source}${lang !== "en" ? `, ${lang}` : ""})[0m
`,
  );

  for (let i = 0; i < inspirations.length; i++) {
    printInspiration(inspirations[i], i + 1);
  }
}

/** Render a single inspiration to the terminal in human-readable form. */
function printInspiration(ins: DailyInspiration, index: number): void {
  const categoryLabel = ins.category ? ` [2m[${ins.category}][0m` : "";
  const openedBadge = ins.is_opened ? " [2m(opened)[0m" : "";
  console.log(
    `[1m${index}. ${ins.title || ins.phrase}[0m${categoryLabel}${openedBadge}`,
  );
  if (ins.title && ins.phrase) {
    console.log(`   [3m${ins.phrase}[0m`);
  }
  if (ins.assistant_response) {
    // Wrap long responses at ~80 chars for terminal readability
    const lines = wrapText(ins.assistant_response, 78);
    for (const line of lines) console.log(`   ${line}`);
  }
  if (ins.video) {
    const v = ins.video;
    const duration =
      v.duration_seconds != null
        ? ` · ${formatDuration(v.duration_seconds)}`
        : "";
    const views =
      v.view_count != null ? ` · ${v.view_count.toLocaleString()} views` : "";
    const channel = v.channel_name ? ` · ${v.channel_name}` : "";
    console.log(
      `   [2mVideo: ${v.title || v.youtube_id}${channel}${duration}${views}[0m`,
    );
    if (v.youtube_id) {
      console.log(`   [2mhttps://www.youtube.com/watch?v=${v.youtube_id}[0m`);
    }
  }
  if (ins.follow_up_suggestions.length > 0) {
    console.log(
      `   [2mSuggestions: ${ins.follow_up_suggestions.join(" · ")}[0m`,
    );
  }
  console.log();
}

/** Format seconds into m:ss or h:mm:ss. */
function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0)
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// New Chat Suggestions
// ---------------------------------------------------------------------------

/**
 * Handle `openmates newchatsuggestions [--limit <n>] [--json]`.
 *
 * Lists the personalized new-chat suggestions generated by the AI post-processor.
 * These are the same suggestions shown in the web app's home screen row
 * ("What would you like to do today?"). Requires login.
 *
 * Suggestions are encrypted per-user in Directus and decrypted locally.
 */
async function handleNewChatSuggestions(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (flags.help === true) {
    printNewChatSuggestionsHelp();
    return;
  }

  const limit =
    typeof flags.limit === "string" ? parseInt(flags.limit, 10) : 10;
  const suggestions = await client.listNewChatSuggestions(limit);

  if (flags.json === true) {
    printJson(suggestions);
    return;
  }

  if (suggestions.length === 0) {
    console.log("No new chat suggestions available.");
    console.log(
      `\x1b[2mSuggestions are generated after your first few conversations.\x1b[0m`,
    );
    return;
  }

  header(`New Chat Suggestions  \x1b[2m(${suggestions.length})\x1b[0m\n`);
  printNewChatSuggestionsList(suggestions);
}

/** Render new-chat suggestions in human-readable terminal format. */
function printNewChatSuggestionsList(
  suggestions: DecryptedNewChatSuggestion[],
): void {
  for (let i = 0; i < suggestions.length; i++) {
    const s = suggestions[i];
    printNewChatSuggestion(s, i + 1);
  }
  console.log(
    `\x1b[2mStart a chat: openmates chats new "<suggestion text>"\x1b[0m`,
  );
}

/** Render a single new-chat suggestion. */
function printNewChatSuggestion(
  s: DecryptedNewChatSuggestion,
  index: number,
): void {
  const escapedBody = s.body.replace(/"/g, '\\"');
  process.stdout.write(`\x1b[1m${index}.\x1b[0m ${s.body}\n`);
  process.stdout.write(
    `   \x1b[2mopenmates chats new "${escapedBody}"\x1b[0m\n`,
  );
  console.log();
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Mentions
// ---------------------------------------------------------------------------

/**
 * Handle `openmates mentions` commands.
 * Lists available @mentions that can be used in chat messages.
 *
 * Mirrors: MentionDropdown.svelte (web app)
 */
async function handleMentions(
  client: OpenMatesClient,
  subcommand: string | undefined,
  _rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || subcommand === "list") {
    // Parse optional --type filter
    const typeFilter =
      typeof flags.type === "string" ? (flags.type as MentionType) : undefined;

    const validTypes = [
      "model",
      "model_alias",
      "mate",
      "skill",
      "focus_mode",
      "settings_memory",
    ];
    if (typeFilter && !validTypes.includes(typeFilter)) {
      console.error(
        `Invalid type '${typeFilter}'. Valid types: ${validTypes.join(", ")}`,
      );
      process.exit(1);
    }

    const context = await client.buildMentionContext();
    const options = listMentionOptions(context, typeFilter);

    if (flags.json === true) {
      console.log(JSON.stringify(options, null, 2));
      return;
    }

    if (options.length === 0) {
      console.log(
        "No mentions available" +
          (typeFilter ? ` for type '${typeFilter}'` : "") +
          ".",
      );
      return;
    }

    // Group by type for readable output
    const grouped = new Map<string, typeof options>();
    for (const opt of options) {
      const group = grouped.get(opt.type) || [];
      group.push(opt);
      grouped.set(opt.type, group);
    }

    const typeLabels: Record<string, string> = {
      model_alias: "Model Aliases",
      model: "AI Models",
      mate: "Mates",
      skill: "Skills",
      focus_mode: "Focus Modes",
      settings_memory: "Memories",
    };

    for (const [type, items] of grouped) {
      const label = typeLabels[type] || type;
      process.stdout.write(`\n\x1b[1m${label}\x1b[0m\n`);
      for (const item of items) {
        process.stdout.write(
          `  \x1b[36m${item.displayName.padEnd(35)}\x1b[0m \x1b[2m${item.description}\x1b[0m\n`,
        );
      }
    }
    process.stdout.write("\n");
    return;
  }

  if (subcommand === "search") {
    const query = _rest.join(" ").trim();
    if (!query) {
      console.error(
        "Missing search query. Usage: openmates mentions search <query>",
      );
      process.exit(1);
    }

    const context = await client.buildMentionContext();
    const allOptions = listMentionOptions(context);

    // Fuzzy match against all options
    const normalizedQuery = query.toLowerCase().replace(/[\s_-]+/g, "");
    const matches = allOptions
      .filter((opt) => {
        const normalizedName = opt.displayName
          .toLowerCase()
          .replace(/[@\s_-]+/g, "");
        const normalizedDesc = opt.description
          .toLowerCase()
          .replace(/[\s_-]+/g, "");
        return (
          normalizedName.includes(normalizedQuery) ||
          normalizedDesc.includes(normalizedQuery)
        );
      })
      .slice(0, 15);

    if (flags.json === true) {
      console.log(JSON.stringify(matches, null, 2));
      return;
    }

    if (matches.length === 0) {
      console.log(`No mentions matching '${query}'.`);
      return;
    }

    process.stdout.write(`\n\x1b[1mMatches for '${query}':\x1b[0m\n`);
    for (const m of matches) {
      const typeLabel = m.type.replace("_", " ");
      process.stdout.write(
        `  \x1b[36m${m.displayName.padEnd(35)}\x1b[0m \x1b[2m${m.description} (${typeLabel})\x1b[0m\n`,
      );
    }
    process.stdout.write("\n");
    return;
  }

  console.error(`Unknown mentions subcommand '${subcommand}'.\n`);
  printMentionsHelp();
  process.exit(1);
}

// Help text
// ---------------------------------------------------------------------------

/** Format a share duration for display */
/**
 * Simple YAML serializer for chat export (no external dependency).
 * Handles nested objects, arrays, and multiline strings.
 * Mirrors chatExportService.convertToYamlString for compatibility.
 */
export function serializeToYaml(
  data: Record<string, unknown>,
  indent: number = 0,
): string {
  const pad = "  ".repeat(indent);
  let out = "";
  for (const [key, val] of Object.entries(data)) {
    if (val === null || val === undefined) {
      out += `${pad}${key}: null\n`;
    } else if (typeof val === "boolean" || typeof val === "number") {
      out += `${pad}${key}: ${val}\n`;
    } else if (typeof val === "string") {
      if (val.includes("\n")) {
        out += `${pad}${key}: |\n`;
        for (const line of val.split("\n")) {
          out += `${pad}  ${line}\n`;
        }
      } else {
        // Escape strings that could be misinterpreted as YAML
        const needsQuote =
          val.includes(":") ||
          val.includes("#") ||
          val.startsWith("{") ||
          val.startsWith("[") ||
          val.startsWith("'") ||
          val.startsWith('"') ||
          val === "" ||
          val === "true" ||
          val === "false" ||
          val === "null";
        out += `${pad}${key}: ${needsQuote ? `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : val}\n`;
      }
    } else if (Array.isArray(val)) {
      out += `${pad}${key}:\n`;
      for (const item of val) {
        if (typeof item === "object" && item !== null) {
          out += `${pad}  -\n`;
          out += serializeToYaml(
            item as Record<string, unknown>,
            indent + 2,
          );
        } else {
          out += `${pad}  - ${formatYamlScalar(item)}\n`;
        }
      }
    } else if (typeof val === "object") {
      out += `${pad}${key}:\n`;
      out += serializeToYaml(val as Record<string, unknown>, indent + 1);
    }
  }
  return out;
}

function formatYamlScalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") {
    const needsQuote =
      value.includes(":") ||
      value.includes("#") ||
      value.startsWith("{") ||
      value.startsWith("[") ||
      value.startsWith("'") ||
      value.startsWith('"') ||
      value === "" ||
      value === "true" ||
      value === "false" ||
      value === "null";
    return needsQuote ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : value;
  }
  return JSON.stringify(value);
}

/** Map language identifier to file extension for code embed downloads. */
export function getExtForLang(language: string): string {
  const map: Record<string, string> = {
    javascript: "js",
    typescript: "ts",
    python: "py",
    ruby: "rb",
    rust: "rs",
    golang: "go",
    go: "go",
    java: "java",
    kotlin: "kt",
    swift: "swift",
    csharp: "cs",
    "c#": "cs",
    cpp: "cpp",
    "c++": "cpp",
    c: "c",
    html: "html",
    css: "css",
    scss: "scss",
    json: "json",
    yaml: "yml",
    yml: "yml",
    xml: "xml",
    sql: "sql",
    shell: "sh",
    bash: "sh",
    zsh: "sh",
    powershell: "ps1",
    dockerfile: "Dockerfile",
    docker: "Dockerfile",
    markdown: "md",
    md: "md",
    toml: "toml",
    ini: "ini",
    lua: "lua",
    r: "r",
    php: "php",
    perl: "pl",
    scala: "scala",
    svelte: "svelte",
    vue: "vue",
    jsx: "jsx",
    tsx: "tsx",
  };
  return map[language.toLowerCase()] ?? (language.toLowerCase() || "txt");
}

function humanizeDuration(seconds: number): string {
  if (seconds === 0) return "never";
  if (seconds < 3600) return `${Math.round(seconds / 60)} minute(s)`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} hour(s)`;
  return `${Math.round(seconds / 86400)} day(s)`;
}

function printMentionsHelp(): void {
  console.log(`Mentions commands:
  openmates mentions list [--type <type>] [--json]
  openmates mentions search <query> [--json]

Types:
  model_alias       Model shortcuts (@Best, @Fast)
  model             AI models (@Claude-Opus-4.6, @GPT-5.4)
  mate              AI mates/personas (@Sophia, @Finn)
  skill             App skills (@Web-Search, @Code-Get-Docs)
  focus_mode        Focus modes (@Web-Research)
  settings_memory   Memories (@Code-Projects)

Use @mentions in chat messages:
  openmates chats new "@Sophia tell me about React hooks"
  openmates chats send --chat abc "@best what's the weather?"
  openmates chats new "@Web-Search latest AI news"
  openmates chats new "@Code-Projects review my architecture"`);
}

function printHelp(): void {
  const version = getCliPackageVersion();
  // npm prereleases come from dev; stable packages come from main (publish-cli.yml).
  const releaseBranch = version === "unknown" ? "unknown" : version.includes("-") ? "dev" : "main";
  console.log(`OpenMates CLI ${version}
Release branch: ${releaseBranch}

Commands:
  openmates login                            Pair-auth login
  openmates signup                           Create an account from the terminal
  openmates logout                           Log out and clear session
  openmates whoami [--json]                  Show account info
  openmates switch-to [personal|team]        List or switch Personal/Team context
  openmates credits [--json]                 Show credits for the active context
  openmates chat --goal <goal>               Start a saved chat with an attached draft plan
  openmates chats [--help]                   Chat commands (list, search, show, ...)
  openmates tasks [--help]                   Task commands (list, create, board, ...)
  openmates plans [--help]                   Plan commands (list, create, approve, checks, ...)
  openmates projects [--help]                Deterministic Project CRUD and encrypted remote files
  openmates teams [--help]                   Team lifecycle, membership, billing, and move commands
  openmates drafts [--help]                  Encrypted draft lifecycle commands
  openmates ideabucket [--help]              IdeaBucket add, audio, status, and process commands
  openmates apps [--help]                    App skill commands (list, run, ...)
  openmates workflows [--help]               Server-side workflow commands
  openmates mentions [--help]                List available @mentions
  openmates embeds [--help]                  Embed commands (show)
  openmates settings [--help]                Predefined settings commands
  openmates connected-accounts [--help]      Connected account import helpers
  openmates connect-account [--help]         Local connected-account setup helpers
  openmates finance [--help]                 Finance account analysis commands
  openmates wiki [--help]                    Search Wikipedia and read article summaries
  openmates learning-mode [--help]           Account-wide Learning Mode controls
  openmates inspirations [--lang <code>] [--json]   Daily inspirations
  openmates newchatsuggestions [--limit <n>] [--json]   Personalized new chat suggestions
  openmates feedback [--help]                Assistant response feedback helpers
  openmates benchmark [--help]               Run real model benchmarks with usage tagged as benchmark spend
  openmates remote-access [--path <folder>] [--enable-commands]  Attach a local Project source in the foreground
  openmates support                          Show voluntary financial support options
  openmates version                          Show CLI version and update availability
  openmates update                           Update the installed OpenMates CLI package
  openmates upgrade                          Alias for openmates update
  openmates server [--help]                   Server management (install, start, stop, ...)
  openmates docs [--help]                     Browse, search, and download documentation
  openmates e2e provision-auth-accounts       Provision local E2E auth-account artifacts

Flags:
  --json          Output raw JSON instead of formatted output
  --profile <name>        Use an isolated login profile (also OPENMATES_PROFILE)\n  --api-url <url> Override API base URL (default: installed self-host server, then https://api.openmates.org)
  --api-key <key> Optional API key override (or set OPENMATES_API_KEY)
  --version, -v, -version  Show CLI version and update availability
  --help          Show contextual help for any command`);
}

function printVersionHelp(): void {
  console.log(`OpenMates CLI version command:
  openmates version [--json]
  openmates --version [--json]
  openmates -v [--json]
  openmates -version [--json]

Prints the installed CLI version, checks the latest npm version, and shows the
upgrade command when an update is available.

Options:
  --json  Output the version/update status as JSON`);
}

function printSelfUpdateHelp(): void {
  console.log(`OpenMates CLI update commands:
  openmates update [--version <version|tag>] [--package-manager <name>] [--dry-run] [--verbose] [--json]
  openmates upgrade [--version <version|tag>] [--package-manager <name>] [--dry-run] [--verbose] [--json]

Updates the globally installed openmates package using the saved release channel.
Stable installations default to stable; prereleases default to dev.
Channel changes persist only after a successful update or up-to-date check.

Options:
  --version <version|tag>       Install a specific npm version or dist-tag (one-time override)
  --package-manager <name>      npm, pnpm, yarn, or bun (default: detect, then npm)
  --dry-run                     Print the package-manager command without running it
  --channel <dev|stable|main>    Save release channel (dev uses the npm prerelease tag; stable/main uses latest)
  --allow-downgrade             Explicitly allow installing an older version
  --verbose                     Stream package-manager output during installation
  --path <installation>         Also update this server's Caddy configuration from its installed release
  --role <core|upload|preview>   Server role for the Caddy update (default: saved role or core)
  --caddy-config <file>          Active host Caddyfile; otherwise detect the running service
  --caddy-profile <name>         Use official-upload for the shared production/development upload host
  --json                        Output the update plan/result as JSON`);
}

function printRemoteAccessHelp(): void {
  console.log(`Remote access command:
  openmates remote-access [--path <folder>]... [--project <slug|id|new>] [--write-policy apply_and_show|always_ask] [--task-cache <folder>] [--enable-commands] [--json]

Behavior:
  Discovers repository Projects below the current working directory by default.
  Repeated --path values replace default discovery. For an unlinked folder, select
  an existing Project or explicitly choose 'new' to create one, then choose its
  write policy. Non-interactive setup requires --project and --write-policy.
  --enable-commands performs one-time protected Linux host setup when needed.
  It may request administrator authorization in an interactive terminal. Without
  this flag, unavailable command protection does not affect Project file access.
  The command remains connected in the foreground;
  keep the terminal open or use zellij, tmux, or screen.

Security:
  Source metadata is stored locally under ~/.openmates/remote-sources.json.
  Preview cache defaults to ~/.openmates/remote-cache/<source-id>.
  Task cache defaults to ~/.openmates/project-task-cache, separated by account and Project.
  --task-cache selects a different private cache folder; Task sync uses the same live connection.
  Project metadata and bridge payloads are encrypted automatically. List, search,
  and text preview stay inside approved roots and exclude protected, ignored,
  binary, symlink-escaped, and out-of-root paths.`);
}

function printConnectedAccountsHelp(): void {
  console.log(`Connected account commands:
  openmates connected-accounts import --payload <OMCA1...> [--json]

Imports one passcode-protected connected account generated from web settings.
The CLI prompts for the passcode interactively, validates the provider token with
a harmless read, then re-encrypts the account for the currently logged-in CLI
account before storing it.

Team connected accounts are not supported in Teams V1 yet.

Options:
  --payload <OMCA1...>  Required encrypted import payload from web settings
  --json               Output a redacted JSON summary

Security:
  Do not pass the passcode as a flag. It is always entered through a hidden prompt.`);
}

function printFinanceHelp(): void {
  console.log(`Finance commands:
  openmates finance check-accounts [--connected-account <id>] [--csv <file.csv[,file.tsv]>] [--json]

Runs the read-only Finance Check accounts skill through OpenMates API. Revolut
Business access stays server-mediated through short-lived connected-account token
refs; raw merchant names are returned only as category-aware placeholders.

Filters:
  --from <YYYY-MM-DD>              Start date
  --to <YYYY-MM-DD>                End date
  --period <monthly|quarterly|yearly|custom>
  --projection-horizon <monthly|quarterly|yearly>
  --direction <income|expense>
  --category <csv>                 Category filter(s)
  --account <csv>                  Normalized account ref filter(s)
  --source <csv>                   Source ref filter(s)
  --state <csv>                    Transaction state filter(s)
  --placeholder <csv>              Counterparty placeholder filter(s)

Options:
  --connected-account <id>         Use a specific Revolut Business connected account
  --csv <paths>                    Add canonical OpenMates CSV/TSV statements
  --csv-only                       Do not auto-select a connected account
  --json                           Output raw JSON`);
}

function printConnectAccountHelp(): void {
  console.log(`Connect account commands:
  openmates connect-account proton [--write] [--json]
  openmates connect-account revolut-business [--production] [--output <dir>] [--overwrite] [--json]
  openmates connect-account revolut-business consent-url --client-id <ClientID> [--json]
  openmates connect-account revolut-business exchange-code --client-id <ClientID> --code <url-or-code>

Starts a local Proton Mail Bridge connector for OpenMates Mail. Proton Bridge
owns Proton login. OpenMates never asks for your Proton account password.
Proton Mail Bridge requires a paid Proton Mail plan; free Proton accounts cannot
use Bridge IMAP/SMTP access.
If Bridge is missing, the CLI prints OS-specific install instructions and stops;
install Bridge yourself, sign in through Proton Bridge, then rerun this command.

Proton connector behavior:
  Read-only by default.
  Active only while this CLI process keeps running.
  Use screen, tmux, or zellij for long-lived terminal sessions.
  Bridge IMAP/SMTP credentials stay local to this process and are not stored in OpenMates cloud.

Revolut Business behavior:
  One-command setup for the server-mediated OpenMates connected-account flow.
  Generates a local private key plus public X.509 certificate for the Business API.
  Paste the printed public certificate into Revolut's X509 public key field.
  Paste the printed OpenMates server IP into Revolut's Production IP whitelist.
  Save the certificate in Revolut, click Enable, then paste the returned code back here.
  OpenMates exchanges the code on the server, validates a read-only account call,
  then stores the token/private-key bundle as a client-side encrypted connected account.
  consent-url and exchange-code are developer fallbacks only.

Options:
  --write              Enable Proton Mail send capability after confirmation. Sends are delayed 30 seconds for undo.
  --production         Generate Revolut certificate paths/redirect URI for production instead of sandbox.
  --title <title>      Revolut certificate title (default: OpenMates FinanceApp)
  --redirect-uri <url> OAuth redirect URI to register in Revolut
  --client-id <id>     Revolut ClientID from the API certificate details
  --code <url-or-code> Authorization code or full failed callback URL
  --scope <scope>      Revolut consent scope for consent-url (default: READ)
  --private-key <path> Private key path for exchange-code
  --output <dir>       Directory for Revolut private/public certificate files
  --overwrite          Replace existing Revolut certificate files in the output directory
  --json               Output a redacted JSON summary`);
}

function printFeedbackHelp(): void {
  console.log(`Feedback commands:
  openmates feedback assistant-response --rating <1-5> [--json]

Mirrors the web chat assistant-response feedback decision:
  4-5 stars  Thank the user only
  1-3 stars  Thank the user and prompt a report issue with the standard prefill

Options:
  --rating <1-5>  Required star rating
  --json          Output the decision contract as JSON`);
}

function printLearningModeHelp(): void {
  console.log(`Learning Mode commands:
  openmates learning-mode status [--json]
  openmates learning-mode enable --age-group <group> --passcode <passcode> [--collaborative-build | --no-collaborative-build] [--json]
  openmates learning-mode collaborative <on|off> [--passcode <passcode>] [--json]
  openmates learning-mode disable --passcode <passcode> [--json]

Learning Mode is account-wide and applies to CLI, web, Apple, and API chat requests.

Age groups:
  under_10, 10_12, 13_15, 16_18, adult

Options:
  --age-group <group>  Required for enable
  --passcode <value>   Required for enable, disable and collaborative on
  --collaborative-build / --no-collaborative-build
                       Choose collaborative build when enabling (default on,
                       always off for under_10)
  --json               Output backend status JSON`);
}

function printSignupHelp(): void {
  console.log(`Signup command:
  openmates signup --email <email> --username <name> --invite-code <code>

Creates a password account using client-side encrypted signup crypto. Passwords
are entered through hidden prompts and cannot be passed with --password.

Options:
  --email <email>                    Email address; prompted when omitted
  --username <name>                  Username; prompted when omitted
  --invite-code <code>               Invite code when required
  --gift-card-code <code>            Redeem after account creation
  --backup-codes-output <path>       Save backup codes to a 0600 file
  --recovery-key-output <path>       Save recovery key to a 0600 file
  --skip-2fa                         Explicitly skip 2FA setup after warning
  --skip-recovery-key                Explicitly skip recovery key after warning
  --yes                              Confirm warning prompts
  --json                             Output non-secret JSON summary`);
}

function printE2EHelp(): void {
  console.log(`E2E provisioning command:
  openmates e2e provision-auth-accounts --slot 15 --artifact ./test-results/credential-updates/slot-15.env --api-url https://api.dev.openmates.org

Creates local ignored credential artifacts for reserved E2E auth accounts. The
command refuses production API URLs and does not upload GitHub secrets.

Options:
  --slot <14-20>                     Reserved auth-account slot
  --artifact <path>                  Output .env artifact path
  --email <email>                    Test email; prompted/generated when omitted
  --domain <mail-domain>             Generate email at this domain
  --force                            Overwrite local artifact files
  --yes                              Confirm prompts where possible`);
}

function printChatsHelp(): void {
  console.log(`Chats commands:
  openmates chats list [--limit <n>] [--page <n>] [--json]
  openmates chats show <chat-id> [--raw] [--json] [--all]
  openmates chats speak <chat-id> (--message <message-id> | --all) [--json]
  openmates chats messages <chat-id> [--json]
  openmates chats usage <chat-id> [--json]   Show chat usage history and total credits
  openmates chats files <chat-id> [--json]
  openmates chats <chat-id> add-to-project <project-id> [--folder <folder-id>] [--openmates-only|--repo-copy|--remote-cache-copy|--remote-copy] [--json]
  openmates chats <chat-id> remove-from-project <project-id> [--json]
  openmates chats fork <chat-id> --from-message <message-id> [--title <title>] [--json]
  openmates chats rewind <chat-id> --to-message <message-id> [--send <prompt>] [--dry-run] [--yes] [--json]
  openmates chats retry <chat-id> [--dry-run] [--yes] [--json]
  openmates chats open [<n|example-id|slug>] [--json]
  openmates chats search <query> [--json]
  openmates chats new <message> [--slug <slug>] [--project <slug|id>] [--json] [--learning-mode --age-group <group>] [--auto-approve] [--auto-approve-memories] [--accept-task-proposals] [--no-pii-detection] [--no-task-update-jobs]
  openmates chats send [--chat <id>] [--slug <slug>] [--project <slug|id>] [--incognito] <message> [--json] [--auto-approve] [--auto-approve-memories] [--accept-task-proposals] [--no-pii-detection] [--no-task-update-jobs]
  openmates chats send --chat <id> --followup <n> [--json] [--auto-approve] [--auto-approve-memories]
  openmates chats answer-interactive --chat <id> --question-json '<json>' --answer-json '<json>' [--json] [--accept-task-proposals]
  openmates chats download <chat-id> [--output <path>] [--zip] [--json]
  openmates chats delete <id1> [id2] [id3] ... [--yes]
  openmates chats share [<chat-id>] [--expires <seconds>] [--password <pwd>] [--include-sensitive-data] [--json]
  openmates chats incognito <message> [--json] [--no-pii-detection]
  openmates chats incognito-history [--json]      Deprecated: incognito stores no history
  openmates chats incognito-clear                 Deprecated: incognito stores no history

Options for 'list':
  --limit <n>   Number of chats per page (default: 10)
  --page <n>    Page number (default: 1)

Options for 'show':
  --all         Load full chat history. By default, show loads latest 30 messages.
  --raw         Show raw decrypted message content without rendering embeds
                 or cleaning embed references. Useful for debugging.

Options for 'speak':
  --message <id>  Generate or reuse private encrypted paragraph audio for one assistant message.
  --all           Generate or reuse audio for every eligible assistant message in the chat.

Options for 'files':
  Lists uploaded and generated files connected to a saved or public example chat.
  Saved chats require an authenticated CLI session so encrypted embeds can be
  decrypted locally. Public examples also work while logged out.
  --download       Save the decrypted files (e.g. embroidery DST/PES/EXP/JEF/VP3,
                   generated images, uploads) instead of listing them.
  --output <dir>   Folder for --download (default: current folder).

Options for 'fork', 'rewind', and 'retry':
  --from-message <id>  Message boundary for non-destructive fork.
  --to-message <id>    Message boundary to keep when rewinding.
  --send <prompt>      Send a replacement prompt after rewind.
  --dry-run            Show planned deletion without mutating.
  --yes                Apply destructive rewind/retry. Without --yes these commands dry-run.

Options for 'open':
  <n>           Position of the chat to open (default: 1 = most recent)
  <example-id|slug>
                Logged out: public example chat ID or slug
                1 = most recent, 2 = second most recent, etc.
                Opens the chat in your default browser.

Options for 'send':
  --chat <id>      Chat to continue (slug, full UUID, or 8-char short ID)
  --slug <slug>    Private local handle for a newly created saved chat
  --followup <n>   Send the nth follow-up suggestion for this chat instead of
                   typing the full message (requires --chat)
  --incognito      Send without saving to chat history

Options for 'answer-interactive':
  --chat <id>           Chat containing the interactive question
  --question-json       The question payload returned by 'chats send --json'
  --answer-json         Structured answer JSON, for example '{"selection":["opt_a"]}'

Options for 'new', 'send', and 'incognito':
  --auto-approve           Automatically approve server-requested sub-chat batches.
                           Without this, the CLI prompts in the terminal like the web app.
  --auto-approve-memories  Explicitly approve server-requested memory categories.
                            Memories are never approved by default.
                            Use only for trusted non-interactive runs.
  privacy                 Optional offline personal-data anonymization; use privacy help.

  --no-pii-detection       Send personal data in this message as typed. By default,
                            the CLI replaces it with placeholders before send.
                            API keys, tokens and other secrets are always replaced.

Saved-chat task options for 'new', 'send', and 'answer-interactive':
  --accept-task-proposals  Explicitly save assistant task proposals as encrypted
                            Tasks V1 records scoped to the chat. Without this,
                            proposals remain review-only, like the web app card.
  --no-task-update-jobs    Do not advertise task update job support for this chat.

Guest-only options for logged-out 'new':
  --learning-mode          Opt anonymous chat into request-scoped Learning Mode.
  --age-group <group>      Required with --learning-mode: under_10, 10_12,
                            13_15, 16_18, or adult.

Options for 'download':
  --output <path>  Target directory (default: current directory)
  --zip            Create a .zip archive instead of a folder
  Downloads: .yml (YAML export), .md (Markdown), code/ (code embeds),
  transcripts/ (video transcripts), calendar/ (primary event .ics files). Files are saved into a folder named
  with the chat's date and title.

Options for 'delete':
  --yes         Skip confirmation prompt

'show' accepts: full UUID, 8-char short ID, exact/partial title, or "last".

@mentions:
  Use @mentions in messages to invoke models, mates, skills, or attach files:
  @Best, @Fast          Model aliases
  @Claude-Opus-4.6      Specific model
  @Sophia               AI mate/persona
  @Web-Search           App skill
  @Code-Projects        Memories
  @/path/to/file.ts     Attach local file (secrets auto-redacted)

  Sensitive files (.env) use zero-knowledge mode (only names + last 3 chars).
  Private keys (.pem, .key, SSH keys) are blocked by default.

  See all options: openmates mentions list

Examples:
  openmates chats list
  openmates chats open              (opens most recent chat in browser)
  openmates chats open 3            (opens 3rd most recent chat)
  openmates chats open gigantic-airplanes-transporting-rocket-parts
  openmates chats show d262cb68
  openmates chats messages d262cb68
  openmates chats files d262cb68
  openmates chats files example-audio-speak-friendly-welcome-message --json
  openmates chats fork d262cb68 --from-message 8f4e2a1c --title "Clean branch"
  openmates chats rewind d262cb68 --to-message 8f4e2a1c --send "Continue from here" --yes
  openmates chats retry d262cb68 --yes
  openmates chats show last
  openmates chats show "Flight Connections Berlin to Bangkok"
  openmates chats search "Madrid"
  openmates chats new "Hello, what can you help me with?"
  openmates chats new "Help me understand fractions" --learning-mode --age-group 10_12
  openmates chats send --chat d262cb68 "follow-up question"
  openmates chats send --chat d262cb68 --followup 1
  openmates chats send --chat d262cb68 --followup 3
  openmates chats new "@Sophia help me with @./src/app.ts"
  openmates chats new "@best review @/home/user/project/.env"
  openmates chats download last
  openmates chats download d262cb68 --output ~/exports
  openmates chats download last --zip
  openmates chats delete d262cb68 a1b2c3d4
  openmates chats share d262cb68
  openmates chats share last --expires 604800
  openmates chats share d262cb68 --password mypass`);
}

function printTasksHelp(): void {
  console.log(`Tasks commands:
  openmates tasks list [--status <status>] [--chat <id>|--external-chat codex:<thread-uuid>|claude:<session-uuid>] [--project <id>] [--label <label>] [--priority <level>] [--json]
  openmates tasks board [--chat <id>|--external-chat codex:<thread-uuid>|claude:<session-uuid>] [--project <id>] [--label <label>] [--priority <level>] [--json]
  openmates tasks show <task-id|short-id> [--json]
  openmates tasks <task-id|short-id> add-to-project <project-id> [--json]
  openmates tasks <task-id|short-id> remove-from-project <project-id> [--json]
  openmates tasks history <task-id|short-id> [--limit <n>] [--json]
  openmates tasks restore <task-id|short-id> --entry <history-entry-id> [--state before|after] [--json]
  openmates tasks create --title <title> [--description <text>] [--assign user|openmates|external-ai|unassigned] [--chat <id>|--external-chat codex:<thread-uuid>|claude:<session-uuid> [--external-chat-title <title>]] [--project <id>] [--label <label>] [--priority <level>] [--status <status>] [--due <date>] [--json]
  openmates tasks edit <task-id|short-id> [--title <title>] [--description <text>] [--chat <id>|--external-chat codex:<thread-uuid>|claude:<session-uuid> [--external-chat-title <title>]] [--label <label>] [--add-label <label>] [--remove-label <label>] [--priority <level>] [--assign user|openmates|external-ai|unassigned] [--status <status>] [--due <date>] [--json]
  openmates tasks delete <task-id|short-id> --confirm [--json]
  openmates tasks start <task-id|short-id> [--json]
  openmates tasks status [<task-id|short-id>] [--json]
  openmates tasks connect <task-id|short-id> --thread <codex-thread-uuid> [--json]
  openmates tasks connection <task-id|short-id> [--json]
  openmates tasks resume <task-id|short-id>
  openmates tasks block <task-id|short-id> --reason-code <code> [--reason-text <private-text>] [--json]
  openmates tasks unblock <task-id|short-id> [--json]
  openmates tasks skip <task-id|short-id> [--json]
  openmates tasks done <task-id|short-id> [--json]
  openmates tasks reorder <task-id|short-id> [--before <task-id>] [--after <task-id>] [--position <n>] [--status <status>] [--json]
  openmates tasks dependencies list <task-id|short-id> [--json]
  openmates tasks dependencies add|remove <task-id|short-id> --target plan:<id>|task:<id> [--recovery-root <external-root>] [--json]
  openmates tasks activity list <task-id|short-id> [--max-entries <1-200>] [--cursor <cursor>] [--newest-first] [--json]
  openmates tasks activity search <task-id|short-id> --query <text> [--max-entries <1-200>] [--json]
  openmates tasks activity add <task-id|short-id> --message <text> [--as-assignee] [--delivery-id <sha256>] [--json]
  openmates tasks activity flush <task-id|short-id> [--as-assignee] [--json]
  openmates tasks activity delete <task-id|short-id> <entry-id> [--json]

Context: use --personal or --team <team-id> for Task create, list, show, and delete.

External chats: codex:<thread-uuid> links a Codex thread (CODEX_THREAD_ID); claude:<session-uuid>
links a Claude Code session and must run inside that session (CLAUDE_CODE_SESSION_ID).
Claude links do not change assignment; connect, connection and resume support Codex only.

Chat-scoped aliases:
  openmates chats <chat-id> tasks list
  openmates chats <chat-id> tasks board
  openmates chats <chat-id> tasks create --title <title>

Statuses:
  backlog, todo, in_progress, blocked, done

Priority levels:
  none, low, medium, high, urgent

Notes:
  Task IDs accept full task_id or human short IDs such as OM-6.
  Labels organize tasks privately. --tag, --tags, --add-tag, and --remove-tag are accepted aliases.
   --reason remains a compatibility alias for --reason-code. External context, titles, and blocker explanations are encrypted locally; use --json for authorized plaintext fields.`);
}

function printPlansHelp(): void {
  console.log(`Plans commands:
  openmates plans list [--status <status>] [--active] [--chat <id>] [--project <id>] [--json]
  openmates plans show <plan-id|short-id> [--json]
  openmates plans <plan-id|short-id> add-to-project <project-id> [--json]
  openmates plans <plan-id|short-id> remove-from-project <project-id> [--json]
  openmates plans history <plan-id|short-id> [--limit <n>] [--json]
  openmates plans restore <plan-id|short-id> --entry <history-entry-id> [--state before|after] [--json]
  openmates plans create --title <title> --project <id> [--goal <goal>] [--summary <text>] [--chat <id>] [--status <status>] [--json]
  openmates plans create --goal <goal> --project <id> [--chat <id>] [--json]
  openmates plans edit|update <plan-id|short-id> [--title <title>] [--goal <goal>] [--summary <text>] [--status <status>] [--json]
  openmates plans approve <plan-id|short-id> --chat <id> [--json]
  openmates plans activate <plan-id|short-id> --chat <id> [--json]
  openmates plans attach <plan-id|short-id> --chat <id> [--json]
  openmates plans start <plan-id|short-id> [--json]
  openmates plans pause <plan-id|short-id> [--json]
  openmates plans resume <plan-id|short-id> [--json]
  openmates plans archive <plan-id|short-id> [--json]
  openmates plans complete <plan-id|short-id> [--json]
  openmates plans delete <plan-id|short-id> --confirm [--recovery-root <external-root>] [--json]
  openmates plans dependencies list <plan-id|short-id> [--json]
  openmates plans dependencies add|remove <plan-id|short-id> --target plan:<id>|task:<id> [--recovery-root <external-root>] [--json]
  openmates plans assumptions list <plan-id|short-id> [--json]
  openmates plans assumptions create|update <plan-id|short-id> [--assumption <id>] [--text <text>] [--sub-chat <chat-id>] [--proof-embed <id>|--proof-file <path[:start[:end]]>|--proof-url <https-url>] [--json]
  openmates plans revisions list|submit-for-review|status|diff <plan-id|short-id> [--json]
  openmates plans success-criteria add|edit|remove <plan-id|short-id> --criterion <id> --text <criterion> [--type <type>] [--required] [--json]
  openmates plans criteria add|edit|remove <plan-id|short-id> --criterion <id> --text <criterion> [--type <type>] [--required] [--json]
  openmates plans tasks list|add|edit|remove <plan-id|short-id> [...task options]
  openmates plans learnings list <plan-id|short-id> [--json]
  openmates plans learnings show <plan-id|short-id> --learning <learning-id> [--json]
  openmates plans learnings add <plan-id|short-id> --title <title> [--type workflow_improvement|agent_instruction_improvement] [--target workflow|project_agent_instructions] [--status draft|proposed|accepted] [--task-draft <text>] [--json]
  openmates plans learnings edit <plan-id|short-id> --learning <learning-id> [--status <status>] [--task-draft <text>] [--json]
  openmates plans learnings remove <plan-id|short-id> --learning <learning-id> [--json]
  openmates plans learnings create-tasks <plan-id|short-id> (--learning <learning-id> | --all) [--json]
  openmates plans checks add <plan-id|short-id> --kind <manual_check|command|ai_evaluator> [--command <cmd>] [--prompt <text>] [--expected <text>] [--required] [--json]
  openmates plans checks edit|remove <plan-id|short-id> --verification <id> [--status <status>] [--json]
  openmates plans checks evidence <plan-id|short-id> --verification <id> --status <status> [--summary <text>] [--score <n>] [--json]

Chat-scoped aliases:
  openmates chats <chat-id> plans list
  openmates chats <chat-id> plans create --goal <goal> --project <id>
  openmates chats <chat-id> plans approve <plan-id|short-id>
  openmates chat --goal <goal> --project <id>

Statuses:
  draft, checking_assumptions, awaiting_confirmation, active, executing, running_checks, blocked, completed, archived

Learning finalized statuses:
  proposed, accepted, applied

Check statuses:
  proposed, pending, passed, failed, passed_unexpectedly, skipped, skipped_with_reason, not_applicable, waived

Notes:
  Plan IDs accept full plan_id or human short IDs such as PLAN-A1B2C3.
  Every newly created Plan requires at least one Project link via --project.
  approve/activate require a primary chat because active plans use the chat as the command center.
  pause currently moves a plan back to awaiting_confirmation; resume sets it active.
  Normal output decrypts plan fields locally; use --json for machine-readable plaintext fields.`);
}

function printGoalChatHelp(): void {
  console.log(`Goal chat command:
  openmates chat --goal <goal> --project <id> [--title <title>] [--json]

Starts a new saved chat and attaches a minimal encrypted draft Plan to it.
Use this for lightweight agentic work that should keep a durable goal, checks,
and continuation state available from the chat.

Options:
  --goal <goal>      Required durable goal for the attached Plan
  --title <title>    Optional Plan title (defaults to the goal)
  --summary <text>   Optional Plan summary
  --project <id>     Required Project link for the Plan
  --json             Output chat and Plan details as JSON

Examples:
  openmates chat --goal "Improve the onboarding email and verify it reads clearly"
  openmates chat --goal "Ship the docs update" --title "Docs launch" --json`);
}

function printProjectsHelp(): void {
  console.log(`Projects commands:
  openmates projects list [--include-archived] [--personal|--team <team>] [--json]
  openmates projects show <project> [--personal|--team <team>] [--json]
  openmates projects open <project> [--personal|--team <team>] [--json]
  openmates projects create <name> [--write-policy apply_and_show|always_ask] [--description <text>] [--icon <name>] [--color <token>] [--pinned] [--personal|--team <team>] [--json]
  openmates projects settings <project> [--write-policy apply_and_show|always_ask] [--auto-selection on|off] [--focus-activation delayed|immediate|approval] [--personal|--team <team>] [--json]
  openmates projects settings <project> focus activate|deactivate --chat <chat-id> [--personal|--team <team>] [--json]
  openmates projects settings <project> command-presets list|enable|disable [<preset-id>] [--source <source-id>|--path <folder>] [--json]
  openmates projects settings <project> command-resources list [--source <source-id>|--path <folder>] [--json]
  openmates projects settings <project> command-resources enable|disable writable|network|credential <profile-id> [--host-path <absolute-folder>] [--environment TARGET=LOCAL_ENV,...] [--source <source-id>|--path <folder>] [--json]
  openmates projects settings <project> command stop <execution-id> --chat <chat-id> [--json]
  openmates projects update <project> [--name <name>] [--description <text>] [--icon <name>] [--color <token>] [--pin|--unpin] [--personal|--team <team>] [--json]
  openmates projects archive <project> [--personal|--team <team>] [--json]
  openmates projects unarchive <project> [--personal|--team <team>] [--json]
  openmates projects delete <project> [--confirm <exact-project-id>] [--personal|--team <team>] [--json]
  openmates projects items list <project> [--personal|--team <team>] [--json]
  openmates projects items remove <project> --type <type> --target <id> [--confirm] [--personal|--team <team>] [--json]
  openmates projects sources list <project> [--personal|--team <team>] [--json]
  openmates projects sources remove <project> --source <source-id> [--confirm <source-id>] [--personal|--team <team>] [--json]
  openmates projects files list <project> [--source <source-id>] [--path <relative-path>] [--depth <n>] [--personal|--team <team>] [--json]
  openmates projects files search <project> <query> [--source <source-id>] [--personal|--team <team>] [--json]
  openmates projects files read <project> <relative-path> [--include-ignored] [--source <source-id>] [--personal|--team <team>] [--json]
  openmates projects ask <name> [--description <text>] [--json]
  openmates projects history <project-id> [--limit <n>] [--json]
  openmates projects restore <project-id> --entry <history-entry-id> [--state before|after] [--json]
  openmates projects plans <project> [--json]
  openmates projects tasks <project> [--json]

Notes:
  Project metadata is encrypted by clients. History and restore operate on opaque encrypted snapshots.
  Focus activation decrypts the Project-owned default instructions locally and applies them only to the named saved chat.
  Command presets remain disabled until explicitly enabled; grants are stored in private CLI state outside the Project folder.
  Resource profiles also require explicit local activation. Credential values are read only from the selected local environment variables at execution time.
  Stored Project commands use the persisted Personal/Team context unless an explicit flag is supplied.
  Non-interactive and JSON live file requests require an explicit context before source discovery.
  File operations are read-only, bounded, encrypted between CLIs, and never fall back to an AI model.
  openmates remote-access remains the foreground source-host command.
  Whole-change-set undo remains available through openmates history undo <change-set-id>.`);
}

function printTeamsHelp(): void {
  console.log(`Teams commands:
  openmates teams list [--json]
  openmates teams switch <team-id> [--json]
  openmates teams personal [--json]
  openmates teams <team-slug-or-id> switch-to [--json]
  openmates teams show <team-id> [--json]
  openmates teams create --name <name> [--description <description>] [--slug <slug>] [--switch] [--json]
  openmates teams update <team-id> [--name <name>] [--description <description>] [--slug <slug>] [--json]
  openmates teams profile-image generated <team-id> [--icon <name>] [--background-color <hex>] [--json]
  openmates teams profile-image upload <team-id> --file <jpg-or-png> [--json]
  openmates teams profile-image get <team-id> --output <path> [--json]
  openmates teams delete <team-id> --yes [--json]
  openmates teams invite <team-id> (--email <email>|--user <user-id>) [--role admin|member|viewer] [--json]
  openmates teams accept-invite <invite-id-or-url> [--email <recipient-email>] [--key <fragment-key>] [--json]
  openmates teams decline-invite <invite-id> [--json]
  openmates teams access-requests <team-id> [--status pending_access_approval|all] [--json]
  openmates teams approve-access <team-id> <access-request-id> [--encrypted-team-key <value>] [--json]
  openmates teams reject-access <team-id> <access-request-id> [--json]
  openmates teams role <team-id> --user <user-id> --role admin|member|viewer [--json]
  openmates teams members list <team-id> [--json]
  openmates teams members show <team-id> <member-user-id> [--json]
  openmates teams member message <team-id> <member-hash> [text] [--json]
  openmates teams profile show <team-id> [--json]
  openmates teams profile edit <team-id> [--name <display-name>] [--avatar <value>] [--json]
  openmates teams remove-member <team-id> --user <user-id> [--json]
  openmates teams billing <team-id> [--json]
  openmates teams storage <team-id> [--json]
  openmates teams storage notice <team-id> [--limit 1..100] [--after-unit-id <cursor>] [--json]
  openmates teams billing bank-transfer create <team-id> --credits <amount> [--billing-address-file <json-file>] [--json]
  openmates teams billing address <show|set|clear> <team-id> [--billing-address-file <json-file>]
  openmates teams billing bank-transfer status <team-id> <order-id> [--json]
  openmates teams billing bank-transfer list <team-id> [--json]
  openmates teams usage <team-id> [--user <user-id>] [--json]
  openmates teams move <team-id> --type chat|project|task|plan|workflow --id <resource-id> --yes [--json]
  openmates teams export <team-id> --output <path> [--json]
  openmates teams import --file <path> (--team <team-id>|--new-team-name <name>) [--json]

Context:
  openmates switch-to lists personal and team contexts.
  openmates switch-to personal returns commands to personal context.
  openmates switch-to <team-slug-or-id> persists the active team for team-aware commands.
  openmates teams <team-slug-or-id> switch-to is an alias for team switching.
  Team deletion always prompts for interactive 2FA or email verification; codes cannot be passed as flags.
  Team V1 only supports team-wide workspace visibility.`);
}

function printSwitchToHelp(): void {
  console.log(`Switch context command:
  openmates switch-to
  openmates switch-to personal [--json]
  openmates switch-to <team-slug-or-id> [--json]
  openmates teams <team-slug-or-id> switch-to [--json]

Lists or changes the active Personal/Team context used by team-aware CLI commands.

Options:
  --json  Output available targets or the selected context as JSON`);
}

function printDraftsHelp(): void {
  console.log(`Draft commands:
  openmates drafts create <text> [--chat <uuid>] [--preview <text>] [--json]
  openmates drafts update <chat-id> <text> [--preview <text>] [--json]
  openmates drafts list [--refresh] [--json]
  openmates drafts get <chat-id> [--refresh] [--json]
  openmates drafts clear <chat-id> [--json]
  openmates drafts sync [--json]

Draft plaintext is encrypted locally with the account master key. Only Format-D
ciphertext and version metadata are sent to the server or written to CLI cache.`);
}

function printIdeaBucketHelp(): void {
  console.log(`IdeaBucket commands:
  openmates ideabucket add <text> [--chat <uuid>] [--bucket <id>] [--scheduled-at <unix>] [--prompt <text>] [--json]
  openmates ideabucket audio <file> [--chat <uuid>] [--bucket <id>] [--scheduled-at <unix>] [--prompt <text>] [--json]
  openmates ideabucket status [bucket-id] [--json]
  openmates ideabucket settings get [--json]
  openmates ideabucket settings set [--prompt <text>] [--times <HH:MM[,HH:MM]>] [--json]
  openmates ideabucket process <bucket-id> [--now] [--json]

Adding text or audio updates the encrypted OpenMates IdeaBucket draft for the
processing bucket and sends only ciphertext plus sparse non-content metadata to
the server. Audio reuses OpenMates upload and audio.transcribe before encrypting
the bucket draft. Settings are stored as OpenMates account-backed encrypted
settings/memories and are used as defaults when add/audio omit prompt or schedule.`);
}

function printAppsHelp(): void {
  console.log(`Apps commands:
  openmates apps list [--json]
  openmates apps <app-id> [--json]                    App info
  openmates apps info <app-id> [--json]               App info (explicit)
  openmates apps audio transcribe --file <path> [--output <path>] [--json]
  openmates apps skill-info <app-id> <skill-id> [--json]
  openmates apps examples <app-id> [skill-id] [--json]
  openmates apps <app-id> <skill-id> [value] [options] [--json]
  openmates apps <app-id> <skill-id> --input '<json>' [--json]
  openmates apps code run --language python --code 'print("Hello")'
  openmates apps code run --entry main.py --file main.py [--file requirements.txt]
  openmates apps code run --entry main.py --dir ./project [--exclude node_modules]
  openmates apps images detect-ai --file ./image.png [--json]
  openmates apps models3d search --query benchy [--count 10] [--providers SOURCE] [--json]
  openmates apps design export-icon lucide:home --output home.svg [--color '#111827']
  openmates apps design embroidery --file ./graphic.svg --width 90 [--hoop 100x100] [--output ./dir]
  openmates apps travel booking-link --token "<token>" [--context '<json>']

Authentication:
  Uses your logged-in session (run 'openmates login' first).
  Optionally: --api-key <key> or set OPENMATES_API_KEY.

Advanced direct-call safety:
  --disable-prompt-injection-protection skips semantic GPT-OSS scanning for direct app-skill calls only.

Examples:
  openmates apps list
  openmates apps web
  openmates apps web search "OpenMates AI assistant" --json
  openmates apps weather forecast Berlin --days 2 --json
  openmates apps math calculate "sqrt(144)" --mode numeric --json
  openmates apps code get_docs --library React --question "How do I use useState?" --json
  openmates apps examples travel search_connections
  openmates apps code run --language python --source-filename hello.py --code 'print("Hello from CLI")'
  openmates apps images detect-ai --file ./image.png --json
  openmates apps models3d search --query benchy --count 2 --providers SOURCE --json
  openmates apps design search_icons --query home --count 12 --json
  openmates apps design export-icon lucide:home --format png --size 64 --output home.png
  openmates apps travel booking-link --token "<booking_token from search result>"
  openmates apps skill-info web search`);
}

function printDesignEmbroideryHelp(): void {
  console.log(`Design embroidery command:
  openmates apps design embroidery --file <graphic.svg> --width <mm> [options]

Turns a local SVG into embroidery machine files (DST, PES, EXP, JEF, VP3) plus a
stitch preview and the prepared SVG, saved decrypted to --output. The graphic is
uploaded encrypted into a temporary chat that runs design.embroidery (charged like
the same request in a chat) and the chat is deleted afterwards.

Options:
  --file <path>          Local .svg graphic (required; vectorize photos first).
  --width <mm>           Design width in millimetres, 20-400 (required unless --fit-hoop).
  --hoop <size>          100x100, 130x180, 160x260, 200x300 or none. Default: none.
  --fit-hoop             Size the design to fill --hoop instead of --width.
  --fabric <kind>        normal, light or stretchy. Default: normal.
  --border-mm <mm>       Add a sew-on border, 1-8 mm (with --applique: the satin edge, 2-8 mm, default 3).
  --applique             Appliqué: tack-down and satin edge in one file, one stop (trim the fabric there).
  --border-colour <hex>  Border thread colour. Default: #000000.
  --output <dir>         Folder for the files. Default: ./<file name>-embroidery
  --timeout <seconds>    Wait limit for the conversion. Default: 900.
  --keep-chat            Keep the temporary chat instead of deleting it.
  --json                 Print the result summary and saved paths as JSON.

Examples:
  openmates apps design embroidery --file ./graphic.svg --width 90 --hoop 100x100
  openmates apps design embroidery --file ./logo.svg --width 70 --fabric stretchy --border-mm 2 --output ./logo-files --json`);
}

async function handleDesignEmbroidery(
  client: OpenMatesClient,
  positionals: string[],
  flags: Record<string, string | boolean>,
  apiKey?: string,
): Promise<void> {
  if (flags.help === true) {
    printDesignEmbroideryHelp();
    return;
  }
  if (apiKey || !client.hasSession()) {
    console.error(
      "design embroidery needs a logged-in CLI session (it uploads the graphic into a temporary encrypted chat).\n" +
        "Run: openmates login",
    );
    process.exit(1);
  }
  let options;
  try {
    options = parseEmbroideryOptions(positionals, flags);
  } catch (err) {
    console.error(`\x1b[31m✗ ${err instanceof Error ? err.message : String(err)}\x1b[0m\n`);
    printDesignEmbroideryHelp();
    process.exit(1);
  }
  const json = flags.json === true;
  const teamContext = teamContextFromFlags(flags);
  const { mkdtemp, copyFile, rm } = await import("node:fs/promises");
  const { join, basename } = await import("node:path");
  const { tmpdir } = await import("node:os");
  // @file mentions are whitespace-delimited: give paths with spaces a safe temporary name.
  let tempDir: string | null = null;
  let fileToken = options.file;
  if (/\s/.test(fileToken)) {
    tempDir = await mkdtemp(join(tmpdir(), "openmates-embroidery-"));
    fileToken = join(tempDir, basename(options.file).replace(/\s+/g, "-"));
    await copyFile(options.file, fileToken);
  }
  try {
    const outcome = await runDesignEmbroidery(
      {
        sendTurn: async (message) => {
          const result = await sendMessageStreaming(
            client,
            { message, chatId: undefined, incognito: false, json: true, ...teamContext },
            new OutputRedactor(),
          );
          if (result.status === "signup_required") throw new Error("This account cannot run app skills yet; finish signup first.");
          const chatId = "chatId" in result ? result.chatId : result.chat_id;
          return { chatId, status: result.status };
        },
        loadEmbeds: async (chatId) => {
          const { chat, messages } = await client.getChatMessages(chatId, teamContext);
          return chatEmbroideryEmbeds(client, chat.id, messages, teamContext);
        },
        saveFiles: async (embeds, outputDir) => {
          const downloads = embeds.flatMap((embed) => listEmbedFiles(embed).map((entry) => ({ embed, entry })));
          return saveChatEmbedFiles(client, downloads, outputDir);
        },
        deleteChat: (chatId) => client.deleteChat(chatId, teamContext),
        progress: (line) => {
          if (!json) process.stderr.write(`\x1b[2m${line}\x1b[0m\n`);
        },
      },
      options,
      fileToken,
    );
    const summaries = outcome.results.map(embroiderySummary);
    if (json) {
      printJson({
        status: outcome.errors.length ? "partial" : "completed",
        output_dir: options.outputDir,
        files: outcome.saved,
        results: summaries,
        errors: outcome.errors,
        temporary_chat_deleted: outcome.chatDeleted,
      });
    } else {
      for (const summary of summaries) {
        header(`Embroidery › ${String(summary.title ?? "design")}`);
        const size = summary.width_mm != null ? `${summary.width_mm} x ${summary.height_mm} mm` : "unknown size";
        console.log(`  ${size} · ${summary.stitch_count ?? "?"} stitches · ${summary.thread_changes ?? 0} thread changes · ~${summary.estimated_minutes ?? "?"} min`);
        if (summary.hoop) console.log(`  Hoop ${summary.hoop}: ${summary.fits_hoop ?? "?"}`);
        for (const note of summary.notes as unknown[]) console.log(`  · ${typeof note === "string" ? note : JSON.stringify(note)}`);
      }
      for (const path of outcome.saved) console.log(`Saved ${path}`);
      if (!outcome.chatDeleted) console.log(`Temporary chat kept: ${outcome.chatId}`);
    }
    for (const error of outcome.errors) process.stderr.write(`Could not save ${error.embed_id}: ${error.message}\n`);
    if (outcome.errors.length) process.exitCode = 1;
  } catch (err) {
    console.error(`\x1b[31m✗ ${err instanceof Error ? err.message : String(err)}\x1b[0m`);
    process.exit(1);
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
}

/** Embroidery result children referenced by the chat, including those still processing. */
async function chatEmbroideryEmbeds(
  client: OpenMatesClient,
  chatId: string,
  messages: DecryptedMessage[],
  teamContext: TeamContextOptions,
): Promise<DecryptedEmbed[]> {
  const { embeds } = await collectChatEmbeds({
    getEmbed: (id, options) => client.getEmbed(id, { ...teamContext, ...options }),
    findChatEmbedByRef: (ref, chat) => client.findChatEmbedByRef(ref, chat, teamContext),
  }, chatId, messages);
  return embeds.filter((embed) => embed.type === "embroidery_design");
}

function printDesignIconExportHelp(): void {
  console.log(`Design icon export command:
  openmates apps design export-icon <prefix:name> --output <path> [--color <hex>] [--format svg|png]
  openmates apps design export-icon --prefix <prefix> --name <name> --output <path>
  openmates apps design export-icon --svg-path <path> --output <path>

Options:
  --output <path>       Required local output path.
  --format svg|png     Output format. Defaults from --output extension, otherwise svg.
  --color <hex>        Recolor currentColor-based monotone SVGs locally.
  --size <px>          PNG output width when --format png is used. Default: 256.
  --width <px>         PNG output width override.
  --height <px>        PNG output height override when width is omitted.
  --palette            Treat the icon as a palette icon and reject recolor by default.
  --allow-palette-recolor
                       Override the palette recolor guard.
  --api-key <key>      Use an API key instead of a stored CLI session.
  --json               Print export metadata as JSON.

Examples:
  openmates apps design export-icon lucide:home --output home.svg --color '#111827'
  openmates apps design export-icon --prefix lucide --name home --format png --size 64 --output home.png`);
}

function printWorkflowsHelp(): void {
  console.log(`Workflows commands:
  openmates workflows list [--json]
  openmates workflows export <workflow-id> [--output <path.workflow.yml>] [--json]
  openmates workflows import --file <path.workflow.yml> [--project <id>] [--folder <id>] [--json]
  openmates workflows capabilities [--json]
  openmates workflows validate --file workflow.yml [--json]
  openmates workflows create --file workflow.yml [--json]
  openmates workflows update <workflow-id> --file workflow.yml [--json]
  openmates workflows <workflow-id> add-to-project <project-id> [--folder <folder-id>] [--source <source-id>] [--remote-folder <relative-path>] [--source-chat <chat-id>] [--yes] [--openmates-only|--repo-copy|--remote-cache-copy|--remote-copy] [--json]
  openmates workflows <workflow-id> remove-from-project <project-id> [--json]
  openmates workflows history <workflow-id> [--limit <n>] [--json]
  openmates workflows restore <workflow-id> --entry <history-entry-id> [--state before|after] [--json]
  openmates workflows create --title <title> --graph '<json>' [--enabled] [--run-content-retention last_5|none] [--json]
  openmates workflows input <text> [--workflow-id <id>] [--project-id <id>] [--timezone <IANA-zone>] [--idempotency-key <UUID>] [--optimistic] [--json]
  openmates workflows input-show <session-id> [--json]
  openmates workflows input-events <session-id> [--after <event-id>] [--json]
  openmates workflows input-follow-up <session-id> <text> [--json]
  openmates workflows input-stop <session-id> [--json]
  openmates workflows input-undo <session-id> [--json]
  openmates workflows show <workflow-id> [--json]
  openmates workflows enable <workflow-id> [--json]
  openmates workflows disable <workflow-id> [--json]
  openmates workflows run <workflow-id> --idempotency-key <stable-key> [--mode manual|test] [--input '<json>'] [--source-chat <id>] [--message-destination-overrides '<json>'] [--return-outputs '<json>'] [--wait] [--json]
  openmates workflows run-once (--title <title> --graph '<json>' | --file definition.workflow.yml) --source-chat <id> --idempotency-key <stable-key> [--input '<json>'] [--message-destination-overrides '<json>'] [--return-outputs '<json>'] [--wait] [--json]
  openmates workflows save-as-reusable <workflow-id> --idempotency-key <stable-key> [--json]
  openmates workflows runs <workflow-id> [--json]
  openmates workflows run-show <workflow-id> <run-id> [--json]
  openmates workflows run-cancel <workflow-id> <run-id> [--json]
  openmates workflows step-test <workflow-id> <step-id> [--node '<json>'] [--input '<json>'] [--upstream '<json>'] [--json]
  openmates workflows step-preview <workflow-id> <step-id> [--node '<json>'] [--upstream '<json>'] [--json]
  openmates workflows run-delete <workflow-id> <run-id> --yes [--json]
  openmates workflows respond <workflow-id> <run-id> <step-id> --input '<json>' [--json]
  openmates workflows help-app <app.skill> [--json]
  openmates workflows delete <workflow-id> --yes [--json]

Workflows run on the OpenMates server, not in this terminal process. The CLI
uses your paired session and shows the same workflow/run records as web, SDKs,
and Apple clients.
Export writes a saved workflow's portable authoring graph to .workflow.yml.
Run-once keeps its definition with the source chat. Save-as-reusable creates a new disabled workflow.
--message-destination-overrides maps Send step IDs to owned chat IDs.
--return-outputs maps result names to {"ref":"$nodes.<step>.output.<field>","type":"string"}.
Run history and account bindings are excluded. Import creates a disabled workflow;
review and complete its bindings before enabling it.
Import creates a Personal Workflow. In an active Team context, pass --personal
or switch to Personal context first.
--wait waits up to three minutes for this run and its selected chat deliveries to
be acknowledged. No new results completes without creating a chat. On timeout,
inspect run-show or retry the same --idempotency-key; skills are not rerun.

Examples:
  openmates workflows list
  openmates workflows capabilities --json
  openmates workflows help-app weather.forecast
  openmates workflows input "alert me if it rains tomorrow"
  openmates workflows run wf_123 --mode test --json`);
}

function printEmbedsHelp(): void {
  console.log(`Embeds commands:
  openmates embeds show <embed-id> [--chat <chat-id>] [--team <team-id>] [--json]
  openmates embeds add-to-project <embed-id> <project-id> [--folder <folder-id>] [--json]
  openmates embeds remove-from-project <embed-id> <project-id> [--json]
  openmates embeds share <embed-id> [--expires <seconds>] [--password <pwd>] [--json]
  openmates embeds preview start <embed-id> --chat-id <chat-id> [--wait] [--timeout-seconds <n>] [--json]
  openmates embeds preview status <session-id> [--json]
  openmates embeds preview open <session-id> [--json]
  openmates embeds preview stop <session-id> [--json]
  openmates embeds versions list <embed-id> [--json]
  openmates embeds versions show <embed-id> --version <n> [--output <path>] [--json]
  openmates embeds versions restore <embed-id> --version <n> [--yes] [--json]

'show' displays the full decrypted content of an embed.
The 'preview' commands manage generated application live preview sessions.
The 'versions' commands list, inspect, and non-destructively restore history.
The embed ID can be the full UUID or just the first 8 characters.
Embed IDs are shown when viewing chat conversations (openmates chats show).

Examples:
  openmates embeds show a3f2b1c4
  openmates embeds preview start a3f2b1c4 --chat-id 11111111-1111-4111-8111-111111111111 --wait --json
  openmates embeds preview stop 22222222-2222-4222-8222-222222222222 --json
  openmates embeds versions list a3f2b1c4
  openmates embeds versions show a3f2b1c4 --version 1
  openmates embeds versions restore a3f2b1c4 --version 1 --yes`);
}

function printInspirationsHelp(): void {
  console.log(`Inspirations command:
  openmates inspirations [--lang <code>] [--json]

Fetches today's daily inspirations.
  - Logged in:  personalized inspirations (decrypted from your account).
  - Not logged in: public inspirations for the day (no login required).

Options:
  --lang <code>  ISO 639-1 language code for public inspirations (default: en).
                 Supported: en, de, zh, es, fr, pt, ru, ja, ko, it, tr, vi,
                            id, pl, nl, ar, hi, th, cs, sv
  --json         Output raw JSON instead of formatted output.

Examples:
  openmates inspirations
  openmates inspirations --lang de
  openmates inspirations --json`);
}

function printSettingsHelp(client?: OpenMatesClient, filter?: string[]): void {
  const commands = [...SETTINGS_EXECUTABLE_COMMANDS, ...SETTINGS_INFO_COMMANDS]
    .filter((command) => {
      if (!filter || filter.length === 0) return true;
      return filter.every((part, index) => command.path[index] === part);
    })
    .sort((a, b) => a.path.join(" ").localeCompare(b.path.join(" ")));

  const appUrl = client ? deriveAppUrl(client.apiUrl) : "https://app.openmates.org";
  const title = filter && filter.length > 0
    ? `Settings: ${filter.join(" ")}`
    : "Settings";

  header(title);
  console.log("Predefined commands only. Raw settings get/post/patch/delete is not supported.\n");

  if (commands.length === 0) {
    console.log("No matching settings commands.");
    return;
  }

  for (const command of commands) {
    const isInfoOnly = SETTINGS_INFO_COMMANDS.includes(command);
    const label = `openmates settings ${command.path.join(" ")}`;
    process.stdout.write(`  ${label.padEnd(58)} ${command.description}`);
    if (isInfoOnly) process.stdout.write(" \x1b[2m(info/web-only)\x1b[0m");
    process.stdout.write("\n");
    if (filter && filter.length > 0) {
      for (const example of command.examples) process.stdout.write(`      e.g. ${example}\n`);
      if (command.webPath) process.stdout.write(`      web: ${appUrl}/#settings/${command.webPath}\n`);
    }
  }

  console.log("\nUse --help after a group for examples, e.g. openmates settings billing --help");
}

function printNewChatSuggestionsHelp(): void {
  console.log(`New chat suggestions command:
  openmates newchatsuggestions [--limit <n>] [--json]

Shows personalized new chat suggestions generated for your account.
These are the same suggestions shown in the web app's home screen row.
Suggestions are generated by the AI after each conversation and are
encrypted per-user — only you can read them.

Requires login (run 'openmates login' first).

Options:
  --limit <n>    Maximum number of suggestions to show (default: 10)
  --json         Output raw JSON instead of formatted output

Examples:
  openmates newchatsuggestions
  openmates newchatsuggestions --limit 5
  openmates newchatsuggestions --json`);
}

function printMemoriesHelp(): void {
  console.log(`Memories commands:
  openmates settings memories list [--app-id <id>] [--item-type <type>] [--json]
  openmates settings memories update --id account-memory-<id> --data '{"title":"...","document":"..."}'
  openmates settings memories delete --id <entry-id>

Typed app memories were replaced by Memories (personal documents).
Create and organize Memories in the web app under Settings > Memories.`);
}

// ---------------------------------------------------------------------------
// Docs
// ---------------------------------------------------------------------------

function printWikiHelp(): void {
  console.log("Wikipedia commands:\n  openmates wiki search <query> [--language en] [--json]\n  openmates wiki show <canonical-title> [--language en] [--json]");
}

export async function handleWiki(
  client: OpenMatesClient, action: string | undefined, rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!action || action === "help") { printWikiHelp(); return; }
  if (!["search", "show"].includes(action) || !rest.length) throw new Error("Use openmates wiki search <query> or openmates wiki show <canonical-title>.");
  const language = typeof flags.language === "string" ? flags.language : "en";
  const topic = rest.join(" ");
  const apiKey = resolveApiKey(flags);
  const sdk = apiKey ? createCliOpenMates(client, apiKey).wikipedia : null;
  if (action === "search") {
    const payload = sdk ? await sdk.search(topic, { language }) : { results: await client.searchWikipediaTitles(topic, language) };
    if (flags.json === true) printJson(payload);
    else for (const result of (payload.results as Array<{ title: string; description?: string; disambiguation?: boolean }>) ?? []) {
      console.log(`${result.title}${result.disambiguation ? " (choose a specific article)" : ""}${result.description ? ` — ${result.description}` : ""}`);
    }
    return;
  }
  const summary = sdk ? await sdk.summary(topic, { language }) : await client.wikipediaSummary(topic, language);
  let suggestions = null;
  let suggestionsUnavailable = false;
  try {
    const canonicalTitle = String(summary.title || topic);
    suggestions = sdk ? await sdk.learning(canonicalTitle, { language }) : await client.wikipediaLearning(canonicalTitle, language);
  } catch {
    suggestionsUnavailable = true;
  }
  const payload = { ...summary, questions: suggestions?.questions ?? [],
    related_articles: suggestions?.related_articles ?? [], suggestions_unavailable: suggestionsUnavailable };
  if (flags.json === true) printJson(payload);
  else {
    console.log(`${summary.title}\n${summary.description || ""}\n\n${summary.extract || ""}\n\n${summary.source_url || ""}`);
    if (suggestions) {
      console.log("\nRelated articles:");
      suggestions.related_articles.forEach((article) => console.log(`- ${article.title}`));
      console.log("\nFollow-up questions:");
      suggestions.questions.forEach((question, index) => console.log(`${index + 1}. ${question}`));
    } else console.log("\nArticle suggestions are temporarily unavailable. Try again shortly.");
  }
}

async function handleDocs(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printDocsHelp();
    return;
  }

  if (subcommand === "list") {
    const tree = await client.listDocs();
    if (flags.json === true) {
      printJson(tree);
    } else {
      printDocsTree(tree);
    }
    return;
  }

  if (subcommand === "search") {
    const query = rest.join(" ").trim();
    if (!query) {
      console.error("Error: provide a search query.");
      console.error("Usage: openmates docs search <query>");
      process.exit(1);
    }
    const results = await client.searchDocs(query);
    if (flags.json === true) {
      printJson(results);
    } else if (results.length === 0) {
      console.log(`No results for "${query}".`);
    } else {
      console.log(`Found ${results.length} result(s) for "${query}":\n`);
      for (const r of results) {
        console.log(`  \x1b[1m${r.title}\x1b[0m`);
        console.log(`  \x1b[2m${r.slug}\x1b[0m`);
        console.log(`  ${r.snippet}\n`);
      }
    }
    return;
  }

  if (subcommand === "show") {
    const slug = rest[0];
    if (!slug) {
      console.error("Error: provide a doc slug.");
      console.error("Usage: openmates docs show <slug>");
      process.exit(1);
    }
    const content = await client.getDoc(slug);
    console.log(content);
    return;
  }

  if (subcommand === "download") {
    const { writeFile, mkdir } = await import("node:fs/promises");
    const { join, dirname } = await import("node:path");

    if (flags.all === true) {
      // Download all docs
      const outputDir =
        typeof flags.output === "string" ? flags.output : "./openmates-docs";
      const tree = await client.listDocs();
      const slugs = collectSlugs(tree);
      await mkdir(outputDir, { recursive: true });
      let count = 0;
      for (const slug of slugs) {
        const content = await client.getDoc(slug);
        const filePath = join(outputDir, `${slug}.md`);
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, content, "utf-8");
        count++;
        process.stderr.write(`\r  Downloaded ${count}/${slugs.length}`);
      }
      process.stderr.write("\n");
      console.log(`Downloaded ${count} docs to ${outputDir}/`);
      return;
    }

    const slug = rest[0];
    if (!slug) {
      console.error(
        "Error: provide a doc slug or --all to download everything.",
      );
      console.error("Usage: openmates docs download <slug> [--output <path>]");
      console.error("       openmates docs download --all [--output <dir>]");
      process.exit(1);
    }
    const content = await client.getDoc(slug);
    const filename = typeof flags.output === "string" ? flags.output : `${slug.split("/").pop()}.md`;
    await writeFile(filename, content, "utf-8");
    console.log(`Saved to ${filename}`);
    return;
  }

  console.error(`Unknown docs subcommand '${subcommand}'.`);
  printDocsHelp();
  process.exit(1);
}

/** Collect all file slugs from a docs tree recursively. */
function collectSlugs(tree: DocsTree): string[] {
  const slugs: string[] = [];
  for (const file of tree.files) {
    slugs.push(file.slug);
  }
  for (const folder of tree.folders) {
    slugs.push(...collectSlugs(folder));
  }
  return slugs;
}

/** Print the docs tree to terminal with indentation. */
function printDocsTree(tree: DocsTree, indent = 0): void {
  const prefix = "  ".repeat(indent);
  for (const folder of tree.folders) {
    console.log(`${prefix}\x1b[1m${folder.title}\x1b[0m/`);
    printDocsTree(folder, indent + 1);
  }
  for (const file of tree.files) {
    console.log(
      `${prefix}  ${file.title} \x1b[2m(${file.slug})\x1b[0m`,
    );
  }
}

function printDocsHelp(): void {
  console.log(`Docs commands:
  openmates docs list [--json]                   List all documentation
  openmates docs search <query> [--json]         Search docs by keyword
  openmates docs show <slug>                     Display a doc in the terminal
  openmates docs download <slug> [--output <p>]  Download a doc as .md file
  openmates docs download --all [--output <dir>] Download all docs

No login required — docs are public.

Examples:
  openmates docs list
  openmates docs search "encryption"
  openmates docs show user-guide/getting-started
  openmates docs download architecture/core/security
  openmates docs download --all --output ./docs`);
}

function isCliEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  if (!entrypoint) return false;

  try {
    const invokedPath = realpathSync(entrypoint);
    const modulePath = realpathSync(fileURLToPath(import.meta.url));
    return (
      invokedPath === modulePath ||
      (basename(invokedPath) === "cli.js" && dirname(invokedPath) === dirname(modulePath))
    );
  } catch {
    return false;
  }
}

if (isCliEntrypoint()) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (process.argv.includes("--json")) {
      const code = error instanceof CliContractError || error instanceof ProjectRequesterError
        ? error.code
        : typeof (error as { code?: unknown })?.code === "string"
          ? String((error as { code: string }).code).toLowerCase()
          : "command_failed";
      process.stderr.write(`${JSON.stringify({ error: { code, message } })}\n`);
    } else {
      console.error(`Error: ${message}`);
      if (outdatedNotice) console.error(outdatedNotice);
    }
    process.exit(1);
  });
}
