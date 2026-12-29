import { memo, useMemo, useState } from "react";
import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiFilmLine,
  RiFolder3Line,
  RiRefreshLine,
  RiTranslate2,
} from "@remixicon/react";
import { ThemeToggle } from "@/components/application/theme/theme-toggle";
import { SearchField } from "@/components/base/search-field/search-field";
import { HoverMarqueeText } from "@/components/tracereel/HoverMarqueeText";
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import {
  agentDotClass,
  agentLabel,
  agentShortLabel,
  formatCompactNumber,
  totalTokens,
  workspaceDisplayName,
} from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { AgentKind, TraceSessionSummary } from "@/types/trace";
import { cx } from "@/utils/cx";

export type AgentFilter = "all" | AgentKind;

interface SessionSidebarProps {
  sessions: TraceSessionSummary[];
  selectedKey: string | null;
  agentFilter: AgentFilter;
  searchQuery: string;
  isLoading: boolean;
  isLiveTauri: boolean;
  onSelectSession: (session: TraceSessionSummary) => void;
  onAgentFilterChange: (filter: AgentFilter) => void;
  onSearchChange: (q: string) => void;
  onRefresh: () => void;
}

interface WorkspaceGroup {
  key: string;
  label: string;
  fullPath: string;
  latestTs: number;
  sessions: TraceSessionSummary[];
}

