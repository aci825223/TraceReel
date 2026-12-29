import { useEffect, useMemo, useState } from "react";
import {
  RiCheckDoubleLine,
  RiErrorWarningLine,
  RiHistoryLine,
  RiRefreshLine,
  RiShieldCheckLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control";
import { Spinner } from "@/components/base/spinner/spinner";
import type { RealUndoTarget } from "@/components/tracereel/DiffWorkbench";
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import { useI18n } from "@/lib/i18n";
import {
  applyRollback,
  planMultiRevisionUndo,
  planRevisionUndo,
  resolveAndApplyRollback,
  revertRollback,
  runSelectiveUndoSandboxDemo,
} from "@/lib/ipc";
import type {
  ConflictHunk,
  HunkChoice,
  RollbackPlan,
  RollbackTransaction,
  SandboxUndoDemoResult,
} from "@/types/trace";
import { cx } from "@/utils/cx";

interface SelectiveUndoModalProps {
  isOpen: boolean;
  fileHint?: string;
  realTarget?: RealUndoTarget | null;
  onOpenChange: (open: boolean) => void;
  onRealRollbackApplied?: () => void;
}

export function SelectiveUndoModal({
  isOpen,
  fileHint,
  realTarget,
  onOpenChange,
  onRealRollbackApplied,
}: SelectiveUndoModalProps) {
  const { locale, t } = useI18n();
  const isRealMode = Boolean(realTarget);

  const [mode, setMode] = useState<"clean" | "conflict">("clean");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sandboxResult, setSandboxResult] = useState<SandboxUndoDemoResult | null>(null);
  const [realPlan, setRealPlan] = useState<RollbackPlan | null>(null);
  const [realTx, setRealTx] = useState<RollbackTransaction | null>(null);
  const [stage, setStage] = useState<"dry_run" | "committed" | "undone">("dry_run");
  const [hunkChoices, setHunkChoices] = useState<Record<string, HunkChoice>>({});

  const runDryRun = async (targetMode: "clean" | "conflict") => {
    setLoading(true);
    setError(null);
    setStage("dry_run");
    setRealTx(null);
    setHunkChoices({});
    try {
      if (realTarget) {
        const plan =
          realTarget.revIds.length > 1
            ? await planMultiRevisionUndo(realTarget.workspaceRoot, realTarget.revIds)
            : await planRevisionUndo(realTarget.workspaceRoot, realTarget.revIds[0]);
        setRealPlan(plan);
        setSandboxResult(null);
      } else {
        const res = await runSelectiveUndoSandboxDemo(
          fileHint,
          targetMode === "conflict"
        );
        setSandboxResult(res);
        setRealPlan(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void runDryRun(mode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, mode, fileHint, realTarget?.revIds.join(",")]);

  const activePlan = isRealMode ? realPlan : sandboxResult?.plan ?? null;
  const primaryFile = activePlan?.files[0] ?? null;

  const allConflictHunks = useMemo<ConflictHunk[]>(() => {
    if (!activePlan) return [];
    return activePlan.files.flatMap((f) => f.conflict_hunks ?? []);
  }, [activePlan]);

  const allHunksResolved =
    allConflictHunks.length > 0 &&
    allConflictHunks.every((h) => Boolean(hunkChoices[h.hunk_id]));

  const handleApplyReal = async () => {
    if (!realPlan) return;
    setLoading(true);
    setError(null);
    try {
      const tx =
        realPlan.conflict_count > 0 && allHunksResolved
          ? await resolveAndApplyRollback(realPlan, hunkChoices)
          : await applyRollback(realPlan);
      setRealTx(tx);
      setStage("committed");
      onRealRollbackApplied?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleUndoReal = async () => {
    if (!realTarget || !realTx) return;
    setLoading(true);
    setError(null);
    try {
      const reverted = await revertRollback(realTarget.workspaceRoot, realTx.tx_id);
      setRealTx(reverted);
      setStage("undone");
      onRealRollbackApplied?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const txLabel = isRealMode
    ? realTx?.tx_id ?? activePlan?.plan_id ?? ""
    : sandboxResult?.tx_committed.tx_id ?? "";

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="xl">
      {({ close }) => (
        <>
          <ModalHeader
            title={isRealMode ? t.realModalTitle : t.modalTitle}
            description={isRealMode ? t.realModalDesc : t.modalDesc}
          />
          <ModalBody className="flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {!isRealMode ? (
                <SegmentedControl
                  aria-label={t.modalTitle}
                  selectedKeys={new Set([mode])}
                  onSelectionChange={(keys) => {
                    const first = Array.from(keys)[0];
                    if (first === "clean" || first === "conflict") setMode(first);
                  }}
                >
                  <SegmentedControlItem id="clean">{t.scenarioClean}</SegmentedControlItem>
                  <SegmentedControlItem id="conflict">{t.scenarioConflict}</SegmentedControlItem>
                </SegmentedControl>
              ) : (
                <span className="font-code text-caption-1-medium text-text-secondary">
                  {realTarget?.workspaceRoot} ({activePlan?.files.length ?? 0} files)
                </span>
              )}

              <ToolbarButton
                tone="outline"
                icon={RiRefreshLine}
                onClick={() => void runDryRun(mode)}
                disabled={loading}
              >
                {t.rerunEngine}
              </ToolbarButton>
            </div>

            {loading && (
              <div className="flex items-center justify-center gap-2 py-10 text-body-2-medium text-text-secondary">
                <Spinner size="sm" />
                <span>{t.runningMerge}</span>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-status-rose-text/30 bg-status-rose-background/50 p-3 font-code text-caption-1-medium text-status-rose-text">
                {error}
              </div>
            )}

            {!loading && activePlan && primaryFile && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator-border bg-background-secondary-default px-3 py-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={cx(
                        "size-2 shrink-0 rounded-full",
                        primaryFile.status === "conflict" && !allHunksResolved
                          ? "bg-status-rose-text"
                          : "bg-status-lime-text"
                      )}
                    />
                    <span className="font-code text-caption-1-semibold text-text-primary">
                      {primaryFile.relative_path}
                      {activePlan.files.length > 1 ? ` (+${activePlan.files.length - 1})` : ""}
                    </span>
                    <span
                      className={cx(
                        "font-code text-caption-2-medium",
                        primaryFile.status === "conflict" && !allHunksResolved
                          ? "text-status-rose-text"
                          : "text-status-lime-text"
                      )}
                    >
                      {primaryFile.status === "conflict" && !allHunksResolved
                        ? t.statusConflictBlocked
                        : t.statusCleanMerge}
                    </span>
                  </div>
                  <span className="font-code text-caption-2-regular text-text-tertiary">
                    tx: {txLabel.slice(0, 14)}
                  </span>
                </div>

                {/* Interactive Conflict Hunk Picker */}
                {allConflictHunks.length > 0 && stage === "dry_run" && (
                  <div className="flex flex-col gap-2.5">
                    {allConflictHunks.map((hunk) => {
                      const chosen = hunkChoices[hunk.hunk_id];
                      return (
                        <div
                          key={hunk.hunk_id}
                          className="overflow-hidden rounded-xl border border-status-rose-text/30 bg-background-primary-default"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-status-rose-background/25 px-3 py-1.5">
                            <span className="font-code text-caption-2-semibold text-status-rose-text">
                              {t.conflictHunkTitle(hunk.start_line)}
                            </span>
                            <div className="flex items-center gap-1">
                              {(
                                [
                                  ["keep_ours", t.choiceKeepOurs],
                                  ["take_theirs", t.choiceTakeTheirs],
                                  ["keep_both", t.choiceKeepBoth],
                                ] as const
                              ).map(([choiceKey, label]) => (
                                <button
                                  key={choiceKey}
                                  type="button"
                                  onClick={() =>
                                    setHunkChoices((prev) => ({
                                      ...prev,
                                      [hunk.hunk_id]: choiceKey,
                                    }))
                                  }
                                  className={cx(
                                    "h-6 cursor-pointer rounded-md px-2 text-caption-2-medium transition-colors",
                                    chosen === choiceKey
                                      ? "bg-accent-500 text-text-white"
                                      : "border border-separator-border bg-background-primary-default text-text-secondary hover:text-text-primary"
                                  )}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 divide-y divide-separator-border md:grid-cols-2 md:divide-x md:divide-y-0">
                            <div className="p-2.5">
                              <p className="mb-1 text-caption-2-medium text-status-lime-text">
                                {t.oursLabel}
                              </p>
                              <pre className="overflow-auto rounded-md bg-status-lime-background/25 p-2 font-code text-caption-2-regular text-text-primary">
                                {hunk.ours_text || "(empty)"}
                              </pre>
                            </div>
                            <div className="p-2.5">
                              <p className="mb-1 text-caption-2-medium text-accent-500">
                                {t.theirsLabel}
                              </p>
                              <pre className="overflow-auto rounded-md bg-accent-500/10 p-2 font-code text-caption-2-regular text-text-primary">
                                {hunk.theirs_text || "(empty)"}
                              </pre>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Warning Banner */}
                <div
                  className={cx(
                    "flex items-start gap-2 rounded-xl border px-3 py-2 text-caption-1-regular",
                    stage === "committed"
                      ? "border-status-lime-text/30 bg-status-lime-background/35 text-status-lime-text"
                      : stage === "undone"
                        ? "border-status-purple-text/30 bg-status-purple-background/35 text-status-purple-text"
                        : primaryFile.status === "conflict" && !allHunksResolved
                          ? "border-status-rose-text/25 bg-status-rose-background/35 text-status-rose-text"
                          : "border-separator-border bg-background-secondary-default/70 text-text-secondary"
                  )}
                >
                  <RiErrorWarningLine className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    {stage === "committed" && isRealMode
                      ? t.realRollbackSuccess
                      : stage === "undone" && isRealMode
                        ? t.realUndoRestored
                        : locale === "zh"
                          ? primaryFile.status === "conflict"
                            ? t.conflictWarningFallback
                            : t.semanticWarningFallback
                          : (primaryFile.warning ?? activePlan.semantic_warning)}
                  </span>
                </div>

                {/* Diff / Merged Preview */}
                {allConflictHunks.length === 0 && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="flex flex-col overflow-hidden rounded-xl border border-separator-border">
                      <div className="border-b border-separator-border bg-background-secondary-default px-3 py-1.5 text-caption-2-semibold text-text-secondary">
                        {t.dryRunPatchTitle}
                      </div>
                      <pre className="max-h-56 overflow-auto bg-background-full p-3 font-code text-caption-2-regular leading-5 text-text-primary">
                        {primaryFile.preview_diff ?? primaryFile.proposed_content ?? "(no diff)"}
                      </pre>
                    </div>

                    <div className="flex flex-col overflow-hidden rounded-xl border border-separator-border">
                      <div className="flex items-center justify-between border-b border-separator-border bg-background-secondary-default px-3 py-1.5">
                        <span className="text-caption-2-semibold text-text-secondary">
                          {stage === "undone"
                            ? t.restoredUndoOfUndoTitle
                            : t.resultingFileTitle}
                        </span>
                        {stage === "committed" && (
                          <span className="font-code text-caption-2-medium text-status-lime-text">
                            {t.chipCommitted}
                          </span>
                        )}
                        {stage === "undone" && (
                          <span className="font-code text-caption-2-medium text-status-purple-text">
                            {t.chipRestored}
                          </span>
                        )}
                      </div>
                      <pre className="max-h-56 overflow-auto bg-background-full p-3 font-code text-caption-2-regular leading-5 text-text-secondary">
                        {stage === "undone" && sandboxResult
                          ? sandboxResult.restored_after_undo_of_undo
                          : primaryFile.proposed_content ?? "(file deleted)"}
                      </pre>
                    </div>
                  </div>
                )}

                {/* Transactional Safety Proof */}
                <div className="flex flex-wrap items-center gap-4 border-t border-separator-border pt-2.5 text-caption-2-regular text-text-secondary">
                  <span className="inline-flex items-center gap-1.5">
                    <RiShieldCheckLine className="size-3.5 text-status-lime-text" aria-hidden />
                    {t.proofToctou}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <RiCheckDoubleLine className="size-3.5 text-text-primary" aria-hidden />
                    {t.proofCasBackup}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <RiHistoryLine className="size-3.5 text-status-purple-text" aria-hidden />
                    {t.proofUndoOfUndo}
                  </span>
                </div>
              </>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" size="small" onClick={close}>
              {t.close}
            </Button>
            {activePlan &&
              stage === "dry_run" &&
              (activePlan.conflict_count === 0 || allHunksResolved) && (
                <Button
                  variant="primary"
                  size="small"
                  leadingIcon={RiCheckDoubleLine}
                  disabled={loading}
                  onClick={() => {
                    if (isRealMode) {
                      void handleApplyReal();
                    } else {
                      setStage("committed");
                    }
                  }}
                >
                  {activePlan.conflict_count > 0
                    ? t.applyResolvedRollback
                    : isRealMode
                      ? t.applyRealRollback
                      : t.applySelectiveUndo}
                </Button>
              )}
            {stage === "committed" && (
              <Button
                variant="secondary"
                size="small"
                leadingIcon={RiHistoryLine}
                disabled={loading}
                onClick={() => {
                  if (isRealMode) {
                    void handleUndoReal();
                  } else {
                    setStage("undone");
                  }
                }}
              >
                {t.undoThisRollback}
              </Button>
            )}
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
