import { memo, useMemo, useState } from "react";
import {
  RiFileCodeLine,
  RiGitCommitLine,
  RiHistoryLine,
  RiRecordCircleLine,
  RiStopCircleLine,
} from "@remixicon/react";
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import { formatCompactNumber, shortPath } from "@/lib/format";
import { localizedFileChangeKind, useI18n } from "@/lib/i18n";
import type { RevisionWithDiff, TraceEvent, WatcherStatus } from "@/types/trace";
import { cx } from "@/utils/cx";

export interface RealUndoTarget {
  workspaceRoot: string;
  revId: string;
  relativePath: string;
}

interface DiffWorkbenchProps {
  events: TraceEvent[];
  activeIndex: number;
  touchedFiles: string[];
  activeTab: "session" | "live";
  onTabChange: (tab: "session" | "live") => void;
  watchPath: string;
  onWatchPathChange: (path: string) => void;
  watchStatus: WatcherStatus | null;
  watchError: string | null;
  watchBusy: boolean;
  liveRevisions: RevisionWithDiff[];
  onStartWatch: () => void;
  onStopWatch: () => void;
  onSelectIndex: (index: number) => void;
  onOpenSelectiveUndo: (fileHint?: string) => void;
  onOpenRealUndo: (target: RealUndoTarget) => void;
}

interface FileDeltaRef {
  eventIndex: number;
  seq: number;
  path: string;
  changeKind: string;
  unifiedDiff: string | null;
}

