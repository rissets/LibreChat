import React, { useEffect, useMemo } from 'react';
import { ChevronDown, LockKeyhole } from 'lucide-react';
import {
  Constants,
  SkillsScope,
  resolveAgentSkillsScope,
  splitMCPToolKey,
} from 'librechat-data-provider';
import type { Agent } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';
import { useSkillsInfiniteQuery } from '~/data-provider';
import { useAgentPanelContext } from '~/Providers/AgentPanelContext';
import { isRestrictedInstructionsPrompt } from './instructionsPromptUtils';

const advancedLabels = {
  end_after_tools: 'com_agents_readonly_end_tools',
  hide_sequential_outputs: 'com_agents_readonly_hide_outputs',
  stateful_code_sessions: 'com_ui_stateful_sessions',
  stateful_code_environment: 'com_ui_stateful_code_environment',
  repositoryInstructions: 'com_ui_repository_instructions',
  artifacts: 'com_ui_artifacts',
  recursion_limit: 'com_agents_readonly_step_limit',
  memory_scope: 'com_agents_readonly_memory',
  skill_authoring_enabled: 'com_agents_readonly_skill_authoring',
} satisfies Partial<Record<keyof Agent, TranslationKeys>>;
const toolLabels: Record<string, TranslationKeys> = {
  execute_code: 'com_ui_run_code',
  file_search: 'com_assistants_file_search',
  web_search: 'com_ui_web_search',
  memory: 'com_ui_memory',
};
const readable = (value: string) =>
  value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

function ConfigSection({
  title,
  children,
  count,
  open = false,
  preview,
}: {
  title: string;
  children: React.ReactNode;
  count?: number;
  open?: boolean;
  preview?: string;
}) {
  return (
    <details open={open} className="group/config border-border-light border-b py-3">
      <summary className="text-text-primary focus-visible:ring-ring-primary flex min-h-10 cursor-pointer list-none items-start gap-2 rounded-md py-2 font-medium outline-none focus-visible:ring-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span>{title}</span>
          {preview && (
            <span className="text-text-secondary mt-1 line-clamp-2 text-sm leading-relaxed font-normal group-open/config:hidden">
              {preview}
            </span>
          )}
        </span>
        {count != null && <span className="text-text-secondary text-xs tabular-nums">{count}</span>}
        <ChevronDown
          aria-hidden="true"
          className="text-text-secondary mt-0.5 size-4 shrink-0 transition-transform group-open/config:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="text-text-secondary pt-2 text-sm leading-relaxed">{children}</div>
    </details>
  );
}

