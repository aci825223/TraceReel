import { useEffect, useState } from "react";
import {
  RiCheckDoubleLine,
  RiErrorWarningLine,
  RiHistoryLine,
  RiRefreshLine,
  RiShieldCheckLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control";
import { Spinner } from "@/components/base/spinner/spinner";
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
          <ModalBody className="flex flex-col gap-4">
            {/* Mode Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-3">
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

              <Button
                variant="ghost"
                size="small"
                leadingIcon={RiRefreshLine}
                onClick={() => void runDryRun(mode)}
                disabled={loading}
              >
                {t.rerunEngine}
              </Button>
            </div>

            {loading && (
              <div className="flex items-center justify-center gap-2 py-10 text-body-2-medium text-text-secondary">
                <Spinner size="sm" />
                <span>{t.runningMerge}</span>
              </div>
            )}

            {error && (
              <div className="rounded-xl bg-status-rose-background p-3 text-body-2-medium text-status-rose-text">
                {error}
              </div>
            )}

            {!loading && result && primaryFile && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator-border bg-background-secondary-default px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-code text-body-2-semibold text-text-primary">
                      {primaryFile.relative_path}
                    </span>
                    <Chip
                      variant="caption"
                      color={primaryFile.status === "conflict" ? "rose" : "lime"}
                    >
                      {primaryFile.status === "conflict"
                        ? t.statusConflictBlocked
                        : t.statusCleanMerge}
                    </Chip>
                  </div>
                  <span className="font-code text-caption-2-regular text-text-tertiary">
                    tx: {result.tx_committed.tx_id.slice(0, 14)}
                  </span>
                </div>

                {/* Warning Banner */}
                <div
                  className={cx(
                    "flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-caption-1-regular",
                    primaryFile.status === "conflict"
                      ? "bg-status-rose-background text-status-rose-text"
                      : "bg-status-yellow-background text-status-yellow-text"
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
                  <div className="flex flex-col overflow-hidden rounded-xl border border-separator-border">
                    <div className="border-b border-separator-border bg-background-secondary-default px-3 py-1.5 text-caption-1-semibold text-text-secondary">
                      {primaryFile.status === "conflict"
                        ? t.conflictMarkersTitle
                        : t.dryRunPatchTitle}
                    </div>
                    <pre className="max-h-56 overflow-auto bg-background-full p-3 font-code text-caption-2-regular leading-5 text-text-primary">
                      {primaryFile.preview_diff ?? result.merged_result}
                    </pre>
                  </div>

                  <div className="flex flex-col overflow-hidden rounded-xl border border-separator-border">
                    <div className="flex items-center justify-between border-b border-separator-border bg-background-secondary-default px-3 py-1.5">
                      <span className="text-caption-1-semibold text-text-secondary">
                        {stage === "undone"
                          ? t.restoredUndoOfUndoTitle
                          : t.resultingFileTitle}
                      </span>
                      {stage === "committed" && (
                        <Chip variant="caption" color="lime">
                          {t.chipCommitted}
                        </Chip>
                      )}
                      {stage === "undone" && (
                        <Chip variant="caption" color="purple">
                          {t.chipRestored}
                        </Chip>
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
                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-separator-border bg-background-secondary-default/60 px-3.5 py-2 text-caption-1-regular text-text-secondary">
                  <span className="inline-flex items-center gap-1.5">
                    <RiShieldCheckLine className="size-4 text-status-lime-text" aria-hidden />
                    {t.proofToctou}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <RiCheckDoubleLine className="size-4 text-accent-500" aria-hidden />
                    {t.proofCasBackup}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <RiHistoryLine className="size-4 text-status-purple-text" aria-hidden />
                    {t.proofUndoOfUndo}
                  </span>
                </div>
              </>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={close}>
              {t.close}
            </Button>
            {result && result.plan.conflict_count === 0 && stage === "dry_run" && (
              <Button
                variant="primary"
                leadingIcon={RiCheckDoubleLine}
                onClick={() => setStage("committed")}
              >
                {t.applySelectiveUndo}
              </Button>
            )}
            {stage === "committed" && (
              <Button
                variant="secondary"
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
