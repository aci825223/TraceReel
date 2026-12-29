import { useEffect, useMemo, useState } from "react";
import { RiSearchLine } from "@remixicon/react";
import { Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal";
import {
  agentDotClass,
  agentLabel,
  formatCompactNumber,
  shortPath,
  totalTokens,
} from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { TraceSessionSummary } from "@/types/trace";
import { cx } from "@/utils/cx";

interface CommandPaletteModalProps {
  isOpen: boolean;
  sessions: TraceSessionSummary[];
  onOpenChange: (open: boolean) => void;
  onSelectSession: (session: TraceSessionSummary) => void;
}

export function CommandPaletteModal({
  isOpen,
  sessions,
  onOpenChange,
  onSelectSession,
}: CommandPaletteModalProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setCursor(0);
    }
  }, [isOpen]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? sessions.filter(
          (s) =>
            (s.title ?? "").toLowerCase().includes(q) ||
            (s.workspace_root ?? "").toLowerCase().includes(q) ||
            (s.model ?? "").toLowerCase().includes(q) ||
            agentLabel(s.agent).toLowerCase().includes(q) ||
            s.session_id.toLowerCase().includes(q)
        )
      : sessions;
    return list.slice(0, 40);
  }, [query, sessions]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="lg">
      {({ close }) => (
        <>
          <ModalHeader title={t.commandPaletteTitle} />
          <ModalBody className="flex flex-col gap-3">
            <div className="flex h-10 items-center gap-2.5 rounded-xl border border-separator-border bg-background-secondary-default px-3 focus-within:ring-2 focus-within:ring-border-focus-ring">
              <RiSearchLine
                className="size-4 shrink-0 text-foreground-icon-tertiary"
                aria-hidden
              />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setCursor((c) => Math.min(Math.max(0, matches.length - 1), c + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setCursor((c) => Math.max(0, c - 1));
                  } else if (e.key === "Enter" && matches[cursor]) {
                    e.preventDefault();
                    onSelectSession(matches[cursor]);
                    close();
                  }
                }}
                placeholder={t.globalSearchPlaceholder}
                className="w-full bg-transparent text-body-2-regular text-text-primary outline-none placeholder:text-text-tertiary"
              />
              <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
                {matches.length}
              </span>
            </div>

            <div className="flex max-h-80 flex-col gap-0.5 overflow-y-auto pr-1">
              {matches.length === 0 ? (
                <div className="py-10 text-center text-caption-1-regular text-text-tertiary">
                  {t.noSessionsFound}
                </div>
              ) : (
                matches.map((s, idx) => {
                  const active = idx === cursor;
                  const tok = totalTokens(s.token_usage);
                  return (
                    <button
                      key={`${s.agent}:${s.session_id}`}
                      type="button"
                      onMouseEnter={() => setCursor(idx)}
                      onClick={() => {
                        onSelectSession(s);
                        close();
                      }}
                      className={cx(
                        "flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors duration-100",
                        active
                          ? "bg-background-tertiary-default text-text-primary"
                          : "text-text-secondary hover:bg-background-secondary-hover"
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span
                          className={cx("size-2 shrink-0 rounded-full", agentDotClass(s.agent))}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-caption-1-medium text-text-primary">
                            {s.title || t.untitledThread}
                          </p>
                          <p className="truncate font-code text-caption-2-regular text-text-tertiary">
                            {agentLabel(s.agent)}
                            {s.workspace_root ? ` · ${shortPath(s.workspace_root)}` : ""}
                            {s.model ? ` · ${s.model}` : ""}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
                        {tok > 0
                          ? `${formatCompactNumber(tok)} tok`
                          : s.event_count_hint != null
                            ? `${s.event_count_hint} ev`
                            : ""}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </ModalBody>
        </>
      )}
    </Modal>
  );
}
