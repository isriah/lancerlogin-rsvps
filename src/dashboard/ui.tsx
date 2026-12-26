// Small pieces both pages share, built on Core's dashboard classes.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { useModalFocus } from "@lancerlogin/module-sdk/dashboard";
import { iconImages } from "../icons.ts";

export type Tone = "success" | "warning" | "error";
export const Pill = ({ label, tone }: { label: string; tone?: Tone }) => <span className={`status-pill ui-status${tone ? "" : " rs-pill-neutral"}`} data-tone={tone}>{label}</span>;

export type NoticeValue = { readonly tone: Tone; readonly text: string; readonly key: number };
export function Notice({ notice, action }: { notice: NoticeValue | undefined; action?: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (notice) ref.current?.focus(); }, [notice?.key]);
  return notice ? <p ref={ref} tabIndex={-1} className="ui-status settings-notice rs-notice" data-tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}><span>{notice.text}</span>{action}</p> : null;
}

/** A calendar icon exactly as it looks in Discord. */
export const DayIcon = ({ icon }: { icon: string }) => iconImages[icon] ? <img className="rs-icon" src={`data:image/png;base64,${iconImages[icon]}`} alt="" /> : null;

export function Dialog({ title, busy, onClose, children }: { title: string; busy: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null); const id = useId();
  useModalFocus(ref, true, busy, onClose);
  return <div className="dialog-backdrop"><div ref={ref} className="rs-dialog" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}><h2 id={id} tabIndex={-1} data-modal-initial-focus>{title}</h2>{children}</div></div>;
}
