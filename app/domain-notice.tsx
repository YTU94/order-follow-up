"use client";

import { useEffect, useState } from "react";
import { migrationTarget } from "../lib/site";
import { useLanguage } from "./language";

export function DomainNotice() {
  const { t } = useLanguage();
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => { setTarget(migrationTarget(window.location.hostname)); }, []);
  if (!target) return null;

  return <dialog className="report-dialog domain-notice" role="alertdialog" ref={dialog => dialog?.showModal()}
    aria-labelledby="domain-title" aria-describedby="domain-message" closedby="none" onCancel={event => event.preventDefault()}>
    <h2 id="domain-title">{t("网站域名已变更")}</h2>
    <p id="domain-message"><strong>{target}</strong>{t("点击「确定」前往新站。")}</p>
    <button type="button" onClick={() => window.location.replace(target)}>{t("确定")}</button>
  </dialog>;
}
