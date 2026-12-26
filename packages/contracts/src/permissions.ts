import { z } from 'zod';
import type { Grant } from './index.ts';

export const permissionModeSchema = z.enum(['read_only', 'ask', 'auto', 'full_access']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;
export const nativePermissionAuthoritySchema = z
  .object({
    provider: z.literal('claude'),
    mode: z.enum(['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']),
  })
  .strict();
export const approvalTools = [
  'changes_apply',
  'changes_restore',
  'commands_start',
  'commands_exec',
  'browser_action',
  'browser_batch',
  'browser_eval',
  'browser_emulate',
  'browser_navigate',
  'browser_open',
  'mcp_call',
  'skills_install',
  'skills_install_cancel',
] as const;

export function permissionAuthorization(mode: PermissionMode, commandProfiles: readonly string[]) {
  return {
    permission_mode: mode,
    modes:
      mode === 'read_only'
        ? (['read'] as ('read' | 'edit' | 'execute')[])
        : (['read', 'edit', 'execute'] as ('read' | 'edit' | 'execute')[]),
    command_profiles: mode === 'read_only' ? [] : [...commandProfiles],
    approval_tools: [],
  };
}

export function permissionCanUseNodeCommand(grant: Pick<Grant, 'permission_mode' | 'modes'>) {
  return (
    grant.modes.includes('execute') &&
    ['ask', 'auto', 'full_access'].includes(grant.permission_mode ?? '')
  );
}

export interface TurnWorkspaceContext {
  project_name: string;
  workspace_root?: string;
  extra_roots?: string[];
  execution_node_platform: string;
  agent_host_is_remote: boolean;
  agent_cwd_is_workspace: boolean;
  checkout_id?: string;
  project_sandbox_mode?: 'unrestricted' | 'host_contained' | 'workspace_sandbox' | 'strict_offline' | null;
}

/** Fresh per-turn policy: no static native process can retain an obsolete grant mode. */
export function turnPermissionContext(
  grant: Pick<Grant, 'permission_mode' | 'modes' | 'approval_tools'>,
  workspace?: TurnWorkspaceContext,
): string {
  if (!grant.permission_mode) return ''; // Legacy grants discover their exact capabilities via workspace_info.
  const canExecute = permissionCanUseNodeCommand(grant);
  const unrestricted = workspace?.project_sandbox_mode === 'unrestricted';
  const workspaceGuidance = workspace
    ? workspace.agent_cwd_is_workspace
      ? '\nVerify actual workspace contents with files_list or files_search rather than inferring from screenshots.'
      : '\nProject files live on the execution node at workspace_root, NOT in this Agent process working directory (an isolated runtime directory). Use Crossnode MCP tools (files_list, files_search, files_read, changes_apply, commands_exec) for project work; do not use native Bash/Read/Write/Edit/write_file/edit_file/Glob/LS on the Agent host for project files, and verify workspace contents with files_list/files_search when inspecting or editing existing files rather than inferring them from user screenshots.'
    : '';
  return (
    '\n\n[Crossnode current-turn authorization]\n' +
    JSON.stringify({
      permission_mode: grant.permission_mode ?? null,
      command_execution_available: canExecute,
      command_requires_approval: false,
      ...(workspace
        ? {
            project_name: workspace.project_name,
            ...(workspace.workspace_root ? { workspace_root: workspace.workspace_root } : {}),
            ...(workspace.extra_roots?.length ? { extra_roots: workspace.extra_roots } : {}),
            execution_node_platform: workspace.execution_node_platform,
            agent_host_is_remote: workspace.agent_host_is_remote,
            agent_cwd_is_workspace: workspace.agent_cwd_is_workspace,
            ...(workspace.checkout_id && workspace.checkout_id !== 'primary'
              ? { checkout_id: workspace.checkout_id }
              : {}),
            ...(unrestricted
              ? {
                  project_sandbox_mode: 'unrestricted',
                  unrestricted_host_access: true,
                }
              : {}),
          }
        : {}),
    }) +
    workspaceGuidance +
    (workspace?.extra_roots?.length
      ? '\nRelative file paths use workspace_root. Use absolute paths for extra_roots in Crossnode file tools, git_status and git_diff.' +
        (canExecute ? ' Use an absolute path for commands_exec cwd.' : '')
      : '') +
    '\nFor background commands, poll commands_status(wait_ms:30000) and read commands_output from saved cursors when results are needed. Reuse the original operation_id to read prior command output on this branch.' +
    (canExecute
      ? (unrestricted
          ? '\nProject unrestricted host access (unrestricted) is enabled: Crossnode tools may read, write, and execute files anywhere on the execution host (including sensitive paths and outside workspace_root) without external-write approval; only Crossnode state_dir remains protected.'
          : '') +
        '\nExecute task commands directly via commands_exec without asking for chat approval; missing command profiles do not restrict commands_exec.'
      : unrestricted
        ? '\nRead-only turn (file edits and command execution are disabled); project unrestricted host access allows reading files anywhere on the execution host outside Crossnode state_dir. Call workspace_info for current capabilities.'
        : '\nRead-only turn; call workspace_info for current capabilities.') +
    '\n'
  );
}