function SettingRows({ values }: { values: string[][] }) {
  return (
    <dl className="space-y-3">
      {values.map(([label, value]) => (
        <div key={label} className="grid grid-cols-2 gap-3">
          <dt className="min-w-0 break-words">{label}</dt>
          <dd className="text-text-primary min-w-0 text-right [overflow-wrap:anywhere] break-words select-text">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function NameList({ values }: { values: string[] }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {values.map((name, index) => (
        <li
          key={index}
          className="bg-surface-secondary text-text-primary max-w-full rounded-md px-2.5 py-1 [overflow-wrap:anywhere] break-words select-text"
        >
          {name}
        </li>
      ))}
    </ul>
  );
}

export default function ReadOnlyAgentConfig({ agent }: { agent: Agent }) {
  const localize = useLocalize();
  const { regularTools = [], mcpServersMap } = useAgentPanelContext();
  const mode = resolveAgentSkillsScope(agent.skills, agent.skills_enabled, agent.skills_scope);
  const selectedIds = agent.skills ?? [];
  const skills = useSkillsInfiniteQuery(
    { limit: 100 },
    { enabled: mode === SkillsScope.selected && selectedIds.length > 0 },
  );
  const names = useMemo(
    () =>
      new Map(
        skills.data?.pages.flatMap((page) =>
          page.skills.map((skill) => [skill._id, skill.name] as const),
        ),
      ),
    [skills.data],
  );
  const unresolved = selectedIds.filter((id) => !names.has(id)).length;
  useEffect(() => {
    if (
      mode === SkillsScope.selected &&
      unresolved &&
      skills.hasNextPage &&
      !skills.isFetchingNextPage &&
      !skills.isError
    ) {
      skills.fetchNextPage();
    }
  }, [
    mode,
    unresolved,
    skills.hasNextPage,
    skills.isFetchingNextPage,
    skills.isError,
    skills.fetchNextPage,
  ]);
  const instructions = agent.instructionsPrompt
    ? localize(
        isRestrictedInstructionsPrompt(agent.instructionsPrompt)
          ? 'com_agents_readonly_prompt_restricted'
          : 'com_agents_readonly_prompt_linked',
      )
    : agent.instructions;
  const parameters = Object.entries(agent.model_parameters ?? {}).filter(([, value]) =>
    ['string', 'number', 'boolean'].includes(typeof value),
  );
  const advanced = (Object.keys(advancedLabels) as (keyof typeof advancedLabels)[]).flatMap(
    (key) => {
      const value = agent[key];
      if (value == null || !['string', 'number', 'boolean'].includes(typeof value)) return [];
      let display =
        typeof value === 'boolean'
          ? localize(value ? 'com_ui_yes' : 'com_ui_no')
          : readable(String(value));
      if (key === 'memory_scope')
        display = localize(
          value === 'agent'
            ? 'com_agents_readonly_memory_agent'
            : 'com_agents_readonly_memory_shared',
        );
      if (key === 'artifacts' && value === 'default')
        display = localize('com_ui_artifacts_mode_default');
      return [[localize(advancedLabels[key]), display]];
    },
  );

  return (
    <section
      key={agent.id}
      aria-label={localize('com_agents_readonly_config')}
      className="py-4 text-sm"
    >
      <h2 className="text-text-primary text-lg leading-snug font-semibold break-words">
        {agent.name}
      </h2>
      <div className="text-text-secondary mb-3 flex items-center gap-2 text-xs">
        <LockKeyhole className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{localize('com_agents_readonly_config')}</span>
      </div>
      {agent.description && (
        <p className="text-text-secondary mt-2 leading-relaxed break-words whitespace-pre-wrap select-text">
          {agent.description}
        </p>
      )}
      <div className="border-border-light text-text-secondary border-b py-4">
        <SettingRows
          values={[
            [localize('com_ui_model'), agent.model ?? ''],
            [localize('com_ui_provider'), agent.provider],
            ...(agent.category ? [[localize('com_ui_category'), readable(agent.category)]] : []),
            ...(agent.owner_contact?.name
              ? [[localize('com_agents_readonly_owner'), agent.owner_contact.name]]
              : []),
          ]}
        />
      </div>
      {instructions && (
        <ConfigSection title={localize('com_ui_instructions')} preview={instructions}>
          <p className="[overflow-wrap:anywhere] break-words whitespace-pre-wrap select-text">
            {instructions}
          </p>
        </ConfigSection>
      )}
      {agent.additional_instructions && (
        <ConfigSection
          title={localize('com_agents_readonly_additional_instructions')}
          preview={agent.additional_instructions}
        >
          <p className="[overflow-wrap:anywhere] break-words whitespace-pre-wrap select-text">
            {agent.additional_instructions}
          </p>
        </ConfigSection>
      )}
      {!!agent.tools?.length && (
        <ConfigSection title={localize('com_ui_tools')} count={agent.tools.length} open>
          <NameList
            values={agent.tools.map((tool) => {
              if (toolLabels[tool]) return localize(toolLabels[tool]);
              const [toolName, serverName] = splitMCPToolKey(tool, [
                ...(mcpServersMap?.keys() ?? []),
              ]);
              if (serverName) {
                const server = mcpServersMap?.get(serverName);
                const title = server?.metadata.name ?? readable(serverName);
                if (toolName === Constants.mcp_all || toolName === Constants.mcp_server)
                  return title;
                return `${server?.tools.find((item) => item.tool_id === tool)?.metadata.name ?? readable(toolName)} (${title})`;
              }
              return regularTools.find((item) => item.pluginKey === tool)?.name ?? readable(tool);
            })}
          />
        </ConfigSection>
      )}
      {mode !== SkillsScope.none && (
        <ConfigSection
          title={localize('com_ui_skills')}
          count={mode === SkillsScope.selected ? selectedIds.length : undefined}
          open
        >
          {mode === SkillsScope.all ? (
            <p>{localize('com_agents_readonly_all_skills')}</p>
          ) : (
            <>
              <NameList
                values={selectedIds.flatMap((id) => (names.has(id) ? [names.get(id)!] : []))}
              />
              {unresolved > 0 && (
                <p className="mt-2" role="status">
                  {localize(
                    skills.isError || (!skills.isLoading && !skills.hasNextPage)
                      ? 'com_agents_readonly_skills_unavailable'
                      : 'com_ui_loading',
                  )}
                </p>
              )}
              {skills.isError && (
                <button
                  type="button"
                  onClick={() => skills.refetch()}
                  className="text-text-primary focus-visible:ring-ring-primary mt-2 min-h-10 rounded-md px-2 underline underline-offset-4 focus-visible:ring-2"
                >
                  {localize('com_ui_retry')}
                </button>
              )}
            </>
          )}
        </ConfigSection>
      )}
      {!!agent.conversation_starters?.length && (
        <ConfigSection title={localize('com_agents_readonly_starters')}>
          <ul className="list-inside list-disc space-y-2">
            {agent.conversation_starters.map((text) => (
              <li key={text} className="break-words select-text">
                {text}
              </li>
            ))}
          </ul>
        </ConfigSection>
      )}
      {parameters.length > 0 && (
        <ConfigSection title={localize('com_ui_model_parameters')}>
          <SettingRows
            values={parameters.map(([key, value]) => [
              readable(key),
              typeof value === 'boolean'
                ? localize(value ? 'com_ui_yes' : 'com_ui_no')
                : String(value),
            ])}
          />
        </ConfigSection>
      )}
      {advanced.length > 0 && (
        <ConfigSection title={localize('com_ui_advanced_settings')}>
          <SettingRows values={advanced} />
        </ConfigSection>
      )}
      {(agent.support_contact?.name || agent.support_contact?.email) && (
        <ConfigSection title={localize('com_ui_support_contact')}>
          <p className="break-words whitespace-pre-wrap select-text">
            {[agent.support_contact.name, agent.support_contact.email].filter(Boolean).join('\n')}
          </p>
        </ConfigSection>
      )}
    </section>
  );
}
