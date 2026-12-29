import { memo, useMemo } from "react";
import { RiFileCodeLine, RiGitCommitLine, RiHistoryLine } from "@remixicon/react";
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import { shortPath } from "@/lib/format";
import { localizedFileChangeKind, useI18n } from "@/lib/i18n";
import type { TraceEvent } from "@/types/trace";
import { cx } from "@/utils/cx";

interface DiffWorkbenchProps {
  events: TraceEvent[];
  activeIndex: number;
  touchedFiles: string[];
  onSelectIndex: (index: number) => void;
  onOpenSelectiveUndo: (fileHint?: string) => void;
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
  onSelectIndex,
  onOpenSelectiveUndo,
}: DiffWorkbenchProps) {
  const { locale, t } = useI18n();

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

  const diffLines = useMemo(() => {
    if (!activeDelta?.unifiedDiff) return [];
    return activeDelta.unifiedDiff.split(/\r?\n/).slice(0, 400);
  }, [activeDelta]);

  const totalLineCount = useMemo(() => {
    if (!activeDelta?.unifiedDiff) return 0;
    return activeDelta.unifiedDiff.split(/\r?\n/).length;
  }, [activeDelta]);

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-primary-default">
      {/* Unified Diff Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-separator-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          <RiFileCodeLine
            className="size-3.5 shrink-0 text-foreground-icon-tertiary"
            aria-hidden
          />
          <span className="truncate font-code text-caption-1-medium text-text-primary">
            {activeDelta ? shortPath(activeDelta.path) : t.diffDefaultTitle}
          </span>
          {activeDelta && (
            <span
              className={cx(
                "shrink-0 font-code text-caption-2-medium",
                activeDelta.changeKind === "deleted"
                  ? "text-status-rose-text"
                  : "text-status-lime-text"
              )}
            >
              #{activeDelta.seq} · {localizedFileChangeKind(activeDelta.changeKind, locale)}
            </span>
          )}
        </div>

        <ToolbarButton
          tone="outline"
          icon={RiHistoryLine}
          onClick={() => onOpenSelectiveUndo(activeDelta?.path)}
        >
          {t.selectiveUndoDryRun}
        </ToolbarButton>
      </div>

      {/* File Tabs Strip */}
      {touchedFiles.length > 0 && (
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

      {/* Code Diff Viewport */}
      <div className="flex-1 overflow-auto bg-background-full py-2 font-code text-caption-1-regular">
        {activeDelta && diffLines.length > 0 ? (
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
