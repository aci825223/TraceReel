import { useEffect, useState } from "react";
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
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import { useI18n } from "@/lib/i18n";
import { runSelectiveUndoSandboxDemo } from "@/lib/ipc";
import type { SandboxUndoDemoResult } from "@/types/trace";
import { cx } from "@/utils/cx";

interface SelectiveUndoModalProps {
  isOpen: boolean;
  fileHint?: string;
  onOpenChange: (open: boolean) => void;
}

export function SelectiveUndoModal({
  isOpen,
  fileHint,
  onOpenChange,
}: SelectiveUndoModalProps) {
  const { locale, t } = useI18n();
  const [mode, setMode] = useState<"clean" | "conflict">("clean");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SandboxUndoDemoResult | null>(null);
  const [stage, setStage] = useState<"dry_run" | "committed" | "undone">("dry_run");

  const runDryRun = async (targetMode: "clean" | "conflict") => {
    setLoading(true);
    setError(null);
    setStage("dry_run");
    try {
      const res = await runSelectiveUndoSandboxDemo(
        fileHint,
        targetMode === "conflict"
      );
      setResult(res);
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
  }, [isOpen, mode, fileHint]);

  const primaryFile = result?.plan.files[0];

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="xl">
      {({ close }) => (
        <>
          <ModalHeader title={t.modalTitle} description={t.modalDesc} />
          <ModalBody className="flex flex-col gap-3.5">
            {/* Mode Switcher + Neutral Outline Re-run */}
            <div className="flex flex-wrap items-center justify-between gap-2">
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

            {!loading && result && primaryFile && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-separator-border bg-background-secondary-default px-3 py-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={cx(
                        "size-2 shrink-0 rounded-full",
                        primaryFile.status === "conflict"
                          ? "bg-status-rose-text"
                          : "bg-status-lime-text"
                      )}
                    />
                    <span className="font-code text-caption-1-semibold text-text-primary">
                      {primaryFile.relative_path}
                    </span>
                    <span
                      className={cx(
                        "font-code text-caption-2-medium",
                        primaryFile.status === "conflict"
                          ? "text-status-rose-text"
                          : "text-status-lime-text"
                      )}
                    >
                      {primaryFile.status === "conflict"
                        ? t.statusConflictBlocked
                        : t.statusCleanMerge}
                    </span>
                  </div>
                  <span className="font-code text-caption-2-regular text-text-tertiary">
                    tx: {result.tx_committed.tx_id.slice(0, 14)}
                  </span>
                </div>

                {/* Warning Banner */}
                <div
                  className={cx(
                    "flex items-start gap-2 rounded-lg border px-3 py-2 text-caption-1-regular",
                    primaryFile.status === "conflict"
                      ? "border-status-rose-text/25 bg-status-rose-background/40 text-status-rose-text"
                      : "border-separator-border bg-background-secondary-default/70 text-text-secondary"
                  )}
                >
                  <RiErrorWarningLine className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    {locale === "zh"
                      ? primaryFile.status === "conflict"
                        ? t.conflictWarningFallback
                        : t.semanticWarningFallback
                      : (primaryFile.warning ?? result.plan.semantic_warning)}
                  </span>
                </div>

                {/* Diff / Merged Preview */}
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="flex flex-col overflow-hidden rounded-lg border border-separator-border">
                    <div className="border-b border-separator-border bg-background-secondary-default px-3 py-1.5 text-caption-2-semibold text-text-secondary">
                      {primaryFile.status === "conflict"
                        ? t.conflictMarkersTitle
                        : t.dryRunPatchTitle}
                    </div>
                    <pre className="max-h-56 overflow-auto bg-background-full p-3 font-code text-caption-2-regular leading-5 text-text-primary">
                      {primaryFile.preview_diff ?? result.merged_result}
                    </pre>
                  </div>

                  <div className="flex flex-col overflow-hidden rounded-lg border border-separator-border">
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
                      {stage === "undone"
                        ? result.restored_after_undo_of_undo
                        : result.merged_result}
                    </pre>
                  </div>
                </div>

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
            {result && result.plan.conflict_count === 0 && stage === "dry_run" && (
              <Button
                variant="primary"
                size="small"
                leadingIcon={RiCheckDoubleLine}
                onClick={() => setStage("committed")}
              >
                {t.applySelectiveUndo}
              </Button>
            )}
            {stage === "committed" && (
              <Button
                variant="secondary"
                size="small"
                leadingIcon={RiHistoryLine}
                onClick={() => setStage("undone")}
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
