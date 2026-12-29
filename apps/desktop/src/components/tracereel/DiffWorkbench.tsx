import { useMemo } from "react";
import { RiFileCodeLine, RiGitCommitLine, RiHistoryLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Counter } from "@/components/base/badges/counter";
import { Button } from "@/components/base/buttons/button";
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

export function DiffWorkbench({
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
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <RiFileCodeLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
          <span className="truncate text-caption-1-semibold text-text-primary">
            {activeDelta ? shortPath(activeDelta.path) : t.diffDefaultTitle}
          </span>
          {activeDelta && (
            <Chip variant="caption" color={activeDelta.changeKind === "deleted" ? "rose" : "lime"}>
              #{activeDelta.seq} · {localizedFileChangeKind(activeDelta.changeKind, locale)}
            </Chip>
          )}
        </div>

        <Button
          variant="secondary"
          size="xs"
          leadingIcon={RiHistoryLine}
          onClick={() => onOpenSelectiveUndo(activeDelta?.path)}
        >
          {t.selectiveUndoDryRun}
        </Button>
      </div>

      {/* Touched Files Quick Strip */}
      {touchedFiles.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-separator-border bg-background-secondary-default/50 px-3 py-2">
          <span className="shrink-0 text-caption-2-medium text-text-tertiary">
            {t.filesStripLabel}
          </span>
          <Counter>{touchedFiles.length}</Counter>
          {touchedFiles.slice(0, 16).map((filePath) => {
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
                  "shrink-0 cursor-pointer rounded-md border px-2 py-0.5 font-code text-caption-2-medium transition-colors duration-150",
                  isCurrent
                    ? "border-accent-500/40 bg-background-primary-default text-text-primary shadow-2xs"
                    : "border-transparent bg-background-tertiary-default/60 text-text-secondary hover:bg-background-primary-hover hover:text-text-primary"
                )}
              >
                {filePath.split("/").pop() || filePath}
              </button>
            );
          })}
        </div>
      )}

      {/* Diff Viewport */}
      <div className="flex-1 overflow-auto bg-background-full p-2.5 font-code text-caption-1-regular">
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
                    "flex gap-3 whitespace-pre px-2 py-0.5 leading-5",
                    isAdd && "bg-status-lime-background/55 text-status-lime-text",
                    isDel && "bg-status-rose-background/55 text-status-rose-text",
                    isHunk && "mt-1 rounded-sm bg-status-blue-background/60 text-status-blue-text",
                    !isAdd && !isDel && !isHunk && "text-text-secondary"
                  )}
                >
                  <span className="w-8 shrink-0 select-none text-right text-caption-2-regular text-text-tertiary">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">{line || " "}</span>
                </div>
              );
            })}
            {totalLineCount > diffLines.length && (
              <div className="mt-2 rounded-lg border border-separator-border bg-background-secondary-default px-3 py-2 text-caption-2-regular text-text-tertiary">
                {t.truncatedDiffLines(totalLineCount - diffLines.length)}
              </div>
            )}
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 px-6 text-center">
            <div className="flex size-10 items-center justify-center rounded-2xl bg-background-secondary-default text-foreground-icon-secondary">
              <RiGitCommitLine className="size-5" aria-hidden />
            </div>
            <div>
              <p className="text-body-2-medium text-text-primary">
                {fileDeltas.length === 0 ? t.noInlineDiffTitle : t.noPatchTextTitle}
              </p>
              <p className="mt-1 max-w-sm text-caption-1-regular text-text-tertiary">
                {t.noInlineDiffHint}
              </p>
            </div>
            <Button
              variant="primary"
              size="small"
              leadingIcon={RiHistoryLine}
              onClick={() => onOpenSelectiveUndo(activeDelta?.path)}
            >
              {t.testMergeEngineBtn}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