export const SessionSidebar = memo(function SessionSidebar({
  sessions,
  selectedKey,
  agentFilter,
  searchQuery,
  isLoading,
  isLiveTauri,
  onSelectSession,
  onAgentFilterChange,
  onSearchChange,
  onRefresh,
}: SessionSidebarProps) {
  const { locale, toggleLocale, t } = useI18n();
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const filterItems = useMemo(
    () => [
      { id: "all" as const, label: t.filterAll },
      { id: "antigravity" as const, label: "Antigravity", dotClass: "bg-status-purple-text" },
      { id: "t3code" as const, label: "T3 Code", dotClass: "bg-status-blue-text" },
      { id: "codex" as const, label: "Codex", dotClass: "bg-status-lime-text" },
      { id: "opencode" as const, label: "OpenCode", dotClass: "bg-status-cyan-text" },
      { id: "claude_code" as const, label: "Claude Code", dotClass: "bg-status-orange-text" },
    ],
    [t.filterAll]
  );

  const counts = useMemo(() => {
    const map: Record<AgentFilter, number> = {
      all: sessions.length,
      antigravity: 0,
      t3code: 0,
      codex: 0,
      opencode: 0,
      claude_code: 0,
    };
    for (const s of sessions) {
      if (s.agent in map) map[s.agent] += 1;
    }
    return map;
  }, [sessions]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (agentFilter !== "all" && s.agent !== agentFilter) return false;
      if (!q) return true;
      return (
        (s.title ?? "").toLowerCase().includes(q) ||
        (s.workspace_root ?? "").toLowerCase().includes(q) ||
        (s.model ?? "").toLowerCase().includes(q) ||
        agentLabel(s.agent).toLowerCase().includes(q) ||
        s.session_id.toLowerCase().includes(q)
      );
    });
  }, [agentFilter, searchQuery, sessions]);

  const groups = useMemo<WorkspaceGroup[]>(() => {
    const map = new Map<string, WorkspaceGroup>();
    for (const s of filtered) {
      const ws = workspaceDisplayName(s.workspace_root);
      const label = ws.key === "__unscoped__" ? t.unscopedWorkspace : ws.label;
      const ts = s.updated_at_ms ?? s.started_at_ms ?? 0;
      const existing = map.get(ws.key);
      if (existing) {
        existing.sessions.push(s);
        if (ts > existing.latestTs) existing.latestTs = ts;
      } else {
        map.set(ws.key, {
          key: ws.key,
          label,
          fullPath: ws.fullPath,
          latestTs: ts,
          sessions: [s],
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.latestTs - a.latestTs);
  }, [filtered, t.unscopedWorkspace]);

  const formatRel = (tsMs: number | null | undefined): string => {
    if (!tsMs) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
    if (diffSec < 60) return t.relSec(diffSec);
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return t.relMin(diffMin);
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return t.relHr(diffHr);
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return t.relDay(diffDay);
    return t.relMo(Math.floor(diffDay / 30));
  };

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-separator-border bg-background-secondary-default select-none">
      {/* Strictly Uniform 44px Header — all 3 right actions are exact 28px (h-7) monochrome controls */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-text-primary text-background-full">
            <RiFilmLine className="size-3.5" aria-hidden />
          </div>
          <span className="truncate text-body-2-semibold tracking-tight text-text-primary">
            TraceReel
          </span>
          <span
            title={isLiveTauri ? "Live local engine" : "Preview mode"}
            className={cx(
              "size-1.5 shrink-0 rounded-full",
              isLiveTauri ? "bg-status-lime-text" : "bg-status-yellow-text"
            )}
          />
        </div>

        <div className="flex items-center gap-1">
          <ToolbarButton
            icon={RiTranslate2}
            title={t.switchLanguage}
            aria-label={t.switchLanguage}
            onClick={toggleLocale}
            className="px-2"
          >
            {locale === "zh" ? "中" : "EN"}
          </ToolbarButton>
          <ToolbarButton
            iconOnly
            icon={RiRefreshLine}
            title={t.refreshSessions}
            aria-label={t.refreshSessions}
            onClick={onRefresh}
            disabled={isLoading}
          />
          <ThemeToggle
            collapsed
            className="!size-7 !rounded-md text-text-secondary hover:!bg-background-tertiary-default/70 hover:text-text-primary [&_svg]:!size-3.5"
          />
        </div>
      </div>

      {/* Compact Search + Uniform 2x3 Source Filter */}
      <div className="flex flex-col gap-2 border-b border-separator-border p-2.5">
        <SearchField
          aria-label={t.searchPlaceholder}
          placeholder={t.searchPlaceholder}
          size="small"
          shape="rounded"
          value={searchQuery}
          onChange={onSearchChange}
          isLoading={isLoading}
        />

        <div className="grid grid-cols-2 gap-1">
          {filterItems.map((item) => {
            const active = agentFilter === item.id;
            const count = counts[item.id];
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onAgentFilterChange(item.id)}
                className={cx(
                  "flex h-7 cursor-pointer items-center justify-between gap-1.5 rounded-md px-2 text-left transition-colors duration-150",
                  "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  active
                    ? "bg-background-primary-default text-text-primary ring-1 ring-inset ring-separator-border"
                    : "text-text-secondary hover:bg-background-tertiary-default/60 hover:text-text-primary"
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {item.dotClass && (
                    <span
                      className={cx("size-1.5 shrink-0 rounded-full", item.dotClass)}
                      aria-hidden
                    />
                  )}
                  <span className="truncate text-caption-1-medium">{item.label}</span>
                </span>
                <span
                  className={cx(
                    "shrink-0 font-code text-caption-2-regular tabular-nums",
                    active ? "text-text-secondary" : "text-text-tertiary"
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Workspace-Grouped Collapsible Thread Tree */}
      <div className="flex-1 overflow-y-auto px-2 py-2">
        {groups.length === 0 ? (
          <div className="px-3 py-10 text-center">
            <p className="text-body-2-medium text-text-secondary">{t.noSessionsFound}</p>
            <p className="mt-1 text-caption-2-regular text-text-tertiary">
              {t.noSessionsHint}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {groups.map((group) => {
              const isCollapsed = Boolean(collapsedGroups[group.key]);
              return (
                <div key={group.key} className="flex flex-col">
                  <button
                    type="button"
                    title={group.fullPath}
                    onClick={() => toggleGroup(group.key)}
                    className="group flex h-7 w-full cursor-pointer items-center justify-between gap-1.5 rounded-md px-1.5 text-left transition-colors duration-150 hover:bg-background-tertiary-default/50"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {isCollapsed ? (
                        <RiArrowRightSLine
                          className="size-3.5 shrink-0 text-foreground-icon-tertiary"
                          aria-hidden
                        />
                      ) : (
                        <RiArrowDownSLine
                          className="size-3.5 shrink-0 text-foreground-icon-tertiary"
                          aria-hidden
                        />
                      )}
                      <RiFolder3Line
                        className="size-3.5 shrink-0 text-foreground-icon-tertiary"
                        aria-hidden
                      />
                      <span className="truncate text-caption-1-semibold text-text-secondary group-hover:text-text-primary">
                        {group.label}
                      </span>
                    </span>
                    <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
                      {group.sessions.length}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="ml-3 mt-0.5 flex flex-col gap-0.5 border-l border-separator-border pl-2">
                      {group.sessions.map((session) => {
                        const key = `${session.agent}:${session.session_id}`;
                        const selected = key === selectedKey;
                        const tok = totalTokens(session.token_usage);
                        const relTime = formatRel(session.updated_at_ms ?? session.started_at_ms);

                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => onSelectSession(session)}
                            onPointerEnter={() => setHoveredKey(key)}
                            onPointerLeave={() =>
                              setHoveredKey((prev) => (prev === key ? null : prev))
                            }
                            className={cx(
                              "group relative flex w-full cursor-pointer flex-col rounded-md px-2 py-1.5 text-left transition-colors duration-150",
                              "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                              selected
                                ? "bg-background-primary-default text-text-primary ring-1 ring-inset ring-separator-border"
                                : "text-text-secondary hover:bg-background-tertiary-default/45 hover:text-text-primary"
                            )}
                          >
                            <div className="flex w-full items-center gap-2">
                              <span
                                title={agentLabel(session.agent)}
                                className={cx(
                                  "size-1.5 shrink-0 rounded-full",
                                  agentDotClass(session.agent)
                                )}
                              />
                              <HoverMarqueeText
                                text={session.title || t.untitledThread}
                                hovered={hoveredKey === key}
                                className={cx(
                                  "flex-1 text-caption-1-regular",
                                  selected
                                    ? "font-medium text-text-primary"
                                    : "text-text-primary/85"
                                )}
                              />
                              <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
                                {relTime}
                              </span>
                            </div>

                            {selected && (
                              <div className="mt-1 flex items-center justify-between gap-2 pl-3.5 text-caption-2-regular text-text-tertiary">
                                <span className="truncate">
                                  {agentShortLabel(session.agent)}
                                  {session.model ? ` · ${session.model}` : ""}
                                </span>
                                <span className="shrink-0 font-code tabular-nums">
                                  {tok > 0
                                    ? `${formatCompactNumber(tok)} tok`
                                    : session.event_count_hint != null
                                      ? `${session.event_count_hint} ev`
                                      : ""}
                                </span>
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Quiet Status Footer */}
      <div className="flex h-8 shrink-0 items-center justify-between border-t border-separator-border px-3 text-caption-2-regular text-text-tertiary">
        <span className="tabular-nums">{t.threadsCount(filtered.length, sessions.length)}</span>
        <span>{t.agentsConnected(5)}</span>
      </div>
    </aside>
  );
});
