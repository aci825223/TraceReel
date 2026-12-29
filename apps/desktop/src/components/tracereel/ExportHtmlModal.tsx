import { useEffect, useState } from "react";
import {
  RiCheckDoubleLine,
  RiExternalLinkLine,
  RiFileDownloadLine,
  RiShieldKeyholeLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Spinner } from "@/components/base/spinner/spinner";
import { Switch } from "@/components/base/switch/switch";
import { formatCompactNumber } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { exportSessionHtml, openExportedFile } from "@/lib/ipc";
import type { ExportHtmlResult, TraceSessionSummary } from "@/types/trace";

interface ExportHtmlModalProps {
  isOpen: boolean;
  session: TraceSessionSummary | null;
  onOpenChange: (open: boolean) => void;
}

export function ExportHtmlModal({
  isOpen,
  session,
  onOpenChange,
}: ExportHtmlModalProps) {
  const { t } = useI18n();
  const [redactSecrets, setRedactSecrets] = useState(true);
  const [maskPaths, setMaskPaths] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExportHtmlResult | null>(null);

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setResult(null);
    }
  }, [isOpen, session?.session_id]);

  const handleExport = async () => {
    if (!session) return;
    setExporting(true);
    setError(null);
    try {
      const res = await exportSessionHtml(
        session.agent,
        session.session_id,
        redactSecrets,
        maskPaths
      );
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="md">
      {({ close }) => (
        <>
          <ModalHeader title={t.exportModalTitle} description={t.exportModalDesc} />
          <ModalBody className="flex flex-col gap-3.5">
            {session && (
              <div className="rounded-lg border border-separator-border bg-background-secondary-default px-3 py-2">
                <p className="truncate text-caption-1-semibold text-text-primary">
                  {session.title || session.session_id}
                </p>
                <p className="mt-0.5 truncate font-code text-caption-2-regular text-text-tertiary">
                  {session.agent} · {session.model ?? "—"}
                </p>
              </div>
            )}

            <div className="flex flex-col gap-2.5 rounded-lg border border-separator-border bg-background-primary-default p-3">
              <Switch
                isSelected={redactSecrets}
                onChange={setRedactSecrets}
                size="sm"
              >
                <span className="text-caption-1-medium text-text-primary">
                  {t.optRedactSecrets}
                </span>
              </Switch>
              <Switch
                isSelected={maskPaths}
                onChange={setMaskPaths}
                size="sm"
              >
                <span className="text-caption-1-medium text-text-primary">
                  {t.optMaskPaths}
                </span>
              </Switch>
            </div>

            {exporting && (
              <div className="flex items-center justify-center gap-2 py-4 text-caption-1-medium text-text-secondary">
                <Spinner size="sm" />
                <span>{t.exportingLabel}</span>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-status-rose-text/30 bg-status-rose-background/40 p-2.5 font-code text-caption-2-medium text-status-rose-text">
                {error}
              </div>
            )}

            {result && (
              <div className="flex flex-col gap-2 rounded-lg border border-status-lime-text/30 bg-status-lime-background/25 p-3">
                <div className="flex items-center gap-1.5 text-caption-1-semibold text-status-lime-text">
                  <RiCheckDoubleLine className="size-4" aria-hidden />
                  <span>{t.exportDoneTitle}</span>
                </div>
                <p className="font-code text-caption-2-regular text-text-secondary">
                  {t.exportStatsSummary(
                    `${formatCompactNumber(result.bytes_written)}B`,
                    result.event_count,
                    result.redaction.secrets_redacted,
                    result.redaction.paths_masked
                  )}
                </p>
                <p className="break-all rounded-md border border-separator-border bg-background-full px-2 py-1.5 font-code text-caption-2-regular text-text-primary">
                  {result.output_path}
                </p>
              </div>
            )}

            <div className="flex items-center gap-1.5 text-caption-2-regular text-text-tertiary">
              <RiShieldKeyholeLine className="size-3.5 shrink-0" aria-hidden />
              <span>100% offline single HTML file · zero telemetry · zero external CDN</span>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" size="small" onClick={close}>
              {t.close}
            </Button>
            {result ? (
              <Button
                variant="primary"
                size="small"
                leadingIcon={RiExternalLinkLine}
                onClick={() => void openExportedFile(result.output_path)}
              >
                {t.openInBrowserBtn}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="small"
                leadingIcon={RiFileDownloadLine}
                disabled={exporting || !session}
                onClick={() => void handleExport()}
              >
                {t.exportNowBtn}
              </Button>
            )}
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
