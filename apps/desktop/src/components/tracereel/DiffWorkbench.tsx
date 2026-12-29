import { memo, useMemo, useState } from "react";
import {
  RiArrowRightLine,
  RiCheckboxBlankLine,
  RiCheckboxFill,
  RiFileCodeLine,
  RiFolderOpenLine,
  RiGitCommitLine,
  RiHistoryLine,
  RiRecordCircleLine,
  RiStopCircleLine,
} from "@remixicon/react";
import { HoverMarqueeText } from "@/components/tracereel/HoverMarqueeText";
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import { formatCompactNumber, shortPath } from "@/lib/format";
import { localizedFileChangeKind, useI18n } from "@/lib/i18n";
import { pickWorkspaceFolder } from "@/lib/ipc";
import type { RevisionWithDiff, TraceEvent, WatcherStatus } from "@/types/trace";
import { cx } from "@/utils/cx";

export interface RealUndoTarget {
  workspaceRoot: string;
  revIds: string[];
  label: string;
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
  onQuickRecord: () => void;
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
  onQuickRecord,
  onStartWatch,
  onStopWatch,
  onSelectIndex,
  onOpenSelectiveUndo,
  onOpenRealUndo,
}: DiffWorkbenchProps) {
  const { locale, t } = useI18n();
  const [selectedRevId, setSelectedRevId] = useState<string | null>(null);
  const [checkedRevIds, setCheckedRevIds] = useState<string[]>([]);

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

  // Nearest file delta that actually contains viewable diff text (for 1-click escape from empty patches)
  const nearestDiffDelta = useMemo<FileDeltaRef | null>(() => {
    let best: FileDeltaRef | null = null;
    let bestDist = Infinity;
    for (const d of fileDeltas) {
      if (!d.unifiedDiff || !d.unifiedDiff.trim()) continue;
      const dist = Math.abs(d.eventIndex - activeIndex);
      if (dist < bestDist) {
        best = d;
        bestDist = dist;
      }
    }
    return best;
  }, [activeIndex, fileDeltas]);

  // Disambiguate colliding basenames in the top file strip (e.g. Cargo.toml vs tracereel-core/Cargo.toml)
  const fileStripItems = useMemo(() => {
    const slice = touchedFiles.slice(0, 18);
    const baseCounts = new Map<string, number>();
    for (const p of slice) {
      const base = p.split("/").pop() || p;
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }
    return slice.map((filePath) => {
      const parts = filePath.split("/").filter(Boolean);
      const base = parts[parts.length - 1] || filePath;
      const label =
        (baseCounts.get(base) ?? 0) > 1 && parts.length >= 2
          ? `${parts[parts.length - 2]}/${base}`
          : base;
      const matching = fileDeltas.filter(
        (d) => d.path.replace(/\\/g, "/") === filePath
      );
      const withDiff = matching.find((d) => Boolean(d.unifiedDiff?.trim()));
      return {
        filePath,
        label,
        targetDelta: withDiff ?? matching[0] ?? null,
        hasDiff: Boolean(withDiff),
      };
    });
  }, [touchedFiles, fileDeltas]);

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

  const toggleChecked = (revId: string) => {
    setCheckedRevIds((prev) =>
      prev.includes(revId) ? prev.filter((id) => id !== revId) : [...prev, revId]
    );
  };

  const handleBrowseFolder = async () => {
    const picked = await pickWorkspaceFolder(watchPath);
    if (picked) {
      onWatchPathChange(picked);
    }
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-primary-default">
      {/* Tessera-Style Underline Tab Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3">
        <div className="flex h-full items-center gap-4">
          <button
            type="button"
            onClick={() => onTabChange("session")}
            className={cx(
              "relative inline-flex h-full cursor-pointer items-center gap-1.5 text-caption-1-medium transition-colors duration-150",
              activeTab === "session"
                ? "text-text-primary"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            <RiFileCodeLine className="size-3.5" aria-hidden />
            <span>{t.tabSessionDiff}</span>
            {activeTab === "session" && (
              <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-full bg-accent-500" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onTabChange("live")}
            className={cx(
              "relative inline-flex h-full cursor-pointer items-center gap-1.5 text-caption-1-medium transition-colors duration-150",
              activeTab === "live"
                ? "text-text-primary"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            <span
              className={cx(
                "size-1.5 rounded-full",
                isWatching ? "bg-status-rose-text animate-pulse" : "bg-text-tertiary"
              )}
            />
            <span>{t.tabLiveCaptures(liveRevisions.length)}</span>
            {activeTab === "live" && (
              <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-full bg-accent-500" />
            )}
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
        ) : checkedRevIds.length > 0 && activeLiveRev ? (
          <ToolbarButton
            tone="solid"
            icon={RiHistoryLine}
            onClick={() =>
              onOpenRealUndo({
                workspaceRoot: activeLiveRev.revision.workspace_root,
                revIds: checkedRevIds,
                label: `${checkedRevIds.length} revisions`,
              })
            }
          >
            {t.batchUndoBtn(checkedRevIds.length)}
          </ToolbarButton>
        ) : (
          activeLiveRev && (
            <ToolbarButton
              tone="solid"
              icon={RiHistoryLine}
              onClick={() =>
                onOpenRealUndo({
                  workspaceRoot: activeLiveRev.revision.workspace_root,
                  revIds: [activeLiveRev.revision.rev_id],
                  label: activeLiveRev.revision.relative_path,
                })
              }
            >
              {t.realUndoThisRevision}
            </ToolbarButton>
          )
        )}
      </div>

      {/* TAB 1: Session Diff File Strip */}
      {activeTab === "session" && fileStripItems.length > 0 && (
        <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-separator-border bg-background-secondary-default/40 px-3">
          <span className="mr-1 shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
            {t.filesStripLabel} ({touchedFiles.length})
          </span>
          {fileStripItems.map(({ filePath, label, targetDelta, hasDiff }) => {
            const isCurrent =
              activeDelta && activeDelta.path.replace(/\\/g, "/") === filePath;
            return (
              <button
                key={filePath}
                type="button"
                title={filePath}
                onClick={() => {
                  if (targetDelta) onSelectIndex(targetDelta.eventIndex);
                }}
                className={cx(
                  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 font-code text-caption-2-medium transition-colors duration-150",
                  isCurrent
                    ? "tr-card text-text-primary ring-1 ring-inset ring-separator-border"
                    : "text-text-secondary hover:bg-background-tertiary-default/60 hover:text-text-primary"
                )}
              >
                <span
                  className={cx(
                    "size-1.5 shrink-0 rounded-full",
                    hasDiff ? "bg-status-lime-text" : "bg-text-tertiary/40"
                  )}
                />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 2: Live CAS FS Watcher Controls + Native Folder Picker + Multi-Select Revisions */}
      {activeTab === "live" && (
        <div className="flex shrink-0 flex-col border-b border-separator-border bg-background-secondary-default/40">
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
            <input
              type="text"
              value={watchPath}
              onChange={(e) => onWatchPathChange(e.target.value)}
              disabled={isWatching || watchBusy}
              placeholder={t.watchPathPlaceholder}
              className="h-7 min-w-0 flex-1 rounded-md border border-separator-border bg-background-primary-default px-2.5 font-code text-caption-1-regular text-text-primary outline-none focus:ring-2 focus:ring-border-focus-ring disabled:opacity-60"
            />
            <ToolbarButton
              tone="outline"
              icon={RiFolderOpenLine}
              disabled={isWatching || watchBusy}
              onClick={() => void handleBrowseFolder()}
            >
              {t.pickFolderBtn}
            </ToolbarButton>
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

          {/* Captured Revisions Multi-Select List */}
          {liveRevisions.length > 0 && (
            <div className="flex max-h-32 flex-col gap-px overflow-y-auto border-t border-separator-border p-1.5">
              {liveRevisions.map((item) => {
                const rev = item.revision;
                const isSelected = activeLiveRev?.revision.rev_id === rev.rev_id;
                const isChecked = checkedRevIds.includes(rev.rev_id);
                return (
                  <div
                    key={rev.rev_id}
                    className={cx(
                      "flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 transition-colors duration-100",
                      isSelected
                        ? "bg-background-tertiary-default text-text-primary"
                        : "text-text-secondary hover:bg-background-secondary-hover"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleChecked(rev.rev_id)}
                      className="flex shrink-0 cursor-pointer items-center text-text-tertiary hover:text-accent-500"
                      aria-label="Select revision for batch undo"
                    >
                      {isChecked ? (
                        <RiCheckboxFill className="size-3.5 text-accent-500" />
                      ) : (
                        <RiCheckboxBlankLine className="size-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedRevId(rev.rev_id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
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
                        <HoverMarqueeText
                          text={shortPath(rev.relative_path)}
                          className="flex-1 font-code text-caption-2-regular text-text-primary"
                        />
                      </span>
                      <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
                        {new Date(rev.timestamp_ms).toLocaleTimeString()}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Code Diff Viewport */}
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
          <div className="tr-hatch flex h-full flex-col items-center justify-center gap-2.5 px-6 text-center">
            <div className="tr-card flex size-10 items-center justify-center rounded-xl border border-separator-border text-accent-500">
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
          <div className="tr-hatch flex h-full flex-col items-center justify-center gap-3.5 px-6 text-center">
            <div className="tr-card flex size-10 items-center justify-center rounded-xl border border-separator-border text-foreground-icon-tertiary">
              <RiGitCommitLine className="size-4" aria-hidden />
            </div>
            <div className="max-w-md">
              <p className="text-body-2-semibold text-text-primary">
                {activeDelta
                  ? t.noPatchTextTitle(
                      activeDelta.path.replace(/\\/g, "/").split("/").pop() || activeDelta.path
                    )
                  : t.noInlineDiffTitle}
              </p>
              <p className="mt-1.5 text-caption-1-regular leading-relaxed text-text-tertiary">
                {t.noInlineDiffHint}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {nearestDiffDelta && (
                <ToolbarButton
                  tone="solid"
                  icon={RiArrowRightLine}
                  onClick={() => onSelectIndex(nearestDiffDelta.eventIndex)}
                  className="h-8 px-3"
                >
                  {t.jumpNearestDiffBtn(
                    nearestDiffDelta.path.replace(/\\/g, "/").split("/").pop() ||
                      nearestDiffDelta.path
                  )}
                </ToolbarButton>
              )}
              <button
                type="button"
                onClick={onQuickRecord}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-status-rose-text/30 bg-status-rose-background/80 px-3 text-caption-1-medium text-status-rose-text transition-colors hover:bg-status-rose-background"
              >
                <span className="size-2 rounded-full bg-status-rose-text" />
                <span>{t.startLiveRecordCta}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => onOpenSelectiveUndo(activeDelta?.path)}
              className="mt-1 cursor-pointer text-caption-2-medium text-text-tertiary underline-offset-4 transition-colors hover:text-text-primary hover:underline"
            >
              {t.testMergeEngineBtn}
            </button>
          </div>
        )}
      </div>
    </section>
  );
});