export const DiffWorkbench = memo(function DiffWorkbench({
  events,
  activeIndex,
  touchedFiles,
  activeTab,
  onTabChange,
  watchPath,
  onWatchPathChange,
  watchStatus,
  watchError,
  watchBusy,
  liveRevisions,
  onStartWatch,
  onStopWatch,
  onSelectIndex,
  onOpenSelectiveUndo,
  onOpenRealUndo,
}: DiffWorkbenchProps) {
  const { locale, t } = useI18n();
  const [selectedRevId, setSelectedRevId] = useState<string | null>(null);

  const fileDeltas = useMemo<FileDeltaRef[]>(() => {
    const out: FileDeltaRef[] = [];
    events.forEach((ev, idx) => {
      if (ev.kind.type === "file_delta") {
        out.push({
          eventIndex: idx,
          seq: ev.seq,
          path: ev.kind.path,
          changeKind: ev.kind.change_kind,
          unifiedDiff: ev.kind.unified_diff,
        });
      }
    });
    return out;
  }, [events]);

  const activeDelta = useMemo<FileDeltaRef | null>(() => {
    if (fileDeltas.length === 0) return null;
    const exact = fileDeltas.find((d) => d.eventIndex === activeIndex);
    if (exact) return exact;
    let nearestBefore: FileDeltaRef | null = null;
    for (const d of fileDeltas) {
      if (d.eventIndex <= activeIndex) nearestBefore = d;
      else break;
    }
    return nearestBefore ?? fileDeltas[0];
  }, [activeIndex, fileDeltas]);

  const activeLiveRev = useMemo<RevisionWithDiff | null>(() => {
    if (liveRevisions.length === 0) return null;
    return (
      liveRevisions.find((r) => r.revision.rev_id === selectedRevId) ?? liveRevisions[0]
    );
  }, [liveRevisions, selectedRevId]);

  const displayedDiffText =
    activeTab === "live"
      ? activeLiveRev?.unified_diff ?? null
      : activeDelta?.unifiedDiff ?? null;

  const diffLines = useMemo(() => {
    if (!displayedDiffText) return [];
    return displayedDiffText.split(/\r?\n/).slice(0, 400);
  }, [displayedDiffText]);

  const totalLineCount = useMemo(() => {
    if (!displayedDiffText) return 0;
    return displayedDiffText.split(/\r?\n/).length;
  }, [displayedDiffText]);

  const isWatching = Boolean(watchStatus?.active);

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-primary-default">
      {/* Unified Header with Clean 2-Tab Switcher (Session Diff | Live Snapshots) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3">
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onTabChange("session")}
            className={cx(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-caption-1-medium transition-colors duration-150",
              activeTab === "session"
                ? "bg-background-tertiary-default text-text-primary"
                : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary"
            )}
          >
            <RiFileCodeLine className="size-3.5" aria-hidden />
            <span>{t.tabSessionDiff}</span>
          </button>

          <button
            type="button"
            onClick={() => onTabChange("live")}
            className={cx(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-caption-1-medium transition-colors duration-150",
              activeTab === "live"
                ? "bg-background-tertiary-default text-text-primary"
                : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary"
            )}
          >
            <span
              className={cx(
                "size-1.5 rounded-full",
                isWatching ? "bg-status-rose-text animate-pulse" : "bg-text-tertiary"
              )}
            />
            <span>{t.tabLiveCaptures(liveRevisions.length)}</span>
          </button>
        </div>

        {activeTab === "session" ? (
          <ToolbarButton
            tone="outline"
            icon={RiHistoryLine}
            onClick={() => onOpenSelectiveUndo(activeDelta?.path)}
          >
            {t.selectiveUndoDryRun}
          </ToolbarButton>
        ) : (
          activeLiveRev && (
            <ToolbarButton
              tone="solid"
              icon={RiHistoryLine}
              onClick={() =>
                onOpenRealUndo({
                  workspaceRoot: activeLiveRev.revision.workspace_root,
                  revId: activeLiveRev.revision.rev_id,
                  relativePath: activeLiveRev.revision.relative_path,
                })
              }
            >
              {t.realUndoThisRevision}
            </ToolbarButton>
          )
        )}
      </div>

      {/* TAB 1: Session Diff File Strip */}
      {activeTab === "session" && touchedFiles.length > 0 && (
        <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-separator-border bg-background-secondary-default/40 px-3">
          <span className="mr-1 shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
            {t.filesStripLabel} ({touchedFiles.length})
          </span>
          {touchedFiles.slice(0, 18).map((filePath) => {
            const firstMatch = fileDeltas.find(
              (d) => d.path.replace(/\\/g, "/") === filePath
            );
            const isCurrent =
              activeDelta && activeDelta.path.replace(/\\/g, "/") === filePath;
            return (
              <button
                key={filePath}
                type="button"
                onClick={() => {
                  if (firstMatch) onSelectIndex(firstMatch.eventIndex);
                }}
                className={cx(
                  "h-6 shrink-0 cursor-pointer rounded-md px-2 font-code text-caption-2-medium transition-colors duration-150",
                  isCurrent
                    ? "bg-background-primary-default text-text-primary ring-1 ring-inset ring-separator-border"
                    : "text-text-secondary hover:bg-background-tertiary-default/60 hover:text-text-primary"
                )}
              >
                {filePath.split("/").pop() || filePath}
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 2: Live CAS FS Watcher Controls + Captured Revisions Strip */}
      {activeTab === "live" && (
        <div className="flex shrink-0 flex-col border-b border-separator-border bg-background-secondary-default/40">
          <div className="flex flex-wrap items-center gap-2 px-3 py-2">
            <input
              type="text"
              value={watchPath}
              onChange={(e) => onWatchPathChange(e.target.value)}
              disabled={isWatching || watchBusy}
              placeholder={t.watchPathPlaceholder}
              className="h-7 min-w-0 flex-1 rounded-md border border-separator-border bg-background-primary-default px-2.5 font-code text-caption-1-regular text-text-primary outline-none focus:ring-2 focus:ring-border-focus-ring disabled:opacity-60"
            />
            {isWatching ? (
              <ToolbarButton
                tone="outline"
                icon={RiStopCircleLine}
                disabled={watchBusy}
                onClick={onStopWatch}
                className="text-status-rose-text"
              >
                {t.watchStopBtn}
              </ToolbarButton>
            ) : (
              <ToolbarButton
                tone="solid"
                icon={RiRecordCircleLine}
                disabled={watchBusy || !watchPath.trim()}
                onClick={onStartWatch}
              >
                {t.watchStartBtn}
              </ToolbarButton>
            )}
          </div>

          {watchStatus && (
            <div className="flex items-center justify-between border-t border-separator-border/60 px-3 py-1.5 font-code text-caption-2-regular text-text-tertiary">
              <span>
                {t.watchBaselineSummary(
                  watchStatus.baseline_files,
                  watchStatus.storage.total_revisions
                )}
              </span>
              {watchStatus.storage.total_raw_bytes > 0 && (
                <span className="text-status-lime-text">
                  CAS {formatCompactNumber(watchStatus.storage.total_stored_bytes)}B /{" "}
                  {formatCompactNumber(watchStatus.storage.total_raw_bytes)}B
                </span>
              )}
            </div>
          )}

          {watchError && (
            <div className="border-t border-status-rose-text/20 bg-status-rose-background/40 px-3 py-1.5 text-caption-2-medium text-status-rose-text">
              {watchError}
            </div>
          )}

          {/* Captured Revisions Quick Selector */}
          {liveRevisions.length > 0 && (
            <div className="flex max-h-28 flex-col gap-px overflow-y-auto border-t border-separator-border p-1.5">
              {liveRevisions.map((item) => {
                const rev = item.revision;
                const isSelected = activeLiveRev?.revision.rev_id === rev.rev_id;
                return (
                  <button
                    key={rev.rev_id}
                    type="button"
                    onClick={() => setSelectedRevId(rev.rev_id)}
                    className={cx(
                      "flex h-6.5 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-left transition-colors duration-100",
                      isSelected
                        ? "bg-background-tertiary-default text-text-primary"
                        : "text-text-secondary hover:bg-background-secondary-hover"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cx(
                          "size-1.5 shrink-0 rounded-full",
                          rev.change_kind === "deleted"
                            ? "bg-status-rose-text"
                            : "bg-status-lime-text"
                        )}
                      />
                      <span className="shrink-0 font-code text-caption-2-medium">
                        {localizedFileChangeKind(rev.change_kind, locale)}
                      </span>
                      <span className="truncate font-code text-caption-2-regular text-text-primary">
                        {shortPath(rev.relative_path)}
                      </span>
                    </span>
                    <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
                      {new Date(rev.timestamp_ms).toLocaleTimeString()}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Code Diff Viewport (shared cleanly by Session Diff & Live Snapshots) */}
      <div className="flex-1 overflow-auto bg-background-full py-2 font-code text-caption-1-regular">
        {diffLines.length > 0 ? (
          <div className="flex flex-col">
            {diffLines.map((line, i) => {
              const isAdd = line.startsWith("+") && !line.startsWith("+++");
              const isDel = line.startsWith("-") && !line.startsWith("---");
              const isHunk = line.startsWith("@@");
              return (
                <div
                  key={i}
                  className={cx(
                    "flex gap-3 whitespace-pre px-3 py-px leading-5",
                    isAdd && "bg-status-lime-background/40 text-status-lime-text",
                    isDel && "bg-status-rose-background/40 text-status-rose-text",
                    isHunk && "my-1 bg-background-secondary-default text-text-secondary",
                    !isAdd && !isDel && !isHunk && "text-text-secondary"
                  )}
                >
                  <span className="w-8 shrink-0 select-none text-right text-caption-2-regular text-text-tertiary tabular-nums">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">{line || " "}</span>
                </div>
              );
            })}
            {totalLineCount > diffLines.length && (
              <div className="mx-3 mt-2 rounded-md border border-separator-border bg-background-secondary-default px-3 py-1.5 text-caption-2-regular text-text-tertiary">
                {t.truncatedDiffLines(totalLineCount - diffLines.length)}
              </div>
            )}
          </div>
        ) : activeTab === "live" ? (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 px-6 text-center">
            <div className="flex size-9 items-center justify-center rounded-lg border border-separator-border bg-background-secondary-default text-foreground-icon-tertiary">
              <RiRecordCircleLine className="size-4" aria-hidden />
            </div>
            <div>
              <p className="text-body-2-medium text-text-primary">{t.noLiveRevisionsYet}</p>
              <p className="mt-1 max-w-sm text-caption-1-regular text-text-tertiary">
                {t.noLiveRevisionsHint}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="flex size-9 items-center justify-center rounded-lg border border-separator-border bg-background-secondary-default text-foreground-icon-tertiary">
              <RiGitCommitLine className="size-4" aria-hidden />
            </div>
            <div>
              <p className="text-body-2-medium text-text-primary">
                {fileDeltas.length === 0 ? t.noInlineDiffTitle : t.noPatchTextTitle}
              </p>
              <p className="mt-1 max-w-sm text-caption-1-regular text-text-tertiary">
                {t.noInlineDiffHint}
              </p>
            </div>
            <ToolbarButton
              tone="solid"
              icon={RiHistoryLine}
              onClick={() => onOpenSelectiveUndo(activeDelta?.path)}
              className="h-8 px-3"
            >
              {t.testMergeEngineBtn}
            </ToolbarButton>
          </div>
        )}
      </div>
    </section>
  );
});
